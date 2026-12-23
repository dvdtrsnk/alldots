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
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { attachSyncedEvent, syncedEventId } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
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

/** The provider cancels the occurrence of `day`, and the person's next pass brings it. */
async function cancelAtProvider(person: Person, remoteId: string, day: string): Promise<void> {
  const master = person.fake.event("work", remoteId);
  person.fake.putEvent("work", {
    ...master,
    etag: `"${randomUUID()}"`,
    fields: { ...master.fields, exceptionDates: [`${day}T09:00`] },
  });
  await worlds.pass(person);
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

  it("is not shown there when its push still waited, and the bound push of the series takes it to the provider", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    const cancelledId = await cancel(a, seriesId, DAY);

    const spaceSeriesId = await attach(world, remoteId);

    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
    expect(await pushPersonal(a, cancelledId)).toEqual({ kind: "nothing" });
    expect(a.fake.event("work", remoteId).fields.exceptionDates).toBeNull();

    expect(await worlds.pushes(world)).toEqual([{ event_item_id: spaceSeriesId, status: "pending" }]);
    expect(await worlds.push(world, a, spaceSeriesId)).toEqual({ kind: "sent", operation: "update" });

    expect(a.fake.event("work", remoteId).fields.exceptionDates).toEqual([`${DAY}T09:00`]);
    await worlds.pass(a);
    expect(await shown(world)).toEqual([`${FIRST} 09:00`, `${LAST} 09:00`]);
  });

  it("is not shown there when the series changed its time after the cancellation", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const { seriesId, remoteId } = await make(world);
    await pushPersonal(a, await cancel(a, seriesId, DAY));
    await editPersonal(a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
    await pushPersonal(a, seriesId);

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
    await worlds.pass(a);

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
    await worlds.pass(world.a);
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
