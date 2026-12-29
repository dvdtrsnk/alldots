import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { insertActiveSpaceEventBinding } from "../calendar/calendarBindingStore.js";
import { handleCalendarMergeProposalsTask } from "../calendar/calendarMergeProposalsJob.js";
import { acceptMergeProposal } from "../calendar/eventMergeProposalAccept.js";
import { dismissMergeProposal, listMergeProposals } from "../calendar/eventMergeProposals.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { getEventRemoteState } from "../calendar/sync/calendarSyncStore.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createCalendarTimelineRouteHandler } from "../calendar/timelineRouteHandler.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership, endMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  queuedMergeProposalJobs,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
  syncAccountCalendars,
  syncedEventId,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { countBackendsWaitingForLock, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { changeSeriesDay, openSeriesDay, SERIES_DAY_STATES } from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// Merge proposals: a personal Event that looks like a space Event but has another UID gets an open proposal, which the
// member accepts (the Event is paired like a UID match) or dismisses. Found by the sync and by the pairing job.

// The days of two series are compared over a window around the server's day.
pinServerDay("2026-12-01");

const DAY = "2026-12-10";
const MERGE_NOTIFICATION = "calendar_merge_proposed";
const ORGANIZER = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };

interface Person {
  userId: string;
  tenantId: string;
  fake: FakeCalendarProvider;
  accountId: string;
}

interface World {
  a: Person;
  b: Person;
  space: string;
}

let admin: Pool;
let pool: Pool;

async function newPerson(): Promise<Person> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  return { userId: user.id, tenantId, fake, accountId: await syncAccountCalendars(pool, tenantId, user.id, fake) };
}

const meeting = (
  remoteId: string,
  fields: {
    name?: string;
    date?: string;
    timeFrom?: string | null;
    timeTo?: string | null;
    timeZone?: string;
    recurrenceRule?: string | null;
    exceptionDates?: string[];
    alertMinutes?: number;
  } = {},
  extra = {},
) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00", ...fields },
    { icalUid: `${remoteId}@provider.example`, ...extra },
  );

/** `a` has the event `lunch` in their calendar; both are editors of the space. */
async function newWorld(options: { bMember?: boolean } = {}): Promise<World> {
  const owner = await newPerson();
  const [a, b] = [await newPerson(), await newPerson()];
  const space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, a.userId, "editor");
      if (options.bMember !== false) await activateMembership(client, space, b.userId, "editor");
    }),
  );
  a.fake.putEvent("work", meeting("lunch"));
  await pass(a);
  return { a, b, space };
}

const syncPass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
const passUntilDecided = (person: Person) => runPassesUntilDecided(admin, pool, person);

const runProposalJob = (person: Person, payload: unknown) =>
  runInTenant(person.tenantId, () => handleCalendarMergeProposalsTask(pool, payload));

/** A sync pass and the proposal jobs it queued. */
async function pass(person: Person): Promise<void> {
  await syncPass(person);
  await runQueuedMergeProposalJobs(admin, pool, person.tenantId);
}

const countRow = z.object({ n: z.number() });

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

const personalEventId = (person: Person, remoteId: string) => syncedEventId(admin, person.tenantId, remoteId);

async function attach(world: World, remoteId = "lunch", privateDetails = false): Promise<string> {
  const result = await bindSyncedEvent(pool, {
    userId: world.a.userId,
    eventId: await personalEventId(world.a, remoteId),
    spaceId: world.space,
    projectId: null,
    privateDetails,
  });
  return result.eventId;
}

const proposalRow = z.object({
  id: z.uuid(),
  event_item_id: z.uuid(),
  space_tenant_id: z.uuid(),
  space_event_id: z.uuid(),
  state: z.string(),
  decided: z.boolean(),
});

async function proposalsOf(person: Person) {
  const { rows } = await admin.query(
    `SELECT id, event_item_id, space_tenant_id, space_event_id, state, decided_at IS NOT NULL AS decided
       FROM event_merge_proposals WHERE tenant_id = $1 ORDER BY created_at, id`,
    [person.tenantId],
  );
  return z.array(proposalRow).parse(rows);
}

const notificationRow = z.object({
  source_id: z.string(),
  resolved: z.boolean(),
  payload: z.record(z.string(), z.unknown()),
});

async function mergeNotificationsOf(person: Person) {
  const { rows } = await admin.query(
    `SELECT source_id, resolved_at IS NOT NULL AS resolved, payload FROM notifications
      WHERE user_id = $1 AND kind = $2 ORDER BY created_at, id`,
    [person.userId, MERGE_NOTIFICATION],
  );
  return z.array(notificationRow).parse(rows);
}

async function personalEventCount(person: Person, name: string): Promise<number> {
  return count(
    `SELECT count(*)::int AS n FROM items i JOIN databases d ON d.id = i.database_id
      WHERE i.tenant_id = $1 AND d.owner_module_id = $2 AND i.properties->>'name' = $3 AND i.deleted_at IS NULL`,
    [person.tenantId, EVENTS_MODULE_ID, name],
  );
}

const bindingRow = z.object({ user_id: z.uuid().nullable(), role: z.string(), state: z.string() });

async function bindingsOf(world: World, eventId: string) {
  const { rows } = await admin.query(
    "SELECT user_id, role, state FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id",
    [world.space, eventId],
  );
  return z
    .array(bindingRow)
    .parse(rows)
    .map((row) => ({ who: row.user_id === world.a.userId ? "a" : "b", role: row.role, state: row.state }));
}

async function boundRemoteIds(person: Person): Promise<string[]> {
  const { rows } = await admin.query("SELECT remote_id FROM bound_event_remote_state WHERE tenant_id = $1 ORDER BY 1", [
    person.tenantId,
  ]);
  return z
    .array(z.object({ remote_id: z.string() }))
    .parse(rows)
    .map((row) => row.remote_id);
}

const spaceItemRow = z.object({ deleted: z.boolean(), properties: z.record(z.string(), z.unknown()) });

async function spaceItem(eventId: string) {
  const { rows } = await admin.query("SELECT deleted_at IS NOT NULL AS deleted, properties FROM items WHERE id = $1", [
    eventId,
  ]);
  return spaceItemRow.parse(rows[0]);
}

/** A second calendar of the person's account at the provider. */
const addCalendar = (person: Person, remoteId: string) =>
  person.fake.addCalendar({
    remoteId,
    url: `/cal/${remoteId}/`,
    name: remoteId,
    color: null,
    readOnly: false,
    ctag: null,
  });

const runPairing = (world: World, payload: { eventId: string } | { userId: string }) =>
  runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, payload));

/** Raw SQL, for what only a sync writes or no writer admits. */
const setStored = (itemId: string, patch: Record<string, unknown>) =>
  admin.query("UPDATE items SET properties = properties || $2::jsonb WHERE id = $1", [itemId, JSON.stringify(patch)]);

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

afterAll(async () => {
  await pool.end();
});

describe("proposing a merge at the sync", () => {
  it("proposes the merge of an event with another UID, the same name in other case, day and start, and keeps it", async () => {
    const world = await newWorld();
    const eventId = await attach(world);

    world.b.fake.putEvent("work", meeting("forwarded", { name: "  LUNCH " }));
    await pass(world.b);

    const personalId = await personalEventId(world.b, "forwarded");
    expect(await proposalsOf(world.b)).toEqual([
      {
        id: expect.any(String),
        event_item_id: personalId,
        space_tenant_id: world.space,
        space_event_id: eventId,
        state: "open",
        decided: false,
      },
    ]);
    expect(await mergeNotificationsOf(world.b)).toEqual([
      { source_id: (await proposalsOf(world.b))[0]?.id, resolved: false, payload: { eventId: personalId } },
    ]);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1 AND deleted_at IS NULL", [personalId])).toBe(
      1,
    );
    expect(await bindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth", state: "active" }]);
    expect(await proposalsOf(world.a)).toEqual([]);
    await pass(world.b);
    expect(await proposalsOf(world.b)).toHaveLength(1);
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
  });

  it("proposes an all-day event of the same day for an all-day space event, not a timed one", async () => {
    const world = await newWorld();
    world.a.fake.putEvent("work", meeting("holiday", { name: "Holiday", timeFrom: null, timeTo: null }));
    await pass(world.a);
    const eventId = await attach(world, "holiday");

    world.b.fake.putEvent("work", meeting("holiday-b", { name: "Holiday", timeFrom: null, timeTo: null }));
    world.b.fake.putEvent("work", meeting("holiday-timed", { name: "Holiday", timeFrom: "09:00", timeTo: "10:00" }));
    await pass(world.b);

    expect(await proposalsOf(world.b)).toEqual([
      expect.objectContaining({ event_item_id: await personalEventId(world.b, "holiday-b"), space_event_id: eventId }),
    ]);
  });

  it.each([
    { what: "another start time", fields: { timeFrom: "13:00", timeTo: "14:00" } },
    { what: "another day", fields: { date: "2026-12-11" } },
    { what: "another name", fields: { name: "Lunch with Eve" } },
  ])("proposes nothing for $what", async ({ fields }) => {
    const world = await newWorld();
    await attach(world);

    world.b.fake.putEvent("work", meeting("forwarded", fields));
    await pass(world.b);

    expect(await personalEventId(world.b, "forwarded")).toEqual(expect.any(String));
    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([]);
  });

  it("proposes nothing for a cancelled space event", async () => {
    const world = await newWorld();
    await setStored(await attach(world), { cancelled: true });

    world.b.fake.putEvent("work", meeting("forwarded"));
    await pass(world.b);

    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([]);
  });

  it("proposes nothing for a space the member left", async () => {
    const world = await newWorld();
    await attach(world);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => endMembership(client, world.space, world.b.userId, "left")),
    );

    world.b.fake.putEvent("work", meeting("forwarded"));
    await pass(world.b);

    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([]);
  });

  it("pairs an event with the UID of the space event and proposes nothing for it", async () => {
    const world = await newWorld();
    const eventId = await attach(world);

    world.b.fake.putEvent("work", meeting("lunch-b", {}, { icalUid: "lunch@provider.example" }));
    await pass(world.b);

    expect((await bindingsOf(world, eventId)).map((binding) => binding.who)).toEqual(["a", "b"]);
    expect(await proposalsOf(world.b)).toEqual([]);
  });

  it("proposes a series once, not its exceptions", async () => {
    const world = await newWorld();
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
        { icalUid: `${remoteId}@provider.example` },
      );
    world.a.fake.putEvent("work", weekly("weekly"));
    await pass(world.a);
    const seriesId = await attach(world, "weekly");

    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent(
      "work",
      remoteEvent(
        "weekly-b-1",
        {
          name: "Weekly",
          date: "2026-12-09",
          timeFrom: "09:00",
          timeTo: "09:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-09T09:00",
        },
        { seriesRemoteId: "weekly-b", icalUid: "weekly-b@provider.example" },
      ),
    );
    await pass(world.b);

    expect(await proposalsOf(world.b)).toEqual([
      expect.objectContaining({ event_item_id: await personalEventId(world.b, "weekly-b"), space_event_id: seriesId }),
    ]);
  });
});

/** The source member edits the series in the app. */
const editInSpace = (world: World, eventId: string, propertiesPatch: Record<string, unknown>) =>
  runInSpace(world.space, { userId: world.a.userId, role: "editor" }, async () => {
    const events = await withTransaction(pool, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    return createChokePoint(pool).updateItem(
      { databaseId: events?.id ?? "", itemId: eventId, propertiesPatch },
      world.a.userId,
      world.a.userId,
      { writerKind: "user" },
    );
  });

/** Stored as `recurrence` in place of the provider's rule. */
const editRule = (world: World, eventId: string) =>
  editInSpace(world, eventId, { recurrence: { kind: "weekdays", days: ["mon", "thu"] } });

/** A rule of `DAY`, a Thursday. */
const WEEKLY = "FREQ=WEEKLY;BYDAY=TH";
const ONE_REPEATS = [
  { what: "a personal series and a single space event", personal: WEEKLY, space: null },
  { what: "a personal single event and a space series", personal: null, space: WEEKLY },
  {
    what: "a personal single event and a space series with a rule of the app",
    personal: null,
    space: WEEKLY,
    changeSpaceEvent: editRule,
  },
];
const TRIGGERS = [{ trigger: "sync" as const }, { trigger: "pairing job" as const }];

/**
 * `a` attached `class` and `b` has `class-b` with the same name, first day and start, each with its rule. `b`'s copy came
 * after the attach (the sync looks for a match) or before it (the pairing job does).
 */
async function worldOfClasses(input: {
  personal: string | null;
  space: string | null;
  trigger: "sync" | "pairing job";
  icalUid?: string;
  changeSpaceEvent?: (world: World, eventId: string) => Promise<unknown>;
}) {
  const world = await newWorld();
  world.a.fake.putEvent("work", meeting("class", { name: "Class", recurrenceRule: input.space }));
  await pass(world.a);
  world.b.fake.putEvent(
    "work",
    meeting(
      "class-b",
      { name: "Class", recurrenceRule: input.personal },
      input.icalUid === undefined ? {} : { icalUid: input.icalUid },
    ),
  );
  if (input.trigger === "pairing job") await pass(world.b);
  const eventId = await attach(world, "class");
  await input.changeSpaceEvent?.(world, eventId);
  if (input.trigger === "sync") await pass(world.b);
  else await runPairing(world, { eventId });
  return { world, eventId };
}

describe("look-alikes of which one or both repeat", () => {
  const cases = ONE_REPEATS.flatMap((pair) => TRIGGERS.map((trigger) => ({ ...pair, ...trigger })));

  it.each(cases)("proposes nothing for $what at the $trigger", async (input) => {
    const { world, eventId } = await worldOfClasses(input);

    expect(await personalEventCount(world.b, "Class")).toBe(1);
    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([]);
    expect((await bindingsOf(world, eventId)).map(({ who }) => who)).toEqual(["a"]);
  });

  it.each(cases)("pairs $what with one UID at the $trigger", async (input) => {
    const { world, eventId } = await worldOfClasses({ ...input, icalUid: "class@provider.example" });

    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);
    expect(await boundRemoteIds(world.b)).toEqual(["class-b"]);
    expect(await personalEventCount(world.b, "Class")).toBe(0);
    expect(await proposalsOf(world.b)).toEqual([]);
  });

  it.each(TRIGGERS)(
    "proposes at the $trigger a series with a provider's rule for a space series with a rule of the app, and accepts",
    async ({ trigger }) => {
      const { world, eventId } = await worldOfClasses({
        personal: "FREQ=WEEKLY;BYDAY=MO,TH",
        space: WEEKLY,
        trigger,
        changeSpaceEvent: editRule,
      });
      const { properties } = await spaceItem(eventId);
      expect(properties.recurrence).toEqual({ kind: "weekdays", days: ["mon", "thu"] });
      expect(properties.recurrenceRule ?? null).toBeNull();

      const [proposal, ...others] = await proposalsOf(world.b);
      expect(others).toEqual([]);
      expect(proposal).toMatchObject({
        event_item_id: await personalEventId(world.b, "class-b"),
        space_event_id: eventId,
        state: "open",
      });
      expect(await acceptMergeProposal(pool, world.b.userId, proposal?.id ?? "")).toEqual({
        spaceId: world.space,
        eventId,
      });
      expect(await boundRemoteIds(world.b)).toEqual(["class-b"]);
      expect(await personalEventCount(world.b, "Class")).toBe(0);
    },
  );
});

/** One of the two series of a pair, as it is at its member's provider, and what is changed here once it is stored. */
interface SeriesSide {
  fields?: Parameters<typeof meeting>[1];
  /** The provider's exceptions, by the day of the series each stands for. */
  exceptions?: Record<string, Parameters<typeof meeting>[1]>;
  change?: (world: World, seriesId: string) => Promise<unknown>;
}

/** The whole weekly series in the member's calendar until 2027-01-31. */
const THURSDAYS = [
  DAY,
  "2026-12-17",
  "2026-12-24",
  "2026-12-31",
  "2027-01-07",
  "2027-01-14",
  "2027-01-21",
  "2027-01-28",
];

const timelineBody = z.object({
  items: z.array(z.looseObject({ seriesId: z.string().nullish(), date: z.string().nullish() })),
});

/** The days on which the person's own calendar shows the series until 2027-01-31. */
async function shownDays(person: Person, seriesId: string): Promise<(string | null | undefined)[]> {
  const { body } = await runInTenant(
    person.tenantId,
    () =>
      createCalendarTimelineRouteHandler(pool)({
        req: { url: "/api/calendar/timeline?from=2026-12-01&to=2027-01-31" },
      }),
    person.userId,
  );
  return timelineBody
    .parse(body)
    .items.filter((entry) => entry.seriesId === seriesId)
    .map((entry) => entry.date);
}

function putSeries(person: Person, remoteId: string, { fields, exceptions = {} }: SeriesSide): void {
  person.fake.putEvent("work", meeting(remoteId, { name: "Class", recurrenceRule: WEEKLY, ...fields }));
  for (const [day, changed] of Object.entries(exceptions)) {
    const exception = meeting(
      `${remoteId}-${day}`,
      { name: "Class", date: day, ...changed },
      { seriesRemoteId: remoteId, icalUid: `${remoteId}@provider.example` },
    );
    const fieldsOfDay = { ...exception.fields, recurrenceId: `${day}T12:00` };
    person.fake.putEvent("work", { ...exception, fields: fieldsOfDay });
  }
}

/** `a` attached `class`; `b` has `class-b`, which nothing has looked at yet. Both are weekly from `DAY` by default. */
async function worldOfSeries({ personal = {}, space = {} }: { personal?: SeriesSide; space?: SeriesSide }) {
  const world = await newWorld();
  putSeries(world.a, "class", space);
  await pass(world.a);
  const eventId = await attach(world, "class");
  await space.change?.(world, eventId);
  putSeries(world.b, "class-b", personal);
  await syncPass(world.b);
  const personalId = await personalEventId(world.b, "class-b");
  await personal.change?.(world, personalId);
  return { world, eventId, personalId };
}

/** The second Thursday, which a series loses in one of the ways below. */
const LOST_DAY = "2026-12-17";
const storeDay = (world: World, side: "personal" | "space", seriesId: string, day = LOST_DAY) =>
  side === "personal"
    ? runInTenant(world.b.tenantId, () => openSeriesDay(pool, seriesId, day, world.b.userId))
    : runInSpace(world.space, { userId: world.a.userId, role: "editor" }, () =>
        openSeriesDay(pool, seriesId, day, world.a.userId),
      );
const EXCLUDED: SeriesSide = { fields: { exceptionDates: [`${LOST_DAY}T12:00`] } };
const cancelledDay = (side: "personal" | "space"): SeriesSide => ({
  change: async (world, seriesId) => setStored(await storeDay(world, side, seriesId), { cancelled: true }),
});
/** Raw SQL, as a sync leaves a day its provider cancelled: a trash in the app waits for its push, which alone refuses the accept. */
const trashedDay = (side: "personal" | "space"): SeriesSide => ({
  change: async (world, seriesId) =>
    admin.query("UPDATE items SET deleted_at = now() WHERE id = $1", [await storeDay(world, side, seriesId)]),
});
const MOVED: SeriesSide = { exceptions: { [LOST_DAY]: { date: "2026-12-18" } } };
const FIRST_MOVED_TO = (date: string): SeriesSide => ({ exceptions: { [DAY]: { date } } });
const DAILY = "FREQ=DAILY";
/** A daily series, with one day left out. */
const dailyFrom = (date: string, without?: string): SeriesSide => ({
  fields: { date, recurrenceRule: DAILY, ...(without === undefined ? {} : { exceptionDates: [`${without}T12:00`] }) },
});
const UNSUPPORTED: SeriesSide = { fields: { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH;WKST=MO" } };
const unreadableZone: SeriesSide = { change: (_world, seriesId) => setStored(seriesId, { timeZone: "Nowhere/City" }) };
const LONG_ENDED: SeriesSide = { fields: { date: "2025-01-02", recurrenceRule: "FREQ=WEEKLY;COUNT=3" } };

interface SeriesPair {
  what: string;
  personal?: SeriesSide;
  space?: SeriesSide;
}

/** The cases in which an accept would change the days of the member's weekly series. */
const LOSING_DAYS: SeriesPair[] = [
  { what: "a monthly space series", space: { fields: { recurrenceRule: "FREQ=MONTHLY" } } },
  { what: "a space series that ended", space: { fields: { recurrenceRule: "FREQ=WEEKLY;UNTIL=20261217T235959Z" } } },
  {
    what: "a space series with two excluded days",
    space: { fields: { exceptionDates: ["2026-12-17T12:00", "2026-12-24T12:00"] } },
  },
  { what: "a space series with a rule of the app on more days", space: { change: editRule } },
];

const ON_OTHER_DAYS: SeriesPair[] = [
  { what: "a personal series with an end", personal: { fields: { recurrenceRule: "FREQ=WEEKLY;UNTIL=20270107" } } },
  { what: "a personal series with a count", personal: { fields: { recurrenceRule: "FREQ=WEEKLY;COUNT=5" } } },
  { what: "a space series with a count", space: { fields: { recurrenceRule: "FREQ=WEEKLY;COUNT=5" } } },
  {
    what: "a space series with a rule and an end of the app",
    space: {
      change: (world, eventId) =>
        editInSpace(world, eventId, {
          recurrence: { kind: "weekdays", days: ["thu"] },
          recurrenceEnd: "2027-06-24",
        }),
    },
  },
  {
    what: "a space series that was split at its provider",
    space: {
      change: async ({ a }) => {
        putSeries(a, "class", { fields: { recurrenceRule: "FREQ=WEEKLY;UNTIL=20261231" } });
        putSeries(a, "class-2", { fields: { date: "2027-01-07" } });
        await pass(a);
      },
    },
  },
  { what: "a day excluded in the personal series", personal: EXCLUDED },
  { what: "a day excluded in the space series", space: EXCLUDED },
  { what: "a day cancelled in the personal series", personal: cancelledDay("personal") },
  { what: "a day cancelled in the space series", space: cancelledDay("space") },
  { what: "a day trashed in the personal series", personal: trashedDay("personal") },
  { what: "a day trashed in the space series", space: trashedDay("space") },
  { what: "a day moved in the personal series", personal: MOVED },
  { what: "a day moved in the space series", space: MOVED },
  {
    what: "a day moved onto another one in the space series and excluded in the personal one",
    personal: EXCLUDED,
    space: { exceptions: { [LOST_DAY]: { date: "2026-12-24" } } },
  },
  { what: "one rule text outside the supported subset", personal: UNSUPPORTED, space: UNSUPPORTED },
  { what: "time zones that cannot be read", personal: unreadableZone, space: unreadableZone },
  { what: "an end over a year ago of both", personal: LONG_ENDED, space: LONG_ENDED },
  {
    what: "one day's difference after the first hundred",
    personal: dailyFrom(DAY),
    space: dailyFrom(DAY, "2027-05-01"),
  },
  {
    what: "a first occurrence moved to different days before the series",
    personal: FIRST_MOVED_TO("2026-12-08"),
    space: FIRST_MOVED_TO("2026-12-07"),
  },
  { what: "a difference on the window's last day", personal: dailyFrom(DAY), space: dailyFrom(DAY, "2028-12-10") },
  {
    what: "a difference on the window's first day",
    personal: dailyFrom("2025-01-02"),
    space: dailyFrom("2025-01-02", "2025-12-01"),
  },
];

const ON_THE_SAME_DAYS: SeriesPair[] = [
  { what: "one rule" },
  {
    what: "one set of days written as two rules",
    personal: { fields: { recurrenceRule: "FREQ=DAILY;BYDAY=TH" } },
    space: { fields: { recurrenceRule: "FREQ=WEEKLY" } },
  },
  {
    what: "one end in the zone of the series, written in UTC here",
    personal: { fields: { timeZone: "Asia/Tokyo", recurrenceRule: "FREQ=WEEKLY;UNTIL=20261231T030000Z" } },
    space: { fields: { timeZone: "Asia/Tokyo", recurrenceRule: "FREQ=WEEKLY;UNTIL=20261231" } },
  },
  { what: "a difference on the day after the window", personal: dailyFrom(DAY), space: dailyFrom(DAY, "2028-12-11") },
  {
    what: "a difference on the day before the window",
    personal: dailyFrom("2025-01-02"),
    space: dailyFrom("2025-01-02", "2025-11-30"),
  },
  { what: "an end after the window", space: { fields: { recurrenceRule: "FREQ=WEEKLY;UNTIL=20310101" } } },
  { what: "a day excluded in both", personal: EXCLUDED, space: EXCLUDED },
  { what: "a day excluded here and cancelled in the space", personal: EXCLUDED, space: cancelledDay("space") },
  { what: "a day trashed here and excluded in the space", personal: trashedDay("personal"), space: EXCLUDED },
  { what: "a day trashed in both", personal: trashedDay("personal"), space: trashedDay("space") },
  { what: "a day cancelled here and excluded in the space", personal: cancelledDay("personal"), space: EXCLUDED },
  { what: "a day moved to one day in both", personal: MOVED, space: MOVED },
  {
    what: "a day with another name and time in the space",
    space: { exceptions: { [LOST_DAY]: { name: "Class outside", timeFrom: "15:00", timeTo: "16:00" } } },
  },
  {
    what: "a stored day with nothing of its own here",
    personal: { change: (world, seriesId) => storeDay(world, "personal", seriesId) },
  },
  {
    what: "a stored day with nothing of its own in the space",
    space: { change: (world, eventId) => storeDay(world, "space", eventId) },
  },
];

describe("look-alikes that both repeat", () => {
  const proposalJobs = (person: Person) => runQueuedMergeProposalJobs(admin, pool, person.tenantId);

  /** Both triggers in turn propose nothing, and nothing else changes. */
  async function expectNotAlike(pair: SeriesPair) {
    const { world, eventId, personalId } = await worldOfSeries(pair);
    const before = await shownDays(world.b, personalId);

    for (const run of [() => proposalJobs(world.b), () => runPairing(world, { eventId })]) {
      await run();
      expect(await proposalsOf(world.b)).toEqual([]);
      expect(await mergeNotificationsOf(world.b)).toEqual([]);
    }
    expect(await bindingsOf(world, eventId)).toEqual([{ who: "a", role: "sourceOfTruth", state: "active" }]);
    expect(await shownDays(world.b, personalId)).toEqual(before);
    return before;
  }

  it.each(LOSING_DAYS)("keeps a weekly series beside $what, with all its days", async (pair) => {
    expect(await expectNotAlike(pair)).toEqual(THURSDAYS);
  });

  it.each(ON_OTHER_DAYS)("proposes nothing for $what", async (pair) => {
    await expectNotAlike(pair);
  });

  const alike = ON_THE_SAME_DAYS.flatMap((pair) => TRIGGERS.map((trigger) => ({ ...pair, ...trigger })));

  /** Runs one trigger and answers its proposal, the only one. */
  async function proposedAt(
    trigger: "sync" | "pairing job",
    { world, eventId, personalId }: Awaited<ReturnType<typeof worldOfSeries>>,
  ) {
    await (trigger === "sync" ? proposalJobs(world.b) : runPairing(world, { eventId }));
    const proposals = await proposalsOf(world.b);
    expect(proposals).toMatchObject([{ event_item_id: personalId, space_event_id: eventId, state: "open" }]);
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
    return proposals[0]?.id ?? "";
  }

  it.each(alike)("proposes at the $trigger and merges two series with $what", async ({ trigger, ...pair }) => {
    const made = await worldOfSeries(pair);
    const { world, eventId, personalId } = made;
    const proposalId = await proposedAt(trigger, made);

    expect(await acceptMergeProposal(pool, world.b.userId, proposalId)).toEqual({ spaceId: world.space, eventId });

    expect((await bindingsOf(world, eventId)).map(({ who }) => who)).toEqual(["a", "b"]);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [personalId])).toBe(0);
    expect(await proposalsOf(world.b)).toEqual([]);
  });

  const changedHere = [
    { what: "another name", changed: { name: "Class outside" } },
    { what: "another time", changed: { timeFrom: "15:00", timeTo: "16:00" } },
  ].flatMap((day) => TRIGGERS.map((trigger) => ({ ...day, ...trigger })));

  it.each(changedHere)(
    "proposes at the $trigger a series with $what on one day of the personal series only, whose accept is refused",
    async ({ trigger, changed }) => {
      const made = await worldOfSeries({ personal: { exceptions: { [LOST_DAY]: changed } } });
      const { world, eventId } = made;
      const proposalId = await proposedAt(trigger, made);

      await expect(acceptMergeProposal(pool, world.b.userId, proposalId)).rejects.toMatchObject({
        code: "event_not_mergeable",
        details: { reason: "notPairable" },
      });

      expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
      expect(await bindingsOf(world, eventId)).toHaveLength(1);
    },
  );

  it.each(TRIGGERS)("pairs series with one UID at the $trigger, also on other days", async ({ trigger }) => {
    const { world, eventId } = await worldOfClasses({
      personal: DAILY,
      space: WEEKLY,
      trigger,
      icalUid: "class@provider.example",
    });

    expect((await bindingsOf(world, eventId)).map(({ who }) => who)).toEqual(["a", "b"]);
    expect(await boundRemoteIds(world.b)).toEqual(["class-b"]);
    expect(await personalEventCount(world.b, "Class")).toBe(0);
    expect(await proposalsOf(world.b)).toEqual([]);
  });
});

describe("the proposal job", () => {
  it("is retried by the queue: a failed run leaves the pass ok and the next one makes one proposal", async () => {
    const world = await newWorld();
    await attach(world);
    world.b.fake.putEvent("work", meeting("forwarded"));
    await syncPass(world.b);
    const [job, ...others] = await queuedMergeProposalJobs(admin, world.b.tenantId);
    expect(others).toEqual([]);
    expect(job?.max_attempts).toBeGreaterThan(1);
    const personalId = await personalEventId(world.b, "forwarded");
    await admin.query(
      `CREATE FUNCTION fail_merge_proposal() RETURNS trigger LANGUAGE plpgsql
         AS $$ BEGIN RAISE EXCEPTION 'proposal step failed'; END $$`,
    );
    await admin.query(
      "CREATE TRIGGER fail_merge_proposal BEFORE INSERT ON event_merge_proposals FOR EACH ROW EXECUTE FUNCTION fail_merge_proposal()",
    );
    try {
      await expect(runProposalJob(world.b, job?.payload.payload)).rejects.toThrow("proposal step failed");
    } finally {
      await admin.query("DROP TRIGGER fail_merge_proposal ON event_merge_proposals");
      await admin.query("DROP FUNCTION fail_merge_proposal()");
    }
    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([]);
    expect(
      await count("SELECT count(*)::int AS n FROM calendar_account_sync_state WHERE tenant_id = $1 AND status = 'ok'", [
        world.b.tenantId,
      ]),
    ).toBe(1);

    await runProposalJob(world.b, job?.payload.payload);
    await runProposalJob(world.b, job?.payload.payload);

    expect(await proposalsOf(world.b)).toEqual([expect.objectContaining({ event_item_id: personalId, state: "open" })]);
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
  });

  it("is not queued by a pass that creates no Event", async () => {
    const world = await newWorld();
    await syncPass(world.a);

    expect(await queuedMergeProposalJobs(admin, world.a.tenantId)).toEqual([]);
  });
});

describe("proposing a merge at the pairing job", () => {
  it("records one open proposal for a personal event of another UID and none again once it is dismissed", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", meeting("forwarded"));
    await pass(world.b);
    expect(await proposalsOf(world.b)).toEqual([]);
    const eventId = await attach(world);

    await runPairing(world, { eventId });
    await runPairing(world, { eventId });

    const [proposal] = await proposalsOf(world.b);
    expect(await proposalsOf(world.b)).toHaveLength(1);
    expect(proposal).toMatchObject({
      event_item_id: await personalEventId(world.b, "forwarded"),
      space_event_id: eventId,
    });
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
    expect(await proposalsOf(world.a)).toEqual([]);

    await dismissMergeProposal(pool, world.b.userId, proposal?.id ?? "");
    await runPairing(world, { eventId });

    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["dismissed"]);
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
  });

  it("records the proposal of a member who joined the space after the event was attached", async () => {
    const world = await newWorld({ bMember: false });
    world.b.fake.putEvent("work", meeting("forwarded"));
    await pass(world.b);
    const eventId = await attach(world);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, world.space, world.b.userId, "viewer")),
    );

    await runPairing(world, { userId: world.b.userId });

    expect(await proposalsOf(world.b)).toEqual([expect.objectContaining({ space_event_id: eventId, state: "open" })]);
  });
});

describe("a look-alike in a calendar through which its member follows the space event already", () => {
  const LUNCH_UID = { icalUid: "lunch@provider.example" };
  const A_SOURCE = { who: "a", role: "sourceOfTruth", state: "active" };
  const B_OBSERVER = { who: "b", role: "observer", state: "active" };

  async function expectNotProposed(person: Person): Promise<void> {
    expect(await personalEventId(person, "again")).toEqual(expect.any(String));
    expect(await proposalsOf(person)).toEqual([]);
    expect(await mergeNotificationsOf(person)).toEqual([]);
  }

  /** `a` attached `lunch` and `b` follows it by its UID through `work`. */
  async function followedWorld() {
    const world = await newWorld();
    const eventId = await attach(world);
    world.b.fake.putEvent("work", meeting("lunch-b", {}, LUNCH_UID));
    await pass(world.b);
    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER]);
    return { world, eventId };
  }

  it.each([
    { what: "source of truth", who: "a" as const },
    { what: "observer", who: "b" as const },
  ])("is not proposed to the $what at the sync, and its deletion ends no binding", async ({ who }) => {
    const { world, eventId } = await followedWorld();
    const person = world[who];
    person.fake.putEvent("work", meeting("again"));
    await pass(person);
    await expectNotProposed(person);

    person.fake.deleteEvent("work", "again");
    await pass(person);

    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER]);
    expect((await spaceItem(eventId)).properties.cancelled).toBeUndefined();
  });

  it("is not proposed by the pairing job", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", meeting("lunch-b", {}, LUNCH_UID));
    world.b.fake.putEvent("work", meeting("again"));
    await pass(world.b);
    const eventId = await attach(world);

    await runPairing(world, { eventId });
    await runPairing(world, { userId: world.b.userId });

    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER]);
    await expectNotProposed(world.b);
  });

  it("leaves the deletion of the original to cancel the event and end every binding", async () => {
    const { world, eventId } = await followedWorld();
    world.a.fake.putEvent("work", meeting("again"));
    await pass(world.a);

    world.a.fake.deleteEvent("work", "lunch");
    await passUntilDecided(world.a);

    expect((await spaceItem(eventId)).properties.cancelled).toBe(true);
    expect((await bindingsOf(world, eventId)).map(({ state }) => state)).toEqual(["ended", "ended"]);
  });

  it("is proposed again, not merged, when the event it was merged with is restored after its settled trash", async () => {
    const world = await newWorld();
    const eventId = await attach(world);
    world.b.fake.putEvent("work", meeting("again"));
    await pass(world.b);
    const [merged] = await proposalsOf(world.b);
    await acceptMergeProposal(pool, world.b.userId, merged?.id ?? "");
    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER]);
    const events = await runInTenant(world.space, () =>
      withTransaction(pool, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID)),
    );
    const asEditor = <T>(fn: () => Promise<T>) =>
      runInSpace(world.space, { userId: world.a.userId, role: "editor" }, fn);
    await asEditor(() =>
      createChokePoint(pool).softDeleteItem(events?.id ?? "", eventId, world.a.userId, { writerKind: "user" }),
    );
    await runInTenant(world.space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.a.fake.registry() }),
    );
    await pass(world.b);
    expect(await proposalsOf(world.b)).toEqual([]);

    await asEditor(() =>
      createChokePoint(pool).restoreItem(events?.id ?? "", eventId, world.a.userId, { writerKind: "user" }),
    );
    expect(await runQueuedPairingJobs(admin, pool, world.space)).toBeGreaterThan(0);

    expect((await bindingsOf(world, eventId)).filter(({ state }) => state === "active")).toEqual([]);
    expect(await proposalsOf(world.b)).toMatchObject([
      { event_item_id: await personalEventId(world.b, "again"), space_event_id: eventId, state: "open" },
    ]);
  });

  it("is proposed when it is in another calendar, and once accepted its deletion ends only its own binding", async () => {
    const { world, eventId } = await followedWorld();
    addCalendar(world.a, "home");
    world.a.fake.putEvent("home", meeting("again"));
    await pass(world.a);
    const [proposal] = await proposalsOf(world.a);
    expect(await acceptMergeProposal(pool, world.a.userId, proposal?.id ?? "")).toEqual({
      spaceId: world.space,
      eventId,
    });
    const own = { who: "a", role: "observer", state: "active" };
    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER, own]);

    world.a.fake.deleteEvent("home", "again");
    await pass(world.a);

    expect((await spaceItem(eventId)).properties.cancelled).toBeUndefined();
    expect(await bindingsOf(world, eventId)).toEqual([A_SOURCE, B_OBSERVER, { ...own, state: "ended" }]);
  });

  const invited = { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "accepted" };
  it.each([
    { role: "observer", copy: {}, become: async () => undefined },
    { role: "attendee", copy: invited, become: async () => undefined },
    {
      role: "sourceOfTruth",
      copy: {},
      become: async (world: World) => {
        await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
        await runQueuedPairingJobs(admin, pool, world.space);
      },
    },
  ])(
    "cannot be accepted once the member follows the event as its $role, and is not listed",
    async ({ role, copy, become }) => {
      const world = await newWorld();
      const eventId = await attach(world);
      world.b.fake.putEvent("work", meeting("again"));
      await pass(world.b);
      const [proposal] = await proposalsOf(world.b);
      const personalId = await personalEventId(world.b, "again");
      expect(await listMergeProposals(pool, world.b.userId, personalId)).toHaveLength(1);
      world.b.fake.putEvent("work", meeting("lunch-b", {}, { ...LUNCH_UID, ...copy }));
      await pass(world.b);
      await become(world);
      const before = await bindingsOf(world, eventId);
      expect(before[1]).toEqual({ who: "b", role, state: "active" });

      await expect(acceptMergeProposal(pool, world.b.userId, proposal?.id ?? "")).rejects.toMatchObject({
        status: 409,
        code: "event_not_mergeable",
        details: { reason: "notPairable" },
      });

      expect(await listMergeProposals(pool, world.b.userId, personalId)).toEqual([]);
      expect(await bindingsOf(world, eventId)).toEqual(before);
      expect(await boundRemoteIds(world.b)).toEqual(["lunch-b"]);
      expect(await proposalsOf(world.b)).toEqual([proposal]);
      expect((await mergeNotificationsOf(world.b)).map((row) => row.resolved)).toEqual([false]);
      expect(await personalEventId(world.b, "again")).toBe(personalId);
    },
  );
});

describe("listing, accepting and dismissing a proposal", () => {
  /** `b` has the personal event `forwarded` with an open proposal for the space event of `a`'s `lunch`. */
  async function worldWithProposal(options: { privateDetails?: boolean } = {}) {
    const world = await newWorld();
    const eventId = await attach(world, "lunch", options.privateDetails);
    world.b.fake.putEvent("work", meeting("forwarded"));
    await pass(world.b);
    const [proposal] = await proposalsOf(world.b);
    if (proposal === undefined) throw new Error("no proposal");
    return { world, eventId, proposal, personalId: proposal.event_item_id };
  }

  const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, fn));

  it("lists the open proposals of the event with the names of the space and its event", async () => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();

    expect(await listMergeProposals(pool, world.b.userId, personalId)).toEqual([
      { id: proposal.id, spaceId: world.space, spaceName: "Family", spaceEventId: eventId, spaceEventName: "Lunch" },
    ]);
    expect(await listMergeProposals(pool, world.b.userId, randomUUID())).toEqual([]);
    expect(await listMergeProposals(pool, world.a.userId, personalId)).toEqual([]);
  });

  it("accepts: the copy is paired with the space event, the personal event is gone and the notification resolved", async () => {
    const { world, eventId, proposal } = await worldWithProposal();

    expect(await acceptMergeProposal(pool, world.b.userId, proposal.id)).toEqual({ spaceId: world.space, eventId });

    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);
    expect(await boundRemoteIds(world.b)).toEqual(["forwarded"]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    // The accepted proposal is deleted.
    expect(await proposalsOf(world.b)).toEqual([]);
    expect(await mergeNotificationsOf(world.b)).toEqual([
      { source_id: proposal.id, resolved: true, payload: expect.anything() },
    ]);
    expect(await listMergeProposals(pool, world.b.userId, proposal.event_item_id)).toEqual([]);
    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toBeInstanceOf(NotFoundError);
    await pass(world.b);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(world.b.fake.writes).toEqual([]);
  });

  /**
   * `b` has an open proposal to merge their series, with an exception, an alert and one day they opened, into the
   * series `a` attached.
   */
  async function worldWithSeriesProposal() {
    const world = await newWorld();
    const series = (remoteId: string) =>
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
        { icalUid: `${remoteId}@provider.example` },
      );
    const moved = (remoteId: string, seriesRemoteId: string) =>
      remoteEvent(
        remoteId,
        {
          name: "Weekly (moved)",
          date: "2026-12-09",
          timeFrom: "10:00",
          timeTo: "10:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-09T09:00",
        },
        { seriesRemoteId, icalUid: `${seriesRemoteId}@provider.example` },
      );
    world.a.fake.putEvent("work", series("weekly"));
    world.a.fake.putEvent("work", moved("weekly-1", "weekly"));
    await pass(world.a);
    const seriesId = await attach(world, "weekly");
    const copy = series("weekly-b");
    world.b.fake.putEvent("work", { ...copy, fields: { ...copy.fields, alertMinutes: 15 } });
    world.b.fake.putEvent("work", moved("weekly-b-1", "weekly-b"));
    await pass(world.b);
    const [proposal] = await proposalsOf(world.b);
    if (proposal === undefined) throw new Error("no proposal");
    const dayId = await runInTenant(world.b.tenantId, () =>
      openSeriesDay(pool, proposal.event_item_id, "2026-12-16", world.b.userId),
    );
    return { world, seriesId, proposal, dayId };
  }

  it("accepts a series with its exception and an opened day as a whole, and keeps the member's alert", async () => {
    const { world, seriesId, proposal, dayId } = await worldWithSeriesProposal();

    expect(await acceptMergeProposal(pool, world.b.userId, proposal.id)).toEqual({
      spaceId: world.space,
      eventId: seriesId,
    });

    expect(await boundRemoteIds(world.b)).toEqual(["weekly-b", "weekly-b-1"]);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [dayId])).toBe(0);
    const { rows } = await admin.query(
      `SELECT m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
        WHERE m.user_id = $1 AND m.item_id = $2 AND p.key = 'alertMinutes'`,
      [world.b.userId, seriesId],
    );
    expect(rows).toEqual([{ value: 15 }]);
  });

  it.each([
    {
      what: "a travel time of its own",
      reason: "notPairable",
      make: (dayId: string) => changeSeriesDay(pool, dayId, { travelMinutes: 20 }),
    },
    ...SERIES_DAY_STATES.filter((state) => state.pairing !== null).map(({ what, make, pairing }) => ({
      what,
      reason: pairing,
      make: (dayId: string) => make(pool, dayId),
    })),
  ])(
    "refuses to accept a series whose opened day has $what as $reason, and changes nothing",
    async ({ reason, make }) => {
      const { world, seriesId, proposal, dayId } = await worldWithSeriesProposal();
      await runInTenant(world.b.tenantId, () => make(dayId));

      await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject({
        status: 409,
        code: "event_not_mergeable",
        details: { reason },
      });

      expect(await bindingsOf(world, seriesId)).toHaveLength(1);
      expect(await boundRemoteIds(world.b)).toEqual([]);
      expect(await personalEventCount(world.b, "Weekly")).toBe(2);
      expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
      expect(
        await count("SELECT count(*)::int AS n FROM member_property_values WHERE user_id = $1 AND item_id = $2", [
          world.b.userId,
          seriesId,
        ]),
      ).toBe(0);
    },
  );

  /** What an accept can change: the person's Events and their remote states, and the bindings and values in the space. */
  async function stateOf(world: World, eventId: string) {
    const events = await admin.query<Record<string, unknown>>(
      `SELECT i.id, i.version, i.deleted_at, i.properties FROM items i JOIN databases d ON d.id = i.database_id
        WHERE i.tenant_id = $1 AND d.owner_module_id = $2 ORDER BY i.id`,
      [world.b.tenantId, EVENTS_MODULE_ID],
    );
    const states = await admin.query<Record<string, unknown>>(
      "SELECT * FROM event_remote_state WHERE tenant_id = $1 ORDER BY event_item_id",
      [world.b.tenantId],
    );
    const values = await admin.query<Record<string, unknown>>(
      "SELECT * FROM member_property_values WHERE tenant_id = $1 AND user_id = $2",
      [world.space, world.b.userId],
    );
    return {
      events: events.rows,
      states: states.rows,
      values: values.rows,
      bindings: await bindingsOf(world, eventId),
      bound: await boundRemoteIds(world.b),
      proposals: await proposalsOf(world.b),
      notifications: await mergeNotificationsOf(world.b),
    };
  }

  it.each([
    { what: "the space event became a series", side: "a" as const, from: null, to: WEEKLY },
    { what: "the space event stopped being a series", side: "a" as const, from: WEEKLY, to: null },
    { what: "the personal event became a series", side: "b" as const, from: null, to: WEEKLY },
    { what: "the personal event stopped being a series", side: "b" as const, from: WEEKLY, to: null },
  ])("refuses to accept once $what, changes nothing and keeps the proposal", async ({ side, from, to }) => {
    const world = await newWorld();
    const remotes = { a: "class", b: "class-b" };
    // The alert would become the member's own value in the space.
    const put = (who: "a" | "b", recurrenceRule: string | null) =>
      world[who].fake.putEvent("work", meeting(remotes[who], { name: "Class", recurrenceRule, alertMinutes: 15 }));
    put("a", from);
    await pass(world.a);
    const eventId = await attach(world, "class");
    put("b", from);
    await pass(world.b);
    const personalId = await personalEventId(world.b, "class-b");
    // A stored day of the personal series, which an accept removes with it.
    if (side === "a" && from !== null) {
      await runInTenant(world.b.tenantId, () => openSeriesDay(pool, personalId, "2026-12-17", world.b.userId));
    }
    put(side, to);
    await pass(world[side]);
    const changed = await spaceItem(side === "a" ? eventId : personalId);
    expect(changed.properties.recurrenceRule ?? null).toBe(to);
    const before = await stateOf(world, eventId);
    expect(before.proposals).toMatchObject([{ event_item_id: personalId, space_event_id: eventId, state: "open" }]);
    expect(before.values).toEqual([]);

    await expect(acceptMergeProposal(pool, world.b.userId, before.proposals[0]?.id ?? "")).rejects.toMatchObject({
      status: 409,
      code: "event_not_mergeable",
      details: { reason: "notPairable" },
    });

    expect(await stateOf(world, eventId)).toEqual(before);
    expect(await listMergeProposals(pool, world.b.userId, personalId)).toHaveLength(1);
  });

  /** `b` has an open proposal for their weekly `class-b`, with an alert, and the weekly `class` of the space. */
  async function worldWithWeeklyProposal() {
    const made = await worldOfSeries({ personal: { fields: { alertMinutes: 15 } } });
    await runQueuedMergeProposalJobs(admin, pool, made.world.b.tenantId);
    const [proposal] = await proposalsOf(made.world.b);
    if (proposal === undefined) throw new Error("no proposal");
    return { ...made, proposal };
  }

  const NOT_PAIRABLE = { status: 409, code: "event_not_mergeable", details: { reason: "notPairable" } };

  it.each([
    { what: "the space series got another rule", side: "a" as const, fields: { recurrenceRule: "FREQ=MONTHLY" } },
    { what: "the space series begins a week later", side: "a" as const, fields: { date: "2026-12-17" } },
    { what: "the space series begins in the last year there is", side: "a" as const, fields: { date: "9999-12-09" } },
    { what: "the personal series got another rule", side: "b" as const, fields: { recurrenceRule: DAILY } },
  ])("refuses to accept once $what, and accepts once the days agree again", async ({ side, fields }) => {
    const { world, eventId, proposal } = await worldWithWeeklyProposal();
    const remotes = { a: "class", b: "class-b" };
    const put = async (changed: SeriesSide["fields"]) => {
      putSeries(world[side], remotes[side], { fields: { ...(side === "b" ? { alertMinutes: 15 } : {}), ...changed } });
      await pass(world[side]);
    };
    await put(fields);
    const before = { member: await stateOf(world, eventId), series: await spaceItem(eventId) };
    expect(before.member.values).toEqual([]);

    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject(NOT_PAIRABLE);

    expect({ member: await stateOf(world, eventId), series: await spaceItem(eventId) }).toEqual(before);
    expect(before.member.proposals).toEqual([proposal]);

    await put({});
    expect(await acceptMergeProposal(pool, world.b.userId, proposal.id)).toEqual({ spaceId: world.space, eventId });
    expect(await proposalsOf(world.b)).toEqual([]);
  });

  it("refuses to accept once the personal series is cancelled, and changes nothing", async () => {
    const { world, eventId, personalId, proposal } = await worldWithWeeklyProposal();
    await setStored(personalId, { cancelled: true });
    const before = { member: await stateOf(world, eventId), series: await spaceItem(eventId) };

    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject(NOT_PAIRABLE);

    expect({ member: await stateOf(world, eventId), series: await spaceItem(eventId) }).toEqual(before);
    expect(before.member.proposals).toEqual([proposal]);
  });

  it("refuses when the personal series loses a day while the accept waits to pair, and keeps only the member's own values", async () => {
    const { world, eventId, personalId, proposal } = await worldWithWeeklyProposal();
    const before = await stateOf(world, eventId);
    const series = await spaceItem(eventId);
    const held = await holdCalendars(world.b);

    const accepting = outcomeOf(acceptMergeProposal(pool, world.b.userId, proposal.id));
    let lost: Awaited<ReturnType<typeof stateOf>>;
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      // Raw SQL: a sync pass, which takes the day out in production, waits for the held calendars too.
      await setStored(personalId, { exceptionDates: [`${LOST_DAY}T12:00`] });
      lost = await stateOf(world, eventId);
    } finally {
      held.release();
    }
    await held.done;

    expect(await accepting).toMatchObject(NOT_PAIRABLE);
    expect(before.values).toEqual([]);
    expect(lost.values).toMatchObject([{ item_id: eventId, value: 15 }]);
    expect(await stateOf(world, eventId)).toEqual(lost);
    expect({ ...lost, events: [], values: [] }).toEqual({ ...before, events: [], values: [] });
    expect(await spaceItem(eventId)).toEqual(series);

    await setStored(personalId, { exceptionDates: null });
    expect(await acceptMergeProposal(pool, world.b.userId, proposal.id)).toEqual({ spaceId: world.space, eventId });
  });

  it("names the page's content, not the days, when both keep a series from being merged", async () => {
    const { world, eventId, personalId, proposal } = await worldWithWeeklyProposal();
    await editRule(world, eventId);
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, personalId, ["Ask about the budget"]));

    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject({
      code: "event_not_mergeable",
      details: { reason: "linkedContent" },
    });
  });

  it("refuses to accept a copy with a transcript edge, and changes nothing", async () => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();
    await inTenant(world.b.tenantId, async (client) => {
      const transcripts = await getDatabaseByModuleId(client, TRANSCRIPTS_MODULE_ID);
      const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
      const property = events ? await getPropertyByKey(client, events.id, "transcript") : null;
      if (!transcripts || !property) throw new Error("no transcript relation");
      const transcript = await createItemWithClient(client, { databaseId: transcripts.id, properties: { name: "T" } });
      await createRelationWithClient(client, {
        relationPropertyId: property.id,
        callerItemId: personalId,
        targetItemId: transcript.id,
      });
    });

    const refused = await acceptMergeProposal(pool, world.b.userId, proposal.id).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ConflictError);
    expect(refused).toMatchObject({ code: "event_not_mergeable", details: { reason: "linkedContent" } });
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await boundRemoteIds(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
    expect((await mergeNotificationsOf(world.b)).map((row) => row.resolved)).toEqual([false]);
  });

  it.each([
    {
      what: "text on its page",
      write: (tenantId: string, itemId: string) =>
        runInTenant(tenantId, () => writePageTextBlocks(pool, itemId, ["Ask about the budget"])),
    },
    {
      what: "an inline database on its page",
      write: (tenantId: string, itemId: string) =>
        inTenant(tenantId, (client) => createDatabase(client, { name: "Budget", parentItemId: itemId })),
    },
  ])("refuses to accept a copy with $what, and changes nothing", async ({ write }) => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();
    await write(world.b.tenantId, personalId);
    const page = () => inTenant(world.b.tenantId, (client) => readPageMarkdown(client, personalId));
    const before = await page();

    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject({
      status: 409,
      code: "event_not_mergeable",
      details: { reason: "linkedContent" },
    });

    expect(await page()).toEqual(before);
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await boundRemoteIds(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
    expect((await mergeNotificationsOf(world.b)).map((row) => row.resolved)).toEqual([false]);
  });

  it("names the page's content, not the repetition, when both keep a copy from being merged", async () => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();
    world.a.fake.putEvent("work", meeting("lunch", { recurrenceRule: WEEKLY }));
    await pass(world.a);
    expect((await spaceItem(eventId)).properties.recurrenceRule).toBe(WEEKLY);
    await runInTenant(world.b.tenantId, () => writePageTextBlocks(pool, personalId, ["Ask about the budget"]));

    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toMatchObject({
      code: "event_not_mergeable",
      details: { reason: "linkedContent" },
    });
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
  });

  it.each([{ privateDetails: true }, { privateDetails: false }])(
    "keeps the details of the accepted copy private, with the source of truth's privateDetails $privateDetails",
    async ({ privateDetails }) => {
      const { world, eventId, proposal } = await worldWithProposal({ privateDetails });

      await acceptMergeProposal(pool, world.b.userId, proposal.id);

      const { rows } = await admin.query<{ role: string; private_details: boolean; merged: boolean }>(
        "SELECT role, private_details, merged FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id",
        [world.space, eventId],
      );
      expect(rows).toEqual([
        { role: "sourceOfTruth", private_details: privateDetails, merged: false },
        { role: "observer", private_details: true, merged: true },
      ]);
    },
  );

  it.each([
    { what: "cancelled", change: (eventId: string) => setStored(eventId, { cancelled: true }) },
    {
      what: "trashed",
      change: (eventId: string) => admin.query("UPDATE items SET deleted_at = now() WHERE id = $1", [eventId]),
    },
  ])("refuses to accept when the space event is $what, and changes nothing", async ({ change }) => {
    const { world, eventId, proposal } = await worldWithProposal();
    await change(eventId);

    const refused = await acceptMergeProposal(pool, world.b.userId, proposal.id).catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: "event_not_mergeable", details: { reason: "spaceEventGone" } });
    expect(await boundRemoteIds(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
    expect(await listMergeProposals(pool, world.b.userId, proposal.event_item_id)).toEqual([]);
  });

  it("answers 404 for a member who left the space, another user and a proposal that is not open", async () => {
    const { world, proposal } = await worldWithProposal();
    await expect(acceptMergeProposal(pool, world.a.userId, proposal.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(dismissMergeProposal(pool, world.a.userId, proposal.id)).rejects.toBeInstanceOf(NotFoundError);
    await dismissMergeProposal(pool, world.b.userId, proposal.id);
    await expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(dismissMergeProposal(pool, world.b.userId, proposal.id)).rejects.toBeInstanceOf(NotFoundError);

    const other = await worldWithProposal();
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => endMembership(client, other.world.space, other.world.b.userId, "left")),
    );
    await expect(acceptMergeProposal(pool, other.world.b.userId, other.proposal.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await listMergeProposals(pool, other.world.b.userId, other.personalId)).toEqual([]);
    expect(await boundRemoteIds(other.world.b)).toEqual([]);
    expect((await proposalsOf(other.world.b)).map((row) => row.state)).toEqual(["open"]);
  });

  it("dismisses: the proposal is dismissed, its notification resolved, and it is not proposed again", async () => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();

    await dismissMergeProposal(pool, world.b.userId, proposal.id);

    expect(await proposalsOf(world.b)).toEqual([{ ...proposal, state: "dismissed", decided: true }]);
    expect(await mergeNotificationsOf(world.b)).toEqual([
      { source_id: proposal.id, resolved: true, payload: expect.anything() },
    ]);
    expect(await listMergeProposals(pool, world.b.userId, personalId)).toEqual([]);
    await runProposalJob(world.b, { eventItemIds: [personalId] });
    await runPairing(world, { eventId });
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["dismissed"]);
    expect(await mergeNotificationsOf(world.b)).toHaveLength(1);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
  });

  /** Holds the calendars of the person, so an accept plans its pairing and then waits to pair. */
  const holdCalendars = (person: Person) =>
    holdTransaction(
      (fn) => runInTenant(person.tenantId, fn),
      pool,
      async (client) => {
        const calendars = await getDatabaseByModuleId(client, CALENDARS_MODULE_ID);
        await client.query("SELECT id FROM items WHERE database_id = $1 FOR UPDATE", [calendars?.id]);
      },
    );

  /** Raw SQL: a sync pass, which brings the rule in production, waits for the held calendars too. */
  const storeRule = (personalId: string) =>
    admin.query("UPDATE items SET properties = properties || $2::jsonb WHERE id = $1", [
      personalId,
      JSON.stringify({ recurrenceRule: WEEKLY }),
    ]);

  const waiting = (backends: number) =>
    vi.waitFor(async () => expect(await countBackendsWaitingForLock(admin)).toBe(backends), { timeout: 20_000 });

  it("answers the second of two concurrent accepts with 404 while the first one pairs once", async () => {
    const { world, eventId, proposal } = await worldWithProposal();
    const held = await holdCalendars(world.b);

    const accepts = Promise.allSettled([
      acceptMergeProposal(pool, world.b.userId, proposal.id),
      acceptMergeProposal(pool, world.b.userId, proposal.id),
    ]);
    try {
      await waiting(2);
    } finally {
      held.release();
    }
    await held.done;
    const results = await accepts;

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))).toEqual([
      expect.any(NotFoundError),
    ]);
    expect(await bindingsOf(world, eventId)).toHaveLength(2);
    expect(await proposalsOf(world.b)).toEqual([]);
  });

  it.each([
    { what: "an accept", becomesSeries: false },
    { what: "an accept whose personal event became a series", becomesSeries: true },
  ])("answers $what that meets a dismiss with 404 and pairs nothing", async ({ becomesSeries }) => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();
    const held = await holdCalendars(world.b);

    const accepting = expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    try {
      await waiting(1);
      await dismissMergeProposal(pool, world.b.userId, proposal.id);
      if (becomesSeries) await storeRule(personalId);
    } finally {
      held.release();
    }
    await held.done;
    await accepting;

    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["dismissed"]);
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
  });

  it("answers 409 when the personal event becomes a series while the accept waits to pair, and pairs nothing", async () => {
    const { world, eventId, proposal, personalId } = await worldWithProposal();
    const held = await holdCalendars(world.b);

    const accepting = outcomeOf(acceptMergeProposal(pool, world.b.userId, proposal.id));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
      await storeRule(personalId);
    } finally {
      held.release();
    }
    await held.done;

    expect(await accepting).toMatchObject({ code: "event_not_mergeable", details: { reason: "notPairable" } });
    expect(await proposalsOf(world.b)).toEqual([proposal]);
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
    expect(await boundRemoteIds(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
  });

  it("answers 404 when another accept took the copy before this one planned", async () => {
    const { world, proposal, personalId } = await worldWithProposal();
    // What the other accept commits, applied while this one waits for the remote states: no call stops it there.
    const held = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      admin,
      async (client) => {
        await client.query("LOCK TABLE event_remote_state IN ACCESS EXCLUSIVE MODE");
        await client.query("DELETE FROM event_merge_proposals WHERE id = $1", [proposal.id]);
        await client.query("DELETE FROM event_remote_state WHERE event_item_id = $1", [personalId]);
      },
    );

    const accepting = expect(acceptMergeProposal(pool, world.b.userId, proposal.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    try {
      await waiting(1);
    } finally {
      held.release();
    }
    await held.done;
    await accepting;
  });

  it("answers 409 when another pairing binds the calendar after this one planned, and pairs nothing", async () => {
    const { world, eventId, proposal } = await worldWithProposal();
    const calendarItemId = await inTenant(world.b.tenantId, async (client) => {
      const state = await getEventRemoteState(client, proposal.event_item_id);
      if (state === null) throw new Error("no remote state");
      return state.calendarItemId;
    });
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

    const accepting = outcomeOf(acceptMergeProposal(pool, world.b.userId, proposal.id));
    try {
      await waitForBackendBlockedBy(admin, other.pid);
    } finally {
      other.release();
    }
    await other.done;

    expect(await accepting).toMatchObject({ code: "event_not_mergeable", details: { reason: "notPairable" } });
    expect(await proposalsOf(world.b)).toEqual([proposal]);
    expect(await boundRemoteIds(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
  });

  describe("when the space event ends while the accept waits to pair", () => {
    const COPIES = [
      { what: "an observer's copy", role: "observer", extra: {}, readOnly: false },
      {
        what: "an attendee's invitation",
        role: "attendee",
        extra: { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "accepted" },
        readOnly: false,
      },
      { what: "a copy in a read-only calendar", role: "observer", extra: {}, readOnly: true },
    ];

    const trashAs = (world: World, eventId: string, userId: string) =>
      runInSpace(world.space, { userId, role: "editor" }, async () => {
        const events = await withTransaction(pool, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
        await createChokePoint(pool).softDeleteItem(events?.id ?? "", eventId, userId, { writerKind: "user" });
      });

    const ENDINGS = [
      {
        ending: "cancelled by its source's sync",
        end: async (world: World) => {
          world.a.fake.deleteEvent("work", "lunch");
          await passUntilDecided(world.a);
        },
      },
      {
        ending: "trashed and its push settled",
        end: async (world: World, eventId: string) => {
          await trashAs(world, eventId, world.a.userId);
          await runInTenant(world.space, () =>
            handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.a.fake.registry() }),
          );
        },
      },
    ];

    async function acceptDuring(world: World, proposalId: string, end: () => Promise<void>) {
      const held = await holdCalendars(world.b);
      const accepting = outcomeOf(acceptMergeProposal(pool, world.b.userId, proposalId));
      try {
        await waitForBackendBlockedBy(admin, held.pid);
        await end();
      } finally {
        held.release();
      }
      await held.done;
      return accepting;
    }

    /** The binding of the accept ended, and the next pass, which nothing at the provider prompts, brings the copy back. */
    async function expectBack(world: World, eventId: string, role: string) {
      expect((await bindingsOf(world, eventId)).filter(({ who }) => who === "b")).toEqual([
        { who: "b", role, state: "ended" },
      ]);
      for (let passes = 0; passes < 2; passes += 1) {
        await pass(world.b);
        expect(await personalEventCount(world.b, "Lunch")).toBe(1);
        expect(await boundRemoteIds(world.b)).toEqual([]);
      }
      expect(world.b.fake.writes).toEqual([]);
    }

    it.each(COPIES.flatMap((copy) => ENDINGS.map((ending) => ({ ...copy, ...ending }))))(
      "accepts $what and then ends its binding when the event is $ending",
      async ({ role, extra, readOnly, end }) => {
        const world = await newWorld();
        const eventId = await attach(world);
        world.b.fake.updateCalendar("work", { readOnly });
        world.b.fake.putEvent("work", meeting("forwarded", {}, extra));
        await pass(world.b);
        const [proposal] = await proposalsOf(world.b);

        const accepted = await acceptDuring(world, proposal?.id ?? "", () => end(world, eventId));

        expect(accepted).toBe("committed");
        await expectBack(world, eventId, role);
      },
    );

    async function neverAttached(world: World): Promise<string> {
      const event = await runInSpace(world.space, { userId: world.a.userId, role: "editor" }, async () => {
        const events = await withTransaction(pool, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
        return createChokePoint(pool).createItem({
          databaseId: events?.id ?? "",
          properties: { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00" },
        });
      });
      // Only a sync or an attach writes a UID.
      await setStored(event.id, { icalUid: "never-attached@provider.example" });
      return event.id;
    }

    it("ends the binding to an event that never had a source and was trashed", async () => {
      const world = await newWorld();
      const eventId = await neverAttached(world);
      world.b.fake.putEvent("work", meeting("forwarded"));
      await pass(world.b);
      const [proposal] = await proposalsOf(world.b);

      const accepted = await acceptDuring(world, proposal?.id ?? "", () => trashAs(world, eventId, world.a.userId));

      expect(accepted).toBe("committed");
      await expectBack(world, eventId, "observer");
    });

    it.each(COPIES)("ends the binding of $what when the trash commits only after it", async ({ role, extra }) => {
      const world = await newWorld();
      const eventId = await neverAttached(world);
      world.b.fake.putEvent("work", meeting("forwarded", {}, extra));
      await pass(world.b);
      const [proposal] = await proposalsOf(world.b);
      const trash = await holdTransaction(
        (fn) => runInSpace(world.space, { userId: world.a.userId, role: "editor" }, fn),
        pool,
        async (client) => {
          const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
          await itemDeleteWithClient(client, events?.id ?? "", eventId, {
            queueAffinity: createActionQueueAffinity(),
            actingUserId: world.a.userId,
            writer: { writerKind: "user" },
          });
        },
      );

      const accepting = outcomeOf(acceptMergeProposal(pool, world.b.userId, proposal?.id ?? ""));
      try {
        await waitForBackendBlockedBy(admin, trash.pid);
        // The personal copy is gone, so what waits for the trash is the look at the Event after the pairing.
        expect(await personalEventCount(world.b, "Lunch")).toBe(0);
      } finally {
        trash.release();
      }
      await trash.done;

      expect(await accepting).toBe("committed");
      await expectBack(world, eventId, role);
    });
  });

  it("fails an accept in a tenant without calendar databases as an unexpected error and keeps the proposal", async () => {
    const { world, proposal } = await worldWithProposal();
    // A tenant that was never set up, which no API produces.
    await admin.query(
      "UPDATE databases SET owner_module_id = 'unseeded' WHERE tenant_id = $1 AND owner_module_id = $2",
      [world.b.tenantId, CALENDARS_MODULE_ID],
    );

    const failed = await acceptMergeProposal(pool, world.b.userId, proposal.id).catch((error: unknown) => error);

    expect(failed).not.toBeInstanceOf(ConflictError);
    expect(failed).not.toBeInstanceOf(NotFoundError);
    expect(failed).toMatchObject({ message: "The member's tenant has no calendar databases" });
    expect((await proposalsOf(world.b)).map((row) => row.state)).toEqual(["open"]);
  });

  it("makes the accepted copy the source of truth of an event that lost its own", async () => {
    const { world, eventId, proposal } = await worldWithProposal();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);

    await acceptMergeProposal(pool, world.b.userId, proposal.id);

    expect(await bindingsOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "sourceOfTruth", state: "active" },
    ]);
  });
});
