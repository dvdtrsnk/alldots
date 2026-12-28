// A single item moved from one shared project of a person into another: what crosses, what stays where it was, what the
// person keeps, and what happens when the move cannot be made. The move is the production one, on a runtime-role pool.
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
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { locateMovedDocument } from "../projectTransfer/locateMovedItem.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { addMailAccount, copyConversations, receiveMail } from "../testSupport/projectMailFixtures.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { createTaskHabitEnableRouteHandler } from "../tasks/taskHabitRoutes.js";
import { afterEachStatement, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  writeDiaryLinks,
} from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import {
  copyIn,
  endA,
  findStrings,
  memberWorksInA,
  OWNED,
  PLANTED,
  shareA,
  twoProjects,
} from "../testSupport/returnedContentFixtures.js";
import { TRANSFER_TABLES } from "../projectTransfer/transferTables.js";
import { createFullProject } from "../testSupport/projectMoveFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let files: LocalFsBlobStorageWriter;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "alldots-move-between-"));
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

/** A second shared project of the same owner. */
async function secondShared(owner: ShareOwner) {
  const project = await owner.world.newProject({ name: "Orchard" });
  return { project, shared: await shareWithEditor(adminPool, pool, owner, project) };
}

/** A shared project with what `fill` puts into it, and a second one of the same owner. */
async function twoShared<T>(fill: (owner: ShareOwner, project: string) => Promise<T>) {
  const from = await sharedWith(fill);
  return { ...from, to: await secondShared(from.owner) };
}

/** Every row of a tenant in the tables that a move may write. */
async function rowsIn(tenantId: string, but: readonly string[]) {
  const rows: unknown[] = [];
  for (const [table, column] of [
    ["items", "id"],
    ["item_relations", "item_a"],
  ] as const) {
    // The names of this list are what is interpolated.
    const result = await adminPool.query(
      `SELECT * FROM ${table} WHERE tenant_id = $1 AND ${column} <> ALL($2::uuid[]) ORDER BY id`,
      [tenantId, but],
    );
    rows.push(result.rows);
  }
  return rows;
}

const setPrivateNote = (owner: ShareOwner, spaceId: string, itemId: string, note: string) =>
  asOwner(owner, spaceId, () =>
    createChokePoint(pool).setPersonalValues({ itemId, values: { privateNote: note } }, owner.userId, owner.userId),
  );

describe("a task and a subproject moved between two shared projects", () => {
  it("leaves the first with all of it, and nothing else of it changes", async () => {
    const { owner, shared, to, filled } = await twoShared(filledProject);
    const gone = [filled.main, filled.series, filled.sub, filled.file, filled.subproject, filled.inSubproject];
    await setPrivateNote(owner, shared.spaceId, filled.main, "Only mine");
    const editorWorld = await spaceWorld(pool, shared);
    await asEditor(shared, () =>
      editorWorld.cp.setPersonalValues(
        { itemId: filled.main, values: { privateNote: "The editor's" } },
        shared.editor.userId,
        shared.editor.userId,
      ),
    );
    const before = await written(owner.tenantId, shared.spaceId, to.shared.spaceId);
    for (const id of [filled.main, filled.series, filled.subproject]) {
      await expect(move(owner, id, to.project, true)).resolves.toMatchObject({
        kind: "preview",
        changesAudience: true,
      });
    }
    expect(await written(owner.tenantId, shared.spaceId, to.shared.spaceId)).toEqual(before);
    const staying = await rowsIn(shared.spaceId, gone);

    await moveOut(owner, filled.main, to.project);
    await moveOut(owner, filled.series, to.project);
    await moveOut(owner, filled.subproject, to.project);

    for (const id of gone) expect(await tenantsOf(id), id).toEqual([to.shared.spaceId]);
    const after = await rowsIn(shared.spaceId, gone);
    expect(after[0]).toEqual(staying[0]);
    expect(await projectsOf(filled.main)).toEqual([to.project]);
    const { rows: assigned } = await adminPool.query<{ assignees: unknown }>(
      "SELECT properties -> 'assignees' AS assignees FROM items WHERE id = ANY($1::uuid[])",
      [[filled.main, filled.series, filled.sub, filled.inSubproject]],
    );
    expect(assigned.map((row) => row.assignees)).toEqual(Array(4).fill([owner.userId]));
    expect(await findStrings(adminPool, to.shared.spaceId, ["Only mine"])).not.toHaveLength(0);
    expect(await findStrings(adminPool, to.shared.spaceId, ["The editor's"])).toHaveLength(0);
    expect(await findStrings(adminPool, shared.spaceId, ["Only mine"])).toHaveLength(0);
    expect(await count("docs WHERE tenant_id = $1 AND item_id = $2", [to.shared.spaceId, filled.main])).toBe(1);
    expect(
      await count("task_recurrence WHERE tenant_id = $1 AND item_id = $2", [to.shared.spaceId, filled.series]),
    ).toBe(1);
    expect(await transferStates(filled.main)).toEqual(["done"]);
  });

  it("takes a person with an original to the second project, and a link to one without an original stays the owner's", async () => {
    const { owner, shared, to, filled } = await twoShared(async (person, root) => {
      const main = await task(person, root, { name: "Prune" });
      const adam = await item(person, "people", { name: "Adam" });
      await person.world.link("tasks", "people", main, adam);
      return { main, adam };
    });
    const world = await spaceWorld(pool, shared);
    const brought = await asEditor(shared, () =>
      world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Cyril" } }),
    );
    await asOwner(owner, shared.spaceId, async () => {
      const people = (await world.cp.listProperties(world.databaseId("tasks"))).find((p) => p.key === "people");
      if (!people) throw new Error("The space has no people of a task");
      await world.cp.createRelation({
        relationPropertyId: people.id,
        callerItemId: filled.main,
        targetItemId: brought.id,
      });
    });

    await moveOut(owner, filled.main, to.project);

    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Adam'", [to.shared.spaceId])).toBe(1);
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Cyril'", [to.shared.spaceId])).toBe(0);
    expect(
      await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [
        to.shared.spaceId,
        filled.main,
      ]),
    ).toBeGreaterThanOrEqual(2);
    expect(
      await count("personal_space_links WHERE tenant_id = $1 AND item_a = $2 AND item_b = $3", [
        owner.tenantId,
        filled.main,
        brought.id,
      ]),
    ).toBe(1);

    await runTransferStrictly(pool, (await endShare(pool, owner, to.project)).id);
    expect(await tenantsOf(filled.main)).toEqual([owner.tenantId]);
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Adam'", [owner.tenantId])).toBe(1);
  });
});

/** The statements of the move's transaction, by the tenant they ran in: the source, the person's own, the target. */
async function statementsOfMove(person: ShareOwner, itemId: string, projectId: string): Promise<string[][]> {
  const entered: string[][] = [];
  let inMove = false;
  const logging = afterEachStatement(pool, async (statement) => {
    if (statement.includes("set_config('lock_timeout'")) inMove = true;
    if (statement === "COMMIT") inMove = false;
    if (!inMove) return;
    if (statement.includes("set_config('app.tenant_id'")) entered.push([]);
    else entered.at(-1)?.push(statement);
  });
  const result = await move(person, itemId, projectId, false, logging);
  if (result.kind === "transfer") await runTransferStrictly(logging, result.transferId);
  return entered;
}

const writingStatement = /\b(INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_]+)/g;

function tablesOf(statements: readonly string[], verbs: readonly string[]): Set<string> {
  const tables = statements.flatMap((statement) =>
    [...statement.matchAll(writingStatement)]
      .filter(([, verb]) => verbs.includes(verb ?? ""))
      .map((match) => match[2] ?? ""),
  );
  return new Set(tables);
}

/** Enables the habit of the series for the person who is in scope. */
async function enableHabit(userId: string, taskId: string): Promise<void> {
  const { rows } = await adminPool.query<{ series_id: string }>(
    "SELECT series_id FROM task_recurrence WHERE item_id = $1",
    [taskId],
  );
  await createTaskHabitEnableRouteHandler(pool)({
    params: { seriesId: rows[0]?.series_id ?? "" },
    identity: { user: { id: userId } },
  });
}

describe("the person's own of a task that moves", () => {
  it("is there once and for them alone, and what another member had is nowhere in the target", async () => {
    const { owner, shared, to, filled } = await twoShared(async (person, root) => {
      const series = await task(person, root, { name: "Sweep", date: "2027-03-01" });
      await person.world.run(() =>
        createTaskRecurrenceSetRouteHandler(pool)({
          params: { id: series },
          body: { preset: "daily" },
          identity: { user: { id: person.userId } },
        }),
      );
      return series;
    });
    for (const tenantId of [owner.tenantId, shared.editor.tenantId]) {
      await setAppModulesForTest(pool, tenantId, { habits: true });
    }
    const own = (userId: string, note: string) =>
      createChokePoint(pool).setPersonalValues(
        { itemId: filled, values: { privateNote: note, notifications: true } },
        userId,
        userId,
      );
    await asOwner(owner, shared.spaceId, async () => {
      await own(owner.userId, "Mine alone");
      await enableHabit(owner.userId, filled);
    });
    await asEditor(shared, async () => {
      await own(shared.editor.userId, "Theirs alone");
      await enableHabit(shared.editor.userId, filled);
    });
    await moveOut(owner, filled, to.project);

    const theirs = async (table: string, userId: string) =>
      count(`${table} WHERE tenant_id = $1 AND user_id = $2`, [to.shared.spaceId, userId]);
    expect(await theirs("member_property_values", owner.userId)).toBe(2);
    expect(await theirs("member_property_values", shared.editor.userId)).toBe(0);
    expect(await theirs("task_habits", owner.userId)).toBe(1);
    expect(await theirs("task_habits", shared.editor.userId)).toBe(0);
    expect(await findStrings(adminPool, to.shared.spaceId, ["Mine alone"])).toHaveLength(1);
    expect(await findStrings(adminPool, to.shared.spaceId, ["Theirs alone"])).toEqual([]);
    expect(await findStrings(adminPool, shared.spaceId, ["Mine alone"])).toEqual([]);
  });
});

describe("the people a moved task takes along", () => {
  it("are made from their originals, never from what the first project had, and one without an original stays", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const world = await twoProjects(adminPool, pool, owner, { personInB: false });
    const a = await shareA(adminPool, pool, world);
    await memberWorksInA(pool, a);
    const b = await shareWithEditor(adminPool, pool, owner, world.projectB);
    const task = await asEditor(a.shared, () =>
      a.space.cp.createItem({ databaseId: a.space.databaseId("tasks"), properties: { name: "Call Petra" } }),
    );
    const brought = await asEditor(a.shared, () =>
      a.space.cp.createItem({ databaseId: a.space.databaseId("people"), properties: { name: "Cyril" } }),
    );
    await asOwner(owner, a.shared.spaceId, async () => {
      const tasks = a.space.databaseId("tasks");
      const properties = await a.space.cp.listProperties(tasks);
      const id = (key: string) => properties.find((property) => property.key === key)?.id ?? "";
      for (const [key, target] of [
        ["project", world.projectA],
        ["people", a.person],
        ["people", brought.id],
      ] as const) {
        await a.space.cp.createRelation({ relationPropertyId: id(key), callerItemId: task.id, targetItemId: target });
      }
    });

    await moveOut(owner, task.id, world.projectB);

    expect(await tenantsOf(task.id)).toEqual([b.spaceId]);
    expect(await findStrings(adminPool, b.spaceId, [...Object.values(PLANTED), "Cyril"])).toEqual([]);
    const shown = await findStrings(adminPool, b.spaceId, [OWNED.note, OWNED.phone]);
    expect(new Set(shown.map((found) => found.text))).toEqual(new Set([OWNED.note, OWNED.phone]));
    expect(
      await count("personal_space_links WHERE tenant_id = $1 AND item_a = $2 AND item_b = $3", [
        owner.tenantId,
        task.id,
        brought.id,
      ]),
    ).toBe(1);
  });

  it.each(["before", "during"])(
    "uses the copy the target has, unchanged, also one it got %s the move",
    async (when) => {
      const owner = await newShareOwner(adminPool, pool);
      const world = await twoProjects(adminPool, pool, owner, { personInB: when === "before" });
      const a = await shareA(adminPool, pool, world);
      const b = await shareWithEditor(adminPool, pool, owner, world.projectB);
      const task = await asEditor(a.shared, () =>
        a.space.cp.createItem({ databaseId: a.space.databaseId("tasks"), properties: { name: "Call Petra" } }),
      );
      await asOwner(owner, a.shared.spaceId, async () => {
        const properties = await a.space.cp.listProperties(a.space.databaseId("tasks"));
        const id = (key: string) => properties.find((property) => property.key === key)?.id ?? "";
        const relate = (key: string, target: string) =>
          a.space.cp.createRelation({ relationPropertyId: id(key), callerItemId: task.id, targetItemId: target });
        await relate("project", world.projectA);
        await relate("people", a.person);
      });
      const copies = () => count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Petra Green'", [b.spaceId]);
      const base = async () =>
        (
          await adminPool.query(
            "SELECT copy_id, base FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
            [b.spaceId, world.person],
          )
        ).rows;
      let kept = await base();
      let moving = pool;
      if (when === "during") {
        let once = false;
        moving = afterEachStatement(pool, async (statement) => {
          if (once || !statement.includes("set_config('lock_timeout'")) return;
          once = true;
          await runAsSystem("test", () =>
            owner.world.run(() => owner.world.link("projects", "people", world.projectB, world.person)),
          ).catch(() => undefined);
        });
      }

      const result = await move(owner, task.id, world.projectB, false, moving);
      if (result.kind === "transfer") await runTransferStrictly(moving, result.transferId);

      expect(await tenantsOf(task.id)).toEqual([b.spaceId]);
      expect(await copies()).toBe(1);
      if (when === "before") expect(await base()).toEqual(kept);
      else kept = await base();
      expect(kept).toHaveLength(1);
      expect(await copyIn(adminPool, b, world.person)).toBeDefined();
    },
  );

  it("is not held by the second project's ending, with its note and diary link once, whichever ends first", async () => {
    for (const first of ["target", "source"] as const) {
      const { owner, project, to, filled } = await twoShared(async (person, root) => {
        const main = await task(person, root, { name: "Plant" });
        const known = await item(person, "people", { name: "Berta" });
        await person.world.link("tasks", "people", main, known);
        const entry = await person.world.run(() =>
          withTransaction(pool, async (client) => {
            const day = await getOrCreateJournalItem(
              client,
              person.world.databaseId("journal"),
              "day",
              new Date("2027-01-04T12:00:00Z"),
              "Europe/Prague",
            );
            return day.id;
          }),
        );
        await person.world.run(() => writeDiaryLinks(pool, entry, [main]));
        return main;
      });
      await setPrivateNote(owner, (await rowsOf(filled))[0]?.tenant_id ?? "", filled, "Only mine");
      await moveOut(owner, filled, to.project);

      if (first === "source") await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
      await runTransferStrictly(pool, (await endShare(pool, owner, to.project)).id);
      if (first === "target") await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);

      expect(await tenantsOf(filled), first).toEqual([owner.tenantId]);
      expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Berta'", [owner.tenantId])).toBe(1);
      expect(await findStrings(adminPool, owner.tenantId, ["Only mine"]), first).toHaveLength(1);
      expect(await findStrings(adminPool, owner.tenantId, [`alldots://items/${filled}`]), first).not.toHaveLength(0);
      expect(
        await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [owner.tenantId, filled]),
      ).toBe(2);
    }
  });
});

it("gives a subproject an option of its own where the target has the key with another label", async () => {
  const { owner, shared, to, filled } = await twoShared(async (person, root) => {
    const subproject = await person.world.newProject({ name: "Sort" });
    await person.world.addSubproject(root, subproject);
    return subproject;
  });
  /** Gives the item of the space a tag with the label "Area", and answers the property and the option. */
  const tag = async (space: typeof shared, itemId: string) => {
    const world = await spaceWorld(pool, space);
    return asOwner(owner, space.spaceId, async () => {
      const projects = world.databaseId("projects");
      const tags = (await world.cp.listProperties(projects)).find((property) => property.key === "tags");
      if (!tags) throw new Error("Projects has no tags");
      const { key: optionKey } = await world.cp.addPropertyOption(tags.id, { label: "Area" });
      await world.cp.updateItem({ databaseId: projects, itemId, propertiesPatch: { tags: [optionKey] } });
      return { world, propertyId: tags.id, key: optionKey };
    });
  };
  await tag(shared, filled);
  const theirs = await tag(to.shared, to.project);
  await asOwner(owner, to.shared.spaceId, () =>
    theirs.world.cp.updatePropertyOption(theirs.propertyId, theirs.key, { label: "Elsewhere" }, "en"),
  );

  await moveOut(owner, filled, to.project);

  const tagsOf = async (id: string) => z.array(z.string()).parse((await rowsOf(id))[0]?.properties.tags);
  expect(await tagsOf(to.project)).toEqual([theirs.key]);
  expect((await tagsOf(filled))[0]).not.toBe(theirs.key);
});

/**
 * Every table the take of a set reads or deletes, with `null` where the step of the target writes it and the reason
 * where it does not.
 */
const TAKEN: Readonly<Record<string, string | null>> = {
  agent_database_grants: null,
  blobs: null,
  bound_event_kept_days: "the days of a binding that ends stay with the source",
  bound_event_push_state: null,
  bound_event_remote_state: "kept in the person's tenant and re-keyed there",
  bound_event_sync_records: "what the source's bindings sent ends with them",
  calendar_event_push_state: "a space has no account calendar",
  databases: null,
  doc_history_updates: null,
  doc_snapshot_history: null,
  doc_snapshots: null,
  doc_updates: null,
  docs: null,
  event_calendar_facts: null,
  event_days_elsewhere: null,
  event_merge_proposals: "kept in the person's tenant and re-keyed there",
  event_remote_state: "a space has no account calendar",
  idempotency_keys: null,
  item_automation: null,
  item_origins: null,
  item_relations: null,
  item_search_index: "built again by the search job of the target",
  items: null,
  member_calendar_addresses: "written by the sync of the member's calendar",
  member_property_values: null,
  project_agent_guidance: null,
  project_agent_guidance_versions: null,
  project_heartbeats: null,
  project_kept_dates: null,
  project_mail_signals: null,
  project_mcp_grants: "parked in the person's tenant and re-keyed there",
  properties: null,
  recording_requests: null,
  relation_definitions: null,
  rollup_dependencies: null,
  shared_companion_events: null,
  shared_event_mail: "kept in the person's tenant and re-keyed there",
  task_habits: null,
  task_recurrence: null,
  transcript_action_item_states: null,
  value_link_sources: null,
  value_links: null,
  view_items: null,
  views: null,
};

describe("what the step of the target writes", () => {
  it("answers for every table a take of a set can touch", () => {
    const taken = [...TRANSFER_TABLES].filter(([, entry]) => entry.class !== "stays").map(([name]) => name);
    expect(Object.keys(TAKEN).sort()).toEqual(taken.sort());
  });
});

/** How many rows of the tenant each table of the move holds. */
async function storedRows(tenantId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of new Set([...Object.keys(TAKEN), ...TRANSFER_TABLES.keys()])) {
    // The names are those of the lists of the move.
    counts.set(table, await count(`${table} WHERE tenant_id = $1`, [tenantId]));
  }
  return counts;
}

describe("what the move of a whole project does in each tenant", () => {
  let statements: string[][];
  let owner: ShareOwner;
  let changed: { table: string; gone: boolean; came: boolean }[];

  beforeAll(async () => {
    owner = await newShareOwner(adminPool, pool);
    const project = await createFullProject(pool, owner.world);
    const from = await shareWithEditor(adminPool, pool, owner, project.projects.parent);
    const to = await secondShared(owner);
    const counts = async () => [await storedRows(from.spaceId), await storedRows(to.shared.spaceId)];
    const [sourceBefore, targetBefore] = await counts();
    statements = await statementsOfMove(owner, project.projects.root, to.project);
    const [source, target] = await counts();
    changed = [...(source ?? new Map<string, number>())].map(([table, rows]) => ({
      table,
      gone: rows < (sourceBefore?.get(table) ?? 0),
      came: (target?.get(table) ?? 0) > (targetBefore?.get(table) ?? 0),
    }));
  });

  it("writes in the target every table it takes rows of, but those with a reason", () => {
    const lost = changed.filter(({ table, gone, came }) => gone && !came && typeof TAKEN[table] !== "string");
    expect(lost.map(({ table }) => table)).toEqual([]);
    expect(changed.filter(({ gone }) => gone).map(({ table }) => table)).toEqual(
      expect.arrayContaining(["items", "item_relations", "task_recurrence", "value_links", "project_kept_dates"]),
    );
  });

  it("enters each tenant once and writes no item, page or blob in the person's own", () => {
    expect(statements).toHaveLength(3);
    const kept = tablesOf(statements[1] ?? [], ["INSERT INTO", "UPDATE", "DELETE FROM"]);
    const content = ["items", "item_relations", "blobs", "docs", "doc_updates", "doc_snapshots", "databases"];
    expect(content.filter((table) => kept.has(table))).toEqual([]);
  });
});
