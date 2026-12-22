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
import { calendarSpaceEventPairingJobKey } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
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
