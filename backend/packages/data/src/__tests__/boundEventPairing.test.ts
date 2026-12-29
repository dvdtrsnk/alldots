import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { listSpaceEventsInEverySpace } from "../calendar/sync/boundEventPairing.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership, setCalendarWriteThrough, type MembershipRole } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  runQueuedPairingJobs,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// A member's calendar copy of a space Event, paired by UID at the sync as an observer or attendee binding: the
// pairing, the recurrence overrides, what each binding applies, and how the bindings end.

const UID = "shared-lunch@provider.example";
const WEEKLY_UID = "shared-weekly@provider.example";

interface Person {
  userId: string;
  tenantId: string;
  fake: FakeCalendarProvider;
  accountId: string;
  eventsDatabaseId: string;
}

interface World {
  /** Owns the space and attaches nothing. */
  owner: { userId: string };
  a: Person;
  b: Person;
  space: string;
  spaceEventsDatabaseId: string;
}

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

function provider(readOnly = false): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly, ctag: null });
  fake.addCalendar({ remoteId: "other", url: null, name: "Other", color: null, readOnly: false, ctag: null });
  fake.putEvent("other", remoteEvent("other-1", { name: "Other", date: "2026-12-20" }));
  return fake;
}

async function newPerson(events: ReadonlyArray<ReturnType<typeof remoteEvent>>, readOnly = false): Promise<Person> {
  const user = await newUser();
  const fake = provider(readOnly);
  for (const event of events) fake.putEvent("work", event);
  return {
    ...user,
    fake,
    accountId: await syncAccountCalendars(pool, user.tenantId, user.userId, fake),
    eventsDatabaseId: await databaseId(user.tenantId, EVENTS_MODULE_ID),
  };
}

const lunch = (remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, extra = {}) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", ...fields },
    { icalUid: UID, ...extra },
  );

const weekly = (remoteId: string, extra = {}) =>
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
    { icalUid: WEEKLY_UID, ...extra },
  );

const exception = (remoteId: string, series: string, recurrenceId: string, date: string, extra = {}) =>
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
    { seriesRemoteId: series, icalUid: WEEKLY_UID, ...extra },
  );

/**
 * A space of three editors-or-viewers: `a` (an editor, who attaches), `b` (the member whose copy pairs, with
 * `bRole`) and the owner. `a` and `b` have synced accounts; `b`'s copy of the events is put into its provider later.
 */
async function newWorld(
  options: {
    aEvents?: ReadonlyArray<ReturnType<typeof remoteEvent>>;
    bRole?: Exclude<MembershipRole, "owner">;
    bReadOnly?: boolean;
  } = {},
): Promise<World> {
  const owner = await newUser();
  const a = await newPerson(options.aEvents ?? [lunch("lunch")]);
  const b = await newPerson([], options.bReadOnly ?? false);
  const space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, a.userId, "editor");
      await activateMembership(client, space, b.userId, options.bRole ?? "editor");
    }),
  );
  return { owner, a, b, space, spaceEventsDatabaseId: await databaseId(space, EVENTS_MODULE_ID) };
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

/** Attaches the remote event of `a` once, as the source of truth, and answers the space Event. */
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

const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
const passUntilDecided = (person: Person) => runPassesUntilDecided(admin, pool, person);

/** `a` lets the space's other members change, through its calendar, the Events that calendar is the source of. */
const letOthersWrite = (world: World) =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, world.a.userId, true)),
  );

const itemRow = z.object({
  id: z.uuid(),
  version: z.number(),
  deleted: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
});

async function spaceItem(world: World, itemId: string) {
  const { rows } = await admin.query(
    "SELECT id, version::int AS version, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND id = $2",
    [world.space, itemId],
  );
  return itemRow.parse(rows[0]);
}

const bindingRow = z.object({
  user_id: z.uuid().nullable(),
  role: z.string(),
  state: z.string(),
  calendar_item_id: z.uuid(),
  writable: z.boolean(),
  private_details: z.boolean(),
});

async function bindingsOf(world: World, eventId: string) {
  const { rows } = await admin.query(
    `SELECT user_id, role, state, calendar_item_id, writable, private_details FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id`,
    [world.space, eventId],
  );
  return z.array(bindingRow).parse(rows);
}

const summary = (world: World, rows: Awaited<ReturnType<typeof bindingsOf>>) =>
  rows.map((row) => ({
    who: row.user_id === world.a.userId ? "a" : row.user_id === world.b.userId ? "b" : "other",
    role: row.role,
    state: row.state,
  }));

const boundRow = z.object({
  remote_id: z.string(),
  etag: z.string().nullable(),
  space_event_id: z.uuid(),
  base_snapshot: z.record(z.string(), z.unknown()),
});

async function boundRows(person: Person) {
  const { rows } = await admin.query(
    `SELECT remote_id, etag, space_event_id, base_snapshot FROM bound_event_remote_state
      WHERE tenant_id = $1 ORDER BY remote_id`,
    [person.tenantId],
  );
  return z.array(boundRow).parse(rows);
}

/** Events of the person's own tenant, other than the fixture's, by name. */
async function personalEventCount(person: Person, name: string): Promise<number> {
  return count(
    "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND database_id = $2 AND properties->>'name' = $3",
    [person.tenantId, person.eventsDatabaseId, name],
  );
}

async function storedStateCount(person: Person, remoteId: string): Promise<number> {
  return count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2", [
    person.tenantId,
    remoteId,
  ]);
}

/** `a`, whose switch is on, attaches its lunch, then `b`'s provider lists the same event and `b` syncs. */
async function writablePairedLunch(options: Parameters<typeof newWorld>[0] = {}, bEvent = lunch("lunch-b")) {
  const paired = await pairedLunch(options, bEvent);
  await letOthersWrite(paired.world);
  return paired;
}

/** `a` attaches its lunch, then `b`'s provider lists the same event and `b` syncs. */
async function pairedLunch(options: Parameters<typeof newWorld>[0] = {}, bEvent = lunch("lunch-b")) {
  const world = await newWorld(options);
  const eventId = await attach(world);
  world.b.fake.putEvent("work", bEvent);
  await pass(world.b);
  return { world, eventId };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("pairing a member's copy of a space Event by its UID", () => {
  it("pairs the copy as an observer binding and creates no personal Event", async () => {
    const { world, eventId } = await pairedLunch();

    const bindings = await bindingsOf(world, eventId);
    expect(summary(world, bindings)).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);
    expect(bindings[1]).toMatchObject({ writable: true, private_details: true });
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
    expect(await storedStateCount(world.b, "lunch-b")).toBe(0);
    expect(await boundRows(world.b)).toMatchObject([
      { remote_id: "lunch-b", space_event_id: eventId, base_snapshot: { icalUid: UID, fields: { name: "Lunch" } } },
    ]);
  });

  it("pairs a copy in a read-only calendar as a binding that is not writable", async () => {
    const { world, eventId } = await pairedLunch({ bReadOnly: true });

    expect((await bindingsOf(world, eventId))[1]).toMatchObject({ role: "observer", writable: false });
  });

  it("pairs a copy the account is invited to as an attendee binding and creates no Invitations row", async () => {
    const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
    const { world, eventId } = await pairedLunch(
      {},
      lunch("lunch-b", {}, { organizer, attendees: [organizer], selfStatus: "needsAction" }),
    );

    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "attendee", state: "active" },
    ]);
    const invitations = await databaseId(world.b.tenantId, INVITATIONS_MODULE_ID);
    expect(
      await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND database_id = $2", [
        world.b.tenantId,
        invitations,
      ]),
    ).toBe(0);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it("pairs a viewer's copy and creates no personal Event", async () => {
    const { world, eventId } = await pairedLunch({ bRole: "viewer" });

    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it("leaves a copy of an event the space does not hold, or holds cancelled, a personal Event", async () => {
    const world = await newWorld();
    const eventId = await attach(world);
    world.b.fake.putEvent("work", lunch("unknown", { name: "Unknown" }, { icalUid: "unknown@provider.example" }));
    await pass(world.b);
    expect(await personalEventCount(world.b, "Unknown")).toBe(1);

    await admin.query("UPDATE items SET properties = properties || '{\"cancelled\": true}' WHERE id = $1", [eventId]);
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);

    expect(await personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await bindingsOf(world, eventId)).toHaveLength(1);
  });

  it("pairs an override of a paired series with the space occurrence of the same recurrenceId", async () => {
    const world = await newWorld({
      aEvents: [weekly("weekly"), exception("weekly-1", "weekly", "2026-12-09T09:00", "2026-12-09")],
    });
    const masterId = await attach(world, "weekly");
    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
      [world.space, masterId],
    );
    const occurrenceId = idRow.parse(rows[0]).id;
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09"));

    await pass(world.b);

    expect(await boundRows(world.b)).toMatchObject([
      { remote_id: "weekly-b", space_event_id: masterId },
      { remote_id: "weekly-b-1", space_event_id: occurrenceId },
    ]);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
        [world.space, masterId],
      ),
    ).toBe(1);
    expect(await personalEventCount(world.b, "Weekly")).toBe(0);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
  });

  it("pairs a series whose override names no recurrence without writing an item or a state for the override", async () => {
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    const masterId = await attach(world, "weekly");
    const nameless = exception("weekly-b-1", "weekly-b", "2026-12-09T09:00", "2026-12-09");
    world.b.fake.putEvent("work", weekly("weekly-b"));
    world.b.fake.putEvent("work", { ...nameless, fields: { ...nameless.fields, recurrenceId: null } });

    await pass(world.b);

    expect(await boundRows(world.b)).toMatchObject([{ remote_id: "weekly-b", space_event_id: masterId }]);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
        [world.space, masterId],
      ),
    ).toBe(0);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
  });

  it.each([
    { first: "a", then: "b" },
    { first: "b", then: "a" },
  ] as const)(
    "makes one occurrence item with the provider's UID and sequence of a new exception whichever sync, $first or $then, sees it first",
    async ({ first, then }) => {
      const world = await newWorld({ aEvents: [weekly("weekly")] });
      const masterId = await attach(world, "weekly");
      await letOthersWrite(world);
      world.b.fake.putEvent("work", weekly("weekly-b"));
      await pass(world.b);
      const person = { a: world.a, b: world.b };
      const remote = { a: ["weekly", "weekly-1"], b: ["weekly-b", "weekly-b-1"] } as const;
      for (const who of ["a", "b"] as const) {
        person[who].fake.putEvent(
          "work",
          exception(remote[who][1], remote[who][0], "2026-12-16T09:00", "2026-12-16", {
            icalUid: "weekly-exception@provider.example",
            sequence: 5,
          }),
        );
      }

      await pass(person[first]);
      await pass(person[then]);

      const { rows } = await admin.query(
        "SELECT id, properties FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
        [world.space, masterId],
      );
      expect(rows).toHaveLength(1);
      const occurrenceId = idRow.parse(rows[0]).id;
      expect((await spaceItem(world, occurrenceId)).properties).toMatchObject({
        icalUid: "weekly-exception@provider.example",
        icalSequence: 5,
        recurrenceId: "2026-12-16T09:00",
      });
      expect((await boundRows(world.a)).filter((row) => row.space_event_id === occurrenceId)).toHaveLength(1);
      expect((await boundRows(world.b)).filter((row) => row.space_event_id === occurrenceId)).toHaveLength(1);
    },
  );

  it("creates a new exception only through the binding of an owner or editor that is no attendee", async () => {
    const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
    const world = await newWorld({ aEvents: [weekly("weekly")] });
    const masterId = await attach(world, "weekly");
    await letOthersWrite(world);
    world.b.fake.putEvent("work", weekly("weekly-b", { organizer, attendees: [organizer], selfStatus: "accepted" }));
    await pass(world.b);
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", "2026-12-16T09:00", "2026-12-16"));

    await pass(world.b);

    expect(
      await count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
        [world.space, masterId],
      ),
    ).toBe(0);
    // The exception is held back: its state names the series, for the space has no item of the day.
    expect((await boundRows(world.b)).map((row) => [row.remote_id, row.space_event_id])).toEqual([
      ["weekly-b", masterId],
      ["weekly-b-1", masterId],
    ]);
    expect(await personalEventCount(world.b, "Weekly (moved)")).toBe(0);
  });
});

describe("a member's copy whose UID the Events of two of their spaces have", () => {
  /** `b` joined the space of `world` first and then `second`, to which `c` may attach the event too. */
  async function twoSpaces() {
    const world = await newWorld();
    const c = await newPerson([lunch("lunch-c")]);
    const second: World = {
      ...world,
      a: c,
      space: await createSeededSpace(pool, { ownerUserId: c.userId, name: "Club" }),
    };
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, second.space, world.b.userId, "editor")),
    );
    return { world, second };
  }

  const activeOfB = async (world: World, eventId: string) =>
    summary(world, await bindingsOf(world, eventId)).filter(({ who, state }) => who === "b" && state === "active");

  it("pairs with the Event of the space they joined first while they follow neither", async () => {
    const { world, second } = await twoSpaces();
    const inSecond = await attach(second, "lunch-c");
    const inFirst = await attach(world);

    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);

    expect(await activeOfB(world, inFirst)).toEqual([{ who: "b", role: "observer", state: "active" }]);
    expect(await activeOfB(second, inSecond)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };

  it.each([
    { role: "observer", invited: {} },
    { role: "attendee", invited: { organizer, attendees: [organizer], selfStatus: "needsAction" } },
  ])("pairs with the Event they follow already as an $role through another calendar", async ({ role, invited }) => {
    const { world, second } = await twoSpaces();
    const { b } = world;
    const inSecond = await attach(second, "lunch-c");
    b.fake.putEvent("work", lunch("lunch-b", {}, invited));
    await pass(b);
    expect(await activeOfB(second, inSecond)).toEqual([{ who: "b", role, state: "active" }]);
    const inFirst = await attach(world);

    expect((await listSpaceEventsInEverySpace(pool, b.userId, [UID])).map((match) => match.eventId)).toEqual([
      inSecond,
      inFirst,
    ]);
    b.fake.putEvent("other", lunch("lunch-b2"));
    await pass(b);

    expect(await activeOfB(second, inSecond)).toHaveLength(2);
    expect(await activeOfB(world, inFirst)).toEqual([]);
    expect(await personalEventCount(b, "Lunch")).toBe(0);
  });

  it("pairs with the Event they are the source of although they follow the one of the space joined first", async () => {
    const { world, second } = await twoSpaces();
    const { b } = world;
    b.fake.putEvent("work", lunch("lunch-b"));
    b.fake.putEvent("other", lunch("lunch-b2"));
    await pass(b);
    const inSecond = await attach({ ...second, a: b }, "lunch-b");
    const inFirst = await attach(world);
    await runQueuedPairingJobs(admin, pool, world.space);
    expect(await activeOfB(second, inSecond)).toEqual([{ who: "b", role: "sourceOfTruth", state: "active" }]);
    expect(await activeOfB(world, inFirst)).toEqual([{ who: "b", role: "observer", state: "active" }]);

    expect((await listSpaceEventsInEverySpace(pool, b.userId, [UID])).map((match) => match.eventId)).toEqual([
      inSecond,
      inFirst,
    ]);
    b.fake.putEvent("other", lunch("moved"));
    b.fake.deleteEvent("work", "lunch-b");
    await pass(b);

    expect(await activeOfB(second, inSecond)).toEqual([{ who: "b", role: "sourceOfTruth", state: "active" }]);
    expect((await spaceItem(second, inSecond)).properties.cancelled ?? null).toBeNull();
    expect(await activeOfB(world, inFirst)).toEqual([{ who: "b", role: "observer", state: "active" }]);
  });
});

describe("what each binding applies", () => {
  it("applies the same time change arriving through both members once, and ignores an older SEQUENCE", async () => {
    const { world, eventId } = await writablePairedLunch();
    const moved = { date: "2026-12-11", timeFrom: "12:30", timeTo: "13:30" };
    world.a.fake.putEvent("work", lunch("lunch", moved, { sequence: 4, etag: '"lunch-2"' }));
    world.b.fake.putEvent("work", lunch("lunch-b", moved, { sequence: 4, etag: '"lunch-b-2"' }));

    await pass(world.a);
    const afterA = await spaceItem(world, eventId);
    await pass(world.b);

    expect(afterA.properties).toMatchObject({ date: "2026-12-11", timeFrom: "12:30" });
    expect(await spaceItem(world, eventId)).toEqual(afterA);
    expect((await boundRows(world.b))[0]).toMatchObject({ etag: '"lunch-b-2"', base_snapshot: { sequence: 4 } });

    world.b.fake.putEvent(
      "work",
      lunch(
        "lunch-b",
        { name: "Stale", date: "2026-12-12", timeFrom: "08:00", timeTo: "09:00" },
        { sequence: 2, etag: '"lunch-b-3"' },
      ),
    );
    await pass(world.b);

    expect(await spaceItem(world, eventId)).toEqual(afterA);
    expect((await boundRows(world.b))[0]).toMatchObject({ etag: '"lunch-b-2"', base_snapshot: { sequence: 4 } });
  });

  it.each([
    {
      what: "an attendee binding",
      options: {},
      copy: () => {
        const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
        return { organizer, attendees: [organizer], selfStatus: "needsAction" };
      },
    },
    { what: "a viewer's binding", options: { bRole: "viewer" as const }, copy: () => ({}) },
  ])("writes no content to the space Event for $what and stores the state", async ({ options, copy }) => {
    const { world, eventId } = await writablePairedLunch(options, lunch("lunch-b", {}, copy()));
    const before = await spaceItem(world, eventId);
    world.b.fake.putEvent(
      "work",
      lunch("lunch-b", { name: "Mine", place: "Home" }, { ...copy(), sequence: 4, etag: '"lunch-b-2"' }),
    );

    await pass(world.b);

    expect(await spaceItem(world, eventId)).toEqual(before);
    expect(await boundRows(world.b)).toMatchObject([
      { etag: '"lunch-b-2"', base_snapshot: { fields: { name: "Mine", place: "Home" } } },
    ]);
    expect(await personalEventCount(world.b, "Mine")).toBe(0);
  });

  it.each([
    {
      what: "ends its copy later",
      copy: { timeTo: "14:00" },
      schedule: { date: "2026-12-10", timeFrom: "12:00", timeTo: "14:00" },
    },
    {
      what: "gives its copy another zone",
      copy: { timeZone: "America/New_York" },
      schedule: { date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", timeZone: "America/New_York" },
    },
  ])("brings the whole schedule of the observer's calendar when it $what", async ({ copy, schedule }) => {
    const { world, eventId } = await writablePairedLunch();
    await runInSpace(world.space, { userId: world.a.userId, role: "editor" }, () =>
      chokePoint.updateItem(
        {
          databaseId: world.spaceEventsDatabaseId,
          itemId: eventId,
          propertiesPatch: { timeFrom: "18:00", timeTo: "19:00" },
        },
        world.a.userId,
        world.a.userId,
        { writerKind: "user" },
      ),
    );
    expect(
      await runInTenant(world.space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.a.fake.registry() }),
      ),
    ).toEqual({ kind: "sent", operation: "update" });
    world.b.fake.putEvent("work", lunch("lunch-b", copy, { sequence: 4, etag: '"lunch-b-2"' }));

    await pass(world.b);

    expect((await spaceItem(world, eventId)).properties).toMatchObject(schedule);
    expect(await boundRows(world.b)).toMatchObject([{ etag: '"lunch-b-2"' }]);
  });

  it("keeps the description and link out of the space for an observer of a binding with private details", async () => {
    const world = await newWorld();
    const eventId = await attach(world, "lunch", true);
    await letOthersWrite(world);
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    expect((await bindingsOf(world, eventId))[1]).toMatchObject({ role: "observer", private_details: true });
    world.b.fake.putEvent(
      "work",
      lunch(
        "lunch-b",
        { name: "Lunch (moved)", description: "Salary talk", url: "https://example.test/x" },
        {
          sequence: 4,
          etag: '"lunch-b-2"',
        },
      ),
    );

    await pass(world.b);

    const properties = (await spaceItem(world, eventId)).properties;
    expect(properties.name).toBe("Lunch (moved)");
    expect(properties.description).toBeUndefined();
    expect(properties.url).toBeUndefined();
  });
});

describe("what ends a binding", () => {
  it("ends only the observer's binding when the member deletes its copy", async () => {
    const { world, eventId } = await pairedLunch();
    world.b.fake.deleteEvent("work", "lunch-b");

    await pass(world.b);

    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "ended" },
    ]);
    expect((await spaceItem(world, eventId)).properties.cancelled).toBeUndefined();
    expect(await boundRows(world.b)).toEqual([]);
    expect(await personalEventCount(world.b, "Lunch")).toBe(0);
  });

  it("cancels the event and ends both bindings when the source of truth's calendar deletes it", async () => {
    const { world, eventId } = await pairedLunch();
    world.a.fake.deleteEvent("work", "lunch");

    await passUntilDecided(world.a);

    expect((await spaceItem(world, eventId)).properties.cancelled).toBe(true);
    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "observer", state: "ended" },
    ]);
  });

  it("keeps a member's observer binding when they become a viewer, and ends their source-of-truth binding", async () => {
    const { world, eventId } = await pairedLunch();
    const demote = (memberUserId: string) =>
      runAsSystem("test", () =>
        changeSpaceMemberRole(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          memberUserId,
          role: "viewer",
        }),
      );

    await demote(world.b.userId);
    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);

    await demote(world.a.userId);
    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "observer", state: "active" },
    ]);

    world.a.fake.putEvent("work", lunch("lunch", {}, { sequence: 4, etag: '"lunch-2"' }));
    await pass(world.a);

    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "observer", state: "active" },
      { who: "a", role: "observer", state: "active" },
    ]);
    expect(await personalEventCount(world.a, "Lunch")).toBe(0);
  });

  it("ends every binding of a member who leaves the space", async () => {
    const { world, eventId } = await pairedLunch();

    await runAsSystem("test", () => leaveSpace(pool, world.space, world.b.userId));

    expect(summary(world, await bindingsOf(world, eventId))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "ended" },
    ]);
  });
});

describe("an observer beside the source of truth", () => {
  it("refuses the observer's content edit while the source of truth's switch is off and pushes a permitted one through the source of truth's account only", async () => {
    const { world, eventId } = await pairedLunch();
    const editAs = (who: Person, patch: Record<string, unknown>) =>
      runInSpace(world.space, { userId: who.userId, role: "editor" }, () =>
        chokePoint.updateItem(
          { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch: patch },
          who.userId,
          who.userId,
          { writerKind: "user" },
        ),
      );
    const pushOf = () =>
      runInTenant(world.space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.a.fake.registry() }),
      );
    const before = await spaceItem(world, eventId);

    await expect(editAs(world.b, { place: "Roof" })).rejects.toMatchObject({ code: "calendar_binding_read_only" });

    expect(await spaceItem(world, eventId)).toEqual(before);
    expect(await pushOf()).toEqual({ kind: "nothing" });
    expect(world.a.fake.writes.filter((write) => write.kind === "put")).toEqual([]);

    await letOthersWrite(world);
    await editAs(world.b, { place: "Roof" });
    expect(await pushOf()).toEqual({ kind: "sent", operation: "update" });

    expect((await spaceItem(world, eventId)).properties).toMatchObject({ place: "Roof" });
    expect(world.a.fake.event("work", "lunch").fields).toMatchObject({ place: "Roof" });
    expect(world.a.fake.writes.filter((write) => write.kind === "put")).toHaveLength(1);
    expect(world.b.fake.writes.filter((write) => write.kind === "put")).toEqual([]);
    expect(await boundRows(world.b)).toMatchObject([{ etag: '"lunch-b-1"' }]);
  });
});
