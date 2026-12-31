// A single item moved out of a shared project into its owner's own tenant: what leaves with it, what stays in the space,
// and what the person is told when a move that was accepted does not happen. The move is the production one, on a
// runtime-role pool.
import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import * as Y from "yjs";
import { z } from "zod";
import { readPageBlocks } from "@alldots/block-model";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { locateMovedDocument } from "../projectTransfer/locateMovedItem.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import {
  addMailAccount,
  copyConversations,
  endSharing,
  receiveMail,
  sharedProjectWithEditorMail,
  shownConversations,
} from "../testSupport/projectMailFixtures.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { afterEachStatement, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { ingestUploadedFileWithTransaction } from "../blobs/fileUploadStore.js";
import { recordRecordingIntake } from "../transcription/recordingIntake.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { addAgentSetup, asOwner as inOwnTenant } from "../testSupport/projectMoveAgentFixtures.js";
import { addThreadToSpaceProject } from "../mail/sharedMail/threadSharing.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { insertSpaceHandoff, markSpaceHandoffRunning } from "../semp/sempSpaceHandoffsStore.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  writeDiaryLinks,
} from "../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { findStrings } from "../testSupport/returnedContentFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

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

/** `sql` is only ever literal text of this file; every value goes through `params`. */
async function count(sql: string, params: unknown[]): Promise<number> {
  // The literal fragment of the caller is what is interpolated.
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

async function pageTexts(itemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ state: Buffer }>(
    `SELECT s.state FROM docs d JOIN doc_snapshots s ON s.doc_id = d.id WHERE d.item_id = $1
     UNION ALL
     SELECT u.update FROM docs d JOIN doc_updates u ON u.doc_id = d.id WHERE d.item_id = $1`,
    [itemId],
  );
  const doc = new Y.Doc();
  for (const row of rows) Y.applyUpdate(doc, row.state);
  return readPageBlocks(doc).map((block) =>
    block.type === "page" ? "" : block.text.map((run) => run.insert).join(""),
  );
}

describe("a move out of a shared project", () => {
  it("takes each item with what hangs on it to the owner alone, and leaves the rest as it was", async () => {
    const { owner, project, shared, filled } = await sharedWith(filledProject);
    const { main, series, sub, file, other, subproject, inSubproject, staying } = filled;
    const own = await owner.world.newProject({ name: "Own" });
    const moved = [main, series, sub, file, other, subproject, inSubproject];
    for (const id of moved) expect(await tenantsOf(id)).toEqual([shared.spaceId]);
    const kept = await itemsBut(shared.spaceId, moved);
    const prepared = () =>
      count("project_transfer_pages WHERE tenant_id = $1 AND item_id = $2", [owner.tenantId, main]);
    const stored = async (tenantId: string) => {
      const { rows } = await adminPool.query<{ storage_key: string }>(
        `SELECT b.storage_key FROM blobs b JOIN items i ON i.tenant_id = b.tenant_id
           AND i.properties -> 'file' ->> 'blobId' = b.id::text WHERE i.tenant_id = $1 AND i.id = $2`,
        [tenantId, file],
      );
      return existsSync(join(root, "files", rows[0]?.storage_key ?? "missing"));
    };
    const [spaceKey] = (
      await adminPool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE tenant_id = $1", [
        shared.spaceId,
      ])
    ).rows;
    expect(await prepared()).toBeGreaterThan(0);
    expect(await stored(shared.spaceId)).toBe(true);

    const before = await written(owner.tenantId, shared.spaceId);
    expect(await move(owner, main, own, true)).toMatchObject({
      kind: "preview",
      changesAudience: true,
      contents: { shared: { tasks: 2, lockedEvents: 0 }, connectedCalendarEvents: 0 },
    });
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
    expect(await prepared()).toBe(0);
    expect(await stored(owner.tenantId)).toBe(true);
    expect(await count("blobs WHERE tenant_id = $1", [shared.spaceId])).toBe(0);
    expect(existsSync(join(root, "files", spaceKey!.storage_key))).toBe(false);
    expect(await tenantsOf(staying)).toEqual([shared.spaceId]);
    expect(await tenantsOf(project)).toEqual([shared.spaceId]);
  });

  it("has the task, the private note, the link and each person once, also after the sharing ended", async () => {
    const { owner, project, shared, filled } = await sharedWith(async (person, root) => {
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
      return { main, known, entry };
    });
    const { main, known, entry } = filled;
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
    // The diary names a task by a link in its text, which keeps leading to it.
    const diary = await findStrings(adminPool, owner.tenantId, [`alldots://items/${main}`]);
    expect(diary).not.toHaveLength(0);
    expect(entry).toBeDefined();
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Berta'", [owner.tenantId])).toBe(1);
    expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'Cyril'", [owner.tenantId])).toBe(1);
    expect(
      await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [owner.tenantId, main]),
    ).toBe(2);
    const stored = await findStrings(adminPool, owner.tenantId, ["Only mine"]);
    expect(stored).toHaveLength(1);
  });

  it("gives a page that was moved into the project and written there back into its original", async () => {
    const { owner, project, shared } = await sharedWith(async () => {});
    const own = await item(owner, "tasks", { name: "Notes" });
    await owner.world.run(() => writePageTextBlocks(pool, own, ["Before"]));
    await moveOut(owner, own, project);
    await asOwner(owner, shared.spaceId, () => writePageTextBlocks(pool, own, ["There"]));

    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM docs WHERE tenant_id = $1 AND item_id = $2",
      [shared.spaceId, own],
    );
    const docId = rows[0]?.id ?? "";

    await moveOut(owner, own, null);

    const user = { userId: owner.userId, personalTenantId: owner.tenantId };
    expect(await runAsSystem("test", () => locateMovedDocument(pool, user, shared.spaceId, docId))).toEqual({
      itemId: own,
      movedTo: null,
    });

    expect(await tenantsOf(own)).toEqual([owner.tenantId]);
    expect(await pageTexts(own)).toEqual(["Before", "There"]);
    expect(await count("docs WHERE detached_item_id = $1 AND tenant_id = $2", [own, owner.tenantId])).toBe(0);
    expect(await count("docs WHERE item_id = $1", [own])).toBe(1);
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

  it("keeps a copied file that was changed in the project as a file of its own, linked to its task", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => {
      const sub = await person.world.newProject({ name: "Shelf" });
      await person.world.addSubproject(root, sub);
      const main = await task(person, sub, { name: "Read" });
      const file = await fileWith(person, "draft.txt");
      await person.world.link("tasks", "files", main, file);
      const outside = await item(person, "tasks", { name: "Elsewhere" });
      await person.world.link("tasks", "files", outside, file);
      return { sub, main, file, outside };
    });
    const { sub, main, file, outside } = filled;
    const { rows: copies } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, file],
    );
    const copy = copies[0]?.copy_id ?? "";
    await adminPool.query(
      `UPDATE items SET properties = jsonb_set(properties, '{name}', '"final.txt"') WHERE tenant_id = $1 AND id = $2`,
      [shared.spaceId, copy],
    );

    await moveOut(owner, sub, null);

    const linked = (taskId: string, fileId: string) =>
      count("item_relations WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))", [
        owner.tenantId,
        taskId,
        fileId,
      ]);
    expect([await linked(main, copy), await linked(main, file)]).toEqual([1, 0]);
    expect([await linked(outside, file), await linked(outside, copy)]).toEqual([1, 0]);
  });

  it("takes an Event with a recording made of a copied file out with that file as one of its own", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => {
      const meeting = await person.world.newLinkedItem("events", "project", root, {
        name: "Meeting",
        date: "2027-01-07",
      });
      const file = await fileWith(person, "voice.m4a");
      await person.world.link("files", "projects", file, root);
      const outside = await item(person, "tasks", { name: "Elsewhere" });
      await person.world.link("tasks", "files", outside, file);
      return { meeting, file };
    });
    const { meeting, file } = filled;
    const { rows: copies } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, file],
    );
    const copy = copies[0]?.copy_id ?? "";
    const world = await spaceWorld(pool, shared);
    const { result } = await asEditor(shared, () =>
      ingestUploadedFileWithTransaction(
        pool,
        {
          filesDatabaseId: world.databaseId("files"),
          filename: "again.m4a",
          contentType: "audio/mp4",
          source: Readable.from([Buffer.from("voice.m4a")]),
          storageKeyPrefix: "files",
          maxBytes: 1024,
          storage: files,
        },
        (client, uploaded) =>
          recordRecordingIntake(client, { fileItemId: uploaded.item.id, eventId: meeting, recordedAt: null }),
      ),
    );
    expect([result.item.id, result.created]).toEqual([copy, false]);

    await moveOut(owner, meeting, null);

    expect([await tenantsOf(meeting), await tenantsOf(copy), await tenantsOf(file)]).toEqual([
      [owner.tenantId],
      [owner.tenantId],
      [owner.tenantId],
    ]);
    expect(
      await count("recording_requests WHERE tenant_id = $1 AND file_item_id = $2 AND event_item_id = $3", [
        owner.tenantId,
        copy,
        meeting,
      ]),
    ).toBe(1);
    expect(await count("tenants WHERE id = $1 AND status = 'active'", [shared.spaceId])).toBe(1);
  });

  it("turns a link of the owner's to a copy that folds into a link to the original", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => {
      const sub = await person.world.newProject({ name: "Shelf" });
      await person.world.addSubproject(root, sub);
      const main = await task(person, sub, { name: "Read" });
      const file = await fileWith(person, "sheet.txt");
      await person.world.link("tasks", "files", main, file);
      const outside = await item(person, "tasks", { name: "Elsewhere" });
      await person.world.link("tasks", "files", outside, file);
      const later = await item(person, "tasks", { name: "Later" });
      return { sub, main, file, outside, later };
    });
    const { sub, file, outside, later } = filled;
    const { rows: copies } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE tenant_id = $1 AND original_id = $2",
      [owner.tenantId, file],
    );
    const copy = copies[0]?.copy_id ?? "";
    // The pointer of the edge the other task has to the original, to the copy instead.
    await adminPool.query(
      `INSERT INTO personal_space_links
         (tenant_id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
       SELECT r.tenant_id, d.owner_module_id, p.key,
              CASE WHEN r.item_a = $3 THEN $5::uuid ELSE r.tenant_id END, CASE WHEN r.item_a = $3 THEN $6::uuid ELSE $4::uuid END,
              CASE WHEN r.item_b = $3 THEN $5::uuid ELSE r.tenant_id END, CASE WHEN r.item_b = $3 THEN $6::uuid ELSE $4::uuid END,
              '{}'
         FROM item_relations r
         JOIN relation_definitions rd ON rd.tenant_id = r.tenant_id AND rd.id = r.relation_definition_id
         JOIN properties p ON p.tenant_id = rd.tenant_id AND p.id = rd.property_id_a
         JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
        WHERE r.tenant_id = $1 AND (r.item_a, r.item_b) IN (($2, $3), ($3, $2))`,
      [owner.tenantId, outside, file, later, shared.spaceId, copy],
    );

    await moveOut(owner, sub, null);

    expect(await count("personal_space_links WHERE item_a = $1 OR item_b = $1", [copy])).toBe(0);
    expect(
      await count("item_relations WHERE tenant_id = $1 AND (item_a, item_b) IN (($2, $3), ($3, $2))", [
        owner.tenantId,
        later,
        file,
      ]),
    ).toBe(1);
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

describe("what came about in the shared project", () => {
  it("moves a page written there and a database whose trashed rows go along", async () => {
    const { owner, project, shared, filled } = await sharedWith(async (person, root) => {
      const holder = await task(person, root, { name: "Holder" });
      const bystander = await task(person, root, { name: "Bystander" });
      const { database, rows } = await person.world.run(async () => {
        const made = await person.world.cp.createDatabase({ name: "Log", parentItemId: holder });
        await person.world.cp.createProperty({ databaseId: made.id, key: "name", name: "Name", type: "title" });
        const create = async (name: string) =>
          (await person.world.cp.createItem({ databaseId: made.id, properties: { name } })).id;
        const before = await create("Trashed before");
        const later = await create("Trashed later");
        await person.world.cp.softDeleteItem(made.id, before);
        return { database: made.id, rows: [before, later] };
      });
      return { holder, bystander, database, rows };
    });
    const world = await spaceWorld(pool, shared);
    const written = await asOwner(owner, shared.spaceId, async () => {
      await world.cp.softDeleteItem(filled.database, filled.rows[1]!);
      const made = await world.cp.createItem({ databaseId: world.databaseId("tasks"), properties: { name: "New" } });
      const projects = (await world.cp.listProperties(world.databaseId("tasks"))).find((p) => p.key === "project");
      if (!projects) throw new Error("The space has no project of a task");
      await world.cp.createRelation({ relationPropertyId: projects.id, callerItemId: made.id, targetItemId: project });
      await writePageTextBlocks(pool, made.id, ["Written in the space"]);
      return made.id;
    });
    const { rows: docs } = await adminPool.query<{ id: string }>(
      "SELECT id FROM docs WHERE tenant_id = $1 AND item_id = $2",
      [shared.spaceId, written],
    );
    const docId = docs[0]!.id;

    await moveOut(owner, written, null);
    await moveOut(owner, filled.bystander, null);

    expect(await count("docs WHERE tenant_id = $1 AND item_id = $2", [owner.tenantId, written])).toBe(1);
    expect(await findStrings(adminPool, owner.tenantId, ["Written in the space"])).not.toHaveLength(0);
    const user = { userId: owner.userId, personalTenantId: owner.tenantId };
    expect(await runAsSystem("test", () => locateMovedDocument(pool, user, shared.spaceId, docId))).toEqual({
      itemId: written,
      movedTo: null,
    });
    expect(
      await count("databases WHERE tenant_id = $1 AND NOT overview_hidden AND name = 'Log'", [owner.tenantId]),
    ).toBe(0);

    await moveOut(owner, filled.holder, null);

    expect(await count("items WHERE tenant_id = $1 AND database_id = $2", [owner.tenantId, filled.database])).toBe(2);
    expect(await count("databases WHERE tenant_id = $1 AND name = 'Log'", [owner.tenantId])).toBe(1);
    expect(await count("items WHERE tenant_id = $1 AND database_id = $2", [shared.spaceId, filled.database])).toBe(0);
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
    expect(await count("databases WHERE tenant_id = $1 AND name = 'Log'", [owner.tenantId])).toBe(1);
  });

  it("keeps a day cancelled in the project out of the series that leaves", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) =>
      person.world.newLinkedItem("events", "project", root, {
        name: "Standup",
        date: "2027-01-06",
        timeFrom: "08:00",
        recurrence: { kind: "weekdays", days: ["wed"] },
      }),
    );
    const world = await spaceWorld(pool, shared);
    const [day, live] = await asOwner(owner, shared.spaceId, async () => {
      const cancelled = await openSeriesDay(pool, filled, "2027-01-13", owner.userId);
      await world.cp.softDeleteItem(world.databaseId("events"), cancelled);
      return [cancelled, await openSeriesDay(pool, filled, "2027-01-20", owner.userId)];
    });

    await moveOut(owner, filled, null);

    expect(await tenantsOf(day)).toEqual([owner.tenantId]);
    expect(await count("items WHERE id = $1 AND deleted_at IS NOT NULL", [day])).toBe(1);
    expect(await tenantsOf(live)).toEqual([owner.tenantId]);
  });

  it("sends the calendar a day cancelled in the project that had not reached it yet", async () => {
    const { owner, project, shared } = await sharedWith(async () => undefined);
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
    fake.putEvent(
      "work",
      remoteEvent("sync", { name: "Sync", date: "2027-01-06", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" }),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const synced = await syncedEventId(adminPool, owner.tenantId, "sync");
    const { eventId } = await runAsSystem("test", () =>
      bindSyncedEvent(pool, {
        userId: owner.userId,
        eventId: synced,
        spaceId: shared.spaceId,
        projectId: project,
        privateDetails: false,
      }),
    );
    const world = await spaceWorld(pool, shared);
    const day = await asOwner(owner, shared.spaceId, async () => {
      const opened = await openSeriesDay(pool, eventId, "2027-01-13", owner.userId);
      await world.cp.softDeleteItem(world.databaseId("events"), opened);
      return opened;
    });

    await moveOut(owner, eventId, null);
    for (const job of await queuedJobs(adminPool)) {
      if (job.task !== CORE_TASK_NAMES.CALENDAR_EVENT_PUSH || job.tenantId !== owner.tenantId) continue;
      await owner.world.run(() => handleCalendarEventPushTask(pool, job.payload, { adapters: fake.registry() }));
    }

    expect(fake.event("work", "sync").fields.exceptionDates).toEqual(["2027-01-13"]);
    expect(await tenantsOf(day)).toEqual([owner.tenantId]);
    expect(await count("items WHERE id = $1 AND deleted_at IS NOT NULL", [day])).toBe(1);
  });

  it("assigns an action item to nobody when its person stays", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) =>
      person.world.newLinkedItem("transcripts", "project", root, { name: "Standup" }),
    );
    const world = await spaceWorld(pool, shared);
    const brought = await asEditor(shared, () =>
      world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name: "Dana" } }),
    );
    await adminPool.query(
      `INSERT INTO transcript_action_item_states (tenant_id, transcript_item_id, action_item_id, state, owner_person_id)
       VALUES ($1, $2, 0, 'added', $3)`,
      [shared.spaceId, filled, brought.id],
    );

    await moveOut(owner, filled, null);

    const { rows } = await adminPool.query(
      "SELECT tenant_id, owner_person_id FROM transcript_action_item_states WHERE transcript_item_id = $1",
      [filled],
    );
    expect(rows).toEqual([{ tenant_id: owner.tenantId, owner_person_id: null }]);
  });

  it("skips on a series the days that are on the other side of the move", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => {
      const other = await person.world.newProject({ name: "Elsewhere" });
      await person.world.addSubproject(root, other);
      const beds = await person.world.newProject({ name: "Beds" });
      await person.world.addSubproject(root, beds);
      const current = await task(person, beds, { name: "Sweep", date: "2027-03-01" });
      await person.world.run(() =>
        createTaskRecurrenceSetRouteHandler(pool)({
          params: { id: current },
          body: { preset: "daily" },
          identity: { user: { id: person.userId } },
        }),
      );
      const stored = async (project: string, day: string) => {
        const id = await task(person, project, { name: "Sweep", date: day });
        await adminPool.query(
          `UPDATE items SET properties = properties || jsonb_build_object('occurrenceDate', $2::text,
              'seriesId', (SELECT series_id FROM task_recurrence WHERE item_id = $3))
            WHERE id = $1`,
          [id, day, current],
        );
        return id;
      };
      return { current, elsewhere: await stored(other, "2027-03-05"), alone: await stored(root, "2027-03-09") };
    });
    const skipped = async (tenantId: string) =>
      (
        await adminPool.query<{ days: string[] }>(
          "SELECT skipped_dates::text[] AS days FROM task_recurrence WHERE tenant_id = $1",
          [tenantId],
        )
      ).rows[0]?.days;

    await moveOut(owner, filled.alone, null);
    expect(await tenantsOf(filled.current)).toEqual([shared.spaceId]);
    expect(await skipped(shared.spaceId)).toContain("2027-03-09");

    await moveOut(owner, filled.current, null);
    expect(await tenantsOf(filled.elsewhere)).toEqual([shared.spaceId]);
    expect(await skipped(owner.tenantId)).toContain("2027-03-05");
  });

  it("keeps the owner's links into the space for what stayed, and forgets them for what left", async () => {
    const { owner, shared, filled } = await sharedWith(async (person, root) => ({
      moved: await task(person, root, { name: "Go" }),
      stays: await task(person, root, { name: "Stay" }),
    }));
    const link = (id: string) => `?page=item&id=${id}&space=${shared.spaceId}`;
    const notify = async (tenantId: string, linkHref: string, kind: string) => {
      const { rows } = await adminPool.query<{ id: string }>(
        `INSERT INTO notifications
           (tenant_id, user_id, kind, title, link_href, body, source_table, source_id, transition_instance)
         VALUES ($1, $2, $3, 'Kept', $4, '', 'items', gen_random_uuid(), 'one') RETURNING id`,
        [tenantId, owner.userId, kind, linkHref],
      );
      return rows[0]!.id;
    };
    await notify(owner.tenantId, link(filled.stays), "item_move_failed");
    await notify(owner.tenantId, link(filled.moved), "item_move_failed");
    // The space reported the task to the owner, whose phone got it.
    const reported = await notify(shared.spaceId, `?page=item&id=${filled.moved}`, "task_assigned");
    await adminPool.query(
      `WITH phone AS (INSERT INTO push_subscriptions (user_id, channel, platform, endpoint, p256dh, auth_secret)
           VALUES ($1, 'web_push', 'web', 'https://push.example.test/1', 'key', 'secret') RETURNING id)
       INSERT INTO push_deliveries (tenant_id, notification_id, push_subscription_id) SELECT $2, $3, id FROM phone`,
      [owner.userId, shared.spaceId, reported],
    );

    await moveOut(owner, filled.moved, null);

    expect(await tenantsOf(filled.moved)).toEqual([owner.tenantId]);
    expect((await notices(owner.tenantId)).map((notice) => notice.link_href).sort()).toEqual(
      [link(filled.stays), `?page=item&id=${filled.moved}`].sort(),
    );
    expect(await count("notifications WHERE tenant_id = $1 AND id = $2", [shared.spaceId, reported])).toBe(0);
    expect(await count("push_deliveries WHERE tenant_id = $1", [shared.spaceId])).toBe(0);
  });

  it("takes the agent setup of a subproject along, once however often it goes and comes", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Greenhouse" });
    await owner.world.addSubproject(project, subproject);
    await addAgentSetup(pool, owner, project);
    await addAgentSetup(pool, owner, subproject);
    const of = (tenantId: string, table: string, projectId: string, only = "true") =>
      count(`${table} WHERE tenant_id = $1 AND project_item_id = $2 AND ${only}`, [tenantId, projectId]);
    const setup = async (tenantId: string, projectId: string) => ({
      heartbeats: await of(tenantId, "project_heartbeats", projectId, "transferred_to IS NULL"),
      guidance: await of(tenantId, "project_agent_guidance", projectId),
      grants: await of(tenantId, "project_mcp_grants", projectId),
    });
    const leaves = await setup(owner.tenantId, subproject);
    expect(leaves.heartbeats).toBeGreaterThan(0);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    const stays = await setup(shared.spaceId, project);

    await moveOut(owner, subproject, null);

    expect(await setup(owner.tenantId, subproject)).toEqual(leaves);
    expect(await setup(shared.spaceId, subproject)).toEqual({ heartbeats: 0, guidance: 0, grants: 0 });
    expect(await of(shared.spaceId, "project_heartbeats", subproject, "enabled")).toBe(0);
    expect(await setup(shared.spaceId, project)).toEqual(stays);

    await moveOut(owner, subproject, project);
    await moveOut(owner, subproject, null);

    expect(await setup(owner.tenantId, subproject)).toEqual(leaves);
  });

  it("answers the hand-off to a project that left, and keeps the one to a staying project running", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Greenhouse" });
    await owner.world.addSubproject(project, subproject);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    const handOff = async (projectItemId: string) => {
      const threadId = randomUUID();
      await adminPool.query("INSERT INTO semp_threads (id, tenant_id, kind) VALUES ($1, $2, 'chat')", [
        threadId,
        owner.tenantId,
      ]);
      const handoffId = await inOwnTenant(pool, owner, (client) =>
        insertSpaceHandoff(client, { threadId, spaceTenantId: shared.spaceId, projectItemId }),
      );
      const run = await asOwner(owner, shared.spaceId, () =>
        createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "work", handoffId }),
      );
      await inOwnTenant(pool, owner, (client) => markSpaceHandoffRunning(client, handoffId, run.id));
      return handoffId;
    };
    const stateOf = async (handoffId: string) =>
      (await adminPool.query<{ state: string }>("SELECT state FROM semp_space_handoffs WHERE id = $1", [handoffId]))
        .rows[0]?.state;
    const left = await handOff(subproject);
    const stayed = await handOff(project);

    await moveOut(owner, subproject, null);

    expect(await stateOf(left)).toBe("error");
    expect(await stateOf(stayed)).toBe("running");
  });

  it("ends the links another member's mail had to a project that left, and keeps the others", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Orders" });
    await owner.world.addSubproject(project, subproject);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    const account = await addMailAccount(pool, shared.editor);
    const threads = [
      { to: subproject, ...(await receiveMail(pool, account, { id: "pots", day: 1 })) },
      { to: project, ...(await receiveMail(pool, account, { id: "soil", day: 2 })) },
    ];
    for (const { to, threadItemId } of threads) {
      await adminPool.query(
        `INSERT INTO personal_space_links
           (tenant_id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
         VALUES ($1, 'threads', 'project', $1, $2, $3, $4, '{}')`,
        [shared.editor.tenantId, threadItemId, shared.spaceId, to],
      );
    }

    await moveOut(owner, subproject, null);

    const { rows } = await adminPool.query<{ item_b: string }>(
      "SELECT item_b FROM personal_space_links WHERE tenant_id = $1",
      [shared.editor.tenantId],
    );
    expect(rows.map((row) => row.item_b)).toEqual([project]);
  });

  it("takes the conversations that show at a subproject", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Orders" });
    await owner.world.addSubproject(project, subproject);
    const account = await addMailAccount(pool, owner);
    const { threadItemId } = await receiveMail(pool, account, { id: "seeds", day: 1, file: true });
    await owner.world.link("threads", "project", threadItemId, subproject);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    await copyConversations(adminPool, pool);
    const mail = async (tenantId: string) => ({
      messages: await count("mail_message_meta WHERE tenant_id = $1", [tenantId]),
      bodies: await count(
        "item_search_index s JOIN mail_message_meta m USING (tenant_id, item_id) WHERE tenant_id = $1 AND s::text LIKE '%seeds%'",
        [tenantId],
      ),
      attachments: await count("mail_attachments WHERE tenant_id = $1", [tenantId]),
    });
    const whole = { messages: 1, bodies: 1, attachments: 1 };
    expect(await mail(shared.spaceId)).toEqual(whole);

    expect(await move(owner, subproject, null, true)).toMatchObject({
      contents: { shared: { mailThreads: 1 } },
    });
    await moveOut(owner, subproject, null);

    expect(await tenantsOf(subproject)).toEqual([owner.tenantId]);
    expect(await count("mail_threads WHERE tenant_id = $1", [shared.spaceId])).toBe(0);
    expect(await mail(shared.spaceId)).toEqual({ messages: 0, bodies: 0, attachments: 0 });
    expect(await mail(owner.tenantId)).toEqual(whole);
    const { rows: files } = await adminPool.query<{ storage_key: string }>(
      "SELECT b.storage_key FROM blobs b JOIN mail_attachments a ON a.tenant_id = b.tenant_id AND a.blob_id = b.id WHERE b.tenant_id = $1",
      [owner.tenantId],
    );
    expect(files.map((file) => existsSync(join(root, "mail", file.storage_key)))).toEqual([true]);
  });

  it.each([
    { has: "the owner's own", ownerHasIt: true },
    { has: "only another member's", ownerHasIt: false },
  ])("leaves a conversation that a staying project shows too, $has, and copies it out", async ({ ownerHasIt }) => {
    const owner = await newShareOwner(adminPool, pool);
    const editor = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Orders" });
    await owner.world.addSubproject(project, subproject);
    const message = { id: "seeds", day: 1, file: true };
    if (ownerHasIt) {
      const own = await receiveMail(pool, await addMailAccount(pool, owner), message);
      await owner.world.link("threads", "project", own.threadItemId, subproject);
    }
    const shared = await shareWithEditor(adminPool, pool, owner, project, editor);
    await copyConversations(adminPool, pool);
    const theirs = await receiveMail(pool, await addMailAccount(pool, editor), message);
    for (const projectId of ownerHasIt ? [project] : [subproject, project]) {
      await runInTenant(
        editor.tenantId,
        () =>
          addThreadToSpaceProject(pool, {
            userId: editor.userId,
            requestedThreadId: theirs.threadId,
            spaceId: shared.spaceId,
            projectId,
          }),
        editor.userId,
      );
      await copyConversations(adminPool, pool);
    }
    const mail = async (tenantId: string) => ({
      threads: await count("mail_threads WHERE tenant_id = $1", [tenantId]),
      messages: await count("mail_message_meta WHERE tenant_id = $1", [tenantId]),
      attachments: await count("mail_attachments WHERE tenant_id = $1", [tenantId]),
    });
    const shownAt = async (tenantId: string) =>
      (
        await adminPool.query<{ id: string }>(
          `SELECT p.id FROM mail_threads t
             JOIN item_relations r ON r.tenant_id = t.tenant_id AND t.item_id IN (r.item_a, r.item_b)
             JOIN items p ON p.tenant_id = r.tenant_id AND p.id IN (r.item_a, r.item_b)
             JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id AND d.owner_module_id = 'projects'
            WHERE t.tenant_id = $1 ORDER BY p.id`,
          [tenantId],
        )
      ).rows.map((row) => row.id);
    const whole = { threads: 1, messages: 1, attachments: 1 };
    expect(await mail(shared.spaceId)).toEqual(whole);
    expect(await shownAt(shared.spaceId)).toEqual([project, subproject].sort());

    expect(await move(owner, subproject, null, true)).toMatchObject({ contents: { shared: { mailThreads: 1 } } });
    await moveOut(owner, subproject, null);

    expect(await mail(shared.spaceId)).toEqual(whole);
    expect(await shownAt(shared.spaceId)).toEqual([project]);
    expect(
      await count("shared_mail_sources WHERE tenant_id = $1 AND project_item_id <> $2", [shared.spaceId, project]),
    ).toBe(0);
    expect(
      await count("shared_mail_sources WHERE tenant_id = $1 AND user_id = $2", [shared.spaceId, editor.userId]),
    ).toBe(1);
    expect(await mail(owner.tenantId)).toEqual(whole);
    expect(await shownAt(owner.tenantId)).toEqual([subproject]);

    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
  });
});

describe("a value taken over across what leaves and what stays", () => {
  /** A task that follows the people of the events it came from, each event with a person of its own. */
  async function following(events: number) {
    return sharedWith(async (person, root) => {
      const main = await task(person, root, { name: "Follow up" });
      const sources: { event: string; name: string }[] = [];
      for (const name of ["Erik", "Filip"].slice(0, events)) {
        const event = await person.world.newLinkedItem("events", "project", root, { name, date: "2027-02-01" });
        await person.world.link("events", "people", event, await item(person, "people", { name }));
        await person.world.link("tasks", "sourceEvents", main, event);
        sources.push({ event, name });
      }
      return { main, sources };
    });
  }

  const links = (tenantId: string, itemId: string) =>
    count("value_links WHERE tenant_id = $1 AND item_id = $2 AND property_key = 'people'", [tenantId, itemId]);

  const people = async (tenantId: string, itemId: string) =>
    (
      await adminPool.query<{ name: string }>(
        `SELECT p.properties ->> 'name' AS name FROM item_relations r
           JOIN items p ON p.tenant_id = r.tenant_id AND p.id IN (r.item_a, r.item_b)
           JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id AND d.owner_module_id = 'people'
          WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b) ORDER BY 1`,
        [tenantId, itemId],
      )
    ).rows.map((row) => row.name);

  it("ends the link of an item that stays when its only source leaves, keeping the value", async () => {
    const { owner, shared, filled } = await following(1);
    expect(await links(shared.spaceId, filled.main)).toBe(1);

    await moveOut(owner, filled.sources[0]!.event, null);

    expect(await links(shared.spaceId, filled.main)).toBe(0);
    expect(await people(shared.spaceId, filled.main)).toEqual(["Erik"]);
  });

  it("has the value of an item that stays computed from the source it has left", async () => {
    const { owner, shared, filled } = await following(2);
    await clearQueue(adminPool);

    await moveOut(owner, filled.sources[1]!.event, null);

    expect(await links(shared.spaceId, filled.main)).toBe(1);
    expect(
      (await queuedJobs(adminPool)).filter(
        (job) => job.task === CORE_TASK_NAMES.VALUE_LINKS_PROPAGATE && job.tenantId === shared.spaceId,
      ),
    ).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ sourceItemId: filled.sources[0]!.event }) }),
    ]);
  });

  it("keeps the link of a moved item whose source leaves with it", async () => {
    const { owner, filled } = await sharedWith(async (person, root) => {
      const subproject = await person.world.newProject({ name: "Stall" });
      await person.world.addSubproject(root, subproject);
      const main = await task(person, subproject, { name: "Follow up" });
      const event = await person.world.newLinkedItem("events", "project", subproject, {
        name: "Fair",
        date: "2027-02-01",
      });
      await person.world.link("events", "people", event, await item(person, "people", { name: "Erik" }));
      await person.world.link("tasks", "sourceEvents", main, event);
      return { subproject, main };
    });

    await moveOut(owner, filled.subproject, null);

    expect(await links(owner.tenantId, filled.main)).toBe(1);
    expect(
      await count(
        `value_link_sources s JOIN value_links l ON l.tenant_id = s.tenant_id AND l.id = s.link_id
           WHERE l.tenant_id = $1 AND l.item_id = $2 AND l.property_key = 'people'`,
        [owner.tenantId, filled.main],
      ),
    ).toBe(1);
  });

  it("leaves a moved item no link without the source that stayed", async () => {
    const { owner, shared, filled } = await following(1);

    await moveOut(owner, filled.main, null);

    expect(await tenantsOf(filled.sources[0]!.event)).toEqual([shared.spaceId]);
    expect(await links(owner.tenantId, filled.main)).toBe(0);
    expect(await people(owner.tenantId, filled.main)).toEqual(["Erik"]);
  });
});

describe("each kind that a shared project holds", () => {
  it("moves out to the owner", async () => {
    const { owner, filled } = await sharedWith(async (person, root) => {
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
    const items = Object.values(filled);

    for (const id of items) await moveOut(owner, id, null);
    for (const id of items) expect(await tenantsOf(id), id).toEqual([owner.tenantId]);
  });
});

describe("a move between two shared projects", () => {
  it("answers that the item's move out is running before it refuses", async () => {
    const { owner, task } = await movePrepared();
    const second = await secondShared(owner);

    for (const dryRun of [false, true]) {
      await expect(move(owner, task, second.project, dryRun)).rejects.toMatchObject({
        code: "project_transfer_running",
      });
    }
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

describe("a conversation only another member added, moved out and returned", () => {
  /** Two subprojects and the shared project show the editor's conversation. */
  async function shownThrice() {
    let second = "";
    const world = await sharedProjectWithEditorMail(adminPool, pool, async (person, { project }) => {
      second = await person.world.newProject({ name: "Tools" });
      await person.world.addSubproject(project, second);
    });
    const mail = await receiveMail(pool, world.account, { id: "seeds", day: 1, file: true });
    await receiveMail(pool, world.account, { id: "reply", day: 2, refs: ["seeds"] });
    for (const projectId of [world.subproject, second, world.project]) await world.add(mail.threadId, projectId);
    return { ...world, second };
  }

  /** A message of the same conversation in a mailbox of the owner, which they never added. */
  async function neverAdded(owner: ShareOwner) {
    const own = await receiveMail(pool, await addMailAccount(pool, owner), { id: "seeds", day: 1 });
    const rows = async () =>
      (
        await adminPool.query(
          `SELECT m.item_id, m.thread_id, m.mailbox_item_id, i.updated_at
             FROM mail_message_meta m JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
            WHERE m.thread_id = $1 ORDER BY m.item_id`,
          [own.threadId],
        )
      ).rows;
    return { ...own, rows, before: await rows() };
  }

  const returned = async (tenantId: string, but: string) =>
    (await shownConversations(adminPool, tenantId)).filter((row) => row.thread !== but);

  it.each([
    { moves: "a move out", subprojects: 1 },
    { moves: "two moves out", subprojects: 2 },
  ])("gives the owner the conversation once after $moves and the end of the sharing", async ({ subprojects }) => {
    const world = await shownThrice();
    const own = await neverAdded(world.owner);

    for (const projectId of [world.subproject, world.second].slice(0, subprojects)) {
      await moveOut(world.owner, projectId, null);
    }
    const [afterMove] = await returned(world.owner.tenantId, own.threadId);
    await endSharing(adminPool, pool, world.owner, world.project);

    expect(await returned(world.owner.tenantId, own.threadId)).toEqual([
      { thread: afterMove!.thread, projects: afterMove!.projects, messages: 2 },
    ]);
    expect(await own.rows()).toEqual(own.before);
  });

  it("leaves a returned thread in the trash and brings the conversation as its own", async () => {
    const world = await shownThrice();
    await moveOut(world.owner, world.subproject, null);
    const [copy] = await shownConversations(adminPool, world.owner.tenantId);
    await adminPool.query(
      "UPDATE items SET deleted_at = now() WHERE tenant_id = $1 AND id = (SELECT item_id FROM mail_threads WHERE id = $2)",
      [world.owner.tenantId, copy!.thread],
    );

    await endSharing(adminPool, pool, world.owner, world.project);

    const all = await shownConversations(adminPool, world.owner.tenantId);
    expect(all).toHaveLength(2);
    expect(all.find((row) => row.thread !== copy!.thread)).toMatchObject({ messages: 2 });
  });
});
