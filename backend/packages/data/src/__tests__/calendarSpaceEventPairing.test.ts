import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { insertActiveSpaceEventBinding, setEventPrivateDetails } from "../calendar/calendarBindingStore.js";
import { takeOverSpaceEventSource } from "../calendar/calendarSourceTakeover.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { calendarSpaceEventPairingJobKey } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createDatabase, getDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { createItemReportingReplay, createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, FILES_MODULE_ID, TASKS_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { acceptSpaceInvitation, inviteToSpace } from "../tenancy/spaceInvitations.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { appendPageText, writeFirstPageText, writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The pairing of the personal copies members had before a space Event was attached or before they joined the space:
// the job, what stays personal, the answer to an invitation, and the two triggers.

const UID = "shared-lunch@provider.example";
const WEEKLY_UID = "shared-weekly@provider.example";
const ORGANIZER = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };

interface Person {
  userId: string;
  email: string;
  tenantId: string;
  fake: FakeCalendarProvider;
  accountId: string;
}

interface World {
  a: Person;
  b: Person;
  owner: { userId: string };
  space: string;
}

let admin: Pool;
let pool: Pool;

async function newUser(): Promise<{ userId: string; email: string; tenantId: string }> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, {
    email,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, email, tenantId };
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

async function newPerson(events: ReadonlyArray<ReturnType<typeof remoteEvent>> = []): Promise<Person> {
  const user = await newUser();
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  for (const event of events) fake.putEvent("work", event);
  return { ...user, fake, accountId: await syncAccountCalendars(pool, user.tenantId, user.userId, fake) };
}

const lunch = (remoteId: string, extra = {}) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00" },
    { icalUid: UID, ...extra },
  );

const weekly = (remoteId: string) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
    },
    { icalUid: WEEKLY_UID },
  );

const exception = (remoteId: string, series: string, recurrenceId: string, date: string) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly (moved)",
      date,
      timeFrom: "10:00",
      timeTo: "10:30",
      timeZone: "Europe/Prague",
      recurrenceId,
    },
    { seriesRemoteId: series, icalUid: WEEKLY_UID },
  );

/** `a` attaches events of its provider; `b` is a member (or, with `bMember: false`, not yet) whose copies are personal. */
async function newWorld(
  options: {
    aEvents?: ReadonlyArray<ReturnType<typeof remoteEvent>>;
    bMember?: boolean;
    bRole?: Exclude<MembershipRole, "owner">;
  } = {},
): Promise<World> {
  const owner = await newUser();
  const a = await newPerson(options.aEvents ?? [lunch("lunch")]);
  const b = await newPerson();
  const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, a.userId, "editor");
      if (options.bMember !== false) await activateMembership(client, space, b.userId, options.bRole ?? "editor");
    }),
  );
  return { a, b, owner, space };
}

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

async function personalEventId(person: Person, remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [person.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

async function attach(world: World, remoteId = "lunch"): Promise<string> {
  const result = await attachEventToSpace(pool, {
    userId: world.a.userId,
    eventId: await personalEventId(world.a, remoteId),
    spaceId: world.space,
    projectId: null,
    privateDetails: false,
  });
  return result.eventId;
}

const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);

const runPairing = (world: World, payload: { eventId: string } | { userId: string }) =>
  runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, payload));

const bindingRow = z.object({
  user_id: z.uuid().nullable(),
  role: z.string(),
  state: z.string(),
  writable: z.boolean(),
});

async function bindingsOf(world: World, eventId: string) {
  const { rows } = await admin.query(
    `SELECT user_id, role, state, writable FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id`,
    [world.space, eventId],
  );
  return z
    .array(bindingRow)
    .parse(rows)
    .map((row) => ({
      who: row.user_id === world.a.userId ? "a" : row.user_id === world.b.userId ? "b" : "other",
      role: row.role,
      state: row.state,
      writable: row.writable,
    }));
}

const boundRow = z.object({ remote_id: z.string(), space_event_id: z.uuid() });

async function boundRows(person: Person) {
  const { rows } = await admin.query(
    "SELECT remote_id, space_event_id FROM bound_event_remote_state WHERE tenant_id = $1 ORDER BY remote_id",
    [person.tenantId],
  );
  return z.array(boundRow).parse(rows);
}

/** Live Events of the person's tenant with the name, in the personal tenant's Events database. */
async function personalEventCount(person: Person, name: string): Promise<number> {
  return count(
    `SELECT count(*)::int AS n FROM items i JOIN databases d ON d.id = i.database_id
      WHERE i.tenant_id = $1 AND d.owner_module_id = $2 AND i.properties->>'name' = $3`,
    [person.tenantId, EVENTS_MODULE_ID, name],
  );
}

async function storedStateCount(person: Person, remoteId: string): Promise<number> {
  return count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2", [
    person.tenantId,
    remoteId,
  ]);
}

async function invitationCount(person: Person): Promise<number> {
  return count(
    `SELECT count(*)::int AS n FROM items i JOIN databases d ON d.id = i.database_id
      WHERE i.tenant_id = $1 AND d.owner_module_id = $2`,
    [person.tenantId, INVITATIONS_MODULE_ID],
  );
}

/** What reached the provider and what is queued to: nothing is expected after a pairing. */
async function pushesOf(person: Person): Promise<number> {
  return count("SELECT count(*)::int AS n FROM calendar_event_push_state WHERE tenant_id = $1", [person.tenantId]);
}

async function responseOf(userId: string, eventId: string): Promise<unknown> {
  const { rows } = await admin.query(
    `SELECT m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
      WHERE m.user_id = $1 AND m.item_id = $2 AND p.key = 'response'`,
    [userId, eventId],
  );
  return rows[0]?.value ?? null;
}

const jobRow = z.object({
  key: z.string(),
  payload: z.object({ tenantId: z.uuid().nullable(), payload: z.record(z.string(), z.unknown()) }),
});

async function pairingJobs() {
  const { rows } = await admin.query(
    `SELECT jobs.key, jobs.payload FROM graphile_worker._private_jobs jobs
       JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
      WHERE tasks.identifier = $1 ORDER BY jobs.key`,
    [CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING],
  );
  return z.array(jobRow).parse(rows);
}

/** `b` has the invitation to `lunch-b` pending, then the provider shows `answer` and a second pass takes it. */
async function bInvitedAnswering(world: World, answer: "needsAction" | "accepted" | "tentative" | "declined") {
  const invited = (selfStatus: string) =>
    lunch("lunch-b", { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus });
  world.b.fake.putEvent("work", invited("needsAction"));
  await pass(world.b);
  if (answer !== "needsAction") {
    world.b.fake.putEvent("work", { ...invited(answer), etag: `"lunch-b-2"` });
    await pass(world.b);
  }
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await pool.end();
});

describe("pairing the personal copies of a space Event", () => {
  it("pairs a member's copy as an observer, leaves no personal Event and sends the provider no delete", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active", writable: true },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(await storedStateCount(world.b, "lunch-b")).toBe(0);
    expect(await boundRows(world.b)).toEqual([{ remote_id: "lunch-b", space_event_id: eventId }]);
    expect(await pushesOf(world.b)).toBe(0);
    await pass(world.b);
    expect(world.b.fake.writes).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it("pairs a series and its exception with the space series and its occurrence of the same recurrenceId", async () => {
    const world = await newWorld({
      aEvents: [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.b);
    const masterId = await attach(world, "weekly");
    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
      [world.space, masterId],
    );
    const occurrenceId = idRow.parse(rows[0]).id;

    await runPairing(world, { eventId: masterId });

    expect(await boundRows(world.b)).toEqual([
      { remote_id: "weekly-b", space_event_id: masterId },
      { remote_id: "weekly-b-1", space_event_id: occurrenceId },
    ]);
    expect((await bindingsOf(world, masterId)).map((binding) => binding.who)).toEqual(["a", "b"]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
    expect(await pushesOf(world.b)).toBe(0);
  });

  it("leaves a series personal when one of its exceptions has no occurrence in the space series", async () => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.b);
    const masterId = await attach(world, "weekly");

    await runPairing(world, { eventId: masterId });

    expect(await bindingsOf(world, masterId)).toHaveLength(1);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(1);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(1);
    expect(await storedStateCount(world.b, "weekly-b")).toBe(1);
    expect(await storedStateCount(world.b, "weekly-b-1")).toBe(1);
  });

  /** Links an item of `module` to the Event through its `key` relation, as the owner of that relation does. */
  async function linkContent(
    tenantId: string,
    eventItemId: string,
    link: { key: string; module: string; ownerProcess?: string },
  ): Promise<void> {
    await inTenant(tenantId, async (client) => {
      const target = await getDatabaseByModuleId(client, link.module);
      const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      const property = events ? await getPropertyByKey(client, events.id, link.key) : null;
      if (!target || !property) throw new Error(`no ${link.key} relation`);
      const linked = await createItemWithClient(client, { databaseId: target.id, properties: { name: "Linked" } });
      await createRelationWithClient(
        client,
        { relationPropertyId: property.id, callerItemId: eventItemId, targetItemId: linked.id },
        link.ownerProcess === undefined ? undefined : { ownerProcess: link.ownerProcess },
      );
    });
  }

  const LINKS = [
    { key: "actionItems", module: TASKS_MODULE_ID },
    { key: "transcript", module: TRANSCRIPTS_MODULE_ID },
    { key: "hostedTasks", module: TASKS_MODULE_ID, ownerProcess: TASKS_MODULE_ID },
    { key: "completedTasks", module: TASKS_MODULE_ID, ownerProcess: TASKS_MODULE_ID },
    { key: "files", module: FILES_MODULE_ID },
  ];

  it.each(LINKS)("leaves a copy with a $key edge personal, with its remote state and no binding", async (link) => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    await linkContent(world.b.tenantId, await personalEventId(world.b, "lunch-b"), link);
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await storedStateCount(world.b, "lunch-b")).toBe(1);
  });

  it.each(LINKS)("leaves a series personal when its exception has a $key edge", async (link) => {
    const world = await newWorld({
      aEvents: [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.b);
    await linkContent(world.b.tenantId, await personalEventId(world.b, "weekly-b-1"), link);
    const masterId = await attach(world, "weekly");

    await runPairing(world, { eventId: masterId });

    expect(await bindingsOf(world, masterId)).toHaveLength(1);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(1);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(1);
  });

  it.each([
    { answer: "accepted", response: "accepted" },
    { answer: "tentative", response: "tentative" },
    { answer: "declined", response: "declined" },
    { answer: "needsAction", response: null },
  ] as const)(
    "pairs the copy of an invitation that is $answer as an attendee, deletes the invitation and records response $response",
    async ({ answer, response }) => {
      const world = await newWorld();
      await bInvitedAnswering(world, answer);
      expect(await invitationCount(world.b)).toBe(1);
      const eventId = await attach(world);

      await runPairing(world, { eventId });

      expect(await bindingsOf(world, eventId)).toEqual([
        { who: "a", role: "sourceOfTruth", state: "active", writable: true },
        { who: "b", role: "attendee", state: "active", writable: true },
      ]);
      expect(await invitationCount(world.b)).toBe(0);
      expect(await personalEventCount(world.b, "Lunch")).toBe(0);
      expect(await responseOf(world.b.userId, eventId)).toBe(response);
      expect(await responseOf(world.a.userId, eventId)).toBeNull();
      expect(await pushesOf(world.b)).toBe(0);
    },
  );

  it("pairs a viewer's copy as an observer", async () => {
    const world = await newWorld({ bRole: "viewer" });
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect((await bindingsOf(world, eventId)).map(({ who, role }) => ({ who, role }))).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer" },
    ]);
  });

  it("pairs the copy once however often the job runs, also after the space step ran alone", async () => {
    const world = await newWorld();
    await bInvitedAnswering(world, "accepted");
    const eventId = await attach(world);
    // What a failure between the space step and the personal step leaves: the answer written, the copy personal.
    await runInSpace(world.space, { userId: world.b.userId, role: "editor" }, () =>
      withTransaction(pool, (client) =>
        setPersonalValuesWithClient(
          client,
          { itemId: eventId, values: { response: "accepted" } },
          { writer: CALENDAR_BINDING_WRITER, actingUserId: world.b.userId },
        ),
      ),
    );
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);

    await runPairing(world, { eventId });
    await runPairing(world, { eventId });
    await runPairing(world, { userId: world.b.userId });

    expect(await bindingsOf(world, eventId)).toHaveLength(2);
    expect(await boundRows(world.b)).toEqual([{ remote_id: "lunch-b", space_event_id: eventId }]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(await responseOf(world.b.userId, eventId)).toBe("accepted");
  });

  it("pairs nothing for the member whose calendar is the source of truth, a cancelled Event or one with no source", async () => {
    const world = await newWorld({
      aEvents: [lunch("lunch"), lunch("lunch-2", { icalUid: "second@provider.example" })],
    });
    const eventId = await attach(world);
    const cancelledId = await attach(world, "lunch-2");
    await admin.query("UPDATE items SET properties = properties || '{\"cancelled\": true}' WHERE id = $1", [
      cancelledId,
    ]);
    world.b.fake.putEvent("work", lunch("second-b", { icalUid: "second@provider.example" }));
    await pass(world.b);

    await runPairing(world, { eventId });
    await runPairing(world, { eventId: cancelledId });
    await runPairing(world, { eventId: randomUUID() });

    expect((await bindingsOf(world, eventId)).map((binding) => binding.who)).toEqual(["a"]);
    expect(await bindingsOf(world, cancelledId)).toHaveLength(1);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await boundRows(world.b)).toEqual([]);
  });
});

describe("the page of a personal copy", () => {
  const note = "Ask about the budget";

  const markdownOf = async (person: Person, itemId: string) =>
    (await inTenant(person.tenantId, (client) => readPageMarkdown(client, itemId))).markdown;

  /** `b` has the copy `lunch-b` of `a`'s `lunch`, which is attached. */
  async function worldWithCopy(options: { bMember?: boolean } = {}) {
    const world = await newWorld(options);
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    return { world, copyId: await personalEventId(world.b, "lunch-b") };
  }

  async function expectPersonal(world: World, eventId: string): Promise<void> {
    expect((await bindingsOf(world, eventId)).map((binding) => binding.who)).toEqual(["a"]);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await storedStateCount(world.b, "lunch-b")).toBe(1);
  }

  it("keeps the copy personal, with its text, when another member attaches the meeting", async () => {
    const { world, copyId } = await worldWithCopy();
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, copyId, [note]));
    const before = await markdownOf(world.b, copyId);
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    await expectPersonal(world, eventId);
    expect(before).toContain(note);
    expect(await markdownOf(world.b, copyId)).toBe(before);
  });

  it("keeps the copy personal, with its text, when its member joins the space", async () => {
    const { world, copyId } = await worldWithCopy({ bMember: false });
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, copyId, [note]));
    const eventId = await attach(world);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, world.space, world.b.userId, "editor")),
    );

    await runPairing(world, { userId: world.b.userId });

    await expectPersonal(world, eventId);
    expect(await markdownOf(world.b, copyId)).toContain(note);
  });

  it("keeps a whole series personal for the text on one exception", async () => {
    const world = await newWorld({
      aEvents: [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.b);
    const exceptionId = await personalEventId(world.b, "weekly-b-1");
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, exceptionId, [note]));
    const masterId = await attach(world, "weekly");

    await runPairing(world, { eventId: masterId });

    expect(await bindingsOf(world, masterId)).toHaveLength(1);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await storedStateCount(world.b, "weekly-b")).toBe(1);
    expect(await storedStateCount(world.b, "weekly-b-1")).toBe(1);
    expect(await markdownOf(world.b, exceptionId)).toContain(note);
  });

  it("keeps a copy personal whose page holds only an inline database", async () => {
    const { world, copyId } = await worldWithCopy();
    const database = await inTenant(world.b.tenantId, (client) =>
      createDatabase(client, { name: "Budget", parentItemId: copyId }),
    );
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    await expectPersonal(world, eventId);
    expect(await inTenant(world.b.tenantId, (client) => getDatabase(client, database.id))).toMatchObject({
      parentItemId: copyId,
    });
  });

  it("pairs a copy whose page was opened and left empty", async () => {
    const { world, copyId } = await worldWithCopy();
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, copyId, [""]));
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect((await bindingsOf(world, eventId)).map((binding) => binding.who)).toEqual(["a", "b"]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it("keeps the copy of an invitation personal when the invitation's page has text", async () => {
    const world = await newWorld();
    await bInvitedAnswering(world, "accepted");
    const { rows } = await admin.query(
      `SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id
        WHERE i.tenant_id = $1 AND d.owner_module_id = $2`,
      [world.b.tenantId, INVITATIONS_MODULE_ID],
    );
    const invitationId = idRow.parse(rows[0]).id;
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, invitationId, [note]));
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    await expectPersonal(world, eventId);
    expect(await invitationCount(world.b)).toBe(1);
    expect(await markdownOf(world.b, invitationId)).toContain(note);
  });

  it.each([
    {
      what: "the first text of the page",
      prepare: async () => {},
      write: (client: PoolClient, id: string) => writeFirstPageText(client, id, note),
    },
    {
      what: "a text on a page that was opened before",
      prepare: async (id: string) => {
        await createDocStore(pool).ensurePage(id);
      },
      write: (client: PoolClient, id: string) => appendPageText(client, id, note),
    },
  ])("pairs nothing and keeps $what that commits after the plan was read", async ({ prepare, write }) => {
    const { world, copyId } = await worldWithCopy();
    await runInTenant(world.b.tenantId, () => prepare(copyId));
    const eventId = await attach(world);
    const held = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) => write(client, copyId),
    );

    const job = outcomeOf(runPairing(world, { eventId }));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;

    // The queue runs the job again after a conflict.
    expect(await job).toMatchObject({ status: 409, message: "A calendar copy changed while it was being paired" });
    await expectPersonal(world, eventId);
    await runPairing(world, { eventId });
    await expectPersonal(world, eventId);
    expect(await markdownOf(world.b, copyId)).toContain(note);
  });
});

describe("the private details of an attach", () => {
  const details = { description: "Agenda", url: "https://example.test/call" };
  const secret = { description: "Access code 4711", url: "https://example.test/new-call" };
  const hidden = { description: null, url: null };

  /** `a`'s `lunch` has a description and a link; so has the copy `lunch-b` of `b`. */
  async function worldWithDetails(): Promise<World> {
    const world = await newWorld({ aEvents: [lunchWith("lunch", details)] });
    world.b.fake.putEvent("work", lunchWith("lunch-b", details));
    await pass(world.b);
    return world;
  }

  const lunchWith = (remoteId: string, fields: { description: string; url: string }, extra = {}) =>
    remoteEvent(
      remoteId,
      { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", ...fields },
      { icalUid: UID, ...extra },
    );

  const attachWith = async (world: World, privateDetails: boolean, remoteId = "lunch") =>
    attachEventToSpace(pool, {
      userId: world.a.userId,
      eventId: await personalEventId(world.a, remoteId),
      spaceId: world.space,
      projectId: null,
      privateDetails,
    });

  /** An attach whose space transaction commits and whose personal one is refused, for an edit that commits in between. */
  async function refusedAttach(world: World, privateDetails: boolean, remoteId = "lunch"): Promise<string> {
    const itemId = await personalEventId(world.a, remoteId);
    const held = await holdTransaction(
      (fn) => runInTenant(world.a.tenantId, fn),
      pool,
      async (client) => {
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        if (events === null) throw new Error("no events database");
        await updateItemWithClient(
          client,
          { databaseId: events.id, itemId, propertiesPatch: { travelMinutes: 20 } },
          { writer: { writerKind: "user" }, actingUserId: world.a.userId },
        );
      },
    );
    const attempt = outcomeOf(attachWith(world, privateDetails, remoteId));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;
    expect(await attempt).toMatchObject({ status: 409, message: "The event changed while it was being attached" });
    const { rows } = await admin.query("SELECT event_id AS id FROM space_event_bindings WHERE tenant_id = $1", [
      world.space,
    ]);
    expect(rows).toHaveLength(1);
    return idRow.parse(rows[0]).id;
  }

  const privacyRow = z.object({ user_id: z.uuid(), role: z.string(), state: z.string(), private_details: z.boolean() });

  async function privacyOf(world: World, eventId: string) {
    const { rows } = await admin.query(
      `SELECT user_id, role, state, private_details FROM space_event_bindings
        WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id`,
      [world.space, eventId],
    );
    return z
      .array(privacyRow)
      .parse(rows)
      .map((row) => ({
        who: row.user_id === world.a.userId ? "a" : "b",
        role: row.role,
        state: row.state,
        privateDetails: row.private_details,
      }));
  }

  const source = (privateDetails: boolean) => ({ who: "a", role: "sourceOfTruth", state: "active", privateDetails });
  const observer = (privateDetails: boolean) => ({ who: "b", role: "observer", state: "active", privateDetails });

  /** The space Event as `b` reads it. */
  async function readAsB(world: World, eventId: string) {
    const item = await runInSpace(world.space, { userId: world.b.userId, role: "editor" }, () =>
      withTransaction(pool, async (client) => {
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        return events === null ? null : getItemById(client, events.id, eventId);
      }),
    );
    if (item === null) throw new Error("b reads no space event");
    return item;
  }

  async function detailsAsB(world: World, eventId: string) {
    const { properties } = await readAsB(world, eventId);
    return { description: properties.description ?? null, url: properties.url ?? null };
  }

  it("are private after a public attach that failed halfway is repeated privately, for the sync and the push", async () => {
    const world = await worldWithDetails();
    const eventId = await refusedAttach(world, false);
    expect(await privacyOf(world, eventId)).toEqual([source(false)]);

    expect(await attachWith(world, true)).toEqual({ spaceId: world.space, eventId });

    expect(await privacyOf(world, eventId)).toEqual([source(true)]);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);
    world.a.fake.putEvent("work", lunchWith("lunch", secret, { etag: '"lunch-2"' }));
    await pass(world.a);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);

    await runInSpace(world.space, { userId: world.a.userId, role: "editor" }, () =>
      withTransaction(pool, async (client) => {
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        await updateItemWithClient(
          client,
          { databaseId: events?.id ?? "", itemId: eventId, propertiesPatch: { name: "Team lunch" } },
          { writer: { writerKind: "user" }, actingUserId: world.a.userId },
        );
      }),
    );
    expect(
      await runInTenant(world.space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.a.fake.registry() }),
      ),
    ).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("work", "lunch").fields).toMatchObject({ name: "Team lunch", ...secret });
  });

  it.each([
    { first: false, repeat: true, after: hidden },
    { first: true, repeat: false, after: secret },
  ])(
    "of an observer bound between a $first attach and its $repeat repeat are the repeat's",
    async ({ first, repeat, after }) => {
      const world = await worldWithDetails();
      const eventId = await refusedAttach(world, first);
      await runPairing(world, { eventId });
      expect(await privacyOf(world, eventId)).toEqual([source(first), observer(first)]);

      await attachWith(world, repeat);

      expect(await privacyOf(world, eventId)).toEqual([source(repeat), observer(repeat)]);
      expect(await detailsAsB(world, eventId)).toEqual(repeat ? hidden : details);
      world.b.fake.putEvent("work", lunchWith("lunch-b", secret, { etag: '"lunch-b-2"' }));
      await pass(world.b);
      expect(await detailsAsB(world, eventId)).toEqual(after);
    },
  );

  it("are cleared from the exceptions of the series that a private repeat does not write", async () => {
    const moved = (remoteId: string, series: string, date: string) => {
      const event = exception(remoteId, series, `${date}T09:00`, date);
      return { ...event, fields: { ...event.fields, ...details } };
    };
    const world = await newWorld({ aEvents: [weekly("weekly"), moved("weekly-1", "weekly", "2026-12-09")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    await pass(world.b);
    const seriesId = await refusedAttach(world, false, "weekly");
    await runPairing(world, { eventId: seriesId });
    world.b.fake.putEvent("work", moved("weekly-b-2", "weekly-b", "2026-12-16"));
    await pass(world.b);
    world.a.fake.deleteEvent("work", "weekly-1");
    await pass(world.a);
    const exceptions = async () => {
      const { rows } = await admin.query(
        `SELECT properties->>'recurrenceId' AS id, properties->>'description' AS description, properties->>'url' AS url
           FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2 ORDER BY 1`,
        [world.space, seriesId],
      );
      return z.array(z.object({ id: z.string(), description: z.unknown(), url: z.unknown() })).parse(rows);
    };
    const ids = ["2026-12-09T09:00", "2026-12-16T09:00"];
    expect(await exceptions()).toEqual(ids.map((id) => ({ id, ...details })));

    await attachWith(world, true, "weekly");

    expect(await exceptions()).toEqual(ids.map((id) => ({ id, ...hidden })));
  });

  it("answer a conflict to an attach whose choice another one changes before it moves the event", async () => {
    const world = await worldWithDetails();
    const eventId = await refusedAttach(world, false);
    const itemId = await personalEventId(world.a, "lunch");
    const held = await holdTransaction(
      (fn) => runInTenant(world.a.tenantId, fn),
      pool,
      (client) => client.query("SELECT id FROM items WHERE id = $1 FOR NO KEY UPDATE", [itemId]),
    );
    const privately = outcomeOf(attachWith(world, true));
    let publicly: Promise<unknown>;
    try {
      const waitingPid = await waitForBackendBlockedBy(admin, held.pid);
      expect(await privacyOf(world, eventId)).toEqual([source(true)]);
      publicly = outcomeOf(attachWith(world, false));
      // Its space transaction committed when it waits for the event, behind the first attach.
      await waitForBackendBlockedBy(admin, waitingPid);
      expect(await privacyOf(world, eventId)).toEqual([source(false)]);
    } finally {
      held.release();
    }
    await held.done;

    expect(await privately).toMatchObject({ status: 409, message: "The event changed while it was being attached" });
    expect(await publicly).toBe("committed");
    expect(await privacyOf(world, eventId)).toEqual([source(false)]);
  });

  it.each([{ choice: true }, { choice: false }])(
    "stay as they are when an attach with $choice is repeated with the same choice",
    async ({ choice }) => {
      const world = await worldWithDetails();
      const eventId = await refusedAttach(world, choice);
      await runPairing(world, { eventId });
      const before = [await privacyOf(world, eventId), await readAsB(world, eventId)];

      await attachWith(world, choice);

      expect([await privacyOf(world, eventId), await readAsB(world, eventId)]).toEqual(before);
    },
  );

  it.each([{ choice: true }, { choice: false }])(
    "pass from an attach with $choice to the copies the job pairs",
    async ({ choice }) => {
      const world = await worldWithDetails();
      const { eventId } = await attachWith(world, choice);

      await runPairing(world, { eventId });

      expect(await privacyOf(world, eventId)).toEqual([source(choice), observer(choice)]);
    },
  );

  it("reach an observer whose pairing is open while the attach is repeated", async () => {
    const world = await worldWithDetails();
    const eventId = await refusedAttach(world, false);
    const copyId = await personalEventId(world.b, "lunch-b");
    // The pairing has read the setting and written its binding when it waits for this lock to remove the copy.
    const held = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) => client.query("SELECT id FROM items WHERE id = $1 FOR KEY SHARE", [copyId]),
    );
    const pairing = outcomeOf(runPairing(world, { eventId }));
    let repeated: Promise<unknown>;
    try {
      const pairingPid = await waitForBackendBlockedBy(admin, held.pid);
      repeated = outcomeOf(attachWith(world, true));
      await waitForBackendBlockedBy(admin, pairingPid);
    } finally {
      held.release();
    }
    await held.done;

    expect(await pairing).toBe("committed");
    expect(await repeated).toBe("committed");
    expect(await privacyOf(world, eventId)).toEqual([source(true), observer(true)]);
  });

  it("let a takeover wait for a change of them that then writes the event", async () => {
    const world = await worldWithDetails();
    const { eventId } = await attachWith(world, false);
    let takeover: Promise<unknown> | undefined;

    // What a private repeat does: the bindings first, then the item, with the takeover started in between.
    await runInSpace(world.space, { userId: world.a.userId, role: "editor" }, () =>
      withTransaction(pool, async (client) => {
        await setEventPrivateDetails(client, world.space, eventId, true);
        takeover = outcomeOf(takeOverSpaceEventSource(pool, world.space, eventId));
        await waitForBackendBlockedBy(admin, await backendPid(client));
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        await updateItemWithClient(
          client,
          { databaseId: events?.id ?? "", itemId: eventId, propertiesPatch: hidden },
          { writer: CALENDAR_BINDING_WRITER, actingUserId: world.a.userId },
        );
      }),
    );

    expect(await takeover).toBe("committed");
    expect(await privacyOf(world, eventId)).toEqual([source(true)]);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);
  });

  it("refuse an attach that meets the open first attach with the other choice, and are its own on the repeat", async () => {
    const world = await worldWithDetails();
    const personalId = await personalEventId(world.a, "lunch");
    // What the space transaction of the first attach writes, not committed yet.
    const held = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.a.userId, role: "editor" }, fn),
      pool,
      async (client) => {
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        const { item } = await createItemReportingReplay(
          client,
          {
            databaseId: events?.id ?? "",
            properties: { name: "Lunch", date: "2026-12-10", ...details },
            idempotencyKey: `calendarBinding:${personalId}`,
          },
          { writer: CALENDAR_BINDING_WRITER, actingUserId: world.a.userId },
        );
        await insertActiveSpaceEventBinding(client, {
          spaceId: world.space,
          eventId: item.id,
          userId: world.a.userId,
          role: "sourceOfTruth",
          calendarItemId: await workCalendarId(world.a),
          writable: true,
          privateDetails: false,
        });
      },
    );

    const answer = outcomeOf(attachWith(world, true));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;

    expect(await answer).toMatchObject({ status: 409, message: "The event changed while it was being attached" });
    const { eventId } = await attachWith(world, true);
    expect(await privacyOf(world, eventId)).toEqual([source(true)]);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);
  });

  async function workCalendarId(person: Person): Promise<string> {
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM event_remote_state WHERE tenant_id = $1 LIMIT 1",
      [person.tenantId],
    );
    return idRow.parse(rows[0]).id;
  }

  it.each([
    {
      what: "a change of the Event",
      event: () => {
        const event = lunchWith("lunch-b", secret, { etag: '"lunch-b-2"' });
        return { ...event, fields: { ...event.fields, name: "Lunch (renamed)" } };
      },
      written: "Lunch (renamed)",
    },
    {
      what: "a new exception",
      event: () =>
        remoteEvent(
          "lunch-b-1",
          {
            name: "Lunch (moved)",
            date: "2026-12-17",
            timeFrom: "14:00",
            timeTo: "15:00",
            recurrenceId: "2026-12-17T12:00",
            ...secret,
          },
          { seriesRemoteId: "lunch-b", icalUid: UID },
        ),
      written: "Lunch (moved)",
    },
  ])("become private for $what that a sync applies after it read the binding as public", async ({ event, written }) => {
    const world = await worldWithDetails();
    const { eventId } = await attachWith(world, false);
    await runPairing(world, { eventId });
    const held = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.a.userId, role: "editor" }, fn),
      pool,
      (client) => setEventPrivateDetails(client, world.space, eventId, true),
    );
    world.b.fake.putEvent("work", event());

    const syncing = outcomeOf(pass(world.b));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;
    expect(await syncing).toBe("committed");

    const { rows } = await admin.query(
      `SELECT i.properties->>'name' AS name, i.properties->>'description' AS description, i.properties->>'url' AS url
         FROM items i WHERE i.tenant_id = $1 AND i.properties->>'name' = $2`,
      [world.space, written],
    );
    expect(rows).toHaveLength(1);
    const row = z.object({ description: z.string().nullable(), url: z.string().nullable() }).parse(rows[0]);
    expect(row.description).not.toBe(secret.description);
    expect(row.url).not.toBe(secret.url);
  });
});

describe("joining a space whose attached event lost its source of truth", () => {
  it.each([
    { role: "editor" as const, becomes: "sourceOfTruth" },
    { role: "viewer" as const, becomes: "observer" },
  ])("pairs the existing personal copy of an $role, whose binding is then an $becomes", async ({ role, becomes }) => {
    const world = await newWorld({ bMember: false });
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attach(world);
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, world.space, world.b.userId, role)),
    );

    await runPairing(world, { userId: world.b.userId });

    expect((await bindingsOf(world, eventId)).map(({ who, role, state }) => ({ who, role, state }))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: becomes, state: "active" },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(await boundRows(world.b)).toEqual([{ remote_id: "lunch-b", space_event_id: eventId }]);
  });
});

describe("the triggers of the pairing", () => {
  beforeEach(async () => {
    await admin.query("TRUNCATE graphile_worker._private_jobs RESTART IDENTITY CASCADE");
  });

  it("is queued by the attach, in the space, for the attached Event", async () => {
    const world = await newWorld();

    const eventId = await attach(world);

    expect(await pairingJobs()).toEqual([
      {
        key: calendarSpaceEventPairingJobKey(world.space, { eventId }),
        payload: { tenantId: world.space, payload: { eventId } },
      },
    ]);
  });

  it("is queued by the acceptance of an invitation to the space, for the member, and pairs their copies", async () => {
    const world = await newWorld({ bMember: false });
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attach(world);
    await admin.query("TRUNCATE graphile_worker._private_jobs RESTART IDENTITY CASCADE");
    await runAsSystem("test", () =>
      inviteToSpace(pool, {
        spaceId: world.space,
        inviterUserId: world.owner.userId,
        email: world.b.email,
        role: "editor",
        appBaseUrl: "https://alldots.example.test",
        mailer: null,
      }),
    );
    const { rows } = await admin.query(
      "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2 AND accepted_at IS NULL",
      [world.space, world.b.email],
    );
    expect(await pairingJobs()).toEqual([]);

    await runAsSystem("test", () => acceptSpaceInvitation(pool, idRow.parse(rows[0]).id, world.b.userId));

    expect(await pairingJobs()).toEqual([
      {
        key: calendarSpaceEventPairingJobKey(world.space, { userId: world.b.userId }),
        payload: { tenantId: world.space, payload: { userId: world.b.userId } },
      },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);

    await runPairing(world, { userId: world.b.userId });

    expect((await bindingsOf(world, eventId)).map(({ who, role }) => ({ who, role }))).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer" },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(await boundRows(world.b)).toEqual([{ remote_id: "lunch-b", space_event_id: eventId }]);
  });

  it("pairs a user who is no member of the space nothing", async () => {
    const world = await newWorld({ bMember: false });
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attach(world);

    await runPairing(world, { userId: world.b.userId });

    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
  });
});
