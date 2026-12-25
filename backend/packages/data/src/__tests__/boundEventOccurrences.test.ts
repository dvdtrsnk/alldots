import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  CalendarSyncWriteUnsupportedError,
} from "../calendar/sync/adapter.js";
import { MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  boundEventWorlds,
  exceptionOf,
  weekly,
  type BoundWorld,
  type Person,
  type StoredItem,
} from "../testSupport/boundEventWorld.js";
import { actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The occurrence items of a space series that follows a member's calendar: a provider's exception and an item the
// space already has for its day, what follows the series and what the provider holds, and which item stands in for a
// day of the rule.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
const FROM = "2026-12-01";
const TO = "2026-12-18";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

/** A series `a` attached: one with the provider's raw rule, or one made in the app, which keeps its `recurrence`. */
const SERIES = [
  {
    kind: "a raw rule",
    attach: async (world: BoundWorld) => ({
      seriesId: await worlds.attachRemote(world, world.a, weekly("weekly")),
      remoteId: "weekly",
    }),
  },
  { kind: "a recurrence", attach: (world: BoundWorld) => worlds.attachOwnRecurrence(world, world.a) },
];

/** The only live occurrence item of the series. */
async function onlyOccurrence(seriesId: string): Promise<StoredItem> {
  const items = await worlds.occurrencesOf(seriesId);
  expect(items).toHaveLength(1);
  const [item] = items;
  if (item === undefined) throw new Error("The series has no occurrence item");
  return item;
}

const edgeRow = z.object({ relation_definition_id: z.uuid(), item_a: z.uuid(), item_b: z.uuid() });

async function edgesOf(itemId: string) {
  const { rows } = await admin.query(
    `SELECT relation_definition_id, item_a, item_b FROM item_relations
      WHERE item_a = $1 OR item_b = $1 ORDER BY relation_definition_id, item_a, item_b`,
    [itemId],
  );
  return z.array(edgeRow).parse(rows);
}

async function pageOf(itemId: string): Promise<string[]> {
  const { rows } = await admin.query("SELECT id FROM docs WHERE item_id = $1 ORDER BY id", [itemId]);
  return z
    .array(z.object({ id: z.uuid() }))
    .parse(rows)
    .map((row) => row.id);
}

/** What the space's calendar shows on the days of the series, as `<date> <start>`. */
const shown = async (world: BoundWorld): Promise<string[]> =>
  (await worlds.timeline(world, world.owner, FROM, TO)).map((entry) => `${entry.date} ${entry.timeFrom ?? "-"}`);

const veventsOf = (feed: string, recurrenceId: string): string[] =>
  feed.split("BEGIN:VEVENT").filter((vevent) => vevent.includes(`RECURRENCE-ID:${recurrenceId}`));

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe.each(SERIES)("a provider's exception of a bound series with $kind", ({ attach }) => {
  it.each([
    { title: "whose item names its original start", forgetStart: false },
    { title: "whose item names only its day", forgetStart: true },
  ])("is applied to the occurrence a member had opened, $title", async ({ forgetStart }) => {
    const world = await worlds.newWorld();
    const { seriesId, remoteId } = await attach(world);
    const opened = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    expect(opened).toMatchObject({ status: 201, item: { properties: { recurrenceId: `${DAY}T09:00` } } });
    const { id: itemId } = opened.item;
    if (forgetStart) {
      // Raw SQL: stands for an occurrence stored before its series was bound, and this series is bound from its start.
      await admin.query("UPDATE items SET properties = properties - 'recurrenceId' WHERE id = $1", [itemId]);
    }
    await worlds.as(world, world.b, () => writePageTextBlocks(pool, itemId, ["Agenda"]));
    const [page, edges] = [await pageOf(itemId), await edgesOf(itemId)];
    expect(page).toHaveLength(1);
    expect(edges.length).toBeGreaterThan(0);

    world.a.fake.putEvent("work", exceptionOf(remoteId, DAY, { place: null }));
    await worlds.pass(world.a);

    const item = await onlyOccurrence(seriesId);
    expect(item.id).toBe(itemId);
    expect(item.properties).toMatchObject({
      timeFrom: "10:00",
      timeTo: "10:30",
      recurrenceId: `${DAY}T09:00`,
      occurrenceDate: null,
      place: null,
    });
    expect([await pageOf(itemId), await edgesOf(itemId)]).toEqual([page, edges]);
    expect(await shown(world)).toEqual(["2026-12-02 09:00", "2026-12-09 10:00", "2026-12-16 09:00"]);
    const readFeed = await worlds.feedOf(world, world.owner);
    expect(veventsOf(await readFeed(), "20261209T080000Z")).toHaveLength(1);

    await worlds.pass(world.a);
    await worlds.forgetCursors(world.a);
    await worlds.pass(world.a);
    expect(await onlyOccurrence(seriesId)).toEqual(item);

    await worlds.writeThrough(world, world.a, true);
    await worlds.edit(world, world.b, itemId, { name: "Retro" });
    expect(await worlds.push(world, world.a, itemId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("work", `${remoteId}-${DAY}`).fields).toMatchObject({
      name: "Retro",
      timeFrom: "10:00",
      timeTo: "10:30",
    });
  });

  it("is the day's one item after the series' start time changed", async () => {
    const world = await worlds.newWorld();
    const { seriesId, remoteId } = await attach(world);
    const { item: opened } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    await worlds.edit(world, world.a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });
    expect(await worlds.push(world, world.a, seriesId)).toEqual({ kind: "sent", operation: "update" });

    world.a.fake.putEvent("work", exceptionOf(remoteId, DAY, { recurrenceId: `${DAY}T08:00` }));
    await worlds.pass(world.a);

    const item = await onlyOccurrence(seriesId);
    expect(item.id).toBe(opened.id);
    expect(item.properties).toMatchObject({ timeFrom: "10:00", recurrenceId: `${DAY}T08:00` });
    expect(await shown(world)).toEqual(["2026-12-02 08:00", "2026-12-09 10:00", "2026-12-16 08:00"]);
  });

  it("keeps its values when the series changes, whoever changes it, while a space-only occurrence follows", async () => {
    const world = await worlds.newWorld();
    const { seriesId, remoteId } = await attach(world);
    const { item: paired } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    world.a.fake.putEvent("work", exceptionOf(remoteId, DAY, { timeFrom: "09:00", timeTo: "09:30", name: "Moved" }));
    world.a.fake.putEvent(
      "work",
      exceptionOf(remoteId, "2026-12-16", { date: "2026-12-17", timeFrom: "09:00", timeTo: "09:30" }),
    );
    await worlds.pass(world.a);
    const { item: own } = await worlds.openOccurrence(world, world.b, seriesId, "2026-12-02");
    const held = async () => (await worlds.occurrencesOf(seriesId)).filter((item) => item.id !== own.id);
    const before = await held();
    expect(before).toHaveLength(2);
    expect(before.map((item) => item.id)).toContain(paired.id);
    const remoteBefore = world.a.fake.events("work").filter((event) => event.seriesRemoteId === remoteId);

    const master = world.a.fake.event("work", remoteId);
    world.a.fake.putEvent("work", {
      ...master,
      etag: '"changed"',
      fields: { ...master.fields, place: "Room B", timeTo: "09:45" },
    });
    await worlds.pass(world.a);
    expect(await held()).toEqual(before);
    expect((await worlds.stored(own.id)).properties).toMatchObject({ place: "Room B", timeTo: "09:45" });

    await worlds.edit(world, world.a, seriesId, { place: "Room C", timeTo: "10:00" });
    expect(await held()).toEqual(before);
    expect((await worlds.stored(own.id)).properties).toMatchObject({ place: "Room C", timeTo: "10:00" });
    const pushed = (await worlds.pushes(world)).map((push) => push.event_item_id);
    expect(pushed).toContain(seriesId);
    for (const item of before) expect(pushed).not.toContain(item.id);
    await worlds.push(world, world.a, seriesId);
    expect(world.a.fake.events("work").filter((event) => event.seriesRemoteId === remoteId)).toEqual(remoteBefore);
    expect(await shown(world)).toEqual(["2026-12-02 09:00", "2026-12-09 09:00", "2026-12-17 09:00"]);
  });
});

describe("a provider's exception of a bound series", () => {
  it("attached with the series does not follow it", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY, { timeFrom: "09:00", timeTo: "09:30", date: "2026-12-10" })],
    });
    const before = await onlyOccurrence(seriesId);

    world.a.fake.putEvent("work", weekly("weekly", { place: "Room B", timeTo: "09:45" }));
    await worlds.pass(world.a);
    await worlds.edit(world, world.a, seriesId, { place: "Room C", timeTo: "10:00" });

    expect(await onlyOccurrence(seriesId)).toEqual(before);
    expect((await worlds.pushes(world)).map((push) => push.event_item_id)).toEqual([seriesId]);
  });

  it("without a zone has the zone of its series, on an opened occurrence and on a new one", async () => {
    const world = await worlds.newWorld();
    // The attached series is in the zone of its member's tenant, which is not the space's.
    await updateSpace(pool, {
      actorUserId: world.owner.userId,
      spaceId: world.space,
      update: { timezone: "America/New_York" },
    });
    const floating = { timeZone: null };
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", floating));
    expect((await worlds.stored(seriesId)).properties.timeZone).toBe("Europe/Prague");
    await worlds.openOccurrence(world, world.b, seriesId, DAY);

    world.a.fake.putEvent("work", exceptionOf("weekly", DAY, floating));
    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-16", floating));
    await worlds.pass(world.a);

    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.properties.timeZone)).toEqual([
      "Europe/Prague",
      "Europe/Prague",
    ]);
    expect(await shown(world)).toEqual(["2026-12-02 03:00", "2026-12-09 04:00", "2026-12-16 04:00"]);
  });

  it("follows the series again once no calendar is its source", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    world.a.fake.removeCalendar("work");
    await worlds.pass(world.a);
    await worlds.edit(world, world.b, seriesId, { place: "Room C" });
    expect((await onlyOccurrence(seriesId)).properties.place).toBe("Room C");
  });

  it("writes neither the description nor the link of a private binding onto the opened occurrence", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), { privateDetails: true });
    await worlds.openOccurrence(world, world.b, seriesId, DAY);

    world.a.fake.putEvent(
      "work",
      exceptionOf("weekly", DAY, { description: "Secret", url: "https://secret.example", alertMinutes: 10 }),
    );
    await worlds.pass(world.a);

    const { properties } = await onlyOccurrence(seriesId);
    expect(properties).toMatchObject({ timeFrom: "10:00" });
    for (const key of ["description", "url", "alertMinutes"]) expect(properties[key] ?? null, key).toBeNull();
  });

  const OTHERS = [
    { title: "an observer's", bRole: "editor" as const, attendee: false },
    { title: "an attendee's", bRole: "editor" as const, attendee: true },
    { title: "a viewer's", bRole: "viewer" as const, attendee: false },
  ];

  /** `b`'s copy of the series, an invitation when `attendee`; the exceptions carry the same participants. */
  const participants = (attendee: boolean) =>
    attendee
      ? {
          organizer: { email: "boss@example.test", name: null, role: null, status: null },
          attendees: [{ email: "me@example.test", name: null, role: null, status: "NEEDS-ACTION" }],
        }
      : {};

  it.each(OTHERS)("in $title pass changes nothing on the opened occurrence", async ({ bRole, attendee }) => {
    const world = await worlds.newWorld({ bRole });
    await worlds.writeThrough(world, world.a, true);
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    const extra = { icalUid: "weekly@provider.example", ...participants(attendee) };
    world.b.fake.putEvent("work", weekly("copy", {}, extra));
    await worlds.pass(world.b);
    expect((await worlds.bindings(world, seriesId))[1]).toMatchObject({
      who: "b",
      role: attendee ? "attendee" : "observer",
      state: "active",
    });
    const { item } = await worlds.openOccurrence(world, world.a, seriesId, DAY);
    const before = await onlyOccurrence(seriesId);
    expect(before.id).toBe(item.id);

    world.b.fake.putEvent("work", exceptionOf("copy", DAY, {}, extra));
    await worlds.pass(world.b);

    expect(await onlyOccurrence(seriesId)).toEqual(before);
    // The item has only what the series gives the day, so the copy's exception is held back.
    expect(await worlds.exceptionStates(world.b)).toEqual([
      { remoteId: `copy-${DAY}`, spaceEventId: seriesId, own: true, held: true },
    ]);
  });

  /** The source's calendar cancels the day: the exception goes and the series excludes its original start. */
  const cancelDay = (world: BoundWorld): void => {
    world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    world.a.fake.putEvent("work", weekly("weekly", { exceptionDates: [`${DAY}T09:00`] }));
  };

  it("deleted and restored at the source is one occurrence that is not cancelled", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const { id: itemId } = await onlyOccurrence(seriesId);
    const readFeed = await worlds.feedOf(world, world.owner);

    cancelDay(world);
    await worlds.pass(world.a);
    expect((await onlyOccurrence(seriesId)).properties.cancelled).toBe(true);
    expect(await readFeed()).toContain("STATUS:CANCELLED");

    world.a.fake.putEvent("work", weekly("weekly"));
    world.a.fake.putEvent("work", exceptionOf("weekly", DAY, { place: "Room B" }));
    await worlds.pass(world.a);
    const restored = await onlyOccurrence(seriesId);
    expect(restored.id).toBe(itemId);
    expect(restored.properties).toMatchObject({ cancelled: null, place: "Room B" });
    expect(await readFeed()).not.toContain("STATUS:CANCELLED");

    await expect(worlds.edit(world, world.a, itemId, { cancelled: true })).rejects.toMatchObject({
      status: 403,
      code: "owner_violation",
    });
  });

  it.each(OTHERS)("stays cancelled when only $title copy brings it back", async ({ bRole, attendee }) => {
    const world = await worlds.newWorld({ bRole });
    await worlds.writeThrough(world, world.a, true);
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const extra = { icalUid: "weekly@provider.example", ...participants(attendee) };
    world.b.fake.putEvent("work", weekly("copy", {}, extra));
    await worlds.pass(world.b);
    cancelDay(world);
    await worlds.pass(world.a);
    const cancelled = await onlyOccurrence(seriesId);
    expect(cancelled.properties.cancelled).toBe(true);

    world.b.fake.putEvent("work", exceptionOf("copy", DAY, { place: "Room B" }, extra));
    await worlds.pass(world.b);

    expect(await onlyOccurrence(seriesId)).toEqual(cancelled);
  });
});

it("a cancelled single Event stays cancelled when the provider restores it", async () => {
  const world = await worlds.newWorld();
  const lunch = remoteEvent("lunch", { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00" });
  const eventId = await worlds.attachRemote(world, world.a, { ...lunch, icalUid: "lunch@provider.example" });
  world.a.fake.deleteEvent("work", "lunch");
  await worlds.passUntilDecided(world.a);
  const cancelled = await worlds.stored(eventId);
  expect(cancelled.properties.cancelled).toBe(true);

  world.a.fake.putEvent("work", { ...lunch, icalUid: "lunch@provider.example" });
  await worlds.pass(world.a);

  expect(await worlds.stored(eventId)).toEqual(cancelled);
});

it("a cancelled series stays cancelled when the provider restores it", async () => {
  const world = await worlds.newWorld();
  const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
    others: [exceptionOf("weekly", DAY)],
  });
  world.a.fake.deleteEvent("work", `weekly-${DAY}`);
  world.a.fake.deleteEvent("work", "weekly");
  await worlds.passUntilDecided(world.a);
  const cancelled = [await worlds.stored(seriesId), await onlyOccurrence(seriesId)];
  expect(cancelled.map((item) => item.properties.cancelled)).toEqual([true, true]);

  world.a.fake.putEvent("work", weekly("weekly"));
  world.a.fake.putEvent("work", exceptionOf("weekly", DAY));
  await worlds.pass(world.a);

  expect([await worlds.stored(seriesId), await onlyOccurrence(seriesId)]).toEqual(cancelled);
});

describe("the page of an occurrence of a bound series", () => {
  it("opened while the sync stores the provider's exception is the exception's", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    world.a.fake.putEvent("work", exceptionOf("weekly", DAY));

    // The sync waits for the calendar the new item is linked to, holding the series row.
    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      (fn) => worlds.inTenant(world.space, fn),
      (client) => holdSpaceCalendar(client, world),
      () => worlds.pass(world.a),
      () => worlds.openOccurrence(world, world.b, seriesId, DAY),
    );

    expect({ parkedSeen, waited, parked: parked.status }).toEqual({
      parkedSeen: true,
      waited: true,
      parked: "fulfilled",
    });
    const item = await onlyOccurrence(seriesId);
    expect(item.properties).toMatchObject({ timeFrom: "10:00", recurrenceId: `${DAY}T09:00` });
    expect(outcome).toMatchObject({ status: "fulfilled", value: { status: 200, item: { id: item.id } } });
  });

  const holdSpaceCalendar = (client: PoolClient, world: BoundWorld) =>
    client.query(
      `SELECT i.id FROM items i JOIN databases d ON d.id = i.database_id
        WHERE i.tenant_id = $1 AND d.owner_module_id = 'calendars' FOR UPDATE OF i`,
      [world.space],
    );

  it("stands in for its day once after the provider moved it and a member moved the series", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    await worlds.openOccurrence(world, world.b, seriesId, DAY);
    world.a.fake.putEvent("work", exceptionOf("weekly", DAY));
    await worlds.pass(world.a);

    await worlds.edit(world, world.a, seriesId, { timeFrom: "08:00", timeTo: "08:30" });

    expect(await shown(world)).toEqual(["2026-12-02 08:00", "2026-12-09 10:00", "2026-12-16 08:00"]);
  });

  it("moves with a split of the series after its binding ended", async () => {
    const world = await worlds.newWorld();
    const { seriesId } = await worlds.attachOwnRecurrence(world, world.a);
    const { item } = await worlds.openOccurrence(world, world.b, seriesId, "2026-12-16");
    await worlds.edit(world, world.a, item.id, { place: "Room B" });
    world.a.fake.removeCalendar("work");
    await worlds.pass(world.a);

    const { item: later } = await worlds.split(world, world.b, seriesId, { from: DAY, to: "2026-12-10" });

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    expect((await onlyOccurrence(later.id)).properties).toMatchObject({
      occurrenceDate: "2026-12-17",
      recurrenceId: "2026-12-17T09:00",
      place: "Room B",
    });
    expect((await worlds.openOccurrence(world, world.b, later.id, "2026-12-17")).item.id).toBe(item.id);
  });
});

describe("the provider moves a bound series to another zone", () => {
  it("and a stored occurrence that followed it shows at the instant of the other days", async () => {
    const world = await worlds.newWorld();
    const at = (timeFrom: string, timeTo: string, timeZone: string) => weekly("weekly", { timeFrom, timeTo, timeZone });
    const seriesId = await worlds.attachRemote(world, world.a, at("10:00", "10:30", "Europe/Prague"));
    const { item: following } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    const { item: own } = await worlds.openOccurrence(world, world.b, seriesId, "2026-12-16");
    await worlds.edit(world, world.a, own.id, { timeFrom: "15:00", timeTo: "15:30" });
    const ownSchedule = async () => {
      const { date, timeFrom, timeTo, timeZone } = (await worlds.stored(own.id)).properties;
      return { date, timeFrom, timeTo, timeZone };
    };
    const kept = await ownSchedule();
    expect(kept).toEqual({ date: "2026-12-16", timeFrom: "15:00", timeTo: "15:30", timeZone: "Europe/Prague" });

    // 04:00 in New York is 10:00 in Prague, 04:00 in London is 05:00: the second move changes the zone alone.
    for (const { zone, instant } of [
      { zone: "America/New_York", instant: "10:00" },
      { zone: "Europe/London", instant: "05:00" },
    ]) {
      world.a.fake.putEvent("work", at("04:00", "04:30", zone));
      await worlds.pass(world.a);
      expect((await worlds.stored(following.id)).properties).toMatchObject({
        date: DAY,
        timeFrom: "04:00",
        timeTo: "04:30",
        timeZone: zone,
      });
      expect(await ownSchedule()).toEqual(kept);
      expect(await shown(world)).toEqual([`2026-12-02 ${instant}`, `2026-12-09 ${instant}`, "2026-12-16 15:00"]);
    }
  });
});

describe("an exception of an untouched day of a personal series with a recurrence", () => {
  it("is shown once", async () => {
    const { a: person } = await worlds.newWorld();
    const { seriesId, remoteId } = await worlds.ownSyncedRecurrence(person);
    person.fake.putEvent("work", exceptionOf(remoteId, DAY));
    await worlds.pass(person);
    expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);
    expect(await worlds.personalDays(person, FROM, TO)).toEqual([
      "2026-12-02 09:00",
      "2026-12-09 10:00",
      "2026-12-16 09:00",
    ]);
  });
});

/** What the calendar holds of the series besides what the days of the tests change. */
const DETAILS = { description: "Agenda", url: "https://series.example/", alertMinutes: 10 };
const START = `${DAY}T09:00`;
/** The remote id the fake provider gives the exception of `DAY` that a push writes. */
const EXCEPTION = `weekly@${START}`;

interface DayStage {
  world: BoundWorld;
  /** Who makes the changes. */
  writer: Person;
  seriesId: string;
  /** The opened item of `DAY`, of which the calendar has no exception. */
  itemId: string;
}

const WRITERS = [
  { who: "the calendar's own member", writerOf: (world: BoundWorld) => world.a },
  { who: "another editor whose write the switch allows", writerOf: (world: BoundWorld) => world.b },
];

/** `a`'s weekly series in the space with `DAY` opened; the switch lets the changes of `b` through. */
async function stageDay(
  writerOf: (world: BoundWorld) => Person = (world) => world.a,
  options: { privateDetails?: boolean; series?: ReturnType<typeof weekly> } = {},
): Promise<DayStage> {
  const world = await worlds.newWorld();
  const seriesId = await worlds.attachRemote(world, world.a, options.series ?? weekly("weekly", DETAILS), options);
  await worlds.writeThrough(world, world.a, true);
  const writer = writerOf(world);
  const { item } = await worlds.openOccurrence(world, writer, seriesId, DAY);
  return { world, writer, seriesId, itemId: item.id };
}

/** The writes `a`'s provider got, a read of an event not among them. */
const writesOf = ({ world }: DayStage) => world.a.fake.writes.filter(({ kind }) => kind !== "get");

const pushDay = ({ world, itemId }: DayStage) => worlds.push(world, world.a, itemId);

const pushStateRow = z.object({ status: z.string(), attempts: z.number(), last_error_code: z.string().nullable() });

async function pushOf(itemId: string) {
  const { rows } = await admin.query(
    "SELECT status, attempts, last_error_code FROM bound_event_push_state WHERE event_item_id = $1",
    [itemId],
  );
  return rows[0] === undefined ? null : pushStateRow.parse(rows[0]);
}

/** The Events of the space `a` was told a lost change of. */
async function toldOf({ world }: DayStage): Promise<string[]> {
  const { rows } = await admin.query(
    `SELECT source_id AS id FROM notifications
      WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten' ORDER BY source_id`,
    [world.a.tenantId],
  );
  return z
    .array(z.object({ id: z.uuid() }))
    .parse(rows)
    .map((row) => row.id);
}

/** A newer version of the series at the provider. */
const changeSeries = ({ world }: DayStage, fields: Parameters<typeof weekly>[1]) =>
  world.a.fake.putEvent("work", weekly("weekly", { ...DETAILS, ...fields }));

/** An incremental and a full pass of `a` change neither the series nor its occurrences, and the provider holds the same. */
async function expectSettled(stage: DayStage): Promise<void> {
  const { world, seriesId, itemId } = stage;
  const stored = async () => [await worlds.stored(seriesId), await worlds.stored(itemId)];
  const [before, events, states] = [await stored(), world.a.fake.events("work"), await worlds.boundStates(world.a)];
  await worlds.pass(world.a);
  await worlds.forgetCursors(world.a);
  await worlds.pass(world.a);
  expect(await stored()).toEqual(before);
  expect(world.a.fake.events("work")).toEqual(events);
  expect(await worlds.boundStates(world.a)).toEqual(states);
  expect(await pushDay(stage)).toEqual({ kind: "nothing" });
}

describe.each(WRITERS)("a change by $who of a day its calendar has no exception of", ({ writerOf }) => {
  it("writes nothing when the day was only opened, or set back to what the series gives it", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    expect(await pushDay(stage)).toEqual({ kind: "nothing" });
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    await worlds.edit(world, writer, itemId, { place: "Room A" });

    expect(await pushDay(stage)).toEqual({ kind: "nothing" });

    expect(writesOf(stage)).toEqual([]);
    expect(await pushOf(itemId)).toMatchObject({ status: "sent" });
    expect((await worlds.stored(itemId)).properties.occurrenceDate).toBe(DAY);
  });

  it.each([
    { what: "name", patch: { name: "Retro" } },
    { what: "day", patch: { date: "2026-12-10" } },
    { what: "times", patch: { timeFrom: "14:00", timeTo: "15:00" } },
    { what: "place", patch: { place: "Room B" } },
    { what: "description", patch: { description: "Changed" } },
    { what: "link", patch: { url: "https://changed.example/" } },
  ])("writes a new exception of the series for a changed $what", async ({ patch }) => {
    const stage = await stageDay(writerOf);
    const { world, writer, seriesId, itemId } = stage;
    await worlds.edit(world, writer, itemId, patch);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(writesOf(stage)).toEqual([{ kind: "put", calendarRemoteId: "work", remoteId: EXCEPTION }]);
    expect(world.a.fake.event("work", EXCEPTION)).toMatchObject({
      seriesRemoteId: "weekly",
      fields: {
        name: "Weekly",
        place: "Room A",
        date: DAY,
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "Europe/Prague",
        recurrenceRule: null,
        ...DETAILS,
        ...patch,
        recurrenceId: START,
      },
    });
    const item = await onlyOccurrence(seriesId);
    expect(item.id).toBe(itemId);
    expect(item.properties).toMatchObject({ ...patch, recurrenceId: START, occurrenceDate: null });
    expect(await worlds.boundStates(world.a)).toContainEqual({
      calendar: "work",
      remoteId: EXCEPTION,
      spaceEventId: itemId,
    });
    await expectSettled(stage);
  });

  it("writes an exception date for a cancelled day, on the series of the space as well", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, seriesId, itemId } = stage;
    await worlds.trash(world, writer, itemId);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "delete" });

    expect(writesOf(stage)).toEqual([{ kind: "put", calendarRemoteId: "work", remoteId: "weekly" }]);
    const { fields } = world.a.fake.event("work", "weekly");
    expect(fields).toMatchObject({ name: "Weekly", ...DETAILS, exceptionDates: [START] });
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([START]);
    await expectSettled(stage);
    expect(await shown(world)).toEqual(["2026-12-02 09:00", "2026-12-16 09:00"]);

    // A later push of the series does not give the day back.
    await worlds.edit(world, writer, seriesId, { place: "Room C" });
    await worlds.push(world, world.a, seriesId);
    expect(world.a.fake.event("work", "weekly").fields).toMatchObject({ place: "Room C", exceptionDates: [START] });
  });

  it.each([
    { what: "which differs from the series", patch: { place: "Room B" } },
    { what: "which differs from it in nothing", patch: {} },
  ])("sends a day restored after its cancellation was sent, $what", async ({ patch }) => {
    const stage = await stageDay(writerOf);
    const { world, writer, seriesId, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    await pushDay(stage);
    await worlds.restore(world, writer, itemId);
    if (Object.keys(patch).length > 0) await worlds.edit(world, writer, itemId, patch);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ date: DAY, ...patch, recurrenceId: START });
    expect(world.a.fake.event("work", "weekly").fields.exceptionDates).toEqual([START]);
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([START]);
    expect((await onlyOccurrence(seriesId)).properties).toMatchObject({ recurrenceId: START, occurrenceDate: null });
    expect(await shown(world)).toEqual(["2026-12-02 09:00", "2026-12-09 09:00", "2026-12-16 09:00"]);
    await expectSettled(stage);
  });

  it("sends the restored day of a provider's own exception whose cancellation was sent", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    await worlds.writeThrough(world, world.a, true);
    const { id: itemId } = await onlyOccurrence(seriesId);
    const stage = { world, writer: writerOf(world), seriesId, itemId };
    await worlds.trash(world, stage.writer, itemId);
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "delete" });
    await worlds.restore(world, stage.writer, itemId);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ timeFrom: "10:00", recurrenceId: START });
    expect((await onlyOccurrence(seriesId)).properties).toMatchObject({ timeFrom: "10:00", recurrenceId: START });
    await expectSettled(stage);
  });

  it("sends a day restored before its cancellation was sent, though it differs from the series in nothing", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, seriesId, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    await worlds.restore(world, writer, itemId);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ date: DAY, recurrenceId: START });
    expect((await worlds.stored(seriesId)).properties.exceptionDates ?? null).toBeNull();
    await expectSettled(stage);
  });

  it("sends no value of a member's own", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    const own = { alertMinutes: 45, travelMinutes: 15, response: "accepted", privateNote: "Mine" };
    await worlds.setOwn(world, writer, itemId, own);

    expect(await pushDay(stage)).toEqual({ kind: "nothing" });

    expect(await pushOf(itemId)).toBeNull();
    expect(writesOf(stage)).toEqual([]);
    // Nor when another change of the day is sent, which keeps the calendar's own alert.
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    await pushDay(stage);
    expect(world.a.fake.event("work", EXCEPTION).fields.alertMinutes).toBe(DETAILS.alertMinutes);
  });

  it("of a private binding carries the calendar's own description and link, and is none for a change of only those", async () => {
    const stage = await stageDay(writerOf, { privateDetails: true });
    const { world, writer, itemId } = stage;
    const inSpace = { description: "Written in the space", url: "https://space.example/" };
    await worlds.edit(world, writer, itemId, inSpace);
    expect(await pushDay(stage)).toEqual({ kind: "nothing" });
    expect(await pushOf(itemId)).toBeNull();
    expect(writesOf(stage)).toEqual([]);

    await worlds.edit(world, writer, itemId, { place: "Room B" });
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ place: "Room B", ...DETAILS });
    expect((await worlds.stored(itemId)).properties).toMatchObject(inSpace);
    await expectSettled(stage);
  });

  it("is told as lost, with nothing sent, when the provider cancelled the day before the push", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    changeSeries(stage, { exceptionDates: [START] });
    await worlds.pass(world.a);

    expect(await pushDay(stage)).toEqual({ kind: "merged", overwritten: ["place"] });

    expect(writesOf(stage)).toEqual([]);
    expect(await toldOf(stage)).toEqual([itemId]);
    expect((await worlds.stored(itemId)).properties).toMatchObject({ cancelled: true, place: "Room B" });
    await expectSettled(stage);
    expect(await toldOf(stage)).toEqual([itemId]);
  });

  it("is told as lost, with nothing sent, for a cancelled item whose day the provider gave back", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    changeSeries(stage, { exceptionDates: [START] });
    await worlds.pass(world.a);
    changeSeries(stage, {});
    await worlds.pass(world.a);
    expect((await worlds.stored(itemId)).properties.cancelled).toBe(true);
    await worlds.edit(world, writer, itemId, { place: "Room B" });

    expect(await pushDay(stage)).toEqual({ kind: "merged", overwritten: ["place"] });

    expect(writesOf(stage)).toEqual([]);
    expect(await toldOf(stage)).toEqual([itemId]);
  });

  it("is told with the cancellation when the series is gone before the push told it", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    changeSeries(stage, { exceptionDates: [START] });
    await worlds.pass(world.a);
    expect(await toldOf(stage)).toEqual([]);
    world.a.fake.deleteEvent("work", "weekly");

    await worlds.passUntilDecided(world.a);

    expect(await toldOf(stage)).toContain(itemId);
    const told = await toldOf(stage);
    await pushDay(stage);
    expect(await toldOf(stage)).toEqual(told);
    expect(writesOf(stage)).toEqual([]);
  });

  it("is told as lost, with nothing sent, when its series was moved off the day in the space", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, seriesId, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    await worlds.edit(world, writer, seriesId, { date: "2026-12-16" });

    expect(await pushDay(stage)).toEqual({ kind: "merged", overwritten: ["place"] });

    expect(writesOf(stage)).toEqual([]);
    expect(await toldOf(stage)).toEqual([itemId]);
  });

  it("is told as lost as a restore whose series the provider deleted, though the day differs in nothing", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    await pushDay(stage);
    await worlds.pass(world.a);
    await worlds.restore(world, writer, itemId);
    const sent = writesOf(stage).length;
    world.a.fake.deleteEvent("work", "weekly");

    await worlds.passUntilDecided(world.a);

    expect((await worlds.stored(itemId)).properties.cancelled).toBe(true);
    expect(await toldOf(stage)).toEqual([itemId]);
    await pushDay(stage);
    expect(await toldOf(stage)).toEqual([itemId]);
    expect(await pushOf(itemId)).toMatchObject({ status: "sent" });
    expect(writesOf(stage)).toHaveLength(sent);
  });

  it("is dropped when the binding ended before the push", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    world.a.fake.removeCalendar("work");
    await worlds.pass(world.a);

    expect(await pushDay(stage)).toEqual({ kind: "nothing" });

    expect(writesOf(stage)).toEqual([]);
    expect(await toldOf(stage)).toEqual([]);
    expect(await pushOf(itemId)).toMatchObject({ status: "sent" });
    expect((await worlds.stored(itemId)).properties).toMatchObject({ place: "Room B", occurrenceDate: DAY });
  });

  it.each([
    {
      what: "a change",
      act: ({ world, writer, itemId }: DayStage) => worlds.edit(world, writer, itemId, { name: "Retro" }),
      operation: "update",
      sent: EXCEPTION,
    },
    {
      what: "a cancellation",
      act: ({ world, writer, itemId }: DayStage) => worlds.trash(world, writer, itemId),
      operation: "delete",
      sent: "weekly",
    },
  ])("waits as $what for a pass when the series' version moved, and is built from it", async ({ act, ...expected }) => {
    const stage = await stageDay(writerOf);
    const { world, itemId } = stage;
    await act(stage);
    changeSeries(stage, { place: "Room 9" });
    world.a.fake.failNextWrite = new CalendarSyncEventConflictError();

    expect(await pushDay(stage)).toEqual({ kind: "waiting", code: "seriesChanged" });

    expect(writesOf(stage)).toEqual([]);
    expect(await pushOf(itemId)).toEqual({ status: "pending", attempts: 1, last_error_code: "seriesChanged" });
    await worlds.pass(world.a);
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: expected.operation });
    expect(world.a.fake.event("work", expected.sent).fields.place).toBe("Room 9");
    expect(await toldOf(stage)).toEqual([]);
    await expectSettled(stage);
  });

  it("waits when the series' version moved at a provider that gives no version", async () => {
    const unversioned = (fields: Parameters<typeof weekly>[1]) => weekly("weekly", fields, { etag: null });
    const stage = await stageDay(writerOf, { series: unversioned({}) });
    const { world, writer, itemId } = stage;
    const { item: other } = await worlds.openOccurrence(world, writer, stage.seriesId, "2026-12-16");
    await worlds.edit(world, writer, itemId, { name: "Retro" });
    await worlds.trash(world, writer, other.id);
    world.a.fake.putEvent("work", unversioned({ place: "Room 9" }));

    for (const id of [itemId, other.id]) {
      expect(await worlds.push(world, world.a, id)).toEqual({ kind: "waiting", code: "seriesChanged" });
    }

    expect(writesOf(stage)).toEqual([]);
    await worlds.pass(world.a);
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });
    expect(await worlds.push(world, world.a, other.id)).toEqual({ kind: "sent", operation: "delete" });
    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ name: "Retro", place: "Room 9" });
    expect(world.a.fake.event("work", "weekly").fields).toMatchObject({
      place: "Room 9",
      exceptionDates: ["2026-12-16T09:00"],
    });
  });

  it("fails when the provider still refuses the write after a pass brought no news of the day", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such occurrence");
    expect(await pushDay(stage)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await worlds.pass(world.a);
    world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such occurrence");

    expect(await pushDay(stage)).toMatchObject({ kind: "failed" });

    expect(await pushOf(itemId)).toMatchObject({ status: "failed" });
    expect((await worlds.stored(itemId)).properties).toMatchObject({ place: "Room B", occurrenceDate: DAY });
  });

  it("fails as a restore the provider cannot carry out, and leaves the item in the space", async () => {
    const stage = await stageDay(writerOf);
    const { world, writer, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    await pushDay(stage);
    await worlds.restore(world, writer, itemId);
    world.a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such occurrence");

    expect(await pushDay(stage)).toMatchObject({ kind: "failed" });

    expect(await pushOf(itemId)).toMatchObject({ status: "failed" });
    expect((await worlds.stored(itemId)).deleted).toBe(false);
  });
});

describe("one day of a series written to its calendar", () => {
  it("is not written, nor stored, by another editor while the switch is off", async () => {
    const stage = await stageDay();
    const { world, itemId } = stage;
    await worlds.writeThrough(world, world.a, false);
    const before = await worlds.stored(itemId);
    const refused = { code: "calendar_binding_read_only" };

    await expect(worlds.edit(world, world.b, itemId, { place: "Room B" })).rejects.toMatchObject(refused);
    await expect(worlds.trash(world, world.b, itemId)).rejects.toMatchObject(refused);

    expect(await worlds.stored(itemId)).toEqual(before);
    expect(await pushOf(itemId)).toBeNull();
    expect(writesOf(stage)).toEqual([]);
  });

  it("spans the days it has in a series of several days, and is none when only opened", async () => {
    const stage = await stageDay(undefined, { series: weekly("weekly", { endDate: "2026-12-03" }) });
    const { world, writer, itemId } = stage;
    expect(await pushDay(stage)).toEqual({ kind: "nothing" });
    await worlds.edit(world, writer, itemId, { place: "Room B" });

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields).toMatchObject({ date: DAY, endDate: "2026-12-10" });
    await expectSettled(stage);
  });

  it("is sent in the space's zone when a day without one of an all-day series gets a time", async () => {
    const stage = await stageDay(undefined, {
      series: weekly("weekly", { timeFrom: null, timeTo: null, timeZone: null }),
    });
    const { world, writer, itemId } = stage;
    await updateSpace(pool, {
      actorUserId: world.owner.userId,
      spaceId: world.space,
      update: { timezone: "America/New_York" },
    });
    await worlds.edit(world, writer, itemId, { timeFrom: "14:00", timeTo: "14:30" });

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", `weekly@${DAY}`).fields).toMatchObject({
      timeFrom: "14:00",
      timeZone: "America/New_York",
      recurrenceId: DAY,
    });
  });

  it("is queued again, with nothing marked, when the binding ended while the provider took it", async () => {
    const stage = await stageDay();
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    world.a.fake.beforeNextPutAnswer = async () => {
      world.a.fake.removeCalendar("work");
      await worlds.pass(world.a);
    };

    expect(await pushDay(stage)).toEqual({ kind: "superseded" });

    expect((await worlds.stored(itemId)).properties.occurrenceDate).toBe(DAY);
    expect(await pushDay(stage)).toEqual({ kind: "nothing" });
  });

  it("keeps the newer version of the series that a pass stored while its cancellation was being stored", async () => {
    const stage = await stageDay();
    const { world, writer, seriesId, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    world.a.fake.beforeNextPutAnswer = async () => {
      changeSeries(stage, { place: "Room 9", exceptionDates: [START] });
      await worlds.pass(world.a);
    };
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "delete" });
    await worlds.edit(world, writer, seriesId, { name: "Retro" });

    // Against the older version this would be a conflict to merge.
    expect(await worlds.push(world, world.a, seriesId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("work", "weekly").fields).toMatchObject({
      name: "Retro",
      place: "Room 9",
      exceptionDates: [START],
    });
  });

  it.each([
    { what: "of the series itself", ofDay: false },
    { what: "of another day's cancellation", ofDay: true },
  ])("starts its attempts again once a push $what stored a version of the series", async ({ ofDay }) => {
    const stage = await stageDay();
    const { world, writer, seriesId, itemId } = stage;
    const { item: other } = await worlds.openOccurrence(world, writer, seriesId, "2026-12-16");
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    world.a.fake.failNextWrite = new CalendarSyncEventConflictError();
    expect(await pushDay(stage)).toEqual({ kind: "waiting", code: "seriesChanged" });
    expect(await pushOf(itemId)).toMatchObject({ attempts: 1 });

    if (ofDay) await worlds.trash(world, writer, other.id);
    else await worlds.edit(world, writer, seriesId, { name: "Retro" });
    expect(await worlds.push(world, world.a, ofDay ? other.id : seriesId)).toMatchObject({ kind: "sent" });

    expect(await pushOf(itemId)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("is still a restore after the provider's failure and after a refusal, though the series lacks the day", async () => {
    const stage = await stageDay();
    const { world, writer, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    await pushDay(stage);
    await worlds.pass(world.a);
    await worlds.restore(world, writer, itemId);
    world.a.fake.failNextWrite = new CalendarSyncProviderError("providerUnavailable");
    await expect(pushDay(stage)).rejects.toMatchObject({ code: "providerUnavailable" });
    world.a.fake.failNextWrite = new CalendarSyncEventConflictError();
    expect(await pushDay(stage)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await worlds.pass(world.a);

    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });

    expect(world.a.fake.event("work", EXCEPTION).fields.recurrenceId).toBe(START);
    expect(await toldOf(stage)).toEqual([]);
  });

  it("is a conflict after the limit of refusals, which a newer version of the series starts again", async () => {
    const stage = await stageDay();
    const { world, writer, itemId } = stage;
    await worlds.edit(world, writer, itemId, { place: "Room B" });
    const refuse = async (times: number) => {
      for (let attempt = 1; attempt <= times; attempt += 1) {
        world.a.fake.failNextWrite = new CalendarSyncEventConflictError();
        expect(await pushDay(stage)).toEqual({ kind: "waiting", code: "seriesChanged" });
        await worlds.pass(world.a);
      }
    };
    await refuse(MAX_EVENT_PUSH_ATTEMPTS - 1);
    changeSeries(stage, { name: "Weekly 2" });
    await worlds.pass(world.a);
    expect(await pushOf(itemId)).toMatchObject({ status: "pending", attempts: 0 });
    await refuse(MAX_EVENT_PUSH_ATTEMPTS - 1);
    world.a.fake.failNextWrite = new CalendarSyncEventConflictError();

    expect(await pushDay(stage)).toEqual({ kind: "conflict" });

    expect(await pushOf(itemId)).toMatchObject({ status: "conflict", last_error_code: "remoteConflict" });
    expect(writesOf(stage)).toEqual([]);
  });

  it.each([
    { what: "a cancellation", isRestored: false },
    { what: "a restore", isRestored: true },
  ])("does not replace the exception another Event of the space holds, as $what", async ({ isRestored }) => {
    const stage = await stageDay();
    const { world, writer, itemId } = stage;
    await worlds.trash(world, writer, itemId);
    // Without a live item for the day the pass makes another Event of the provider's exception.
    world.a.fake.putEvent("work", exceptionOf("weekly", DAY));
    await worlds.pass(world.a);
    const exception = world.a.fake.event("work", `weekly-${DAY}`);
    if (isRestored) await worlds.restore(world, writer, itemId);

    expect(await pushDay(stage)).toEqual({ kind: "conflict" });

    expect(writesOf(stage)).toEqual([]);
    expect(world.a.fake.event("work", `weekly-${DAY}`)).toEqual(exception);
  });

  it("that a calendar no longer the source held is written to the next source's after a pass brought no exception", async () => {
    const uid = { icalUid: "shared@provider.example" };
    const world = await worlds.newWorld();
    const { a, b } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, uid), {
      others: [exceptionOf("weekly", DAY, {}, uid)],
    });
    const { id: itemId } = await onlyOccurrence(seriesId);
    await worlds.writeThrough(world, b, true);
    b.fake.putEvent("work", weekly("copy", {}, uid));
    await worlds.pass(b);
    a.fake.removeCalendar("work");
    await worlds.pass(a);
    expect(await worlds.bindings(world, seriesId)).toContainEqual(
      expect.objectContaining({ who: "b", role: "sourceOfTruth", state: "active" }),
    );
    await worlds.edit(world, b, itemId, { place: "Room B" });
    const writes = b.fake.writes.length;

    // However often it runs, only a pass ends the wait, also one that brings a newer version of the series.
    for (let run = 0; run <= MAX_EVENT_PUSH_ATTEMPTS; run += 1) {
      expect(await worlds.push(world, b, itemId)).toEqual({ kind: "waiting", code: "seriesChanged" });
    }
    expect(b.fake.writes).toHaveLength(writes);
    b.fake.putEvent("work", weekly("copy", { alertMinutes: 5 }, uid));
    await worlds.pass(b);
    expect(await worlds.push(world, b, itemId)).toEqual({ kind: "sent", operation: "update" });

    const exceptions = b.fake.events("work").filter((event) => event.seriesRemoteId === "copy");
    expect(exceptions.map(({ fields }) => fields)).toMatchObject([
      { place: "Room B", timeFrom: "10:00", recurrenceId: START },
    ]);
    await worlds.pass(b);
    expect((await onlyOccurrence(seriesId)).id).toBe(itemId);
  });

  it("is seen once by another member whose own calendar holds the same series", async () => {
    const world = await worlds.newWorld();
    await worlds.writeThrough(world, world.a, true);
    const uid = { icalUid: "shared@provider.example" };
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", {}, uid));
    world.b.fake.putEvent("work", weekly("copy", {}, uid));
    await worlds.pass(world.b);
    const { item } = await worlds.openOccurrence(world, world.a, seriesId, DAY);
    const stage = { world, writer: world.a, seriesId, itemId: item.id };
    const bWrites = world.b.fake.writes.length;
    await worlds.edit(world, world.a, item.id, { timeFrom: "14:00", timeTo: "14:30" });
    expect(await pushDay(stage)).toEqual({ kind: "sent", operation: "update" });
    expect(world.b.fake.writes).toHaveLength(bWrites);

    // The member's provider brings the same change to its own copy.
    world.b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "14:00", timeTo: "14:30" }, uid));
    await worlds.pass(world.b);

    expect((await onlyOccurrence(seriesId)).id).toBe(item.id);
    const seen = (await worlds.timeline(world, world.b, FROM, TO)).map((entry) => `${entry.date} ${entry.timeFrom}`);
    expect(seen).toEqual(["2026-12-02 09:00", "2026-12-09 14:00", "2026-12-16 09:00"]);
    expect(await worlds.personalDays(world.b, FROM, TO)).toEqual([]);
    await expectSettled(stage);
  });
});
