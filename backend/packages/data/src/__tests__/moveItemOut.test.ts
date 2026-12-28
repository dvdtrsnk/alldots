// A single item moved out of a shared project into its owner's own tenant: what leaves with it, what stays in the space,
// and what the person is told when a move that was accepted does not happen. The move is the production one, on a
// runtime-role pool.
import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { locateMovedDocument } from "../projectTransfer/locateMovedItem.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { afterEachStatement, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { asEditor, endShare, shareWithEditor, spaceWorld } from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { findStrings } from "../testSupport/returnedContentFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let files: LocalFsBlobStorageWriter;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "alldots-move-out-"));
  process.env.FILES_STORAGE_DIR = join(root, "files");
  process.env.MAIL_ATTACHMENTS_DIR = join(root, "mail");
  files = new LocalFsBlobStorageWriter(process.env.FILES_STORAGE_DIR);
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
  await rm(root, { recursive: true, force: true });
});

async function item(owner: ShareOwner, moduleId: string, properties: Record<string, unknown>): Promise<string> {
  const databaseId = owner.world.databaseId(moduleId);
  return (await owner.world.run(() => owner.world.cp.createItem({ databaseId, properties }))).id;
}

async function fileWith(owner: ShareOwner, name: string): Promise<string> {
  const blobId = await owner.world.run(() =>
    withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-note`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from(name)]));
      return (await createBlob(client, { mimeType: "text/plain", storageKey, ...written })).id;
    }),
  );
  return item(owner, "files", { name, file: { blobId } });
}

const move = (person: ShareOwner, itemId: string, projectId: string | null, dryRun = false, on: Pool = pool) =>
  runAsSystem("test", () => moveItemToProject(on, { userId: person.userId, itemId, projectId, dryRun }));

/** The transfer of a move that was accepted for later. */
async function accepted(person: ShareOwner, itemId: string, projectId: string | null): Promise<string> {
  const result = await move(person, itemId, projectId);
  if (result.kind !== "transfer") throw new Error(`The move answered ${result.kind}`);
  return result.transferId;
}

const rowsSchema = z.object({ tenant_id: z.string(), properties: z.record(z.string(), z.unknown()) });

async function rowsOf(itemId: string) {
  const { rows } = await adminPool.query("SELECT tenant_id, properties FROM items WHERE id = $1", [itemId]);
  return z.array(rowsSchema).parse(rows);
}

const tenantsOf = async (itemId: string) => (await rowsOf(itemId)).map((row) => row.tenant_id);

/** The projects the item is in, in the one tenant that holds it. */
async function projectsOf(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT i.id FROM item_relations r
       JOIN items i ON i.tenant_id = r.tenant_id AND i.id IN (r.item_a, r.item_b) AND i.id <> $1
       JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id AND d.owner_module_id = 'projects'
      WHERE $1 IN (r.item_a, r.item_b) ORDER BY i.id`,
    [itemId],
  );
  return rows.map((row) => row.id);
}

async function notices(tenantId: string) {
  const { rows } = await adminPool.query<{ title: string; body: string; link_href: string }>(
    "SELECT title, body, link_href FROM notifications WHERE tenant_id = $1 AND kind = 'item_move_failed'",
    [tenantId],
  );
  return rows;
}

async function transferStates(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ state: string }>(
    "SELECT state FROM project_transfers WHERE project_item_id = $1 AND direction = 'item' ORDER BY created_at",
    [itemId],
  );
  return rows.map((row) => row.state);
}

/** Every row of the choke point of the tenants, to show that nothing was written. */
async function written(...tenantIds: string[]) {
  const counts: unknown[] = [];
  for (const table of ["items", "item_relations", "project_transfer_copies", "personal_space_links", "notifications"]) {
    // The names of this list are what is interpolated.
    const { rows } = await adminPool.query(
      `SELECT * FROM ${table} WHERE tenant_id = ANY($1::uuid[]) ORDER BY 1, 2, 3`,
      [tenantIds],
    );
    counts.push(rows);
  }
  const { rows } = await adminPool.query("SELECT id FROM project_transfers ORDER BY id");
  return [...counts, rows];
}

/** A project of a new owner with what `fill` puts into it, shared with an editor. */
async function sharedWith<T>(fill: (owner: ShareOwner, project: string) => Promise<T>) {
  const owner = await newShareOwner(adminPool, pool);
  const project = await owner.world.newProject({ name: "Garden" });
  const filled = await fill(owner, project);
  const shared = await shareWithEditor(adminPool, pool, owner, project);
  return { owner, project, shared, filled };
}

const task = (owner: ShareOwner, project: string, properties: Record<string, unknown>) =>
  owner.world.newLinkedItem("tasks", "project", project, properties);

/** Makes the move and runs its job when it was accepted for later. */
async function moveOut(person: ShareOwner, itemId: string, projectId: string | null): Promise<void> {
  const result = await move(person, itemId, projectId);
  if (result.kind === "transfer") await runTransferStrictly(pool, result.transferId);
}

/** Every item of the space but the named ones, as stored. */
async function itemsBut(spaceId: string, gone: readonly string[]) {
  const { rows } = await adminPool.query(
    "SELECT id, database_id, properties, version FROM items WHERE tenant_id = $1 AND id <> ALL($2::uuid[]) ORDER BY id",
    [spaceId, gone],
  );
  return rows;
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params);
  return rows[0]?.n ?? 0;
}

const asOwner = <T>(owner: ShareOwner, spaceId: string, work: () => Promise<T>) =>
  runInSpace(spaceId, { userId: owner.userId, role: "owner" }, work);

/** A task with a subtask, a series, a page and a file, a second task and a subproject with a task, and what stays. */
async function filledProject(owner: ShareOwner, project: string) {
  const main = await task(owner, project, { name: "Water" });
  const series = await task(owner, project, { name: "Sweep", date: "2027-03-01" });
  await owner.world.run(() =>
    createTaskRecurrenceSetRouteHandler(pool)({
      params: { id: series },
      body: { preset: "daily" },
      identity: { user: { id: owner.userId } },
    }),
  );
  const sub = await item(owner, "tasks", { name: "Fill the can" });
  await owner.world.link("tasks", "parent", sub, main);
  await owner.world.run(() => writePageTextBlocks(pool, main, ["Early"]));
  const file = await fileWith(owner, "rows.txt");
  await owner.world.link("tasks", "files", main, file);
  const other = await task(owner, project, { name: "Weed" });
  const subproject = await owner.world.newProject({ name: "Greenhouse" });
  await owner.world.addSubproject(project, subproject);
  const inSubproject = await task(owner, subproject, { name: "Ventilate" });
  const staying = await task(owner, project, { name: "Mow" });
  const person = await item(owner, "people", { name: "Adam" });
  await owner.world.link("tasks", "people", staying, person);
  return { main, series, sub, file, other, subproject, inSubproject, staying };
}

describe("a move out of a shared project", () => {
  it("takes each item with what hangs on it to the owner alone, and leaves the rest as it was", async () => {
    const { owner, project, shared, filled } = await sharedWith(filledProject);
    const { main, series, sub, file, other, subproject, inSubproject, staying } = filled;
    const own = await owner.world.newProject({ name: "Own" });
    const moved = [main, series, sub, file, other, subproject, inSubproject];
    for (const id of moved) expect(await tenantsOf(id)).toEqual([shared.spaceId]);
    const kept = await itemsBut(shared.spaceId, moved);

    const before = await written(owner.tenantId, shared.spaceId);
    expect(await move(owner, main, own, true)).toMatchObject({ kind: "preview", changesAudience: true });
    expect(await written(owner.tenantId, shared.spaceId)).toEqual(before);

    await moveOut(owner, main, own);
    await moveOut(owner, series, own);
    await moveOut(owner, other, null);
    await moveOut(owner, subproject, null);

    for (const id of moved) expect(await tenantsOf(id), id).toEqual([owner.tenantId]);
    for (const id of [main, series, sub, other, inSubproject]) {
      expect((await rowsOf(id))[0]?.properties.assignees).toBeUndefined();
    }
    expect(await projectsOf(main)).toEqual([own]);
    expect(await projectsOf(other)).toEqual([]);
    expect(await projectsOf(subproject)).toEqual([]);
    expect(await projectsOf(inSubproject)).toEqual([subproject]);
    expect(await count("task_recurrence WHERE tenant_id = $1", [owner.tenantId])).toBe(1);
    expect(await count("task_recurrence WHERE tenant_id = $1", [shared.spaceId])).toBe(0);
    expect(await count("docs WHERE tenant_id = $1 AND item_id = $2", [owner.tenantId, main])).toBe(1);
    expect(await itemsBut(shared.spaceId, moved)).toEqual(kept);
    expect(await tenantsOf(staying)).toEqual([shared.spaceId]);
    expect(await tenantsOf(project)).toEqual([shared.spaceId]);
  });

  it("has the task, the private note, the link and each person once, also after the sharing ended", async () => {
    const { owner, project, shared, filled } = await sharedWith(async (person, root) => {
      const main = await task(person, root, { name: "Plant" });
      const known = await item(person, "people", { name: "Berta" });
      await person.world.link("tasks", "people", main, known);
      return { main, known };
    });
    const { main, known } = filled;
    const world = await spaceWorld(pool, shared);
    // Somebody the editor brought in, linked in the space.
    const brought = await asEditor(shared, () =>
      world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Cyril" } }),
    );
    await asOwner(owner, shared.spaceId, async () => {
      const people = (await world.cp.listProperties(world.databaseId("tasks"))).find((p) => p.key === "people");
      if (!people) throw new Error("The space has no people of a task");
      await world.cp.createRelation({ relationPropertyId: people.id, callerItemId: main, targetItemId: brought.id });
      await createChokePoint(pool).setPersonalValues(
        { itemId: main, values: { privateNote: "Only mine" } },
        owner.userId,
        owner.userId,
      );
    });
    const personBefore = await rowsOf(known);

    await moveOut(owner, main, null);

    expect(await rowsOf(known)).toEqual(personBefore);
    expect(await count("personal_space_links WHERE tenant_id = $1 AND item_a = $2", [owner.tenantId, main])).toBe(1);
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);

    expect(await tenantsOf(main)).toEqual([owner.tenantId]);
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Berta'", [owner.tenantId])).toBe(1);
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Cyril'", [owner.tenantId])).toBe(1);
    expect(
      await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [owner.tenantId, main]),
    ).toBe(2);
    const stored = await findStrings(adminPool, owner.tenantId, ["Only mine"]);
    expect(stored).toHaveLength(1);
  });

  it("folds a copied file into the owner's own, linked where both were", async () => {
    const { owner, filled } = await sharedWith(async (person, root) => {
      const main = await task(person, root, { name: "Read" });
      const file = await fileWith(person, "shared.txt");
      await person.world.link("tasks", "files", main, file);
      const outside = await item(person, "tasks", { name: "Elsewhere" });
      await person.world.link("tasks", "files", outside, file);
      return { main, file, outside };
    });
    const { main, file, outside } = filled;

    await moveOut(owner, main, null);

    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'shared.txt'", [owner.tenantId])).toBe(
      1,
    );
    for (const id of [main, outside]) {
      expect(
        await count("item_relations WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))", [
          owner.tenantId,
          id,
          file,
        ]),
      ).toBe(1);
    }
  });

  it("tells a socket that still opens the old page where it went, also after the sharing ended", async () => {
    const { owner, project, shared, filled } = await sharedWith(async (person, root) => {
      const main = await task(person, root, { name: "Sketch" });
      await person.world.run(() => writePageTextBlocks(pool, main, ["Lines"]));
      return main;
    });
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM docs WHERE tenant_id = $1 AND item_id = $2",
      [shared.spaceId, filled],
    );
    const docId = rows[0]?.id ?? "";
    const user = { userId: owner.userId, personalTenantId: owner.tenantId };

    await moveOut(owner, filled, null);

    const where = () => runAsSystem("test", () => locateMovedDocument(pool, user, shared.spaceId, docId));
    expect(await where()).toEqual({ itemId: filled, movedTo: null });
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
    expect(await where()).toEqual({ itemId: filled, movedTo: null });
  });

  it.each(["before", "during"])("keeps a member's write made %s the move or refuses it", async (when) => {
    const { owner, shared, filled } = await sharedWith((person, root) => task(person, root, { name: "Old name" }));
    const world = await spaceWorld(pool, shared);
    const rename = () =>
      asEditor(shared, () =>
        world.cp.updateItem({
          databaseId: world.databaseId("tasks"),
          itemId: filled,
          propertiesPatch: { name: "New name" },
        }),
      );
    const writes: Promise<string>[] = [];
    let moving = pool;
    if (when === "before") await rename();
    else {
      // The person's tenant is entered second, so every lock of the space is held by then.
      let inMove = false;
      let entered = 0;
      moving = afterEachStatement(pool, async (statement) => {
        if (statement.includes("set_config('lock_timeout'")) inMove = true;
        if (!inMove || !statement.includes("set_config('app.tenant_id'") || ++entered !== 2) return;
        writes.push(
          rename().then(
            () => "written",
            () => "refused",
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
    }

    await move(owner, filled, null, false, moving);

    expect(await tenantsOf(filled)).toEqual([owner.tenantId]);
    const name = (await rowsOf(filled))[0]?.properties.name;
    if (when === "before") expect(name).toBe("New name");
    else expect([...(await Promise.all(writes)), name]).toEqual(["refused", "Old name"]);
  });
});

describe("each kind that a shared project holds", () => {
  it("is refused between two shared projects and moves out to the owner", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => {
      const linked = (moduleId: string, name: string) =>
        person.world.newLinkedItem(moduleId, "project", root, {
          name,
          ...(moduleId === "events" && { date: "2027-02-01" }),
        });
      const subproject = await person.world.newProject({ name: "Shed" });
      await person.world.addSubproject(root, subproject);
      return {
        task: await linked("tasks", "Rake"),
        event: await linked("events", "Harvest"),
        file: await person.world.newLinkedItem("files", "projects", root, { name: "plan" }),
        transcript: await linked("transcripts", "Talk"),
        subproject,
      };
    });
    const second = await secondShared(owner);
    const items = Object.values(filled);
    const notShareable = { code: "item_not_shareable", details: { reason: null, events: [] } };
    const before = await written(owner.tenantId, shared.spaceId, second.shared.spaceId);

    for (const id of items) {
      await expect(move(owner, id, second.project), id).rejects.toMatchObject(notShareable);
      await expect(move(owner, id, second.project, true), id).rejects.toMatchObject(notShareable);
      await expect(move(owner, id, null, true), id).resolves.toMatchObject({ kind: "preview" });
    }
    expect(await written(owner.tenantId, shared.spaceId, second.shared.spaceId)).toEqual(before);

    for (const id of items) await moveOut(owner, id, null);
    for (const id of items) expect(await tenantsOf(id), id).toEqual([owner.tenantId]);
  });
});

/** A second shared project of the same owner. */
async function secondShared(owner: ShareOwner) {
  const project = await owner.world.newProject({ name: "Orchard" });
  return { project, shared: await shareWithEditor(adminPool, pool, owner, project) };
}

/** A task with a page, so its move out is prepared and runs in the job. */
async function movePrepared() {
  const { owner, project, shared, filled } = await sharedWith(async (person, root) => {
    const main = await task(person, root, { name: "Prune roses" });
    await person.world.run(() => writePageTextBlocks(pool, main, ["Before winter"]));
    return main;
  });
  const transferId = await accepted(owner, filled, null);
  return { owner, project, shared, task: filled, transferId };
}

const failingMove = (error: Error): TransferSteps => ({
  ...TRANSFER_STEPS,
  itemOut: {
    ...TRANSFER_STEPS.itemOut,
    move: {
      name: "failing",
      run: async () => {
        throw error;
      },
    },
  },
});

async function runToEnd(transferId: string, steps?: TransferSteps): Promise<void> {
  for (let run = 0; run < 14; run += 1) {
    await adminPool.query("UPDATE project_transfers SET lease_until = now() - interval '1 second' WHERE id = $1", [
      transferId,
    ]);
    await runTransfer(pool, transferId, steps);
  }
}

describe("a move out that was accepted", () => {
  it.each([
    ["uses up its attempts", new Error("The step failed")],
    ["meets a full disk", Object.assign(new Error("No space left"), { code: "ENOSPC" })],
  ])("leaves the item and tells its owner once when it %s, by a job that died too", async (_what, error) => {
    const { owner, shared, task: main, transferId } = await movePrepared();

    for (let commits = 1; commits <= 8; commits += 1) {
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
      await runTransfer(stoppingAfterCommit(pool, commits), transferId, failingMove(error)).catch(() => undefined);
    }
    await runToEnd(transferId, failingMove(error));

    expect(await transferStates(main)).toEqual(["failed"]);
    expect(await tenantsOf(main)).toEqual([shared.spaceId]);
    expect(await notices(owner.tenantId)).toEqual([
      {
        title: "It could not be moved",
        body: '"Prune roses" stayed where it was. You can try to move it again.',
        link_href: `?page=item&id=${main}&database=tasks&space=${shared.spaceId}`,
      },
    ]);
    expect(await notices(shared.editor.tenantId)).toEqual([]);
    expect(await count("docs WHERE tenant_id = $1 AND detached_item_id = $2", [owner.tenantId, main])).toBe(1);
  });

  it("tells nothing about a move that succeeded after two failed attempts", async () => {
    const { owner, task: main, transferId } = await movePrepared();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await runTransfer(pool, transferId, failingMove(new Error("The step failed")));
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    }

    await runToEnd(transferId);

    expect(await tenantsOf(main)).toEqual([owner.tenantId]);
    expect(await notices(owner.tenantId)).toEqual([]);
  });

  it("tells nothing about an item that is in the trash", async () => {
    const { owner, shared, task: main, transferId } = await movePrepared();
    const world = await spaceWorld(pool, shared);
    await asOwner(owner, shared.spaceId, () => world.cp.softDeleteItem(world.databaseId("tasks"), main));

    await runToEnd(transferId, failingMove(new Error("The step failed")));

    expect(await notices(owner.tenantId)).toEqual([]);
  });

  it("tells nothing once the sharing has ended", async () => {
    const { owner, project, task: main, transferId } = await movePrepared();
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);

    await runToEnd(transferId);

    expect(await transferStates(main)).toEqual(["cancelled"]);
    expect(await tenantsOf(main)).toEqual([owner.tenantId]);
    expect(await notices(owner.tenantId)).toEqual([]);
  });

  it("has the item in exactly one tenant after every commit of the job, and ends with its owner", async () => {
    let last = 1;
    for (let commits = 1; commits <= last; commits += 1) {
      const { owner, task: main, transferId } = await movePrepared();
      await runTransfer(stoppingAfterCommit(pool, commits), transferId).catch(() => undefined);
      expect(await tenantsOf(main), `stopped after ${commits}`).toHaveLength(1);
      const state = (await transferStates(main))[0];
      if (state !== "done") last = commits + 1;

      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
      if (state !== "done") await runTransferStrictly(pool, transferId);
      expect(await tenantsOf(main), `after ${commits}`).toEqual([owner.tenantId]);
      expect(await notices(owner.tenantId)).toEqual([]);
    }
    expect(last).toBeGreaterThan(5);
  }, 600_000);

  it("enters the space and then the person's tenant once each in the transaction of the move", async () => {
    const { owner, shared, task: main, transferId } = await movePrepared();
    const entered: unknown[] = [];
    let inMove = false;
    const logging = afterEachStatement(pool, async (statement) => {
      if (statement.includes("set_config('lock_timeout'")) inMove = true;
      if (statement === "COMMIT") inMove = false;
      if (inMove && statement.includes("set_config('app.tenant_id'")) entered.push(statement);
    });

    await runTransferStrictly(logging, transferId);

    expect(await tenantsOf(main)).toEqual([owner.tenantId]);
    expect(await tenantsOf(shared.spaceId)).toEqual([]);
    expect(entered).toHaveLength(2);
  });
});
