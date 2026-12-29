import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { ensureEventPage } from "../calendar/eventPages.js";
import { readSpaceCalendarFeed } from "../calendar/spaceCalendarFeed.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  runQueuedPairingJobs,
  FakeCalendarProvider,
  hiddenEvent,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import {
  CalendarHttpProviders,
  syncHttpCalendarAccount,
  useCalendarHttpProviders,
  type HttpCalendarProviderName,
} from "../testSupport/calendarHttpProviders.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// The sync of a member's account calendar applied to the space Events bound to it: a provider's changes, a new
// exception, a deletion, the account or calendar that goes away, and a binding that ended in the space.

const mocks = vi.hoisted(() => ({
  failNextAnswerStore: false,
  beforeAnswerStore: null as (() => Promise<void>) | null,
  afterMembershipRead: null as (() => Promise<void>) | null,
}));

vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    updateBoundEventRemoteState: async (...args: Parameters<typeof original.updateBoundEventRemoteState>) => {
      if (mocks.failNextAnswerStore) {
        mocks.failNextAnswerStore = false;
        throw new Error("injected failure between the space and the personal transaction");
      }
      const before = mocks.beforeAnswerStore;
      mocks.beforeAnswerStore = null;
      await before?.();
      return original.updateBoundEventRemoteState(...args);
    },
  };
});

vi.mock("../tenancy/membershipsStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tenancy/membershipsStore.js")>();
  return {
    ...original,
    getActiveSpaceMembership: async (...args: Parameters<typeof original.getActiveSpaceMembership>) => {
      const membership = await original.getActiveSpaceMembership(...args);
      if (args[3]?.lock === undefined) {
        const after = mocks.afterMembershipRead;
        mocks.afterMembershipRead = null;
        await after?.();
      }
      return membership;
    },
  };
});

const USER_WRITER = { writerKind: "user" } as const;
const TIMELINE_RANGE = { from: "2026-11-01", to: "2027-01-31" } as const;
const FEED_AT = new Date("2026-12-01T08:00:00Z");

interface Member {
  userId: string;
  tenantId: string;
}

interface World {
  owner: Member;
  member: Member;
  space: string;
  fake: FakeCalendarProvider;
  accountId: string;
  eventsDatabaseId: string;
  spaceEventsDatabaseId: string;
}

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let shared: World;

async function newUser(): Promise<Member> {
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

const inSpace = <T>(world: World, role: SpaceMemberRole, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInSpace(world.space, { userId: world.member.userId, role }, () => withTransaction(pool, fn));

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  fake.addCalendar({ remoteId: "other", url: null, name: "Other", color: null, readOnly: false, ctag: null });
  fake.putEvent("other", remoteEvent("other-1", { name: "Other", date: "2026-12-20" }));
  return fake;
}

/** A member (editor) and an owner of a space, with the member's account calendar synced from a fresh provider. */
async function newWorld(events: ReadonlyArray<ReturnType<typeof remoteEvent>>): Promise<World> {
  const owner = await newUser();
  const member = await newUser();
  const space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, space, member.userId, "editor")),
  );
  const fake = provider();
  for (const event of events) fake.putEvent("work", event);
  const accountId = await syncAccountCalendars(pool, member.tenantId, member.userId, fake);
  return {
    owner,
    member,
    space,
    fake,
    accountId,
    eventsDatabaseId: await databaseId(member.tenantId, EVENTS_MODULE_ID),
    spaceEventsDatabaseId: await databaseId(space, EVENTS_MODULE_ID),
  };
}

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });
const itemRow = z.object({
  id: z.uuid(),
  version: z.number(),
  deleted: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
});

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

const personalEventId = (world: World, remoteId: string) => personalIdIn(world.member.tenantId, remoteId);

async function personalIdIn(tenantId: string, remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

async function personalName(world: World, remoteId: string): Promise<string> {
  const { rows } = await admin.query("SELECT properties->>'name' AS name FROM items WHERE tenant_id = $1 AND id = $2", [
    world.member.tenantId,
    await personalEventId(world, remoteId),
  ]);
  return z.object({ name: z.string() }).parse(rows[0]).name;
}

const attached = new Map<string, string>();

/** Binds the remote event to the space, once: later calls answer the space Event it made. */
async function attach(world: World, remoteId: string, privateDetails = false): Promise<string> {
  const key = `${world.space}:${remoteId}`;
  const known = attached.get(key);
  if (known !== undefined) return known;
  const result = await bindSyncedEvent(pool, {
    userId: world.member.userId,
    eventId: await personalEventId(world, remoteId),
    spaceId: world.space,
    projectId: null,
    privateDetails,
  });
  attached.set(key, result.eventId);
  return result.eventId;
}

async function spaceItem(world: World, eventId: string) {
  const { rows } = await admin.query(
    "SELECT id, version::int AS version, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND id = $2",
    [world.space, eventId],
  );
  return itemRow.parse(rows[0]);
}

const bindingRow = z.object({ state: z.string(), ended: z.boolean() });

async function binding(world: World, eventId: string) {
  const { rows } = await admin.query(
    "SELECT state, ended_at IS NOT NULL AS ended FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2",
    [world.space, eventId],
  );
  return bindingRow.parse(rows[0]);
}

const boundRow = z.object({
  etag: z.string().nullable(),
  space_event_id: z.uuid(),
  base_snapshot: z.record(z.string(), z.unknown()),
});

async function boundRows(world: World, remoteId?: string) {
  const { rows } = await admin.query(
    `SELECT etag, space_event_id, base_snapshot FROM bound_event_remote_state
      WHERE tenant_id = $1 AND ($2::text IS NULL OR remote_id = $2) ORDER BY remote_id`,
    [world.member.tenantId, remoteId ?? null],
  );
  return z.array(boundRow).parse(rows);
}

async function memberValues(world: World, itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await admin.query(
    `SELECT p.key, m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.item_id = $3`,
    [world.space, world.member.userId, itemId],
  );
  return Object.fromEntries(
    z
      .array(z.object({ key: z.string(), value: z.unknown() }))
      .parse(rows)
      .map((row) => [row.key, row.value]),
  );
}

const pass = (world: World) => runAccountSyncPass(pool, world.member.tenantId, world.accountId, world.fake);

const passUntilDecided = ({ member, accountId, fake }: World) =>
  runPassesUntilDecided(admin, pool, { tenantId: member.tenantId, accountId, fake });

/** The next pass is a full fetch of the calendars. */
async function forgetCursors(world: World): Promise<void> {
  await admin.query("UPDATE calendar_remote_state SET sync_token = NULL WHERE tenant_id = $1", [world.member.tenantId]);
}

const lunch = (fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, extra = {}) =>
  remoteEvent("lunch", { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", ...fields }, extra);

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("the member's calendar sync applied to a bound space Event", () => {
  beforeAll(async () => {
    shared = await newWorld([
      lunch({ place: "Canteen", description: "Bring the slides", alertMinutes: 15 }),
      remoteEvent("secret", {
        name: "Secret",
        date: "2026-12-11",
        timeFrom: "09:00",
        timeTo: "10:00",
        description: "Salary talk",
        url: "https://example.test/secret",
      }),
      remoteEvent("retry", { name: "Retry", date: "2026-12-12", timeFrom: "09:00", timeTo: "10:00" }),
      remoteEvent("weekly", {
        name: "Weekly",
        date: "2026-12-02",
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "Europe/Prague",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      }),
      remoteEvent("cancelled", { name: "Cancelled", date: "2026-12-14", timeFrom: "14:00", timeTo: "15:00" }),
      remoteEvent("cancelled-series", {
        name: "Series",
        date: "2026-12-03",
        timeFrom: "08:00",
        timeTo: "08:30",
        timeZone: "Europe/Prague",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=TH",
      }),
    ]);
  }, 120_000);

  it("writes a provider's change of name, time and place to the space Event once", async () => {
    const eventId = await attach(shared, "lunch");
    const before = await spaceItem(shared, eventId);
    shared.fake.putEvent(
      "work",
      lunch(
        {
          name: "Team lunch",
          date: "2026-12-11",
          timeFrom: "12:30",
          timeTo: "13:30",
          place: "Roof",
          description: "Bring the slides",
          alertMinutes: 5,
        },
        { etag: '"lunch-2"' },
      ),
    );

    await pass(shared);

    const changed = await spaceItem(shared, eventId);
    expect(changed.properties).toMatchObject({
      name: "Team lunch",
      date: "2026-12-11",
      timeFrom: "12:30",
      timeTo: "13:30",
      place: "Roof",
      description: "Bring the slides",
    });
    expect(changed.properties.alertMinutes).toBeUndefined();
    expect(await memberValues(shared, eventId)).toEqual({ alertMinutes: 15 });
    expect(changed.version).toBeGreaterThan(before.version);
    const [state] = await boundRows(shared, "lunch");
    expect(state).toMatchObject({ etag: '"lunch-2"', space_event_id: eventId });
    expect(state?.base_snapshot).toMatchObject({ fields: { name: "Team lunch", place: "Roof" } });

    await pass(shared);
    await forgetCursors(shared);
    await pass(shared);

    expect(await spaceItem(shared, eventId)).toEqual(changed);
  });

  it("does not read the description or the link of a binding with private details", async () => {
    const eventId = await attach(shared, "secret", true);
    expect((await spaceItem(shared, eventId)).properties.description).toBeUndefined();
    shared.fake.putEvent(
      "work",
      remoteEvent(
        "secret",
        {
          name: "Secret (moved)",
          date: "2026-12-11",
          timeFrom: "09:00",
          timeTo: "10:00",
          description: "New agenda",
          url: "https://example.test/new",
        },
        { etag: '"secret-2"' },
      ),
    );

    await pass(shared);

    const event = await spaceItem(shared, eventId);
    expect(event.properties.name).toBe("Secret (moved)");
    expect(event.properties.description).toBeUndefined();
    expect(event.properties.url).toBeUndefined();
    expect((await boundRows(shared, "secret"))[0]?.base_snapshot).toMatchObject({
      fields: { description: "New agenda" },
    });
  });

  it("adds a provider's new exception of a bound series as an occurrence of the space series", async () => {
    const masterId = await attach(shared, "weekly");
    shared.fake.putEvent(
      "work",
      remoteEvent(
        "weekly-2026-12-09",
        {
          name: "Weekly (late)",
          date: "2026-12-09",
          timeFrom: "10:00",
          timeTo: "10:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-09T09:00",
        },
        { seriesRemoteId: "weekly" },
      ),
    );

    await pass(shared);

    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
      [shared.space, masterId],
    );
    const exceptionId = idRow.parse(rows[0]).id;
    expect(rows).toHaveLength(1);
    expect((await spaceItem(shared, exceptionId)).properties).toMatchObject({
      name: "Weekly (late)",
      date: "2026-12-09",
      recurrenceId: "2026-12-09T09:00",
      seriesId: masterId,
    });
    expect(await boundRows(shared, "weekly-2026-12-09")).toMatchObject([{ space_event_id: exceptionId }]);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND database_id = $2 AND deleted_at IS NULL AND properties->>'name' LIKE 'Weekly%'",
        [shared.member.tenantId, shared.eventsDatabaseId],
      ),
    ).toBe(0);

    shared.fake.putEvent(
      "work",
      remoteEvent(
        "weekly-2026-12-09",
        {
          name: "Weekly (later)",
          date: "2026-12-09",
          timeFrom: "11:00",
          timeTo: "11:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-09T09:00",
        },
        { seriesRemoteId: "weekly", etag: '"weekly-ex-2"' },
      ),
    );
    await pass(shared);
    expect((await spaceItem(shared, exceptionId)).properties).toMatchObject({
      name: "Weekly (later)",
      timeFrom: "11:00",
    });
  });

  it("marks a space Event cancelled when the provider deletes it, ends the binding and keeps the Event with its links", async () => {
    const eventId = await attach(shared, "cancelled");
    const taskId = await inSpace(shared, "editor", async (client) => {
      const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
      if (!tasks) throw new Error("no Tasks database");
      return runInSpace(shared.space, { userId: shared.member.userId, role: "editor" }, async () => {
        const task = await chokePoint.createItem({ databaseId: tasks.id, properties: { name: "Follow up" } });
        const property = await getPropertyByKey(client, shared.spaceEventsDatabaseId, "actionItems");
        if (!property) throw new Error("no Events.actionItems");
        await createRelationWithClient(client, {
          relationPropertyId: property.id,
          callerItemId: eventId,
          targetItemId: task.id,
        });
        return task.id;
      });
    });
    shared.fake.deleteEvent("work", "cancelled");

    await passUntilDecided(shared);

    const event = await spaceItem(shared, eventId);
    expect(event.deleted).toBe(false);
    expect(event.properties.cancelled).toBe(true);
    expect(await binding(shared, eventId)).toEqual({ state: "ended", ended: true });
    expect(await boundRows(shared, "cancelled")).toEqual([]);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM item_relations WHERE tenant_id = $1
          AND ((item_a = $2 AND item_b = $3) OR (item_a = $3 AND item_b = $2))`,
        [shared.space, eventId, taskId],
      ),
    ).toBe(1);
    expect(
      await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL", [
        shared.space,
        taskId,
      ]),
    ).toBe(1);
    expect(
      await count("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1", [shared.member.tenantId]),
    ).toBe(0);
    const timeline = await inSpace(shared, "editor", (client) =>
      readCalendarTimeline(client, { ...TIMELINE_RANGE, shape: "full", includeSleep: false }),
    );
    expect(timeline.items.filter((item) => item.id === eventId)).toMatchObject([
      { kind: "event", status: "cancelled" },
    ]);
    const feed = await inSpace(shared, "editor", (client) => readSpaceCalendarFeed(client, FEED_AT));
    expect(feed).toContain("STATUS:CANCELLED");
  });

  it("cancels a deleted bound series with its exceptions and deletes every state of it", async () => {
    const masterId = await attach(shared, "cancelled-series");
    shared.fake.putEvent(
      "work",
      remoteEvent(
        "cancelled-series-2026-12-10",
        {
          name: "Series (moved)",
          date: "2026-12-10",
          timeFrom: "09:00",
          timeTo: "09:30",
          timeZone: "Europe/Prague",
          recurrenceId: "2026-12-10T08:00",
        },
        { seriesRemoteId: "cancelled-series" },
      ),
    );
    await pass(shared);
    expect(await boundRows(shared, "cancelled-series-2026-12-10")).toHaveLength(1);
    shared.fake.deleteEvent("work", "cancelled-series");
    shared.fake.deleteEvent("work", "cancelled-series-2026-12-10");

    await passUntilDecided(shared);

    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND (id = $2::uuid OR properties->>'seriesId' = $2::text)",
      [shared.space, masterId],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const item = await spaceItem(shared, idRow.parse(row).id);
      expect(item).toMatchObject({ deleted: false, properties: { cancelled: true } });
    }
    expect(await binding(shared, masterId)).toMatchObject({ state: "ended" });
    expect(await boundRows(shared, "cancelled-series")).toEqual([]);
    expect(await boundRows(shared, "cancelled-series-2026-12-10")).toEqual([]);
  });

  it("refuses a user's write of cancelled on a space Event", async () => {
    const eventId = await attach(shared, "lunch");

    await expect(
      runInSpace(shared.space, { userId: shared.member.userId, role: "editor" }, () =>
        chokePoint.updateItem(
          { databaseId: shared.spaceEventsDatabaseId, itemId: eventId, propertiesPatch: { cancelled: true } },
          shared.member.userId,
          shared.member.userId,
          USER_WRITER,
        ),
      ),
    ).rejects.toMatchObject({ code: "owner_violation" });
    expect((await spaceItem(shared, eventId)).properties.cancelled).toBeUndefined();
  });

  it("repeats a pass that failed between the two scopes without writing the space Event twice", async () => {
    const eventId = await attach(shared, "retry");
    shared.fake.putEvent(
      "work",
      remoteEvent(
        "retry",
        { name: "Retry (moved)", date: "2026-12-13", timeFrom: "09:00", timeTo: "10:00" },
        { etag: '"retry-2"' },
      ),
    );
    mocks.failNextAnswerStore = true;

    await expect(pass(shared)).rejects.toThrow("injected failure");

    const afterFailure = await spaceItem(shared, eventId);
    expect(afterFailure.properties).toMatchObject({ name: "Retry (moved)", date: "2026-12-13" });
    expect((await boundRows(shared, "retry"))[0]?.etag).not.toBe('"retry-2"');

    await pass(shared);

    expect(await spaceItem(shared, eventId)).toEqual(afterFailure);
    expect((await boundRows(shared, "retry"))[0]?.etag).toBe('"retry-2"');
  });
});

describe("a provider's change of when a bound Event is", () => {
  const openEnd = (timeFrom: string, revision: number) =>
    remoteEvent(
      "open-end",
      { name: "Open end", date: "2026-12-10", timeFrom, timeTo: null },
      { etag: `"open-end-${revision}"` },
    );
  const news = () => remoteEvent("news", { name: "News", date: "2026-12-21" });

  const syncStatus = async (world: World) => {
    const { rows } = await admin.query("SELECT status FROM calendar_account_sync_state WHERE account_item_id = $1", [
      world.accountId,
    ]);
    return z.object({ status: z.string() }).parse(rows[0]).status;
  };

  it.each([
    { from: "14:00", to: "15:00" },
    { from: "10:00", to: "11:00" },
  ])("moves an event without an end to $from-$to and goes on with the pass", async ({ from, to }) => {
    const world = await newWorld([openEnd("12:00", 1)]);
    const eventId = await attach(world, "open-end");
    expect((await spaceItem(world, eventId)).properties).toMatchObject({ timeFrom: "12:00", timeTo: "13:00" });
    world.fake.putEvent("work", openEnd(from, 2));
    world.fake.putEvent("other", news());

    await pass(world);

    const moved = await spaceItem(world, eventId);
    expect(moved.properties).toMatchObject({ date: "2026-12-10", timeFrom: from, timeTo: to });
    expect(await personalName(world, "news")).toBe("News");
    expect(await syncStatus(world)).toBe("ok");
    await pass(world);
    await forgetCursors(world);
    await pass(world);
    expect((await spaceItem(world, eventId)).version).toBe(moved.version);
  });

  it("writes a derived end once when the pass stops between the two scopes", async () => {
    const world = await newWorld([openEnd("12:00", 1)]);
    const eventId = await attach(world, "open-end");
    world.fake.putEvent("work", openEnd("14:00", 2));
    mocks.failNextAnswerStore = true;
    await expect(pass(world)).rejects.toThrow("injected failure");
    const moved = await spaceItem(world, eventId);
    expect(moved.properties).toMatchObject({ timeFrom: "14:00", timeTo: "15:00" });

    await pass(world);

    expect(await spaceItem(world, eventId)).toEqual(moved);
    expect((await boundRows(world, "open-end"))[0]?.etag).toBe('"open-end-2"');
  });

  it("skips a change an Event rule refuses, keeps its stored version and applies the rest", async () => {
    const world = await newWorld([lunch()]);
    const eventId = await attach(world, "lunch");
    const before = { event: await spaceItem(world, eventId), states: await boundRows(world) };
    // No Event ends before it starts on one day.
    world.fake.putEvent("work", lunch({ name: "Refused", timeFrom: "14:00", timeTo: "13:00" }, { etag: '"lunch-2"' }));
    world.fake.putEvent("other", news());

    const result = await runInTenant(world.member.tenantId, () =>
      handleCalendarAccountSyncTask(pool, { accountItemId: world.accountId }, { adapters: world.fake.registry() }),
    );

    expect(result).toMatchObject({ kind: "applied", skippedEvents: 1 });
    expect({ event: await spaceItem(world, eventId), states: await boundRows(world) }).toEqual(before);
    expect(await personalName(world, "news")).toBe("News");
    expect(await syncStatus(world)).toBe("ok");
  });

  it("fails the pass when the space step fails for another reason", async () => {
    const world = await newWorld([lunch()]);
    const eventId = await attach(world, "lunch");
    const before = await spaceItem(world, eventId);
    world.fake.putEvent("work", lunch({ name: "Lunch (moved)" }, { etag: '"lunch-2"' }));
    mocks.afterMembershipRead = () => Promise.reject(new Error("injected failure of the space step"));

    await expect(pass(world)).rejects.toThrow("injected failure of the space step");

    expect(await spaceItem(world, eventId)).toEqual(before);
    expect(await syncStatus(world)).toBe("error");
    await pass(world);
    expect((await spaceItem(world, eventId)).properties.name).toBe("Lunch (moved)");
  });
});

describe("a change that meets a membership or a state that went away in between", () => {
  it("writes nothing to the space Event of a member demoted after the role was read, and still stores the bound state", async () => {
    const world = await newWorld([lunch({ place: "Canteen" })]);
    const eventId = await attach(world, "lunch");
    const before = await spaceItem(world, eventId);
    world.fake.putEvent("work", lunch({ name: "Lunch (moved)", place: "Canteen" }, { etag: '"lunch-2"' }));
    mocks.afterMembershipRead = async () => {
      await admin.query("UPDATE tenant_memberships SET role = 'viewer' WHERE tenant_id = $1 AND user_id = $2", [
        world.space,
        world.member.userId,
      ]);
    };

    await pass(world);

    expect(await spaceItem(world, eventId)).toEqual(before);
    expect(await boundRows(world)).toMatchObject([
      { etag: '"lunch-2"', space_event_id: eventId, base_snapshot: { fields: { name: "Lunch (moved)" } } },
    ]);
    expect(
      await count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'lunch'", [
        world.member.tenantId,
      ]),
    ).toBe(0);
  });

  it("leaves a remote event whose state is gone when the answer is stored to the next pass", async () => {
    const world = await newWorld([lunch({ place: "Canteen" })]);
    const eventId = await attach(world, "lunch");
    const personal = () =>
      count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'lunch'", [
        world.member.tenantId,
      ]);
    world.fake.putEvent("work", lunch({ name: "Lunch (moved)", place: "Canteen" }, { etag: '"lunch-2"' }));
    mocks.beforeAnswerStore = async () => {
      await admin.query("DELETE FROM bound_event_remote_state WHERE tenant_id = $1", [world.member.tenantId]);
    };

    await pass(world);

    expect(await spaceItem(world, eventId)).toMatchObject({ properties: { name: "Lunch (moved)" } });
    expect(await boundRows(world)).toEqual([]);
    expect(await personal()).toBe(0);

    await pass(world);
    expect(await boundRows(world)).toMatchObject([{ etag: '"lunch-2"', space_event_id: eventId }]);
    expect(await personal()).toBe(0);
  });
});

describe("a binding that ends", () => {
  async function bound(): Promise<{ world: World; eventId: string }> {
    const world = await newWorld([lunch({ place: "Canteen" })]);
    return { world, eventId: await attach(world, "lunch") };
  }

  async function remoteEventBecamePersonal(world: World, name: string): Promise<void> {
    expect(await boundRows(world)).toEqual([]);
    const id = await personalEventId(world, "lunch");
    const { rows } = await admin.query(
      "SELECT properties->>'name' AS name, deleted_at FROM items WHERE tenant_id = $1 AND id = $2",
      [world.member.tenantId, id],
    );
    expect(rows[0]).toMatchObject({ name, deleted_at: null });
  }

  it.each([
    {
      what: "the member left the space",
      end: async (world: World) => {
        await runAsSystem("test", () => leaveSpace(pool, world.space, world.member.userId));
        await runQueuedPairingJobs(admin, pool, world.space);
      },
      change: true,
    },
    {
      what: "the member left and the provider changed nothing",
      end: async (world: World) => {
        await runAsSystem("test", () => leaveSpace(pool, world.space, world.member.userId));
        await runQueuedPairingJobs(admin, pool, world.space);
      },
      change: false,
    },
  ])("brings the remote event back as a personal Event after $what", async ({ end, change }) => {
    const { world, eventId } = await bound();
    await end(world);
    const before = await spaceItem(world, eventId);
    if (change) {
      world.fake.putEvent("work", lunch({ name: "Lunch (moved)", place: "Canteen" }, { etag: '"lunch-2"' }));
    }

    await pass(world);

    expect(await spaceItem(world, eventId)).toEqual(before);
    expect(await binding(world, eventId)).toMatchObject({ state: "ended" });
    await remoteEventBecamePersonal(world, change ? "Lunch (moved)" : "Lunch");
  });

  it("brings an event whose details are hidden meanwhile back with those of its stored version", async () => {
    const { world } = await bound();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.member.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    world.fake.putEvent("work", hiddenEvent(lunch({ timeTo: "14:00" })));

    await pass(world);

    await remoteEventBecamePersonal(world, "Lunch");
    const { rows } = await admin.query("SELECT properties FROM items WHERE id = $1", [
      await personalEventId(world, "lunch"),
    ]);
    const { properties } = itemRow.pick({ properties: true }).parse(rows[0]);
    expect(properties).toMatchObject({ place: "Canteen", timeTo: "14:00" });
  });

  it.each([
    {
      what: "the account is removed",
      lose: async (world: World) => {
        await runInTenant(world.member.tenantId, () =>
          removeMailbox(pool, world.accountId, { queueAffinity: createActionQueueAffinity() }),
        );
      },
    },
    {
      what: "Calendars are switched off",
      lose: async (world: World) => {
        const mailboxes = await databaseId(world.member.tenantId, "mailboxes");
        await runInTenant(world.member.tenantId, () =>
          chokePoint.updateItem(
            { databaseId: mailboxes, itemId: world.accountId, propertiesPatch: { calendarsEnabled: false } },
            world.member.userId,
            world.member.userId,
            USER_WRITER,
          ),
        );
      },
    },
    {
      what: "the provider no longer lists the calendar",
      lose: async (world: World) => {
        world.fake.removeCalendar("work");
        await pass(world);
      },
    },
  ])("ends the binding and leaves the space Event live when $what", async ({ lose }) => {
    const { world, eventId } = await bound();

    await lose(world);
    await runInTenant(world.member.tenantId, () =>
      handleCalendarAccountCleanupTask(pool, { accountItemId: world.accountId }),
    );

    expect(await binding(world, eventId)).toEqual({ state: "ended", ended: true });
    expect(await boundRows(world)).toEqual([]);
    const event = await spaceItem(world, eventId);
    expect(event.deleted).toBe(false);
    expect(event.properties.cancelled).toBeUndefined();
    expect(event.properties).toMatchObject({ name: "Lunch" });
  });
});

describe("an event whose details the calendar hides from the member", () => {
  pinServerDay("2026-12-01");

  type Properties = Record<string, unknown>;
  type GoogleEvent = CalendarHttpProviders["googleEvent"];

  const at = (day: string, time: string) => ({ dateTime: `${day}T${time}:00+01:00`, timeZone: "Europe/Prague" });
  const detailed = (id: string, summary: string, event: GoogleEvent): GoogleEvent => ({
    id,
    etag: `"${id}-1"`,
    status: "confirmed",
    visibility: "private",
    iCalUID: `${id}@google.com`,
    summary,
    location: `Place of ${summary}`,
    description: `Description of ${summary}`,
    source: { title: "Card", url: `https://example.test/${id}` },
    ...event,
  });
  const SERIES = "google-weekly";
  const [EXCEPTION_DAY, CANCELLED_DAY] = ["2026-12-09", "2026-12-16"] as const;
  const [OPENED_DAY, CHANGED_DAY] = ["2026-12-23", "2026-12-30"] as const;
  const instanceOf = (day: string) => ({
    id: `${SERIES}_${day}`,
    iCalUID: `${SERIES}@google.com`,
    recurringEventId: SERIES,
    originalStartTime: at(day, "09:00"),
  });
  const series = detailed(SERIES, "Weekly", {
    start: at("2026-12-02", "09:00"),
    end: at("2026-12-02", "09:30"),
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
  });
  const exception = detailed("", "Weekly (moved)", {
    ...instanceOf(EXCEPTION_DAY),
    start: at(EXCEPTION_DAY, "10:00"),
    end: at(EXCEPTION_DAY, "10:30"),
  });
  const cancelled = { ...instanceOf(CANCELLED_DAY), etag: '"cancelled"', status: "cancelled" };
  const own = detailed("google-own", "Own", { start: at("2026-12-04", "08:00"), end: at("2026-12-04", "08:30") });

  let worlds: ReturnType<typeof boundEventWorlds>;
  let providers: CalendarHttpProviders;
  let world: BoundWorld;

  beforeEach(async () => {
    worlds = boundEventWorlds(admin, pool);
    providers = new CalendarHttpProviders();
    providers.googleRole = "writer";
    providers.canViewPrivateItems = true;
    providers.changeAtProvider("google", { visibility: "private" });
    providers.changeAtProvider("graph", { sensitivity: "private" });
    useCalendarHttpProviders(pool, providers);
    world = await worlds.newWorld();
  });

  afterEach(() => useCalendarHttpProviders(pool, null));

  /** Syncs the person's HTTP account; the answer runs its next pass. */
  async function account(person: Person, name: HttpCalendarProviderName = "google") {
    const accountItemId = await syncHttpCalendarAccount(pool, person.tenantId, name);
    return async () => {
      const result = await runInTenant(person.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }));
      expect(result?.kind).toBe("applied");
    };
  }

  const attachOf = async (person: Person, remoteId: string) =>
    worlds.attach(world, person, await personalIdIn(person.tenantId, remoteId));

  const propertiesOf = async (itemId: string): Promise<Properties> => (await worlds.stored(itemId)).properties;
  const detailsOf = ({ name = null, place = null, description = null, url = null }: Properties) => ({
    name,
    place,
    description,
    url,
  });

  /** The stored version of the person's remote event, bound to a space Event or not. */
  async function snapshotIn(person: Person, remoteId: string): Promise<Properties> {
    const { rows } = await admin.query(
      `SELECT base_snapshot FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2
       UNION ALL SELECT base_snapshot FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2`,
      [person.tenantId, remoteId],
    );
    return boundRow.pick({ base_snapshot: true }).parse(rows[0]).base_snapshot;
  }

  /** The properties a new end does not change. */
  const withoutEnd = ({ time: _time, timeTo: _timeTo, icalSequence: _sequence, ...rest }: Properties) => rest;

  /** Changes every event of the Google calendar to end at `minute` of its hour, and otherwise as `change` says. */
  function changeGoogle(minute: string, change: GoogleEvent = {}): void {
    const ending = (event: GoogleEvent): GoogleEvent => {
      if (event.status === "cancelled") return event;
      const { dateTime } = z.object({ dateTime: z.string() }).parse(event.start);
      const end = { dateTime: `${dateTime.slice(0, 14)}${minute}:00+01:00`, timeZone: "Europe/Prague" };
      return { ...event, end, ...change, etag: `"${randomUUID()}"` };
    };
    providers.changeAtProvider("google", { end: ending(providers.googleEvent).end, ...change });
    providers.googleOthers = providers.googleOthers.map(ending);
  }

  /** What the next pass fetches: everything again after the change of the role, or the changed events alone. */
  function lowerGoogleRole(role: string, fetch: "full" | "incremental"): void {
    if (fetch === "full") providers.changeGoogleRole(role);
    else providers.googleRole = role;
  }

  const FETCHED = { full: ["expired", "full"], incremental: ["incremental"] } as const;
  const LOWERED = (["reader", "writerWithoutPrivateAccess"] as const).flatMap((role) =>
    (["full", "incremental"] as const).map((fetch) => ({ role, fetch })),
  );

  it.each(LOWERED)(
    "keeps its details in the space, in one exception of a series and in a personal Event: $role, $fetch fetch",
    async ({ role, fetch }) => {
      providers.googleOthers = [series, exception, cancelled, own];
      const pass = await account(world.a);
      const eventId = await attachOf(world.a, "google-dentist");
      const seriesId = await attachOf(world.a, SERIES);
      const [day] = await worlds.occurrencesOf(seriesId);
      if (day === undefined) throw new Error("The space series has no exception");
      const items = [eventId, seriesId, day.id, await personalIdIn(world.a.tenantId, "google-own")];
      const before = await Promise.all(items.map(propertiesOf));
      expect(before.map(detailsOf)).toEqual([
        { name: "Dentist", place: "Clinic", description: "<b>Bring</b> the card", url: "https://example.test/card" },
        ...[series, exception, own].map((event) => ({
          name: event.summary,
          place: event.location,
          description: event.description,
          url: z.object({ url: z.string() }).parse(event.source).url,
        })),
      ]);
      expect(before[1]).toMatchObject({
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
        exceptionDates: [`${CANCELLED_DAY}T09:00`],
      });
      providers.googleListings.length = 0;

      lowerGoogleRole(role, fetch);
      changeGoogle("45");
      await pass();

      expect(providers.googleListings).toEqual(FETCHED[fetch]);
      const after = await Promise.all(items.map(propertiesOf));
      expect(after.map(withoutEnd)).toEqual(before.map(withoutEnd));
      expect(after.map(({ timeTo }) => timeTo)).toEqual(["10:45", "09:45", "10:45", "08:45"]);
      expect((await worlds.occurrencesOf(seriesId)).map(({ id }) => id)).toEqual([day.id]);
      const writable = role === "writerWithoutPrivateAccess";
      expect(await worlds.bindings(world, eventId)).toMatchObject([
        { who: "a", role: "sourceOfTruth", state: "active", writable },
      ]);

      // The access comes back with a title that was changed meanwhile.
      changeGoogle("50", { summary: "Renamed" });
      providers.changeGoogleRole("writer");
      await pass();
      const names = (await Promise.all(items.map(propertiesOf))).map(({ name, timeTo }) => [name, timeTo]);
      expect(names).toEqual([
        ["Renamed", "10:50"],
        ["Renamed", "09:50"],
        ["Renamed", "10:50"],
        ["Renamed", "08:50"],
      ]);
    },
  );

  it.each([
    { role: "writer", visibility: "private" },
    { role: "reader", visibility: "default" },
  ])("applies a removed title for the role $role and the visibility $visibility", async ({ role, visibility }) => {
    providers.googleEvent = { ...providers.googleEvent, visibility };
    providers.googleOthers = [{ ...own, visibility }];
    const pass = await account(world.a);
    const items = [await attachOf(world.a, "google-dentist"), await personalIdIn(world.a.tenantId, "google-own")];

    providers.changeGoogleRole(role);
    changeGoogle("45", { summary: undefined });
    await pass();

    const [event, personal] = await Promise.all(items.map(propertiesOf));
    expect([event, personal].map((properties) => properties?.name ?? null)).toEqual([null, null]);
    expect(event).toMatchObject({ place: "Clinic", timeTo: "10:45" });
    expect(personal).toMatchObject({ place: "Place of Own", timeTo: "08:45" });
  });

  it("keeps its details when a reader's event is made private later", async () => {
    providers.googleEvent = { ...providers.googleEvent, visibility: "default" };
    const pass = await account(world.a);
    const eventId = await attachOf(world.a, "google-dentist");
    const before = await propertiesOf(eventId);
    providers.changeGoogleRole("reader");
    await pass();

    providers.changeAtProvider("google", { visibility: "private" });
    await pass();

    expect(await propertiesOf(eventId)).toEqual(before);
  });

  it.each(["full", "incremental"] as const)(
    "keeps the Event's title and place when an editor's observer loses them, and never brings its description: %s fetch",
    async (fetch) => {
      const icalUid = z.string().parse(providers.googleEvent.iCalUID);
      const fields = { name: "Dentist", place: "Clinic", date: "2026-11-25", timeFrom: "10:00", timeTo: "11:00" };
      const eventId = await worlds.attachRemote(
        world,
        world.a,
        remoteEvent("dentist", { ...fields, timeZone: "Europe/Prague" }, { icalUid }),
      );
      await worlds.writeThrough(world, world.a, true);
      const pass = await account(world.b);
      expect(await worlds.bindings(world, eventId)).toMatchObject([
        { who: "a", role: "sourceOfTruth" },
        { who: "b", role: "observer", state: "active", writable: true },
      ]);
      const expected = { name: "Dentist", place: "Clinic", description: null, url: null };
      expect(detailsOf(await propertiesOf(eventId))).toEqual(expected);

      lowerGoogleRole("writerWithoutPrivateAccess", fetch);
      changeGoogle("45");
      await pass();
      expect(detailsOf(await propertiesOf(eventId))).toEqual(expected);
      expect(await propertiesOf(eventId)).toMatchObject({ timeTo: "10:45" });

      providers.changeGoogleRole("writer");
      changeGoogle("50", { summary: "Renamed" });
      await pass();
      expect(detailsOf(await propertiesOf(eventId))).toEqual({ ...expected, name: "Renamed" });
    },
  );

  it("brings nothing of an observer's copy first seen hidden once its details are seen", async () => {
    const icalUid = z.string().parse(providers.googleEvent.iCalUID);
    const fields = { name: "Ours", date: "2026-11-25", timeFrom: "10:00", timeTo: "11:00", timeZone: "Europe/Prague" };
    const eventId = await worlds.attachRemote(world, world.a, remoteEvent("dentist", fields, { icalUid }));
    await worlds.writeThrough(world, world.a, true);
    providers.googleRole = "writerWithoutPrivateAccess";
    const pass = await account(world.b);

    providers.changeGoogleRole("writer");
    await pass();
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Ours", timeTo: "11:00" });
    expect((await propertiesOf(eventId)).place ?? null).toBeNull();

    providers.changeAtProvider("google", { summary: "Renamed" });
    await pass();
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Renamed" });
  });

  it("gives a new exception of a hidden series the series' text, and leaves the item a day already has its own", async () => {
    providers.googleOthers = [series];
    const pass = await account(world.a);
    const seriesId = await attachOf(world.a, SERIES);
    const { item: opened } = await worlds.openOccurrence(world, world.a, seriesId, OPENED_DAY);
    const { item: changed } = await worlds.openOccurrence(world, world.a, seriesId, CHANGED_DAY);
    await worlds.edit(world, world.a, seriesId, { name: "Ours" });
    await worlds.edit(world, world.a, changed.id, { name: "Our day", description: "Our notes" });
    const [openedText, changedText] = (await Promise.all([opened.id, changed.id].map(propertiesOf))).map(detailsOf);

    providers.googleRole = "reader";
    const later = (day: string) =>
      detailed("", "Theirs", { ...instanceOf(day), start: at(day, "11:00"), end: at(day, "11:30") });
    providers.googleOthers = [series, exception, later(OPENED_DAY), later(CHANGED_DAY)];
    await pass();

    const days = await worlds.occurrencesOf(seriesId);
    expect(days).toHaveLength(3);
    const seriesText = detailsOf(await propertiesOf(seriesId));
    expect(seriesText).toMatchObject({ name: "Ours", place: "Place of Weekly" });
    const created = days.find(({ id }) => id !== opened.id && id !== changed.id);
    expect(detailsOf(created?.properties ?? {})).toEqual(seriesText);
    expect(created?.properties).toMatchObject({ date: EXCEPTION_DAY, timeFrom: "10:00" });
    // Its stored version has the series' details at the provider, not the space's title.
    expect(await snapshotIn(world.a, instanceOf(EXCEPTION_DAY).id)).toMatchObject({
      fields: { ...seriesText, name: "Weekly" },
      detailsHidden: true,
    });
    expect(await propertiesOf(opened.id)).toMatchObject({ ...openedText, timeFrom: "11:00", timeTo: "11:30" });
    // The change that waits is merged with the exception by its push.
    expect(detailsOf(await propertiesOf(changed.id))).toEqual(changedText);
    expect(changedText).toMatchObject({ name: "Our day", description: "Our notes" });
  });

  it("gives a new exception of a hidden personal series its text here, and leaves the item a day already has its own", async () => {
    providers.googleOthers = [series];
    const pass = await account(world.a);
    const seriesId = await personalIdIn(world.a.tenantId, SERIES);
    const eventsDatabaseId = await databaseId(world.a.tenantId, EVENTS_MODULE_ID);
    const edit = (itemId: string, propertiesPatch: Properties) =>
      runInTenant(world.a.tenantId, () =>
        chokePoint.updateItem(
          { databaseId: eventsDatabaseId, itemId, propertiesPatch },
          world.a.userId,
          world.a.userId,
          USER_WRITER,
        ),
      );
    const { eventId: openedId } = await inTenant(world.a.tenantId, (client) =>
      ensureEventPage(client, `${seriesId}@${OPENED_DAY}`, { writer: USER_WRITER, actingUserId: world.a.userId }),
    );
    await edit(seriesId, { name: "Ours" });
    const openedText = detailsOf(await propertiesOf(openedId));
    expect(openedText).toMatchObject({ name: "Ours" });

    providers.googleRole = "reader";
    const later = { start: at(OPENED_DAY, "11:00"), end: at(OPENED_DAY, "11:30") };
    providers.googleOthers = [series, exception, detailed("", "Theirs", { ...instanceOf(OPENED_DAY), ...later })];
    await pass();

    expect(await propertiesOf(openedId)).toMatchObject({ ...openedText, timeFrom: "11:00", timeTo: "11:30" });
    const [created, ...others] = (await worlds.occurrencesOf(seriesId)).filter(({ id }) => id !== openedId);
    expect(others).toEqual([]);
    const seriesText = detailsOf(await propertiesOf(seriesId));
    expect(seriesText).toMatchObject({ name: "Ours", place: "Place of Weekly" });
    expect(created?.properties).toMatchObject({ ...seriesText, date: EXCEPTION_DAY, timeFrom: "10:00" });
    expect(await snapshotIn(world.a, instanceOf(EXCEPTION_DAY).id)).toMatchObject({
      fields: { ...seriesText, name: "Weekly" },
      detailsHidden: true,
    });
  });

  it("comes without a title when it is seen for the first time, and gets one once its details are seen", async () => {
    providers.googleRole = "reader";
    const pass = await account(world.a);
    const id = await personalIdIn(world.a.tenantId, "google-dentist");
    expect(detailsOf(await propertiesOf(id))).toEqual({ name: null, place: null, description: null, url: null });
    expect(await propertiesOf(id)).toMatchObject({ date: "2026-11-25", timeFrom: "10:00" });

    providers.changeGoogleRole("writer");
    await pass();
    expect(await propertiesOf(id)).toMatchObject({ name: "Dentist", place: "Clinic" });
  });

  it.each([
    { canViewPrivateItems: false, kept: true },
    { canViewPrivateItems: true, kept: false },
  ])(
    "keeps the details of a private Microsoft event: $kept when canViewPrivateItems is $canViewPrivateItems",
    async ({ canViewPrivateItems, kept }) => {
      const pass = await account(world.a, "graph");
      const eventId = await attachOf(world.a, "graph-review");
      const before = await propertiesOf(eventId);
      expect(before).toMatchObject({ name: "Review", place: "Room 4", timeTo: "15:30" });

      providers.canViewPrivateItems = canViewPrivateItems;
      providers.changeAtProvider("graph", {
        subject: "Renamed",
        location: { displayName: "Room 9" },
        end: { dateTime: "2026-11-24T14:45:00.0000000", timeZone: "UTC" },
      });
      await pass();

      const after = await propertiesOf(eventId);
      expect(after).toMatchObject({ timeTo: "15:45", description: before.description });
      expect([after.name, after.place]).toEqual(kept ? ["Review", "Room 4"] : ["Renamed", "Room 9"]);
    },
  );

  it.each(["google", "graph"] as const)(
    "takes no excluded day from a hidden series without its rule, and gives the space's back to no later answer: %s",
    async (name) => {
      const START = "2026-11-25T09:00";
      const icalUid = "team@provider.example";
      const seriesId = await worlds.attachRemote(
        world,
        world.a,
        weekly("weekly", { date: "2026-11-18", exceptionDates: [START] }, { icalUid }),
      );
      const isGoogle = name === "google";
      const cancelledDay = { id: "team-1125", originalStart: "2026-11-25T08:00:00Z", isCancelled: true };
      const day = { dateTime: "2026-11-25T08:00:00.0000000", timeZone: "UTC" };
      const instance = { ...cancelledDay, type: "occurrence", seriesMasterId: "graph-review", start: day, end: day };
      providers.googleRole = "writerWithoutPrivateAccess";
      providers.canViewPrivateItems = false;
      const team = { ...series, start: at("2026-11-18", "09:00"), end: at("2026-11-18", "09:30"), iCalUID: icalUid };
      providers.googleOthers = [team, { ...cancelled, originalStartTime: at("2026-11-25", "09:00") }];
      providers.changeAtProvider("graph", {
        type: "seriesMaster",
        iCalUId: icalUid,
        start: { dateTime: "2026-11-18T08:00:00.0000000", timeZone: "UTC" },
        end: { dateTime: "2026-11-18T08:30:00.0000000", timeZone: "UTC" },
      });
      providers.graphInstances = [instance];
      const pass = await account(world.b, name);
      await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
      await runQueuedPairingJobs(admin, pool, world.space);
      expect(await worlds.bindings(world, seriesId)).toMatchObject([
        { who: "a", state: "ended" },
        { who: "b", role: "sourceOfTruth", state: "active" },
      ]);
      expect(await snapshotIn(world.b, isGoogle ? SERIES : "graph-review")).toMatchObject({
        fields: { recurrenceRule: null, exceptionDates: null },
        detailsHidden: true,
      });

      providers.googleOthers = [{ ...team, etag: '"later"' }];
      providers.changeAtProvider("graph", {});
      providers.graphInstances = [{ ...instance, isCancelled: false }];
      await pass();

      expect(await propertiesOf(seriesId)).toMatchObject({
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
        exceptionDates: [START],
      });
    },
  );

  describe.each([{ of: "a space Event" }, { of: "a personal Event" }])("of $of", ({ of }) => {
    /** The member's item of the remote event: the space Event of their calendar, or their personal one. */
    async function itemOf(event: ReturnType<typeof remoteEvent>, others: ReturnType<typeof remoteEvent>[] = []) {
      if (of === "a space Event") return worlds.attachRemote(world, world.a, event, { others });
      for (const listed of [event, ...others]) world.a.fake.putEvent("work", listed);
      await worlds.pass(world.a);
      return personalIdIn(world.a.tenantId, event.remoteId);
    }

    it("keeps the participants, the account's answer and the UID in the stored version, and takes the alert", async () => {
      const person = (name: string) => ({ email: `${name}@example.test`, name, role: null, status: "ACCEPTED" });
      const known = {
        organizer: person("olga"),
        attendees: [person("me")],
        selfStatus: "accepted",
        guestsCanInviteOthers: false,
        icalUid: "lunch@provider.example",
      };
      await itemOf(lunch({ alertMinutes: 15 }));
      world.a.fake.putEvent("work", lunch({ alertMinutes: 15 }, { ...known, etag: '"known"' }));
      await worlds.pass(world.a);

      world.a.fake.putEvent("work", {
        ...hiddenEvent(lunch({ alertMinutes: 5 })),
        selfStatus: null,
        guestsCanInviteOthers: null,
        icalUid: null,
        sequence: 4,
      });
      await worlds.pass(world.a);

      const stored = await snapshotIn(world.a, "lunch");
      expect(stored).toMatchObject({ ...known, sequence: 4, fields: { name: "Lunch", alertMinutes: 5 } });
      expect(stored).not.toHaveProperty("detailsHidden");
    });

    it.each([
      {
        what: "takes the rule and the excluded days an answer names",
        changed: { recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE", exceptionDates: ["2026-12-30T09:00"] },
        expected: { recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE", exceptionDates: ["2026-12-30T09:00"] },
      },
      {
        what: "keeps them at the new start an answer without a rule gives",
        changed: { timeFrom: "11:00", timeTo: "11:30" },
        expected: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE", exceptionDates: ["2026-12-16T11:00"] },
      },
    ])("$what", async ({ changed, expected }) => {
      const seriesId = await itemOf(weekly("weekly", { exceptionDates: ["2026-12-16T09:00"] }));

      const hidden = hiddenEvent(weekly("weekly", changed));
      world.a.fake.putEvent("work", { ...hidden, fields: { ...hidden.fields, ...changed } });
      await worlds.pass(world.a);

      expect(await propertiesOf(seriesId)).toMatchObject({ name: "Weekly", place: "Room A", ...expected });
    });

    it.each([{ listed: true }, { listed: false }])(
      "finds an exception set back to its series by the rule it knows, series listed with it: $listed",
      async ({ listed }) => {
        const DAY = "2026-12-09";
        const event = weekly("weekly");
        const seriesId = await itemOf(event, [exceptionOf("weekly", DAY)]);
        const [day] = await worlds.occurrencesOf(seriesId);
        if (day === undefined) throw new Error("The series has no exception");
        expect(day.properties).toMatchObject({ timeFrom: "10:00" });
        world.a.fake.putEvent("work", hiddenEvent(event));
        if (!listed) await worlds.pass(world.a);

        world.a.fake.deleteEvent("work", `weekly-${DAY}`);
        await worlds.pass(world.a);

        const { deleted, properties } = await worlds.stored(day.id);
        expect({ deleted, cancelled: properties.cancelled ?? null, timeFrom: properties.timeFrom }).toEqual({
          deleted: false,
          cancelled: null,
          timeFrom: "09:00",
        });
      },
    );
  });
});
