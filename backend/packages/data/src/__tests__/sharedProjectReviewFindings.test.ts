/* eslint-disable @typescript-eslint/no-unused-vars -- failing tests of the review, to be taken over by the issues that repair them */
// A single item moved from one shared project of a person into another: what crosses, what stays where it was, what the
// person keeps, and what happens when the move cannot be made. The move is the production one, on a runtime-role pool.
import "../domainWriteHooks.js";
import { restorePageVersionWithClient } from "../docs/docPageRestore.js";
import { removeKeptThread, removeOwnConversation } from "../mail/sharedMail/threadSharing.js";
import { mutateDoc } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { drainSyncJobs } from "../testSupport/returnedContentFixtures.js";

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { locateMovedDocument } from "../projectTransfer/locateMovedItem.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { keepBoundDay } from "../calendar/sync/boundEventKeptDayStore.js";
import { createChangeEventInviteesRouteHandler } from "../calendar/eventAttendanceRouteHandlers.js";
import { handleCalendarBoundAttendeesChangeTask } from "../calendar/sync/boundAttendeesChangeJob.js";
import { CORE_TASK_NAMES } from "@alldots/queue";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { addAgentSetup } from "../testSupport/projectMoveAgentFixtures.js";
import { addMailAccount, copyConversations, receiveMail } from "../testSupport/projectMailFixtures.js";
import { addThreadToSpaceProject } from "../mail/sharedMail/threadSharing.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { createTaskHabitEnableRouteHandler } from "../tasks/taskHabitRoutes.js";
import { afterEachStatement, beforeStatementsAfter } from "../testSupport/lostConnection.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { readWholeState } from "../projectTransfer/returnPages.js";
import { MAX_PAGES_WRITTEN_IN_MOVE } from "../projectTransfer/pageDocs.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  writeDiaryLinks,
} from "../testSupport/projectReturnFixtures.js";
import {
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import {
  copyIn,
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

/** `sql` is only ever text of this file and names of the move's own lists; every value goes through `params`. */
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

const now = async () => (await adminPool.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0]!.now;
const shownIn = async (tenantId: string) =>
  (
    await adminPool.query(
      `SELECT t.id AS thread, (SELECT array_agg(p.properties->>'name') FROM item_relations r JOIN items p ON p.tenant_id=r.tenant_id AND p.id IN (r.item_a,r.item_b)
       JOIN databases d ON d.id=p.database_id AND d.tenant_id=p.tenant_id AND d.owner_module_id='projects'
      WHERE r.tenant_id=t.tenant_id AND t.item_id IN (r.item_a,r.item_b)) AS projects,
      (SELECT count(*)::int FROM mail_message_meta m WHERE m.tenant_id=t.tenant_id AND m.thread_id=t.id) AS messages
     FROM mail_threads t WHERE t.tenant_id=$1`,
      [tenantId],
    )
  ).rows;
async function mailOfEditor() {
  const owner = await newShareOwner(adminPool, pool);
  const editor = await newShareOwner(adminPool, pool);
  const project = await owner.world.newProject({ name: "Garden" });
  const subproject = await owner.world.newProject({ name: "Orders" });
  await owner.world.addSubproject(project, subproject);
  const shared = await shareWithEditor(adminPool, pool, owner, project, editor);
  const account = await addMailAccount(pool, editor);
  const add = async (threadId: string, projectId: string, intoThreadId?: string) => {
    await runInTenant(
      editor.tenantId,
      () =>
        addThreadToSpaceProject(pool, {
          userId: editor.userId,
          requestedThreadId: threadId,
          spaceId: shared.spaceId,
          projectId,
          ...(intoThreadId ? { intoThreadId } : {}),
        }),
      editor.userId,
    );
    await copyConversations(adminPool, pool);
  };
  return { owner, editor, project, subproject, shared, account, add };
}
const end = async (owner: ShareOwner, projectId: string) => {
  const t = await endShare(pool, owner, projectId);
  await runTransferStrictly(pool, t.id);
  await copyConversations(adminPool, pool);
  await drainSyncJobs(adminPool, pool);
};
it("shows nobody of the second shared project a text deleted in the first", async () => {
  const { owner, to, shared, filled } = await twoShared((person, project) => task(person, project, { name: "Dig" }));
  const text = "SECRETOFTHEFIRST";
  const ids: string[] = [];
  await asEditor(shared, () => writePageTextBlocks(pool, filled, ["kept"]));
  const empty = await now();
  await asEditor(shared, () => writePageTextBlocks(pool, filled, [text]));
  const withSecret = await now();
  await asEditor(shared, () => withTransaction(pool, (c) => restorePageVersionWithClient(c, filled, empty)));
  await moveOut(owner, filled, to.project);
  const read = await runInSpace(to.shared.spaceId, { userId: to.shared.editor.userId, role: "editor" }, async () => {
    await withTransaction(pool, (c) => restorePageVersionWithClient(c, filled, withSecret));
    const doc = await withTransaction(pool, (c) => getOrCreateDoc(c, filled, "page"));
    let out = "";
    await mutateDoc(pool, doc.id, "user", (y) => {
      out = JSON.stringify(y.getMap("blocks").toJSON());
    });
    return out;
  });
  expect(read).not.toContain(text);
});
it.each(["take-out", "end"])(
  "keeps a conversation of a member of the first project usable in the second: %s",
  async (what) => {
    const w = await mailOfEditor();
    const to = await secondShared(w.owner);
    const mail = await receiveMail(pool, w.account, { id: "seeds", day: 1, file: true });
    await w.add(mail.threadId, w.subproject);
    await moveOut(w.owner, w.subproject, to.project);
    const there = await shownIn(to.shared.spaceId);
    expect(there).toMatchObject([{ projects: ["Orders"], messages: 1 }]);
    if (what === "end") {
      await end(w.owner, to.project);
      expect(await shownIn(w.owner.tenantId)).toMatchObject([{ projects: ["Orders"], messages: 1 }]);
      return;
    }
    const target = { threadId: there[0].thread, projectId: w.subproject };
    await asOwner(w.owner, to.shared.spaceId, () => removeKeptThread(pool, target));
    expect(await shownIn(to.shared.spaceId)).toEqual([]);
  },
);
it("gives the owner a conversation once after a move out and the end of the sharing", async () => {
  const w = await mailOfEditor();
  const mail = await receiveMail(pool, w.account, { id: "seeds", day: 1, file: true });
  await w.add(mail.threadId, w.subproject);
  await w.add(mail.threadId, w.project);
  await moveOut(w.owner, w.subproject, null);
  expect(await shownIn(w.owner.tenantId)).toHaveLength(1);
  await end(w.owner, w.project);
  expect(await shownIn(w.owner.tenantId)).toHaveLength(1);
});
it("takes out the messages of one conversation of a member while another of theirs stays", async () => {
  const w = await mailOfEditor();
  const ownerMail = await receiveMail(pool, await addMailAccount(pool, w.owner), { id: "question", day: 1 });
  await runInTenant(
    w.owner.tenantId,
    () =>
      addThreadToSpaceProject(pool, {
        userId: w.owner.userId,
        requestedThreadId: ownerMail.threadId,
        spaceId: w.shared.spaceId,
        projectId: w.project,
      }),
    w.owner.userId,
  );
  await copyConversations(adminPool, pool);
  const kept = (await shownIn(w.shared.spaceId))[0].thread as string;
  const a = await receiveMail(pool, w.account, { id: "answer-one", day: 2 });
  const b = await receiveMail(pool, w.account, { id: "answer-two", day: 3 });
  await w.add(a.threadId, w.project, kept);
  await w.add(b.threadId, w.project, kept);
  expect(await shownIn(w.shared.spaceId)).toMatchObject([{ messages: 3 }]);
  await runInTenant(
    w.editor.tenantId,
    () =>
      removeOwnConversation(pool, {
        spaceId: w.shared.spaceId,
        projectId: w.project,
        userId: w.editor.userId,
        sourceThreadIds: [a.threadId],
      }),
    w.editor.userId,
  );
  await copyConversations(adminPool, pool);
  const { rows } = await adminPool.query("SELECT message_id FROM mail_message_meta WHERE tenant_id=$1", [
    w.shared.spaceId,
  ]);
  expect(JSON.stringify(rows)).not.toContain("answer-one");
  expect(rows).toHaveLength(2);
});
it("leaves the trashed rows of an inline database out of the second shared project", async () => {
  const { owner, to, shared, filled } = await twoShared(async (person, root) => {
    const holder = await task(person, root, { name: "Holder" });
    const { database, row } = await person.world.run(async () => {
      const made = await person.world.cp.createDatabase({ name: "Log", parentItemId: holder });
      await person.world.cp.createProperty({ databaseId: made.id, key: "name", name: "Name", type: "title" });
      return {
        database: made.id,
        row: (await person.world.cp.createItem({ databaseId: made.id, properties: { name: "SECRETROW" } })).id,
      };
    });
    return { holder, database, row };
  });
  await asEditor(shared, () => createChokePoint(pool).softDeleteItem(filled.database, filled.row));
  await moveOut(owner, filled.holder, to.project);
  const { rows } = await adminPool.query("SELECT 1 FROM items WHERE tenant_id = $1 AND id = $2", [
    to.shared.spaceId,
    filled.row,
  ]);
  expect(rows).toEqual([]);
});
