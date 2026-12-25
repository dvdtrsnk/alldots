import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { endMemberSourceOfTruthBindings } from "../calendar/calendarBindingStore.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { createEndEventSeriesRouteHandler } from "../calendar/eventSeriesRouteHandlers.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { createRemindersFeedRouteHandler } from "../calendar/remindersFeedRouteHandler.js";
import type { CalendarSyncAdapter, RemoteEventFields } from "../calendar/sync/adapter.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, lockTrashPurge, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { attachSyncedEvent, runQueuedPairingJobs, syncedEventId } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { actWhileHeld, actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The cancelled and changed days of a series on their way through a provider's cancellation, an attach to a space, the
// end of the series at its provider and a split or an end of the series. The series is every Wednesday from 2 December
// 2026, 9:00-9:30 in Prague.

pinServerDay("2026-12-01");

const USER = { writerKind: "user" } as const;
const FROM = "2026-12-01";
const TO = "2026-12-18";
const FIRST = "2026-12-02";
const DAY = "2026-12-09";
const LAST = "2026-12-16";
/** The starts of the two weeks of reminders that hold 2 and 9 December, a week being the most one read gives. */
const REMINDED_WEEKS = ["2026-11-30T23:00:00Z", "2026-12-07T23:00:00Z"];

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let worlds: ReturnType<typeof boundEventWorlds>;

interface PersonalSeries {
  seriesId: string;
  remoteId: string;
}

/** A synced series of `a`'s own calendar: one with the provider's raw rule, or one made in the app. */
const SERIES = [
  {
    kind: "a raw rule",
    make: async ({ a }: BoundWorld): Promise<PersonalSeries> => {
      const remoteId = `weekly-${randomUUID()}`;
      a.fake.putEvent("work", weekly(remoteId));
      await worlds.pass(a);
      return { seriesId: await syncedEventId(admin, a.tenantId, remoteId), remoteId };
    },
  },
  { kind: "a recurrence", make: ({ a }: BoundWorld): Promise<PersonalSeries> => worlds.ownSyncedRecurrence(a) },
];

const attach = (world: BoundWorld, remoteId: string): Promise<string> =>
  attachSyncedEvent(admin, pool, world.a, remoteId, world.space);

const eventsDatabaseOf = (person: Person): Promise<string> =>
  worlds.inTenant(person.tenantId, async (client) => {
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (events === null) throw new Error("The tenant has no Events database");
    return events.id;
  });

/** Trashes the item of the occurrence of `day` in the person's own calendar, as cancelling it does. */
async function cancelWithClient(client: PoolClient, person: Person, seriesId: string, day: string): Promise<string> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("The tenant has no Events database");
  const { item } = await materializeEventOccurrence(client, {
    seriesId,
    occurrenceDate: day,
    options: { writer: USER, actingUserId: person.userId },
  });
  await itemDeleteWithClient(client, events.id, item.id, {
    queueAffinity: createActionQueueAffinity(),
    actingUserId: person.userId,
    writer: USER,
  });
  return item.id;
}

const cancel = (person: Person, seriesId: string, day: string): Promise<string> =>
  worlds.inTenant(person.tenantId, (client) => cancelWithClient(client, person, seriesId, day));

const pushPersonal = (person: Person, eventItemId: string) =>
  runInTenant(person.tenantId, () =>
    handleCalendarEventPushTask(pool, { eventItemId }, { adapters: person.fake.registry() }),
  );

const editPersonal = (person: Person, itemId: string, propertiesPatch: Record<string, unknown>) =>
  runInTenant(person.tenantId, async () => {
    const events = (await chokePoint.listDatabases()).find((database) => database.ownerModuleId === EVENTS_MODULE_ID);
    if (events === undefined) throw new Error("The tenant has no Events database");
    return chokePoint.updateItem(
      { databaseId: events.id, itemId, propertiesPatch },
      person.userId,
      person.userId,
      USER,
    );
  });

/** What the space's calendar shows, as `<date> <start>`. */
const shown = async (world: BoundWorld): Promise<string[]> =>
  (await worlds.timeline(world, world.owner, FROM, TO)).map((entry) => `${entry.date} ${entry.timeFrom ?? "-"}`);

/**
 * The start days of the reminders until 14 December that the feed of the scope in force gives. Of a series with a
 * `recurrence` the feed lists the stored occurrences only.
 */
async function remindedDays(): Promise<string[]> {
  const days: string[] = [];
  for (const from of REMINDED_WEEKS) {
    const url = `/api/calendar/reminders?from=${encodeURIComponent(from)}&hours=168`;
    const { body } = await createRemindersFeedRouteHandler(pool)({ req: { url } });
    days.push(...body.filter((entry) => entry.title === "Weekly").map((entry) => entry.startsAt.slice(0, 10)));
  }
  return days;
}

/** The start days of the space's calendar feed until the last day looked at, in order. */
async function fedDays(world: BoundWorld): Promise<string[]> {
  const feed = await (await worlds.feedOf(world, world.owner))();
  const days = [...feed.matchAll(/^DTSTART[^:]*:(\d{4})(\d{2})(\d{2})/gm)].map(([, y, m, d]) => `${y}-${m}-${d}`);
  return days.filter((day) => day >= FROM && day <= TO).sort();
}

function putAtProvider(person: Person, remoteId: string, fields: Partial<RemoteEventFields>): void {
  const master = person.fake.event("work", remoteId);
  person.fake.putEvent("work", { ...master, etag: `"${randomUUID()}"`, fields: { ...master.fields, ...fields } });
}

/** The provider changes the person's copy, and their next pass brings the change. */
async function changeAtProvider(person: Person, remoteId: string, fields: Partial<RemoteEventFields>): Promise<void> {
  putAtProvider(person, remoteId, fields);
  await worlds.pass(person);
}

/** The provider cancels the occurrence of `day`, the only one it leaves out then. */
const cancelAtProvider = (person: Person, remoteId: string, day: string): Promise<void> =>
  changeAtProvider(person, remoteId, { exceptionDates: [`${day}T09:00`] });

/** Removes a trashed item for good, as the sweep of the trash does once its time is over. */
const purge = (tenantId: string, itemId: string) =>
  runInTenant(tenantId, () => chokePoint.purgeExpiredTrashSubtree(itemId, new Date("2100-01-01T00:00:00Z")));

async function overwrittenNotices(person: Person): Promise<number> {
  const { rows } = await admin.query(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
    [person.tenantId],
  );
  return z.object({ n: z.number() }).parse(rows[0]).n;
}

const endBinding = (world: BoundWorld, person: Person) =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) => endMemberSourceOfTruthBindings(client, world.space, person.userId)),
  );

const end = (world: BoundWorld, seriesId: string, from: string) =>
  worlds.as(world, world.b, () =>
    createEndEventSeriesRouteHandler(pool)({
      params: { seriesId },
      body: { from },
      identity: { user: { id: world.b.userId } },
    }),
  );

async function spaceItemCount(world: BoundWorld): Promise<number> {
  const { rows } = await admin.query("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1", [world.space]);
  return z.object({ n: z.number() }).parse(rows[0]).n;
}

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

describe("a day the provider cancels of a series with a recurrence", () => {
  it("is gone from the member's own calendar, while the other days stay", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await worlds.ownSyncedRecurrence(a);
    await editPersonal(a, seriesId, { alertMinutes: 10 });
    await pushPersonal(a, seriesId);
    expect((await worlds.stored(seriesId)).properties.nextOccurrenceDate).toBe(FIRST);

    await cancelAtProvider(a, remoteId, FIRST);

    const { properties } = await worlds.stored(seriesId);
    expect(properties).toMatchObject({
      recurrence: { kind: "weekdays", days: ["wed"] },
      exceptionDates: [`${FIRST}T09:00`],
      nextOccurrenceDate: DAY,
    });
    expect(await worlds.personalDays(a, FROM, TO)).toEqual([`${DAY} 09:00`, `${LAST} 09:00`]);
    const open = (date: string) =>
      runInTenant(a.tenantId, () =>
        createMaterializeEventOccurrenceRouteHandler(pool)({
          params: { seriesId, date },
          identity: { user: { id: a.userId } },
        }),
      );
    await expect(open(FIRST)).rejects.toMatchObject({ status: 400, details: { field: "date" } });
    expect(await open(DAY)).toMatchObject({ status: 201 });
    expect(await runInTenant(a.tenantId, remindedDays)).toEqual([DAY]);
  });

  it("is gone from a space, also after a time change of the series, while the other days stay", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const { seriesId, remoteId } = await worlds.attachOwnRecurrence(world, a);
    await worlds.setOwn(world, b, seriesId, { alertMinutes: 10 });
    expect(await fedDays(world)).toEqual([FIRST, DAY, LAST]);

    await cancelAtProvider(a, remoteId, FIRST);

    expect((await worlds.stored(seriesId)).properties).toMatchObject({
      recurrence: { kind: "weekdays", days: ["wed"] },
      nextOccurrenceDate: DAY,
    });
    expect(await shown(world)).toEqual([`${DAY} 09:00`, `${LAST} 09:00`]);
    expect(await fedDays(world)).toEqual([DAY, LAST]);
    await expect(worlds.openOccurrence(world, b, seriesId, FIRST)).rejects.toMatchObject({ status: 400 });

    await worlds.edit(world, a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
    expect(await shown(world)).toEqual([`${DAY} 08:00`, `${LAST} 08:00`]);
    expect(await worlds.openOccurrence(world, b, seriesId, DAY)).toMatchObject({ status: 201 });
    expect(await worlds.as(world, b, remindedDays)).toEqual([DAY]);
  });
});

describe.each(SERIES)("a day cancelled in Alldots of a series with $kind, attached to a space", ({ make }) => {
  it("is not shown there when the cancellation had reached the provider", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "sent", operation: "delete" });

    const spaceSeriesId = await attach(world, remoteId);

    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    expect(await fedDays(world)).toEqual([FIRST, LAST]);
    expect((await worlds.stored(spaceSeriesId)).properties.exceptionDates).toEqual([`${DAY}T09:00`]);
    expect(await worlds.pushes(world)).toEqual([]);
  });

  it.each([
    { what: "its push still waited", refused: false },
    { what: "its push waited for the series the provider had changed", refused: true },
  ])("is not shown there when $what, and the bound push of the series takes it there", async ({ refused }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    if (refused) {
      putAtProvider(a, remoteId, { place: "Room B" });
      expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "waiting", code: "seriesChanged" });
    }

    const spaceSeriesId = await attach(world, remoteId);

    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "nothing" });
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toBeNull();

    expect(await worlds.pushes(world)).toEqual([{ event_item_id: spaceSeriesId, status: "pending" }]);
    expect(await worlds.push(world, a, spaceSeriesId)).toEqual(
      refused ? { kind: "merged", overwritten: [] } : { kind: "sent", operation: "update" },
    );

    const place = refused ? "Room B" : "Room A";
    expect(a.fake.event("work", remoteId).fields).toMatchObject({ exceptionDates: [`${DAY}T09:00`], place });
    await worlds.pass(a);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    expect((await worlds.stored(spaceSeriesId)).properties.place).toBe(place);
  });

  it("is not shown there when the series changed its time after the cancellation", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, DAY));
    await editPersonal(a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
    await pushPersonal(a, seriesId);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${DAY}T08:00`]);
    expect(await worlds.personalDays(a, FROM, TO)).toEqual([`${FIRST} 08:00`, `${LAST} 08:00`]);

    await attach(world, remoteId);

    expect(await shown(world)).toEqual([`${FIRST} 08:00`, `${LAST} 08:00`]);
  });

  it("is not shown there when it was cancelled while the attach ran", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);

    const { waited, outcome } = await actWhileHeld(
      admin,
      (fn) => worlds.inTenant(a.tenantId, fn),
      (client) => cancelWithClient(client, a, seriesId, DAY),
      () => attach(world, remoteId),
    );

    expect(waited).toBe(true);
    expect(outcome.status).toBe("fulfilled");
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
  });
});

describe.each(SERIES)("a day cancelled in Alldots of a series with $kind", ({ make }) => {
  it("reaches the provider at the time the series has when its push runs", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    await editPersonal(a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
    await pushPersonal(a, seriesId);

    await pushPersonal(a, cancelledId);

    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${DAY}T08:00`]);
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([`${DAY}T08:00`]);
  });

  it("counts together with the days the provider cancelled and took back while its bound push waited", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    await cancelAtProvider(a, remoteId, LAST);
    await cancel(a, seriesId, DAY);
    const spaceSeriesId = await attach(world, remoteId);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`]);

    await cancelAtProvider(a, remoteId, FIRST);
    expect(await worlds.push(world, a, spaceSeriesId)).toEqual({ kind: "merged", overwritten: [] });

    expect(await shown(world)).toEqual([`${LAST} 09:00`]);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${FIRST}T09:00`, `${DAY}T09:00`]);
    expect(await overwrittenNotices(a)).toBe(0);
    await worlds.pass(a);
    expect(await shown(world)).toEqual([`${LAST} 09:00`]);
  });

  it("stays cancelled in the space when an observer's provider cancels another or moves the series", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, DAY));
    const spaceSeriesId = await attach(world, remoteId);
    await worlds.writeThrough(world, a, true);
    const icalUid = z.string().parse((await worlds.stored(spaceSeriesId)).properties.icalUid);
    b.fake.putEvent("work", weekly("copy", {}, { icalUid }));
    await worlds.pass(b);
    expect(await worlds.bindings(world, spaceSeriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);

    await cancelAtProvider(b, "copy", FIRST);
    expect(await shown(world)).toEqual([`${LAST} 09:00`]);

    await changeAtProvider(b, "copy", {
      timeFrom: "10:00",
      timeTo: "10:30",
      exceptionDates: [`${FIRST}T10:00`],
    });
    expect(await shown(world)).toEqual([`${LAST} 10:00`]);
    expect((await worlds.stored(spaceSeriesId)).properties.exceptionDates).toEqual([`${FIRST}T10:00`, `${DAY}T10:00`]);
  });

  it("stays cancelled in the space when an observer's provider ends the series with its own spelling of the rule", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, DAY));
    const spaceSeriesId = await attach(world, remoteId);
    await worlds.writeThrough(world, a, true);
    const icalUid = z.string().parse((await worlds.stored(spaceSeriesId)).properties.icalUid);
    b.fake.putEvent("work", weekly("copy", { recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE" }, { icalUid }));
    await worlds.pass(b);

    await changeAtProvider(b, "copy", { recurrenceRule: "FREQ=WEEKLY;INTERVAL=1;BYDAY=WE;UNTIL=20261231T080000Z" });

    const { properties } = await worlds.stored(spaceSeriesId);
    expect(properties.recurrenceRule).toBe("FREQ=WEEKLY;INTERVAL=1;BYDAY=WE;UNTIL=20261231T080000Z");
    expect(properties.exceptionDates).toEqual([`${DAY}T09:00`]);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
  });

  it("is added to the list the series was given while its push was at the provider", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, FIRST));
    const lastId = await cancel(a, seriesId, LAST);
    const cancelledId = await cancel(a, seriesId, DAY);
    a.fake.beforeNextPutAnswer = async () => {
      await editPersonal(a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
      await purge(a.tenantId, lastId);
    };

    expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "sent", operation: "delete" });

    const cancelled = [`${FIRST}T08:00`, `${DAY}T08:00`, `${LAST}T08:00`];
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual(cancelled);
    await pushPersonal(a, seriesId);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual(cancelled);
  });

  it("stays cancelled when its item is purged while a push of the series merges the provider's change", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    await editPersonal(a, seriesId, { place: "Room B" });
    putAtProvider(a, remoteId, { exceptionDates: [`${LAST}T09:00`] });
    const adapter = a.fake.adapter();
    const purging: CalendarSyncAdapter = {
      ...adapter,
      getEvent: async (...input) => {
        await purge(a.tenantId, cancelledId);
        return adapter.getEvent(...input);
      },
    };
    const adapters = { imap: () => purging, gmail_api: () => purging, graph_api: () => purging };

    const pushed = await runInTenant(a.tenantId, () =>
      handleCalendarEventPushTask(pool, { eventItemId: seriesId }, { adapters }),
    );

    expect(pushed).toEqual({ kind: "merged", overwritten: [] });
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([`${DAY}T09:00`, `${LAST}T09:00`]);
    expect(await worlds.personalDays(a, FROM, TO)).toEqual([`${FIRST} 09:00`]);
  });

  it("stays cancelled after its purge when a provider that refused it cancels another day", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    putAtProvider(a, remoteId, { place: "Room B" });
    expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await purge(a.tenantId, cancelledId);

    await cancelAtProvider(a, remoteId, LAST);

    expect((await worlds.stored(seriesId)).properties).toMatchObject({
      place: "Room B",
      exceptionDates: [`${DAY}T09:00`, `${LAST}T09:00`],
    });
    expect(await worlds.personalDays(a, FROM, TO)).toEqual([`${FIRST} 09:00`]);
  });

  it("stays cancelled in the space and at the provider when the member moves the series to another time", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, DAY));
    const spaceSeriesId = await attach(world, remoteId);

    await worlds.edit(world, a, spaceSeriesId, { timeFrom: "08:00", timeTo: "08:30" });
    expect(await shown(world)).toEqual([`${FIRST} 08:00`, `${LAST} 08:00`]);
    await worlds.push(world, a, spaceSeriesId);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${DAY}T08:00`]);

    await worlds.edit(world, a, spaceSeriesId, { timeFrom: null, timeTo: null });
    expect(await shown(world)).toEqual([`${FIRST} -`, `${LAST} -`]);
    await worlds.push(world, a, spaceSeriesId);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([DAY]);

    await worlds.edit(world, a, spaceSeriesId, { timeFrom: "09:00", timeTo: "09:30" });
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
  });

  it("stays cancelled once the trash is emptied, with nothing sent to the provider for it", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    // The push never reached the provider, so the day is on no list before the purge.
    const written = a.fake.writes.length;

    expect((await purge(a.tenantId, cancelledId)).purgedItemIds).toEqual([cancelledId]);

    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([`${DAY}T09:00`]);
    expect(await worlds.personalDays(a, FROM, TO)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    expect(await pushPersonal(a, seriesId)).toEqual({ kind: "nothing" });
    expect(a.fake.writes).toHaveLength(written);
    // The day is the series' own now, which the attach takes along and the provider still has to learn.
    const spaceSeriesId = await attach(world, remoteId);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    await worlds.push(world, a, spaceSeriesId);
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${DAY}T09:00`]);
  });

  it.each([{ purged: false }, { purged: true }])(
    "is no cancelled day once the provider changed it, with its item purged: $purged",
    async ({ purged }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const { seriesId, remoteId } = await make(world);
      const cancelledId = await cancel(a, seriesId, DAY);
      a.fake.putEvent("work", exceptionOf(remoteId, DAY, { timeFrom: "11:00", timeTo: "11:30" }));
      await worlds.pass(a);
      if (purged) await purge(a.tenantId, cancelledId);
      const days = [`${FIRST} 09:00`, `${DAY} 11:00`, `${LAST} 09:00`];
      expect(await worlds.personalDays(a, FROM, TO)).toEqual(days);

      const spaceSeriesId = await attach(world, remoteId);

      expect((await worlds.stored(spaceSeriesId)).properties.exceptionDates ?? null).toBeNull();
      expect(await shown(world)).toEqual(days);
    },
  );

  it("takes the place of the oldest day when the purge finds the series' list full", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const full = Array.from(
      { length: 1000 },
      (_, index) => `${new Date(Date.UTC(2020, 0, 1 + index)).toISOString().slice(0, 10)}T09:00`,
    );
    await changeAtProvider(a, remoteId, { exceptionDates: full });
    const cancelledId = await cancel(a, seriesId, DAY);

    expect((await purge(a.tenantId, cancelledId)).purgedItemIds).toEqual([cancelledId]);

    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([...full.slice(1), `${DAY}T09:00`]);
  });

  it("is on the series once when the purge finds it there already", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);
    await pushPersonal(a, cancelledId);
    const before = await worlds.stored(seriesId);
    expect(before.properties.exceptionDates).toEqual([`${DAY}T09:00`]);

    await purge(a.tenantId, cancelledId);

    expect(await worlds.stored(seriesId)).toEqual(before);
  });
});

describe("a day cancelled in Alldots of a series of the space alone", () => {
  /** The Wednesdays of `weekly`, with the item of 9 December in the trash. */
  async function cancelledSeries() {
    const world = await worlds.newWorld();
    const { b } = world;
    const seriesId = await worlds.create(world, b, {
      name: "Weekly",
      date: FIRST,
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    const { item } = await worlds.openOccurrence(world, b, seriesId, DAY);
    await worlds.as(world, b, () => chokePoint.softDeleteItem(world.eventsDatabaseId, item.id, b.userId, USER));
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    return { world, seriesId, cancelledId: item.id };
  }

  const restore = (world: BoundWorld, itemId: string) =>
    worlds.as(world, world.b, () => chokePoint.restoreItem(world.eventsDatabaseId, itemId, world.b.userId, USER));

  it.each(["before", "after"] as const)(
    "is left out on the moved day of a split made %s the purge of its item",
    async (order) => {
      const { world, seriesId, cancelledId } = await cancelledSeries();
      if (order === "after") await purge(world.space, cancelledId);

      const answer = await worlds.split(world, world.b, seriesId, { from: DAY, to: "2026-12-10" });
      if (order === "before") await purge(world.space, cancelledId);

      expect(answer.item.properties.exceptionDates).toEqual(["2026-12-10T09:00"]);
      expect(await shown(world)).toEqual([`${FIRST} 09:00`, "2026-12-17 09:00"]);
    },
  );

  it("is shown once, on its own day, when its item is restored after a split that moved the series", async () => {
    const { world, seriesId, cancelledId } = await cancelledSeries();
    await worlds.split(world, world.b, seriesId, { from: DAY, to: "2026-12-10" });

    await restore(world, cancelledId);

    expect((await worlds.stored(cancelledId)).properties.seriesId).toBe(seriesId);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${DAY} 09:00`, "2026-12-17 09:00"]);
  });

  it("is not put on a series that is in the trash itself", async () => {
    const { world, seriesId, cancelledId } = await cancelledSeries();
    await worlds.as(world, world.b, () =>
      chokePoint.softDeleteItem(world.eventsDatabaseId, seriesId, world.b.userId, USER),
    );
    const before = await worlds.stored(seriesId);

    expect((await purge(world.space, cancelledId)).purgedItemIds).toEqual([cancelledId]);

    expect(await worlds.stored(seriesId)).toEqual(before);
  });

  it("is shown when its item is restored while the purge waits for the series, which keeps no such day", async () => {
    const { world, seriesId, cancelledId } = await cancelledSeries();

    const { waited, outcome } = await actWhileHeld(
      admin,
      (fn) => worlds.as(world, world.b, () => withTransaction(pool, fn)),
      async (client) => {
        await lockItemById(client, world.eventsDatabaseId, seriesId);
        await restoreItemWithClient(
          client,
          world.eventsDatabaseId,
          cancelledId,
          createActionQueueAffinity(),
          world.b.userId,
          USER,
        );
      },
      () => purge(world.space, cancelledId),
    );

    expect(waited).toBe(true);
    expect(outcome).toEqual({ status: "fulfilled", value: { purgedItemIds: [], blobStorageKeys: [] } });
    expect((await worlds.stored(seriesId)).properties.exceptionDates ?? null).toBeNull();
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${DAY} 09:00`, `${LAST} 09:00`]);
  });
});

/** What removes the person's own series for good, taking it to a space. */
interface Removal {
  person: Person;
  seriesId: string;
  remove: () => Promise<unknown>;
}

describe("the lock order of a series and its cancelled days", () => {
  it.each([
    {
      name: "restore",
      act: (person: Person, databaseId: string, itemId: string) =>
        chokePoint.restoreItem(databaseId, itemId, person.userId, USER),
      days: [`${FIRST} 09:00`, `${DAY} 09:00`, `${LAST} 09:00`],
    },
    {
      name: "purge",
      act: (person: Person, _databaseId: string, itemId: string) => purge(person.tenantId, itemId),
      days: [`${FIRST} 09:00`, `${LAST} 09:00`],
    },
  ])("has the $name of an occurrence wait for its series with the occurrence unlocked", async ({ act, days }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId } = await worlds.ownSyncedRecurrence(a);
    const cancelledId = await cancel(a, seriesId, DAY);
    const databaseId = await eventsDatabaseOf(a);
    const inOwnTenant = <R>(fn: (client: PoolClient) => Promise<R>) => worlds.inTenant(a.tenantId, fn);

    const { parkedSeen, waited, parked, outcome } = await actWhileParked<unknown, unknown>(
      admin,
      inOwnTenant,
      (client) => lockItemById(client, databaseId, seriesId),
      () => runInTenant(a.tenantId, () => act(a, databaseId, cancelledId)),
      () => inOwnTenant((client) => lockItemById(client, databaseId, cancelledId)),
    );

    expect([parkedSeen, waited]).toEqual([true, false]);
    expect([parked.status, outcome?.status]).toEqual(["fulfilled", "fulfilled"]);
    expect(await worlds.personalDays(a, FROM, TO)).toEqual(days);
  });

  it.each([
    {
      name: "an attach",
      prepare: async (world: BoundWorld): Promise<Removal> => {
        const { seriesId, remoteId } = await worlds.ownSyncedRecurrence(world.a);
        return { person: world.a, seriesId, remove: () => attach(world, remoteId) };
      },
    },
    {
      name: "a pairing",
      prepare: async (world: BoundWorld): Promise<Removal> => {
        const { a, b } = world;
        const { remoteId } = await worlds.ownSyncedRecurrence(a);
        b.fake.putEvent("work", weekly("copy", {}, { icalUid: a.fake.event("work", remoteId).icalUid }));
        await worlds.pass(b);
        await attach(world, remoteId);
        return {
          person: b,
          seriesId: await syncedEventId(admin, b.tenantId, "copy"),
          remove: () => runQueuedPairingJobs(admin, pool, world.space),
        };
      },
    },
  ])("has $name wait for a purge of the member's trash with the series unlocked", async ({ prepare }) => {
    const { person, seriesId, remove } = await prepare(await worlds.newWorld());
    const databaseId = await eventsDatabaseOf(person);
    const inOwnTenant = <R>(fn: (client: PoolClient) => Promise<R>) => worlds.inTenant(person.tenantId, fn);

    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      inOwnTenant,
      lockTrashPurge,
      remove,
      () => inOwnTenant((client) => lockItemById(client, databaseId, seriesId)),
    );

    expect([parkedSeen, waited]).toEqual([true, false]);
    expect([parked.status, outcome?.status]).toEqual(["fulfilled", "fulfilled"]);
    const { rows } = await admin.query("SELECT 1 FROM items WHERE id = $1", [seriesId]);
    expect(rows).toEqual([]);
  });
});

describe("a space series its provider cancelled", () => {
  it.each(SERIES)("with $kind gives an occurrence opened later the status, and no reminder", async ({ make }) => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const { remoteId } = await make(world);
    const seriesId = await attach(world, remoteId);
    await worlds.setOwn(world, b, seriesId, { alertMinutes: 10 });
    await worlds.openOccurrence(world, b, seriesId, DAY);
    const reminded = () => worlds.as(world, b, remindedDays);
    expect(await reminded()).toContain(DAY);
    a.fake.deleteEvent("work", remoteId);
    await worlds.passUntilDecided(a);

    const opened = await worlds.openOccurrence(world, b, seriesId, FIRST);

    expect(opened).toMatchObject({ status: 201, item: { properties: { cancelled: true } } });
    const entries = await worlds.timeline(world, b, FROM, TO);
    expect(entries.map((entry) => [entry.date, entry.status])).toEqual([
      [FIRST, "cancelled"],
      [DAY, "cancelled"],
      [LAST, "cancelled"],
    ]);
    expect(await reminded()).toEqual([]);
  });

  it("is refused a split with 409 and nothing written, and is ended with 200", async () => {
    const world = await worlds.newWorld();
    const { seriesId, remoteId } = await worlds.attachOwnRecurrence(world, world.a);
    world.a.fake.deleteEvent("work", remoteId);
    await worlds.passUntilDecided(world.a);
    const before = { count: await spaceItemCount(world), series: await worlds.stored(seriesId) };
    expect(before.series.properties.cancelled).toBe(true);

    for (const body of [{ from: DAY }, { from: DAY, to: "2026-12-10" }, { from: FIRST }]) {
      await expect(worlds.split(world, world.b, seriesId, body)).rejects.toMatchObject({
        status: 409,
        code: "conflict",
      });
    }

    expect({ count: await spaceItemCount(world), series: await worlds.stored(seriesId) }).toEqual(before);
    expect(await end(world, seriesId, DAY)).toEqual({ status: 200, body: { ended: true } });
    expect(await shown(world)).toEqual([`${FIRST} 09:00`]);
  });
});

describe("a provider's exception of a space series whose binding ended", () => {
  /** The occurrence of 9 December is at the provider moved to 10:00 on the 10th and lasts until the 11th. */
  async function endedSeries(): Promise<{ world: BoundWorld; seriesId: string; exceptionId: string }> {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await worlds.attachOwnRecurrence(world, a);
    a.fake.putEvent("work", exceptionOf(remoteId, DAY, { date: "2026-12-10", endDate: "2026-12-11" }));
    await worlds.pass(a);
    await endBinding(world, a);
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The provider's exception was not stored");
    expect(exception.properties.occurrenceDate ?? null).toBeNull();
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, "2026-12-10 10:00", `${LAST} 09:00`]);
    return { world, seriesId, exceptionId: exception.id };
  }

  it.each([
    { title: "from its day on", from: DAY, to: "2026-12-10", first: `${FIRST} 09:00` },
    { title: "from the first day on", from: FIRST, to: "2026-12-03", first: "2026-12-03 09:00" },
  ])("is shown once on the new series of a split $title, moved with it", async ({ from, to, first }) => {
    const { world, seriesId, exceptionId } = await endedSeries();

    const answer = await worlds.split(world, world.b, seriesId, { from, to });

    expect(answer.status).toBe(201);
    expect(await worlds.stored(exceptionId)).toMatchObject({
      deleted: false,
      properties: {
        seriesId: answer.item.id,
        date: "2026-12-11",
        endDate: "2026-12-12",
        recurrenceId: "2026-12-10T09:00",
      },
    });
    expect(await shown(world)).toEqual([first, "2026-12-11 10:00", "2026-12-17 09:00"]);
  });

  it("is trashed by an end from its day on", async () => {
    const { world, seriesId, exceptionId } = await endedSeries();

    await end(world, seriesId, DAY);

    expect((await worlds.stored(exceptionId)).deleted).toBe(true);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`]);
  });
});
