import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { DateTime } from "luxon";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CalendarSyncAdapterRegistry, RemoteEvent } from "../calendar/sync/adapter.js";
import { GraphCalendarAdapter } from "../calendar/sync/adapters/graph/graphCalendarAdapter.js";
import { graphEventBodyOf } from "../calendar/sync/adapters/graph/graphEventMapping.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarEventPushTask, MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { FakeCalendarProvider } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The two push jobs reading the provider's version of an exception that lies before the sync window: `getEvent` is the
// Microsoft adapter's own over a stand-in for Graph, every other call is the fake provider's, on the same events.

const ZONE = "Europe/Prague";
const SERIES = weekly("series", { date: "2025-06-04" });
/** A Wednesday the sync window, which starts a year before the day of the test, has left behind for good. */
const DAY = "2025-06-11";
const USER = { writerKind: "user" } as const;

/** Graph's answers about the calendar `work` of `fake`; `/instances` lists the exceptions of the asked range only. */
class GraphStandIn {
  /** The event whose single read answers a start no one can read. */
  unreadableId: string | null = null;

  constructor(private readonly fake: FakeCalendarProvider) {}

  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const match = /^\/v1\.0\/me\/events\/([^/]+)(\/instances)?$/.exec(url.pathname);
    if (match?.[1] === undefined) throw new Error(`The Graph stand-in has no answer to ${url.pathname}`);
    const id = decodeURIComponent(match[1]);
    const events = this.fake.events("work");
    if (match[2] !== undefined) {
      const from = Date.parse(url.searchParams.get("startDateTime") ?? "");
      const to = Date.parse(url.searchParams.get("endDateTime") ?? "");
      const listed = events.filter((event) => {
        const start = DateTime.fromISO(event.fields.date, { zone: ZONE }).toMillis();
        return event.seriesRemoteId === id && start >= from && start < to;
      });
      return Response.json({ value: listed.map(graphJsonOf) });
    }
    const event = events.find(({ remoteId }) => remoteId === id);
    return event === undefined
      ? Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 })
      : Response.json({
          ...graphJsonOf(event),
          ...(id === this.unreadableId ? { start: { dateTime: "not a time", timeZone: "UTC" } } : {}),
        });
  };
}

function graphJsonOf(event: RemoteEvent): Record<string, unknown> {
  const { fields } = event;
  return {
    ...graphEventBodyOf(fields, ZONE),
    id: event.remoteId,
    "@odata.etag": event.etag,
    type:
      event.seriesRemoteId !== null ? "exception" : fields.recurrenceRule !== null ? "seriesMaster" : "singleInstance",
    seriesMasterId: event.seriesRemoteId,
    originalStart:
      fields.recurrenceId === null ? null : DateTime.fromISO(fields.recurrenceId, { zone: ZONE }).toUTC().toISO(),
    originalStartTimeZone: "Central Europe Standard Time",
    isCancelled: false,
  };
}

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });
const pushRow = z.object({ status: z.string(), last_error_code: z.string().nullable() });

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let worlds: ReturnType<typeof boundEventWorlds>;
let world: BoundWorld;
let member: Person;
let graph: GraphStandIn;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  world = await worlds.newWorld();
  member = world.a;
  graph = new GraphStandIn(member.fake);
}, 120_000);

function adapters(): CalendarSyncAdapterRegistry {
  const microsoft = new GraphCalendarAdapter({
    getAccessToken: async () => "access",
    tenantTimeZone: ZONE,
    fetchImpl: graph.fetch,
  });
  const adapter = {
    ...member.fake.adapter(),
    getEvent: (...args: Parameters<typeof microsoft.getEvent>) => microsoft.getEvent(...args),
  };
  return { imap: () => adapter };
}

/** A new version at the provider, with another ETag than the stored one. */
function changeAtProvider(fields: Partial<RemoteEvent["fields"]>): void {
  const current = member.fake.event("work", exceptionId);
  member.fake.putEvent("work", { ...current, etag: '"elsewhere"', fields: { ...current.fields, ...fields } });
}

const exceptionId = `${SERIES.remoteId}-${DAY}`;

async function overwrittenNotifications(): Promise<number> {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
    [member.tenantId],
  );
  return countRow.parse(rows[0]).n;
}

describe("the push of a space Event that is an exception before the sync window", () => {
  let seriesId: string;
  let eventId: string;

  beforeEach(async () => {
    seriesId = await worlds.attachRemote(world, member, SERIES, { others: [exceptionOf(SERIES.remoteId, DAY)] });
    const [exception, ...others] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined || others.length > 0) throw new Error("The space series has not one exception");
    eventId = exception.id;
  }, 60_000);

  const push = () =>
    runInTenant(world.space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: adapters() }),
    );

  const expectStillBound = async () => {
    expect((await worlds.stored(eventId)).properties.cancelled).not.toBe(true);
    expect(await worlds.boundStates(member)).toContainEqual({
      calendar: "work",
      remoteId: exceptionId,
      spaceEventId: eventId,
    });
    expect((await worlds.bindings(world, seriesId)).map((binding) => binding.state)).toEqual(["active"]);
  };

  it("leaves the Event alone after a change taken back before the push", async () => {
    await worlds.edit(world, member, eventId, { name: "Renamed" });
    await worlds.edit(world, member, eventId, { name: "Weekly" });

    expect(await push()).toEqual({ kind: "sent", operation: "update" });

    await expectStillBound();
    expect(member.fake.writes.filter((write) => write.kind === "put")).toEqual([]);
  });

  it("merges a change that meets another ETag and sends it", async () => {
    await worlds.edit(world, member, eventId, { name: "Renamed" });
    changeAtProvider({ place: "Room B" });

    expect(await push()).toEqual({ kind: "merged", overwritten: [] });

    await expectStillBound();
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Renamed", place: "Room B" });
    expect(member.fake.event("work", exceptionId).fields).toMatchObject({
      name: "Renamed",
      place: "Room B",
      recurrenceId: `${DAY}T09:00`,
    });
    expect(await overwrittenNotifications()).toBe(0);
  });

  it("fails after its last attempt when the provider's version cannot be read, and keeps the Event", async () => {
    await worlds.edit(world, member, eventId, { name: "Renamed" });
    changeAtProvider({ place: "Room B" });
    graph.unreadableId = exceptionId;

    for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
      await expect(push()).rejects.toMatchObject({ code: "invalidResponse" });
    }
    expect(await push()).toEqual({ kind: "failed", code: "invalidResponse" });

    const { rows } = await admin.query(
      "SELECT status, last_error_code FROM bound_event_push_state WHERE tenant_id = $1 AND event_item_id = $2",
      [world.space, eventId],
    );
    expect(z.array(pushRow).parse(rows)).toEqual([{ status: "failed", last_error_code: "invalidResponse" }]);
    await expectStillBound();
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Renamed", place: "Room A" });
    expect(await overwrittenNotifications()).toBe(0);
  });
});

describe("the push of a personal Event that is an exception before the sync window", () => {
  let eventsDatabaseId: string;
  let eventId: string;

  beforeEach(async () => {
    member.fake.putEvent("work", SERIES);
    member.fake.putEvent("work", exceptionOf(SERIES.remoteId, DAY));
    await worlds.pass(member);
    const { rows } = await admin.query(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [member.tenantId, exceptionId],
    );
    eventId = idRow.parse(rows[0]).id;
    const database = await worlds.inTenant(member.tenantId, (client) =>
      getDatabaseByModuleId(client, EVENTS_MODULE_ID),
    );
    if (database === null) throw new Error("The tenant has no Events database");
    eventsDatabaseId = database.id;
  }, 60_000);

  const push = () =>
    runInTenant(member.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: adapters() }),
    );

  it("merges a change that meets another ETag, and the Event is not in the trash", async () => {
    await runInTenant(member.tenantId, () =>
      chokePoint.updateItem(
        { databaseId: eventsDatabaseId, itemId: eventId, propertiesPatch: { name: "Renamed" } },
        member.userId,
        member.userId,
        USER,
      ),
    );
    changeAtProvider({ place: "Room B" });

    expect(await push()).toEqual({ kind: "merged", overwritten: [] });

    expect(await worlds.stored(eventId)).toMatchObject({
      deleted: false,
      properties: { name: "Renamed", place: "Room B" },
    });
    expect(member.fake.event("work", exceptionId).fields).toMatchObject({ name: "Renamed", place: "Room B" });
    expect(await overwrittenNotifications()).toBe(0);
  });

  it("deletes the exception at the provider when a trash meets another ETag", async () => {
    await runInTenant(member.tenantId, () => chokePoint.softDeleteItem(eventsDatabaseId, eventId, member.userId, USER));
    changeAtProvider({ place: "Room B" });

    expect(await push()).toEqual({ kind: "sent", operation: "delete" });

    expect(member.fake.events("work").map(({ remoteId }) => remoteId)).toEqual([SERIES.remoteId, "unrelated"]);
  });
});
