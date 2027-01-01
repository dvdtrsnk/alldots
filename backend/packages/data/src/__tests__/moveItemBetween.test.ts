// A single item moved from one shared project of a person into another: what crosses, what stays where it was, what the
// person keeps, and what happens when the move cannot be made. The move is the production one, on a runtime-role pool.
import "../domainWriteHooks.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import * as Y from "yjs";
import { z } from "zod";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { deleteBlock, listBlocks } from "../docs/blocks.js";
import { mutateDoc } from "../docs/docPersistence.js";
import { restorePageVersionWithClient } from "../docs/docPageRestore.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { withTransaction } from "../db/pool.js";
import { getOrCreateJournalItem } from "../journal/journalStore.js";
import { locateMovedDocument } from "../projectTransfer/locateMovedItem.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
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
import {
  addKeptConversation,
  addMailAccount,
  copyConversations,
  endSharing,
  receiveMail,
  sharedProjectWithEditorMail,
  shownConversations,
  type MailAccount,
} from "../testSupport/projectMailFixtures.js";
import { mailGlobalSearchGroup } from "../mail/mailGlobalSearchGroup.js";
import { getSpaceMailThreadDetail } from "../mail/sharedMail/spaceReads.js";
import { asSharedMailWriter } from "../mail/sharedMail/sharedMailWriter.js";
import { lockKeptMail, mergeKeptThreads } from "../mail/sharedMail/spaceThreads.js";
import { openSharedMailSource } from "../mail/sharedMail/sharedMailStore.js";
import { addThreadToSpaceProject, removeKeptThread, removeOwnConversation } from "../mail/sharedMail/threadSharing.js";
import { handleSharedMailSettleTask } from "../mail/sharedMail/sharedMailJobs.js";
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
import { writePointerEdge } from "../projectTransfer/pointerEdges.js";
import { MAX_TRANSFER_ATTEMPTS } from "../projectTransfer/transferStore.js";
import { bringIntoSharedProject } from "../projectTransfer/syncSharedCopy.js";
import { companiesLinkedTo, linkCompanyByHand, propagateValueLinks } from "../testSupport/companyLinkFixtures.js";
import {
  copyIn,
  drainSyncJobs,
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
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";
import { readZip } from "../testSupport/readZip.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import { handleTenantExportTask } from "../tenancy/tenantExportJob.js";
import { requestTenantExport } from "../tenancy/tenantExportsStore.js";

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

describe("a file that has its company only from the shared project it leaves", () => {
  it("moves with its task and keeps its id, and the other space learns nothing of the company", async () => {
    let company = "";
    let file = "";
    const { owner, shared, to, filled } = await twoShared(async (person, project) => {
      company = await item(person, "companies", { name: "Zzsecretcompany" });
      await person.world.link("projects", "company", project, company);
      const moved = await task(person, project, { name: "Sow" });
      file = await fileWith(person, "plan.txt");
      await person.world.link("tasks", "files", moved, file);
      await propagateValueLinks(adminPool, pool);
      return moved;
    });
    const [companyCopy] = await companiesLinkedTo(adminPool, file);
    expect(companyCopy).toBeDefined();

    await moveOut(owner, filled, to.project);

    expect(await tenantsOf(file)).toEqual([to.shared.spaceId]);
    expect(await companiesLinkedTo(adminPool, file)).toEqual([]);
    expect(await findStrings(adminPool, to.shared.spaceId, ["Zzsecretcompany", company, companyCopy!])).toEqual([]);
    expect(await tenantsOf(companyCopy!)).toEqual([shared.spaceId]);
  });
});

describe("a file whose owner linked the company it left in the first shared project again", () => {
  type Scene = Awaited<ReturnType<typeof linkedAgain>>;

  /** The pointer the move kept, to the copy in the first space, beside the owner's own, to the company itself. */
  async function linkedAgain(metadata: Record<string, unknown> = {}) {
    let company = "";
    let file = "";
    const { owner, project, shared, to, filled } = await twoShared(async (person, filledProject) => {
      company = await item(person, "companies", { name: "Zzsecretcompany" });
      await person.world.link("projects", "company", filledProject, company);
      const moved = await task(person, filledProject, { name: "Sow" });
      file = await fileWith(person, "plan.txt");
      await person.world.link("tasks", "files", moved, file);
      await propagateValueLinks(adminPool, pool);
      return moved;
    });
    const [companyCopy = ""] = await companiesLinkedTo(adminPool, file);
    await moveOut(owner, filled, to.project);
    const request = {
      subjectId: file,
      subject: { tenantId: to.shared.spaceId, member: { userId: owner.userId, role: "owner" as const } },
      targetId: company,
      target: { tenantId: owner.tenantId, member: null },
      propertyKey: "companies",
    };
    const user = { userId: owner.userId, personalTenantId: owner.tenantId };
    expect(await writePointerEdge(pool, user, request, metadata)).not.toBeNull();
    return { owner, project, shared, to, file, company, companyCopy };
  }

  const end = async ({ owner }: Scene, projectId: string) =>
    runTransferStrictly(pool, (await endShare(pool, owner, projectId)).id);

  async function pointersOf({ owner, file }: Scene) {
    const { rows } = await adminPool.query<{ id: string; item_b: string; metadata: unknown }>(
      "SELECT id, item_b, metadata FROM personal_space_links WHERE tenant_id = $1 AND item_a = $2 ORDER BY id",
      [owner.tenantId, file],
    );
    return rows;
  }

  const namingSpace = ({ owner }: Scene, spaceId: string) =>
    count("personal_space_links WHERE tenant_id = $1 AND (item_a_tenant_id = $2 OR item_b_tenant_id = $2)", [
      owner.tenantId,
      spaceId,
    ]);

  async function edgesOf({ owner, file, company }: Scene) {
    const { rows } = await adminPool.query<{ metadata: unknown }>(
      "SELECT metadata FROM item_relations WHERE tenant_id = $1 AND item_a = $2 AND item_b = $3",
      [owner.tenantId, file, company],
    );
    return rows;
  }

  async function unrestoredOf(projectId: string) {
    const { rows } = await adminPool.query<{ counts: unknown }>(
      `SELECT unrestored_counts AS counts FROM project_transfers
        WHERE project_item_id = $1 AND direction = 'return' ORDER BY created_at`,
      [projectId],
    );
    return rows.map((row) => row.counts);
  }

  it("ends the first sharing and keeps the owner's own link", async () => {
    const scene = await linkedAgain({ mine: true });
    expect(await pointersOf(scene)).toHaveLength(2);

    await end(scene, scene.project);

    expect(await pointersOf(scene)).toEqual([
      { id: expect.any(String), item_b: scene.company, metadata: { mine: true } },
    ]);
    expect(await unrestoredOf(scene.project)).toEqual([{}]);
    expect(await tenantsOf(scene.file)).toEqual([scene.to.shared.spaceId]);
    expect(
      await findStrings(adminPool, scene.to.shared.spaceId, ["Zzsecretcompany", scene.company, scene.companyCopy]),
    ).toEqual([]);
    expect(await namingSpace(scene, scene.shared.spaceId)).toBe(0);
  });

  it.each([
    { name: "the first sharing ends before the second", first: true },
    { name: "the second sharing ends before the first", first: false },
  ])("leaves one edge and no pointer when $name", async ({ first }) => {
    const scene = await linkedAgain();
    const projects = [scene.project, scene.to.project];

    for (const projectId of first ? projects : projects.reverse()) await end(scene, projectId);

    expect(await edgesOf(scene)).toHaveLength(1);
    expect(await pointersOf(scene)).toEqual([]);
  });

  /** A run of the return whose move fails, as a write of it that the database refuses does. */
  const failingMove: TransferSteps = {
    ...TRANSFER_STEPS,
    return: {
      ...TRANSFER_STEPS.return,
      move: { name: "failingMove", run: async () => Promise.reject(new Error("The move fails")) },
    },
  };

  it("ends a sharing whose return failed for good before", async () => {
    const scene = await linkedAgain();
    const { id } = await endShare(pool, scene.owner, scene.project);
    await adminPool.query("UPDATE project_transfers SET attempts = $2 WHERE id = $1", [id, MAX_TRANSFER_ATTEMPTS - 1]);
    await runTransfer(pool, id, failingMove);
    await runTransfer(pool, id);
    const { rows } = await adminPool.query("SELECT state, error_code FROM project_transfers WHERE id = $1", [id]);
    expect(rows).toEqual([{ state: "failed", error_code: "attempts_exhausted" }]);

    await end(scene, scene.project);

    expect(await pointersOf(scene)).toHaveLength(1);
    expect(await tenantsOf(scene.file)).toEqual([scene.to.shared.spaceId]);
  });

  it("ends a sharing whose return is still being repeated", async () => {
    const scene = await linkedAgain();
    const { id } = await endShare(pool, scene.owner, scene.project);
    await runTransfer(pool, id, failingMove);
    await letLeaseRunOut(adminPool, id);

    await runTransferStrictly(pool, id);

    const { rows } = await adminPool.query("SELECT state FROM project_transfers WHERE id = $1", [id]);
    expect(rows).toEqual([{ state: "done" }]);
    expect(await pointersOf(scene)).toHaveLength(1);
  });

  it("makes the edge of a pointer with both ends the owner's own, which the return does not read", async () => {
    const scene = await linkedAgain();
    await end(scene, scene.to.project);
    // Stored rows: the owner's own link still a pointer, as one is that its relation had no room for.
    await adminPool.query("DELETE FROM item_relations WHERE tenant_id = $1 AND item_a = $2 AND item_b = $3", [
      scene.owner.tenantId,
      scene.file,
      scene.company,
    ]);
    await adminPool.query(
      `INSERT INTO personal_space_links
         (tenant_id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
       SELECT tenant_id, database_key, relation_key, tenant_id, item_a, tenant_id, $3, '{"mine":true}'::jsonb
         FROM personal_space_links WHERE tenant_id = $1 AND item_a = $2`,
      [scene.owner.tenantId, scene.file, scene.company],
    );

    await end(scene, scene.project);

    expect(await edgesOf(scene)).toEqual([{ metadata: { mine: true } }]);
    expect(await pointersOf(scene)).toEqual([]);
    expect((await unrestoredOf(scene.project)).at(-1)).toEqual({});
  });
});

describe("a new copy of a file made by a move between two shared projects", () => {
  it("is linked to the copy of its company that the other space has already", async () => {
    let company = "";
    let file = "";
    const { owner, to, filled } = await twoShared(async (person, project) => {
      company = await item(person, "companies", { name: "Nursery" });
      file = await fileWith(person, "plan.txt");
      await person.world.link("tasks", "files", await item(person, "tasks", { name: "Mine" }), file);
      await linkCompanyByHand(person.world, file, company);
      const moved = await task(person, project, { name: "Sow" });
      await person.world.link("tasks", "files", moved, file);
      return moved;
    });
    const brought = await bringIntoSharedProject(pool, owner.tenantId, {
      userId: owner.userId,
      projectId: to.project,
      itemId: company,
      dryRun: false,
    });
    if (!("copy" in brought)) throw new Error("The company was not brought");

    await moveOut(owner, filled, to.project);

    const { rows } = await adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
      [to.shared.spaceId, file],
    );
    expect(await companiesLinkedTo(adminPool, rows[0]!.copy_id)).toEqual([brought.copy.itemId]);
    expect(
      await count("project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2", [
        to.shared.spaceId,
        company,
      ]),
    ).toBe(1);
  });
});

describe("a move whose pages come from originals only", () => {
  it("is accepted for later, and the copy in the second project has the page", async () => {
    const { owner, to, filled } = await twoShared(async (person, root) => {
      const main = await task(person, root, { name: "Prune" });
      const adam = await item(person, "people", { name: "Adam" });
      await person.world.run(() => writePageTextBlocks(pool, adam, ["Met in May"]));
      await person.world.link("tasks", "people", main, adam);
      return main;
    });

    await runTransferStrictly(pool, await accepted(owner, filled, to.project));

    expect(await findStrings(adminPool, to.shared.spaceId, ["Met in May"])).not.toHaveLength(0);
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

    const theirs = async (table: "member_property_values" | "task_habits", userId: string) =>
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
      const second = await asEditor(a.shared, () =>
        a.space.cp.createItem({ databaseId: a.space.databaseId("tasks"), properties: { name: "Visit Petra" } }),
      );
      await asOwner(owner, a.shared.spaceId, async () => {
        const properties = await a.space.cp.listProperties(a.space.databaseId("tasks"));
        const id = (key: string) => properties.find((property) => property.key === key)?.id ?? "";
        for (const [key, target] of [
          ["project", world.projectA],
          ["people", a.person],
        ] as const) {
          await a.space.cp.createRelation({
            relationPropertyId: id(key),
            callerItemId: second.id,
            targetItemId: target,
          });
        }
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
      let attempts = 0;
      // Runs the other move outside the transaction that the statement belongs to.
      const outside = AsyncLocalStorage.snapshot();
      if (when === "during") {
        // Between the read of the copies B has and the locks of the move, another move gives B the copy.
        moving = afterEachStatement(pool, async (statement) => {
          if (!statement.includes("set_config('lock_timeout'")) return;
          attempts += 1;
          if (attempts === 1) await outside(() => moveOut(owner, second.id, world.projectB));
        });
      }

      const result = await move(owner, task.id, world.projectB, false, moving);
      if (result.kind === "transfer") await runTransferStrictly(moving, result.transferId);

      expect(await tenantsOf(task.id)).toEqual([b.spaceId]);
      expect(await copies()).toBe(1);
      if (when === "before") expect(await base()).toEqual(kept);
      else {
        expect(attempts).toBe(2);
        kept = await base();
      }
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

/** A task of the first project with a page and a file, whose move to the second waits for the job. */
async function movePrepared() {
  const both = await twoShared(async (person, root) => {
    const main = await task(person, root, { name: "Prune roses" });
    await person.world.run(() => writePageTextBlocks(pool, main, ["Before winter"]));
    await person.world.link("tasks", "files", main, await fileWith(person, "roses.txt"));
    return main;
  });
  const transferId = await accepted(both.owner, both.filled, both.to.project);
  return { ...both, task: both.filled, transferId };
}

const failingMove = (error: Error): TransferSteps => ({
  ...TRANSFER_STEPS,
  itemBetween: {
    ...TRANSFER_STEPS.itemBetween,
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

describe("a move between two spaces that was accepted", () => {
  it.each(["uses up its attempts", "finds the target no longer shared"])(
    "leaves the item and tells its owner once when it %s",
    async (what) => {
      const { owner, shared, to, task: main, transferId } = await movePrepared();
      if (what === "uses up its attempts") await runToEnd(transferId, failingMove(new Error("The step failed")));
      else {
        await runTransferStrictly(pool, (await endShare(pool, owner, to.project)).id);
        await runToEnd(transferId);
      }

      expect(await transferStates(main)).toEqual([what === "uses up its attempts" ? "failed" : "cancelled"]);
      expect(await tenantsOf(main)).toEqual([shared.spaceId]);
      expect((await notices(owner.tenantId)).map((notice) => [notice.body, notice.link_href])).toEqual([
        [
          '"Prune roses" stayed where it was. You can try to move it again.',
          `?page=item&id=${main}&database=tasks&space=${shared.spaceId}`,
        ],
      ]);
    },
  );

  it("leaves nothing of the item in the first space, and what the owner was told opens it in the second", async () => {
    const { owner, shared, to, task: main, transferId } = await movePrepared();
    const link = `?page=item&id=${main}&space=${shared.spaceId}`;
    const notify = async (tenantId: string, linkHref: string, kind: string) => {
      const { rows } = await adminPool.query<{ id: string }>(
        `INSERT INTO notifications
           (tenant_id, user_id, kind, title, link_href, body, source_table, source_id, transition_instance)
         VALUES ($1, $2, $3, 'Kept', $4, '', 'items', gen_random_uuid(), 'one') RETURNING id`,
        [tenantId, owner.userId, kind, linkHref],
      );
      return rows[0]?.id ?? "";
    };
    await notify(owner.tenantId, link, "item_move_failed");
    // The space reported the task to the owner, whose phone got it.
    const reported = await notify(shared.spaceId, `?page=item&id=${main}`, "task_assigned");
    await adminPool.query(
      `WITH phone AS (INSERT INTO push_subscriptions (user_id, channel, platform, endpoint, p256dh, auth_secret)
           VALUES ($1, 'web_push', 'web', 'https://push.example.test/between', 'key', 'secret') RETURNING id)
       INSERT INTO push_deliveries (tenant_id, notification_id, push_subscription_id) SELECT $2, $3, id FROM phone`,
      [owner.userId, shared.spaceId, reported],
    );

    await runTransferStrictly(pool, transferId);

    expect(await tenantsOf(main)).toEqual([to.shared.spaceId]);
    expect((await notices(owner.tenantId)).map((notice) => notice.link_href)).toEqual([
      `?page=item&id=${main}&space=${to.shared.spaceId}`,
    ]);
    expect(await count("docs WHERE tenant_id = $1 AND item_id = $2", [shared.spaceId, main])).toBe(0);
    for (const table of ["blobs", "push_deliveries"]) {
      expect(await count(`${table} WHERE tenant_id = $1`, [shared.spaceId]), table).toBe(0);
    }
    expect(await count("notifications WHERE tenant_id = $1 AND id = $2", [shared.spaceId, reported])).toBe(0);
    expect(await count("project_transfer_pages WHERE tenant_id = $1 AND item_id = $2", [owner.tenantId, main])).toBe(0);
  });

  it.each([
    ["after the step of the source", 2],
    ["after the step of the person's own tenant", 3],
    ["after the step of the target", 4],
  ])("has changed nothing in any of the three when it stops %s", async (_what, stop) => {
    const { owner, shared, to, task: main, transferId } = await movePrepared();
    const tenants = [owner.tenantId, shared.spaceId, to.shared.spaceId];
    await runTransfer(pool, transferId, {
      ...TRANSFER_STEPS,
      itemBetween: { ...TRANSFER_STEPS.itemBetween, move: { name: "waiting", run: async () => undefined } },
    });
    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    const before = await written(...tenants);
    let entered = 0;
    let stopped = false;
    const stopping = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
      if (statement.includes("set_config('app.tenant_id'")) entered += 1;
      const here = statement.includes("set_config('app.tenant_id'")
        ? entered === stop
        : stop === 4 && statement === "COMMIT";
      if (!stopped && here) {
        stopped = true;
        throw new Error("The process stopped");
      }
    });

    await runTransfer(stopping, transferId).catch(() => undefined);

    expect(stopped).toBe(true);
    expect((await written(...tenants)).slice(0, -1)).toEqual(before.slice(0, -1));
    expect(await tenantsOf(main)).toEqual([shared.spaceId]);
    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    await runTransferStrictly(pool, transferId);
    expect(await tenantsOf(main)).toEqual([to.shared.spaceId]);
  });

  it.each(["source", "target"])("is not made for a person who stopped to own the %s while it waited", async (which) => {
    const { owner, shared, to, task: main, transferId } = await movePrepared();
    const lost = which === "source" ? shared.spaceId : to.shared.spaceId;
    const { rowCount } = await adminPool.query(
      "UPDATE tenant_memberships SET role = 'editor' WHERE tenant_id = $1 AND user_id = $2",
      [lost, owner.userId],
    );
    expect(rowCount).toBe(1);

    await runToEnd(transferId);

    expect(await transferStates(main)).toEqual(["failed"]);
    expect(await tenantsOf(main)).toEqual([shared.spaceId]);
  });
});

it("makes both of two moves at once in opposite directions", async () => {
  const { owner, shared, to, filled } = await twoShared((person, root) => task(person, root, { name: "There" }));
  const world = await spaceWorld(pool, to.shared);
  const back = await asOwner(owner, to.shared.spaceId, async () => {
    const tasks = world.databaseId("tasks");
    const made = await world.cp.createItem({ databaseId: tasks, properties: { name: "Back" } });
    const projects = (await world.cp.listProperties(tasks)).find((property) => property.key === "project");
    if (!projects) throw new Error("The space has no project of a task");
    await world.cp.createRelation({ relationPropertyId: projects.id, callerItemId: made.id, targetItemId: to.project });
    return made.id;
  });
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Garden'",
    [shared.spaceId],
  );

  await Promise.all([moveOut(owner, filled, to.project), moveOut(owner, back, rows[0]?.id ?? "")]);

  expect(await tenantsOf(filled)).toEqual([to.shared.spaceId]);
  expect(await tenantsOf(back)).toEqual([shared.spaceId]);
});

describe("what a moved subproject's agent has", () => {
  it("comes to the second space, and the agent of the first is unchanged", async () => {
    const { owner, project, shared, to, filled } = await twoShared(async (person, root) => {
      const subproject = await person.world.newProject({ name: "Greenhouse" });
      await person.world.addSubproject(root, subproject);
      await addAgentSetup(pool, person, root);
      await addAgentSetup(pool, person, subproject);
      return subproject;
    });
    const agentOf = async (tenantId: string, projectId: string) => {
      const { rows } = await adminPool.query<{ kind: string }>(
        `SELECT 'instructions' AS kind FROM project_agent_guidance WHERE tenant_id = $1 AND project_item_id = $2
         UNION ALL
         SELECT name FROM project_heartbeats WHERE tenant_id = $1 AND project_item_id = $2 AND enabled ORDER BY 1`,
        [tenantId, projectId],
      );
      return rows.map((row) => row.kind);
    };
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'Garden'",
      [shared.spaceId],
    );
    const root = rows[0]?.id ?? "";
    const theirs = await agentOf(shared.spaceId, root);
    const moving = await agentOf(shared.spaceId, filled);
    expect(moving).toContain("instructions");

    await moveOut(owner, filled, to.project);

    expect(await agentOf(to.shared.spaceId, filled)).toEqual(moving);
    expect(await agentOf(shared.spaceId, filled)).toEqual([]);
    expect(await agentOf(shared.spaceId, root)).toEqual(theirs);

    await moveOut(owner, filled, project);

    expect(await agentOf(shared.spaceId, filled)).toEqual(moving);
    expect(await agentOf(to.shared.spaceId, filled)).toEqual([]);

    const own = () =>
      count("project_heartbeats WHERE tenant_id = $1 AND project_item_id = $2", [owner.tenantId, filled]);
    const kept = await own();
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
    expect(await own()).toBe(kept);
    expect(
      await count("project_heartbeats WHERE tenant_id = $1 AND transferred_to IS NOT NULL", [owner.tenantId]),
    ).toBe(0);
  });
});

it.each([false, true])(
  "shows a copied file in the second space, also where that has a copy of the original already: %s",
  async (twice) => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const other = await owner.world.newProject({ name: "Orchard" });
    const main = await task(owner, project, { name: "Read" });
    const theirs = await task(owner, other, { name: "Also read" });
    const file = await fileWith(owner, "shared.txt");
    const outside = await item(owner, "tasks", { name: "Elsewhere" });
    const stays = await task(owner, project, { name: "Keep" });
    for (const id of twice ? [main, stays, theirs, outside] : [main, stays, outside]) {
      await owner.world.link("tasks", "files", id, file);
    }
    const from = await shareWithEditor(adminPool, pool, owner, project);
    const target = await shareWithEditor(adminPool, pool, owner, other);
    const files = (tenantId: string) =>
      count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'shared.txt'", [tenantId]);
    expect(await files(from.spaceId)).toBe(1);

    await moveOut(owner, main, other);

    const shown = await adminPool.query(
      `SELECT 1 FROM item_relations r JOIN items i ON i.tenant_id = r.tenant_id AND i.id IN (r.item_a, r.item_b)
        WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b) AND i.properties ->> 'name' = 'shared.txt'`,
      [target.spaceId, main],
    );
    expect(shown.rowCount).toBe(1);
    // The file of the first project stays its file, at the task that stays.
    expect(await files(from.spaceId)).toBe(1);
    const stayed = await adminPool.query(
      `SELECT 1 FROM item_relations r JOIN items i ON i.tenant_id = r.tenant_id AND i.id IN (r.item_a, r.item_b)
        WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b) AND i.properties ->> 'name' = 'shared.txt'`,
      [from.spaceId, stays],
    );
    expect(stayed.rowCount).toBe(1);
    expect(await files(target.spaceId)).toBe(1);
    await runTransferStrictly(pool, (await endShare(pool, owner, other)).id);
    expect(await files(owner.tenantId)).toBe(1);
    expect(
      await count("item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2)", [owner.tenantId, main]),
    ).toBeGreaterThanOrEqual(2);
  },
);

it("leaves a file of the first space that has no original there, with the link as the owner's", async () => {
  const { owner, shared, to, filled } = await twoShared(async (person, root) => ({
    main: await task(person, root, { name: "Read" }),
    outside: await task(person, root, { name: "Also read" }),
  }));
  const world = await spaceWorld(pool, shared);
  const file = await asOwner(owner, shared.spaceId, async () => {
    const blobId = await withTransaction(pool, async (client) => {
      const storageKey = await tenantBlobStorageKey(client, `files/${randomUUID()}-note`);
      const written = await files.writeStream(storageKey, Readable.from([Buffer.from("there")]));
      return (await createBlob(client, { mimeType: "text/plain", storageKey, ...written })).id;
    });
    const databaseId = world.databaseId("files");
    const created = await world.cp.createItem({ databaseId, properties: { name: "there.txt", file: { blobId } } });
    const tasks = await world.cp.listProperties(world.databaseId("tasks"));
    const property = tasks.find((row) => row.key === "files");
    if (!property) throw new Error("The space has no files of a task");
    for (const callerItemId of [filled.main, filled.outside]) {
      await world.cp.createRelation({ relationPropertyId: property.id, callerItemId, targetItemId: created.id });
    }
    return created.id;
  });

  await moveOut(owner, filled.main, to.project);

  expect(await tenantsOf(file)).toEqual([shared.spaceId]);
  expect(await count("items WHERE tenant_id = $1 AND properties ->> 'name' = 'there.txt'", [to.shared.spaceId])).toBe(
    0,
  );
  expect(
    await count("personal_space_links WHERE tenant_id = $1 AND item_a IN ($2, $3) AND item_b IN ($2, $3)", [
      owner.tenantId,
      filled.main,
      file,
    ]),
  ).toBe(1);
});

it("moves an item with a page back to the space it came from, with what was written meanwhile", async () => {
  const { owner, shared, project, to, filled } = await twoShared(async (person, root) => {
    const main = await task(person, root, { name: "Sketch" });
    await person.world.run(() => writePageTextBlocks(pool, main, ["Lines"]));
    return main;
  });

  await moveOut(owner, filled, to.project);
  await asOwner(owner, to.shared.spaceId, () => writePageTextBlocks(pool, filled, ["Meanwhile"]));
  await moveOut(owner, filled, project);

  expect(await tenantsOf(filled)).toEqual([shared.spaceId]);
  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE tenant_id = $1 AND item_id = $2", [
    shared.spaceId,
    filled,
  ]);
  expect(rows).toHaveLength(1);
  const state = await asOwner(owner, shared.spaceId, () =>
    withTransaction(pool, (client) => readWholeState(client, rows[0]?.id ?? "")),
  );
  expect([state.includes("Lines"), state.includes("Meanwhile")]).toEqual([true, true]);
});

const DOC_TABLES = ["docs", "doc_updates", "doc_snapshots", "doc_history_updates", "doc_snapshot_history"] as const;

/** How many rows each table of documents holds of one document. */
async function docRows(tenantId: string, docId: string): Promise<number[]> {
  const counts: number[] = [];
  for (const table of DOC_TABLES) {
    // The names of `DOC_TABLES` are what is interpolated.
    const column = table === "docs" ? "id" : "doc_id";
    counts.push(await count(`${table} WHERE tenant_id = $1 AND ${column} = $2`, [tenantId, docId]));
  }
  return counts;
}

const exportedRowSchema = z.object({ id: z.unknown().optional(), doc_id: z.string().optional() });

/** Requests an export as `person` and builds it; returns how many rows of the document each of its files holds. */
async function exportedDocRows(tenantId: string, person: ShareOwner, inSpace: boolean) {
  const request = () => withTransaction(pool, (client) => requestTenantExport(client, person.userId));
  const { export: requested } = inSpace
    ? await runInSpace(tenantId, { userId: person.userId, role: "owner", ownerOnly: true }, request)
    : await person.world.run(request);
  const storages = { files, mailAttachments: new LocalFsBlobStorageWriter(join(root, "mail")) };
  await runInTenant(tenantId, () => handleTenantExportTask(pool, storages, { exportId: requested.id }, {}));
  const entries = readZip(await readFile(join(root, "files", tenantId, "exports", `${requested.id}.zip`)));
  return (docId: string): number[] =>
    DOC_TABLES.map((table) => {
      const entry = entries.get(`tables/${table}.jsonl`);
      if (!entry) throw new Error(`The archive has no ${table}`);
      const lines = entry.toString("utf8").split("\n").filter(Boolean);
      const rows = lines.map((line) => exportedRowSchema.parse(JSON.parse(line)));
      return rows.filter((row) => (table === "docs" ? row.id : row.doc_id) === docId).length;
    });
}

async function docIdOf(tenantId: string, column: "item_id" | "detached_item_id", itemId: string): Promise<string> {
  // `column` is one of the two literals of its type.
  const { rows } = await adminPool.query<{ id: string }>(
    `SELECT id FROM docs WHERE tenant_id = $1 AND ${column} = $2`,
    [tenantId, itemId],
  );
  if (rows.length !== 1) throw new Error(`Expected one document, found ${rows.length}`);
  return rows[0]!.id;
}

it("exports a shared project to its new owner without the page that moved to another one", async () => {
  const { owner, shared, to, filled } = await twoShared(async (person, root) => {
    const moved = await task(person, root, { name: "Dig" });
    const staying = await task(person, root, { name: "Mow" });
    for (const id of [moved, staying]) await person.world.run(() => writePageTextBlocks(pool, id, ["kept"]));
    return { moved, staying };
  });
  for (const id of [filled.moved, filled.staying]) {
    await write(owner, shared.spaceId, id, "SECRETOFTHEFIRST");
    await deleteText(owner, shared.spaceId, id, "SECRETOFTHEFIRST");
  }
  const movedDoc = await docIdOf(shared.spaceId, "item_id", filled.moved);
  const stayingDoc = await docIdOf(shared.spaceId, "item_id", filled.staying);
  await moveOut(owner, filled.moved, to.project);
  const later = await newShareOwner(adminPool, pool);
  await runInTenant(shared.spaceId, () =>
    withTransaction(pool, (client) => activateMembership(client, shared.spaceId, later.userId, "editor")),
  );
  await runAsSystem("test", () =>
    transferSpaceOwnership(pool, { spaceId: shared.spaceId, actorUserId: owner.userId, newOwnerUserId: later.userId }),
  );
  const left = await docRows(shared.spaceId, movedDoc);
  const stayed = await docRows(shared.spaceId, stayingDoc);
  expect(Math.min(...left, ...stayed)).toBeGreaterThan(0);

  const exported = await exportedDocRows(shared.spaceId, later, true);

  expect(exported(movedDoc)).toEqual([0, 0, 0, 0, 0]);
  expect(exported(stayingDoc)).toEqual(stayed);
  expect(await docRows(shared.spaceId, movedDoc)).toEqual(left);
  // The page the sharing left with the first owner is in that owner's own export.
  const originalDoc = await docIdOf(owner.tenantId, "detached_item_id", filled.moved);
  const original = await docRows(owner.tenantId, originalDoc);
  expect(Math.min(original[0]!, original[2]!)).toBeGreaterThan(0);
  expect((await exportedDocRows(owner.tenantId, owner, false))(originalDoc)).toEqual(original);
});

it("moves a subproject with more pages than one transaction writes between two spaces, and back and forth", async () => {
  const { owner, shared, project, to, filled } = await twoShared(async (person, root) => {
    const subproject = await person.world.newProject({ name: "Greenhouse" });
    await person.world.addSubproject(root, subproject);
    for (let i = 0; i <= MAX_PAGES_WRITTEN_IN_MOVE; i += 1) {
      const id = await task(person, subproject, { name: `Page ${i}` });
      await person.world.run(() => writePageTextBlocks(pool, id, ["Lines"]));
    }
    return subproject;
  });

  await moveOut(owner, filled, to.project);
  await moveOut(owner, filled, project);

  expect(await tenantsOf(filled)).toEqual([shared.spaceId]);
  expect(await count("docs WHERE tenant_id = $1 AND detached_item_id IS NOT NULL", [shared.spaceId])).toBe(0);

  // Every one of its pages waits in the second space now, more than the move makes anew.
  await moveOut(owner, filled, to.project);

  expect(await tenantsOf(filled)).toEqual([to.shared.spaceId]);
  expect(await count("docs WHERE tenant_id = $1 AND item_id IS NOT NULL", [to.shared.spaceId])).toBe(
    MAX_PAGES_WRITTEN_IN_MOVE + 1,
  );
  expect(await count("docs WHERE tenant_id = $1 AND detached_item_id IS NOT NULL", [to.shared.spaceId])).toBe(0);
});

it("tells a socket that still opens the old page in the first space where it went, also after that space ended", async () => {
  const { owner, project, shared, to, filled } = await twoShared(async (person, root) => {
    const main = await task(person, root, { name: "Sketch" });
    await person.world.run(() => writePageTextBlocks(pool, main, ["Lines"]));
    return main;
  });
  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM docs WHERE tenant_id = $1 AND item_id = $2", [
    shared.spaceId,
    filled,
  ]);
  const docId = rows[0]?.id ?? "";
  const user = { userId: owner.userId, personalTenantId: owner.tenantId };

  await moveOut(owner, filled, to.project);

  const where = () => runAsSystem("test", () => locateMovedDocument(pool, user, shared.spaceId, docId));
  const there = { itemId: filled, movedTo: to.shared.spaceId };
  expect(await where()).toMatchObject(there);
  await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
  expect(await where()).toMatchObject(there);
});

it.each([
  ["was not saved", "failed", null, "eventsNotSaved"],
  ["waits for a sign-in", "pending", "reauthorizationRequired", "calendarSignIn"],
])("is refused, with the event, when a change of one %s, and made after the next change", async (...row) => {
  const [, status, code, reason] = row;
  const { owner, shared, to, filled: project } = await twoShared(async (_person, root) => root);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
  fake.putEvent("work", remoteEvent("standup", { name: "Standup", date: "2027-01-06" }));
  await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const synced = await syncedEventId(adminPool, owner.tenantId, "standup");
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
  const rename = (name: string) =>
    asOwner(owner, shared.spaceId, () =>
      world.cp.updateItem(
        { databaseId: world.databaseId("events"), itemId: eventId, propertiesPatch: { name } },
        owner.userId,
        owner.userId,
        { writerKind: "user" },
      ),
    );
  await rename("Changed");
  const { rowCount } = await adminPool.query(
    "UPDATE bound_event_push_state SET status = $3, last_error_code = $4 WHERE tenant_id = $1 AND event_item_id = $2",
    [shared.spaceId, eventId, status, code],
  );
  expect(rowCount).toBe(1);
  const refusal = { code: "item_not_shareable", details: { reason, events: [{ id: eventId, name: "Changed" }] } };
  const before = await written(owner.tenantId, shared.spaceId, to.shared.spaceId);

  await expect(move(owner, eventId, to.project)).rejects.toMatchObject(refusal);
  await expect(move(owner, eventId, to.project, true)).rejects.toMatchObject(refusal);
  expect(await written(owner.tenantId, shared.spaceId, to.shared.spaceId)).toEqual(before);

  await rename("Changed again");
  await adminPool.query(
    "UPDATE bound_event_push_state SET status = 'pending', last_error_code = NULL WHERE event_item_id = $1",
    [eventId],
  );
  await moveOut(owner, eventId, to.project);

  expect(await tenantsOf(eventId)).toEqual([to.shared.spaceId]);
  expect(
    await count("bound_event_push_state WHERE tenant_id = $1 AND event_item_id = $2", [to.shared.spaceId, eventId]),
  ).toBe(1);
  expect(
    await count("space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND state = 'active'", [
      to.shared.spaceId,
      eventId,
    ]),
  ).toBe(1);
});

/**
 * Every table the take of a set reads or deletes, with `null` where the step of the target writes it and the reason
 * where it does not.
 */
const TAKEN: Readonly<Record<string, string | null>> = {
  agent_database_grants: null,
  blobs: null,
  bound_event_kept_days: "the step in the person's own tenant re-keys them",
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

/** What the step in the person's own tenant does with each of its tables that names a space. */
const NAMING_A_SPACE: Readonly<Record<string, string>> = {
  bound_event_kept_days: "re-keyed to the target",
  bound_event_remote_state: "re-keyed to the target",
  event_merge_proposals: "re-keyed to the target",
  moved_create_keys: "re-keyed to the target",
  moved_ids: "gets the row of each page, under the source",
  project_transfer_copies: "re-keyed to the target, the copies of the items that move",
  project_transfer_parked_rows: "re-keyed to the target, the rows that name an item of the set",
  project_transfers: "the transfer itself, which names the target",
  semp_space_handoffs: "re-keyed to the target, those of a moved project",
  shared_companion_events: "moved to the target",
  shared_event_mail: "re-keyed to the target",
  shared_project_places: "moved to the target, those of a moved project",
};

it("answers for every table of the person's own tenant that names a space", async () => {
  const { rows } = await adminPool.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'space_tenant_id' ORDER BY table_name`,
  );
  expect(rows.map((row) => row.name)).toEqual(Object.keys(NAMING_A_SPACE).sort());
});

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

/**
 * Tables the target writes with the inserts of the return that the full project has no row for. A table that joins the
 * take and is filled here by nothing fails the test until it is named.
 */
const NOT_IN_THE_FULL_PROJECT: readonly string[] = [
  "blobs",
  "bound_event_push_state",
  "doc_history_updates",
  "doc_updates",
  "event_calendar_facts",
  "event_days_elsewhere",
  "item_automation",
  "item_origins",
  "project_mail_signals",
  "recording_requests",
  "shared_companion_events",
  "task_habits",
  "transcript_action_item_states",
  "view_items",
];

/** Tables the source deletes from that the move of this project writes nothing of in the target, and why. */
const DELETED_AND_NOT_WRITTEN_HERE: Readonly<Record<string, string>> = {
  heartbeat_occurrences: "how the heartbeats of the source ran stays with it",
  mail_attachments: "the project has no mail; the tests of a conversation move it",
  mail_message_meta: "the project has no mail; the tests of a conversation move it",
  mail_thread_aliases: "the project has no mail",
  mail_threads: "the project has no mail; the tests of a conversation move it",
  push_deliveries: "the deliveries of the source's reminders end with it",
  shared_mail_messages: "the project has no mail; the tests of a conversation move it",
  shared_mail_sources: "the project has no mail; the tests of a conversation move it",
};

describe("what the move of a whole project does in each tenant", () => {
  let statements: string[][];
  let owner: ShareOwner;
  let changed: { table: string; gone: boolean; came: boolean }[];

  beforeAll(async () => {
    owner = await newShareOwner(adminPool, pool);
    const project = await createFullProject(pool, owner.world);
    await addAgentSetup(pool, owner, project.projects.root);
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

  it("has every table the target writes filled by this project, but those named here", () => {
    const unfilled = changed.filter(({ table, came }) => TAKEN[table] === null && !came).map(({ table }) => table);
    expect(unfilled.sort()).toEqual(NOT_IN_THE_FULL_PROJECT);
  });

  it("writes in the target every table the source deletes rows of, but those with a reason", () => {
    const written = tablesOf(statements[2] ?? [], ["INSERT INTO", "UPDATE"]);
    const lost = [...tablesOf(statements[0] ?? [], ["DELETE FROM"])].filter(
      (table) => !written.has(table) && typeof TAKEN[table] !== "string" && !NOT_IN_THE_FULL_PROJECT.includes(table),
    );
    expect(lost.sort()).toEqual(Object.keys(DELETED_AND_NOT_WRITTEN_HERE).sort());
  });

  it("enters each tenant once and writes no item, page or blob in the person's own", () => {
    expect(statements).toHaveLength(3);
    const kept = tablesOf(statements[1] ?? [], ["INSERT INTO", "UPDATE", "DELETE FROM"]);
    const content = ["items", "item_relations", "blobs", "docs", "doc_updates", "doc_snapshots", "databases"];
    expect(content.filter((table) => kept.has(table))).toEqual([]);
  });
});

/** A weekly series of the owner's calendar, attached to their first shared project. */
async function attachedSeries(privateDetails: boolean) {
  const fixture = await twoShared(async (_person, root) => root);
  const { owner, shared, filled: project } = fixture;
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
      privateDetails,
    }),
  );
  return { ...fixture, eventId };
}

it("keeps the choice of private details, and a day cancelled in the first space that has not reached the calendar", async () => {
  const { owner, shared, to, eventId } = await attachedSeries(true);
  const world = await spaceWorld(pool, shared);
  await asOwner(owner, shared.spaceId, async () => {
    const day = await openSeriesDay(pool, eventId, "2027-01-13", owner.userId);
    await createChokePoint(pool).softDeleteItem(world.databaseId("events"), day);
  });

  await moveOut(owner, eventId, to.project);

  const { rows } = await adminPool.query<{ private_details: boolean }>(
    "SELECT private_details FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND state = 'active'",
    [to.shared.spaceId, eventId],
  );
  expect(rows).toEqual([{ private_details: true }]);
  expect((await rowsOf(eventId))[0]?.properties.exceptionDates).toEqual(["2027-01-13"]);
  expect(
    await count("bound_event_push_state WHERE tenant_id = $1 AND event_item_id = $2", [to.shared.spaceId, eventId]),
  ).toBe(1);
});

it("moves a copy of a file that only what moves uses, and makes no second one of its original", async () => {
  const owner = await newShareOwner(adminPool, pool);
  const project = await owner.world.newProject({ name: "Garden" });
  const subproject = await owner.world.newProject({ name: "Greenhouse" });
  await owner.world.addSubproject(project, subproject);
  const inside = await task(owner, subproject, { name: "Read" });
  const file = await fileWith(owner, "inside.txt");
  const outside = await item(owner, "tasks", { name: "Elsewhere" });
  for (const id of [inside, outside]) await owner.world.link("tasks", "files", id, file);
  const from = await shareWithEditor(adminPool, pool, owner, project);
  const to = await secondShared(owner);
  const copiesIn = async (tenantId: string) =>
    (
      await adminPool.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties ->> 'name' = 'inside.txt'",
        [tenantId],
      )
    ).rows.map((row) => row.id);
  const [copy] = await copiesIn(from.spaceId);

  await moveOut(owner, subproject, to.project);

  expect(await copiesIn(to.shared.spaceId)).toEqual([copy]);
  expect(await copiesIn(from.spaceId)).toEqual([]);
  expect(
    await count("project_transfer_copies WHERE tenant_id = $1 AND space_tenant_id = $2 AND copy_id = $3", [
      owner.tenantId,
      to.shared.spaceId,
      copy,
    ]),
  ).toBe(1);
});

describe("a conversation shown in the first space", () => {
  it.each([
    { has: "the owner's own", ownerHasIt: true },
    { has: "only another member's", ownerHasIt: false },
  ])(
    "leaves a conversation that a staying project shows too, $has, and copies it into the second space",
    async ({ ownerHasIt }) => {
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
      const to = await secondShared(owner);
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

      expect(await move(owner, subproject, to.project, true)).toMatchObject({
        contents: { shared: { mailThreads: 1 } },
      });
      await moveOut(owner, subproject, to.project);

      expect(await mail(shared.spaceId)).toEqual(whole);
      expect(await shownAt(shared.spaceId)).toEqual([project]);
      expect(
        await count("shared_mail_sources WHERE tenant_id = $1 AND project_item_id <> $2", [shared.spaceId, project]),
      ).toBe(0);
      expect(
        await count("shared_mail_sources WHERE tenant_id = $1 AND user_id = $2", [shared.spaceId, editor.userId]),
      ).toBe(1);
      expect(await mail(to.shared.spaceId)).toEqual(whole);
      expect(await shownAt(to.shared.spaceId)).toEqual([subproject]);
      expect(await mail(owner.tenantId)).toEqual({
        threads: ownerHasIt ? 1 : 0,
        messages: ownerHasIt ? 1 : 0,
        attachments: ownerHasIt ? 1 : 0,
      });
    },
  );
});

/** Threads of the member that are one conversation in the space, each added to the projects named for it. */
async function threadsKeptAsOne(
  member: ShareOwner,
  account: MailAccount,
  spaceId: string,
  threads: { id: string; projects: string[] }[],
): Promise<string[]> {
  const sourceThreadIds: string[] = [];
  let kept: string | undefined;
  for (const [index, { id, projects }] of threads.entries()) {
    const { threadId } = await receiveMail(pool, account, { id, day: index + 1, file: true });
    const [first] = projects;
    // A later thread is added into the kept thread of the first, as a thread whose messages that one holds is.
    const keptId = kept;
    if (keptId !== undefined && first !== undefined) {
      await runInTenant(spaceId, () =>
        asSharedMailWriter(() =>
          withTransaction(pool, (client) =>
            openSharedMailSource(
              client,
              { threadId: keptId, userId: member.userId, sourceThreadId: threadId, projectId: first },
              new Date().toISOString(),
            ),
          ),
        ),
      );
    }
    for (const projectId of projects) {
      await addKeptConversation(adminPool, pool, { member, threadId, spaceId, projectId });
    }
    sourceThreadIds.push(threadId);
    const { rows } = await adminPool.query<{ thread_id: string }>(
      "SELECT thread_id FROM mail_message_meta WHERE tenant_id = $1 AND message_id LIKE $2",
      [spaceId, `%${id}%`],
    );
    kept ??= rows[0]?.thread_id;
  }
  return sourceThreadIds;
}

const takeOutOwn = (member: ShareOwner, spaceId: string, projectId: string, sourceThreadIds: string[]) =>
  runInTenant(
    member.tenantId,
    () => removeOwnConversation(pool, { spaceId, projectId, userId: member.userId, sourceThreadIds }),
    member.userId,
  );

/**
 * A shared project whose editor has two threads in one conversation of the subproject, and a second shared project.
 * `quinceAt` and `medlarAt` name where each was added.
 */
async function editorsTwoThreads(
  medlarAt: (projects: { project: string; subproject: string }) => string[] = ({ subproject }) => [subproject],
) {
  const world = await sharedProjectWithEditorMail(adminPool, pool);
  const to = await secondShared(world.owner);
  const [quince, medlar] = await threadsKeptAsOne(world.editor, world.account, world.shared.spaceId, [
    { id: "quince", projects: [world.subproject] },
    { id: "medlar", projects: medlarAt(world) },
  ]);
  return { ...world, to, quince: quince!, medlar: medlar! };
}

const takeOutQuince = (world: Awaited<ReturnType<typeof editorsTwoThreads>>) =>
  takeOutOwn(world.editor, world.shared.spaceId, world.subproject, [world.quince]);

/** What a tenant holds of kept mail, the messages by the word each was received with. */
async function mailOf(tenantId: string) {
  const { rows } = await adminPool.query<{ message: string; attachments: number }>(
    `SELECT substring(m.message_id from 'quince|medlar|plum|cherry') AS message,
       (SELECT count(*)::int FROM mail_attachments a
         WHERE a.tenant_id = m.tenant_id AND a.message_item_id = m.item_id AND a.blob_id IS NOT NULL) AS attachments
     FROM mail_message_meta m WHERE m.tenant_id = $1 ORDER BY message`,
    [tenantId],
  );
  const emails = "database_id IN (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'emails')";
  return {
    messages: rows,
    items: await count(`items WHERE tenant_id = $1 AND ${emails}`, [tenantId]),
    // One entry for each search document that holds the word of a message.
    documents: (
      await adminPool.query<{ word: string }>(
        `SELECT word FROM item_search_index s, unnest(ARRAY['quince','medlar','plum','cherry']) AS word
          WHERE s.tenant_id = $1 AND s.search_vector @@ plainto_tsquery('simple', word) ORDER BY word`,
        [tenantId],
      )
    ).rows.map((row) => row.word),
    blobs: await count("blobs WHERE tenant_id = $1", [tenantId]),
  };
}

const onlyMails = (...words: string[]) => ({
  messages: words.map((message) => ({ message, attachments: 1 })),
  items: words.length,
  documents: words,
  blobs: words.length,
});

/** Every row that says who added what to a space. */
async function addedRows(spaceId: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  for (const table of ["shared_mail_sources", "shared_mail_messages"]) {
    // The names of this list are what is interpolated.
    const result = await adminPool.query(`SELECT * FROM ${table} WHERE tenant_id = $1 ORDER BY 2, 3, 4`, [spaceId]);
    rows.push(...result.rows);
  }
  return rows;
}

describe("a take-out that a move between two shared projects would overtake", () => {
  it("is finished first: the other space has and shows only the other thread, and the first keeps no row", async () => {
    const world = await editorsTwoThreads();
    // Another tenant's world of the same messages, and a take-out of a conversation that stays.
    const twin = await editorsTwoThreads();
    const [plum] = await threadsKeptAsOne(world.editor, world.account, world.shared.spaceId, [
      { id: "plum", projects: [world.project] },
      { id: "cherry", projects: [world.project] },
    ]);
    await takeOutQuince(world);
    await takeOutQuince(twin);
    await takeOutOwn(world.editor, world.shared.spaceId, world.project, [plum!]);
    const twinBefore = [await addedRows(twin.shared.spaceId), await mailOf(twin.shared.spaceId)];

    await moveOut(world.owner, world.subproject, world.to.project);

    expect(await mailOf(world.to.shared.spaceId)).toEqual(onlyMails("medlar"));
    expect(await mailOf(world.shared.spaceId)).toEqual(onlyMails("cherry", "plum"));
    expect(
      await count("shared_mail_sources WHERE tenant_id = $1 AND project_item_id = $2", [
        world.shared.spaceId,
        world.subproject,
      ]),
    ).toBe(0);
    expect(
      await count("shared_mail_sources WHERE tenant_id = $1 AND removed_at IS NOT NULL", [world.shared.spaceId]),
    ).toBe(1);
    expect([await addedRows(twin.shared.spaceId), await mailOf(twin.shared.spaceId)]).toEqual(twinBefore);
    const [there] = await shownConversations(adminPool, world.to.shared.spaceId);
    const member = { userId: world.to.shared.editor.userId, role: "editor" as const };
    const detail = await runInSpace(world.to.shared.spaceId, member, () =>
      getSpaceMailThreadDetail(pool, { spaceId: world.to.shared.spaceId, ...member }, there!.thread, false),
    );
    expect(detail.messages).toHaveLength(1);
    expect(JSON.stringify(detail.messages)).toContain("medlar");
    expect(JSON.stringify(detail.messages)).not.toContain("quince");
  });

  it("is finished in a conversation a staying project shows too, and in the copy of it", async () => {
    const world = await editorsTwoThreads(({ project, subproject }) => [subproject, project]);
    await takeOutQuince(world);

    await moveOut(world.owner, world.subproject, world.to.project);

    expect(await mailOf(world.to.shared.spaceId)).toEqual(onlyMails("medlar"));
    expect(await mailOf(world.shared.spaceId)).toEqual(onlyMails("medlar"));
  });

  it("is the owner's own too: the other space has the other message at once, with no job queued there", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const subproject = await owner.world.newProject({ name: "Orders" });
    await owner.world.addSubproject(project, subproject);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    const to = await secondShared(owner);
    const [quince] = await threadsKeptAsOne(owner, await addMailAccount(pool, owner), shared.spaceId, [
      { id: "quince", projects: [subproject] },
      { id: "medlar", projects: [subproject] },
    ]);
    await takeOutOwn(owner, shared.spaceId, subproject, [quince!]);

    await moveOut(owner, subproject, to.project);

    expect(await mailOf(to.shared.spaceId)).toEqual(onlyMails("medlar"));
    expect(
      await count(
        `graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
          WHERE t.identifier = 'sharedMailSettle' AND j.key = $1`,
        [`shared-mail-settle:${to.shared.spaceId}`],
      ),
    ).toBe(0);
  });

  it("that commits between the preparation and the move holds the move until the next run", async () => {
    const world = await editorsTwoThreads();
    const transferId = await accepted(world.owner, world.subproject, world.to.project);

    await runTransfer(pool, transferId, {
      ...TRANSFER_STEPS,
      itemBetween: {
        ...TRANSFER_STEPS.itemBetween,
        prepare: [
          ...TRANSFER_STEPS.itemBetween.prepare,
          { name: "takingOut", run: () => takeOutQuince(world).then(() => undefined) },
        ],
      },
    });

    expect(await transferStates(world.subproject)).toEqual(["preparing"]);
    expect(await tenantsOf(world.subproject)).toEqual([world.shared.spaceId]);
    expect(await mailOf(world.to.shared.spaceId)).toEqual(onlyMails());

    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    await runTransferStrictly(pool, transferId);

    expect(await tenantsOf(world.subproject)).toEqual([world.to.shared.spaceId]);
    expect(await mailOf(world.to.shared.spaceId)).toEqual(onlyMails("medlar"));
  });

  it("stays finished when the move dies after it, and the next run moves all the rest once", async () => {
    const world = await editorsTwoThreads();
    const transferId = await accepted(world.owner, world.subproject, world.to.project);
    await takeOutQuince(world);
    const [settling, ...later] = TRANSFER_STEPS.itemBetween.prepare;

    await runTransfer(pool, transferId, {
      ...TRANSFER_STEPS,
      itemBetween: {
        ...TRANSFER_STEPS.itemBetween,
        prepare: [
          {
            name: settling!.name,
            run: async (run) => {
              await settling!.run(run);
              throw new Error("The process stopped");
            },
          },
          ...later,
        ],
      },
    });

    expect(await mailOf(world.shared.spaceId)).toEqual(onlyMails("medlar"));
    expect(await tenantsOf(world.subproject)).toEqual([world.shared.spaceId]);

    await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    await runTransferStrictly(pool, transferId);

    expect(await transferStates(world.subproject)).toEqual(["done"]);
    expect(await mailOf(world.to.shared.spaceId)).toEqual(onlyMails("medlar"));
  });

  it("leaves of a conversation an earlier move brought only what the owner's own thread holds", async () => {
    const world = await sharedProjectWithEditorMail(adminPool, pool);
    const to = await secondShared(world.owner);
    const seeds = await receiveMail(pool, world.account, { id: "seeds", day: 1 });
    await receiveMail(pool, world.account, { id: "reply", day: 2, refs: ["seeds"] });
    await world.add(seeds.threadId, world.subproject);
    await moveOut(world.owner, world.subproject, to.project);
    const own = await receiveMail(pool, await addMailAccount(pool, world.owner), { id: "seeds", day: 1 });
    await addKeptConversation(adminPool, pool, {
      member: world.owner,
      threadId: own.threadId,
      spaceId: to.shared.spaceId,
      projectId: to.project,
    });
    const [there] = await shownConversations(adminPool, to.shared.spaceId);
    expect(there).toMatchObject({ projects: ["Orchard", "Orders"], messages: 2 });

    await runInSpace(to.shared.spaceId, { userId: world.owner.userId, role: "owner" }, () =>
      removeKeptThread(pool, { threadId: there!.thread, projectId: world.subproject }),
    );
    await runInTenant(to.shared.spaceId, () => handleSharedMailSettleTask(pool));

    expect(await shownConversations(adminPool, to.shared.spaceId)).toMatchObject([
      { projects: ["Orchard"], messages: 1 },
    ]);
  });

  it.each([
    { when: "still there", takenBefore: false, kept: 2 },
    { when: "taken out before the move", takenBefore: true, kept: 1 },
  ])(
    "of another project keeps at this one what the editor's source there holds, $when",
    async ({ takenBefore, kept }) => {
      const inner: string[] = [];
      const world = await sharedProjectWithEditorMail(adminPool, pool, async (person, { subproject }) => {
        for (const name of ["Seeds", "Tools"]) {
          const project = await person.world.newProject({ name });
          await person.world.addSubproject(subproject, project);
          inner.push(project);
        }
      });
      const [seeds, tools] = inner as [string, string];
      const to = await secondShared(world.owner);
      const theirs = await receiveMail(pool, world.account, { id: "seeds", day: 1 });
      await receiveMail(pool, world.account, { id: "reply", day: 2, refs: ["seeds"] });
      await world.add(theirs.threadId, seeds);
      await world.add(theirs.threadId, tools);
      // The owner's own thread of it holds the first message only.
      const own = await receiveMail(pool, await addMailAccount(pool, world.owner), { id: "seeds", day: 1 });
      await addKeptConversation(adminPool, pool, {
        member: world.owner,
        threadId: own.threadId,
        spaceId: world.shared.spaceId,
        projectId: seeds,
      });
      if (takenBefore) await takeOutOwn(world.editor, world.shared.spaceId, seeds, [theirs.threadId]);
      await moveOut(world.owner, world.subproject, to.project);
      const [there] = await shownConversations(adminPool, to.shared.spaceId);
      const takeOut = async (projectId: string) => {
        await runInSpace(to.shared.spaceId, { userId: world.owner.userId, role: "owner" }, () =>
          removeKeptThread(pool, { threadId: there!.thread, projectId }),
        );
        await runInTenant(to.shared.spaceId, () => handleSharedMailSettleTask(pool));
        return shownConversations(adminPool, to.shared.spaceId);
      };

      expect(await takeOut(tools)).toMatchObject([{ projects: ["Seeds"], messages: kept }]);
      expect(await takeOut(seeds)).toEqual([]);
    },
  );

  it("that cannot be finished holds the move until the conversation is taken out of the project", async () => {
    const world = await sharedProjectWithEditorMail(adminPool, pool);
    const to = await secondShared(world.owner);
    const quince = await receiveMail(pool, world.account, { id: "quince", day: 1, file: true });
    const medlar = await receiveMail(pool, world.account, { id: "medlar", day: 2, file: true });
    await world.add(quince.threadId, world.subproject);
    const [kept] = await shownConversations(adminPool, world.shared.spaceId);
    // The second thread has its source, and none of its messages is copied yet.
    await runInTenant(world.shared.spaceId, () =>
      asSharedMailWriter(() =>
        withTransaction(pool, (client) =>
          openSharedMailSource(
            client,
            {
              threadId: kept!.thread,
              userId: world.editor.userId,
              sourceThreadId: medlar.threadId,
              projectId: world.subproject,
            },
            new Date().toISOString(),
          ),
        ),
      ),
    );
    await takeOutOwn(world.editor, world.shared.spaceId, world.subproject, [quince.threadId]);
    const transferId = await accepted(world.owner, world.subproject, to.project);

    await runToEnd(transferId);

    expect(await transferStates(world.subproject)).toEqual(["failed"]);
    expect(await tenantsOf(world.subproject)).toEqual([world.shared.spaceId]);
    expect(await mailOf(to.shared.spaceId)).toEqual(onlyMails());
    expect((await notices(world.owner.tenantId)).map((notice) => notice.body)).toEqual([
      '"Orders" stayed where it was. You can try to move it again.',
    ]);

    await runInSpace(world.shared.spaceId, { userId: world.owner.userId, role: "owner" }, () =>
      removeKeptThread(pool, { threadId: kept!.thread, projectId: world.subproject }),
    );
    await moveOut(world.owner, world.subproject, to.project);

    expect(await tenantsOf(world.subproject)).toEqual([to.shared.spaceId]);
    expect(await mailOf(to.shared.spaceId)).toEqual(onlyMails());
  });
});

it("joins a conversation that the second space keeps already, and keeps one of it", async () => {
  const owner = await newShareOwner(adminPool, pool);
  const project = await owner.world.newProject({ name: "Garden" });
  const subproject = await owner.world.newProject({ name: "Orders" });
  await owner.world.addSubproject(project, subproject);
  const own = await receiveMail(pool, await addMailAccount(pool, owner), { id: "seeds", day: 1, file: true });
  await owner.world.link("threads", "project", own.threadItemId, subproject);
  const staying = await task(owner, project, { name: "Order" });
  await owner.world.link("threads", "tasks", own.threadItemId, staying);
  await shareWithEditor(adminPool, pool, owner, project);
  await copyConversations(adminPool, pool);
  const to = await secondShared(owner);
  await runInTenant(
    owner.tenantId,
    () =>
      addThreadToSpaceProject(pool, {
        userId: owner.userId,
        requestedThreadId: own.threadId,
        spaceId: to.shared.spaceId,
        projectId: to.project,
      }),
    owner.userId,
  );
  await copyConversations(adminPool, pool);
  const mail = async () => ({
    threads: await count("mail_threads WHERE tenant_id = $1", [to.shared.spaceId]),
    messages: await count("mail_message_meta WHERE tenant_id = $1", [to.shared.spaceId]),
    attachments: await count("mail_attachments WHERE tenant_id = $1", [to.shared.spaceId]),
  });
  const one = { threads: 1, messages: 1, attachments: 1 };
  expect(await mail()).toEqual(one);

  await moveOut(owner, subproject, to.project);

  expect(await mail()).toEqual(one);
  const { rows } = await adminPool.query<{ project_item_id: string }>(
    "SELECT project_item_id FROM shared_mail_sources WHERE tenant_id = $1 ORDER BY project_item_id",
    [to.shared.spaceId],
  );
  expect(rows.map((row) => row.project_item_id)).toEqual([to.project, subproject].sort());
  expect(
    await count(
      `personal_space_links l JOIN mail_threads t ON t.tenant_id = $2 AND t.item_id IN (l.item_a, l.item_b)
        WHERE l.tenant_id = $1 AND $3::uuid IN (l.item_a, l.item_b)`,
      [owner.tenantId, to.shared.spaceId, staying],
    ),
  ).toBe(1);
});

it("copies no file of an original that only what stays is linked to", async () => {
  const { owner, to, filled } = await twoShared(async (person, root) => {
    const moving = await task(person, root, { name: "Write" });
    await person.world.run(() => writePageTextBlocks(pool, moving, ["Draft"]));
    const staying = await task(person, root, { name: "Keep" });
    await person.world.link("tasks", "files", staying, await fileWith(person, "large.txt"));
    return moving;
  });

  const transferId = await accepted(owner, filled, to.project);
  await runTransferStrictly(pool, transferId);

  const { rows } = await adminPool.query<{ bytes_total: string | null }>(
    "SELECT bytes_total FROM project_transfers WHERE id = $1",
    [transferId],
  );
  expect(Number(rows[0]?.bytes_total ?? 0)).toBe(0);
});

it("re-keys to the second space what the person keeps about what moved, and leaves the rest", async () => {
  const { owner, shared, to, filled } = await twoShared(async (person, root) => {
    const subproject = await person.world.newProject({ name: "Greenhouse" });
    await person.world.addSubproject(root, subproject);
    const event = await person.world.newLinkedItem("events", "project", subproject, {
      name: "Open day",
      date: "2027-04-01",
    });
    const staying = await task(person, root, { name: "Stay" });
    return { subproject, event, staying, root };
  });
  const own = await item(owner, "events", { name: "Mine", date: "2027-04-01" });
  for (const spaceEvent of [filled.event, filled.staying]) {
    await adminPool.query(
      "INSERT INTO event_merge_proposals (tenant_id, event_item_id, space_tenant_id, space_event_id) VALUES ($1, $2, $3, $4)",
      [owner.tenantId, own, shared.spaceId, spaceEvent],
    );
  }
  for (const projectId of [filled.subproject, filled.root]) {
    const { rows } = await adminPool.query<{ id: string }>(
      "INSERT INTO semp_threads (tenant_id, kind) VALUES ($1, 'chat') RETURNING id",
      [owner.tenantId],
    );
    await adminPool.query(
      `INSERT INTO semp_space_handoffs (tenant_id, thread_id, space_tenant_id, project_item_id) VALUES ($1, $2, $3, $4)`,
      [owner.tenantId, rows[0]?.id, shared.spaceId, projectId],
    );
    await adminPool.query(
      "INSERT INTO shared_project_places (tenant_id, space_tenant_id, project_item_id) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, project_item_id) DO NOTHING",
      [owner.tenantId, shared.spaceId, projectId],
    );
  }

  const fields = {
    name: "Kept",
    date: "2027-04-02",
    endDate: null,
    timeFrom: null,
    timeTo: null,
    timeZone: null,
    recurrenceRule: null,
    exceptionDates: null,
    recurrenceId: null,
    place: null,
    description: null,
    url: null,
    alertMinutes: null,
  };
  for (const spaceEventId of [filled.event, filled.staying]) {
    await runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) =>
        keepBoundDay(
          client,
          {
            spaceTenantId: shared.spaceId,
            spaceEventId,
            day: "2027-04-02",
            accountItemId: own,
            kept: fields,
            base: fields,
            trashed: fields,
            component: null,
            nonce: Buffer.alloc(32).toString("base64"),
          },
          { onlyIfMissing: false },
        ),
      ),
    );
  }

  // A day of a split series, whose item names the series and day from before the split.
  const mark = { series_id: filled.event, day: "2027-04-08", item_series_id: randomUUID(), item_day: "2027-04-09" };
  await adminPool.query(
    `INSERT INTO event_days_elsewhere (tenant_id, series_id, day, item_series_id, item_day)
     VALUES ($1, $2, $3, $4, $5)`,
    [shared.spaceId, mark.series_id, mark.day, mark.item_series_id, mark.item_day],
  );

  await moveOut(owner, filled.subproject, to.project);

  const { rows: marks } = await adminPool.query(
    "SELECT series_id, day, item_series_id, item_day FROM event_days_elsewhere WHERE tenant_id = $1",
    [to.shared.spaceId],
  );
  expect(marks).toEqual([mark]);

  const { rows: keptDays } = await adminPool.query<{ space_event_id: string; space_tenant_id: string }>(
    "SELECT space_event_id, space_tenant_id FROM bound_event_kept_days WHERE tenant_id = $1",
    [owner.tenantId],
  );
  expect(Object.fromEntries(keptDays.map((row) => [row.space_event_id, row.space_tenant_id]))).toEqual({
    [filled.event]: to.shared.spaceId,
    [filled.staying]: shared.spaceId,
  });

  const spaceOf = async (table: "event_merge_proposals" | "semp_space_handoffs" | "shared_project_places") => {
    const key = table === "event_merge_proposals" ? "space_event_id" : "project_item_id";
    // The names are the literals of this function.
    const { rows } = await adminPool.query<{ id: string; space_tenant_id: string }>(
      `SELECT ${key} AS id, space_tenant_id FROM ${table} WHERE tenant_id = $1`,
      [owner.tenantId],
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.space_tenant_id]));
  };
  const moved = to.shared.spaceId;
  expect(await spaceOf("event_merge_proposals")).toEqual({ [filled.event]: moved, [filled.staying]: shared.spaceId });
  expect(await spaceOf("semp_space_handoffs")).toEqual({ [filled.subproject]: moved, [filled.root]: shared.spaceId });
  expect(await spaceOf("shared_project_places")).toMatchObject({
    [filled.subproject]: moved,
    [filled.root]: shared.spaceId,
  });
});

it("waits for a change of guests that is still on its way to the calendar", async () => {
  const me = { email: "me@example.test", name: null, role: null, status: "accepted" } as const;
  const guest = { email: "guest@example.test", name: "Guest", role: null, status: "needsAction" } as const;
  const { owner, shared, to, filled: project } = await twoShared(async (_person, root) => root);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
  fake.putEvent(
    "work",
    remoteEvent("guests", { name: "Mine", date: "2027-01-07" }, { organizer: me, attendees: [guest] }),
  );
  await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const synced = await syncedEventId(adminPool, owner.tenantId, "guests");
  const { eventId } = await runAsSystem("test", () =>
    bindSyncedEvent(pool, {
      userId: owner.userId,
      eventId: synced,
      spaceId: shared.spaceId,
      projectId: project,
      privateDetails: false,
    }),
  );
  await asOwner(owner, shared.spaceId, () =>
    createChangeEventInviteesRouteHandler(pool)({
      params: { id: eventId },
      body: { add: [{ email: "new@example.test" }] },
      identity: { user: { id: owner.userId } },
    }),
  );

  const transferId = await accepted(owner, eventId, to.project);
  await runTransfer(pool, transferId);
  expect(await tenantsOf(eventId)).toEqual([shared.spaceId]);

  const task: string = CORE_TASK_NAMES.CALENDAR_BOUND_ATTENDEES_CHANGE;
  const job = (await queuedJobs(adminPool)).find(
    (queued) => queued.task === task && queued.tenantId === shared.spaceId,
  );
  await runInTenant(shared.spaceId, () =>
    handleCalendarBoundAttendeesChangeTask(pool, job?.payload, { adapters: fake.registry(), isFinalAttempt: true }),
  );
  await adminPool.query(
    `DELETE FROM graphile_worker._private_jobs WHERE task_id IN
       (SELECT id FROM graphile_worker._private_tasks WHERE identifier = $1)`,
    [task],
  );
  await letLeaseRunOut(adminPool, transferId);
  await runTransferStrictly(pool, transferId);

  expect(await tenantsOf(eventId)).toEqual([to.shared.spaceId]);
});

it("takes along what is parked for a moved item, the source it follows from among it, and leaves the rest", async () => {
  const { owner, shared, to, filled } = await twoShared(async (person, root) => {
    const event = await item(person, "events", { name: "Call", date: "2027-02-01" });
    await person.world.link("events", "people", event, await item(person, "people", { name: "Erik" }));
    const moving = await task(person, root, { name: "Follow up" });
    const staying = await task(person, root, { name: "Follow later" });
    for (const id of [moving, staying]) await person.world.link("tasks", "sourceEvents", id, event);
    return { moving, staying };
  });
  const sourcesAt = async (itemId: string) =>
    (
      await adminPool.query<{ space_tenant_id: string }>(
        `SELECT s.space_tenant_id FROM project_transfer_parked_rows s
           JOIN project_transfer_parked_rows l ON l.tenant_id = s.tenant_id AND l.table_name = 'value_links'
            AND l.parked_row ->> 'id' = s.parked_row ->> 'link_id'
          WHERE s.tenant_id = $1 AND s.table_name = 'value_link_sources' AND l.item_id = $2`,
        [owner.tenantId, itemId],
      )
    ).rows.map((row) => row.space_tenant_id);
  expect(await sourcesAt(filled.moving)).toEqual([shared.spaceId]);

  await moveOut(owner, filled.moving, to.project);

  expect(await sourcesAt(filled.moving)).toEqual([to.shared.spaceId]);
  expect(await sourcesAt(filled.staying)).toEqual([shared.spaceId]);

  await runTransferStrictly(pool, (await endShare(pool, owner, to.project)).id);

  expect(
    await count(
      `value_link_sources s JOIN value_links l ON l.tenant_id = s.tenant_id AND l.id = s.link_id
         WHERE l.tenant_id = $1 AND l.item_id = $2`,
      [owner.tenantId, filled.moving],
    ),
  ).toBe(1);
});

/** A moment between what was written before and what is written after, apart from both by more than a `Date` rounds. */
async function now(): Promise<Date> {
  const { rows } = await adminPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
  await adminPool.query("SELECT pg_sleep(0.005)");
  return rows[0]!.now;
}

/** Every text any stored update or state of the documents of a tenant holds, deleted or not. */
async function textsIn(tenantId: string): Promise<string> {
  const found: unknown[] = [];
  for (const [table, column] of [
    ["doc_updates", "update"],
    ["doc_history_updates", "update"],
    ["doc_snapshots", "state"],
    ["doc_snapshot_history", "state"],
  ] as const) {
    // The names of this list are what is interpolated.
    const { rows } = await adminPool.query<{ bytes: Buffer }>(
      `SELECT ${column} AS bytes FROM ${table} WHERE tenant_id = $1`,
      [tenantId],
    );
    for (const { bytes } of rows) {
      for (const struct of Y.decodeUpdate(bytes).structs) {
        if (!(struct instanceof Y.Item)) continue;
        if (struct.content instanceof Y.ContentString) found.push(struct.content.str);
        if (struct.content instanceof Y.ContentAny) found.push(...struct.content.arr);
      }
    }
  }
  return JSON.stringify(found);
}

/** The blocks of the item's page as its space shows them. */
async function blocksIn(owner: ShareOwner, spaceId: string, itemId: string) {
  return asOwner(owner, spaceId, async () => {
    const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
    let blocks: ReturnType<typeof listBlocks> = [];
    await mutateDoc(pool, doc.id, "user", (y) => {
      blocks = listBlocks(y);
    });
    return blocks;
  });
}

async function deleteText(owner: ShareOwner, spaceId: string, itemId: string, text: string): Promise<void> {
  await asOwner(owner, spaceId, async () => {
    const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
    await mutateDoc(pool, doc.id, "user", (y) => {
      for (const block of listBlocks(y))
        if (JSON.stringify(block).includes(text)) deleteBlock(y, String(block["sys:id"]));
    });
  });
}

const write = (owner: ShareOwner, spaceId: string, itemId: string, text: string) =>
  asOwner(owner, spaceId, () => writePageTextBlocks(pool, itemId, [text]));

const restoreAt = (owner: ShareOwner, spaceId: string, itemId: string, at: Date) =>
  asOwner(owner, spaceId, () => withTransaction(pool, (client) => restorePageVersionWithClient(client, itemId, at)));

/** The page of the item as the earliest version of it in the space has it. */
async function restoredToEarliest(owner: ShareOwner, spaceId: string, itemId: string): Promise<string> {
  const { rows } = await adminPool.query<{ at: Date }>(
    `SELECT history_available_from + interval '1 millisecond' AS at FROM docs WHERE tenant_id = $1 AND item_id = $2`,
    [spaceId, itemId],
  );
  await restoreAt(owner, spaceId, itemId, rows[0]!.at);
  return JSON.stringify(await blocksIn(owner, spaceId, itemId));
}

/** Every row of the documents a space has of the item, attached or not. */
async function documentRows(spaceId: string, itemId: string) {
  const { rows } = await adminPool.query(
    `SELECT d.id, d.item_id, d.detached_item_id, s.state, h.state AS version, u.update
       FROM docs d
       LEFT JOIN doc_snapshots s ON s.tenant_id = d.tenant_id AND s.doc_id = d.id
       LEFT JOIN doc_snapshot_history h ON h.tenant_id = d.tenant_id AND h.doc_id = d.id
       LEFT JOIN doc_updates u ON u.tenant_id = d.tenant_id AND u.doc_id = d.id
      WHERE d.tenant_id = $1 AND coalesce(d.item_id, d.detached_item_id) = $2
      ORDER BY d.id, h.id, u.id`,
    [spaceId, itemId],
  );
  return rows;
}

describe("the page of an item moved into a second shared project", () => {
  const pageOfTask = () =>
    twoShared(async (person, root) => {
      const main = await task(person, root, { name: "Dig" });
      await person.world.run(() => writePageTextBlocks(pool, main, ["kept"]));
      return main;
    });

  it("shows nobody of the second shared project a text deleted in the first", async () => {
    const { owner, shared, to, filled } = await pageOfTask();
    await write(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
    await deleteText(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
    const before = await blocksIn(owner, shared.spaceId, filled);

    await moveOut(owner, filled, to.project);

    expect(await textsIn(to.shared.spaceId)).not.toContain("SECRETOFTHEFIRST");
    expect((await blocksIn(owner, to.shared.spaceId, filled)).map((block) => block["sys:id"])).toEqual(
      before.map((block) => block["sys:id"]),
    );
    const earliest = await restoredToEarliest(owner, to.shared.spaceId, filled);
    expect(earliest).toContain("kept");
    expect(earliest).not.toContain("SECRETOFTHEFIRST");
  });

  it("keeps in each space what was written there, and takes nothing deleted meanwhile, when it goes there again", async () => {
    const { owner, shared, project, to, filled } = await pageOfTask();
    const inA = await now();
    await moveOut(owner, filled, to.project);
    await write(owner, to.shared.spaceId, filled, "WRITTENINB");
    const inB = await now();
    await deleteText(owner, to.shared.spaceId, filled, "WRITTENINB");

    await moveOut(owner, filled, project);

    const back = JSON.stringify(await blocksIn(owner, shared.spaceId, filled));
    expect(back).toContain("kept");
    await write(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
    await deleteText(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
    await write(owner, shared.spaceId, filled, "NEWINA");
    await restoreAt(owner, shared.spaceId, filled, inA);
    expect(JSON.stringify(await blocksIn(owner, shared.spaceId, filled))).not.toContain("NEWINA");
    await restoreAt(owner, shared.spaceId, filled, await now());
    await write(owner, shared.spaceId, filled, "NEWINA");

    await moveOut(owner, filled, to.project);

    expect(await textsIn(to.shared.spaceId)).not.toContain("SECRETOFTHEFIRST");
    expect(JSON.stringify(await blocksIn(owner, to.shared.spaceId, filled))).toContain("NEWINA");
    expect(await count("docs WHERE tenant_id = $1 AND item_id = $2", [to.shared.spaceId, filled])).toBe(1);
    await restoreAt(owner, to.shared.spaceId, filled, inB);
    expect(JSON.stringify(await blocksIn(owner, to.shared.spaceId, filled))).toContain("WRITTENINB");
  });

  it.each(["new to it", "coming back to it"])(
    "has nothing deleted after the preparation, for a page %s, and the change made meanwhile",
    async (what) => {
      const { owner, shared, project, to, filled } = await pageOfTask();
      if (what === "coming back to it") {
        await moveOut(owner, filled, to.project);
        await moveOut(owner, filled, project);
      }
      await write(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
      const transferId = await accepted(owner, filled, to.project);
      await runTransfer(pool, transferId, failingMove(new Error("The step failed")));
      await deleteText(owner, shared.spaceId, filled, "SECRETOFTHEFIRST");
      await write(owner, shared.spaceId, filled, "LATER");

      await runToEnd(transferId);

      expect(await textsIn(to.shared.spaceId)).not.toContain("SECRETOFTHEFIRST");
      expect(JSON.stringify(await blocksIn(owner, to.shared.spaceId, filled))).toContain("LATER");
      expect((await documentRows(to.shared.spaceId, filled)).map((row) => row.item_id)).not.toContain(null);
    },
  );

  it("starts a history for a page whose item left the second space for the owner before", async () => {
    const { owner, project, to, filled } = await pageOfTask();
    await moveOut(owner, filled, to.project);
    await moveOut(owner, filled, null);
    await moveOut(owner, filled, project);

    await moveOut(owner, filled, to.project);

    expect(await restoredToEarliest(owner, to.shared.spaceId, filled)).toContain("kept");
  });

  it("leaves the waiting page as it was and nothing prepared when the move fails, and the next move brings it once", async () => {
    const { owner, shared, project, to, filled } = await pageOfTask();
    await moveOut(owner, filled, to.project);
    await write(owner, to.shared.spaceId, filled, "WRITTENINB");
    await moveOut(owner, filled, project);
    await write(owner, shared.spaceId, filled, "LATER");
    const waiting = await documentRows(to.shared.spaceId, filled);
    const transferId = await accepted(owner, filled, to.project);

    await runToEnd(transferId, failingMove(new Error("The step failed")));

    expect(await transferStates(filled)).toContain("failed");
    expect(await documentRows(to.shared.spaceId, filled)).toEqual(waiting);

    await moveOut(owner, filled, to.project);

    expect(new Set((await documentRows(to.shared.spaceId, filled)).map((row) => row.id)).size).toBe(1);
    expect(JSON.stringify(await blocksIn(owner, to.shared.spaceId, filled))).toContain("LATER");
  });
});

describe("an inline database moved into a second shared project", () => {
  it.each(["the second ends first", "the first ends first", "moved out of the second", "there and back and again"])(
    "keeps the trash of each space in it, and gives the owner every row once: %s",
    async (what) => {
      const { owner, shared, project, to, filled } = await twoShared(async (person, root) => {
        const holder = await task(person, root, { name: "Holder" });
        const made = await person.world.run(async () => {
          const database = await person.world.cp.createDatabase({ name: "Log", parentItemId: holder });
          await person.world.cp.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" });
          const about = await person.world.cp.createRelationProperty({
            sourceDatabaseId: database.id,
            key: "about",
            name: "About",
            targetDatabaseId: person.world.databaseId("tasks"),
          });
          const row = async (name: string) =>
            (await person.world.cp.createItem({ databaseId: database.id, properties: { name } })).id;
          const rows = { live: await row("Live"), inA: await row("InA"), before: await row("Before") };
          await person.world.cp.softDeleteItem(database.id, rows.before);
          return { database: database.id, about: about.property.id, ...rows };
        });
        return { holder, ...made };
      });
      const { holder, database, live, inA, before } = filled;
      await asEditor(shared, async () => {
        const cp = createChokePoint(pool);
        for (const row of [live, inA]) {
          await cp.createRelation({ relationPropertyId: filled.about, callerItemId: row, targetItemId: holder });
        }
        await writePageTextBlocks(pool, inA, ["SECRETROW"]);
        await cp.softDeleteItem(database, inA);
      });
      const rowsOfTenant = async (tenantId: string) =>
        (
          await adminPool.query<{ id: string; database_id: string; overview_hidden: boolean }>(
            `SELECT i.id, i.database_id, d.overview_hidden FROM items i
               JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
              WHERE i.tenant_id = $1 AND i.id = ANY($2::uuid[]) ORDER BY i.id`,
            [tenantId, [live, inA, before]],
          )
        ).rows;
      const idsIn = async (tenantId: string) => (await rowsOfTenant(tenantId)).map((row) => row.id);
      const endOf = async (projectId: string) => runTransferStrictly(pool, (await endShare(pool, owner, projectId)).id);

      await moveOut(owner, holder, to.project);

      expect(await idsIn(to.shared.spaceId)).toEqual([live]);
      expect(await textsIn(to.shared.spaceId)).not.toContain("SECRETROW");
      const [kept] = await rowsOfTenant(shared.spaceId);
      expect(kept).toMatchObject({ id: inA, overview_hidden: false });
      expect(kept?.database_id).not.toBe(database);
      expect(await count("item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b)", [shared.spaceId, inA])).toBe(
        0,
      );
      expect(
        await count("personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b)", [owner.tenantId, inA]),
      ).toBe(0);
      await asEditor(shared, () => createChokePoint(pool).restoreItem(kept!.database_id, inA));
      expect(JSON.stringify(await blocksIn(owner, shared.spaceId, inA))).toContain("SECRETROW");

      if (what === "there and back and again") {
        await moveOut(owner, holder, project);
        await moveOut(owner, holder, to.project);
        expect(await idsIn(to.shared.spaceId)).toEqual([live]);
      }
      if (what === "the first ends first") await endOf(project);
      if (what === "moved out of the second") await moveOut(owner, holder, null);
      else await endOf(to.project);
      expect(await idsIn(owner.tenantId)).toEqual(
        (what === "the first ends first" ? [live, inA, before] : [live, before]).sort(),
      );
      if (what !== "the first ends first") await endOf(project);

      const owned = await rowsOfTenant(owner.tenantId);
      expect(owned.map((row) => row.id)).toEqual([live, inA, before].sort());
      expect(owned.find((row) => row.id === inA)?.overview_hidden).toBe(false);
      expect(owned.find((row) => row.id === live)?.database_id).toBe(database);
      expect(owned.find((row) => row.id === before)?.database_id).toBe(database);
    },
  );
});

describe("a conversation only another member added, moved with its project", () => {
  /** A shared project whose editor added one conversation to the subproject, and a second shared project. */
  async function editorsConversation() {
    const world = await sharedProjectWithEditorMail(adminPool, pool);
    const to = await secondShared(world.owner);
    const mail = await receiveMail(pool, world.account, { id: "seeds", day: 1, file: true });
    await world.add(mail.threadId, world.subproject);
    return { ...world, to, mail };
  }

  const roles = (to: Awaited<ReturnType<typeof secondShared>>, owner: ShareOwner) =>
    ({
      owner: { userId: owner.userId, role: "owner" as const },
      editor: { userId: to.shared.editor.userId, role: "editor" as const },
    }) as const;

  const takeOut = (
    spaceId: string,
    member: { userId: string; role: "owner" | "editor" },
    threadId: string,
    projectId: string,
  ) => runInSpace(spaceId, member, () => removeKeptThread(pool, { threadId, projectId }));

  const settle = async () => {
    await copyConversations(adminPool, pool);
    await drainSyncJobs(adminPool, pool);
  };

  const keptRows = async (spaceId: string) => ({
    threads: await count("mail_threads WHERE tenant_id = $1", [spaceId]),
    messages: await count("mail_message_meta WHERE tenant_id = $1", [spaceId]),
    attachments: await count("mail_attachments WHERE tenant_id = $1", [spaceId]),
    documents: await count(
      "item_search_index WHERE tenant_id = $1 AND database_id IN (SELECT id FROM databases WHERE owner_module_id = 'emails')",
      [spaceId],
    ),
  });

  /** No row of the space names the member of the first one, or a thread or message of their own tenant. */
  async function namesNobodyElse(spaceId: string, editor: ShareOwner) {
    expect(await count("shared_mail_sources WHERE tenant_id = $1 AND user_id = $2", [spaceId, editor.userId])).toBe(0);
    expect(await count("shared_mail_messages WHERE tenant_id = $1 AND user_id = $2", [spaceId, editor.userId])).toBe(0);
    const theirs = `SELECT id FROM mail_threads WHERE tenant_id = $2 UNION SELECT item_id FROM mail_message_meta WHERE tenant_id = $2`;
    expect(
      await count(`shared_mail_sources WHERE tenant_id = $1 AND source_thread_id IN (${theirs})`, [
        spaceId,
        editor.tenantId,
      ]),
    ).toBe(0);
    expect(
      await count(`shared_mail_messages WHERE tenant_id = $1 AND source_email_id IN (${theirs})`, [
        spaceId,
        editor.tenantId,
      ]),
    ).toBe(0);
  }

  async function mineIn(spaceId: string, member: { userId: string; role: "owner" | "editor" }, threadId: string) {
    return runInSpace(spaceId, member, async () => {
      const detail = await getSpaceMailThreadDetail(pool, { spaceId, ...member }, threadId, false);
      const found = await withTransaction(pool, (client) =>
        mailGlobalSearchGroup.prepare(undefined)(client, {
          q: "garden",
          limit: 10,
          humanActor: true,
          buildQuery: () => ({ sql: "", params: [] }),
        }),
      );
      return { detail: detail.mine, search: found.items.map((item) => ("mine" in item ? item.mine : undefined)) };
    });
  }

  it.each(["owner", "editor"] as const)("can be taken out there by the %s, whole", async (who) => {
    const world = await editorsConversation();
    await adminPool.query(
      "UPDATE shared_mail_messages SET content_error = 'providerUnreachable' WHERE tenant_id = $1",
      [world.shared.spaceId],
    );

    await moveOut(world.owner, world.subproject, world.to.project);

    const there = await shownConversations(adminPool, world.to.shared.spaceId);
    expect(there).toMatchObject([{ projects: ["Orders"], messages: 1 }]);
    expect(
      await count("shared_mail_messages WHERE tenant_id = $1 AND content_error = 'providerUnreachable'", [
        world.to.shared.spaceId,
      ]),
    ).toBe(1);
    await namesNobodyElse(world.to.shared.spaceId, world.editor);
    expect(await mineIn(world.to.shared.spaceId, roles(world.to, world.owner).owner, there[0]!.thread)).toEqual({
      detail: null,
      search: [null],
    });

    await takeOut(world.to.shared.spaceId, roles(world.to, world.owner)[who], there[0]!.thread, world.subproject);
    await settle();

    expect(await keptRows(world.to.shared.spaceId)).toEqual({ threads: 0, messages: 0, attachments: 0, documents: 0 });
  });

  it("comes back to the owner once, at the subproject, when the second sharing ends", async () => {
    const world = await editorsConversation();
    await moveOut(world.owner, world.subproject, world.to.project);

    await endSharing(adminPool, pool, world.owner, world.to.project);

    expect(await shownConversations(adminPool, world.owner.tenantId)).toMatchObject([
      { projects: ["Orders"], messages: 1 },
    ]);
  });

  it("stays at the project of one addition when the other is taken out, with all its messages", async () => {
    const inner: string[] = [];
    const world = await sharedProjectWithEditorMail(adminPool, pool, async (person, { subproject }) => {
      for (const name of ["Seeds", "Tools"]) {
        const project = await person.world.newProject({ name });
        await person.world.addSubproject(subproject, project);
        inner.push(project);
      }
    });
    const [seeds, tools] = inner as [string, string];
    const to = await secondShared(world.owner);
    const message = { id: "seeds", day: 1 };
    const own = await receiveMail(pool, await addMailAccount(pool, world.owner), message);
    const theirs = await receiveMail(pool, world.account, message);
    await receiveMail(pool, world.account, { id: "reply", day: 2, refs: ["seeds"] });
    await addKeptConversation(adminPool, pool, {
      member: world.owner,
      threadId: own.threadId,
      spaceId: world.shared.spaceId,
      projectId: seeds,
    });
    await world.add(theirs.threadId, tools);

    await moveOut(world.owner, world.subproject, to.project);

    const there = await shownConversations(adminPool, to.shared.spaceId);
    expect(there).toMatchObject([{ projects: ["Seeds", "Tools"], messages: 2 }]);
    await takeOut(to.shared.spaceId, roles(to, world.owner).owner, there[0]!.thread, seeds);
    await settle();
    expect(await shownConversations(adminPool, to.shared.spaceId)).toMatchObject([
      { projects: ["Tools"], messages: 2 },
    ]);
  });

  it("is usable again, once, after it went on to a third shared project and back", async () => {
    const world = await editorsConversation();
    const third = await secondShared(world.owner);
    await moveOut(world.owner, world.subproject, world.to.project);
    await moveOut(world.owner, world.subproject, third.project);
    await moveOut(world.owner, world.subproject, world.to.project);

    const there = await shownConversations(adminPool, world.to.shared.spaceId);
    expect(there).toMatchObject([{ projects: ["Orders"], messages: 1 }]);
    await namesNobodyElse(world.to.shared.spaceId, world.editor);
    await takeOut(world.to.shared.spaceId, roles(world.to, world.owner).owner, there[0]!.thread, world.subproject);
    await settle();
    expect(await keptRows(world.to.shared.spaceId)).toEqual({ threads: 0, messages: 0, attachments: 0, documents: 0 });
  });

  it.each(["owner", "editor"] as const)(
    "folds into one the second project keeps already, where the %s takes theirs out",
    async (first) => {
      const world = await sharedProjectWithEditorMail(adminPool, pool);
      const to = await secondShared(world.owner);
      const seeds = { id: "seeds", day: 1 };
      const other = await addMailAccount(pool, to.shared.editor);
      const theirs = await receiveMail(pool, other, seeds);
      const extra = { id: "reply", day: 2, refs: ["seeds"] };
      // Only one of the two holds the reply: whoever takes theirs out takes it with them.
      const holder = first === "owner" ? world.account : other;
      const mine = await receiveMail(pool, world.account, seeds);
      await receiveMail(pool, holder, extra);
      await addKeptConversation(adminPool, pool, {
        member: to.shared.editor,
        threadId: theirs.threadId,
        spaceId: to.shared.spaceId,
        projectId: to.project,
      });
      await world.add(mine.threadId, world.subproject);

      await moveOut(world.owner, world.subproject, to.project);

      const there = await shownConversations(adminPool, to.shared.spaceId);
      expect(there).toMatchObject([{ projects: ["Orchard", "Orders"], messages: 2 }]);
      await namesNobodyElse(to.shared.spaceId, world.editor);
      const thread = there[0]!.thread;
      expect(await mineIn(to.shared.spaceId, roles(to, world.owner).owner, thread)).toEqual({
        detail: null,
        search: [null],
      });
      expect((await mineIn(to.shared.spaceId, roles(to, world.owner).editor, thread)).detail).toBe(theirs.threadId);

      if (first === "owner") {
        await takeOut(to.shared.spaceId, roles(to, world.owner).owner, thread, world.subproject);
      } else {
        await runInTenant(
          to.shared.editor.tenantId,
          () =>
            removeOwnConversation(pool, {
              spaceId: to.shared.spaceId,
              projectId: to.project,
              userId: to.shared.editor.userId,
              sourceThreadIds: [theirs.threadId],
            }),
          to.shared.editor.userId,
        );
      }
      await settle();

      expect(await shownConversations(adminPool, to.shared.spaceId)).toMatchObject([
        { projects: [first === "owner" ? "Orchard" : "Orders"], messages: 1 },
      ]);
    },
  );

  it("is kept once when a second subproject that showed it follows in a move of its own", async () => {
    let second = "";
    const world = await sharedProjectWithEditorMail(adminPool, pool, async (person, { project }) => {
      second = await person.world.newProject({ name: "Tools" });
      await person.world.addSubproject(project, second);
    });
    const to = await secondShared(world.owner);
    const mail = await receiveMail(pool, world.account, { id: "seeds", day: 1, file: true });
    await world.add(mail.threadId, world.subproject);
    await world.add(mail.threadId, second);

    await moveOut(world.owner, world.subproject, to.project);
    await moveOut(world.owner, second, to.project);

    const there = await shownConversations(adminPool, to.shared.spaceId);
    expect(there).toMatchObject([{ projects: ["Orders", "Tools"], messages: 1 }]);
    await namesNobodyElse(to.shared.spaceId, world.editor);
    const owner = roles(to, world.owner).owner;
    await takeOut(to.shared.spaceId, owner, there[0]!.thread, world.subproject);
    await takeOut(to.shared.spaceId, owner, there[0]!.thread, second);
    await settle();
    expect(await keptRows(to.shared.spaceId)).toEqual({ threads: 0, messages: 0, attachments: 0, documents: 0 });
  });

  it("names no added thread of the owner after two kept threads merge", async () => {
    const world = await editorsConversation();
    await moveOut(world.owner, world.subproject, world.to.project);
    const added = await receiveMail(pool, await addMailAccount(pool, world.owner), { id: "soil", day: 3 });
    await addKeptConversation(adminPool, pool, {
      member: world.owner,
      threadId: added.threadId,
      spaceId: world.to.shared.spaceId,
      projectId: world.to.project,
    });
    const owner = roles(world.to, world.owner).owner;
    const spaceId = world.to.shared.spaceId;
    const threads = await shownConversations(adminPool, spaceId);
    const movedThread = threads.find((row) => row.projects?.includes("Orders"))!.thread;
    const addedThread = threads.find((row) => row.thread !== movedThread)!.thread;

    await runInSpace(spaceId, owner, () =>
      withTransaction(pool, (client) =>
        asSharedMailWriter(async () => {
          await lockKeptMail(client);
          await mergeKeptThreads(client, movedThread, addedThread);
        }),
      ),
    );

    expect((await mineIn(spaceId, owner, addedThread)).detail).toBe(added.threadId);
    expect(
      await count("shared_mail_sources WHERE tenant_id = $1 AND source_thread_id = $2", [spaceId, movedThread]),
    ).toBe(0);
    await takeOut(spaceId, owner, addedThread, world.subproject);
    await takeOut(spaceId, owner, addedThread, world.to.project);
    await settle();
    expect(await keptRows(spaceId)).toEqual({ threads: 0, messages: 0, attachments: 0, documents: 0 });
  });
});
