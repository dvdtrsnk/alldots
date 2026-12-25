import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { takeOverSpaceEventSource } from "../calendar/calendarSourceTakeover.js";
import {
  CalendarSyncConsentRequiredError,
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapterRegistry,
} from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { clearCalendarSyncCredentialRefusal } from "../calendar/sync/calendarSyncStore.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, setMembershipRole } from "../tenancy/membershipsStore.js";
import { deleteSpace } from "../tenancy/spaceDeletion.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
  withoutDeletions,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import {
  CALDAV_SERIES_ID,
  calendarResource,
  linesOf,
  syncedCalDavSeries,
  veventsOf,
  WEEKLY,
} from "../testSupport/calDavSeries.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

// A member's sync pass whose bound events change under it: a binding that ends while the pass runs or before one that
// stops early, an event that becomes bound between the pass's steps, a push that waited for the account, a member's
// change that waits for its push, and the locks a pass shares with an ending and a late takeover.

type Hook = (client?: PoolClient) => Promise<unknown>;

const HOOKS = vi.hoisted(() => {
  const waiting = new Map<string, Hook>();
  return {
    /** Runs `hook` once, the next time the production code reaches `point`. */
    at: (point: HookPoint, hook: Hook) => waiting.set(point, hook),
    /** Whether the hook of `point` has not run. */
    waits: (point: HookPoint) => waiting.has(point),
    reset: () => waiting.clear(),
    run: async (point: HookPoint, client?: PoolClient) => {
      const hook = waiting.get(point);
      waiting.delete(point);
      await hook?.(client);
    },
  };
});

type HookPoint =
  | "afterPrepare"
  | "beforeSpaceStep"
  | "afterSpaceStep"
  | "beforeExceptionPushResumes"
  | "beforeSpaceResumes"
  | "beforeMove"
  | "beforeMembershipEnds"
  | "afterMembershipEnds"
  | "beforeSuccessor";

vi.mock("../calendar/sync/boundEventPairing.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPairing.js")>();
  return {
    ...original,
    // The first step of a pass after its prepare step committed, when an event may be paired.
    findSpaceEventsByUid: async (...args: Parameters<typeof original.findSpaceEventsByUid>) => {
      await HOOKS.run("afterPrepare");
      return original.findSpaceEventsByUid(...args);
    },
  };
});

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      await HOOKS.run("beforeSpaceStep");
      try {
        return await original.applyBoundChangeInSpace(...args);
      } finally {
        await HOOKS.run("afterSpaceStep");
      }
    },
    resumeExceptionPush: async (...args: Parameters<typeof original.resumeExceptionPush>) => {
      await HOOKS.run("beforeExceptionPushResumes");
      return original.resumeExceptionPush(...args);
    },
  };
});

vi.mock("../calendar/sync/boundEventPushStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPushStore.js")>();
  return {
    ...original,
    // The step of a pass that resumes the waiting pushes of one space.
    listAccountWaitingBoundEventPushes: async (
      ...args: Parameters<typeof original.listAccountWaitingBoundEventPushes>
    ) => {
      await HOOKS.run("beforeSpaceResumes");
      return original.listAccountWaitingBoundEventPushes(...args);
    },
  };
});

vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    // An attach holds the personal Events and checked their exceptions.
    bindEventRemoteStates: async (...args: Parameters<typeof original.bindEventRemoteStates>) => {
      const [client] = args;
      await HOOKS.run("beforeMove", "release" in client ? client : undefined);
      return original.bindEventRemoteStates(...args);
    },
  };
});

vi.mock("../calendar/calendarBindingStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/calendarBindingStore.js")>();
  return {
    ...original,
    // A late takeover holds the Event's source rows and the Event, and asks for its successor next.
    takeOverEndedSource: async (...args: Parameters<typeof original.takeOverEndedSource>) => {
      await HOOKS.run("beforeSuccessor", args[0]);
      return original.takeOverEndedSource(...args);
    },
  };
});

vi.mock("../tenancy/membershipsStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tenancy/membershipsStore.js")>();
  return {
    ...original,
    // A leave holds the membership, and commits once this is done.
    endMembership: async (...args: Parameters<typeof original.endMembership>) => {
      await HOOKS.run("beforeMembershipEnds", args[0]);
      const ended = await original.endMembership(...args);
      await HOOKS.run("afterMembershipEnds", args[0]);
      return ended;
    },
  };
});

const DAY = "2026-12-10";
const at = (timeFrom: string, timeTo: string) => ({ timeFrom, timeTo });
const NOON = at("12:00", "13:00");
const ONE = at("13:00", "14:00");
const TWO = at("14:00", "15:00");

/** An event of 10 December, 12:00-13:00 unless `fields` say otherwise, with an ETag of its own on each call. */
const timed = (
  remoteId: string,
  name: string,
  fields: Partial<Parameters<typeof remoteEvent>[1]> = {},
  extra: Parameters<typeof remoteEvent>[2] = {},
) => remoteEvent(remoteId, { name, date: DAY, ...NOON, ...fields }, { etag: `"${randomUUID()}"`, ...extra });

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  worlds = boundEventWorlds(admin, pool);
});

afterEach(() => HOOKS.reset());

afterAll(async () => {
  await pool.end();
});

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

/** The person's personal Event of the remote event. */
async function personalEventId(person: Person, remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [person.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

const personalStateCount = (person: Person, remoteIds: readonly string[]) =>
  count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1 AND remote_id = ANY($2)", [
    person.tenantId,
    remoteIds,
  ]);

async function attach(space: string, person: Person, remoteId: string): Promise<string> {
  const { eventId } = await attachEventToSpace(pool, {
    userId: person.userId,
    eventId: await personalEventId(person, remoteId),
    spaceId: space,
    projectId: null,
    privateDetails: false,
  });
  return eventId;
}

/** What another request or worker does while a pass or a push of this test runs. */
const meanwhile = <T>(work: () => Promise<T>): Promise<T> => runDetachedAsSystem("test", work);

const leave = (world: BoundWorld, person: Person) => meanwhile(() => leaveSpace(pool, world.space, person.userId));

/** One pass whose batches hold one event each; `interrupt` runs once the batch of number `after` committed. */
function steppedPass(person: Person, interrupt?: () => Promise<unknown>, after = 1) {
  return runInTenant(person.tenantId, () =>
    handleCalendarAccountSyncTask(
      pool,
      { accountItemId: person.accountId },
      {
        adapters: person.fake.registry(),
        batchEvents: 1,
        afterBatch: async (batch) => {
          if (batch === after) await interrupt?.();
        },
      },
    ),
  );
}

const accountRow = z.object({ status: z.string(), last_error_code: z.string().nullable() });

async function accountState(person: Person) {
  const { rows } = await admin.query(
    "SELECT status, last_error_code FROM calendar_account_sync_state WHERE account_item_id = $1",
    [person.accountId],
  );
  return accountRow.parse(rows[0]);
}

async function cursors(person: Person) {
  const { rows } = await admin.query(
    "SELECT remote_id, sync_token FROM calendar_remote_state WHERE tenant_id = $1 ORDER BY remote_id",
    [person.tenantId],
  );
  return z.array(z.object({ remote_id: z.string(), sync_token: z.string().nullable() })).parse(rows);
}

async function personalEventsDatabaseId(person: Person): Promise<string> {
  const database = await worlds.inTenant(person.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (database === null) throw new Error("The person's tenant has no Events database");
  return database.id;
}

/** The names of the person's live personal Events, apart from the fixture's. */
async function personalNames(person: Person): Promise<string[]> {
  const { rows } = await admin.query(
    `SELECT properties->>'name' AS name FROM items
      WHERE tenant_id = $1 AND database_id = $2 AND deleted_at IS NULL AND properties->>'name' <> 'Unrelated'
      ORDER BY 1`,
    [person.tenantId, await personalEventsDatabaseId(person)],
  );
  return z
    .array(z.object({ name: z.string() }))
    .parse(rows)
    .map((row) => row.name);
}

async function itemVersions(person: Person): Promise<unknown[]> {
  const { rows } = await admin.query("SELECT id, version FROM items WHERE tenant_id = $1 ORDER BY id", [
    person.tenantId,
  ]);
  return rows;
}

const PUSH_JOB = "calendar-bound-event-push:";

/** The space Events with a queued push. */
async function queuedPushes(world: BoundWorld): Promise<string[]> {
  const { rows } = await admin.query(
    `SELECT key FROM graphile_worker._private_jobs WHERE key LIKE $1 || '%' AND payload->>'tenantId' = $2 ORDER BY key`,
    [PUSH_JOB, world.space],
  );
  return z
    .array(z.object({ key: z.string() }))
    .parse(rows)
    .map((row) => row.key.slice(PUSH_JOB.length));
}

/** Takes the Event's queued push from the queue, as a worker does; an Event without one fails the test. */
async function dropQueuedPush(eventItemId: string): Promise<void> {
  const removed = await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
    `${PUSH_JOB}${eventItemId}`,
  ]);
  requireAffectedRows(removed, "the Event's queued push");
}

/** The ETag of the provider's version the person's tenant holds of a bound event. */
async function storedEtag(person: Person, remoteId: string): Promise<string | null> {
  const { rows } = await admin.query(
    "SELECT etag FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [person.tenantId, remoteId],
  );
  return z.object({ etag: z.string().nullable() }).parse(rows[0]).etag;
}

/** Runs the Event's queued push. */
async function runQueuedPush(
  world: BoundWorld,
  source: Person,
  eventItemId: string,
  adapters: CalendarSyncAdapterRegistry = source.fake.registry(),
) {
  await dropQueuedPush(eventItemId);
  return runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters }));
}

const putsOf = (person: Person) => person.fake.writes.filter((write) => write.kind === "put").length;

const overwrittenNotices = (eventId: string) =>
  count("SELECT count(*)::int AS n FROM notifications WHERE kind = 'calendar_change_overwritten' AND source_id = $1", [
    eventId,
  ]);

const propertiesOf = async (itemId: string) => (await worlds.stored(itemId)).properties;

describe("a pass of a member whose bindings ended", () => {
  it.each([
    { what: "stops after its prepare step", batch: 0, superseded: false },
    { what: "is superseded after its prepare step", batch: 0, superseded: true },
    { what: "stops after its first batch", batch: 1, superseded: false },
    { what: "is superseded after its first batch", batch: 1, superseded: true },
    { what: "stops between the two events", batch: 2, superseded: false },
    { what: "is superseded between the two events", batch: 2, superseded: true },
  ])("leaves the events of the space to a later pass when it $what", async ({ batch, superseded }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, timed("one", "One"));
    await worlds.attachRemote(world, a, timed("two", "Two"));
    await worlds.attachRemote(world, a, timed("gone", "Gone"));
    await leave(world, a);
    a.fake.deleteEvent("work", "gone");
    const interrupt = superseded
      ? () => meanwhile(() => worlds.pass(a))
      : () => Promise.reject(new Error("the worker stopped"));
    if (batch === 0) HOOKS.at("afterPrepare", interrupt);

    const interrupted = steppedPass(a, interrupt, batch);
    if (superseded) expect(await interrupted).toEqual({ kind: "superseded" });
    else await expect(interrupted).rejects.toThrow("the worker stopped");
    await worlds.pass(a);

    expect(a.fake.fetches.at(-1)?.cursor).not.toBeNull();
    expect(await personalNames(a)).toEqual(["One", "Two"]);
    expect(await worlds.boundStates(a)).toEqual([]);
  });

  it.each([
    {
      what: "a new exception meets a member who left after the prepare step",
      end: "leave",
      change: (person: Person) => {
        person.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { name: "New" }));
      },
      names: ["Earlier", "New", "Weekly"],
    },
    {
      what: "two new exceptions meet a space that is being deleted",
      end: "delete",
      change: (person: Person) => {
        person.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { name: "New" }));
        person.fake.putEvent("work", exceptionOf("weekly", "2026-12-23", { name: "New too" }));
      },
      names: ["Earlier", "New", "New too", "Weekly"],
    },
    {
      what: "a changed exception meets a space that is being deleted",
      end: "delete",
      change: (person: Person) => {
        person.fake.putEvent("work", exceptionOf("weekly", "2026-12-16", { name: "Earlier (moved)" }));
      },
      names: ["Earlier (moved)", "Weekly"],
    },
  ])("takes the whole series back in the same pass when $what", async ({ end, change, names }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-16", { name: "Earlier" })],
    });
    expect(await personalNames(a)).toEqual([]);
    change(a);
    if (end === "leave") {
      HOOKS.at("beforeSpaceStep", () => leave(world, a));
    } else {
      await meanwhile(() =>
        deleteSpace(pool, { spaceId: world.space, actorUserId: world.owner.userId, confirmName: "Family" }),
      );
    }

    await worlds.pass(a);

    expect(HOOKS.waits("beforeSpaceStep")).toBe(false);
    expect(await personalNames(a)).toEqual(names);
    expect(await worlds.boundStates(a)).toEqual([]);
    const versions = await itemVersions(a);
    await worlds.pass(a);
    await worlds.forgetCursors(a);
    await worlds.pass(a);
    expect(await itemVersions(a)).toEqual(versions);
  });

  it.each([
    { what: "an event", event: () => timed("one", "One"), others: [] },
    {
      what: "a series with an exception",
      event: () => weekly("one"),
      others: [exceptionOf("one", "2026-12-09")],
    },
  ])("deletes the state of $what the provider deleted when its binding ended", async ({ event, others }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, event(), { others });
    for (const { remoteId } of [...others, { remoteId: "one" }]) a.fake.deleteEvent("work", remoteId);
    HOOKS.at("beforeSpaceStep", () => leave(world, a));

    await worlds.pass(a);

    expect(HOOKS.waits("beforeSpaceStep")).toBe(false);
    expect(await worlds.boundStates(a)).toEqual([]);
    expect(await personalNames(a)).toEqual([]);
    expect((await propertiesOf(eventId)).cancelled).toBeUndefined();
  });

  it("takes the event back when the member is just leaving, and does not fail", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, timed("one", "One"));
    a.fake.putEvent("work", timed("one", "One (moved)"));
    let leaving: Promise<unknown> = Promise.resolve();
    HOOKS.at("beforeSpaceStep", async () => {
      await new Promise<void>((ended, failed) => {
        HOOKS.at("afterMembershipEnds", async (client) => {
          ended();
          // The pass has read the membership, which still counts, and waits for the end of it.
          if (client !== undefined) await waitForBackendBlockedBy(admin, await backendPid(client));
        });
        leaving = leave(world, a);
        leaving.catch(failed);
      });
    });

    await worlds.pass(a);
    await leaving;

    expect(HOOKS.waits("afterMembershipEnds")).toBe(false);
    expect(await personalNames(a)).toEqual(["One (moved)"]);
    expect(await worlds.boundStates(a)).toEqual([]);
  });

  it("forgets the state of an event an Event rule refuses as a personal one", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, timed("one", "One"));
    await leave(world, a);
    a.fake.putEvent("work", timed("one", "One", at("14:00", "13:00")));

    expect(await steppedPass(a)).toMatchObject({ kind: "applied", skippedEvents: 1 });

    expect(await worlds.boundStates(a)).toEqual([]);
    expect(await personalNames(a)).toEqual([]);
  });

  it("follows only the Event of another space the series is paired with after the member left the first", async () => {
    const world = await worlds.newWorld();
    const { owner, a, b } = world;
    const uid = { icalUid: "shared-weekly@provider.example" };
    const listed = (series: string) => [
      weekly(series, {}, uid),
      exceptionOf(series, "2026-12-09", {}, uid),
      exceptionOf(series, "2026-12-16", {}, uid),
    ];
    // The owner's copy is another space's before the first space has the Event, so it is not paired with that one.
    const second = await createSpace(pool, { ownerUserId: owner.userId, name: "Club" });
    for (const event of listed("owner-weekly")) owner.fake.putEvent("work", event);
    await worlds.pass(owner);
    const clubSeries = await attach(second, owner, "owner-weekly");
    const [master, ...exceptions] = listed("a-weekly");
    if (master === undefined) throw new Error("The series has no master");
    const familySeries = await worlds.attachRemote(world, a, master, { others: exceptions });
    for (const event of listed("b-weekly")) b.fake.putEvent("work", event);
    await worlds.pass(b);
    expect((await worlds.boundStates(b)).map((state) => state.spaceEventId)).toContain(familySeries);
    await leave(world, b);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, second, b.userId, "editor")),
    );

    await worlds.pass(b);

    const clubItems = [clubSeries, ...(await worlds.occurrencesOf(clubSeries)).map((item) => item.id)];
    const states = await worlds.boundStates(b);
    expect(states.map((state) => state.remoteId)).toEqual(["b-weekly", "b-weekly-2026-12-09", "b-weekly-2026-12-16"]);
    expect(states.map((state) => state.spaceEventId).sort()).toEqual([...clubItems].sort());
    expect(await personalNames(b)).toEqual([]);
  });

  it("keeps an exception of a series paired with another space's when the pass ends before the space has it", async () => {
    const world = await worlds.newWorld();
    const { owner, a } = world;
    const uid = { icalUid: "kept-weekly@provider.example" };
    const second = await createSpace(pool, { ownerUserId: owner.userId, name: "Club" });
    owner.fake.putEvent("work", weekly("owner-weekly", {}, uid));
    await worlds.pass(owner);
    const clubSeries = await attach(second, owner, "owner-weekly");
    await worlds.writeThrough({ ...world, space: second }, owner, true);
    await worlds.attachRemote(world, a, weekly("a-weekly", {}, uid), {
      others: [exceptionOf("a-weekly", "2026-12-09", {}, uid)],
    });
    await leave(world, a);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, second, a.userId, "editor")),
    );
    HOOKS.at("beforeSpaceStep", () => Promise.reject(new Error("the worker stopped")));
    await expect(worlds.pass(a)).rejects.toThrow("the worker stopped");
    expect((await worlds.boundStates(a)).map((state) => state.remoteId)).toEqual(["a-weekly", "a-weekly-2026-12-09"]);

    await worlds.pass(a);

    const [exception] = await worlds.occurrencesOf(clubSeries);
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: "a-weekly", spaceEventId: clubSeries },
      { calendar: "work", remoteId: "a-weekly-2026-12-09", spaceEventId: exception?.id },
    ]);
    expect(await personalNames(a)).toEqual([]);
  });

  it.each([
    { what: "has another one", replaced: true },
    { what: "has none", replaced: false },
  ])("drops an exception the space never got when a series that $what takes over", async ({ replaced }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const uid = { icalUid: "dropped-weekly@provider.example" };
    const seriesId = await worlds.attachRemote(world, a, weekly("first", {}, uid));
    a.fake.deleteEvent("work", "first");
    a.fake.putEvent("work", weekly("second", {}, uid));
    a.fake.putEvent("work", exceptionOf("second", "2026-12-09", {}, uid));
    HOOKS.at("beforeSpaceStep", () => Promise.reject(new Error("the worker stopped")));
    await expect(worlds.pass(a)).rejects.toThrow("the worker stopped");
    expect((await worlds.boundStates(a)).map((state) => state.remoteId)).toEqual(["second", "second-2026-12-09"]);
    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);

    a.fake.deleteEvent("work", "second");
    a.fake.deleteEvent("work", "second-2026-12-09");
    a.fake.putEvent("work", weekly("third", {}, uid));
    if (replaced)
      a.fake.putEvent("work", exceptionOf("third", "2026-12-09", { timeFrom: "11:00", timeTo: "12:00" }, uid));
    await worlds.pass(a);
    await worlds.pass(a);

    const occurrences = await worlds.occurrencesOf(seriesId);
    expect(occurrences.map((item) => item.properties.timeFrom)).toEqual(replaced ? ["11:00"] : []);
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: "third", spaceEventId: seriesId },
      ...occurrences.map(({ id }) => ({ calendar: "work", remoteId: "third-2026-12-09", spaceEventId: id })),
    ]);
    expect((await worlds.stored(seriesId)).properties.cancelled ?? null).toBeNull();
    expect(await personalNames(a)).toEqual([]);
  });

  it("follows only the new Event of a series attached elsewhere before a pass took back its exception", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, weekly("weekly"), { others: [exceptionOf("weekly", "2026-12-09")] });
    await leave(world, a);
    await expect(steppedPass(a, () => Promise.reject(new Error("the worker stopped")))).rejects.toThrow(
      "the worker stopped",
    );
    const again = await attach(await createSpace(pool, { ownerUserId: a.userId, name: "Club" }), a, "weekly");

    await worlds.pass(a);

    const [exception] = await worlds.occurrencesOf(again);
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: "weekly", spaceEventId: again },
      { calendar: "work", remoteId: "weekly-2026-12-09", spaceEventId: exception?.id },
    ]);
    expect(await personalNames(a)).toEqual([]);
  });
});

describe("an event that becomes bound while a pass runs", () => {
  /** The pass is superseded with its cursors and the account's state as they were; the next pass is applied. */
  async function supersededBy(person: Person, bind: () => Promise<unknown>): Promise<void> {
    const before = { cursors: await cursors(person), account: await accountState(person) };
    let bound = false;
    const result = await steppedPass(person, async () => {
      await meanwhile(bind);
      bound = true;
    });
    expect(bound).toBe(true);
    expect(result).toEqual({ kind: "superseded" });
    expect({ cursors: await cursors(person), account: await accountState(person) }).toEqual(before);
    await worlds.pass(person);
  }

  it("stays bound when a full pass lists it and its exception after it was attached", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    a.fake.putEvent("work", weekly("weekly"));
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await worlds.pass(a);
    await worlds.forgetCursors(a);
    let seriesId = "";

    await supersededBy(a, async () => {
      seriesId = await attach(world.space, a, "weekly");
    });

    const [exception] = await worlds.occurrencesOf(seriesId);
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: "weekly", spaceEventId: seriesId },
      { calendar: "work", remoteId: "weekly-2026-12-09", spaceEventId: exception?.id },
    ]);
    expect(await personalStateCount(a, ["weekly", "weekly-2026-12-09"])).toBe(0);
    expect(await personalNames(a)).toEqual([]);
  });

  it.each([
    {
      what: "change",
      make: (person: Person) => person.fake.putEvent("work", timed("shared", "Shared (moved)")),
      result: { name: "Shared (moved)" },
      states: 1,
    },
    {
      what: "deletion",
      make: (person: Person) => person.fake.deleteEvent("work", "shared"),
      result: { name: "Shared", cancelled: true },
      states: 0,
    },
  ])("gets the provider's $what the pass carried in the next pass", async ({ what, make, result, states }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    a.fake.putEvent("work", timed("first", "First"));
    a.fake.putEvent("work", timed("shared", "Shared"));
    await worlds.pass(a);
    // The pass handles its deletions before anything else, so the event of the first batch goes the same way.
    if (what === "deletion") a.fake.deleteEvent("work", "first");
    else a.fake.putEvent("work", timed("first", "First (moved)"));
    make(a);
    let eventId = "";

    await supersededBy(a, async () => {
      eventId = await attach(world.space, a, "shared");
    });

    expect(a.fake.fetches.at(-1)?.cursor).not.toBeNull();
    await worlds.passUntilDecided(a);
    expect(await propertiesOf(eventId)).toMatchObject(result);
    expect(await worlds.boundStates(a)).toHaveLength(states);
    expect(await personalStateCount(a, ["shared"])).toBe(0);
  });

  it("takes along a new exception whose batch meets the attach that is moving its series", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    a.fake.putEvent("work", weekly("weekly"));
    await worlds.pass(a);
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    let passing: Promise<unknown> = Promise.resolve();
    HOOKS.at("beforeMove", async (client) => {
      passing = meanwhile(() => steppedPass(a));
      if (client !== undefined) await waitForBackendBlockedBy(admin, await backendPid(client));
    });

    const [attached] = await Promise.allSettled([meanwhile(() => attach(world.space, a, "weekly"))]);
    expect(await passing).toEqual({ kind: "superseded" });
    if (attached.status === "rejected") throw attached.reason;
    await worlds.pass(a);

    const [exception] = await worlds.occurrencesOf(attached.value);
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: "weekly", spaceEventId: attached.value },
      { calendar: "work", remoteId: "weekly-2026-12-09", spaceEventId: exception?.id },
    ]);
    expect(await personalNames(a)).toEqual([]);
    expect(await accountState(a)).toEqual({ status: "ok", last_error_code: null });
  });

  /**
   * The first of the person's weekly series, made one by one, whose exception of 9 December sorts before it by id. An id
   * is random, so each has an even chance.
   */
  async function seriesAfterItsException(person: Person): Promise<{ remoteId: string; seriesId: string }> {
    for (let n = 1; n <= 40; n += 1) {
      const remoteId = `weekly-${n}`;
      const uid = { icalUid: `${person.tenantId}-${n}@provider.example` };
      person.fake.putEvent("work", weekly(remoteId, {}, uid));
      person.fake.putEvent("work", exceptionOf(remoteId, "2026-12-09", {}, uid));
      await worlds.pass(person);
      const seriesId = await personalEventId(person, remoteId);
      if ((await personalEventId(person, `${remoteId}-2026-12-09`)) < seriesId) return { remoteId, seriesId };
    }
    throw new Error("No exception sorts before its series");
  }

  /**
   * Runs a pass with a change of the exception and, once its batch waits for the series, `move`, which then waits
   * behind it.
   */
  async function overlapBatch<T>(
    person: Person,
    { remoteId, seriesId }: { remoteId: string; seriesId: string },
    move: () => Promise<T>,
  ): Promise<T> {
    const event = person.fake.event("work", `${remoteId}-2026-12-09`);
    const fields = { ...event.fields, name: "Weekly (moved)" };
    person.fake.putEvent("work", { ...event, etag: `"${randomUUID()}"`, fields });
    const eventsDatabaseId = await personalEventsDatabaseId(person);
    const held = await holdTransaction(
      (fn) => runInTenant(person.tenantId, fn),
      pool,
      (client) => lockItemById(client, eventsDatabaseId, seriesId),
    );
    const passing = outcomeOf(meanwhile(() => worlds.pass(person)));
    const passPid = await waitForBackendBlockedBy(admin, held.pid);
    const moving = meanwhile(move);
    const moved = outcomeOf(moving);
    await waitForBackendBlockedBy(admin, passPid);
    held.release();
    await held.done;
    expect([await passing, await moved]).toEqual(["committed", "committed"]);
    return moving;
  }

  it("is attached while a batch changes its exception, which sorts before it", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const series = await seriesAfterItsException(a);

    const eventId = await overlapBatch(a, series, () => attach(world.space, a, series.remoteId));

    const [exception] = await worlds.occurrencesOf(eventId);
    expect(exception?.properties).toMatchObject({ name: "Weekly (moved)" });
    expect(await worlds.boundStates(a)).toEqual([
      { calendar: "work", remoteId: series.remoteId, spaceEventId: eventId },
      { calendar: "work", remoteId: `${series.remoteId}-2026-12-09`, spaceEventId: exception?.id },
    ]);
  });

  it("is paired while a batch changes its exception, which sorts before it", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const series = await seriesAfterItsException(b);
    const { icalUid } = b.fake.event("work", series.remoteId);
    const uid = { icalUid };
    const eventId = await worlds.attachRemote(world, a, weekly("weekly-a", {}, uid), {
      others: [exceptionOf("weekly-a", "2026-12-09", {}, uid)],
    });

    await overlapBatch(b, series, () =>
      runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { eventId })),
    );

    const [exception] = await worlds.occurrencesOf(eventId);
    expect(await worlds.boundStates(b)).toEqual([
      { calendar: "work", remoteId: series.remoteId, spaceEventId: eventId },
      { calendar: "work", remoteId: `${series.remoteId}-2026-12-09`, spaceEventId: exception?.id },
    ]);
  });

  it("applies a batch again that deadlocks with a transaction holding its exception and then its series", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    a.fake.putEvent("work", weekly("weekly"));
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await worlds.pass(a);
    await leave(world, a);
    // The batch also takes back an event whose binding ended.
    a.fake.putEvent("work", timed("lunch", "Lunch (moved)"));
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { name: "Weekly (moved)" }));
    const eventsDatabaseId = await personalEventsDatabaseId(a);
    const seriesId = await personalEventId(a, "weekly");
    const exceptionId = await personalEventId(a, "weekly-2026-12-09");
    let passing: Promise<unknown> = Promise.resolve();

    await worlds.inTenant(a.tenantId, async (client) => {
      await lockItemById(client, eventsDatabaseId, exceptionId);
      passing = outcomeOf(meanwhile(() => worlds.pass(a)));
      await waitForBackendBlockedBy(admin, await backendPid(client));
      // Closes the cycle; the batch has waited longer, so it is the one that Postgres ends.
      await lockItemById(client, eventsDatabaseId, seriesId);
    });

    expect(await passing).toBe("committed");
    expect(await accountState(a)).toEqual({ status: "ok", last_error_code: null });
    expect(await personalNames(a)).toEqual(["Lunch (moved)", "Weekly", "Weekly (moved)"]);
    expect(await worlds.boundStates(a)).toEqual([]);
  });

  it("stays bound when the pairing job of another member's attach binds it", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const uid = { icalUid: "shared@provider.example" };
    b.fake.putEvent("work", timed("shared-b", "Shared", {}, uid));
    await worlds.pass(b);
    const eventId = await worlds.attachRemote(world, a, timed("shared-a", "Shared", {}, uid));
    const pair = () =>
      meanwhile(() => runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { eventId })));
    await worlds.forgetCursors(b);

    await supersededBy(b, pair);

    const bound = [{ calendar: "work", remoteId: "shared-b", spaceEventId: eventId }];
    expect(await worlds.boundStates(b)).toEqual(bound);
    expect(await personalStateCount(b, ["shared-b"])).toBe(0);
    await pair();
    expect(await worlds.boundStates(b)).toEqual(bound);
  });

  it("stays bound when the member accepts the proposal to merge it", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch-a", "Team lunch"));
    b.fake.putEvent("work", timed("lunch-b", "Team lunch"));
    await worlds.pass(b);
    await worlds.forgetCursors(b);

    await supersededBy(b, () => worlds.acceptMerge(b, eventId));

    expect(await worlds.boundStates(b)).toEqual([{ calendar: "work", remoteId: "lunch-b", spaceEventId: eventId }]);
    expect(await personalNames(b)).toEqual([]);
  });

  it("does not stop the pass for an exception that stayed personal when its series was attached", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    a.fake.putEvent("work", weekly("weekly"));
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09"));
    await worlds.pass(a);
    const exceptionId = await personalEventId(a, "weekly-2026-12-09");
    const eventsDatabaseId = await personalEventsDatabaseId(a);
    await runInTenant(a.tenantId, () =>
      chokePoint.softDeleteItem(eventsDatabaseId, exceptionId, a.userId, { writerKind: "user" }),
    );
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("The provider keeps the exception");
    expect(
      await runInTenant(a.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId: exceptionId }, { adapters: a.fake.registry() }),
      ),
    ).toMatchObject({ kind: "failed" });
    await attach(world.space, a, "weekly");
    a.fake.putEvent("work", timed("news", "News"));
    await worlds.forgetCursors(a);

    expect(await steppedPass(a)).toMatchObject({ kind: "applied" });

    expect(await personalNames(a)).toEqual(["News"]);
    expect((await cursors(a)).map((cursor) => cursor.sync_token)).not.toContain(null);
    expect((await worlds.boundStates(a)).map((state) => state.remoteId)).toEqual(["weekly"]);
  });
});

describe("a push that waited for the member's account", () => {
  const REFUSALS = [
    { code: "reauthorizationRequired", refusal: () => new CalendarSyncReauthorizationRequiredError() },
    { code: "consentRequired", refusal: () => new CalendarSyncConsentRequiredError() },
  ];

  const trash = (world: BoundWorld, person: Person, eventId: string) =>
    worlds.as(world, person, () =>
      chokePoint.softDeleteItem(world.eventsDatabaseId, eventId, person.userId, { writerKind: "user" }),
    );

  async function refusedPush(world: BoundWorld, eventId: string, refusal: Error) {
    world.a.fake.failNextWrite = refusal;
    return runQueuedPush(world, world.a, eventId);
  }

  const allowAccountAgain = (person: Person) =>
    worlds.inTenant(person.tenantId, (client) => clearCalendarSyncCredentialRefusal(client, person.accountId));

  it.each(REFUSALS)(
    "runs after the first applied pass once the $code refusal is cleared",
    async ({ code, refusal }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const edited = await worlds.attachRemote(world, a, timed("edited", "Edited"));
      const trashed = await worlds.attachRemote(world, a, timed("trashed", "Trashed"));
      await worlds.edit(world, a, edited, TWO);
      await trash(world, a, trashed);
      expect(await refusedPush(world, edited, refusal())).toEqual({ kind: "waiting", code });
      expect(await refusedPush(world, trashed, refusal())).toEqual({ kind: "waiting", code });

      // The provider still refuses, so this pass is not applied.
      a.fake.failNext = refusal();
      expect(await steppedPass(a)).toBeNull();
      expect(await queuedPushes(world)).toEqual([]);

      await allowAccountAgain(a);
      for (const _pass of ["first", "second"]) {
        await worlds.pass(a);
        expect(await queuedPushes(world)).toEqual([edited, trashed].sort());
      }
      const puts = putsOf(a);
      expect(await runQueuedPush(world, a, edited)).toEqual({ kind: "sent", operation: "update" });
      expect(await runQueuedPush(world, a, trashed)).toEqual({ kind: "sent", operation: "delete" });

      expect(putsOf(a)).toBe(puts + 1);
      expect(a.fake.event("work", "edited").fields).toMatchObject(TWO);
      expect(a.fake.events("work").map((event) => event.remoteId)).toEqual(["edited", "unrelated"]);
      expect((await worlds.bindings(world, trashed)).map((binding) => binding.state)).toEqual(["ended"]);
      await worlds.pass(a);
      expect(await queuedPushes(world)).toEqual([]);
    },
  );

  it("reaches no provider while the source member is suspended, and runs after the first applied pass", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const edited = await worlds.attachRemote(world, a, timed("edited", "Edited"));
    const trashed = await worlds.attachRemote(world, a, timed("trashed", "Trashed"));
    await worlds.writeThrough(world, a, true);
    await setTestTenantStatus(pool, a.tenantId, "suspended");
    await worlds.edit(world, b, edited, TWO);
    await trash(world, b, trashed);
    const before = { writes: a.fake.writes.length, lists: a.fake.listCalls, state: await accountState(a) };

    for (const eventId of [edited, trashed]) {
      expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "waiting", code: "memberSuspended" });
    }
    expect({ writes: a.fake.writes.length, lists: a.fake.listCalls, state: await accountState(a) }).toEqual(before);
    expect(await queuedPushes(world)).toEqual([]);
    expect((await worlds.pushes(world)).map((push) => push.status)).toEqual(["pending", "pending"]);

    await setTestTenantStatus(pool, a.tenantId, "active");
    await worlds.pass(a);
    expect(await queuedPushes(world)).toEqual([edited, trashed].sort());
    expect(await runQueuedPush(world, a, edited)).toEqual({ kind: "sent", operation: "update" });
    expect(await runQueuedPush(world, a, trashed)).toEqual({ kind: "sent", operation: "delete" });
    expect(a.fake.event("work", "edited").fields).toMatchObject(TWO);
    expect(a.fake.events("work").map((event) => event.remoteId)).toEqual(["edited", "unrelated"]);
  });

  it("is queued with the exception of a series whose master is bound", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    await worlds.edit(world, a, exception.id, { place: "Room B" });
    await refusedPush(world, exception.id, new CalendarSyncReauthorizationRequiredError());
    await allowAccountAgain(a);

    await worlds.pass(a);

    expect(await queuedPushes(world)).toEqual([exception.id]);
  });

  it("is queued by no pass of an observer or of another account, nor when it does not wait for the account", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const uid = { icalUid: "waiting@provider.example" };
    const waiting = await worlds.attachRemote(world, a, timed("waiting-a", "Waiting", {}, uid));
    b.fake.putEvent("work", timed("waiting-b", "Waiting", {}, uid));
    await worlds.pass(b);
    await worlds.edit(world, a, waiting, TWO);
    await refusedPush(world, waiting, new CalendarSyncReauthorizationRequiredError());

    await worlds.pass(b);
    const second = new FakeCalendarProvider();
    second.addCalendar({ remoteId: "second", url: null, name: "Second", color: null, readOnly: false, ctag: null });
    await syncAccountCalendars(pool, a.tenantId, a.userId, second);
    expect(await queuedPushes(world)).toEqual([]);

    await allowAccountAgain(a);
    await worlds.pass(a);
    await runQueuedPush(world, a, waiting);
    const retried = await worlds.attachRemote(world, a, timed("retried", "Retried"));
    await worlds.edit(world, a, retried, TWO);
    a.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
    await expect(runQueuedPush(world, a, retried)).rejects.toThrow("providerUnavailable");
    await worlds.pass(a);
    expect(await worlds.pushes(world)).toEqual(
      [
        { event_item_id: waiting, status: "sent" },
        { event_item_id: retried, status: "pending" },
      ].sort((left, right) => (left.event_item_id < right.event_item_id ? -1 : 1)),
    );
    expect(await queuedPushes(world)).toEqual([]);
  });

  it("is queued although the resume fails in another space of the member", async () => {
    const family = await worlds.newWorld();
    const { a } = family;
    const space = await createSpace(pool, { ownerUserId: a.userId, name: "Club" });
    const events = await worlds.inTenant(space, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    if (events === null) throw new Error("The space has no Events database");
    const club: BoundWorld = { ...family, space, eventsDatabaseId: events.id };
    const [lunch, dinner] = [
      await worlds.attachRemote(family, a, timed("lunch", "Lunch")),
      await worlds.attachRemote(club, a, timed("dinner", "Dinner")),
    ];
    await worlds.edit(family, a, lunch, TWO);
    await worlds.edit(club, a, dinner, TWO);
    await refusedPush(family, lunch, new CalendarSyncReauthorizationRequiredError());
    await refusedPush(club, dinner, new CalendarSyncReauthorizationRequiredError());
    await allowAccountAgain(a);
    const queued = async () => [...(await queuedPushes(family)), ...(await queuedPushes(club))];
    HOOKS.at("beforeSpaceResumes", () => Promise.reject(new Error("canceling statement due to lock timeout")));

    await worlds.pass(a);
    expect(await queued()).toHaveLength(1);
    expect(await accountState(a)).toEqual({ status: "ok", last_error_code: null });

    await worlds.pass(a);
    expect(await queued()).toEqual([lunch, dinner]);
  });

  it("ends for a trashed Event that lost its source, so another member gets their own meeting back", async () => {
    const world = await worlds.newWorld({ bRole: "viewer" });
    const { a, b } = world;
    const uid = { icalUid: "trashed@provider.example" };
    const eventId = await worlds.attachRemote(world, a, timed("trashed-a", "Trashed", {}, uid));
    b.fake.putEvent("work", timed("trashed-b", "Trashed", {}, uid));
    await worlds.pass(b);
    await trash(world, a, eventId);
    await refusedPush(world, eventId, new CalendarSyncReauthorizationRequiredError());
    await leave(world, a);
    expect(await personalNames(b)).toEqual([]);

    await worlds.pass(b);
    expect(await queuedPushes(world)).toEqual([eventId]);
    const writes = [a, b].map((person) => person.fake.writes.length);
    expect(await runQueuedPush(world, b, eventId)).toEqual({ kind: "nothing" });
    expect([a, b].map((person) => person.fake.writes.length)).toEqual(writes);
    await worlds.pass(b);

    expect(await personalNames(b)).toEqual(["Trashed"]);
    expect(await worlds.boundStates(b)).toEqual([]);
  });
});

describe("a member's change that waits for its push", () => {
  const LUNCH = { icalUid: "lunch@provider.example" };

  /** `a`, who lets others write, attached the lunch and `b`'s own copy of it is paired as an observer. */
  async function pairedLunch() {
    const world = await worlds.newWorld();
    await worlds.writeThrough(world, world.a, true);
    const eventId = await worlds.attachRemote(world, world.a, timed("lunch-a", "Lunch", {}, LUNCH));
    world.b.fake.putEvent("work", timed("lunch-b", "Lunch", {}, LUNCH));
    await worlds.pass(world.b);
    return { world, eventId };
  }

  it("keeps the source member's own details out of the state of an observer whose change waits", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    await worlds.writeThrough(world, a, true);
    const own = { description: "source-only text", url: "https://source-only.example", alertMinutes: 25 };
    const eventId = await worlds.attachRemote(world, a, timed("lunch-a", "Lunch", own, LUNCH), {
      privateDetails: true,
    });
    b.fake.putEvent("work", timed("lunch-b", "Lunch", {}, LUNCH));
    await worlds.pass(b);

    await worlds.edit(world, a, eventId, TWO);
    b.fake.putEvent("work", timed("lunch-b", "Lunch", ONE, LUNCH));
    await worlds.pass(b);

    const { rows } = await admin.query<{ state: string }>(
      "SELECT base_snapshot::text AS state FROM bound_event_remote_state WHERE tenant_id = $1",
      [b.tenantId],
    );
    const states = rows.map((row) => row.state).join();
    expect(states).toContain("waited");
    expect(states).not.toContain("source-only");
    expect(states).not.toContain('"alertMinutes": 25');
  });

  it("is not replaced by the earlier change an observer's calendar brings", async () => {
    const { world, eventId } = await pairedLunch();
    const { a, b } = world;
    await worlds.edit(world, a, eventId, ONE);
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "sent", operation: "update" });
    await worlds.edit(world, a, eventId, TWO);
    b.fake.putEvent("work", timed("lunch-b", "Lunch", ONE, LUNCH));
    await dropQueuedPush(eventId);

    await worlds.pass(b);

    expect(await propertiesOf(eventId)).toMatchObject(TWO);
    expect(await storedEtag(b, "lunch-b")).toBe(b.fake.event("work", "lunch-b").etag);
    expect(await queuedPushes(world)).toEqual([eventId]);
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "sent", operation: "update" });
    for (const person of [a, b, a, b]) await worlds.pass(person);
    expect(await propertiesOf(eventId)).toMatchObject(TWO);
    expect(a.fake.event("work", "lunch-a").fields).toMatchObject(TWO);
    expect(await queuedPushes(world)).toEqual([]);
    expect(await overwrittenNotices(eventId)).toBe(0);
  });

  describe.each(["pass", "push"] as const)("when the member's %s meets the provider's change first", (first) => {
    it.each([
      {
        what: "keeps the provider's name with one notification when both changed it",
        local: { name: "Ours" },
        provider: { name: "Theirs" },
        both: { name: "Theirs", ...NOON },
        notices: 1,
      },
      {
        what: "keeps both changes when they are of different fields",
        local: TWO,
        provider: { name: "Theirs" },
        both: { name: "Theirs", ...TWO },
        notices: 0,
      },
    ])("$what", async ({ local, provider, both, notices }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
      await worlds.edit(world, a, eventId, local);
      a.fake.putEvent("work", timed("lunch", "Lunch", provider));

      if (first === "pass") {
        await dropQueuedPush(eventId);
        await worlds.pass(a);
        expect(await propertiesOf(eventId)).toMatchObject(local);
      }
      expect(await runQueuedPush(world, a, eventId)).toMatchObject({ kind: "merged" });
      await worlds.pass(a);

      expect(await propertiesOf(eventId)).toMatchObject(both);
      expect(a.fake.event("work", "lunch").fields).toMatchObject(both);
      expect(await overwrittenNotices(eventId)).toBe(notices);
      expect(await queuedPushes(world)).toEqual([]);
    });
  });

  it.each([
    {
      what: "change",
      timeZone: "Europe/Prague",
      make: (person: Person) => person.fake.putEvent("work", timed("lunch", "Theirs", { timeZone: "Europe/Prague" })),
      result: { name: "Theirs" },
    },
    {
      what: "deletion",
      timeZone: "Europe/Prague",
      make: (person: Person) => person.fake.deleteEvent("work", "lunch"),
      result: { name: "Lunch", cancelled: true },
    },
    {
      what: "deletion of an event without a zone",
      timeZone: null,
      make: (person: Person) => person.fake.deleteEvent("work", "lunch"),
      result: { name: "Lunch", cancelled: true },
    },
  ])("lets the provider's $what through when it was taken back before its push", async ({ timeZone, make, result }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch", { timeZone }));
    await worlds.edit(world, a, eventId, { name: "Ours" });
    await worlds.edit(world, a, eventId, { name: "Lunch" });
    make(a);
    if (result.name === "Theirs") {
      await worlds.pass(a);
      expect((await propertiesOf(eventId)).name).toBe("Lunch");
    }

    const pushed = await runQueuedPush(world, a, eventId);
    if (result.name === "Lunch") {
      expect(pushed).toEqual({ kind: "waiting", code: "remoteEventGone" });
      await worlds.passUntilDecided(a);
      await runQueuedPush(world, a, eventId);
    }

    expect(await propertiesOf(eventId)).toMatchObject(result);
    expect(await overwrittenNotices(eventId)).toBe(0);
    expect(putsOf(a)).toBe(0);
    expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
  });

  it("does not lose the provider's change to a push that settles while the pass runs", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    await worlds.edit(world, a, eventId, TWO);
    // The provider holds the member's change, and then its own one, before the push has its answer.
    a.fake.beforeNextPutAnswer = async () => {
      a.fake.putEvent("work", timed("lunch", "Theirs", TWO));
      await meanwhile(() => worlds.pass(a));
    };

    await runQueuedPush(world, a, eventId);
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Lunch", ...TWO });
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "merged", overwritten: [] });

    expect(await propertiesOf(eventId)).toMatchObject({ name: "Theirs", ...TWO });
    expect(a.fake.event("work", "lunch").fields).toMatchObject({ name: "Theirs", ...TWO });
    expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
  });

  it("is merged by its own push when it is made while an earlier push merges", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    await worlds.edit(world, a, eventId, { place: "Roof" });
    a.fake.putEvent("work", timed("lunch", "Theirs"));
    const adapter = a.fake.adapter();
    const editedDuringMerge: CalendarSyncAdapterRegistry = {
      imap: () => ({
        ...adapter,
        getEvent: async (...args) => {
          await meanwhile(() => worlds.edit(world, a, eventId, { name: "Ours" }));
          return adapter.getEvent(...args);
        },
      }),
    };

    expect(await runQueuedPush(world, a, eventId, editedDuringMerge)).toEqual({ kind: "superseded" });
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Ours", place: "Roof" });
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "merged", overwritten: ["name"] });

    expect(await propertiesOf(eventId)).toMatchObject({ name: "Theirs", place: "Roof" });
    expect(a.fake.event("work", "lunch").fields).toMatchObject({ name: "Theirs", place: "Roof" });
    expect(await overwrittenNotices(eventId)).toBe(1);
  });

  /** An occurrence item of `a`'s weekly series on 9 December, with an exception of that day new at the provider. */
  async function occurrenceWithNewException(
    edit: (world: BoundWorld, seriesId: string, id: string) => Promise<unknown>,
  ) {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
    await worlds.openOccurrence(world, a, seriesId, "2026-12-09");
    const [occurrence] = await worlds.occurrencesOf(seriesId);
    if (occurrence === undefined) throw new Error("The occurrence has no item");
    await edit(world, seriesId, occurrence.id);
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { name: "Weekly (late)" }));
    return { world, seriesId, id: occurrence.id };
  }

  it.each([
    { what: "before the pass", pushedDuringPass: false },
    { what: "before the pass stored the exception", pushedDuringPass: true },
  ])(
    "joins the provider's new exception of the day whose occurrence it changed when it was queued $what",
    async ({ pushedDuringPass }) => {
      const { world, seriesId, id } = await occurrenceWithNewException((world, _seriesId, id) =>
        worlds.edit(world, world.a, id, { place: "Room B" }),
      );
      const { a } = world;
      if (pushedDuringPass) {
        HOOKS.at("afterSpaceStep", () => meanwhile(() => runQueuedPush(world, a, id)));
      }

      await worlds.pass(a);

      const marked = await propertiesOf(id);
      expect(marked).toMatchObject({ name: "Weekly", place: "Room B", recurrenceId: "2026-12-09T09:00" });
      expect(marked.occurrenceDate ?? null).toBeNull();
      expect(await runQueuedPush(world, a, id)).toEqual({ kind: "merged", overwritten: [] });
      const both = { name: "Weekly (late)", place: "Room B", timeFrom: "10:00", timeTo: "10:30" };
      expect(await propertiesOf(id)).toMatchObject(both);
      expect(a.fake.event("work", "weekly-2026-12-09").fields).toMatchObject(both);
      expect(await overwrittenNotices(id)).toBe(0);

      a.fake.putEvent("work", weekly("weekly", { place: "Room C" }));
      await worlds.pass(a);
      expect((await propertiesOf(seriesId)).place).toBe("Room C");
      expect(await propertiesOf(id)).toMatchObject({ ...both, recurrenceId: "2026-12-09T09:00" });
      expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);
      expect(await queuedPushes(world)).toEqual([]);
    },
  );

  it.each([
    { what: "differs from its series", exception: exceptionOf("weekly", "2026-12-09", { name: "Weekly (late)" }) },
    {
      what: "is what its series gives the day",
      exception: exceptionOf("weekly", "2026-12-09", { timeFrom: "09:00", timeTo: "09:30" }),
    },
  ])("joins the provider's new exception that $what after the pass ended before it resumed the push", async (given) => {
    const { world, id } = await occurrenceWithNewException((world, _seriesId, id) =>
      worlds.edit(world, world.a, id, { place: "Room B" }),
    );
    const { a } = world;
    const { exception } = given;
    a.fake.putEvent("work", exception);
    // The push finds no remote event yet and settles, and the process ends once the state is stored.
    HOOKS.at("afterSpaceStep", () => meanwhile(() => runQueuedPush(world, a, id)));
    HOOKS.at("beforeExceptionPushResumes", () => Promise.reject(new Error("The process ended")));
    await expect(worlds.pass(a)).rejects.toThrow("The process ended");
    expect(await queuedPushes(world)).toEqual([]);

    await worlds.pass(a);

    expect(await runQueuedPush(world, a, id)).toEqual({ kind: "merged", overwritten: [] });
    const { name, timeFrom, timeTo } = exception.fields;
    const both = { name, timeFrom, timeTo, place: "Room B" };
    expect(await propertiesOf(id)).toMatchObject(both);
    expect(a.fake.event("work", "weekly-2026-12-09").fields).toMatchObject(both);
    await worlds.pass(a);
    expect(await queuedPushes(world)).toEqual([]);
  });

  it("joins the provider's new exception after the pass ended before it stored the exception's state", async () => {
    const { world, id } = await occurrenceWithNewException((world, _seriesId, id) =>
      worlds.edit(world, world.a, id, { place: "Room B" }),
    );
    const { a } = world;
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { name: "Weekly (late)", place: "Room D" }));
    // The push finds no remote event and settles, and the process ends with the exception marked in the space alone.
    HOOKS.at("afterSpaceStep", async () => {
      await meanwhile(() => runQueuedPush(world, a, id));
      throw new Error("The process ended");
    });
    await expect(worlds.pass(a)).rejects.toThrow("The process ended");
    expect(await queuedPushes(world)).toEqual([]);
    expect(await propertiesOf(id)).toMatchObject({ place: "Room B", recurrenceId: "2026-12-09T09:00" });

    await worlds.pass(a);

    expect(await runQueuedPush(world, a, id)).toEqual({ kind: "merged", overwritten: ["place"] });
    expect(await propertiesOf(id)).toMatchObject({ name: "Weekly (late)", place: "Room D" });
    expect(await overwrittenNotices(id)).toBe(1);
    await worlds.pass(a);
    expect(await queuedPushes(world)).toEqual([]);
  });

  it("reaches the calendar for an occurrence whose exception was set back by a pass that ended before it forgot the state", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    a.fake.deleteEvent("work", "weekly-2026-12-09");
    HOOKS.at("afterSpaceStep", () => Promise.reject(new Error("The process ended")));
    await expect(worlds.pass(a)).rejects.toThrow("The process ended");
    expect(await propertiesOf(exception.id)).toMatchObject({ occurrenceDate: "2026-12-09", timeFrom: "09:00" });
    await worlds.edit(world, a, exception.id, { place: "Room B" });

    // The first forgets the state of the exception that is gone, and the change starts over as one of the plain day.
    expect(await runQueuedPush(world, a, exception.id)).toEqual({ kind: "superseded" });
    expect((await worlds.boundStates(a)).map((state) => state.remoteId)).toEqual(["weekly"]);
    expect(await runQueuedPush(world, a, exception.id)).toMatchObject({ kind: "sent" });

    expect(await propertiesOf(exception.id)).toMatchObject({ date: "2026-12-09", place: "Room B" });
    expect(await overwrittenNotices(exception.id)).toBe(0);
    expect((await worlds.pushes(world)).map((push) => push.status)).toEqual(["sent"]);
    const sent = a.fake.events("work").filter(({ seriesRemoteId }) => seriesRemoteId === "weekly");
    expect(sent.map(({ fields }) => fields.place)).toEqual(["Room B"]);
  });

  it("is sent once also when the provider answers the write of an exception without an ETag", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    await worlds.edit(world, a, exception.id, { place: "Room B" });
    const adapter = a.fake.adapter();
    const withoutEtag: CalendarSyncAdapterRegistry = {
      imap: () => ({ ...adapter, putEvent: async (...args) => ({ ...(await adapter.putEvent(...args)), etag: null }) }),
    };
    expect(await runQueuedPush(world, a, exception.id, withoutEtag)).toEqual({ kind: "sent", operation: "update" });
    expect(await storedEtag(a, "weekly-2026-12-09")).toBeNull();
    await worlds.forgetCursors(a);

    await worlds.pass(a);

    expect(await queuedPushes(world)).toEqual([]);
    expect(await storedEtag(a, "weekly-2026-12-09")).toBe(a.fake.event("work", "weekly-2026-12-09").etag);
    expect(await propertiesOf(exception.id)).toMatchObject({ place: "Room B" });
  });

  it("keeps the time of the provider's new exception when the calendar names no zone", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    // The series is in the zone of its member's tenant, which is not the space's.
    await updateSpace(pool, {
      actorUserId: world.owner.userId,
      spaceId: world.space,
      update: { timezone: "America/New_York" },
    });
    const floating = { timeZone: null };
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", floating));
    await worlds.openOccurrence(world, a, seriesId, "2026-12-09");
    const [occurrence] = await worlds.occurrencesOf(seriesId);
    if (occurrence === undefined) throw new Error("The occurrence has no item");
    await worlds.edit(world, a, occurrence.id, { place: "Room B" });
    a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", floating));

    await worlds.pass(a);
    expect(await runQueuedPush(world, a, occurrence.id)).toEqual({ kind: "merged", overwritten: [] });

    const both = { place: "Room B", timeFrom: "10:00", timeTo: "10:30", timeZone: "Europe/Prague" };
    expect(await propertiesOf(occurrence.id)).toMatchObject(both);
    expect(a.fake.event("work", "weekly-2026-12-09").fields).toMatchObject(both);
  });

  it("does not take the provider's new exception back when its occurrence only followed the series", async () => {
    const { world, id } = await occurrenceWithNewException((world, seriesId) =>
      worlds.edit(world, world.a, seriesId, { place: "Room C" }),
    );
    const { a } = world;
    expect((await propertiesOf(id)).place).toBe("Room C");

    await worlds.pass(a);

    const late = { name: "Weekly (late)", timeFrom: "10:00", timeTo: "10:30" };
    expect(await propertiesOf(id)).toMatchObject(late);
    expect(await runQueuedPush(world, a, id)).toEqual({ kind: "sent", operation: "update" });
    expect(await propertiesOf(id)).toMatchObject(late);
    expect(a.fake.event("work", "weekly-2026-12-09").fields).toMatchObject(late);
  });

  it("leaves the provider's change to the push that failed for good, which merges it", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    await worlds.edit(world, a, eventId, { place: "Roof" });
    a.fake.putEvent("work", timed("lunch", "Lunch", ONE));
    await worlds.pass(a);
    a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("The provider cannot store it");
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "failed", code: "unsupported" });

    await worlds.pass(a);
    expect(await runQueuedPush(world, a, eventId)).toMatchObject({ kind: "merged" });

    expect(a.fake.fetches.at(-1)?.cursor).not.toBeNull();
    expect(await propertiesOf(eventId)).toMatchObject({ place: "Roof", ...ONE });
    expect(await storedEtag(a, "lunch")).toBe(a.fake.event("work", "lunch").etag);
  });

  it("keeps the version its push stored when a pass that fetched an earlier one goes on", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    await worlds.edit(world, a, eventId, ONE);
    a.fake.putEvent("work", timed("lunch", "Theirs"));
    HOOKS.at("beforeSpaceStep", async () => {
      a.fake.putEvent("work", timed("lunch", "Theirs 2"));
      await meanwhile(() => runQueuedPush(world, a, eventId));
    });

    await worlds.pass(a);

    expect(await propertiesOf(eventId)).toMatchObject({ name: "Theirs 2", ...ONE });
    expect(await storedEtag(a, "lunch")).toBe(a.fake.event("work", "lunch").etag);
    await worlds.edit(world, a, eventId, TWO);
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(a.fake.event("work", "lunch").fields).toMatchObject({ name: "Theirs 2", ...TWO });
    expect(await overwrittenNotices(eventId)).toBe(0);
  });

  it("keeps the count of its push's failed attempts when a pass meets it again", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch"));
    await worlds.edit(world, a, eventId, { place: "Roof" });
    a.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
    await expect(runQueuedPush(world, a, eventId)).rejects.toThrow("providerUnavailable");
    const attempts = async () => {
      const { rows } = await admin.query(
        "SELECT attempts, desired_revision FROM bound_event_push_state WHERE event_item_id = $1",
        [eventId],
      );
      return z.object({ attempts: z.number(), desired_revision: z.string() }).parse(rows[0]);
    };
    const failed = await attempts();
    expect(failed.attempts).toBe(1);
    a.fake.putEvent("work", timed("lunch", "Theirs"));

    await worlds.pass(a);

    expect(await attempts()).toEqual({ attempts: 1, desired_revision: String(Number(failed.desired_revision) + 1) });
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "merged", overwritten: [] });
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Theirs", place: "Roof" });
  });

  it("does not keep the changes of a new source out once its own source left", async () => {
    const { world, eventId } = await pairedLunch();
    const { a, b } = world;
    await worlds.edit(world, a, eventId, TWO);
    await leave(world, a);
    b.fake.putEvent("work", timed("lunch-b", "Lunch", ONE, LUNCH));

    await worlds.pass(b);

    expect(await propertiesOf(eventId)).toMatchObject(ONE);
    expect(b.fake.writes.filter((write) => write.kind !== "get")).toEqual([]);
  });
});

describe("a push that meets a deletion its account's pass has not seen", () => {
  const LUNCH = { icalUid: "lunch@provider.example" };
  const WAITS = { kind: "waiting", code: "remoteEventGone" };

  /** A space whose editors may change what follows `a`'s calendar. */
  async function openWorld() {
    const world = await worlds.newWorld();
    await worlds.writeThrough(world, world.a, true);
    return world;
  }

  /** `a` attached the lunch and `b`, another editor, changed it before a pass of `a`. */
  async function changedLunch() {
    const world = await openWorld();
    const eventId = await worlds.attachRemote(
      world,
      world.a,
      timed("lunch", "Lunch", { timeZone: "Europe/Prague" }, LUNCH),
    );
    await worlds.edit(world, world.b, eventId, { name: "Ours" });
    return { world, eventId };
  }

  const passWith = (person: Person, adapters: CalendarSyncAdapterRegistry) =>
    runInTenant(person.tenantId, () =>
      handleCalendarAccountSyncTask(pool, { accountItemId: person.accountId }, { adapters }),
    );

  const queuedSyncs = (person: Person) =>
    count("SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE key = $1", [
      `calendar-account-sync:${person.accountId}`,
    ]);

  async function pushState(eventId: string) {
    const { rows } = await admin.query(
      "SELECT status, attempts, last_error_code FROM bound_event_push_state WHERE event_item_id = $1",
      [eventId],
    );
    return z
      .object({ status: z.string(), attempts: z.number(), last_error_code: z.string().nullable() })
      .parse(rows[0]);
  }

  async function expectWaits(world: BoundWorld, eventId: string): Promise<void> {
    expect(await pushState(eventId)).toEqual({ status: "pending", attempts: 0, last_error_code: "remoteEventGone" });
    expect((await propertiesOf(eventId)).cancelled ?? false).toBe(false);
    expect((await worlds.bindings(world, eventId)).map((binding) => binding.state)).not.toContain("ended");
    expect(await overwrittenNotices(eventId)).toBe(0);
  }

  it("leaves an Event the member moved to another of their calendars live there, for every member", async () => {
    const world = await openWorld();
    const { a, b } = world;
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch", {}, LUNCH));
    b.fake.putEvent("work", timed("lunch-b", "Lunch", {}, LUNCH));
    await worlds.pass(b);
    await worlds.edit(world, b, eventId, { name: "Ours" });
    a.fake.deleteEvent("work", "lunch");
    a.fake.putEvent("other", timed("lunch-moved", "Lunch", {}, LUNCH));

    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    await expectWaits(world, eventId);
    expect(await queuedSyncs(a)).toBe(1);

    await worlds.pass(a);

    expect(await worlds.bindings(world, eventId)).toMatchObject([
      { who: "a", calendar: "work", state: "ended" },
      { who: "b", calendar: "work", role: "observer", state: "active" },
      { who: "a", calendar: "other", role: "sourceOfTruth", state: "active" },
    ]);
    await runQueuedPush(world, a, eventId);
    expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Ours" });
    expect((await propertiesOf(eventId)).cancelled ?? false).toBe(false);
    expect(a.fake.event("other", "lunch-moved").fields.name).toBe("Ours");
    expect(putsOf(a)).toBe(1);
    expect(await overwrittenNotices(eventId)).toBe(0);
  });

  it("sends the change to the event that replaced the deleted one in the same calendar", async () => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    a.fake.deleteEvent("work", "lunch");
    a.fake.putEvent("work", timed("lunch-again", "Lunch", {}, LUNCH));

    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    await worlds.pass(a);
    await runQueuedPush(world, a, eventId);

    expect(a.fake.event("work", "lunch-again").fields.name).toBe("Ours");
    expect(await propertiesOf(eventId)).toMatchObject({ name: "Ours" });
    expect(await worlds.bindings(world, eventId)).toMatchObject([{ calendar: "work", state: "active" }]);
    expect(await overwrittenNotices(eventId)).toBe(0);

    // The replacement's own deletion is met for the first time again.
    await worlds.edit(world, world.b, eventId, { name: "Ours again" });
    a.fake.deleteEvent("work", "lunch-again");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    await expectWaits(world, eventId);
  });

  it.each([
    { how: "lists the deletion", lists: true },
    { how: "asks for the event the provider tells nothing of", lists: false },
  ])("is told by the pass that cancels the Event, once, when it $how", async ({ lists }) => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    a.fake.deleteEvent("work", "lunch");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);

    await passWith(a, lists ? a.fake.registry() : withoutDeletions(a.fake));
    await expectWaits(world, eventId);
    await passWith(a, lists ? a.fake.registry() : withoutDeletions(a.fake));

    expect(await propertiesOf(eventId)).toMatchObject({ name: "Ours", cancelled: true });
    expect(await worlds.bindings(world, eventId)).toMatchObject([{ state: "ended" }]);
    expect(await overwrittenNotices(eventId)).toBe(1);
    await runQueuedPush(world, a, eventId);
    expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
    expect(await overwrittenNotices(eventId)).toBe(1);
  });

  /** The queue's last push of the Event ends the wait, and the member is told once in all. */
  async function expectSettledOnce(world: BoundWorld, eventId: string): Promise<void> {
    await runQueuedPush(world, world.a, eventId);
    expect(await worlds.pushes(world)).toContainEqual({ event_item_id: eventId, status: "sent" });
    expect(await overwrittenNotices(eventId)).toBe(1);
  }

  it.each([{ what: "an Event" }, { what: "an exception whose series is gone as well" }])(
    "waits until a pass that is not told the deletion moved $what to the member's other copy",
    async ({ what }) => {
      const world = await openWorld();
      const { a, b } = world;
      const copy = { icalUid: "weekly@provider.example" };
      const day = "2026-12-09";
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, copy), {
        others: [exceptionOf("weekly", day)],
      });
      a.fake.putEvent("other", weekly("weekly-copy", {}, copy));
      a.fake.putEvent("other", exceptionOf("weekly-copy", day, {}, copy));
      await worlds.pass(a);
      const [exception] = await worlds.occurrencesOf(seriesId);
      if (exception === undefined) throw new Error("The exception has no item");
      const eventId = what === "an Event" ? seriesId : exception.id;
      await worlds.edit(world, b, eventId, { place: "Room B" });
      a.fake.deleteEvent("work", `weekly-${day}`);
      a.fake.deleteEvent("work", "weekly");
      expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
      await expectWaits(world, eventId);

      expect(await passWith(a, withoutDeletions(a.fake))).toMatchObject({ kind: "applied" });
      expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "sent", operation: "update" });

      expect(await worlds.bindings(world, seriesId)).toMatchObject([
        { calendar: "work", state: "ended" },
        { calendar: "other", role: "sourceOfTruth", state: "active" },
      ]);
      for (const id of [seriesId, exception.id]) expect((await propertiesOf(id)).cancelled ?? false).toBe(false);
      expect(await propertiesOf(eventId)).toMatchObject({ place: "Room B" });
      const copyId = eventId === seriesId ? "weekly-copy" : `weekly-copy-${day}`;
      expect(a.fake.event("other", copyId).fields.place).toBe("Room B");
      expect(await worlds.pushes(world)).toContainEqual({ event_item_id: eventId, status: "sent" });
      expect(await overwrittenNotices(eventId)).toBe(0);
    },
  );

  it("stays when the pass of another account moves the Event while the new copy's pass, which read it as an observer's, has not stored its change", async () => {
    const world = await openWorld();
    const { a, b } = world;
    const second = await worlds.secondAccount(a, "side");
    const eventId = await worlds.attachRemote(world, a, timed("lunch", "Lunch", {}, LUNCH));
    second.fake.putEvent("side", timed("lunch-copy", "Lunch", {}, LUNCH));
    await worlds.pass(second);
    await worlds.edit(world, b, eventId, { name: "Ours" });
    a.fake.deleteEvent("work", "lunch");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    second.fake.putEvent("side", timed("lunch-copy", "Theirs", {}, LUNCH));
    HOOKS.at("afterSpaceStep", () => meanwhile(() => worlds.pass(a)));

    await worlds.pass(second);
    expect(HOOKS.waits("afterSpaceStep")).toBe(false);
    expect(await runQueuedPush(world, second, eventId)).toEqual({ kind: "merged", overwritten: ["name"] });
    await worlds.pass(second);

    expect(await propertiesOf(eventId)).toMatchObject({ name: "Theirs" });
    expect(second.fake.event("side", "lunch-copy").fields.name).toBe("Theirs");
    expect(await overwrittenNotices(eventId)).toBe(1);
  });

  it.each([
    { what: "an event", event: () => timed("one", "One"), others: [] },
    {
      what: "a series with an exception",
      event: () => weekly("one"),
      others: [exceptionOf("one", "2026-12-09")],
    },
  ])("does not give $what back as a personal one once its held deletion outlived the binding", async (row) => {
    const world = await openWorld();
    const { a, b } = world;
    const masterId = await worlds.attachRemote(world, a, row.event(), { others: row.others });
    const eventId = (await worlds.occurrencesOf(masterId))[0]?.id ?? masterId;
    expect(eventId === masterId).toBe(row.others.length === 0);
    await worlds.edit(world, b, eventId, { place: "Room B" });
    for (const { remoteId } of [...row.others, { remoteId: "one" }]) a.fake.deleteEvent("work", remoteId);
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    expect(await passWith(a, withoutDeletions(a.fake))).toMatchObject({ kind: "applied" });
    expect(await worlds.boundStates(a)).toHaveLength(row.others.length + 1);
    await leave(world, a);

    expect(await passWith(a, withoutDeletions(a.fake))).toMatchObject({ kind: "applied" });

    expect(await personalNames(a)).toEqual([]);
    expect(await worlds.boundStates(a)).toEqual([]);
    expect((await propertiesOf(masterId)).cancelled ?? false).toBe(false);
  });

  it("is told once, for the source's calendar, to a member who has a read-only copy too", async () => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    a.fake.putEvent("feed", timed("lunch-feed", "Lunch", {}, LUNCH));
    await worlds.pass(a);
    a.fake.deleteEvent("work", "lunch");
    a.fake.deleteEvent("feed", "lunch-feed");

    await worlds.passUntilDecided(a);

    expect(await worlds.boundStates(a)).toEqual([]);
    await expectSettledOnce(world, eventId);
  });

  it("waits again after a pass that read the event back and left its change to the push", async () => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    a.fake.deleteEvent("work", "lunch");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    a.fake.putEvent("work", timed("lunch", "Lunch", { timeZone: "Europe/Prague", place: "Canteen" }, LUNCH));
    await worlds.pass(a);
    a.fake.deleteEvent("work", "lunch");

    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);

    await expectWaits(world, eventId);
  });

  it("waits on after a pass that had read the calendar before the push met the deletion", async () => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    const readBefore = withoutDeletions(a.fake, async () => {
      a.fake.deleteEvent("work", "lunch");
      expect(await meanwhile(() => runQueuedPush(world, a, eventId))).toEqual(WAITS);
    });

    expect(await passWith(a, readBefore)).toMatchObject({ kind: "applied" });
    expect(await queuedPushes(world)).toEqual([]);
    expect(await worlds.push(world, a, eventId)).toEqual(WAITS);

    await expectWaits(world, eventId);
  });

  it.each([
    {
      what: "a retry of its own",
      run: async () => undefined,
    },
    {
      what: "a pass of an observer",
      run: async ({ b }: BoundWorld) => {
        b.fake.putEvent("work", timed("lunch-b", "Lunch", {}, LUNCH));
        await worlds.pass(b);
      },
    },
    {
      what: "a pass of the account that fails",
      run: async ({ a }: BoundWorld) => {
        a.fake.failNext = new CalendarSyncProviderError("providerUnavailable");
        await expect(worlds.pass(a)).rejects.toMatchObject({ code: "providerUnavailable" });
      },
    },
  ])("waits on after $what", async ({ run }) => {
    const { world, eventId } = await changedLunch();
    const { a } = world;
    a.fake.deleteEvent("work", "lunch");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);

    await run(world);

    expect(await queuedPushes(world)).toEqual([]);
    expect(await worlds.push(world, a, eventId)).toEqual(WAITS);
    await expectWaits(world, eventId);
  });

  it("begins again when the event was back at the provider in between", async () => {
    const { world, eventId } = await changedLunch();
    const { a, b } = world;
    const lunch = a.fake.event("work", "lunch");
    a.fake.deleteEvent("work", "lunch");
    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    a.fake.putEvent("work", lunch);
    await passWith(a, withoutDeletions(a.fake));
    expect(await runQueuedPush(world, a, eventId)).toEqual({ kind: "sent", operation: "update" });

    await worlds.edit(world, b, eventId, { name: "Ours again" });
    a.fake.deleteEvent("work", "lunch");

    expect(await runQueuedPush(world, a, eventId)).toEqual(WAITS);
    await expectWaits(world, eventId);
  });

  it("waits with a changed exception whose series is gone as well, which the pass cancels and tells", async () => {
    const world = await openWorld();
    const { a, b } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The exception has no item");
    await worlds.edit(world, b, exception.id, { place: "Room B" });
    a.fake.deleteEvent("work", "weekly-2026-12-09");
    a.fake.deleteEvent("work", "weekly");

    expect(await runQueuedPush(world, a, exception.id)).toEqual(WAITS);
    await expectWaits(world, exception.id);
    await worlds.passUntilDecided(a);

    expect(await propertiesOf(seriesId)).toMatchObject({ cancelled: true });
    expect(await propertiesOf(exception.id)).toMatchObject({ cancelled: true, place: "Room B" });
    expect(await overwrittenNotices(exception.id)).toBe(1);
  });

  /** The pass of the source's account that decides the held deletion ends once it cancelled the Event in the space. */
  async function endAtTheCancellation(world: BoundWorld): Promise<void> {
    await worlds.holdDeletions(world.a);
    HOOKS.at("afterSpaceStep", () => Promise.reject(new Error("The process ended")));
    await expect(worlds.pass(world.a)).rejects.toThrow("The process ended");
  }

  /** A pass that cancelled the lunch in the space and ended before it told so. */
  async function cancelledUntold() {
    const { world, eventId } = await changedLunch();
    world.a.fake.deleteEvent("work", "lunch");
    await endAtTheCancellation(world);
    expect(await propertiesOf(eventId)).toMatchObject({ cancelled: true });
    expect(await overwrittenNotices(eventId)).toBe(0);
    return { world, eventId };
  }

  it.each([{ first: "its own push" }, { first: "the next pass" }])(
    "is told once by $first when the pass that cancelled the Event ended before it could",
    async ({ first }) => {
      const { world, eventId } = await cancelledUntold();
      const steps = [() => runQueuedPush(world, world.a, eventId), () => worlds.pass(world.a)];
      if (first === "the next pass") steps.reverse();

      for (const step of steps) {
        await step();
        expect(await overwrittenNotices(eventId)).toBe(1);
      }

      expect(await worlds.boundStates(world.a)).toEqual([]);
      expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
    },
  );

  it("stays cancelled, and brings no personal Event, when the next pass cannot read it", async () => {
    const { world, eventId } = await cancelledUntold();
    const { a } = world;
    const adapter = a.fake.adapter();
    const read = vi.fn(() => Promise.reject(new CalendarSyncProviderError("providerUnavailable", "unavailable")));
    const adapters = { imap: () => ({ ...adapter, getEvent: read }) };
    await runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => adapters });
    expect(read).toHaveBeenCalled();
    const outcome = async () => ({
      cancelled: (await propertiesOf(eventId)).cancelled,
      personal: await worlds.personalEventCount(a, "Lunch"),
    });
    expect(await outcome()).toEqual({ cancelled: true, personal: 0 });

    await worlds.passUntilDecided(a);
    expect(await outcome()).toEqual({ cancelled: true, personal: 0 });
    expect(await worlds.boundStates(a)).toEqual([]);
  });

  it.each([{ first: "its own push" }, { first: "the next pass" }])(
    "is told once by $first as the restore of a day, when the pass that cancelled its series ended before it could",
    async ({ first }) => {
      const world = await openWorld();
      const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
      const { item } = await worlds.openOccurrence(world, world.b, seriesId, "2026-12-09");
      await worlds.trash(world, world.b, item.id);
      await worlds.restore(world, world.b, item.id);
      world.a.fake.deleteEvent("work", "weekly");
      await endAtTheCancellation(world);
      expect(await propertiesOf(item.id)).toMatchObject({ cancelled: true });
      expect(await overwrittenNotices(item.id)).toBe(0);
      const steps = [() => runQueuedPush(world, world.a, item.id), () => worlds.pass(world.a)];
      if (first === "the next pass") steps.reverse();

      for (const step of steps) {
        await step();
        expect(await overwrittenNotices(item.id)).toBe(1);
      }

      expect(await worlds.pushes(world)).toContainEqual({ event_item_id: item.id, status: "sent" });
      expect(putsOf(world.a)).toBe(0);
    },
  );

  it.each([
    { who: "a member who left the space", notices: 0, meantime: (world: BoundWorld) => leave(world, world.a) },
    {
      who: "a member whose tenant is suspended",
      notices: 1,
      meantime: ({ a }: BoundWorld) => setTestTenantStatus(pool, a.tenantId, "suspended"),
    },
  ])("tells $who $notices times of the cancelled Event", async ({ notices, meantime }) => {
    const { world, eventId } = await cancelledUntold();
    await meantime(world);

    await runQueuedPush(world, world.a, eventId);

    expect(await overwrittenNotices(eventId)).toBe(notices);
    expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
  });
});

describe("the locks of an observer's pass", () => {
  const LUNCH = { icalUid: "locked-lunch@provider.example" };

  /**
   * `b` observes the lunch attached by `a`, who lets others write, and its calendar holds a newer version the next pass
   * brings.
   */
  async function observedLunch(bRole: "editor" | "viewer" = "editor") {
    const world = await worlds.newWorld({ bRole });
    await worlds.writeThrough(world, world.a, true);
    const eventId = await worlds.attachRemote(world, world.a, timed("lunch-a", "Lunch", {}, LUNCH));
    world.b.fake.putEvent("work", timed("lunch-b", "Lunch", {}, LUNCH));
    await worlds.pass(world.b);
    world.b.fake.putEvent("work", timed("lunch-b", "Lunch (moved)", {}, LUNCH));
    return { world, eventId };
  }

  /** The Event has no active source: `a` left while `b` was a viewer, who may write again since. */
  async function lunchWithoutSource() {
    const { world, eventId } = await observedLunch("viewer");
    await leave(world, world.a);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => setMembershipRole(client, world.space, world.b.userId, "editor")),
    );
    return { world, eventId };
  }

  /** `b`'s pass, once it waits for the Event's row with every lock it takes before it, and then `other` waiting for it. */
  async function passFirst(eventId: string, b: Person, other: () => Promise<void>): Promise<void> {
    const row = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      admin,
      (client) => client.query("SELECT id FROM items WHERE id = $1 FOR UPDATE", [eventId]),
    );
    const started = [worlds.pass(b)];
    try {
      const passPid = await waitForBackendBlockedBy(admin, row.pid);
      started.push(other());
      await waitForBackendBlockedBy(admin, passPid);
    } finally {
      row.release();
      await Promise.allSettled([row.done, ...started]);
    }
    await Promise.all([row.done, ...started]);
  }

  /** `other`, with `b`'s pass started at `point`, where it holds its first locks, and waiting for them. */
  async function otherFirst(point: HookPoint, b: Person, other: () => Promise<void>): Promise<void> {
    let passing: Promise<unknown> = Promise.resolve();
    HOOKS.at(point, async (client) => {
      if (client === undefined) throw new Error("The step has no transaction");
      passing = meanwhile(() => worlds.pass(b));
      await waitForBackendBlockedBy(admin, await backendPid(client));
    });
    const [ended, passed] = [await outcomeOf(meanwhile(other)), await outcomeOf(passing)];
    expect([ended, passed, HOOKS.waits(point)]).toEqual(["committed", "committed", false]);
  }

  const B_SOURCE = { who: "b", role: "sourceOfTruth", state: "active" };
  const A_ENDED = { who: "a", role: "sourceOfTruth", state: "ended" };

  async function expectTakenOver(world: BoundWorld, eventId: string): Promise<void> {
    expect(await worlds.bindings(world, eventId)).toMatchObject([A_ENDED, B_SOURCE]);
    expect((await propertiesOf(eventId)).name).toBe("Lunch (moved)");
  }

  it("do not meet those of a source that leaves first", async () => {
    const { world, eventId } = await observedLunch();

    // The leave gives the source to `b`, whose binding the waiting pass must not hold.
    await otherFirst("beforeMembershipEnds", world.b, () => leave(world, world.a));

    await expectTakenOver(world, eventId);
  });

  it("do not meet those of a source that leaves after the pass took them", async () => {
    const { world, eventId } = await observedLunch();

    await passFirst(eventId, world.b, () => leave(world, world.a));

    await expectTakenOver(world, eventId);
  });

  it("do not meet those of a late takeover that starts first", async () => {
    const { world, eventId } = await lunchWithoutSource();

    await otherFirst("beforeSuccessor", world.b, () => takeOverSpaceEventSource(pool, world.space, eventId));

    await expectTakenOver(world, eventId);
  });

  it("do not meet those of a late takeover that starts after the pass took them", async () => {
    const { world, eventId } = await lunchWithoutSource();

    await passFirst(eventId, world.b, () => takeOverSpaceEventSource(pool, world.space, eventId));

    await expectTakenOver(world, eventId);
  });
});

describe("a series that is trashed and restored while a pass is on its way", () => {
  it.each([
    { full: true, sent: true },
    { full: false, sent: true },
    { full: true, sent: false },
  ])("stands, fetched in full: $full, the trash sent: $sent", async ({ full, sent }) => {
    const s = await syncedCalDavSeries(admin, pool, "space");
    try {
      const { seriesId } = s;
      if (full) s.server.expireSyncTokens("work");
      else s.put([...WEEKLY, "DESCRIPTION:Agenda"]);
      s.afterNextFetch(() =>
        runAsSystem("test", async () => {
          await s.trash(seriesId);
          if (sent) await s.push(seriesId);
          await s.restore(seriesId);
          await s.push(seriesId);
        }),
      );
      await s.pass();
      await s.push(seriesId);
      for (let round = 0; round < 3; round += 1) await s.pass();

      const { deleted, properties } = await worlds.stored(seriesId);
      expect({ deleted, cancelled: properties.cancelled ?? null }).toEqual({ deleted: false, cancelled: null });
      const sources = (await worlds.bindings(s.bound, seriesId)).filter(({ state }) => state === "active");
      expect(sources.map(({ role }) => role)).toEqual(sent ? [] : ["sourceOfTruth"]);
      expect(s.server.resource("work", "weekly.ics") === undefined).toBe(sent);
    } finally {
      await s.close();
    }
  });

  it.each(["beforeSpaceStep", "afterSpaceStep"] as const)(
    "stands, and is no personal Event, when its trash is sent %s",
    async (step) => {
      const s = await syncedCalDavSeries(admin, pool, "space");
      try {
        const { seriesId } = s;
        s.put([...WEEKLY, "DESCRIPTION:Agenda"]);
        HOOKS.at(step, () =>
          runDetachedAsSystem("test", async () => {
            await s.trash(seriesId);
            expect((await s.push(seriesId))?.kind).toBe("sent");
          }),
        );
        await s.pass();
        expect(HOOKS.waits(step)).toBe(false);
        expect(await worlds.personalEventCount(s.bound.a, "Weekly")).toBe(0);
        await s.restore(seriesId);
        for (let round = 0; round < 3; round += 1) await s.pass();

        const { deleted, properties } = await worlds.stored(seriesId);
        expect({ deleted, cancelled: properties.cancelled ?? null }).toEqual({ deleted: false, cancelled: null });
        expect(await worlds.personalEventCount(s.bound.a, "Weekly")).toBe(0);
      } finally {
        await s.close();
      }
    },
  );
});

describe("a series that moves to another address with a change of its own", () => {
  it.each([
    { what: "before a pass has seen it", pushedFirst: false, isListed: true },
    { what: "after a push missed it at the former one", pushedFirst: true, isListed: true },
    {
      what: "after a push missed it while a pass that had listed it was on its way",
      pushedFirst: false,
      isListed: false,
    },
  ])("gets the space's change $what", async ({ pushedFirst, isListed }) => {
    const s = await syncedCalDavSeries(admin, pool, "space");
    try {
      const { seriesId } = s;
      await s.edit(seriesId, { place: "Roof" });
      s.server.deleteResource("work", "weekly.ics");
      s.server.putResource("work", "moved.ics", calendarResource(CALDAV_SERIES_ID, [...WEEKLY, "DESCRIPTION:Agenda"]));
      const missed = async () => expect(await s.push(seriesId)).toMatchObject({ kind: "waiting" });
      if (pushedFirst) await missed();
      if (!isListed) s.afterNextFetch(() => runDetachedAsSystem("test", missed));
      for (let round = 0; round < 4; round += 1) {
        await s.pass();
        await s.push(seriesId);
      }

      expect(await s.properties(seriesId)).toMatchObject({ place: "Roof", description: "Agenda" });
      expect((await s.properties(seriesId)).cancelled ?? null).toBeNull();
      const sources = (await worlds.bindings(s.bound, seriesId)).filter(({ state }) => state === "active");
      expect(sources.map(({ role }) => role)).toEqual(["sourceOfTruth"]);
      expect(await worlds.heldCopies(s.bound.a)).toEqual([]);
      const [series] = veventsOf(s.server.resource("work", "moved.ics")?.text ?? "");
      expect(linesOf(series, "LOCATION", "DESCRIPTION").sort()).toEqual(["DESCRIPTION:Agenda", "LOCATION:Roof"]);
      expect(await s.told()).toBe(0);
    } finally {
      await s.close();
    }
  });

  // Longer than an Event may have.
  const DAYS_OF_YEAR = Array.from({ length: 366 }, (_, index) => `${index + 1},-${index + 1}`);
  const LONG_RULE = `RRULE:FREQ=YEARLY;BYYEARDAY=${DAYS_OF_YEAR.join(",")}`;
  it.each([
    { what: "is older than the stored one", lines: ["SEQUENCE:2"], skipped: 0, push: "sent" },
    { what: "an Event rule refuses", lines: ["SEQUENCE:6", LONG_RULE], skipped: 1, push: "failed" },
  ])("is found there by the push of a change when the version there $what", async ({ lines, skipped, push }) => {
    const s = await syncedCalDavSeries(admin, pool, "space", { vevents: [[...WEEKLY, "SEQUENCE:5"]] });
    try {
      const { seriesId } = s;
      const names = lines.map((line) => line.split(/[:;]/)[0] ?? "");
      const kept = WEEKLY.filter((line) => !names.some((name) => line.startsWith(name)));
      s.server.deleteResource("work", "weekly.ics");
      s.server.putResource("work", "moved.ics", calendarResource(CALDAV_SERIES_ID, [...kept, ...lines]));
      expect(await s.pass()).toMatchObject({ skippedEvents: skipped });
      await s.edit(seriesId, { place: "Roof" });
      for (let round = 0; round < 4; round += 1) {
        await s.push(seriesId);
        await s.pass();
      }

      expect((await s.properties(seriesId)).cancelled ?? null).toBeNull();
      expect(await worlds.heldCopies(s.bound.a)).toEqual([]);
      const [series] = veventsOf(s.server.resource("work", "moved.ics")?.text ?? "");
      expect(linesOf(series, "LOCATION")).toEqual([`LOCATION:${push === "sent" ? "Roof" : "Room A"}`]);
      expect(await worlds.pushes(s.bound)).toMatchObject([{ status: push }]);
    } finally {
      await s.close();
    }
  });

  it("is read again when its trash was sent while a pass met a version that an Event rule refuses", async () => {
    const s = await syncedCalDavSeries(admin, pool, "space");
    try {
      const refused = [...WEEKLY.filter((line) => !line.startsWith("RRULE")), LONG_RULE];
      s.server.deleteResource("work", "weekly.ics");
      s.server.putResource("work", "moved.ics", calendarResource(CALDAV_SERIES_ID, refused));
      HOOKS.at("afterSpaceStep", () =>
        runDetachedAsSystem("test", async () => {
          await s.trash(s.seriesId);
          expect((await s.push(s.seriesId))?.kind).toBe("sent");
        }),
      );
      expect(await s.pass()).toMatchObject({ skippedEvents: 1 });
      expect(HOOKS.waits("afterSpaceStep")).toBe(false);
      expect(await worlds.boundStates(s.bound.a)).toEqual([]);

      expect(await s.pass()).toMatchObject({ skippedEvents: 1 });
      expect(await s.pass()).toMatchObject({ skippedEvents: 0 });
    } finally {
      await s.close();
    }
  });
});
