// A single item of a person's own moved into a shared project: who may, what moves with it, what stays, and what the
// person is told when a move that was accepted does not happen. The move is the production one, on a runtime-role pool.
import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInSpace, runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { createMailThreadTaskCreateRouteHandler } from "../mail/mailThreadTaskRouteHandlers.js";
import { ConflictError } from "../errors.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { moveItemToProject } from "../projectTransfer/moveItemToProject.js";
import { startProjectShare } from "../projectTransfer/startProjectShare.js";
import { bringIntoSharedProject, handleSyncSharedCopyTask } from "../projectTransfer/syncSharedCopy.js";
import { TRANSFER_STEPS, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { companiesLinkedTo, propagateValueLinks } from "../testSupport/companyLinkFixtures.js";
import { createInvitationMail, ics } from "../calendar/__tests__/invitationMailFixtures.js";
import { guestMails, inviteGuestByEmail } from "../testSupport/eventGuestFixture.js";
import { setupMailAttachmentWorld } from "../testSupport/mailAttachmentFixtures.js";
import { createTaskRecurrenceSetRouteHandler } from "../tasks/taskRecurrenceRoutes.js";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { deleteOwnAccount } from "../tenancy/deleteAccount.js";
import { changeSpaceMemberRole, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { CALENDAR_MODULE_ID } from "../calendar/calendarModuleId.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import { importSubscribedEvents } from "../calendar/subscribedEventsImport.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { enableAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import { listSharedSourceDocIds } from "../projectTransfer/transferPagesStore.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runQueuedPairingJobs,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { afterEachStatement, stoppingAfterCommit } from "../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { addMailAccount, copyConversations, receiveMail } from "../testSupport/projectMailFixtures.js";
import { endShare, shareWithEditor, type SharedProject } from "../testSupport/projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  observingErrors,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import {
  findStrings,
  memberWorksInA,
  OWNED,
  PLANTED,
  shareA,
  twoProjects,
} from "../testSupport/returnedContentFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let files: LocalFsBlobStorageWriter;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "alldots-move-item-"));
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

/** Makes the move and runs its job when it was accepted for later. */
async function moveOut(person: ShareOwner, itemId: string, projectId: string): Promise<void> {
  const result = await move(person, itemId, projectId);
  if (result.kind === "transfer") await runTransferStrictly(pool, result.transferId);
}

/** The transfer of a move that was accepted for later. */
async function accepted(person: ShareOwner, itemId: string, projectId: string): Promise<string> {
  const result = await move(person, itemId, projectId);
  if (result.kind !== "transfer") throw new Error(`The move answered ${result.kind}`);
  return result.transferId;
}

interface Shared {
  owner: ShareOwner;
  root: string;
  shared: SharedProject;
}

async function sharedProject(owner?: ShareOwner): Promise<Shared> {
  const person = owner ?? (await newShareOwner(adminPool, pool));
  const root = await person.world.newProject({ name: "Garden" });
  return { owner: person, root, shared: await shareWithEditor(adminPool, pool, person, root) };
}

async function viewerOf(shared: SharedProject): Promise<ShareOwner> {
  const viewer = await newShareOwner(adminPool, pool);
  await runInTenant(shared.spaceId, () =>
    withTransaction(pool, (client) => activateMembership(client, shared.spaceId, viewer.userId, "viewer")),
  );
  return viewer;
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

describe("a move into a shared project", () => {
  it("takes a task with its subtasks, page and file, assigned to the editor who moves it", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const { editor } = shared;
    const former = await editor.world.newProject({ name: "Zzformerproject" });
    const task = await item(editor, "tasks", { name: "Sow" });
    const finished = await item(editor, "tasks", { name: "Buy seeds", status: "done" });
    const kept = await item(editor, "tasks", { name: "Zzkeptsecret" });
    await editor.world.link("tasks", "parent", finished, task);
    await editor.world.link("tasks", "project", task, former);
    await editor.world.run(() => writePageTextBlocks(pool, task, ["In March"]));
    const file = await fileWith(editor, "plan.txt");
    await editor.world.link("tasks", "files", task, file);

    const transferId = await accepted(editor, task, project);
    expect(await tenantsOf(task)).toEqual([editor.tenantId]);
    await runTransferStrictly(pool, transferId);
    expect({ task: await tenantsOf(task), finished: await tenantsOf(finished), file: await tenantsOf(file) }).toEqual({
      task: [shared.spaceId],
      finished: [shared.spaceId],
      file: [shared.spaceId],
    });
    for (const id of [task, finished]) {
      expect((await rowsOf(id))[0]?.properties.assignees).toEqual([editor.userId]);
    }
    expect(await projectsOf(task)).toEqual([project]);
    expect(await tenantsOf(kept)).toEqual([editor.tenantId]);
    expect(await tenantsOf(former)).toEqual([editor.tenantId]);
    expect(await findStrings(adminPool, shared.spaceId, ["Zzkeptsecret", "Zzformerproject"])).toEqual([]);
    expect(await notices(editor.tenantId)).toEqual([]);
    expect(await notices(owner.tenantId)).toEqual([]);
  });

  it("takes a series of a task with all its occurrences, whichever of them is named", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const task = await item(owner, "tasks", { name: "Water", date: "2027-03-01" });
    await owner.world.run(() =>
      createTaskRecurrenceSetRouteHandler(pool)({
        params: { id: task },
        body: { preset: "daily" },
        identity: { user: { id: owner.userId } },
      }),
    );
    const { rows: series } = await adminPool.query<{ series_id: string }>(
      "SELECT series_id FROM task_recurrence WHERE tenant_id = $1",
      [owner.tenantId],
    );

    const result = await move(owner, task, project);

    expect(result).toEqual({ kind: "moved", place: { tenantId: shared.spaceId, member: expect.anything() } });
    const { rows: moved } = await adminPool.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM task_recurrence WHERE series_id = $1",
      [series[0]?.series_id],
    );
    expect(moved).toEqual([{ tenant_id: shared.spaceId }]);
  });

  it("shares a whole project of the person with everybody, subprojects and finished tasks included", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const own = await owner.world.newProject({ name: "Beds" });
    const below = await owner.world.newProject({ name: "Raised beds" });
    await owner.world.setParent(below, own);
    const task = await owner.world.newLinkedItem("tasks", "project", below, { name: "Fill", status: "done" });

    const preview = await move(owner, own, project, true);
    expect(preview).toMatchObject({
      kind: "preview",
      changesAudience: true,
      contents: { shared: { subprojects: 1, tasks: 1 } },
    });
    expect((await move(owner, own, project)).kind).toBe("moved");

    for (const id of [own, below, task]) expect(await tenantsOf(id), id).toEqual([shared.spaceId]);
    expect(await projectsOf(own)).toContain(project);
    expect((await rowsOf(task))[0]?.properties.assignees).toEqual([owner.userId]);
  });

  it("changes the project in the person's own tenant by the ordinary relation", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const [first, second] = [await owner.world.newProject(), await owner.world.newProject()];
    const task = await owner.world.newLinkedItem("tasks", "project", first, { name: "Mow" });
    const file = await owner.world.newLinkedItem("files", "projects", first, { name: "a.txt" });

    for (const id of [task, file]) {
      expect(await move(owner, id, second)).toEqual({
        kind: "moved",
        place: { tenantId: owner.tenantId, member: null },
      });
      expect(await projectsOf(id)).toEqual([second]);
    }
    expect(await move(owner, second, first)).toMatchObject({ kind: "moved" });
    expect(await projectsOf(second)).toContain(first);
    for (const id of [task, file, second]) {
      await move(owner, id, null);
    }
    expect(await projectsOf(task)).toEqual([]);
    expect(await projectsOf(file)).toEqual([]);
    expect(await projectsOf(second)).toEqual([]);
  });

  it("copies the people of the item from their originals only", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const world = await twoProjects(adminPool, pool, owner, { personInB: false });
    const a = await shareA(adminPool, pool, world);
    await memberWorksInA(pool, a);
    const b = await shareWithEditor(adminPool, pool, owner, world.projectB);
    const task = await item(owner, "tasks", { name: "Call Petra" });
    await owner.world.link("tasks", "people", task, world.person);

    expect((await move(owner, task, world.projectB)).kind).not.toBe("preview");
    for (const { id } of (
      await adminPool.query<{ id: string }>("SELECT id FROM project_transfers WHERE project_item_id = $1", [task])
    ).rows) {
      await runTransferStrictly(pool, id);
    }

    expect(await tenantsOf(task)).toEqual([b.spaceId]);
    expect(await findStrings(adminPool, b.spaceId, Object.values(PLANTED))).toEqual([]);
    const shown = await findStrings(adminPool, b.spaceId, [OWNED.note, OWNED.phone]);
    expect(new Set(shown.map((found) => found.text))).toEqual(new Set([OWNED.note, OWNED.phone]));
  });
});

/** Puts the event into the account calendar that holds `synced`, as the person does by changing its calendar. */
async function moveToCalendarOf(owner: ShareOwner, eventId: string, synced: string): Promise<void> {
  const calendarOf = async (id: string): Promise<string> => {
    const { rows } = await adminPool.query<{ id: string }>(
      `SELECT c.id FROM item_relations r JOIN items c ON c.id IN (r.item_a, r.item_b)
         JOIN databases d ON d.id = c.database_id AND d.owner_module_id = 'calendars'
        WHERE $1 IN (r.item_a, r.item_b)`,
      [id],
    );
    const calendar = rows[0]?.id;
    if (calendar === undefined) throw new Error("The event has no calendar");
    return calendar;
  };
  const [from, to] = [await calendarOf(eventId), await calendarOf(synced)];
  await owner.world.run(() =>
    withTransaction(pool, async (client) => {
      const property = await getPropertyByKey(client, owner.world.databaseId("events"), "calendar");
      if (!property) throw new Error("Events have no calendar property");
      const edge = { relationPropertyId: property.id, callerItemId: eventId };
      await deleteRelationWithClient(client, { ...edge, targetItemId: from }, undefined, { writerKind: "user" });
      await createRelationWithClient(client, { ...edge, targetItemId: to }, undefined, { writerKind: "user" });
    }),
  );
}

describe("a file that has its company only from the project it leaves", () => {
  it("moves with its task and keeps its id, and the space learns nothing of the company", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const former = await owner.world.newProject({ name: "Former" });
    const company = await item(owner, "companies", { name: "Zzsecretcompany" });
    await owner.world.link("projects", "company", former, company);
    const task = await item(owner, "tasks", { name: "Sow" });
    await owner.world.link("tasks", "project", task, former);
    const file = await fileWith(owner, "plan.txt");
    await owner.world.link("tasks", "files", task, file);
    await propagateValueLinks(adminPool, pool);
    expect(await companiesLinkedTo(adminPool, file)).toEqual([company]);

    await moveOut(owner, task, project);

    expect(await tenantsOf(file)).toEqual([shared.spaceId]);
    expect(await companiesLinkedTo(adminPool, file)).toEqual([]);
    expect(await tenantsOf(company)).toEqual([owner.tenantId]);
    expect(await findStrings(adminPool, shared.spaceId, ["Zzsecretcompany", company])).toEqual([]);
  });

  it("is not linked to the copy of that company the space has already", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const former = await owner.world.newProject({ name: "Former" });
    const company = await item(owner, "companies", { name: "Nursery" });
    await owner.world.link("projects", "company", former, company);
    const brought = await bringIntoSharedProject(pool, owner.tenantId, {
      userId: owner.userId,
      projectId: project,
      itemId: company,
      dryRun: false,
    });
    if (!("copy" in brought)) throw new Error("The company was not brought");
    const task = await item(owner, "tasks", { name: "Sow" });
    await owner.world.link("tasks", "project", task, former);
    const file = await fileWith(owner, "plan.txt");
    await owner.world.link("tasks", "files", task, file);
    await propagateValueLinks(adminPool, pool);
    expect(await companiesLinkedTo(adminPool, file)).toEqual([company]);

    await moveOut(owner, task, project);

    expect(await tenantsOf(file)).toEqual([shared.spaceId]);
    expect(await companiesLinkedTo(adminPool, file)).toEqual([]);
    const { rows } = await adminPool.query(
      "SELECT 1 FROM personal_space_links WHERE tenant_id = $1 AND $2 IN (item_a, item_b) AND $3 IN (item_a, item_b)",
      [owner.tenantId, file, company],
    );
    expect(rows).toHaveLength(1);
  });
});

describe("what hangs on a project that is moved in", () => {
  it("counts its health record and shows it whole to every member once the job ran", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const own = await owner.world.newProject({ name: "Recovery" });
    const record = await item(owner, "healthRecords", { name: "Knee surgery" });
    await owner.world.link("healthRecords", "projects", record, own);
    await owner.world.run(() => writePageTextBlocks(pool, record, ["Keep the leg up"]));

    expect(await move(owner, own, project, true)).toMatchObject({
      contents: { copied: { healthRecords: 1 } },
    });
    await clearQueue(adminPool);
    expect((await move(owner, own, project)).kind).toBe("moved");
    for (const job of await queuedJobs(adminPool)) {
      if (job.task !== CORE_TASK_NAMES.SYNC_SHARED_COPY || job.tenantId === null) continue;
      const tenantId = job.tenantId;
      await runMemberlessContentWork(() => runInTenant(tenantId, () => handleSyncSharedCopyTask(pool, job.payload)));
    }

    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT copy_id AS id FROM project_transfer_copies WHERE space_tenant_id = $1 AND kind = 'healthRecord'",
      [shared.spaceId],
    );
    expect(rows).toHaveLength(1);
    const seen = await findStrings(adminPool, shared.spaceId, ["Knee surgery", "Keep the leg up"]);
    expect(new Set(seen.map((found) => found.text))).toEqual(new Set(["Knee surgery", "Keep the leg up"]));
    expect(await tenantsOf(record)).toEqual([owner.tenantId]);
  });
});

/** A subscribed feed of one meeting with this title. */
const townhall = (name: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Test//EN",
    "BEGIN:VEVENT",
    "UID:townhall@example.test",
    `SUMMARY:${name}`,
    "DTSTART:20270107T090000",
    "DTEND:20270107T100000",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

/** Moves the item and runs the transfer the move left to a job. */
async function movedIn(person: ShareOwner, itemId: string, projectId: string): Promise<void> {
  const result = await move(person, itemId, projectId);
  if (result.kind === "transfer") await runTransferStrictly(pool, result.transferId);
}

describe("what goes with the item that is moved in", () => {
  it.each(["file", "transcript"] as const)(
    "takes a recording and its transcript when the %s is named",
    async (named) => {
      const { owner, root: project, shared } = await sharedProject();
      await owner.world.run(() => enableAppModulesForTest(pool, "transcripts"));
      const file = await fileWith(owner, "standup.m4a");
      const transcript = (
        await owner.world.run(() =>
          createTranscriptRecord(pool, owner.world.databaseId("transcripts"), {
            name: "Standup",
            link: `alldots://items/${file}`,
          }),
        )
      ).id;

      await movedIn(owner, named === "file" ? file : transcript, project);

      expect({ file: await tenantsOf(file), transcript: await tenantsOf(transcript) }).toEqual({
        file: [shared.spaceId],
        transcript: [shared.spaceId],
      });
    },
  );

  it.each([
    { levels: 9, moved: true },
    { levels: 10, moved: false },
  ])("moves a tree of $levels levels under a shared project only within the depth of the tree", async (tree) => {
    const { owner, root: project, shared } = await sharedProject();
    const chain = await owner.world.newChain(tree.levels);

    // A tree past the depth fails for good in the request, which answers that the item cannot go there.
    const outcome = await movedIn(owner, chain[0]!, project).then(
      () => "moved",
      (error: unknown) => (error instanceof ConflictError ? error.code : error),
    );

    expect(outcome).toBe(tree.moved ? "moved" : "item_not_shareable");
    expect(await transferStates(chain[0]!)).toEqual([tree.moved ? "done" : "failed"]);
    const holder = tree.moved ? shared.spaceId : owner.tenantId;
    for (const id of chain) expect(await tenantsOf(id), id).toEqual([holder]);
  });

  it("takes the whole series of events when one day of it is named", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const series = await item(owner, "events", {
      name: "Watering",
      date: "2027-03-03",
      timeFrom: "08:00",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    const day = await owner.world.run(() => openSeriesDay(pool, series, "2027-03-10", owner.userId));

    await movedIn(owner, day, project);

    for (const id of [series, day]) {
      expect(await tenantsOf(id), id).toEqual([shared.spaceId]);
      expect(await projectsOf(id), id === series ? "series" : "day").toEqual([project]);
    }
  });

  it("adds the conversation of a project an editor moves in, and links it to the task there", async () => {
    const { root: project, shared } = await sharedProject();
    const { editor } = shared;
    const own = await editor.world.newProject({ name: "Beds" });
    const account = await addMailAccount(pool, editor);
    const { threadItemId } = await receiveMail(pool, account, { id: "<editor-task@x>", day: 1 });
    const task = await editor.world.newLinkedItem("tasks", "project", own, { name: "Answer" });
    await editor.world.link("threads", "project", threadItemId, own);
    await editor.world.link("threads", "tasks", threadItemId, task);
    await editor.world.run(() =>
      withTransaction(pool, (client) =>
        updateItemWithClient(
          client,
          {
            databaseId: editor.world.databaseId("threads"),
            itemId: threadItemId,
            propertiesPatch: { suggestedProject: { projectId: project, spaceId: shared.spaceId } },
          },
          { allowedSystemKeys: ["suggestedProject"] },
        ),
      ),
    );
    await clearQueue(adminPool);

    await movedIn(editor, own, project);
    await copyConversations(adminPool, pool);

    const { rows } = await adminPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM mail_threads t
         JOIN item_relations r ON r.tenant_id = t.tenant_id AND t.item_id IN (r.item_a, r.item_b)
        WHERE t.tenant_id = $1 AND $2 IN (r.item_a, r.item_b)`,
      [shared.spaceId, task],
    );
    expect(rows).toEqual([{ n: 1 }]);
    const { rows: suggestions } = await adminPool.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM items WHERE properties ? 'suggestedProject' AND tenant_id = ANY($1::uuid[])",
      [[shared.spaceId, editor.tenantId]],
    );
    expect(suggestions).toEqual([{ tenant_id: editor.tenantId }]);
  });

  it("goes on following the feed of the editor who moves a subscribed event, while they may write", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const { editor } = shared;
    const calendar = (
      await editor.world.run(() =>
        withTransaction(pool, (client) =>
          createItemWithClient(
            client,
            {
              databaseId: editor.world.databaseId("calendars"),
              properties: { name: "Feed", color: "#8E8E93", kind: "subscription" },
            },
            { allowedSystemKeys: ["kind"], systemOwnerProcess: CALENDAR_MODULE_ID },
          ),
        ),
      )
    ).id;
    const importFeed = (name: string) =>
      editor.world.run(() =>
        withTransaction(pool, (client) =>
          importSubscribedEvents(client, { calendarItemId: calendar, body: townhall(name) }),
        ),
      );
    await importFeed("Townhall");
    const { rows: feed } = await adminPool.query<{ id: string }>(
      "SELECT id FROM items WHERE tenant_id = $1 AND database_id = $2",
      [editor.tenantId, editor.world.databaseId("subscribedEvents")],
    );
    const companion = (
      await editor.world.run(() =>
        withTransaction(pool, (client) =>
          ensureEventPage(client, feed[0]!.id, {
            writer: { writerKind: "user" },
            actingUserId: editor.userId,
            humanWriterUserId: editor.userId,
          }),
        ),
      )
    ).eventId;

    await movedIn(editor, companion, project);
    await runQueuedPairingJobs(adminPool, pool, editor.tenantId);
    await importFeed("Townhall moved");
    await runQueuedPairingJobs(adminPool, pool, editor.tenantId);

    expect((await rowsOf(companion)).map((row) => [row.tenant_id, row.properties.name])).toEqual([
      [shared.spaceId, "Townhall moved"],
    ]);

    // What the editor's own tenant puts into their timeline: the feed's entry, unless it is left out.
    const feedEntries = async () => {
      const timeline = await editor.world.run(() =>
        withTransaction(pool, (client) =>
          readCalendarTimeline(client, { from: "2027-01-07", to: "2027-01-07", shape: "full" }),
        ),
      );
      return timeline.items.flatMap((entry) => ("title" in entry ? [entry.title] : []));
    };
    const events = (
      await adminPool.query<{ database_id: string }>("SELECT database_id FROM items WHERE tenant_id = $1 AND id = $2", [
        shared.spaceId,
        companion,
      ])
    ).rows[0]!.database_id;
    const byOwner = async (work: () => Promise<unknown>) => {
      await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, work);
      await runQueuedPairingJobs(adminPool, pool, shared.spaceId);
    };
    const user = { writerKind: "user" } as const;
    expect(await feedEntries()).toEqual([]);
    await byOwner(() => createChokePoint(pool).softDeleteItem(events, companion, owner.userId, user));
    expect(await feedEntries()).toEqual(["Townhall moved"]);
    await byOwner(() => createChokePoint(pool).restoreItem(events, companion, owner.userId, user));
    expect(await feedEntries()).toEqual([]);

    const kept = async () =>
      (await adminPool.query("SELECT 1 FROM shared_companion_events WHERE tenant_id = $1", [editor.tenantId])).rowCount;
    expect(await kept()).toBe(1);
    await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
      changeSpaceMemberRole(pool, {
        spaceId: shared.spaceId,
        actorUserId: owner.userId,
        memberUserId: editor.userId,
        role: "viewer",
      }),
    );
    await runQueuedPairingJobs(adminPool, pool, editor.tenantId);
    expect(await kept()).toBe(0);
    expect(await feedEntries()).toEqual(["Townhall moved"]);
    await importFeed("Townhall again");
    await runQueuedPairingJobs(adminPool, pool, editor.tenantId);
    expect((await rowsOf(companion))[0]?.properties.name).toBe("Townhall moved");
  });
});

describe("a task made from a mail conversation of the shared project", () => {
  it("is assigned to the editor who makes it, alone", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const project = await owner.world.newProject({ name: "Garden" });
    const account = await addMailAccount(pool, owner);
    const { threadItemId } = await receiveMail(pool, account, { id: "ask", day: 1 });
    await owner.world.link("threads", "project", threadItemId, project);
    const shared = await shareWithEditor(adminPool, pool, owner, project);
    await copyConversations(adminPool, pool);
    const { userId } = shared.editor;
    const { rows: threads } = await adminPool.query<{ id: string }>(
      "SELECT id FROM mail_threads WHERE tenant_id = $1",
      [shared.spaceId],
    );
    const threadId = threads[0]!.id;

    await runInSpace(shared.spaceId, { userId, role: "editor" }, () =>
      createMailThreadTaskCreateRouteHandler(
        pool,
        {},
      )({
        params: { threadId },
        body: { name: "Answer them" },
        identity: { user: { id: userId, locale: "en" } },
      }),
    );

    const { rows } = await adminPool.query<{ assignees: unknown }>(
      "SELECT properties -> 'assignees' AS assignees FROM items WHERE tenant_id = $1 AND properties ->> 'name' = $2",
      [shared.spaceId, "Answer them"],
    );
    expect(rows).toEqual([{ assignees: [userId] }]);
  });
});

describe("meetings an editor moves in, once the sharing ends", () => {
  const UID = "editor-review@example.test";

  it("are local events of the owner, who can change them without mailing anybody", async () => {
    const mails = guestMails(adminPool, pool);
    const { owner, root: project, shared } = await sharedProject();
    const { editor } = shared;
    const invited = await editor.world.newLinkedItem("events", "project", await editor.world.newProject(), {
      name: "With guests",
      date: "2027-01-07",
      timeFrom: "10:00",
    });
    await editor.world.run(() => withTransaction(pool, (client) => inviteGuestByEmail(client, invited)));
    // A meeting waits for its invitation to leave before it moves.
    await mails.send();
    const mailbox = { userId: editor.userId, world: await setupMailAttachmentWorld(pool, editor.tenantId) };
    const mail = createInvitationMail(pool);
    await mail.deliver(mailbox.world, "invite-0", ics({ uid: UID }));
    const invitationOfEditor = async () =>
      (
        await adminPool.query<{ id: string; properties: unknown }>(
          "SELECT id, properties FROM items WHERE tenant_id = $1 AND properties ->> 'uid' = $2",
          [editor.tenantId, UID],
        )
      ).rows;
    await mail.respond(mailbox, (await invitationOfEditor())[0]!.id, "accepted");
    await clearQueue(adminPool);
    const { rows: received } = await adminPool.query<{ id: string }>(
      `SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id AND d.owner_module_id = 'events'
        WHERE i.tenant_id = $1 AND i.id <> $2`,
      [editor.tenantId, invited],
    );
    const meetings = [invited, received[0]!.id];
    for (const id of meetings) {
      const result = await move(editor, id, project);
      if (result.kind === "transfer") await runTransferStrictly(pool, result.transferId);
      expect(await tenantsOf(id)).toEqual([shared.spaceId]);
    }
    const invitation = await invitationOfEditor();

    await clearQueue(adminPool);
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);
    const mailing = async () =>
      (await queuedJobs(adminPool)).filter((job) => /Invitation|mailSend|Reply/i.test(job.task));
    expect(await mailing()).toEqual([]);

    for (const id of meetings) {
      expect(await tenantsOf(id)).toEqual([owner.tenantId]);
      await owner.world.run(() =>
        createChokePoint(pool).updateItem(
          { databaseId: owner.world.databaseId("events"), itemId: id, propertiesPatch: { timeFrom: "09:00" } },
          owner.userId,
          owner.userId,
          { writerKind: "user" },
        ),
      );
    }
    expect(await mailing()).toEqual([]);
    const { rows: locks } = await adminPool.query(
      "SELECT 1 FROM event_calendar_facts WHERE tenant_id = $1 AND lock IS NOT NULL",
      [owner.tenantId],
    );
    expect(locks).toEqual([]);
    const { rows: invitedEdges } = await adminPool.query(
      "SELECT 1 FROM item_relations WHERE tenant_id = $1 AND metadata ? 'invitation'",
      [owner.tenantId],
    );
    expect(invitedEdges).toEqual([]);
    expect(await findStrings(adminPool, owner.tenantId, [UID])).toEqual([]);
    expect(await invitationOfEditor()).toEqual(invitation);
    mails.close();
  });
});

describe("a refused move", () => {
  it("writes nothing and says the same to a dry run", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const second = await sharedProject(owner);
    const foreign = await sharedProject();
    await runInTenant(foreign.shared.spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, foreign.shared.spaceId, owner.userId, "editor")),
    );
    const viewer = await viewerOf(shared);
    const mine = await owner.world.newProject();
    const sub = await owner.world.newProject({ name: "Sub" });
    const task = await owner.world.newLinkedItem("tasks", "project", mine, { name: "Dig" });
    for (const id of [task, sub]) expect((await move(owner, id, project)).kind).toBe("moved");
    const viewers = await item(viewer, "tasks", { name: "Look" });
    const stranger = await newShareOwner(adminPool, pool);
    const strangers = await item(stranger, "tasks", { name: "Peek" });
    const cases: [string, ShareOwner, string, string | null, object][] = [
      ["into one they only edit", owner, task, foreign.root, { code: "space_owner_required" }],
      ["an editor moves out", shared.editor, task, null, { code: "space_owner_required" }],
      ["a viewer moves out", viewer, task, null, { code: "space_read_only" }],
      ["a viewer moves in", viewer, viewers, project, { code: "space_read_only" }],
      ["the root of a shared project", owner, project, null, { code: "project_shared" }],
      ["a project of somebody else", stranger, strangers, project, { code: "not_found" }],
      ["an unknown project", stranger, strangers, randomUUID(), { code: "not_found" }],
      ["an item of somebody else", stranger, task, null, { code: "not_found" }],
    ];
    const tenants = [owner, shared.editor, viewer, stranger].map((person) => person.tenantId);
    tenants.push(shared.spaceId, second.shared.spaceId, foreign.shared.spaceId);
    const before = await written(...tenants);

    for (const [name, person, itemId, target, error] of cases) {
      await expect(move(person, itemId, target), name).rejects.toMatchObject(error);
      await expect(move(person, itemId, target, true), `${name}, dry`).rejects.toMatchObject(error);
    }
    expect(await written(...tenants)).toEqual(before);
  });

  it("is refused for a kind that no shared project holds", async () => {
    const { owner, root: project } = await sharedProject();
    const person = await item(owner, "people", { name: "Ada" });

    await expect(move(owner, person, project)).rejects.toMatchObject({ code: "item_not_shareable" });
  });

  it("waits out a share that is under way", async () => {
    const { owner, root: project } = await sharedProject();
    const leaving = await owner.world.newProject({ name: "Leaving" });
    const task = await owner.world.newLinkedItem("tasks", "project", leaving, { name: "Dig" });
    await runAsSystem("test", () => startProjectShare(pool, { userId: owner.userId, projectId: leaving }));

    await expect(move(owner, task, project)).rejects.toMatchObject({ code: "project_transfer_running" });
    await expect(move(owner, task, project, true)).rejects.toMatchObject({ code: "project_transfer_running" });
  });

  it.each([
    ["was not saved", "failed", null, "eventsNotSaved"],
    ["waits for a sign-in", "pending", "reauthorizationRequired", "calendarSignIn"],
  ])("is refused, with the event, when a change of one %s", async (_what, status, code, reason) => {
    const { owner, root: project } = await sharedProject();
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "work", color: null, readOnly: false, ctag: null });
    fake.putEvent("work", remoteEvent("standup", { name: "standup", date: "2027-01-06" }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const synced = await syncedEventId(adminPool, owner.tenantId, "standup");
    const own = await owner.world.newProject({ name: "Work" });
    const event = await owner.world.newLinkedItem("events", "project", own, { name: "Changed", date: "2027-02-01" });
    await moveToCalendarOf(owner, event, synced);
    const { rowCount } = await adminPool.query(
      "UPDATE calendar_event_push_state SET status = $3, last_error_code = $4 WHERE tenant_id = $1 AND event_item_id = $2",
      [owner.tenantId, event, status, code],
    );
    expect(rowCount).toBe(1);
    const task = await owner.world.newLinkedItem("tasks", "project", own, { name: "Prepare" });
    const refusal = { code: "item_not_shareable", details: { reason, events: [{ id: event, name: "Changed" }] } };

    for (const itemId of [event, own]) {
      await expect(move(owner, itemId, project), itemId).rejects.toMatchObject(refusal);
      await expect(move(owner, itemId, project, true), itemId).rejects.toMatchObject(refusal);
    }
    expect((await move(owner, task, project)).kind).toBe("moved");

    await owner.world.run(() => createChokePoint(pool).softDeleteItem(owner.world.databaseId("events"), event));
    expect((await move(owner, own, project, true)).kind).toBe("preview");
  });
});

/** A move of a task with a page, which the job prepares, so that the request leaves it to the job. */
async function movePrepared() {
  const { owner, root: project, shared } = await sharedProject();
  const editor = shared.editor;
  const task = await item(editor, "tasks", { name: "Prune roses" });
  await editor.world.run(() => writePageTextBlocks(pool, task, ["Before winter"]));
  const transferId = await accepted(editor, task, project);
  return { owner, project, shared, editor, task, transferId };
}

const failingMove = (error: Error): TransferSteps => ({
  ...TRANSFER_STEPS,
  item: {
    ...TRANSFER_STEPS.item,
    move: {
      name: "failing",
      run: async () => {
        throw error;
      },
    },
  },
});

/** Runs the job until the transfer has ended, the run that tells the person included. */
async function runToEnd(transferId: string, steps?: TransferSteps): Promise<void> {
  for (let run = 0; run < 14; run += 1) {
    await adminPool.query("UPDATE project_transfers SET lease_until = now() - interval '1 second' WHERE id = $1", [
      transferId,
    ]);
    await runTransfer(pool, transferId, steps);
  }
}

describe("a move that was accepted and failed for good", () => {
  const link = (task: string) => `?page=item&id=${task}&database=tasks`;

  it.each([
    ["uses up its attempts", new Error("The step failed")],
    ["meets a full disk", Object.assign(new Error("No space left"), { code: "ENOSPC" })],
  ])("is told once to the person who moved it when it %s", async (_what, error) => {
    const { owner, editor, task, transferId } = await movePrepared();

    await runToEnd(transferId, failingMove(error));

    expect(await transferStates(task)).toEqual(["failed"]);
    expect(await tenantsOf(task)).toEqual([editor.tenantId]);
    expect(await notices(editor.tenantId)).toEqual([
      {
        title: "It could not be moved",
        body: '"Prune roses" stayed where it was. You can try to move it again.',
        link_href: link(task),
      },
    ]);
    expect(await notices(owner.tenantId)).toEqual([]);
  });

  it("is told once when the project stops being shared meanwhile, also by a job that died first", async () => {
    const { owner, project, editor, task, transferId } = await movePrepared();
    await runTransferStrictly(pool, (await endShare(pool, owner, project)).id);

    // The process stops after each commit in turn, the one that ends the transfer among them.
    for (let commits = 1; commits <= 6; commits += 1) {
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
      await runTransfer(stoppingAfterCommit(pool, commits), transferId).catch(() => undefined);
    }
    await runToEnd(transferId);

    expect(await tenantsOf(task)).toEqual([editor.tenantId]);
    expect(await notices(editor.tenantId)).toHaveLength(1);
  });

  it("tells nothing about a move that succeeded after two failed attempts", async () => {
    const { editor, shared, task, transferId } = await movePrepared();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await runTransfer(pool, transferId, failingMove(new Error("The step failed")));
      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
    }

    await runToEnd(transferId);

    expect(await tenantsOf(task)).toEqual([shared.spaceId]);
    expect(await notices(editor.tenantId)).toEqual([]);
  });

  it.each([
    [
      "the item is in the trash",
      async (editor: ShareOwner, task: string) => {
        await editor.world.run(() => editor.world.cp.softDeleteItem(editor.world.databaseId("tasks"), task));
      },
    ],
    [
      "the account is not active",
      async (editor: ShareOwner) => {
        await setTestTenantStatus(adminPool, editor.tenantId, "suspended");
      },
    ],
  ])("tells nothing when %s", async (_what, change) => {
    const { editor, task, transferId } = await movePrepared();
    await change(editor, task);

    await runToEnd(transferId, failingMove(new Error("The step failed")));

    expect(await notices(editor.tenantId)).toEqual([]);
  });

  it("names no name of an item without one", async () => {
    const { root: project, shared } = await sharedProject();
    const task = await item(shared.editor, "tasks", {});
    await shared.editor.world.run(() => writePageTextBlocks(pool, task, ["Text"]));

    await runToEnd(await accepted(shared.editor, task, project), failingMove(new Error("The step failed")));

    expect((await notices(shared.editor.tenantId)).map((notice) => notice.body)).toEqual([
      "An item without a name stayed where it was. You can try to move it again.",
    ]);
  });
});

describe("a move beside what the shared project already holds", () => {
  const copiesIn = async (spaceId: string) =>
    (
      await adminPool.query<{ kind: string; original_id: string; copy_id: string }>(
        "SELECT kind, original_id, copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND kind <> 'database'",
        [spaceId],
      )
    ).rows;
  const linksOf = async (tenantId: string, id: string) =>
    (
      await adminPool.query<{ other: string }>(
        `SELECT CASE WHEN item_a = $2 THEN item_b ELSE item_a END AS other FROM item_relations
          WHERE tenant_id = $1 AND $2 IN (item_a, item_b)`,
        [tenantId, id],
      )
    ).rows.map((row) => row.other);

  it("uses the copy of a person, makes a purged one anew and keeps the health records' rows", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const person = await item(owner, "people", { name: "Petra" });
    const recovery = await owner.world.newProject({ name: "Recovery" });
    const record = await item(owner, "healthRecords", { name: "Knee" });
    await owner.world.link("healthRecords", "projects", record, recovery);
    await move(owner, recovery, project);
    for (const transfer of (
      await adminPool.query<{ id: string }>("SELECT id FROM project_transfers WHERE project_item_id = $1", [recovery])
    ).rows) {
      await runTransferStrictly(pool, transfer.id);
    }
    const tasks = [];
    for (const name of ["Call", "Write", "Visit"]) {
      const task = await item(owner, "tasks", { name });
      await owner.world.link("tasks", "people", task, person);
      tasks.push(task);
    }

    for (const task of tasks.slice(0, 2)) await move(owner, task, project);
    const rows = await copiesIn(shared.spaceId);
    const copies = rows.filter((row) => row.kind === "person" && row.original_id === person);
    expect(copies).toHaveLength(1);
    const copy = copies[0]!.copy_id;
    for (const task of tasks.slice(0, 2)) expect(await linksOf(shared.spaceId, task)).toContain(copy);
    expect(rows.filter((row) => row.kind === "healthRecord")).toHaveLength(1);

    await adminPool.query("DELETE FROM item_relations WHERE tenant_id = $1 AND $2 IN (item_a, item_b)", [
      shared.spaceId,
      copy,
    ]);
    await adminPool.query("DELETE FROM items WHERE tenant_id = $1 AND id = $2", [shared.spaceId, copy]);
    await move(owner, tasks[2]!, project);

    const after = (await copiesIn(shared.spaceId)).filter((row) => row.original_id === person);
    expect(after).toHaveLength(1);
    expect(after[0]!.copy_id).not.toBe(copy);
    expect(await linksOf(shared.spaceId, tasks[2]!)).toContain(after[0]!.copy_id);
  });

  it("keeps the pages it brought as originals of the sharing", async () => {
    const { owner, root: project, shared } = await sharedProject();
    const task = await item(owner, "tasks", { name: "Draft" });
    await owner.world.run(() => writePageTextBlocks(pool, task, ["First"]));

    await runTransferStrictly(pool, await accepted(owner, task, project));

    const originals = await runInTenant(owner.tenantId, () =>
      withTransaction(pool, (client) => listSharedSourceDocIds(client, shared.spaceId)),
    );
    expect(originals.size).toBe(1);
  });

  it("ends a waiting move of anybody when the account deletion takes the space", async () => {
    const { owner, editor, task, transferId, shared } = await movePrepared();
    await removeSpaceMember(pool, { spaceId: shared.spaceId, actorUserId: owner.userId, memberUserId: editor.userId });
    const session = await createSession(adminPool, {
      userId: owner.userId,
      tokenHash: randomUUID(),
      platform: "web",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    await runAsSystem("test", () =>
      withTransaction(adminPool, (client) =>
        markSessionReauthenticated(client, { userId: owner.userId, sessionId: session.id }),
      ),
    );
    await runAsSystem("test", () =>
      deleteOwnAccount(pool, { userId: owner.userId, tenantId: owner.tenantId, sessionId: session.id }),
    );

    expect(await transferStates(task)).toEqual(["cancelled"]);
    await runToEnd(transferId);
    expect(await notices(editor.tenantId)).toHaveLength(1);
  });
});

describe("a move that is stopped or repeated", () => {
  it("has the item in exactly one tenant after every commit of the job, and ends in the space", async () => {
    let last = 1;
    for (let commits = 1; commits <= last; commits += 1) {
      const { editor, shared, task, transferId } = await movePrepared();
      const errors: unknown[] = [];
      await runTransfer(
        stoppingAfterCommit(pool, commits),
        transferId,
        observingErrors((_step, error) => errors.push(error)),
      ).catch(() => undefined);
      expect(await tenantsOf(task), `stopped after ${commits}`).toHaveLength(1);
      // Stops are tried until the run no longer reaches that many commits.
      const state = (await transferStates(task))[0];
      if (state !== "done") last = commits + 1;

      await adminPool.query("UPDATE project_transfers SET lease_until = NULL WHERE id = $1", [transferId]);
      if (state !== "done") await runTransferStrictly(pool, transferId);
      expect(await tenantsOf(task), `after ${commits}`).toEqual([shared.spaceId]);
      expect(await notices(editor.tenantId)).toEqual([]);
    }
    expect(last).toBeGreaterThan(5);
  }, 600_000);

  it("enters the person's tenant and then the space once each in the transaction of the move", async () => {
    const { shared, task, transferId } = await movePrepared();
    const entered: string[] = [];
    let inMove = false;
    const logging = afterEachStatement(pool, async (statement) => {
      if (statement.includes("set_config('lock_timeout'")) inMove = true;
      if (statement === "COMMIT") inMove = false;
      if (inMove && statement.includes("set_config('app.tenant_id'")) entered.push(statement);
    });

    await runTransferStrictly(logging, transferId);

    expect(await tenantsOf(task)).toEqual([shared.spaceId]);
    // The person's tenant and then the space.
    expect(entered).toHaveLength(2);
  });

  it("is one transfer for two requests at once, and a second move elsewhere waits", async () => {
    const first = await sharedProject();
    const second = await sharedProject(first.owner);
    const task = await item(first.owner, "tasks", { name: "Rake" });
    await first.owner.world.run(() => writePageTextBlocks(pool, task, ["Leaves"]));

    const results = await Promise.all([move(first.owner, task, first.root), move(first.owner, task, first.root)]);

    const ids = results.map((result) => (result.kind === "transfer" ? result.transferId : result.kind));
    expect(ids[0]).toBe(ids[1]);
    await expect(move(first.owner, task, second.root)).rejects.toMatchObject({ code: "project_transfer_running" });
    expect(await transferStates(task)).toEqual(["preparing"]);
  });

  it("does not move for a person who was removed or made a viewer while it waited", async () => {
    const { shared, editor, task, transferId } = await movePrepared();
    await adminPool.query("UPDATE tenant_memberships SET role = 'viewer' WHERE tenant_id = $1 AND user_id = $2", [
      shared.spaceId,
      editor.userId,
    ]);

    await runToEnd(transferId);

    expect(await transferStates(task)).toEqual(["failed"]);
    expect(await tenantsOf(task)).toEqual([editor.tenantId]);
    expect(await notices(editor.tenantId)).toHaveLength(1);
  });

  it("keeps the item where it is, also by a change of project, while it waits to cross", async () => {
    const { editor, task, transferId } = await movePrepared();
    const own = await editor.world.newProject({ name: "Own" });
    const refusal = { code: "project_transfer_running" };

    for (const target of [own, null]) {
      await expect(move(editor, task, target)).rejects.toMatchObject(refusal);
      await expect(move(editor, task, target, true)).rejects.toMatchObject(refusal);
    }
    expect(await projectsOf(task)).toEqual([]);
    await runToEnd(transferId);
    expect(await transferStates(task)).toEqual(["done"]);
  });

  it("does not move into a project that is being taken back", async () => {
    const { owner, project, editor, task, transferId } = await movePrepared();
    await endShare(pool, owner, project);

    await runToEnd(transferId);

    expect(await transferStates(task)).toEqual(["failed"]);
    expect(await tenantsOf(task)).toEqual([editor.tenantId]);
    expect(await notices(editor.tenantId)).toHaveLength(1);
  });

  it("refuses an unknown or trashed project of the person's own tenant, to a dry run too", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const task = await item(owner, "tasks", { name: "Sweep" });
    const gone = await owner.world.newProject({ name: "Gone" });
    await owner.world.run(() => createChokePoint(pool).softDeleteItem(owner.world.databaseId("projects"), gone));

    for (const target of [gone, task, randomUUID()]) {
      await expect(move(owner, task, target), target).rejects.toMatchObject({ code: "not_found" });
      await expect(move(owner, task, target, true), target).rejects.toMatchObject({ code: "not_found" });
    }
  });
});
