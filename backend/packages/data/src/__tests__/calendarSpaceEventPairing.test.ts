import "../domainWriteHooks.js";
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import {
  getSourceOfTruthBinding,
  insertActiveSpaceEventBinding,
  lockActiveEventBindings,
  setBindingPrivateDetails,
} from "../calendar/calendarBindingStore.js";
import { handleCalendarMergeProposalsTask } from "../calendar/calendarMergeProposalsJob.js";
import { takeOverSpaceEventSource } from "../calendar/calendarSourceTakeover.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import {
  createChangeEventInviteesRouteHandler,
  createRespondToEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { formatOccurrenceId } from "../calendar/eventOccurrenceId.js";
import { endEventSeries } from "../calendar/eventSeriesFuture.js";
import type { CalendarSyncAdapter } from "../calendar/sync/adapter.js";
import { handleCalendarAttendeesChangeTask } from "../calendar/sync/attendeesChangeJob.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { calendarSpaceEventPairingJobKey } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createDatabase, getDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { createItemReportingReplay, createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { ConflictError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import {
  EVENTS_MODULE_ID,
  FILES_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
  TRANSCRIPTS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, setCalendarWriteThrough, type MembershipRole } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { acceptSpaceInvitation, inviteToSpace } from "../tenancy/spaceInvitations.js";
import { changeSpaceMemberRole, leaveSpace, transferSpaceOwnership } from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { appendPageText, writeFirstPageText, writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  changeSeriesDay,
  holdRemoteState,
  linkFromJournal,
  linkNewItem,
  linkSeries,
  makeAttendee,
  openSeriesDay,
  OWN_DAY_CHANGES,
  SERIES_DAY_STATES,
} from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The pairing of the personal copies members had before a space Event was attached or before they joined the space:
// the job, what stays personal, the answer to an invitation, and the two triggers. And an attach that another attach, the
// job or a change of the personal Event meets between its transactions.

const mocks = vi.hoisted(() => ({
  /** Runs once before a move or a pairing takes its first lock, the one of the trash purge. */
  atPurgeLock: null as (() => Promise<void>) | null,
  /** Runs once after a look for the bound state of a space Event, before the transaction reads on. */
  afterStateLook: null as (() => Promise<void>) | null,
  /** Runs once before a source binding is share-locked: after a move, before its unsent edits are handed over. */
  atSourceShareLock: null as (() => Promise<void>) | null,
  /** Runs once after a membership was read without a lock, before what is read as that member. */
  afterMembershipRead: null as (() => Promise<void>) | null,
  /** Lets the next queueing of a pairing for a member fail. */
  failMemberPairing: false,
}));

vi.mock("../chokePoint/itemTrash.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../chokePoint/itemTrash.js")>();
  return {
    ...original,
    lockTrashPurge: async (...args: Parameters<typeof original.lockTrashPurge>) => {
      const run = mocks.atPurgeLock;
      mocks.atPurgeLock = null;
      if (run !== null) await run();
      return original.lockTrashPurge(...args);
    },
  };
});

vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    getBoundEventRemoteStateOfSpaceEvent: async (
      ...args: Parameters<typeof original.getBoundEventRemoteStateOfSpaceEvent>
    ) => {
      const state = await original.getBoundEventRemoteStateOfSpaceEvent(...args);
      const run = mocks.afterStateLook;
      mocks.afterStateLook = null;
      if (run !== null) await run();
      return state;
    },
  };
});

vi.mock("../calendar/calendarBindingStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/calendarBindingStore.js")>();
  return {
    ...original,
    getSourceOfTruthBinding: async (...args: Parameters<typeof original.getSourceOfTruthBinding>) => {
      const run = args[3]?.lock === "share" ? mocks.atSourceShareLock : null;
      if (run !== null) {
        mocks.atSourceShareLock = null;
        await run();
      }
      return original.getSourceOfTruthBinding(...args);
    },
  };
});

vi.mock("../tenancy/membershipsStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tenancy/membershipsStore.js")>();
  return {
    ...original,
    getActiveSpaceMembership: async (...args: Parameters<typeof original.getActiveSpaceMembership>) => {
      const membership = await original.getActiveSpaceMembership(...args);
      const run = args[3]?.lock === "share" ? null : mocks.afterMembershipRead;
      if (run !== null) {
        mocks.afterMembershipRead = null;
        await run();
      }
      return membership;
    },
  };
});

vi.mock("../calendar/sync/calendarAccountSyncEnqueue.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarAccountSyncEnqueue.js")>();
  return {
    ...original,
    enqueueCalendarSpaceEventPairing: async (...args: Parameters<typeof original.enqueueCalendarSpaceEventPairing>) => {
      if (mocks.failMemberPairing && "userId" in args[2]) {
        mocks.failMemberPairing = false;
        throw new Error("injected failure to queue the pairing");
      }
      return original.enqueueCalendarSpaceEventPairing(...args);
    },
  };
});

const USER_WRITER = { writerKind: "user" } as const;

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

const weekly = (remoteId: string, exceptionDates: string[] | null = null) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      exceptionDates,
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

const personalEventId = (person: Person, remoteId: string) => syncedEventId(admin, person.tenantId, remoteId);

/** What `person` asks for when they attach the personal Event of the remote event `remoteId`. */
async function attachAs(world: World, person: Person, remoteId: string, privateDetails = false): Promise<string> {
  const result = await attachEventToSpace(pool, {
    userId: person.userId,
    eventId: await personalEventId(person, remoteId),
    spaceId: world.space,
    projectId: null,
    privateDetails,
  });
  return result.eventId;
}

const attach = (world: World, remoteId = "lunch"): Promise<string> => attachAs(world, world.a, remoteId);

async function calendarIdOf(person: Person, remoteId = "work"): Promise<string> {
  const { rows } = await admin.query(
    "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [person.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

/**
 * Runs `run` in the next move of an Event, between its attach's space and personal transaction. Like
 * every such step it runs in the test's own async context, not in the tenant scope of the transaction it interrupts.
 */
function betweenTheTransactions(run: () => Promise<unknown>): void {
  const inTest = AsyncResource.bind(run);
  mocks.atPurgeLock = async () => {
    await inTest();
  };
}

/** An attach of `a`'s that fails after its space transaction, before the move; answers the space Event it left. */
async function unfinishedAttach(world: World, privateDetails = false, remoteId = "lunch"): Promise<string> {
  const failure = new Error("injected failure before the move");
  betweenTheTransactions(() => Promise.reject(failure));
  await expect(attachAs(world, world.a, remoteId, privateDetails)).rejects.toBe(failure);
  const { rows } = await admin.query(
    `SELECT event_id AS id FROM space_event_bindings
      WHERE tenant_id = $1 AND user_id = $2 AND role = 'sourceOfTruth' AND state = 'active'`,
    [world.space, world.a.userId],
  );
  expect(rows).toHaveLength(1);
  return idRow.parse(rows[0]).id;
}

/** The live space Events with the lunch's or the weekly meeting's UID, without the occurrence items. */
async function attachedEventIds(world: World, uids: readonly string[] = [UID, WEEKLY_UID]): Promise<string[]> {
  const { rows } = await admin.query(
    `SELECT id FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'icalUid' = ANY($2::text[])
        AND properties->>'seriesId' IS NULL ORDER BY created_at, id`,
    [world.space, uids],
  );
  return z
    .array(idRow)
    .parse(rows)
    .map((row) => row.id);
}

/** Turns on `a`'s switch, so the other editors may change what `a` attached. */
const letOthersWrite = (world: World) =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, world.a.userId, true)),
  );

async function eventsDatabaseId(client: PoolClient): Promise<string> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("no events database");
  return events.id;
}

async function updateEvent(
  client: PoolClient,
  itemId: string,
  propertiesPatch: Record<string, unknown>,
  actingUserId: string,
): Promise<void> {
  await updateItemWithClient(
    client,
    { databaseId: await eventsDatabaseId(client), itemId, propertiesPatch },
    { writer: USER_WRITER, actingUserId },
  );
}

/** An edit of the member's own Event in their personal tenant, which records a push to the provider. */
const editPersonalEvent = (person: Person, itemId: string, propertiesPatch: Record<string, unknown>) =>
  inTenant(person.tenantId, (client) => updateEvent(client, itemId, propertiesPatch, person.userId));

const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
const passUntilDecided = (person: Person) => runPassesUntilDecided(admin, pool, person);

/** The person invites a guest to their own synced Event, which queues the change for the provider. */
const inviteToOwnEvent = async (person: Person, itemId: string): Promise<void> => {
  const invited = await runInTenant(person.tenantId, () =>
    createChangeEventInviteesRouteHandler(pool)({
      params: { id: itemId },
      body: { add: [{ email: "guest@example.test" }] },
      identity: { user: { id: person.userId } },
    }),
  );
  expect(invited).toEqual({ status: 202, body: { queued: true } });
};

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

afterEach(() => {
  mocks.atPurgeLock = null;
  mocks.afterStateLook = null;
  mocks.atSourceShareLock = null;
  mocks.failMemberPairing = false;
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

  it.each([
    { what: "", asUser: false },
    { what: " for a member who joins", asUser: true },
  ])("pairs a series whose exception the source's provider set back$what", async ({ asUser }) => {
    const world = await newWorld({
      aEvents: [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    await pass(world.b);
    const masterId = await attach(world, "weekly");
    world.a.fake.deleteEvent("work", "weekly-1");
    await pass(world.a);

    await runPairing(world, asUser ? { userId: world.b.userId } : { eventId: masterId });

    expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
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

  it("pairs nothing for the member whose calendar is the source of truth, a cancelled Event or one that is not there", async () => {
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

/** What becomes of `b`'s copies: their remote ids by whether they are personal Events or bound to a space Event. */
async function copiesOf(person: Person) {
  const { rows } = await admin.query(
    `SELECT s.remote_id FROM event_remote_state s JOIN items i ON i.id = s.event_item_id AND i.deleted_at IS NULL
      WHERE s.tenant_id = $1 ORDER BY s.remote_id`,
    [person.tenantId],
  );
  return {
    personal: z
      .array(z.object({ remote_id: z.string() }))
      .parse(rows)
      .map((row) => row.remote_id),
    bound: (await boundRows(person)).map((row) => row.remote_id),
  };
}

const activeOf = async (world: World, eventId: string) =>
  (await bindingsOf(world, eventId)).filter(({ state }) => state === "active").map(({ who, role }) => ({ who, role }));

const A_SOURCE = { who: "a", role: "sourceOfTruth" };
const B_OBSERVES = { who: "b", role: "observer" };

describe("the stored days of a member's copy of a series", () => {
  const DAY = "2026-12-16";

  /** `b` has a copy of the series `a` attached, with the item of one day they opened. */
  async function openedCopy() {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    await pass(world.b);
    const copyId = await personalEventId(world.b, "weekly-b");
    const dayId = await openDay(world.b, copyId, DAY);
    return { world, dayId, masterId: await attach(world, "weekly") };
  }

  const openDay = (person: Person, seriesId: string, day: string) =>
    runInTenant(person.tenantId, () => openSeriesDay(pool, seriesId, day, person.userId));

  const change = (world: World, dayId: string, patch: Record<string, unknown>) =>
    runInTenant(world.b.tenantId, () => changeSeriesDay(pool, dayId, patch));

  async function expectPersonal(world: World, masterId: string): Promise<void> {
    expect(await activeBindingsOf(world, masterId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    expect(await boundRows(world.b)).toEqual([]);
    expect(await storedStateCount(world.b, "weekly-b")).toBe(1);
  }

  it.each([
    { job: "at the Event", payloadOf: (_world: World, eventId: string) => ({ eventId }) },
    { job: "for the member who joined", payloadOf: (world: World) => ({ userId: world.b.userId }) },
  ])("go with it when they were only opened, and the member sees the meeting once: $job", async ({ payloadOf }) => {
    const changed = (remoteId: string, seriesId: string) =>
      exception(remoteId, seriesId, "2026-12-09T09:00", "2026-12-09");
    const world = await newWorld({ aEvents: [weekly("weekly"), changed("weekly-1", "weekly")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", changed("weekly-b-1", "weekly-b"));
    await pass(world.b);
    const copyId = await personalEventId(world.b, "weekly-b");
    const days = [await openDay(world.b, copyId, DAY), await openDay(world.b, copyId, "2026-12-23")];
    const masterId = await attach(world, "weekly");

    await runPairing(world, payloadOf(world, masterId));

    expect((await boundRows(world.b)).map((row) => row.remote_id)).toEqual(["weekly-b", "weekly-b-1"]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = ANY($1::uuid[])", [days])).toBe(0);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2 AND deleted_at IS NULL",
        [world.space, masterId],
      ),
    ).toBe(1);
    expect(await pushesOf(world.b)).toBe(0);
    await pass(world.b);
    expect(world.b.fake.writes).toEqual([]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
  });

  it("go with it when the member's provider set them back to the series", async () => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.b);
    world.b.fake.deleteEvent("work", "weekly-b-1");
    await pass(world.b);
    expect(await personalEventCount(world.b, "Weekly")).toBe(2);
    const masterId = await attach(world, "weekly");

    await runPairing(world, { eventId: masterId });

    expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
  });

  it("go with it while their edges are the series', and keep it personal when a person has another role on one", async () => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    await pass(world.b);
    const copyId = await personalEventId(world.b, "weekly-b");
    const inB = <T>(work: () => Promise<T>) => runInTenant(world.b.tenantId, work);
    const { organizer } = await inB(() => linkSeries(pool, copyId));
    const days = [await openDay(world.b, copyId, DAY), await openDay(world.b, copyId, "2026-12-23")];
    await inB(() => makeAttendee(pool, days[0]!, organizer));
    const masterId = await attach(world, "weekly");

    await runPairing(world, { eventId: masterId });
    await expectPersonal(world, masterId);
    await inTenant(world.b.tenantId, async (client) =>
      itemDeleteWithClient(client, await eventsDatabaseId(client), days[0]!, {
        queueAffinity: createActionQueueAffinity(),
        writer: CALENDAR_BINDING_WRITER,
      }),
    );
    await runPairing(world, { eventId: masterId });

    expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [days[1]])).toBe(0);
  });

  it("are left behind when they are in the trash", async () => {
    const { world, dayId, masterId } = await openedCopy();
    await inTenant(world.b.tenantId, async (client) =>
      itemDeleteWithClient(client, await eventsDatabaseId(client), dayId, {
        queueAffinity: createActionQueueAffinity(),
        writer: CALENDAR_BINDING_WRITER,
      }),
    );

    await runPairing(world, { eventId: masterId });

    expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
    expect((await spaceItem(world, masterId)).properties.exceptionDates ?? null).toBeNull();
  });

  it("keep it personal while one of them differs from it in any value", async () => {
    const { world, dayId, masterId } = await openedCopy();
    const { rows } = await admin.query("SELECT properties FROM items WHERE id = $1", [dayId]);
    const opened = z.object({ properties: z.record(z.string(), z.unknown()) }).parse(rows[0]).properties;

    for (const patch of OWN_DAY_CHANGES) {
      await change(world, dayId, patch);
      await runPairing(world, { eventId: masterId });
      expect(await boundRows(world.b), JSON.stringify(patch)).toEqual([]);
      await change(world, dayId, Object.fromEntries(Object.keys(patch).map((key) => [key, opened[key] ?? null])));
    }
    await expectPersonal(world, masterId);

    await runPairing(world, { eventId: masterId });
    expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
  });

  it.each(SERIES_DAY_STATES)(
    "with $what pair or keep it personal, whose reason is $pairing",
    async ({ make, pairing }) => {
      const { world, dayId, masterId } = await openedCopy();
      await runInTenant(world.b.tenantId, () => make(pool, dayId));

      await runPairing(world, { eventId: masterId });

      if (pairing === null) {
        expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
        expect(await personalEventCount(world.b, "Weekly")).toBe(0);
      } else {
        await expectPersonal(world, masterId);
        expect(await personalEventCount(world.b, "Weekly")).toBe(2);
      }
    },
  );

  it.each([
    {
      what: "renamed",
      pairs: false,
      write: (world: World, dayId: string) => editPersonalEvent(world.b, dayId, { name: "Renamed" }),
    },
    {
      what: "given a page",
      pairs: false,
      write: (world: World, dayId: string) =>
        runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, dayId, ["Ask about the budget"])),
    },
    {
      what: "given a project",
      pairs: false,
      write: (world: World, dayId: string) =>
        inTenant(world.b.tenantId, (client) => linkNewItem(client, dayId, "project")),
    },
    {
      what: "changed and changed back",
      pairs: true,
      write: async (world: World, dayId: string) => {
        await change(world, dayId, { travelMinutes: 20 });
        await change(world, dayId, { travelMinutes: null });
      },
    },
  ])("fail the pairing that finds one $what, and the retry pairs: $pairs", async ({ pairs, write }) => {
    const { world, dayId, masterId } = await openedCopy();
    betweenTheTransactions(() => write(world, dayId));

    await expect(runPairing(world, { eventId: masterId })).rejects.toBeInstanceOf(ConflictError);

    await expectPersonal(world, masterId);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1 AND deleted_at IS NULL", [dayId])).toBe(1);
    await runPairing(world, { eventId: masterId });
    if (pairs) expect(await boundRows(world.b)).toEqual([{ remote_id: "weekly-b", space_event_id: masterId }]);
    else await expectPersonal(world, masterId);
  });

  it.each([
    {
      what: "changed at a time the provider has not got",
      send: (world: World, copyId: string) => editPersonalEvent(world.b, copyId, { place: "Room C" }),
    },
    {
      what: "whose guests are being changed",
      send: (world: World, copyId: string) => inviteToOwnEvent(world.b, copyId),
    },
    {
      what: "whose invitation is being answered",
      attended: { organizer: ORGANIZER, attendees: [ORGANIZER, { ...ORGANIZER, email: "me@example.test" }] },
      send: (world: World, copyId: string) =>
        runInTenant(world.b.tenantId, () =>
          createRespondToEventAttendanceRouteHandler(pool)({
            params: { id: copyId },
            body: { response: "tentative" },
            identity: { user: { id: world.b.userId } },
          }),
        ),
    },
  ])("fail the pairing that finds a copy $what, which stays personal", async ({ attended = {}, send }) => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    world.b.fake.putEvent("work", { ...weekly("weekly-b"), ...attended });
    await pass(world.b);
    const masterId = await attach(world, "weekly");
    const copyId = await personalEventId(world.b, "weekly-b");
    betweenTheTransactions(() => send(world, copyId));

    await expect(runPairing(world, { eventId: masterId })).rejects.toBeInstanceOf(ConflictError);

    await expectPersonal(world, masterId);
    await runPairing(world, { eventId: masterId });
    await expectPersonal(world, masterId);
  });

  it("never lose a Journal link that commits after they were judged: the link or the pairing fails", async () => {
    const { world, dayId, masterId } = await openedCopy();
    const copyId = await personalEventId(world.b, "weekly-b");
    const inB = <T>(work: () => Promise<T>) => runInTenant(world.b.tenantId, work);
    // What the pairing waits for once it has judged the days.
    const held = await holdTransaction(inB, pool, (client) => holdRemoteState(client, copyId));
    const paired = outcomeOf(runPairing(world, { eventId: masterId }));
    let linked: Promise<unknown>;
    try {
      const pairingPid = await waitForBackendBlockedBy(admin, held.pid);
      linked = outcomeOf(inB(() => withTransaction(pool, (client) => linkFromJournal(client, dayId))));
      await waitForBackendBlockedBy(admin, pairingPid);
    } finally {
      held.release();
    }
    await held.done;

    const outcomes = [await paired, await linked];
    const linkStays = outcomes[1] === "committed";
    // The link finds the day gone, or Postgres ends one of the two as a deadlock, which its caller retries.
    expect(outcomes[linkStays ? 0 : 1]).toMatchObject({ code: expect.stringMatching(/^(23503|40P01)$/) });
    expect(outcomes[linkStays ? 1 : 0]).toBe("committed");
    expect(await boundRows(world.b)).toHaveLength(linkStays ? 0 : 1);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [dayId])).toBe(linkStays ? 1 : 0);
  });
});

describe("the alert and travel time of a paired copy", () => {
  const withAlert = (event: ReturnType<typeof remoteEvent>, alertMinutes: number) => ({
    ...event,
    fields: { ...event.fields, alertMinutes },
  });

  async function remindersOf(userId: string, itemId: string): Promise<Record<string, unknown>> {
    const { rows } = await admin.query(
      `SELECT p.key, m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
        WHERE m.user_id = $1 AND m.item_id = $2 AND p.key IN ('alertMinutes', 'travelMinutes')`,
      [userId, itemId],
    );
    const values = z.array(z.object({ key: z.string(), value: z.unknown() })).parse(rows);
    return Object.fromEntries(values.map((row) => [row.key, row.value]));
  }

  /**
   * `b`'s copy of the series has an alert and a travel time, its exception on 9 December another alert and the one on
   * 16 December none. `a`'s, which the space has, have none.
   */
  async function reminderWorld(role: "editor" | "viewer" = "editor") {
    const days = [
      { start: "2026-12-09T09:00", date: "2026-12-09" },
      { start: "2026-12-16T09:00", date: "2026-12-16" },
    ];
    const world = await newWorld({
      aEvents: [weekly("weekly"), ...days.map(({ start, date }, n) => exception(`weekly-${n}`, "weekly", start, date))],
      bRole: role,
    });
    world.b.fake.putEvent("work", withAlert(weekly("weekly-b"), 15));
    const [first, second] = days.map(({ start, date }, n) => exception(`weekly-b-${n}`, "weekly-b", start, date));
    world.b.fake.putEvent("work", withAlert(first!, 5));
    world.b.fake.putEvent("work", second!);
    await pass(world.b);
    await editPersonalEvent(world.b, await personalEventId(world.b, "weekly-b"), { travelMinutes: 20 });
    const masterId = await attach(world, "weekly");
    const spaceDay = async (recurrenceId: string) => {
      const { rows } = await admin.query(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2 AND properties->>'recurrenceId' = $3",
        [world.space, masterId, recurrenceId],
      );
      return idRow.parse(rows[0]).id;
    };
    const ids = { series: masterId, first: await spaceDay(days[0]!.start), second: await spaceDay(days[1]!.start) };
    const read = async () => ({
      series: await remindersOf(world.b.userId, ids.series),
      first: await remindersOf(world.b.userId, ids.first),
      second: await remindersOf(world.b.userId, ids.second),
    });
    const set = (itemId: string, values: Record<string, unknown>) =>
      runInSpace(world.space, { userId: world.b.userId, role }, () =>
        withTransaction(pool, (client) =>
          setPersonalValuesWithClient(
            client,
            { itemId, values },
            { writer: USER_WRITER, actingUserId: world.b.userId, humanWriterUserId: world.b.userId },
          ),
        ),
      );
    return { world, ids, read, set };
  }

  it.each(["owner", "editor", "viewer"] as const)(
    "become the own values of a member who is %s, an empty one of an exception included",
    async (role) => {
      const { world, ids, read } = await reminderWorld(role === "viewer" ? "viewer" : "editor");
      if (role === "owner") {
        await runAsSystem("test", () =>
          transferSpaceOwnership(pool, {
            spaceId: world.space,
            actorUserId: world.owner.userId,
            newOwnerUserId: world.b.userId,
          }),
        );
      }

      await runPairing(world, { eventId: ids.series });

      expect((await activeBindingsOf(world, ids.series)).map((binding) => binding.who)).toEqual(["a", "b"]);
      expect(await read()).toEqual({
        series: { alertMinutes: 15, travelMinutes: 20 },
        first: { alertMinutes: 5 },
        second: {},
      });
      expect(await remindersOf(world.a.userId, ids.series)).toEqual({});
    },
  );

  it("reach the Event of an invitation the member only attends, beside their answer", async () => {
    const world = await newWorld();
    await bInvitedAnswering(world, "accepted");
    await editPersonalEvent(world.b, await personalEventId(world.b, "lunch-b"), { travelMinutes: 20 });
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect((await activeBindingsOf(world, eventId)).at(-1)).toEqual({ who: "b", role: "attendee" });
    expect(await remindersOf(world.b.userId, eventId)).toEqual({ travelMinutes: 20 });
    expect(await responseOf(world.b.userId, eventId)).toBe("accepted");
  });

  it.each([
    {
      what: "on the series",
      at: "series" as const,
      expected: {
        series: { alertMinutes: 60, travelMinutes: 20 },
        first: { alertMinutes: 60 },
        second: { alertMinutes: 60 },
      },
    },
    {
      what: "on an exception",
      at: "second" as const,
      expected: {
        series: { alertMinutes: 15, travelMinutes: 20 },
        first: { alertMinutes: 5 },
        second: { alertMinutes: 60 },
      },
    },
  ])("leave the alert the member had set $what in the space", async ({ at, expected }) => {
    const { world, ids, read, set } = await reminderWorld();
    await set(ids[at], { alertMinutes: 60 });

    await runPairing(world, { eventId: ids.series });

    expect(await read()).toEqual(expected);
  });

  it("are left by a retry as the member changed them after the first run failed", async () => {
    const { world, ids, read, set } = await reminderWorld();
    const failure = new Error("injected failure before the pairing");
    betweenTheTransactions(() => Promise.reject(failure));
    await expect(runPairing(world, { eventId: ids.series })).rejects.toBe(failure);
    expect(await boundRows(world.b)).toEqual([]);
    await set(ids.series, { alertMinutes: 30 });
    await set(ids.first, { alertMinutes: 10 });

    await runPairing(world, { eventId: ids.series });

    expect(await boundRows(world.b)).toHaveLength(3);
    expect(await read()).toEqual({
      series: { alertMinutes: 30, travelMinutes: 20 },
      first: { alertMinutes: 10 },
      second: {},
    });
  });

  it.each([
    {
      what: "changed",
      series: { alertMinutes: 60, travelMinutes: 45 },
      day: { alertMinutes: 10 },
      expected: { series: { alertMinutes: 60, travelMinutes: 45 }, first: { alertMinutes: 10 }, second: {} },
      following: { alertMinutes: 60, travelMinutes: 45 },
    },
    {
      what: "removed",
      series: { alertMinutes: null, travelMinutes: null },
      day: { alertMinutes: null },
      expected: { series: {}, first: {}, second: {} },
      following: {},
    },
  ])("follow a copy whose alert and travel time are $what before the retry", async (row) => {
    const { series, day, expected, following } = row;
    const { world, ids, read } = await reminderWorld();
    // A day of the space's series that the copy has no exception of, so it follows the series.
    const { item } = await runInSpace(world.space, { userId: world.b.userId, role: "editor" }, () =>
      createMaterializeEventOccurrenceRouteHandler(pool)({
        params: { seriesId: ids.series, date: "2026-12-23" },
        identity: { user: { id: world.b.userId } },
      }),
    );
    const copyId = await personalEventId(world.b, "weekly-b");
    const dayId = await personalEventId(world.b, "weekly-b-0");
    betweenTheTransactions(async () => {
      // The alert is the provider's too, so the copy waits for its push until that is sent.
      for (const [id, patch] of [
        [copyId, series],
        [dayId, day],
      ] as const) {
        await editPersonalEvent(world.b, id, patch);
        await runInTenant(world.b.tenantId, () =>
          handleCalendarEventPushTask(pool, { eventItemId: id }, { adapters: world.b.fake.registry() }),
        );
      }
    });
    await expect(runPairing(world, { eventId: ids.series })).rejects.toBeInstanceOf(ConflictError);

    await runPairing(world, { eventId: ids.series });

    expect(await boundRows(world.b)).toHaveLength(3);
    expect(await read()).toEqual(expected);
    expect(await remindersOf(world.b.userId, item.id)).toEqual(following);
  });

  it.each(["series", "first"] as const)(
    "wait for the value the member is setting on the %s, which stays",
    async (at) => {
      const { world, ids, read } = await reminderWorld();
      const held = await holdTransaction(
        (fn) => runInSpace(world.space, { userId: world.b.userId, role: "editor" }, fn),
        pool,
        (client) =>
          setPersonalValuesWithClient(
            client,
            { itemId: ids[at], values: { alertMinutes: 60 } },
            { writer: USER_WRITER, actingUserId: world.b.userId, humanWriterUserId: world.b.userId },
          ),
      );
      const paired = outcomeOf(runPairing(world, { eventId: ids.series }));
      try {
        await waitForBackendBlockedBy(admin, held.pid);
      } finally {
        held.release();
      }
      await held.done;
      await paired;

      expect((await read())[at].alertMinutes).toBe(60);
      expect(await boundRows(world.b)).toHaveLength(3);
    },
  );

  it("are the first copy's that has a value when the member has a copy in two calendars", async () => {
    const world = await newWorld();
    await addCalendar(world.b, "home");
    const calendars = [
      { remoteId: "work", id: await calendarIdOf(world.b) },
      { remoteId: "home", id: await calendarIdOf(world.b, "home") },
    ].sort((one, other) => (one.id < other.id ? -1 : 1));
    for (const [n, { remoteId }] of calendars.entries()) {
      world.b.fake.putEvent(remoteId, withAlert(lunch(`lunch-b${n}`), [10, 30][n]!));
    }
    await pass(world.b);
    await editPersonalEvent(world.b, await personalEventId(world.b, "lunch-b1"), { travelMinutes: 20 });
    const eventId = await attach(world);

    await runPairing(world, { eventId });

    expect((await boundRows(world.b)).map((row) => row.remote_id)).toEqual(["lunch-b0", "lunch-b1"]);
    expect(await remindersOf(world.b.userId, eventId)).toEqual({ alertMinutes: 10, travelMinutes: 20 });
  });
});

describe("two copies of the Event with its UID", () => {
  /** `b`'s copies `lunch-b` in `work` and `lunch-b2` in `second`, both personal, of what `a` attached. */
  async function twoCopies(second: string) {
    const world = await newWorld();
    if (second !== "work") {
      world.b.fake.addCalendar({
        remoteId: second,
        url: `/cal/${second}/`,
        name: second,
        color: null,
        readOnly: false,
        ctag: null,
      });
    }
    world.b.fake.putEvent("work", lunch("lunch-b"));
    world.b.fake.putEvent(second, lunch("lunch-b2"));
    await pass(world.b);
    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b", "lunch-b2"], bound: [] });
    return { world, eventId: await attach(world) };
  }

  it("pairs one of two in the same calendar, whose binding outlives the other", async () => {
    const { world, eventId } = await twoCopies("work");

    await runPairing(world, { eventId });
    await runPairing(world, { userId: world.b.userId });

    expect(await activeOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVES]);
    const { personal, bound } = await copiesOf(world.b);
    expect([...personal, ...bound].sort()).toEqual(["lunch-b", "lunch-b2"]);
    expect(personal).toHaveLength(1);
    world.b.fake.deleteEvent("work", personal[0] ?? "");
    await pass(world.b);
    expect(await copiesOf(world.b)).toEqual({ personal: [], bound });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVES]);
    expect(
      await count("SELECT count(*)::int AS n FROM event_merge_proposals WHERE tenant_id = $1", [world.b.tenantId]),
    ).toBe(0);
  });

  it("pairs one of each calendar", async () => {
    const { world, eventId } = await twoCopies("home");

    await runPairing(world, { eventId });

    expect(await activeOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVES, B_OBSERVES]);
    expect(await copiesOf(world.b)).toEqual({ personal: [], bound: ["lunch-b", "lunch-b2"] });
  });

  it("rolls a pairing back that meets another binding of its calendar, and the retry pairs nothing", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attach(world);
    const calendarItemId = await calendarIdOf(world.b);
    const other = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) =>
        insertActiveSpaceEventBinding(client, {
          spaceId: world.space,
          eventId,
          userId: world.b.userId,
          role: "observer",
          calendarItemId,
          writable: true,
          privateDetails: false,
          merged: false,
        }),
    );

    const pairing = outcomeOf(runPairing(world, { eventId }));
    try {
      await waitForBackendBlockedBy(admin, other.pid);
    } finally {
      other.release();
    }
    await other.done;

    expect(await pairing).toBeInstanceOf(ConflictError);
    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b"], bound: [] });
    await runPairing(world, { eventId });
    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b"], bound: [] });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVES]);
  });
});

describe("a space Event that appears after a sync pass looked for its UID", () => {
  const moved = (id: string) => exception(`${id}-1`, id, "2026-12-09T09:00", "2026-12-09");
  const SHAPES = [
    { what: "a single event", source: [lunch("lunch")], copy: [lunch("lunch-b")] },
    {
      what: "a series with an exception",
      source: [weekly("weekly"), moved("weekly")],
      copy: [weekly("weekly-b"), moved("weekly-b")],
    },
  ];
  type Shape = (typeof SHAPES)[number];
  const idsOf = (events: Shape["copy"]) => events.map((event) => event.remoteId);

  /** A pass of `b` that applies one event at a time, an unrelated one first; `meanwhile` runs after that one's batch. */
  async function passMeeting(world: World, copy: Shape["copy"], meanwhile: () => Promise<void>): Promise<void> {
    world.b.fake.putEvent(
      "work",
      remoteEvent("other-b", { name: "Other", date: "2026-12-01", timeFrom: "08:00", timeTo: "09:00" }),
    );
    for (const event of copy) world.b.fake.putEvent("work", event);
    let met = false;
    await runAccountSyncPass(pool, world.b.tenantId, world.b.accountId, world.b.fake, {
      batchEvents: 1,
      afterBatch: async (batch) => {
        if (batch !== 1) return;
        met = true;
        expect((await copiesOf(world.b)).personal).toEqual(["other-b"]);
        await runDetachedAsSystem("test", meanwhile);
      },
    });
    expect(met).toBe(true);
    expect(await copiesOf(world.b)).toEqual({ personal: [...idsOf(copy), "other-b"].sort(), bound: [] });
  }

  const proposals = (world: World) => runQueuedMergeProposalJobs(admin, pool, world.b.tenantId);
  const pairings = (world: World) => runQueuedPairingJobs(admin, pool, world.space);

  async function expectPairedOnce(world: World, eventId: string, copy: Shape["copy"]): Promise<void> {
    expect(await copiesOf(world.b)).toEqual({ personal: ["other-b"], bound: idsOf(copy) });
    expect((await boundRows(world.b))[0]).toEqual({ remote_id: copy[0]?.remoteId, space_event_id: eventId });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVES]);
    expect(
      await count("SELECT count(*)::int AS n FROM event_merge_proposals WHERE tenant_id = $1", [world.b.tenantId]),
    ).toBe(0);
    expect(await pushesOf(world.b)).toBe(0);
    expect(world.b.fake.writes).toEqual([]);
  }

  it.each(SHAPES)(
    "is paired with the copy of $what when its own pairing job ran before the copy came",
    async ({ source, copy }) => {
      const world = await newWorld({ aEvents: source });
      let eventId = "";
      await passMeeting(world, copy, async () => {
        eventId = await attach(world, source[0]?.remoteId);
        expect(await pairings(world)).toBe(1);
      });

      expect(await proposals(world)).toBeGreaterThan(0);
      expect(await pairings(world)).toBe(0);

      await expectPairedOnce(world, eventId, copy);
      await pass(world.b);
      await expectPairedOnce(world, eventId, copy);
    },
  );

  it.each(SHAPES)("is paired with the copy of $what of a member who joined meanwhile", async ({ source, copy }) => {
    const world = await newWorld({ aEvents: source, bMember: false });
    const eventId = await attach(world, source[0]?.remoteId);
    expect(await pairings(world)).toBe(1);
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
    const { rows } = await admin.query("SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2", [
      world.space,
      world.b.email,
    ]);
    await passMeeting(world, copy, async () => {
      await acceptSpaceInvitation(pool, idRow.parse(rows[0]).id, world.b.userId);
      expect(await pairings(world)).toBe(1);
    });

    await proposals(world);

    await expectPairedOnce(world, eventId, copy);
  });

  it.each([
    { order: "the pairing job first", first: pairings, second: proposals },
    { order: "the pass's own job first", first: proposals, second: pairings },
  ])("is paired once with $order, also when both run again", async ({ first, second }) => {
    const world = await newWorld();
    const copy = [lunch("lunch-b")];
    let eventId = "";
    await passMeeting(world, copy, async () => {
      eventId = await attach(world);
    });
    const copyId = await personalEventId(world.b, "lunch-b");

    await first(world);
    await expectPairedOnce(world, eventId, copy);
    await second(world);
    await runPairing(world, { eventId });
    await runInTenant(world.b.tenantId, () => handleCalendarMergeProposalsTask(pool, { eventItemIds: [copyId] }));

    await expectPairedOnce(world, eventId, copy);
  });

  it("gets its source of truth from the pass's own job when it lost it before the copy came", async () => {
    const world = await newWorld();
    let eventId = "";
    await passMeeting(world, [lunch("lunch-b")], async () => {
      eventId = await attach(world);
      await pairings(world);
      await leaveSpace(pool, world.space, world.a.userId);
    });

    await proposals(world);

    expect(await copiesOf(world.b)).toEqual({ personal: ["other-b"], bound: ["lunch-b"] });
    expect(await activeOf(world, eventId)).toEqual([{ who: "b", role: "sourceOfTruth" }]);
  });

  it("is paired without a name, which no merge would be proposed for", async () => {
    const world = await newWorld();
    const copy = [
      remoteEvent("lunch-b", { name: "", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00" }, { icalUid: UID }),
    ];
    let eventId = "";
    await passMeeting(world, copy, async () => {
      eventId = await attach(world);
      await pairings(world);
    });

    await proposals(world);

    await expectPairedOnce(world, eventId, copy);
  });

  it("is not paired with the copy of a member who leaves while the pass's own job runs", async () => {
    const world = await newWorld();
    let eventId = "";
    await passMeeting(world, [lunch("lunch-b")], async () => {
      eventId = await attach(world);
      await pairings(world);
    });
    let left = false;
    mocks.afterMembershipRead = async () => {
      await runDetachedAsSystem("test", () => leaveSpace(pool, world.space, world.b.userId));
      await runQueuedPairingJobs(admin, pool, world.space);
      left = true;
    };

    expect(await proposals(world)).toBeGreaterThan(0);

    expect(left).toBe(true);
    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b", "other-b"], bound: [] });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE]);
  });

  it("leaves the copy personal when it has a transcript", async () => {
    const world = await newWorld();
    let eventId = "";
    await passMeeting(world, [lunch("lunch-b")], async () => {
      eventId = await attach(world);
      await pairings(world);
    });
    await linkContent(world.b.tenantId, await personalEventId(world.b, "lunch-b"), {
      key: "transcript",
      module: TRANSCRIPTS_MODULE_ID,
    });

    await proposals(world);

    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b", "other-b"], bound: [] });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE]);
  });

  it("gets a merge proposal, not a pairing, from a copy with another UID", async () => {
    const world = await newWorld();
    let eventId = "";
    await passMeeting(world, [lunch("lunch-b", { icalUid: "forwarded@provider.example" })], async () => {
      eventId = await attach(world);
      await pairings(world);
    });

    await proposals(world);

    expect(await copiesOf(world.b)).toEqual({ personal: ["lunch-b", "other-b"], bound: [] });
    expect(await activeOf(world, eventId)).toEqual([A_SOURCE]);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM event_merge_proposals WHERE tenant_id = $1 AND space_event_id = $2 AND state = 'open'",
        [world.b.tenantId, eventId],
      ),
    ).toBe(1);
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

  const attachWith = (world: World, privateDetails: boolean, remoteId = "lunch") =>
    attachAs(world, world.a, remoteId, privateDetails);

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

  async function privateNoteOf(world: World, eventId: string): Promise<unknown> {
    const { rows } = await admin.query(
      `SELECT m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
        WHERE m.user_id = $1 AND m.item_id = $2 AND p.key = 'privateNote'`,
      [world.a.userId, eventId],
    );
    return rows[0]?.value ?? null;
  }

  it("are private after a public attach that failed halfway is repeated privately, for the sync and the push", async () => {
    const world = await worldWithDetails();
    const eventId = await unfinishedAttach(world, false);
    expect(await privacyOf(world, eventId)).toEqual([source(false)]);

    expect(await attachWith(world, true)).toBe(eventId);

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
    { first: false, repeat: true, shared: hidden, after: hidden },
    { first: true, repeat: false, shared: details, after: secret },
  ])(
    "of a $first attach repeated with $repeat change for the attaching member alone, not for an observer bound in between",
    async ({ first, repeat, shared, after }) => {
      const world = await worldWithDetails();
      const eventId = await unfinishedAttach(world, first);
      await letOthersWrite(world);
      await runPairing(world, { userId: world.b.userId });
      expect(await privacyOf(world, eventId)).toEqual([source(first), observer(true)]);

      await attachWith(world, repeat);

      expect(await privacyOf(world, eventId)).toEqual([source(repeat), observer(true)]);
      expect(await detailsAsB(world, eventId)).toEqual(shared);
      const changed = lunchWith("lunch-b", secret, { etag: '"lunch-b-2"' });
      world.b.fake.putEvent("work", { ...changed, fields: { ...changed.fields, place: "Canteen" } });
      await pass(world.b);
      expect((await readAsB(world, eventId)).properties.place).toBe("Canteen");
      expect(await detailsAsB(world, eventId)).toEqual(shared);
      world.a.fake.putEvent("work", lunchWith("lunch", secret, { etag: '"lunch-2"' }));
      await pass(world.a);
      expect(await detailsAsB(world, eventId)).toEqual(after);
    },
  );

  const exceptionRow = z.object({
    id: z.string(),
    description: z.unknown(),
    url: z.unknown(),
    deleted: z.boolean(),
  });

  it("are cleared from the exceptions of the series that a private repeat does not write", async () => {
    const moved = (remoteId: string, series: string, date: string) => {
      const event = exception(remoteId, series, `${date}T09:00`, date);
      return { ...event, fields: { ...event.fields, ...details } };
    };
    const series = (exceptionDates: string[] | null = null) => {
      const event = weekly("weekly", exceptionDates);
      return { ...event, fields: { ...event.fields, ...details } };
    };
    const world = await newWorld({ aEvents: [series(), moved("weekly-1", "weekly", "2026-12-09")] });
    world.b.fake.putEvent("work", weekly("weekly-b"));
    await pass(world.b);
    const seriesId = await unfinishedAttach(world, false, "weekly");
    await letOthersWrite(world);
    await runPairing(world, { userId: world.b.userId });
    world.b.fake.putEvent("work", moved("weekly-b-2", "weekly-b", "2026-12-16"));
    await pass(world.b);
    world.a.fake.deleteEvent("work", "weekly-1");
    world.a.fake.putEvent("work", series(["2026-12-09T09:00"]));
    await pass(world.a);
    const exceptions = async () => {
      const { rows } = await admin.query(
        `SELECT properties->>'recurrenceId' AS id, properties->>'description' AS description, properties->>'url' AS url,
                deleted_at IS NOT NULL AS deleted
           FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2 ORDER BY 1`,
        [world.space, seriesId],
      );
      return z.array(exceptionRow).parse(rows);
    };
    const ids = ["2026-12-09T09:00", "2026-12-16T09:00"];
    expect(await exceptions()).toEqual(ids.map((id) => ({ id, ...details, deleted: false })));

    await attachWith(world, true, "weekly");

    // The attached series has no 9 December any more; 16 December is the observer's.
    expect(await exceptions()).toEqual(ids.map((id) => ({ id, ...hidden, deleted: id === ids[0] })));
  });

  it.each([{ newer: true }, { newer: false }])(
    "stay with $newer of the attach that moved the event when an older one with the other choice runs on",
    async ({ newer }) => {
      const world = await worldWithDetails();
      const eventId = await unfinishedAttach(world, newer);
      const itemId = await personalEventId(world.a, "lunch");
      // Read by the newer move as its last step, with the event, the choice and the binding held.
      const held = await holdTransaction(
        (fn) => runInTenant(world.a.tenantId, fn),
        pool,
        (client) => client.query("SELECT 1 FROM event_remote_state WHERE event_item_id = $1 FOR UPDATE", [itemId]),
      );
      const newerAttach = outcomeOf(attachWith(world, newer));
      let olderAttach: Promise<unknown>;
      let before: unknown;
      try {
        const newerPid = await waitForBackendBlockedBy(admin, held.pid);
        before = await readAsB(world, eventId);
        olderAttach = outcomeOf(attachWith(world, !newer));
        await waitForBackendBlockedBy(admin, newerPid);
      } finally {
        held.release();
      }
      await held.done;

      expect(await newerAttach).toBe("committed");
      expect(await olderAttach).toBe("committed");
      expect(await attachedEventIds(world)).toEqual([eventId]);
      expect(await privacyOf(world, eventId)).toEqual([source(newer)]);
      expect(await readAsB(world, eventId)).toEqual(before);
      expect(await detailsAsB(world, eventId)).toEqual(newer ? hidden : details);
      expect(await privateNoteOf(world, eventId)).toBe(newer ? `${details.description}\n${details.url}` : null);
      expect(await boundRows(world.a)).toEqual([{ remote_id: "lunch", space_event_id: eventId }]);
    },
  );

  it("are private after a private repeat that starts over for another member's open change", async () => {
    const world = await worldWithDetails();
    const eventId = await unfinishedAttach(world, false);
    await letOthersWrite(world);
    const held = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.b.userId, role: "editor" }, fn),
      pool,
      (client) => updateEvent(client, eventId, { place: "Canteen" }, world.b.userId),
    );
    const repeated = outcomeOf(attachWith(world, true));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;

    expect(await repeated).toBe("committed");
    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect(await privacyOf(world, eventId)).toEqual([source(true)]);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);
  });

  it.each([{ choice: true }, { choice: false }])(
    "stay as they are when an attach with $choice is repeated with the same choice",
    async ({ choice }) => {
      const world = await worldWithDetails();
      const eventId = await unfinishedAttach(world, choice);
      await runPairing(world, { userId: world.b.userId });
      const before = [await privacyOf(world, eventId), await readAsB(world, eventId)];

      await attachWith(world, choice);

      expect([await privacyOf(world, eventId), await readAsB(world, eventId)]).toEqual(before);
    },
  );

  it.each([{ choice: true }, { choice: false }])(
    "of an attach with $choice are not those of the copies the job pairs, which stay private",
    async ({ choice }) => {
      const world = await worldWithDetails();
      const eventId = await attachWith(world, choice);

      await runPairing(world, { eventId });

      expect(await privacyOf(world, eventId)).toEqual([source(choice), observer(true)]);
    },
  );

  it("are the repeat's for the attaching member alone, also while the pairing of an observer is open", async () => {
    const world = await worldWithDetails();
    const eventId = await unfinishedAttach(world, false);
    const copyId = await personalEventId(world.b, "lunch-b");
    // The pairing has written its binding when it waits for this lock to move the copy's state.
    const held = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) => holdRemoteState(client, copyId),
    );
    const pairing = outcomeOf(runPairing(world, { userId: world.b.userId }));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      expect(await attachWith(world, true)).toBe(eventId);
    } finally {
      held.release();
    }
    await held.done;

    expect(await pairing).toBe("committed");
    expect(await privacyOf(world, eventId)).toEqual([source(true), observer(true)]);
  });

  it("let a takeover wait for a change of them that then writes the event", async () => {
    const world = await worldWithDetails();
    const eventId = await attachWith(world, false);
    let takeover: Promise<unknown> | undefined;

    // What a private repeat does: the bindings first, then the item, with the takeover started in between.
    await runInSpace(world.space, { userId: world.a.userId, role: "editor" }, () =>
      withTransaction(pool, async (client) => {
        await lockActiveEventBindings(client, world.space, eventId);
        const held = await getSourceOfTruthBinding(client, world.space, eventId);
        await setBindingPrivateDetails(client, world.space, held?.id ?? "", true);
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

  it.each([
    { what: "of the same UID", uid: UID },
    { what: "made before the UID changed", uid: "former@provider.example" },
  ])("are the choice of an attach that meets the open first one $what with the other choice", async ({ uid }) => {
    const world = await worldWithDetails();
    const personalId = await personalEventId(world.a, "lunch");
    // What the space transaction of the first attach writes, not committed yet.
    const held = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.a.userId, role: "editor" }, fn),
      pool,
      async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `space-event-uid:${world.space}:${uid}`,
        ]);
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        const { item } = await createItemReportingReplay(
          client,
          {
            databaseId: events?.id ?? "",
            properties: { name: "Lunch", date: "2026-12-10", ...details, icalUid: uid },
            idempotencyKey: `calendarBinding:${personalId}`,
          },
          { writer: CALENDAR_BINDING_WRITER, actingUserId: world.a.userId, allowedSystemKeys: ["icalUid"] },
        );
        await insertActiveSpaceEventBinding(client, {
          spaceId: world.space,
          eventId: item.id,
          userId: world.a.userId,
          role: "sourceOfTruth",
          calendarItemId: await calendarIdOf(world.a),
          writable: true,
          privateDetails: false,
          merged: false,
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

    expect(await answer).toBe("committed");
    const [eventId, ...others] = await attachedEventIds(world, [uid, UID]);
    if (eventId === undefined) throw new Error("no attached event");
    expect(others).toEqual([]);
    expect(await privacyOf(world, eventId)).toEqual([source(true)]);
    expect(await detailsAsB(world, eventId)).toEqual(hidden);
  });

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
  ])("are the attached Event's own in $what that an observer's calendar brings", async ({ event, written }) => {
    const world = await worldWithDetails();
    const eventId = await attachWith(world, false);
    await letOthersWrite(world);
    await runPairing(world, { eventId });
    world.b.fake.putEvent("work", event());

    await pass(world.b);

    const { rows } = await admin.query<{ description: string | null; url: string | null }>(
      `SELECT i.properties->>'description' AS description, i.properties->>'url' AS url
         FROM items i WHERE i.tenant_id = $1 AND i.properties->>'name' = $2`,
      [world.space, written],
    );
    expect(rows).toEqual([details]);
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
    await runQueuedPairingJobs(admin, pool, world.space);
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

const queuedJobRow = z.object({
  id: z.string(),
  identifier: z.string(),
  payload: z.object({ tenantId: z.uuid(), payload: z.record(z.string(), z.unknown()) }),
});

/** Runs the queued pairing jobs and pushes of the world's tenants as the worker runs them, until none is left. */
async function runQueue(world: World): Promise<void> {
  const people = [world.a, world.b];
  for (;;) {
    const { rows } = await admin.query(
      `SELECT jobs.id::text AS id, tasks.identifier, jobs.payload FROM graphile_worker._private_jobs jobs
         JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
        WHERE tasks.identifier = ANY($1::text[]) AND jobs.payload->>'tenantId' = ANY($2::text[])
        ORDER BY jobs.id LIMIT 1`,
      [
        [
          CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING,
          CORE_TASK_NAMES.CALENDAR_EVENT_PUSH,
          CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_PUSH,
        ],
        [world.space, ...people.map((person) => person.tenantId)],
      ],
    );
    if (rows[0] === undefined) return;
    const job = queuedJobRow.parse(rows[0]);
    const removed = await admin.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [job.id]);
    requireAffectedRows(removed, "queued job removal");
    const { tenantId, payload } = job.payload;
    // Only `a` attaches events that are changed in the space.
    const { fake } = people.find((person) => person.tenantId === tenantId) ?? world.a;
    await runInTenant(tenantId, async () => {
      if (job.identifier === CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING) {
        await handleCalendarSpaceEventPairingTask(pool, payload);
      } else if (job.identifier === CORE_TASK_NAMES.CALENDAR_EVENT_PUSH) {
        await handleCalendarEventPushTask(pool, payload, { adapters: fake.registry() });
      } else {
        await handleCalendarBoundEventPushTask(pool, payload, { adapters: fake.registry() });
      }
    });
  }
}

const activeBindingsOf = async (world: World, eventId: string) =>
  (await bindingsOf(world, eventId))
    .filter((binding) => binding.state === "active")
    .map(({ who, role }) => ({ who, role }));

const setRole = (world: World, person: Person, role: "editor" | "viewer") =>
  runAsSystem("test", () =>
    changeSpaceMemberRole(pool, {
      spaceId: world.space,
      actorUserId: world.owner.userId,
      memberUserId: person.userId,
      role,
    }),
  );

const spaceItemRow = z.object({ deleted: z.boolean(), properties: z.record(z.string(), z.unknown()) });

async function spaceItem(world: World, itemId: string) {
  const { rows } = await admin.query(
    "SELECT deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND id = $2",
    [world.space, itemId],
  );
  return spaceItemRow.parse(rows[0]);
}

const as = <T>(world: World, person: Person, work: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInSpace(world.space, { userId: person.userId, role: "editor" }, () => withTransaction(pool, work));

const trashEvent = async (client: PoolClient, itemId: string, actingUserId: string): Promise<void> => {
  await itemDeleteWithClient(client, await eventsDatabaseId(client), itemId, {
    queueAffinity: createActionQueueAffinity(),
    actingUserId,
    writer: USER_WRITER,
  });
};

/** Links a new file to the member's own Event; answers the edge. */
const linkFile = (person: Person, eventItemId: string) =>
  inTenant(person.tenantId, async (client) => {
    const files = await getDatabaseByModuleId(client, FILES_MODULE_ID);
    const property = await getPropertyByKey(client, await eventsDatabaseId(client), "files");
    if (files === null || property === null) throw new Error("no files relation");
    const file = await createItemWithClient(client, { databaseId: files.id, properties: { name: "Menu" } });
    const edge = { relationPropertyId: property.id, callerItemId: eventItemId, targetItemId: file.id };
    await createRelationWithClient(client, edge);
    return edge;
  });

/** Moves the member's own Event to another calendar of the account, as they do in the app; its push is queued. */
async function moveToCalendar(person: Person, eventItemId: string, remoteId: string): Promise<void> {
  const [work, target] = [await calendarIdOf(person), await calendarIdOf(person, remoteId)];
  await inTenant(person.tenantId, async (client) => {
    const property = await getPropertyByKey(client, await eventsDatabaseId(client), "calendar");
    if (property === null) throw new Error("no calendar relation");
    const edge = { relationPropertyId: property.id, callerItemId: eventItemId };
    await deleteRelationWithClient(client, { ...edge, targetItemId: work }, undefined, USER_WRITER);
    await createRelationWithClient(client, { ...edge, targetItemId: target }, undefined, USER_WRITER);
  });
}

/** Gives the account a second writable calendar. */
async function addCalendar(person: Person, remoteId: string): Promise<void> {
  person.fake.addCalendar({ remoteId, url: null, name: remoteId, color: null, readOnly: false, ctag: null });
  await pass(person);
}

const alreadyInSpace = { status: 409, code: "event_not_attachable", details: { reason: "alreadyInSpace" } };

describe("an event two members attach", () => {
  /** Both have the lunch, `b` as `lunch-b`, and no job ran. */
  async function worldWithBothCopies(): Promise<World> {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    return world;
  }

  async function expectOneEvent(world: World, eventId: string): Promise<void> {
    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active", writable: true },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(world.b.fake.writes).toEqual([]);
  }

  it("is refused to the second as already in the space, and the queued job binds their copy to it", async () => {
    const world = await worldWithBothCopies();
    const eventId = await attach(world);
    await admin.query("DELETE FROM graphile_worker._private_jobs");

    await expect(attachAs(world, world.b, "lunch-b")).rejects.toMatchObject(alreadyInSpace);

    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    await runQueue(world);
    await expectOneEvent(world, eventId);
  });

  it("is refused to the second as already in the space also when the job cannot be queued", async () => {
    const world = await worldWithBothCopies();
    const eventId = await attach(world);
    await admin.query("DELETE FROM graphile_worker._private_jobs");
    mocks.failMemberPairing = true;

    await expect(attachAs(world, world.b, "lunch-b")).rejects.toMatchObject(alreadyInSpace);

    expect(mocks.failMemberPairing).toBe(false);
    expect(await pairingJobs()).toEqual([]);
    expect(await attachedEventIds(world)).toEqual([eventId]);
  });

  it("is attached once when both attach at the same time", async () => {
    const world = await worldWithBothCopies();
    const held = await holdTransaction(
      (fn) => runInTenant(world.space, fn),
      pool,
      (client) =>
        client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `space-event-uid:${world.space}:${UID}`,
        ]),
    );
    const first = outcomeOf(attach(world));
    let second: Promise<unknown>;
    try {
      const firstPid = await waitForBackendBlockedBy(admin, held.pid);
      second = outcomeOf(attachAs(world, world.b, "lunch-b"));
      await waitForBackendBlockedBy(admin, held.pid, { excluding: [firstPid] });
    } finally {
      held.release();
    }
    await held.done;

    expect(await first).toBe("committed");
    expect(await second).toMatchObject(alreadyInSpace);
    await runQueue(world);
    const [eventId] = await attachedEventIds(world);
    await expectOneEvent(world, eventId ?? "");
  });

  it("is refused for a copy that stayed personal for a file, once the file is unlinked", async () => {
    const world = await worldWithBothCopies();
    const edge = await linkFile(world.b, await personalEventId(world.b, "lunch-b"));
    const eventId = await attach(world);
    await runQueue(world);
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    await inTenant(world.b.tenantId, (client) => deleteRelationWithClient(client, edge));

    await expect(attachAs(world, world.b, "lunch-b")).rejects.toMatchObject(alreadyInSpace);

    await runQueue(world);
    await expectOneEvent(world, eventId);
  });

  it("is refused to the second while the job pairs their copy", async () => {
    const world = await worldWithBothCopies();
    const eventId = await attach(world);
    const copyId = await personalEventId(world.b, "lunch-b");
    const held = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [copyId]),
    );
    const pairing = outcomeOf(runPairing(world, { eventId }));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      await expect(attachAs(world, world.b, "lunch-b")).rejects.toMatchObject(alreadyInSpace);
    } finally {
      held.release();
    }
    await held.done;

    expect(await pairing).toBe("committed");
    await runQueue(world);
    await expectOneEvent(world, eventId);
  });

  it.each([
    {
      what: "a trashed Event",
      occupy: async (world: World) => {
        const eventId = await attach(world);
        await as(world, world.a, (client) => trashEvent(client, eventId, world.a.userId));
      },
    },
    {
      what: "a cancelled Event",
      occupy: async (world: World) => {
        const eventId = await attach(world);
        world.a.fake.deleteEvent("work", "lunch");
        await passUntilDecided(world.a);
        expect((await spaceItem(world, eventId)).properties.cancelled).toBe(true);
      },
    },
    {
      what: "the Event of another space",
      occupy: async (world: World) => {
        const other = await createSpace(pool, { ownerUserId: world.owner.userId, name: "Work" });
        await runAsSystem("test", () =>
          withTransaction(pool, (client) => activateMembership(client, other, world.a.userId, "editor")),
        );
        await attach({ ...world, space: other });
      },
    },
  ])("is attached by the second when only $what has its UID", async ({ occupy }) => {
    const world = await worldWithBothCopies();
    await occupy(world);

    const eventId = await attachAs(world, world.b, "lunch-b");

    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "b", role: "sourceOfTruth" }]);
    expect(await boundRows(world.b)).toEqual([{ remote_id: "lunch-b", space_event_id: eventId }]);
  });
});

describe("an attach the member's request did not finish", () => {
  async function pushRecords(world: World): Promise<number> {
    return count("SELECT count(*)::int AS n FROM bound_event_push_state WHERE tenant_id = $1 AND status <> 'none'", [
      world.space,
    ]);
  }

  it.each([{ privateDetails: false }, { privateDetails: true }])(
    "is finished by the queued job alone, with privateDetails $privateDetails, and pairs the other members' copies",
    async ({ privateDetails }) => {
      const note = "Access code 4711";
      const event = lunch("lunch");
      const world = await newWorld({ aEvents: [{ ...event, fields: { ...event.fields, description: note } }] });
      world.b.fake.putEvent("work", lunch("lunch-b"));
      await pass(world.b);
      const eventId = await unfinishedAttach(world, privateDetails);
      expect(await boundRows(world.a)).toEqual([]);

      await runQueue(world);

      expect(await attachedEventIds(world)).toEqual([eventId]);
      expect(await activeBindingsOf(world, eventId)).toEqual([
        { who: "a", role: "sourceOfTruth" },
        { who: "b", role: "observer" },
      ]);
      expect(await boundRows(world.a)).toEqual([{ remote_id: "lunch", space_event_id: eventId }]);
      expect(await personalEventCount(world.a, "Lunch")).toBe(0);
      expect((await spaceItem(world, eventId)).properties.description ?? null).toBe(privateDetails ? null : note);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM space_event_bindings
            WHERE event_id = $1 AND private_details = (CASE role WHEN 'sourceOfTruth' THEN $2::boolean ELSE true END)`,
          [eventId, privateDetails],
        ),
      ).toBe(2);
      expect(await pushRecords(world)).toBe(0);
      expect([...world.a.fake.writes, ...world.b.fake.writes]).toEqual([]);
    },
  );

  it("takes the exception the series got meanwhile into the projects of the series", async () => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    const masterId = await unfinishedAttach(world, false, "weekly");
    const projectId = await as(world, world.a, async (client) => {
      const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
      const property = await getPropertyByKey(client, await eventsDatabaseId(client), "project");
      if (projects === null || property === null) throw new Error("no project relation");
      const project = await createItemWithClient(client, { databaseId: projects.id, properties: { name: "Plan" } });
      const edge = { relationPropertyId: property.id, callerItemId: masterId, targetItemId: project.id };
      await createRelationWithClient(client, edge);
      return project.id;
    });
    world.a.fake.putEvent("work", exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09"));
    await pass(world.a);

    await runQueue(world);

    expect(
      await count(
        `SELECT count(*)::int AS n FROM items i JOIN item_relations r ON i.id IN (r.item_a, r.item_b)
          WHERE i.tenant_id = $1 AND i.properties->>'seriesId' = $2 AND $3 IN (r.item_a, r.item_b)`,
        [world.space, masterId, projectId],
      ),
    ).toBe(1);
  });

  it.each([{ by: "request" }, { by: "job" }])(
    "keeps a day in the space whose exception the provider set back meanwhile, finished by the $by",
    async ({ by }) => {
      const remote = [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")];
      const world = await newWorld({
        aEvents: remote.map((event, n) => ({ ...event, fields: { ...event.fields, alertMinutes: n === 0 ? 15 : 5 } })),
      });
      const masterId = await unfinishedAttach(world, false, "weekly");
      world.a.fake.deleteEvent("work", "weekly-1");
      await pass(world.a);

      if (by === "request") expect(await attach(world, "weekly")).toBe(masterId);
      else await runQueue(world);

      const { rows } = await admin.query(
        `SELECT i.deleted_at IS NOT NULL AS deleted, i.properties,
                (SELECT m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
                  WHERE m.item_id = i.id AND m.user_id = $3 AND p.key = 'alertMinutes') AS alert
           FROM items i WHERE i.tenant_id = $1 AND i.properties->>'seriesId' = $2`,
        [world.space, masterId, world.a.userId],
      );
      const [day, ...others] = z.array(spaceItemRow.extend({ alert: z.number().nullable() })).parse(rows);
      expect(others).toEqual([]);
      expect(day).toMatchObject({
        deleted: false,
        alert: 15,
        properties: { name: "Weekly", date: "2026-12-09", timeFrom: "09:00", occurrenceDate: "2026-12-09" },
      });
      expect(day?.properties.recurrenceId ?? null).toBeNull();
      expect(await boundRows(world.a)).toEqual([{ remote_id: "weekly", space_event_id: masterId }]);
      expect(await personalEventCount(world.a, "Weekly")).toBe(0);
    },
  );

  it("gives an exception set back and changed again meanwhile what the provider has, and no note of the first one", async () => {
    const day = (description: string) => {
      const event = exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09");
      return { ...event, etag: `"${description}"`, fields: { ...event.fields, description } };
    };
    const world = await newWorld({ aEvents: [weekly("weekly"), day("Bring the first slides")] });
    const masterId = await unfinishedAttach(world, true, "weekly");
    const read = async () => {
      const { rows } = await admin.query(
        `SELECT i.deleted_at IS NOT NULL AS deleted, i.properties,
                (SELECT m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
                  WHERE m.item_id = i.id AND m.user_id = $3 AND p.key = 'privateNote') AS note
           FROM items i WHERE i.tenant_id = $1 AND i.properties->>'seriesId' = $2`,
        [world.space, masterId, world.a.userId],
      );
      return z.array(spaceItemRow.extend({ note: z.string().nullable() })).parse(rows);
    };
    expect((await read()).map((row) => row.note)).toEqual(["Bring the first slides"]);
    world.a.fake.deleteEvent("work", "weekly-1");
    await pass(world.a);
    expect(await unfinishedAttach(world, true, "weekly")).toBe(masterId);
    expect(await read()).toMatchObject([{ note: null, properties: { occurrenceDate: "2026-12-09" } }]);
    world.a.fake.putEvent("work", day("Bring the second slides"));
    await pass(world.a);

    expect(await attachAs(world, world.a, "weekly", true)).toBe(masterId);

    const [changed, ...others] = await read();
    expect(others).toEqual([]);
    expect(changed).toMatchObject({
      deleted: false,
      note: "Bring the second slides",
      properties: { name: "Weekly (moved)", recurrenceId: "2026-12-09T09:00" },
    });
    expect(changed?.properties.occurrenceDate ?? null).toBeNull();
  });

  it("is bound to the calendar the member moved the event to before they repeated it", async () => {
    const world = await newWorld();
    await addCalendar(world.a, "other");
    const eventId = await unfinishedAttach(world, true);
    await moveToCalendar(world.a, await personalEventId(world.a, "lunch"), "other");
    await admin.query("DELETE FROM graphile_worker._private_jobs WHERE payload->>'tenantId' = $1", [world.space]);
    await runQueue(world);
    const [moved, ...others] = world.a.fake.events("other");
    if (moved === undefined) throw new Error("the event was not moved");
    expect(others).toEqual([]);

    expect(await attachAs(world, world.a, moved.remoteId, true)).toBe(eventId);

    const { rows } = await admin.query(
      `SELECT calendar_item_id AS id, state, private_details FROM space_event_bindings
        WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id`,
      [world.space, eventId],
    );
    const binding = z.object({ id: z.uuid(), state: z.string(), private_details: z.boolean() });
    expect(z.array(binding).parse(rows)).toEqual([
      { id: await calendarIdOf(world.a), state: "ended", private_details: true },
      { id: await calendarIdOf(world.a, "other"), state: "active", private_details: true },
    ]);
    expect(await boundRows(world.a)).toEqual([{ remote_id: moved.remoteId, space_event_id: eventId }]);
  });

  /** `b`'s copy is an observer's, and the source of truth once `a` lost the right to write for a while. */
  async function takenOverByB(world: World): Promise<string> {
    world.b.fake.putEvent("work", lunch("lunch-b"));
    const eventId = await unfinishedAttach(world);
    await pass(world.b);
    await setRole(world, world.a, "viewer");
    // The job's first step alone: the job pairs `a`'s copy too, which these repeats come before.
    await takeOverSpaceEventSource(pool, world.space, eventId);
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "b", role: "sourceOfTruth" }]);
    await setRole(world, world.a, "editor");
    return eventId;
  }

  it("is refused on the repeat when another member's calendar took over, and the job binds the copy to it", async () => {
    const world = await newWorld();
    const eventId = await takenOverByB(world);

    await expect(attach(world)).rejects.toMatchObject(alreadyInSpace);

    await runQueue(world);
    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect(await activeBindingsOf(world, eventId)).toEqual([
      { who: "b", role: "sourceOfTruth" },
      { who: "a", role: "observer" },
    ]);
    expect(await personalEventCount(world.a, "Lunch")).toBe(0);
  });

  it("makes a new Event on the repeat, and hides the details of the first one, when that was cancelled", async () => {
    const event = lunch("lunch");
    const details = { description: "Access code 4711", url: "https://example.test/call" };
    const world = await newWorld({ aEvents: [{ ...event, fields: { ...event.fields, ...details } }] });
    const cancelledId = await takenOverByB(world);
    world.b.fake.deleteEvent("work", "lunch-b");
    await passUntilDecided(world.b);
    expect((await spaceItem(world, cancelledId)).properties).toMatchObject({ cancelled: true, ...details });

    const eventId = await attachAs(world, world.a, "lunch", true);

    expect(eventId).not.toBe(cancelledId);
    const cancelled = await spaceItem(world, cancelledId);
    expect(cancelled.deleted).toBe(true);
    expect([cancelled.properties.description ?? null, cancelled.properties.url ?? null]).toEqual([null, null]);
    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect((await spaceItem(world, eventId)).properties.cancelled ?? null).toBeNull();
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
  });

  const series = [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")];

  it("makes the series anew on the repeat, with its exception, when the first one was trashed meanwhile", async () => {
    const world = await newWorld({ aEvents: series });
    const trashedId = await unfinishedAttach(world, false, "weekly");
    await as(world, world.a, (client) => trashEvent(client, trashedId, world.a.userId));

    const eventId = await attach(world, "weekly");

    expect(eventId).not.toBe(trashedId);
    const { rows } = await admin.query(
      `SELECT properties->>'seriesId' AS id FROM items
        WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'recurrenceId' = '2026-12-09T09:00'`,
      [world.space],
    );
    expect(z.array(idRow).parse(rows)).toEqual([{ id: eventId }]);
    expect((await boundRows(world.a)).map((row) => row.remote_id)).toEqual(["weekly", "weekly-1"]);
    await runQueue(world);
    expect(await activeBindingsOf(world, trashedId)).toEqual([]);
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    expect(world.a.fake.writes).toEqual([]);
  });

  describe("and whose event cannot be attached any more", () => {
    const changes = [
      {
        what: "is deleted",
        answer: { status: 404 },
        change: async (world: World) => {
          const id = await personalEventId(world.a, "weekly");
          await inTenant(world.a.tenantId, (client) => trashEvent(client, id, world.a.userId));
        },
      },
      {
        what: "has an exception with a file",
        answer: { status: 409, code: "event_not_attachable", details: { reason: "linkedContent" } },
        change: async (world: World) => {
          await linkFile(world.a, await personalEventId(world.a, "weekly-1"));
        },
      },
      {
        what: "gets a guest",
        answer: { status: 409, code: "conflict" },
        change: async (world: World) => inviteToOwnEvent(world.a, await personalEventId(world.a, "weekly")),
      },
    ];

    async function expectUndone(world: World): Promise<void> {
      expect(
        await count(
          `SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND deleted_at IS NULL
              AND properties->>'icalUid' = $2`,
          [world.space, WEEKLY_UID],
        ),
      ).toBe(0);
      expect(
        await count(
          `SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND deleted_at IS NOT NULL
              AND properties->>'icalUid' = $2`,
          [world.space, WEEKLY_UID],
        ),
      ).toBe(2);
      expect(
        await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE tenant_id = $1 AND state = 'active'", [
          world.space,
        ]),
      ).toBe(0);
      expect(await boundRows(world.a)).toEqual([]);
      expect(await pushRecords(world)).toBe(0);
    }

    it.each(changes)("is undone by the request when it $what between the transactions", async ({ change, answer }) => {
      const world = await newWorld({ aEvents: series });
      betweenTheTransactions(() => change(world));

      await expect(attach(world, "weekly")).rejects.toMatchObject(answer);

      await expectUndone(world);
      await runPairing(world, { userId: world.b.userId });
      await expectUndone(world);
    });

    it.each(changes)("is undone by the job when it $what after the request died", async ({ change }) => {
      const world = await newWorld({ aEvents: series });
      const eventId = await unfinishedAttach(world, false, "weekly");
      await change(world);

      await runPairing(world, { eventId });

      await expectUndone(world);
    });

    it("leaves nothing of the details in the space when a private repeat is refused for its page", async () => {
      const event = lunch("lunch");
      const details = { description: "Access code 4711", url: "https://example.test/call" };
      const world = await newWorld({ aEvents: [{ ...event, fields: { ...event.fields, ...details } }] });
      const eventId = await unfinishedAttach(world);
      expect((await spaceItem(world, eventId)).properties).toMatchObject(details);
      const itemId = await personalEventId(world.a, "lunch");
      await runInTenant(world.a.tenantId, () => writePageTextBlocks(pool, itemId, ["Ask about the budget"]));

      await expect(attachAs(world, world.a, "lunch", true)).rejects.toMatchObject({
        details: { reason: "linkedContent" },
      });

      const left = await spaceItem(world, eventId);
      expect(left.deleted).toBe(true);
      expect([left.properties.description ?? null, left.properties.url ?? null]).toEqual([null, null]);
      expect(await activeBindingsOf(world, eventId)).toEqual([]);
      expect(await personalEventCount(world.a, "Lunch")).toBe(1);
    });

    it.each([{ first: "undo" }, { first: "leave" }] as const)(
      "is settled without a deadlock when the member leaves and the $first starts first",
      async ({ first }) => {
        const world = await newWorld({ aEvents: series });
        world.b.fake.putEvent("work", weekly("weekly-b"));
        const eventId = await unfinishedAttach(world, false, "weekly");
        await pass(world.b);
        // The observer's id sorts before the source's.
        const { rows } = await admin.query(
          `UPDATE space_event_bindings SET id = ('00000000' || substr(id::text, 9))::uuid
            WHERE event_id = $1 AND user_id = $2 RETURNING id`,
          [eventId, world.b.userId],
        );
        const observerId = idRow.parse(rows[0]).id;
        const itemId = await personalEventId(world.a, "weekly");
        await inTenant(world.a.tenantId, (client) => trashEvent(client, itemId, world.a.userId));
        const undo = () => runPairing(world, { eventId });
        const leave = () => runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
        const held = await holdTransaction(
          (fn) => runInTenant(world.space, fn),
          pool,
          // The row each starter waits at: the undo takes every binding, the leave only the source's.
          (client) =>
            client.query(
              first === "undo"
                ? "SELECT 1 FROM space_event_bindings WHERE id = $1 FOR UPDATE"
                : "SELECT 1 FROM space_event_bindings WHERE event_id = $1 AND role = 'sourceOfTruth' FOR UPDATE",
              [first === "undo" ? observerId : eventId],
            ),
        );

        const starter = outcomeOf(first === "undo" ? undo() : leave());
        let follower: Promise<unknown>;
        try {
          const starterPid = await waitForBackendBlockedBy(admin, held.pid);
          follower = outcomeOf(first === "undo" ? leave() : undo());
          await waitForBackendBlockedBy(admin, starterPid);
        } finally {
          held.release();
        }
        await held.done;

        expect([await starter, await follower]).toEqual(["committed", "committed"]);
        await runQueuedPairingJobs(admin, pool, world.space);
        // The undo ends what it meets; a leave before it hands the Event to the observer by the job it queued.
        expect(await activeBindingsOf(world, eventId)).toEqual(
          first === "undo" ? [] : [{ who: "b", role: "sourceOfTruth" }],
        );
        expect((await spaceItem(world, eventId)).deleted).toBe(first === "undo");
      },
    );
  });

  it("ends in a conflict, undone, when the event changes in every attempt", async () => {
    const world = await newWorld();
    const itemId = await personalEventId(world.a, "lunch");
    let edits = 0;
    const editAgain = async (): Promise<void> => {
      edits += 1;
      await editPersonalEvent(world.a, itemId, { place: `Room ${edits}` });
      betweenTheTransactions(editAgain);
    };
    betweenTheTransactions(editAgain);

    await expect(attach(world)).rejects.toMatchObject({ status: 409, code: "conflict" });

    expect(edits).toBe(3);
    expect(await attachedEventIds(world)).toEqual([]);
    expect(await personalEventCount(world.a, "Lunch")).toBe(1);
    expect(await storedStateCount(world.a, "lunch")).toBe(1);
  });

  it("answers 404 and leaves the first space its Event when another space took the event", async () => {
    const world = await newWorld();
    const other = await createSpace(pool, { ownerUserId: world.owner.userId, name: "Work" });
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, other, world.a.userId, "editor")),
    );
    const eventId = await unfinishedAttach(world);
    const itemId = await personalEventId(world.a, "lunch");
    await attach({ ...world, space: other });

    await expect(
      attachEventToSpace(pool, {
        userId: world.a.userId,
        eventId: itemId,
        spaceId: world.space,
        projectId: null,
        privateDetails: false,
      }),
    ).rejects.toMatchObject({ status: 404 });

    expect((await spaceItem(world, eventId)).deleted).toBe(false);
    expect(await activeBindingsOf(world, eventId)).toEqual([]);
    expect(await boundRows(world.a)).toHaveLength(1);
  });
});

describe("an attach whose event or space Event changes between its transactions", () => {
  it("takes an edit whose push still waits, and the provider gets it from the bound push", async () => {
    const world = await newWorld();
    const itemId = await personalEventId(world.a, "lunch");
    betweenTheTransactions(() => editPersonalEvent(world.a, itemId, { name: "Late lunch" }));

    const eventId = await attach(world);

    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect((await spaceItem(world, eventId)).properties.name).toBe("Late lunch");
    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active", writable: true },
    ]);
    expect(await boundRows(world.a)).toEqual([{ remote_id: "lunch", space_event_id: eventId }]);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [itemId])).toBe(0);
    expect(world.a.fake.event("work", "lunch").fields.name).toBe("Lunch");

    await runQueue(world);

    expect(world.a.fake.event("work", "lunch").fields).toMatchObject({ name: "Late lunch", timeFrom: "12:00" });
    expect(world.a.fake.writes.map((write) => write.kind)).toEqual(["put"]);
  });

  it("hands no edit that waits to the calendar of a member who became the source", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const itemId = await personalEventId(world.a, "lunch");
    const eventId = await unfinishedAttach(world);
    await runPairing(world, { userId: world.b.userId });
    await editPersonalEvent(world.a, itemId, { name: "Late lunch" });
    let handedOver = false;
    mocks.atSourceShareLock = AsyncResource.bind(async () => {
      await setRole(world, world.a, "viewer");
      handedOver = true;
    });

    expect(await attach(world)).toBe(eventId);

    expect(handedOver).toBe(true);
    expect(
      await count("SELECT count(*)::int AS n FROM bound_event_push_state WHERE tenant_id = $1 AND status <> 'none'", [
        world.space,
      ]),
    ).toBe(0);
    await runQueue(world);
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "b", role: "sourceOfTruth" }]);
    expect(world.b.fake.writes).toEqual([]);
  });

  it.each([
    { what: "becomes a viewer", end: (world: World) => setRole(world, world.a, "viewer"), answer: { status: 403 } },
    {
      what: "leaves the space",
      end: async (world: World) => {
        await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
        await runQueuedPairingJobs(admin, pool, world.space);
      },
      answer: { status: 404 },
    },
  ])("is refused and leaves the space Event when the member $what", async ({ end, answer }) => {
    const world = await newWorld();
    betweenTheTransactions(() => end(world));

    await expect(attach(world)).rejects.toMatchObject(answer);

    const [eventId, ...others] = await attachedEventIds(world);
    if (eventId === undefined) throw new Error("the space Event is gone");
    expect(others).toEqual([]);
    expect(await activeBindingsOf(world, eventId)).toEqual([]);
    expect(await boundRows(world.a)).toEqual([]);
    expect(await personalEventCount(world.a, "Lunch")).toBe(1);
  });

  it("is undone when the member moves the event to another calendar, and the move reaches the provider", async () => {
    const world = await newWorld();
    await addCalendar(world.a, "other");
    const itemId = await personalEventId(world.a, "lunch");
    betweenTheTransactions(() => moveToCalendar(world.a, itemId, "other"));

    await expect(attach(world)).rejects.toMatchObject({ details: { reason: "notAccountCalendar" } });

    expect(await attachedEventIds(world)).toEqual([]);
    expect(await personalEventCount(world.a, "Lunch")).toBe(1);
    await runQueue(world);
    expect(world.a.fake.events("work")).toEqual([]);
    expect(world.a.fake.events("other").map((event) => event.fields.name)).toEqual(["Lunch"]);
  });

  it("binds the calendar the provider has moved the event to meanwhile", async () => {
    const world = await newWorld();
    await addCalendar(world.a, "other");
    const itemId = await personalEventId(world.a, "lunch");
    betweenTheTransactions(async () => {
      await moveToCalendar(world.a, itemId, "other");
      await runInTenant(world.a.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId: itemId }, { adapters: world.a.fake.registry() }),
      );
    });

    const eventId = await attach(world);

    const { rows } = await admin.query(
      `SELECT b.calendar_item_id AS binding, s.calendar_item_id AS state FROM space_event_bindings b
         JOIN bound_event_remote_state s ON s.space_event_id = b.event_id AND s.tenant_id = $2
        WHERE b.event_id = $1 AND b.state = 'active'`,
      [eventId, world.a.tenantId],
    );
    const other = await calendarIdOf(world.a, "other");
    expect(z.array(z.object({ binding: z.uuid(), state: z.uuid() })).parse(rows)).toEqual([
      { binding: other, state: other },
    ]);
  });

  const changeByB = (world: World, eventId: string) =>
    as(world, world.b, (client) => updateEvent(client, eventId, { place: "Canteen" }, world.b.userId));

  async function expectAttachedWithBsChange(world: World, eventId: string): Promise<void> {
    expect(await attachedEventIds(world)).toEqual([eventId]);
    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active", writable: true },
    ]);
    expect((await spaceItem(world, eventId)).properties.place).toBe("Canteen");
    expect(await boundRows(world.a)).toEqual([{ remote_id: "lunch", space_event_id: eventId }]);
  }

  it("succeeds when the job finished it, and keeps what another member changed after that", async () => {
    const world = await newWorld();
    await letOthersWrite(world);
    let changed = "";
    betweenTheTransactions(async () => {
      [changed = ""] = await attachedEventIds(world);
      await runPairing(world, { eventId: changed });
      expect(await boundRows(world.a)).toHaveLength(1);
      await changeByB(world, changed);
    });

    expect(await attach(world)).toBe(changed);

    await expectAttachedWithBsChange(world, changed);
  });

  it("is not undone by a job that looked for the bound state before the move and read its plan after it", async () => {
    const world = await newWorld();
    await letOthersWrite(world);
    const calendarItemId = await calendarIdOf(world.a);
    const held = await holdTransaction(
      (fn) => runInTenant(world.a.tenantId, fn),
      pool,
      (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [calendarItemId]),
    );
    const request = attach(world);
    let eventId = "";
    let moved = false;
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      [eventId = ""] = await attachedEventIds(world);
      mocks.afterStateLook = AsyncResource.bind(async () => {
        held.release();
        expect(await request).toBe(eventId);
        await changeByB(world, eventId);
        moved = true;
      });

      await runPairing(world, { eventId });
    } finally {
      held.release();
    }
    await held.done;

    expect(moved).toBe(true);
    await expectAttachedWithBsChange(world, eventId);
  });

  it.each([
    { what: "ends", from: "2026-12-16", trashed: false },
    { what: "deletes", from: "2026-12-02", trashed: true },
  ])("binds the series only after another member who $what it has finished", async ({ from, trashed }) => {
    const world = await newWorld();
    const created = await inTenant(world.a.tenantId, async (client) =>
      createEventInCalendar(
        client,
        {
          properties: {
            name: "Swim",
            date: "2026-12-02",
            timeFrom: "18:00",
            timeTo: "19:00",
            recurrence: { kind: "weekdays", days: ["wed"] },
          },
        },
        await calendarIdOf(world.a),
        { writer: USER_WRITER, actingUserId: world.a.userId },
      ),
    );
    await runQueue(world);
    const [remote] = world.a.fake.events("work").filter((event) => event.fields.name === "Swim");
    if (remote === undefined) throw new Error("the series was not pushed");
    const firstId = await unfinishedAttach(world, false, remote.remoteId);
    // Ends the binding, so the series is the space's own until the repeat.
    await setRole(world, world.a, "viewer");
    await setRole(world, world.a, "editor");
    const held = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.b.userId, role: "editor" }, fn),
      pool,
      (client) => endEventSeries(client, { seriesId: firstId, from, userId: world.b.userId }),
    );

    const repeated = attach(world, remote.remoteId);
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      expect(await activeBindingsOf(world, firstId)).toEqual([]);
    } finally {
      held.release();
    }
    await held.done;

    const eventId = await repeated;
    expect(eventId === firstId).toBe(!trashed);
    expect((await spaceItem(world, firstId)).deleted).toBe(trashed);
    expect((await spaceItem(world, eventId)).properties.recurrenceEnd ?? null).toBeNull();
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [created.id])).toBe(0);
    // The binding is there for whoever changes the series next.
    await expect(
      as(world, world.b, (client) => endEventSeries(client, { seriesId: eventId, from, userId: world.b.userId })),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("a bound Event that lost its bound state", () => {
  it("stays live without its source, and an observer takes over, when it was restored while its deletion ran", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    const eventId = await attach(world);
    await runQueue(world);
    await as(world, world.a, (client) => trashEvent(client, eventId, world.a.userId));
    const restore = AsyncResource.bind(() =>
      as(world, world.a, async (client) => {
        const affinity = createActionQueueAffinity();
        const databaseId = await eventsDatabaseId(client);
        await restoreItemWithClient(client, databaseId, eventId, affinity, world.a.userId, USER_WRITER);
      }),
    );
    const provider = world.a.fake.adapter();
    const restoring: CalendarSyncAdapter = {
      ...provider,
      deleteEvent: async (...args) => {
        await provider.deleteEvent(...args);
        await restore();
      },
    };
    await runInTenant(world.space, () =>
      handleCalendarBoundEventPushTask(
        pool,
        { eventItemId: eventId },
        { adapters: { imap: () => restoring, gmail_api: () => restoring, graph_api: () => restoring } },
      ),
    );
    await pass(world.b);
    expect(await boundRows(world.a)).toEqual([]);
    expect(await activeBindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer" },
    ]);

    await runPairing(world, { eventId });

    expect((await spaceItem(world, eventId)).deleted).toBe(false);
    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "b", role: "sourceOfTruth" }]);
  });
});

describe("the UID of an event that is attached before a sync read it back", () => {
  const standup = { name: "Standup", date: "2026-12-29", timeFrom: "09:00", timeTo: "09:30" };

  /** `b`'s copy pairs, and so does `a`'s own after they became a viewer. */
  async function expectPairsByUid(world: World, eventId: string, uid: string): Promise<void> {
    expect((await spaceItem(world, eventId)).properties.icalUid).toBe(uid);
    world.b.fake.putEvent("work", remoteEvent("standup-b", standup, { icalUid: uid }));
    await pass(world.b);
    expect(await activeBindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer" },
    ]);
    expect(await personalEventCount(world.b, "Standup")).toBe(0);

    await setRole(world, world.a, "viewer");
    await pass(world.a);
    expect(await activeBindingsOf(world, eventId)).toEqual([
      { who: "b", role: "sourceOfTruth" },
      { who: "a", role: "observer" },
    ]);
    expect(await personalEventCount(world.a, "Standup")).toBe(0);
  }

  it("is the one its provider assigned", async () => {
    const world = await newWorld();
    const uid = `040000008200E00074C5B7101A82E008-${randomUUID()}`;
    world.a.fake.assignIcalUid = () => uid;
    const { id } = await inTenant(world.a.tenantId, async (client) =>
      createEventInCalendar(client, { properties: standup }, await calendarIdOf(world.a), {
        writer: USER_WRITER,
        actingUserId: world.a.userId,
      }),
    );
    await runQueue(world);
    const { eventId } = await attachEventToSpace(pool, {
      userId: world.a.userId,
      eventId: id,
      spaceId: world.space,
      projectId: null,
      privateDetails: false,
    });

    await expectPairsByUid(world, eventId, uid);
  });

  it("stays the provider's when the event moved to another calendar of the account", async () => {
    const uid = `${randomUUID()}@caldav.example`;
    const world = await newWorld({ aEvents: [remoteEvent(uid, standup, { icalUid: uid })] });
    await addCalendar(world.a, "other");
    const itemId = await personalEventId(world.a, uid);
    await moveToCalendar(world.a, itemId, "other");
    await runQueue(world);
    expect(world.a.fake.events("other").map((event) => event.icalUid)).toEqual([uid]);

    await expectPairsByUid(world, await attach(world, uid), uid);
  });
});

describe("attaching a meeting the account only attends", () => {
  const selfByAddress = { email: "me@example.test", name: null, role: null, status: "ACCEPTED" };

  it.each([
    { what: "already accepted", event: { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "accepted" } },
    { what: "answered with maybe", event: { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "tentative" } },
    { what: "already declined", event: { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "declined" } },
    { what: "listing its address", event: { organizer: ORGANIZER, attendees: [ORGANIZER, selfByAddress] } },
  ])("is refused as an invitation when it is $what, and changes nothing", async ({ event }) => {
    const world = await newWorld({ aEvents: [lunch("lunch", event)] });
    expect(await invitationCount(world.a)).toBe(0);

    await expect(attach(world)).rejects.toMatchObject({
      status: 409,
      code: "event_not_attachable",
      details: { reason: "invitation" },
    });

    expect(await attachedEventIds(world)).toEqual([]);
    expect(await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE tenant_id = $1", [world.space])).toBe(
      0,
    );
    expect(await storedStateCount(world.a, "lunch")).toBe(1);
  });

  it.each([
    { what: "an exception", idOf: (_masterId: string, exceptionId: string) => exceptionId },
    { what: "an occurrence", idOf: (masterId: string) => formatOccurrenceId(masterId, "2026-12-16") },
  ])("is refused by the id of $what of its series", async ({ idOf }) => {
    const attended = { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "accepted" };
    const world = await newWorld({
      aEvents: [
        { ...weekly("weekly"), ...attended },
        { ...exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09"), ...attended },
      ],
    });

    const eventId = idOf(await personalEventId(world.a, "weekly"), await personalEventId(world.a, "weekly-1"));

    await expect(
      attachEventToSpace(pool, {
        userId: world.a.userId,
        eventId,
        spaceId: world.space,
        projectId: null,
        privateDetails: false,
      }),
    ).rejects.toMatchObject({ details: { reason: "invitation" } });

    expect(await attachedEventIds(world)).toEqual([]);
  });

  it.each([
    { what: "the account organizes", event: { organizer: selfByAddress, attendees: [selfByAddress, ORGANIZER] } },
    { what: "has no organizer", event: {} },
    { what: "someone else organizes and the account does not attend", event: { organizer: ORGANIZER, attendees: [] } },
  ])("does not keep out an event that $what", async ({ event }) => {
    const world = await newWorld({ aEvents: [lunch("lunch", event)] });

    const eventId = await attach(world);

    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    expect(await boundRows(world.a)).toEqual([{ remote_id: "lunch", space_event_id: eventId }]);
  });

  it("leaves the attendee's copy to pair as an attendee when the organizer attaches it", async () => {
    const world = await newWorld();
    world.b.fake.putEvent(
      "work",
      lunch("lunch-b", { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "accepted" }),
    );
    await pass(world.b);

    const eventId = await attach(world);

    await expect(attachAs(world, world.b, "lunch-b")).rejects.toMatchObject({ details: { reason: "invitation" } });
    await runQueue(world);
    expect(await activeBindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "attendee" },
    ]);
  });
});

describe("attaching an event whose guests are being changed", () => {
  const attachItem = (world: World, eventId: string, projectId: string | null = null) =>
    attachEventToSpace(pool, {
      userId: world.a.userId,
      eventId,
      spaceId: world.space,
      projectId,
      privateDetails: false,
    });

  /** `a`'s queued change of guests, as the worker runs it. */
  async function changeGuests(world: World): Promise<unknown> {
    const { rows } = await admin.query(
      `SELECT jobs.id::text AS id, tasks.identifier, jobs.payload FROM graphile_worker._private_jobs jobs
         JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
        WHERE tasks.identifier = $1 AND jobs.payload->>'tenantId' = $2`,
      [CORE_TASK_NAMES.CALENDAR_ATTENDEES_CHANGE, world.a.tenantId],
    );
    expect(rows).toHaveLength(1);
    const { id, payload } = queuedJobRow.parse(rows[0]);
    const answer = await runInTenant(world.a.tenantId, () =>
      handleCalendarAttendeesChangeTask(pool, payload.payload, { adapters: world.a.fake.registry() }),
    );
    const removed = await admin.query("DELETE FROM graphile_worker._private_jobs WHERE id = $1", [id]);
    requireAffectedRows(removed, "queued job removal");
    return answer;
  }

  async function expectNothingInSpace(world: World): Promise<void> {
    expect(
      await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND properties->>'name' = 'Dinner'", [
        world.space,
      ]),
    ).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE tenant_id = $1", [world.space])).toBe(
      0,
    );
  }

  it("is refused for a new event until the provider has its guest, and then succeeds", async () => {
    const world = await newWorld();
    const { a } = world;
    const calendarItemId = await calendarIdOf(a);
    const dinner = await inTenant(a.tenantId, (client) =>
      createEventInCalendar(
        client,
        { properties: { name: "Dinner", date: "2026-12-11", timeFrom: "18:00", timeTo: "19:00" } },
        calendarItemId,
        { writer: USER_WRITER, actingUserId: a.userId },
      ),
    );
    await inviteToOwnEvent(a, dinner.id);

    // The provider has not got the event itself yet, which no attach takes.
    await expect(attachItem(world, dinner.id)).rejects.toMatchObject({ details: { reason: "notAccountCalendar" } });
    await expect(changeGuests(world)).rejects.toThrow("not at the provider yet");
    await runQueue(world);
    await expect(attachItem(world, dinner.id)).rejects.toMatchObject({ status: 409, code: "conflict" });
    await expectNothingInSpace(world);

    expect(await changeGuests(world)).toEqual({ kind: "changed" });
    const { eventId } = await attachItem(world, dinner.id);

    expect(await activeBindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth" }]);
    expect(a.fake.attendeeChanges).toEqual([
      expect.objectContaining({
        change: expect.objectContaining({ add: [expect.objectContaining({ email: "guest@example.test" })] }),
      }),
    ]);
  });

  it("is refused for another reason first", async () => {
    const world = await newWorld();
    const itemId = await personalEventId(world.a, "lunch");
    await inviteToOwnEvent(world.a, itemId);

    await expect(attachItem(world, itemId, randomUUID())).rejects.toMatchObject({ code: "validation_failed" });
    await linkFile(world.a, itemId);
    await expect(attachItem(world, itemId)).rejects.toMatchObject({
      code: "event_not_attachable",
      details: { reason: "linkedContent" },
    });

    expect(await attachedEventIds(world)).toEqual([]);
  });
});
