import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { DateTime } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  CalendarSyncConsentRequiredError,
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { GraphCalendarAdapter } from "../calendar/sync/adapters/graph/graphCalendarAdapter.js";
import { graphEventBodyOf } from "../calendar/sync/adapters/graph/graphEventMapping.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { logger as calendarLogger } from "../calendar/logger.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// When a sync pass and the push of a change take a stored Event for deleted at the provider, for a personal Event and
// for a space Event whose source of truth is the member's calendar.

const ZONE = "Europe/Prague";
const TODAY = DateTime.now().setZone(ZONE);
const USER = { writerKind: "user" } as const;
const KINDS = ["personal", "space"] as const;
type Kind = (typeof KINDS)[number];

/** Days inside the sync window, whatever the day of the test. */
const inDays = (days: number): string => TODAY.plus({ days }).toISODate() ?? "";

const single = (remoteId: string, name: string, days = 10): RemoteEvent =>
  remoteEvent(remoteId, { name, date: inDays(days), timeFrom: "09:00", timeTo: "10:00", timeZone: ZONE });

/** The endless series `listed`, from next week on. */
const upcomingSeries = (name: string): RemoteEvent =>
  weekly("listed", { name, date: inDays(7), recurrenceRule: "FREQ=WEEKLY" });

/** The fake provider's calendar `work` with full fetches that leave Events out and reads that answer something else. */
class PartialProvider {
  /** Left out of every full fetch, though the provider has them. */
  readonly unlisted = new Set<string>();
  /** Answers the read of an Event instead of the provider. */
  readonly answers = new Map<string, (signal: AbortSignal) => Promise<RemoteEvent | null>>();
  /** The Events read one by one, in order. */
  readonly reads: string[] = [];
  /** The account can no longer read the calendar: it is not listed and every request to it is answered as gone. */
  calendarLost = false;
  /** Run once a fetch of the calendar was answered. */
  afterFetch: (() => Promise<void>) | null = null;

  constructor(private readonly person: Person) {}

  registry(): CalendarSyncAdapterRegistry {
    const base = this.person.fake.adapter();
    const adapter: CalendarSyncAdapter = {
      ...base,
      listCalendars: async (signal) =>
        (await base.listCalendars(signal)).filter((calendar) => !this.calendarLost || calendar.remoteId !== "work"),
      fetchChanges: async (calendar, cursor, options) => {
        const changes = await base.fetchChanges(calendar, cursor, options);
        if (calendar.remoteId === "work") await this.afterFetch?.();
        return changes.full
          ? { ...changes, upserts: changes.upserts.filter((event) => !this.unlisted.has(event.remoteId)) }
          : changes;
      },
      getEvent: async (calendar, ref, options) => {
        this.reads.push(ref.remoteId);
        if (this.calendarLost && calendar.remoteId === "work") return null;
        const answer = this.answers.get(ref.remoteId);
        return answer === undefined ? base.getEvent(calendar, ref, options) : answer(options.signal);
      },
      putEvent: async (calendar, input, signal) => {
        if (this.calendarLost && calendar.remoteId === "work") throw new CalendarSyncEventConflictError();
        return base.putEvent(calendar, input, signal);
      },
    };
    return { imap: () => adapter };
  }
}

const idRow = z.object({ id: z.uuid() });
const cursorRow = z.object({ sync_token: z.string().nullable(), ctag: z.string().nullable() });
const syncStateRow = z.object({ status: z.string(), last_error_code: z.string().nullable() });

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let world: BoundWorld;
let member: Person;
let provider: PartialProvider;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  world = await worlds.newWorld();
  member = world.a;
  provider = new PartialProvider(member);
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

async function personalEventId(remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [member.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

/** The member's personal Event, or the space Event made by attaching it, whose source is the member's calendar. */
async function eventOfKind(kind: Kind, remoteId: string): Promise<string> {
  const eventId = await personalEventId(remoteId);
  if (kind === "personal") return eventId;
  const { userId } = member;
  const attached = await attachEventToSpace(pool, {
    userId,
    eventId,
    spaceId: world.space,
    projectId: null,
    privateDetails: false,
  });
  return attached.eventId;
}

/** Puts the Events into the member's calendar at the provider, syncs them and answers the ids of their Events. */
async function synced(kind: Kind, events: readonly RemoteEvent[]): Promise<string[]> {
  for (const event of events) member.fake.putEvent("work", event);
  await worlds.pass(member);
  const itemIds: string[] = [];
  for (const event of events) itemIds.push(await eventOfKind(kind, event.remoteId));
  return itemIds;
}

async function syncedOne(kind: Kind, event: RemoteEvent): Promise<string> {
  const [itemId] = await synced(kind, [event]);
  if (itemId === undefined) throw new Error("No Event was synced");
  return itemId;
}

const pass = (adapters = provider.registry(), passTimeoutMs?: number) =>
  runInTenant(member.tenantId, () =>
    handleCalendarAccountSyncTask(
      pool,
      { accountItemId: member.accountId },
      { adapters, ...(passTimeoutMs === undefined ? {} : { passTimeoutMs }) },
    ),
  );

/** A pass that lists every Event again. */
async function fullPass(adapters = provider.registry(), passTimeoutMs?: number) {
  await worlds.forgetCursors(member);
  return pass(adapters, passTimeoutMs);
}

/** The passes after which no deletion of a source's copy is held any more; none for a personal Event's. */
async function decideHeldDeletions(): Promise<void> {
  if ((await worlds.heldCopies(member)).length === 0) return;
  await pass();
  await pass();
}

async function personalRemoteIds(): Promise<string[]> {
  const { rows } = await admin.query(
    "SELECT remote_id AS id FROM event_remote_state WHERE tenant_id = $1 ORDER BY remote_id",
    [member.tenantId],
  );
  return z
    .array(z.object({ id: z.string() }))
    .parse(rows)
    .map((row) => row.id);
}

/** Neither trashed nor cancelled, with its remote state and, in the space, its active binding. */
async function expectStays(kind: Kind, itemId: string, remoteId: string): Promise<void> {
  const stored = await worlds.stored(itemId);
  expect(stored.deleted).toBe(false);
  expect(stored.properties.cancelled).not.toBe(true);
  if (kind === "personal") {
    expect(await personalRemoteIds()).toContain(remoteId);
    return;
  }
  expect(await worlds.boundStates(member)).toContainEqual({ calendar: "work", remoteId, spaceEventId: itemId });
  expect((await worlds.bindings(world, itemId)).map(({ state }) => state)).toEqual(["active"]);
}

/** What the sync does with an Event the provider deleted. */
async function expectGone(kind: Kind, itemId: string, remoteId: string): Promise<void> {
  const stored = await worlds.stored(itemId);
  if (kind === "personal") {
    expect(stored.deleted).toBe(true);
    expect(await personalRemoteIds()).not.toContain(remoteId);
    return;
  }
  expect(stored).toMatchObject({ deleted: false, properties: { cancelled: true } });
  expect((await worlds.boundStates(member)).map((state) => state.remoteId)).not.toContain(remoteId);
}

async function workCursor() {
  const { rows } = await admin.query(
    "SELECT sync_token, ctag FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
    [member.tenantId],
  );
  return cursorRow.parse(rows[0]);
}

async function calendarItemId(remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [member.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

async function accountState() {
  const { rows } = await admin.query(
    "SELECT status, last_error_code FROM calendar_account_sync_state WHERE account_item_id = $1",
    [member.accountId],
  );
  return syncStateRow.parse(rows[0]);
}

const nameOf = async (itemId: string) => (await worlds.stored(itemId)).properties.name;

describe.each(KINDS)("a full fetch that does not list a %s Event", (kind) => {
  it.each([
    ["UNTIL", "FREQ=WEEKLY;BYDAY=WE;UNTIL=20240131T080000Z"],
    ["COUNT", "FREQ=WEEKLY;BYDAY=WE;COUNT=5"],
  ])("keeps a series that ended more than a year ago by its %s, without reading it", async (_part, recurrenceRule) => {
    const series = weekly("finished", { date: "2024-01-03", recurrenceRule });
    const itemId = await syncedOne(kind, series);
    provider.unlisted.add("finished");

    expect(await fullPass()).toMatchObject({ kind: "applied", cancelled: [] });

    await expectStays(kind, itemId, "finished");
    expect(provider.reads).toEqual([]);
  });

  it("asks for a series whose rule the expansion does not read, whatever its days", async () => {
    const rule = "FREQ=WEEKLY;BYDAY=WE;WKST=SU;UNTIL=20240131T080000Z";
    const itemId = await syncedOne(kind, weekly("finished", { date: "2024-01-03", recurrenceRule: rule }));
    member.fake.deleteEvent("work", "finished");

    await fullPass();

    expect(provider.reads).toEqual(["finished"]);
    await decideHeldDeletions();
    await expectGone(kind, itemId, "finished");
  });

  it("asks for it again in the next pass when the provider was unavailable for the read", async () => {
    const itemId = await syncedOne(kind, single("gone", "Gone"));
    member.fake.deleteEvent("work", "gone");
    provider.answers.set("gone", () => Promise.reject(new CalendarSyncProviderError("providerUnavailable")));

    expect(await fullPass()).toMatchObject({ kind: "applied" });
    await expectStays(kind, itemId, "gone");

    provider.answers.clear();
    await pass();
    await decideHeldDeletions();
    await expectGone(kind, itemId, "gone");
    expect((await workCursor()).sync_token).not.toBeNull();
  });

  it("fails the pass and changes nothing when the account lost the calendar since it was listed", async () => {
    const itemId = await syncedOne(kind, single("dinner", "Dinner"));
    provider.unlisted.add("dinner");
    provider.afterFetch = () => {
      provider.calendarLost = true;
      return Promise.resolve();
    };

    await expect(fullPass()).rejects.toMatchObject({ code: "providerUnavailable" });

    expect(provider.reads).toEqual(["dinner"]);
    await expectStays(kind, itemId, "dinner");
  });

  it("asks the provider for it: moves, keeps or deletes it by the answer, and applies the rest of the fetch", async () => {
    const warn = vi.spyOn(calendarLogger, "warn");
    const [moved, unreadable, malformed, gone, listed] = await synced(kind, [
      single("moved", "Moved"),
      single("unreadable", "Unreadable"),
      single("malformed", "Malformed"),
      single("gone", "Gone"),
      upcomingSeries("Listed"),
    ]);
    if (!moved || !unreadable || !malformed || !gone || !listed) throw new Error("Not every Event was synced");
    // Three years ahead, where no fetch of the window finds it.
    const movedTo = inDays(3 * 365);
    member.fake.putEvent("work", { ...single("moved", "Moved", 3 * 365), etag: '"moved-2"' });
    member.fake.putEvent("work", upcomingSeries("Renamed"));
    member.fake.deleteEvent("work", "gone");
    provider.answers.set("unreadable", () => Promise.reject(new CalendarSyncProviderError("invalidResponse")));
    provider.answers.set("malformed", () =>
      Promise.resolve({ ...single("malformed", "Changed"), etag: "x".repeat(5000) }),
    );
    for (const remoteId of ["moved", "unreadable", "malformed"]) provider.unlisted.add(remoteId);

    expect(await fullPass()).toMatchObject({ kind: "applied" });

    await expectStays(kind, moved, "moved");
    expect((await worlds.stored(moved)).properties.date).toBe(movedTo);
    for (const [itemId, remoteId, name] of [
      [unreadable, "unreadable", "Unreadable"],
      [malformed, "malformed", "Malformed"],
    ] as const) {
      await expectStays(kind, itemId, remoteId);
      expect((await worlds.stored(itemId)).properties).toMatchObject({ name, date: inDays(10) });
      const logged = warn.mock.calls.map(([fields]) => fields);
      expect(logged).toContainEqual({
        accountItemId: member.accountId,
        calendarItemId: await calendarItemId("work"),
        eventItemId: itemId,
        code: "invalidResponse",
      });
    }
    await expectStays(kind, listed, "listed");
    expect(await nameOf(listed)).toBe("Renamed");
    expect([...provider.reads].sort()).toEqual(["gone", "malformed", "moved", "unreadable"]);
    // Nothing was left for a next pass, so it is an incremental one.
    expect((await workCursor()).sync_token).not.toBeNull();
    await decideHeldDeletions();
    await expectGone(kind, gone, "gone");
  });

  it.each<[string, (signal: AbortSignal) => Promise<never>, { status: string; last_error_code: string }]>([
    [
      "a rate limit",
      () => Promise.reject(new CalendarSyncProviderError("rateLimited")),
      { status: "error", last_error_code: "rateLimited" },
    ],
    [
      "a refused sign-in",
      () => Promise.reject(new CalendarSyncReauthorizationRequiredError()),
      { status: "needsReauthorization", last_error_code: "reauthorizationRequired" },
    ],
    [
      "a refused grant",
      () => Promise.reject(new CalendarSyncConsentRequiredError()),
      { status: "needsConsent", last_error_code: "consentRequired" },
    ],
    [
      "the pass's deadline",
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new CalendarSyncProviderError("timeout")), { once: true });
        }),
      { status: "error", last_error_code: "timeout" },
    ],
  ])("fails the pass and changes nothing when the read meets %s", async (label, answer, state) => {
    const [lost, listed] = await synced(kind, [single("lost", "Lost"), single("listed", "Listed")]);
    if (!lost || !listed) throw new Error("Not every Event was synced");
    member.fake.putEvent("work", { ...single("listed", "Renamed"), etag: '"listed-2"' });
    provider.unlisted.add("lost");
    provider.answers.set("lost", answer);

    const failed = fullPass(provider.registry(), label === "the pass's deadline" ? 3_000 : undefined);

    if (state.status === "error") await expect(failed).rejects.toMatchObject({ code: state.last_error_code });
    else expect(await failed).toBeNull();
    expect(provider.reads).toEqual(["lost"]);
    expect(await accountState()).toEqual(state);
    await expectStays(kind, lost, "lost");
    await expectStays(kind, listed, "listed");
    expect(await nameOf(listed)).toBe("Listed");
    expect((await workCursor()).sync_token).toBeNull();
  });

  const BULK = Array.from({ length: 101 }, (_, index) => single(`bulk-${index}`, `Bulk ${index}`));

  it("reads 100 of 101 Events and leaves the last one when the provider has every one read", async () => {
    await synced(kind, BULK);
    for (const event of BULK) provider.unlisted.add(event.remoteId);

    expect(await fullPass()).toMatchObject({ kind: "applied", cancelled: [] });
    expect(new Set(provider.reads).size).toBe(100);
    expect((await workCursor()).sync_token).not.toBeNull();
    await pass();
    expect(provider.reads).toHaveLength(100);
  }, 240_000);

  it("reads 100 of 101 deleted Events in one pass and the last one in the next", async () => {
    const itemIds = await synced(kind, BULK);
    /** Those deleted, or found deleted while the deletion is held. */
    const goneCount = async () => {
      const stored = await Promise.all(itemIds.map((itemId) => worlds.stored(itemId)));
      const deleted = stored.filter((item) => item.deleted || item.properties.cancelled === true).length;
      return deleted + (await worlds.heldCopies(member)).length;
    };
    for (const event of BULK) member.fake.deleteEvent("work", event.remoteId);
    await fullPass();
    expect(new Set(provider.reads).size).toBe(100);
    expect(await goneCount()).toBe(100);
    expect(await workCursor()).toEqual({ sync_token: null, ctag: null });

    provider.reads.length = 0;
    await pass();
    // The deletions that are held are read again beside the last one.
    expect(provider.reads).toHaveLength(kind === "space" ? 101 : 1);
    expect(await goneCount()).toBe(101);
    expect((await workCursor()).sync_token).not.toBeNull();
    for (let passes = 0; passes < 3; passes += 1) await pass();
    expect(await worlds.heldCopies(member)).toEqual([]);
    expect(await goneCount()).toBe(101);
  }, 240_000);
});

describe.each(KINDS)("an unlisted exception of a %s series", (kind) => {
  it.each<[string, Error | null]>([
    ["is not read and stays when the read of its series fails", new CalendarSyncProviderError("invalidResponse")],
    ["is read after its series and goes when both are gone", null],
  ])("%s", async (_case, failure) => {
    const day = inDays(14);
    const series = weekly("series", { date: inDays(7), recurrenceRule: "FREQ=WEEKLY" });
    const exception = exceptionOf("series", day);
    member.fake.putEvent("work", exception);
    const seriesId = await syncedOne(kind, series);
    const [occurrence] = await worlds.occurrencesOf(seriesId);
    if (occurrence === undefined) throw new Error("The series has no exception");
    member.fake.deleteEvent("work", exception.remoteId);
    member.fake.deleteEvent("work", "series");
    if (failure !== null) provider.answers.set("series", () => Promise.reject(failure));

    expect(await fullPass()).toMatchObject({ kind: "applied" });

    expect(provider.reads).toEqual(failure === null ? ["series", exception.remoteId] : ["series"]);
    if (failure === null) await decideHeldDeletions();
    const stored = await worlds.stored(occurrence.id);
    const isGone = stored.deleted || stored.properties.cancelled === true;
    expect(isGone).toBe(failure === null);
    if (failure !== null) {
      await expectStays(kind, seriesId, "series");
      provider.answers.clear();
      await fullPass();
      await decideHeldDeletions();
    }
    await expectGone(kind, seriesId, "series");
    await expectGone(kind, occurrence.id, exception.remoteId);
    expect((await workCursor()).sync_token).not.toBeNull();
  });
});

it("neither reads nor deletes an Event a push stored since the full fetch began", async () => {
  await syncedOne("personal", single("listed", "Listed"));
  const workId = await calendarItemId("work");
  let finishFetch = (): void => {};
  const mayFinish = new Promise<void>((resolve) => (finishFetch = resolve));
  const listing = new Promise<void>((resolve) => {
    provider.afterFetch = async () => {
      resolve();
      await mayFinish;
    };
  });

  const running = fullPass();
  await listing;
  const swim = await worlds.inTenant(member.tenantId, (client) =>
    createEventInCalendar(client, { properties: { name: "Swim", date: inDays(10) } }, workId, {
      writer: USER,
      actingUserId: member.userId,
    }),
  );
  await runInTenant(member.tenantId, () =>
    handleCalendarEventPushTask(pool, { eventItemId: swim.id }, { adapters: provider.registry() }),
  );
  const pushed = member.fake.events("work").find((event) => event.fields.name === "Swim");
  if (pushed === undefined) throw new Error("The push created nothing");
  // A read that does not see the new Event yet would be taken for a deletion.
  provider.answers.set(pushed.remoteId, () => Promise.resolve(null));
  finishFetch();

  expect(await running).toMatchObject({ kind: "applied", cancelled: [] });
  expect(provider.reads).toEqual([]);
  await expectStays("personal", swim.id, pushed.remoteId);
});

describe.each(KINDS)("the push of a change of a %s Event the provider answers as gone", (kind) => {
  let itemId: string;

  beforeEach(async () => {
    itemId = await syncedOne(kind, single("dinner", "Dinner"));
    if (kind === "space") {
      await worlds.edit(world, member, itemId, { name: "Late dinner" });
      return;
    }
    const events = await worlds.inTenant(member.tenantId, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    if (events === null) throw new Error("The tenant has no Events database");
    await runInTenant(member.tenantId, () =>
      createChokePoint(pool).updateItem(
        { databaseId: events.id, itemId, propertiesPatch: { name: "Late dinner" } },
        member.userId,
        member.userId,
        USER,
      ),
    );
  }, 60_000);

  const push = () =>
    kind === "space"
      ? runInTenant(world.space, () =>
          handleCalendarBoundEventPushTask(pool, { eventItemId: itemId }, { adapters: provider.registry() }),
        )
      : runInTenant(member.tenantId, () =>
          handleCalendarEventPushTask(pool, { eventItemId: itemId }, { adapters: provider.registry() }),
        );

  it("fails as unavailable while the account does not list the calendar, and keeps the Event", async () => {
    provider.calendarLost = true;

    await expect(push()).rejects.toMatchObject({ code: "providerUnavailable" });

    await expectStays(kind, itemId, "dinner");
    expect(await nameOf(itemId)).toBe("Late dinner");
    if (kind === "personal") return;
    expect(await pass()).toMatchObject({ kind: "applied" });
    expect((await worlds.bindings(world, itemId)).map(({ state }) => state)).toEqual(["ended"]);
    expect((await worlds.stored(itemId)).properties.cancelled).not.toBe(true);
  });

  it("is lost to the deletion while the account lists the calendar", async () => {
    member.fake.deleteEvent("work", "dinner");
    if (kind === "space") {
      expect(await push()).toEqual({ kind: "waiting", code: "remoteEventGone" });
      await expectStays(kind, itemId, "dinner");
      // The next pass learns nothing of the event: it is not listed, and the provider is unavailable for its read.
      provider.answers.set("dinner", () => Promise.reject(new CalendarSyncProviderError("providerUnavailable")));
      expect(await fullPass()).toMatchObject({ kind: "applied" });
      await expectStays(kind, itemId, "dinner");
      expect(await push()).toEqual({ kind: "waiting", code: "remoteEventGone" });
      provider.answers.clear();
      await pass();
      await pass();
      expect(await push()).toEqual({ kind: "nothing" });
    } else {
      expect(await push()).toMatchObject({ kind: "merged", overwritten: ["name"] });
    }

    await expectGone(kind, itemId, "dinner");
  });
});

/** Four Wednesdays inside the window; the exception is on the second. */
const FIRST_DAY = TODAY.plus({ weeks: 2 }).set({ weekday: 3 });
const DAYS = [0, 1, 2, 3].map((weeks) => FIRST_DAY.plus({ weeks }).toISODate() ?? "");
const [SERIES_START = "", EXCEPTION_DAY = ""] = DAYS;

/** Microsoft's answers about the calendar `work`, which holds one series and at most its one exception. */
class GraphStandIn {
  private readonly series = weekly("series", {
    date: SERIES_START,
    recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;COUNT=4",
  });
  /** The exception of `EXCEPTION_DAY`; `null` while that day is a plain occurrence. */
  exception: RemoteEvent | null = exceptionOf("series", EXCEPTION_DAY);
  /** Whether Microsoft answers the exception as cancelled. */
  isExceptionCancelled = false;
  private round = 0;

  private instanceOf(day: string): Record<string, unknown> {
    const occurrence = exceptionOf("series", day, { timeFrom: "09:00", timeTo: "09:30" }, { etag: '"plain"' });
    return day === EXCEPTION_DAY && this.exception !== null
      ? { ...this.jsonOf(this.exception, "exception"), isCancelled: this.isExceptionCancelled }
      : this.jsonOf(occurrence, "occurrence");
  }

  private jsonOf(event: RemoteEvent, type: string): Record<string, unknown> {
    const { recurrenceId } = event.fields;
    return {
      ...graphEventBodyOf(event.fields, ZONE),
      id: event.remoteId,
      "@odata.etag": event.etag,
      type,
      seriesMasterId: event.seriesRemoteId,
      originalStart: recurrenceId === null ? null : DateTime.fromISO(recurrenceId, { zone: ZONE }).toUTC().toISO(),
      originalStartTimeZone: "Central Europe Standard Time",
      isCancelled: false,
    };
  }

  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace("/v1.0/me/", "");
    const instances = DAYS.map((day) => this.instanceOf(day));
    if (path === "calendars/work/calendarView/delta") {
      this.round += 1;
      return Response.json({
        value: instances,
        "@odata.deltaLink": `https://graph.microsoft.com/v1.0/me/calendars/work/calendarView/delta?$deltatoken=${this.round}`,
      });
    }
    if (path === "events/series") return Response.json(this.jsonOf(this.series, "seriesMaster"));
    if (path === `events/series-${EXCEPTION_DAY}`) return Response.json(this.instanceOf(EXCEPTION_DAY));
    if (path === "events/series/instances") return Response.json({ value: instances });
    throw new Error(`The Graph stand-in has no answer to ${url.pathname}`);
  };

  /** The Microsoft adapter for `work`; the person's other calendars are the fake provider's. */
  registry(): CalendarSyncAdapterRegistry {
    const base = member.fake.adapter();
    const microsoft = new GraphCalendarAdapter({
      getAccessToken: async () => "access",
      tenantTimeZone: ZONE,
      fetchImpl: this.fetch,
    });
    const adapter: CalendarSyncAdapter = {
      ...base,
      fetchChanges: (calendar, cursor, options) =>
        calendar.remoteId === "work"
          ? microsoft.fetchChanges(calendar, cursor, options)
          : base.fetchChanges(calendar, cursor, options),
      getEvent: (...args) => microsoft.getEvent(...args),
    };
    return { imap: () => adapter };
  }
}

describe.each(KINDS)("a Microsoft exception of a %s series", (kind) => {
  it.each([
    { fetch: "an incremental", cancelled: false },
    { fetch: "a full", cancelled: false },
    { fetch: "an incremental", cancelled: true },
    { fetch: "a full", cancelled: true },
  ])("is as Microsoft has it after $fetch fetch, cancelled: $cancelled", async ({ fetch, cancelled }) => {
    const graph = new GraphStandIn();
    expect(await fullPass(graph.registry())).toMatchObject({ kind: "applied" });
    const seriesId = await eventOfKind(kind, "series");
    const occurrences = async () => (await worlds.occurrencesOf(seriesId)).map((item) => item.id);
    const before = await occurrences();
    expect(before).toHaveLength(1);
    const timeline = async (): Promise<string[]> => {
      const [from = "", to = ""] = [DAYS[0], DAYS[3]];
      if (kind === "personal") return worlds.personalDays(member, from, to);
      const entries = await worlds.timeline(world, member, from, to);
      return entries.map(
        (entry) => `${entry.date} ${entry.timeFrom ?? "-"}${entry.status === null ? "" : " cancelled"}`,
      );
    };
    expect(await timeline()).toContain(`${EXCEPTION_DAY} 10:00`);

    // Microsoft makes it a plain occurrence again when the series changes.
    if (cancelled) graph.isExceptionCancelled = true;
    else graph.exception = null;
    expect(await (fetch === "a full" ? fullPass(graph.registry()) : pass(graph.registry()))).toMatchObject({
      kind: "applied",
    });

    const plain = DAYS.map((day) => `${day} 09:00`);
    if (!cancelled) {
      expect(await timeline()).toEqual(plain);
      expect(await occurrences()).toEqual(before);
      return;
    }
    const shownCancelled = kind === "space" ? [`${EXCEPTION_DAY} 10:00 cancelled`] : [];
    expect(await timeline()).toEqual([plain[0], ...shownCancelled, plain[2], plain[3]]);
  });
});
