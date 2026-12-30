import { acceptSpaceInvitation } from "../tenancy/spaceInvitations.js";
import pg, { type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { readSharingPreview } from "../projectTransfer/preview.js";
import { requestProjectShare, type NewProjectShare } from "../projectTransfer/requestProjectShare.js";
import { readProjectSharing } from "../projectTransfer/sharingState.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { addMailAccount, copyConversations, receiveMail } from "../testSupport/projectMailFixtures.js";
import { addAgentSetup } from "../testSupport/projectMoveAgentFixtures.js";
import {
  clearQueue,
  letLeaseRunOut,
  newShareOwner,
  runTransfer,
  runTransferStrictly,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { endShare, shareWithEditor } from "../testSupport/projectReturnFixtures.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { leaveSpace, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { openSeriesDay } from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const USER = { writerKind: "user" } as const;

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

const share: NewProjectShare = {
  invitations: [{ email: "guest@example.test", role: "editor" }],
  calendarWriteThrough: true,
};

const request = (owner: ShareOwner, projectId: string) =>
  runAsSystem("test", () => requestProjectShare(pool, { userId: owner.userId, projectId, newShare: () => share }));
const sharing = (owner: ShareOwner, projectId: string) =>
  runAsSystem("test", () => readProjectSharing(pool, owner.userId, projectId));
const preview = (owner: ShareOwner, projectId: string) =>
  runAsSystem("test", () => readSharingPreview(pool, owner.userId, projectId));

async function transferId(projectId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM project_transfers WHERE project_item_id = $1 ORDER BY created_at DESC",
    [projectId],
  );
  return rows[0]!.id;
}

/** `table` is a table and clause written by the test; every value goes in `params`. */
const counted = async (table: string, params: unknown[] = []): Promise<number> => {
  const { rows } = await adminPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`, params);
  return rows[0]!.n;
};

/** A project with synced events that were then moved into the owner's own calendar, so each waits to be sent. */
async function projectWithUnsentEvents(names: readonly string[], elsewhere?: string) {
  const owner = await newShareOwner(adminPool, pool);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  names.forEach((name, index) => {
    const recurrence = name === "weekly" ? { recurrenceRule: "FREQ=WEEKLY;BYDAY=MO" } : {};
    fake.putEvent("work", remoteEvent(name, { name, date: `2027-02-0${index + 1}`, ...recurrence }));
  });
  const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
  const projectId = (await owner.world.newChain(1))[0]!;
  const otherId = await owner.world.newProject({ name: "Elsewhere" });
  const events: Record<string, string> = {};
  const { rows } = await adminPool.query<{ id: string; calendar: boolean }>(
    `SELECT c.id FROM items c JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id
      WHERE c.tenant_id = $1 AND d.owner_module_id = 'calendars' AND c.properties->'isDefault' = 'true'::jsonb`,
    [owner.tenantId],
  );
  const own = rows[0]!.id;
  for (const name of names) {
    const eventId = await syncedEventId(adminPool, owner.tenantId, name);
    events[name] = eventId;
    await owner.world.link("events", "project", eventId, name === elsewhere ? otherId : projectId);
    const work = await adminPool.query<{ id: string }>(
      `SELECT c.id FROM item_relations r JOIN items c ON c.tenant_id = r.tenant_id AND c.id IN (r.item_a, r.item_b)
         JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id AND d.owner_module_id = 'calendars'
        WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b)`,
      [owner.tenantId, eventId],
    );
    await owner.world.run(() =>
      withTransaction(pool, async (client) => {
        const property = await getPropertyByKey(client, owner.world.databaseId("events"), "calendar");
        const edge = { relationPropertyId: property!.id, callerItemId: eventId };
        await deleteRelationWithClient(client, { ...edge, targetItemId: work.rows[0]!.id }, undefined, USER);
        await createRelationWithClient(client, { ...edge, targetItemId: own }, undefined, USER);
      }),
    );
  }
  await clearQueue(adminPool);
  const setPush = (name: string, status: string, code: string | null = null) =>
    adminPool.query(
      "UPDATE calendar_event_push_state SET status = $3, last_error_code = $4 WHERE tenant_id = $1 AND event_item_id = $2",
      [owner.tenantId, events[name], status, code],
    );
  const setSignIn = (needed: boolean) =>
    adminPool.query("UPDATE calendar_account_sync_state SET status = $2 WHERE account_item_id = $1", [
      accountId,
      needed ? "needsReauthorization" : "ok",
    ]);
  const waitForSignIn = async (name: string) => {
    await setPush(name, "pending", "reauthorizationRequired");
    await setSignIn(true);
  };
  const signIn = async (name: string) => {
    await setPush(name, "pending");
    await setSignIn(false);
  };
  const trash = (name: string) =>
    runInTenant(owner.tenantId, () =>
      createChokePoint(pool).softDeleteItem(owner.world.databaseId("events"), events[name]!),
    );
  const changeAtProvider = (name: string) =>
    fake.putEvent("work", remoteEvent(name, { name: `${name} at the provider`, date: "2027-02-01" }));
  const sync = () => runAccountSyncPass(pool, owner.tenantId, accountId, fake);
  return { owner, projectId, events, setPush, waitForSignIn, signIn, trash, changeAtProvider, sync };
}

describe("the preview of a share", () => {
  it("counts, kind by kind, what the move then does", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
    const root = await world.newProject({ name: "Garden" });
    const sub = await world.newProject({ name: "Beds" });
    await world.setParent(sub, root);
    const dig = await world.newLinkedItem("tasks", "project", root, { name: "Dig" });
    await addAgentSetup(pool, owner, root);
    const account = await addMailAccount(pool, owner);
    const conversation = await receiveMail(pool, account, { id: "<preview@x>", day: 1 });
    await world.link("threads", "project", conversation.threadItemId, root);
    const knee = await world.newLinkedItem("healthRecords", "projects", root, { name: "Knee" });
    await world.link("tasks", "healthRecords", dig, knee);
    await world.newLinkedItem("tasks", "project", sub, { name: "Water" });
    const gone = await world.newLinkedItem("tasks", "project", root, { name: "Forgotten" });
    await world.run(() => createChokePoint(pool).softDeleteItem(world.databaseId("tasks"), gone));
    await world.run(() =>
      withTransaction(pool, (client) =>
        createSubpageWithClient(client, { parent: { itemId: root }, title: "Plan" }, "user"),
      ),
    );
    await world.newLinkedItem("events", "project", root, { name: "Sowing", date: "2027-03-01" });
    await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
    await world.newLinkedItem("files", "projects", root, { name: "plan.txt" });
    const create = (database: string, name: string) =>
      world.run(
        async () => (await world.cp.createItem({ databaseId: world.databaseId(database), properties: { name } })).id,
      );
    await world.link("projects", "people", root, await create("people", "Petra"));
    const otherProject = await world.newProject({ name: "Kitchen" });
    const entry = await world.newLinkedItem("tasks", "project", otherProject, { name: "Elsewhere" });
    expect(entry).toBeTruthy();

    const walk = await world.newLinkedItem("files", "projects", root, { name: "walk.m4a" });
    await world.run(() =>
      withTransaction(pool, (client) =>
        client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [walk, root]),
      ),
    );
    await world.run(() => createChokePoint(pool).createDatabase({ name: "Tools", parentItemId: root }));
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    const guest = { email: "other@example.test", name: null, role: null, status: "accepted" as const };
    fake.putEvent("work", remoteEvent("meeting", { name: "Meeting", date: "2027-02-01" }, { attendees: [guest] }));
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    await world.link("events", "project", await syncedEventId(adminPool, owner.tenantId, "meeting"), root);

    const { contents } = await preview(owner, root);
    expect(contents).not.toBeNull();

    await request(owner, root);
    const id = await transferId(root);
    await runTransferStrictly(pool, id);
    await copyConversations(adminPool, pool);
    // `table` and `where` are written by the test; every value goes in `params`.
    const inSpace = async (
      table: "mail_threads" | "project_heartbeats" | "shared_health_records",
      where = "true",
      params: unknown[] = [],
    ) =>
      (
        await adminPool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table} row
             JOIN project_transfers t ON t.space_tenant_id = row.tenant_id WHERE t.id = $1 AND ${where}`,
          [id, ...params],
        )
      ).rows[0]!.n;
    const { rows } = await adminPool.query<{ key: string; n: number }>(
      `SELECT d.owner_module_id AS key, count(*)::int AS n FROM items i
         JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
         JOIN project_transfers t ON t.space_tenant_id = i.tenant_id
        WHERE t.id = $1 AND i.deleted_at IS NULL AND NOT i.properties ? 'systemActive'
        GROUP BY d.owner_module_id`,
      [id],
    );
    const moved = (key: string) => rows.find((row) => row.key === key)?.n ?? 0;
    /** Counted in the space the share moved into; `from` is written by the test. */
    const spaceCount = async (from: string) =>
      (
        await adminPool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${from}
             AND row.tenant_id = (SELECT space_tenant_id FROM project_transfers WHERE id = $1)`,
          [id],
        )
      ).rows[0]!.n;
    const recordings = await spaceCount("recording_requests row WHERE true");
    expect(contents!.shared).toMatchObject({
      subprojects: moved("projects") - 1,
      tasks: moved("tasks"),
      pages: moved("pages"),
      files: moved("files") - recordings,
      events: moved("events"),
      transcripts: moved("transcripts"),
      recordings,
      databases: await spaceCount("databases row WHERE row.owner_module_id IS NULL"),
      lockedEvents: await spaceCount("event_calendar_facts row WHERE row.lock IS NOT NULL"),
      mailThreads: await inSpace("mail_threads"),
      heartbeats: await inSpace("project_heartbeats", "row.origin = 'user' AND row.project_item_id = ANY($2::uuid[])", [
        [root, sub],
      ]),
    });
    expect(contents!.shared).toMatchObject({ mailThreads: 1, heartbeats: 2, hasAgentInstructions: true });
    // The row the system made with the instructions is not listed, and moves all the same.
    expect(await inSpace("project_heartbeats", "row.project_item_id = ANY($2::uuid[])", [[root, sub]])).toBe(3);
    expect(contents!.shared).toMatchObject({ subprojects: 1, tasks: 2, pages: 1, files: 1, events: 2 });
    expect(contents!.shared).toMatchObject({ recordings: 1, databases: 1, lockedEvents: 1 });
    expect(contents!.connectedCalendarEvents).toBe(
      await spaceCount("space_event_bindings row WHERE row.role = 'sourceOfTruth' AND row.state = 'active'"),
    );
    expect(contents!.connectedCalendarEvents).toBe(1);
    expect(contents!.copied).toEqual({ people: moved("people"), companies: moved("companies"), healthRecords: 1 });
    expect(await inSpace("shared_health_records")).toBe(1);
    expect(contents!.staysYours.mcpTools).toBe(1);
    expect(contents!.staysYours.links.map((link) => link.databaseKey)).not.toContain("healthRecords");
    expect(contents!.staysYours.trashedItems).toBe(1);
  });
});

describe("the preview of a share, beyond what the owner may see", () => {
  it("counts nothing that a disabled app module hides", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    const root = await world.newProject({ name: "Garden" });
    await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
    await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
    expect((await preview(owner, root)).contents!.shared.transcripts).toBe(1);

    await setAppModulesForTest(pool, owner.tenantId, { transcripts: false });

    expect((await preview(owner, root)).contents!.shared.transcripts).toBe(0);
  });

  it("counts no trashed item that a disabled app module hides", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
    const root = await world.newProject({ name: "Garden" });
    const walk = await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
    await world.run(() => createChokePoint(pool).softDeleteItem(world.databaseId("transcripts"), walk));
    expect((await preview(owner, root)).contents!.staysYours.trashedItems).toBe(1);

    await setAppModulesForTest(pool, owner.tenantId, { transcripts: false });

    expect((await preview(owner, root)).contents!.staysYours.trashedItems).toBe(0);
  });

  it("says nothing of the older versions of a page that a disabled app module hides", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    await setAppModulesForTest(pool, owner.tenantId, { transcripts: true });
    const root = await world.newProject({ name: "Garden" });
    const walk = await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
    const { rows } = await adminPool.query<{ id: string }>(
      `INSERT INTO docs (tenant_id, item_id) VALUES ($1, $2)
       ON CONFLICT (tenant_id, item_id) DO UPDATE SET kind = docs.kind RETURNING id`,
      [owner.tenantId, walk],
    );
    for (let i = 0; i < 2; i += 1) {
      await adminPool.query(
        `INSERT INTO doc_snapshot_history (tenant_id, doc_id, state, created_by, represented_at)
         VALUES ($1, $2, '', 'user', now())`,
        [owner.tenantId, rows[0]!.id],
      );
    }
    expect((await preview(owner, root)).contents!.staysYours.hasOlderPageVersions).toBe(true);

    await setAppModulesForTest(pool, owner.tenantId, { transcripts: false });

    expect((await preview(owner, root)).contents!.staysYours.hasOlderPageVersions).toBe(false);
  });

  it("names a subproject shared on its own only to a member of its space", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const root = await owner.world.newProject({ name: "Garden" });
    const sub = await owner.world.newProject({ name: "Beds" });
    await owner.world.setParent(sub, root);
    const { spaceId, editor } = await shareWithEditor(adminPool, pool, owner, sub);
    const named = async () => (await preview(owner, root)).contents!.notShared.sharedSubprojects;
    expect(await named()).toEqual([{ projectId: sub, name: "Beds" }]);

    await transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: editor.userId });
    await leaveSpace(pool, spaceId, owner.userId);

    expect(await named()).toEqual([{ projectId: sub, name: "" }]);
  });
});

describe("the cost of the preview", () => {
  it("takes as many queries for thirty events as for three", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const root = await owner.world.newProject({ name: "Garden" });
    const add = async (count: number) => {
      for (let i = 0; i < count; i += 1) {
        await owner.world.newLinkedItem("events", "project", root, { name: `e${i}`, date: "2027-03-01" });
      }
    };
    const queries = async () => {
      const spy = vi.spyOn(pg.Client.prototype, "query");
      try {
        await preview(owner, root);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    await add(3);
    const few = await queries();
    await add(27);

    expect(await queries()).toBe(few);
  });

  it("answers a project of 5,000 items, 300 of them connected events, within three seconds", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const { world } = owner;
    const root = await world.newProject({ name: "Garden" });
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    for (let i = 0; i < 300; i += 1) {
      fake.putEvent("work", remoteEvent(`e${i}`, { name: `e${i}`, date: "2027-02-01" }));
    }
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const connected = await syncedEventId(adminPool, owner.tenantId, "e0");
    await world.link("events", "project", connected, root);
    const task = await world.newLinkedItem("tasks", "project", root, { name: "t" });
    // The other events and tasks are linked as these two are; one by one they would take minutes.
    const OTHER_EVENTS =
      "SELECT event_item_id AS id FROM event_remote_state WHERE event_item_id <> $1 AND tenant_id = $3";
    const GIVEN_ITEMS = "SELECT unnest($3::uuid[]) AS id";
    // `others` is one of the two constants above, never built from data; every value goes in `params`.
    const linkLike = (template: string, others: typeof OTHER_EVENTS | typeof GIVEN_ITEMS, params: unknown[]) =>
      adminPool.query(
        `INSERT INTO item_relations
         SELECT (jsonb_populate_record(edge, jsonb_build_object(
                   'id', gen_random_uuid(),
                   'item_a', CASE WHEN edge.item_a = $1 THEN other.id ELSE edge.item_a END,
                   'item_b', CASE WHEN edge.item_b = $1 THEN other.id ELSE edge.item_b END))).*
           FROM item_relations edge, (${others}) other
          WHERE $1 IN (edge.item_a, edge.item_b) AND $2 IN (edge.item_a, edge.item_b)`,
        [template, root, ...params],
      );
    await linkLike(connected, OTHER_EVENTS, [owner.tenantId]);
    const { rows: copies } = await adminPool.query<{ id: string }>(
      `INSERT INTO items
       SELECT (jsonb_populate_record(item, jsonb_build_object('id', gen_random_uuid()))).*
         FROM items item, generate_series(1, 4698) WHERE item.id = $1 RETURNING id`,
      [task],
    );
    await linkLike(task, GIVEN_ITEMS, [copies.map((row) => row.id)]);
    // Bulk rows are planned for only once the statistics know them, as autovacuum sees to in a real database.
    await adminPool.query("ANALYZE");

    const started = performance.now();
    const answer = await preview(owner, root);
    const milliseconds = Math.round(performance.now() - started);

    console.info(`Preview of 5,000 items with 300 connected events: ${milliseconds} ms`);
    expect(answer.contents).toMatchObject({ shared: { tasks: 4699, events: 300 }, connectedCalendarEvents: 300 });
    expect(milliseconds).toBeLessThan(3_000);
  }, 180_000);
});

describe("a share that is on its way", () => {
  it("gives its space the name the project has when it moves", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const root = await owner.world.newProject({ name: "Garden" });
    await request(owner, root);
    await owner.world.run(async () => {
      const projects = owner.world.projectsDatabaseId;
      await createChokePoint(pool).updateItem({
        databaseId: projects,
        itemId: root,
        propertiesPatch: { name: "Orchard" },
      });
    });

    await runTransferStrictly(pool, await transferId(root));

    expect(await sharing(owner, root)).toMatchObject({ state: "shared", rootProjectName: "Orchard" });
  });
});

const listed = (events: readonly { id: string }[]) => events.map((event) => event.id);

describe("events that stand in the way of sharing", () => {
  it("lists every one, the not saved first, until each was dealt with", async () => {
    const project = await projectWithUnsentEvents(["conflict", "failed", "third", "waiting", "other"], "other");
    const { owner, projectId, events } = project;
    await project.setPush("other", "conflict");
    await project.setPush("conflict", "conflict");
    await project.setPush("failed", "failed");
    await project.setPush("third", "failed");
    await project.waitForSignIn("waiting");
    const notSaved = [events.conflict, events.failed, events.third];

    const written = async () => ({
      transfers: await counted("project_transfers"),
      invitations: await counted("space_invitations"),
      spaces: await counted("tenants WHERE kind = 'space'"),
    });
    const before = await written();

    const first = await preview(owner, projectId);
    expect(first).toMatchObject({ blocked: "eventsNotSaved", contents: null });
    expect(listed(first.blockedEvents)).toEqual(notSaved);
    expect(first.blockedEvents[0]).toEqual({
      id: events.conflict,
      name: "conflict",
      date: "2027-02-01",
      account: expect.stringContaining("@"),
    });
    await expect(request(owner, projectId)).rejects.toMatchObject({
      code: "project_not_shareable",
      details: { reason: "eventsNotSaved", events: first.blockedEvents },
    });

    // Neither a property no calendar stores nor what the provider changed is a change of a person to send.
    const file = await owner.world.newLinkedItem("files", "projects", projectId, { name: "agenda.txt" });
    await owner.world.link("events", "files", events.failed!, file);
    project.changeAtProvider("conflict");
    await project.sync();
    expect(listed((await preview(owner, projectId)).blockedEvents)).toEqual(notSaved);
    expect(await written()).toEqual(before);

    await project.setPush("conflict", "pending");
    await project.trash("failed");
    await project.trash("third");
    const waiting = await preview(owner, projectId);
    expect(waiting.blocked).toBe("calendarSignIn");
    expect(listed(waiting.blockedEvents)).toEqual([events.waiting]);

    await project.signIn("waiting");
    expect(await preview(owner, projectId)).toMatchObject({ blocked: null, blockedEvents: [] });
    expect(await request(owner, projectId)).toMatchObject({ state: "preparing", failure: null });
  });

  it("lists every waiting day of a series of the owner's own calendar", async () => {
    const project = await projectWithUnsentEvents(["weekly"]);
    const { owner, projectId, events } = project;
    const day = await runInTenant(owner.tenantId, () =>
      openSeriesDay(pool, events.weekly!, "2027-02-08", owner.userId),
    );
    await project.waitForSignIn("weekly");
    await adminPool.query(
      `INSERT INTO event_remote_state SELECT (jsonb_populate_record(s, jsonb_build_object('event_item_id', $2::text, 'remote_id', s.remote_id || '-day'))).*
         FROM event_remote_state s WHERE s.event_item_id = $1`,
      [events.weekly, day],
    );
    await adminPool.query(
      `INSERT INTO calendar_event_push_state (tenant_id, event_item_id, operation, status, last_error_code)
       VALUES ($1, $2, 'update', 'pending', 'reauthorizationRequired')
       ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET status = 'pending', last_error_code = 'reauthorizationRequired'`,
      [owner.tenantId, day],
    );

    const answer = await preview(owner, projectId);

    expect(listed(answer.blockedEvents).sort()).toEqual([events.weekly!, day].sort());
  });

  it("lists a changed day that was moved to another calendar and could not be sent there", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = new FakeCalendarProvider();
    for (const id of ["work", "home"]) {
      fake.addCalendar({
        remoteId: id,
        url: `/cal/${id}/`,
        name: `synced-${id}`,
        color: null,
        readOnly: false,
        ctag: null,
      });
    }
    fake.putEvent(
      "work",
      remoteEvent("weekly", { name: "weekly", date: "2027-01-06", recurrenceRule: "FREQ=WEEKLY;BYDAY=WE" }),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const series = await syncedEventId(adminPool, owner.tenantId, "weekly");
    await owner.world.link("events", "project", series, projectId);
    const day = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-13", owner.userId));
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: day, propertiesPatch: { name: "Changed" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    // The two synced calendars are the ones without a name; the series is in one of them.
    const { rows: calendars } = await adminPool.query<{ id: string; holds: boolean }>(
      `SELECT c.id, EXISTS (SELECT 1 FROM item_relations r WHERE r.tenant_id = c.tenant_id
                              AND c.id IN (r.item_a, r.item_b) AND $2 IN (r.item_a, r.item_b)) AS holds
         FROM items c JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id
        WHERE c.tenant_id = $1 AND d.owner_module_id = 'calendars' AND c.properties->>'name' IS NULL`,
      [owner.tenantId, series],
    );
    const work = calendars.find((calendar) => calendar.holds)!.id;
    const home = calendars.find((calendar) => !calendar.holds)!.id;
    await owner.world.run(() =>
      withTransaction(pool, async (client) => {
        const property = await getPropertyByKey(client, owner.world.databaseId("events"), "calendar");
        const edge = { relationPropertyId: property!.id, callerItemId: day };
        await deleteRelationWithClient(client, { ...edge, targetItemId: work }, undefined, USER);
        await createRelationWithClient(client, { ...edge, targetItemId: home }, undefined, USER);
      }),
    );
    const { rowCount } = await adminPool.query(
      `UPDATE calendar_event_push_state SET status = 'failed', last_error_code = 'moveUnsupported'
        WHERE tenant_id = $1 AND event_item_id = $2`,
      [owner.tenantId, day],
    );
    expect(rowCount).toBe(1);
    await clearQueue(adminPool);

    const second = await runInTenant(owner.tenantId, () => openSeriesDay(pool, series, "2027-01-20", owner.userId));
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: second, propertiesPatch: { name: "Changed too" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    await owner.world.run(() =>
      withTransaction(pool, async (client) => {
        const property = await getPropertyByKey(client, owner.world.databaseId("events"), "calendar");
        const edge = { relationPropertyId: property!.id, callerItemId: second };
        await deleteRelationWithClient(client, { ...edge, targetItemId: work }, undefined, USER);
        await createRelationWithClient(client, { ...edge, targetItemId: home }, undefined, USER);
      }),
    );
    const failed = await adminPool.query(
      `UPDATE calendar_event_push_state SET status = 'failed', last_error_code = 'moveUnsupported'
        WHERE tenant_id = $1 AND event_item_id = $2`,
      [owner.tenantId, second],
    );
    expect(failed.rowCount).toBe(1);
    await clearQueue(adminPool);

    const answer = await preview(owner, projectId);
    expect(answer.blocked).toBe("eventsNotSaved");
    expect(listed(answer.blockedEvents)).toEqual([day, second]);
  });

  // A locked series records nothing for its source at the move, so its change has to reach the provider first.
  it("ends a share with no progress when a locked series waits for a sign-in, and moves nothing", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    fake.putEvent(
      "work",
      remoteEvent(
        "meeting",
        { name: "Meeting", date: "2027-02-01", recurrenceRule: "FREQ=WEEKLY;BYDAY=MO" },
        { attendees: [{ email: "other@example.test", name: null, role: null, status: "accepted" }] },
      ),
    );
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "meeting");
    await owner.world.link("events", "project", eventId, projectId);
    await runInTenant(owner.tenantId, () => openSeriesDay(pool, eventId, "2027-02-08", owner.userId));
    await runInTenant(owner.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: owner.world.databaseId("events"), itemId: eventId, propertiesPatch: { name: "Changed" } },
        owner.userId,
        owner.userId,
        USER,
      ),
    );
    const { rowCount } = await adminPool.query(
      `UPDATE calendar_event_push_state SET status = 'pending', last_error_code = 'reauthorizationRequired'
        WHERE tenant_id = $1 AND event_item_id = $2`,
      [owner.tenantId, eventId],
    );
    expect(rowCount).toBe(1);
    await clearQueue(adminPool);
    // The series and its changed day are two Events.
    expect(await preview(owner, projectId)).toMatchObject({
      blocked: null,
      contents: { shared: { events: 2, lockedEvents: 2 }, connectedCalendarEvents: 2 },
    });
    await request(owner, projectId);
    const id = await transferId(projectId);

    await runTransfer(pool, id);
    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "preparing" }]);
    await adminPool.query("UPDATE project_transfers SET progress_at = now() - interval '31 minutes' WHERE id = $1", [
      id,
    ]);
    await letLeaseRunOut(adminPool, id);
    await runTransfer(pool, id);

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "failed", error_code: "no_progress" }]);
    expect(await sharing(owner, projectId)).toMatchObject({ state: "failed", failure: { reason: null, events: [] } });
    expect(await counted("items WHERE tenant_id = $1 AND id = $2", [owner.tenantId, eventId])).toBe(1);
  });

  it.each([
    { what: "comes to wait for a sign-in", errorCode: "calendar_sign_in_required", reason: "calendarSignIn" },
    { what: "comes to be not saved", errorCode: "project_not_shareable", reason: "eventsNotSaved" },
  ])("ends a share whose Event $what, and reads the failure anew for each answer", async ({ errorCode, reason }) => {
    const project = await projectWithUnsentEvents(["late"]);
    const { owner, projectId, events } = project;
    await request(owner, projectId);
    const id = await transferId(projectId);
    if (reason === "calendarSignIn") await project.waitForSignIn("late");
    else await project.setPush("late", "conflict");

    await runTransfer(pool, id);

    expect(await transfersOf(adminPool, projectId)).toMatchObject([{ state: "failed", error_code: errorCode }]);
    expect(await counted("items WHERE tenant_id = $1 AND id = $2", [owner.tenantId, events.late])).toBe(1);
    expect(await sharing(owner, projectId)).toMatchObject({
      state: "failed",
      spaceId: null,
      failure: {
        direction: "share",
        errorCode,
        reason,
        events: [{ id: events.late, name: "late" }],
      },
    });
    expect(
      await counted("space_invitations i JOIN project_transfers t ON t.space_tenant_id = i.tenant_id WHERE t.id = $1", [
        id,
      ]),
    ).toBe(0);

    await project.signIn("late");
    expect(await sharing(owner, projectId)).toMatchObject({ state: "failed", failure: { reason: null, events: [] } });
    await adminPool.query("UPDATE project_transfers SET error_code = 'storage_full' WHERE id = $1", [id]);
    expect(await sharing(owner, projectId)).toMatchObject({ failure: { reason: "storageFull", events: [] } });

    // In the trash the event is out of the way, and nothing waits for it.
    await project.trash("late");
    expect(await request(owner, projectId)).toMatchObject({ state: "preparing" });
    await runTransferStrictly(pool, await transferId(projectId));
    expect(await sharing(owner, projectId)).toMatchObject({ state: "shared", role: "owner" });
  });

  it("ends a return that would wait for a held deletion in an account that needs a sign-in", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    fake.putEvent("work", remoteEvent("review", { name: "Review", date: "2027-02-01" }));
    const accountId = await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const projectId = (await owner.world.newChain(1))[0]!;
    const eventId = await syncedEventId(adminPool, owner.tenantId, "review");
    await owner.world.link("events", "project", eventId, projectId);
    await request(owner, projectId);
    await runTransferStrictly(pool, await transferId(projectId));
    const spaceId = (await sharing(owner, projectId)).spaceId!;
    // The state a pass leaves of a deletion it has not decided yet, which no single pass of the fake produces.
    const held = await adminPool.query(
      `UPDATE bound_event_remote_state SET base_snapshot = base_snapshot || '{"goneSince":"2027-01-01T00:00:00Z"}'
        WHERE tenant_id = $1 AND space_event_id = $2`,
      [owner.tenantId, eventId],
    );
    expect(held.rowCount).toBe(1);
    const setAccount = (status: string) =>
      adminPool.query("UPDATE calendar_account_sync_state SET status = $2 WHERE account_item_id = $1", [
        accountId,
        status,
      ]);
    await setAccount("needsReauthorization");
    await endShare(pool, owner, projectId);

    await runTransfer(pool, await transferId(projectId));

    expect(await sharing(owner, projectId)).toMatchObject({
      state: "failed",
      spaceId,
      failure: {
        direction: "return",
        errorCode: "calendar_sign_in_required",
        reason: "calendarSignIn",
        events: [{ id: eventId, name: "Review", date: "2027-02-01", account: "me@example.test" }],
      },
    });
    expect(await counted("items WHERE tenant_id = $1 AND id = $2", [spaceId, eventId])).toBe(1);

    const editor = await newShareOwner(adminPool, pool);
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) => activateMembership(client, spaceId, editor.userId, "editor")),
    );
    await transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: editor.userId });
    // Which tenants a request of one of them names to the database.
    const askedBy = async (who: ShareOwner) => {
      const spy = vi.spyOn(pg.Client.prototype, "query");
      try {
        const answered = await sharing(who, projectId);
        return { answered, sent: JSON.stringify(spy.mock.calls) };
      } finally {
        spy.mockRestore();
      }
    };
    const taken = await askedBy(editor);
    expect(taken.answered).toMatchObject({
      role: "owner",
      state: "failed",
      failure: { reason: null, events: [] },
    });
    expect(taken.sent).toContain(editor.tenantId);
    expect(taken.sent).not.toContain(owner.tenantId);
    const former = await askedBy(owner);
    expect(former.answered).toMatchObject({ role: "editor", state: "shared", failure: null });
    expect(former.sent).toContain(owner.tenantId);
    expect(former.sent).not.toContain(editor.tenantId);

    await setAccount("ok");
    expect(await sharing(editor, projectId)).toMatchObject({
      state: "failed",
      failure: { reason: null, events: [] },
    });
  });

  it("shares once every unsaved event is dealt with, and the provider has each as its owner left it", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    await syncAccountCalendars(pool, owner.tenantId, owner.userId, fake);
    const { world } = owner;
    const projectId = (await world.newChain(1))[0]!;
    const { rows: tracked } = await adminPool.query<{ id: string }>(
      "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1",
      [owner.tenantId],
    );
    const push = (eventItemId: string) =>
      runInTenant(owner.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId }, { adapters: fake.registry() }),
      );
    const rename = (itemId: string, name: string) =>
      runInTenant(owner.tenantId, () =>
        createChokePoint(pool).updateItem(
          { databaseId: world.databaseId("events"), itemId, propertiesPatch: { name } },
          owner.userId,
          owner.userId,
          USER,
        ),
      );
    const moveToWork = (eventId: string) =>
      world.run(() =>
        withTransaction(pool, async (client) => {
          const property = await getPropertyByKey(client, world.databaseId("events"), "calendar");
          const edge = { relationPropertyId: property!.id, callerItemId: eventId };
          const { rows } = await client.query<{ id: string }>(
            `SELECT c.id FROM item_relations r JOIN items c ON c.id IN (r.item_a, r.item_b)
               JOIN databases d ON d.id = c.database_id AND d.owner_module_id = 'calendars'
              WHERE $1 IN (r.item_a, r.item_b)`,
            [eventId],
          );
          await deleteRelationWithClient(client, { ...edge, targetItemId: rows[0]!.id }, undefined, USER);
          await createRelationWithClient(client, { ...edge, targetItemId: tracked[0]!.id }, undefined, USER);
        }),
      );
    const setPush = (eventId: string, status: string, code: string | null = null) =>
      adminPool.query(
        "UPDATE calendar_event_push_state SET status = $3, last_error_code = $4 WHERE tenant_id = $1 AND event_item_id = $2",
        [owner.tenantId, eventId, status, code],
      );
    /** A new event of the account calendar whose first push has not reached the provider. */
    const unsaved = async (name: string, date: string) => {
      const id = await world.newLinkedItem("events", "project", projectId, { name, date });
      await moveToWork(id);
      return id;
    };
    const first = await unsaved("first", "2027-02-01");
    const second = await unsaved("second", "2027-02-02");
    const waiting = await unsaved("waiting", "2027-02-03");
    await setPush(first, "conflict");
    await setPush(second, "failed");
    await setPush(waiting, "pending", "reauthorizationRequired");
    const before = await preview(owner, projectId);
    expect(before.blocked).toBe("eventsNotSaved");
    expect(listed(before.blockedEvents)).toEqual([first, second]);
    await expect(request(owner, projectId)).rejects.toMatchObject({
      details: { reason: "eventsNotSaved", events: before.blockedEvents },
    });
    expect(await transfersOf(adminPool, projectId)).toEqual([]);

    await adminPool.query(
      "UPDATE calendar_event_push_state SET attempts = 3 WHERE tenant_id = $1 AND event_item_id = $2",
      [owner.tenantId, first],
    );
    await rename(first, "first changed");
    const { rows: renamed } = await adminPool.query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM calendar_event_push_state WHERE tenant_id = $1 AND event_item_id = $2",
      [owner.tenantId, first],
    );
    expect(renamed).toEqual([{ status: "pending", attempts: 0 }]);
    await runInTenant(owner.tenantId, () => createChokePoint(pool).softDeleteItem(world.databaseId("events"), second));
    const signIn = await preview(owner, projectId);
    expect(signIn.blocked).toBe("calendarSignIn");
    expect(listed(signIn.blockedEvents)).toEqual([waiting]);

    await setPush(waiting, "pending");
    expect(await preview(owner, projectId)).toMatchObject({ blocked: null, blockedEvents: [] });
    await request(owner, projectId);
    for (const id of [second, waiting]) await push(id);
    // The renamed Event is the one push still out.
    await runTransfer(pool, await transferId(projectId));
    expect(await sharing(owner, projectId)).toMatchObject({ state: "preparing" });
    await letLeaseRunOut(adminPool, await transferId(projectId));
    await push(first);
    await runTransferStrictly(pool, await transferId(projectId));

    expect(await sharing(owner, projectId)).toMatchObject({ state: "shared" });
    const provided = fake.events("work").map((event) => event.fields.name);
    expect(provided.sort()).toEqual(["first changed", "waiting"]);
  });
});

describe("accepting an invitation to a shared project", () => {
  it("accepts nothing while the project cannot be read, so the answer and the owner's notice are not lost", async () => {
    const owner = await newShareOwner(adminPool, pool);
    const guest = await newShareOwner(adminPool, pool);
    const projectId = await owner.world.newProject({ name: "Garden" });
    await request(owner, projectId);
    const id = await transferId(projectId);
    await runTransferStrictly(pool, id);
    const { rows } = await adminPool.query<{ id: string; tenant_id: string }>(
      `INSERT INTO space_invitations (tenant_id, email, role, invited_by, expires_at)
       SELECT t.space_tenant_id, u.email, 'editor', $2, now() + interval '1 day'
         FROM project_transfers t, users u WHERE t.id = $1 AND u.id = $3 RETURNING id, tenant_id`,
      [id, owner.userId, guest.userId],
    );
    const invitation = rows[0]!;
    const accept = () => runAsSystem("test", () => acceptSpaceInvitation(pool, invitation.id, guest.userId));
    const query = Reflect.get(pg.Client.prototype, "query") as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args) {
      if (String(args[0]).startsWith("SELECT project_item_id, name FROM space_profiles")) {
        return Promise.reject(new Error("read failed")) as never;
      }
      return query.apply(this, args) as never;
    });
    try {
      await expect(accept()).rejects.toThrow("read failed");
    } finally {
      spy.mockRestore();
    }
    expect(await counted("space_invitations WHERE id = $1 AND accepted_at IS NULL", [invitation.id])).toBe(1);

    expect(await accept()).toEqual({ spaceId: invitation.tenant_id, project: { id: projectId, name: "Garden" } });
  });
});
