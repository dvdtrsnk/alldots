import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  boundEventWorlds,
  exceptionOf,
  weekly,
  type BoundWorld,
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
      // Raw SQL: only an occurrence stored before its series was bound has none, and this series is bound from its start.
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
    expect(await worlds.boundStates(world.b)).toContainEqual({
      calendar: "work",
      remoteId: `copy-${DAY}`,
      spaceEventId: item.id,
    });
  });

  it("deleted and restored at the source is one occurrence that is not cancelled", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const { id: itemId } = await onlyOccurrence(seriesId);
    const readFeed = await worlds.feedOf(world, world.owner);

    world.a.fake.deleteEvent("work", `weekly-${DAY}`);
    await worlds.pass(world.a);
    expect((await onlyOccurrence(seriesId)).properties.cancelled).toBe(true);
    expect(await readFeed()).toContain("STATUS:CANCELLED");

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
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const extra = { icalUid: "weekly@provider.example", ...participants(attendee) };
    world.b.fake.putEvent("work", weekly("copy", {}, extra));
    await worlds.pass(world.b);
    world.a.fake.deleteEvent("work", `weekly-${DAY}`);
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
  await worlds.pass(world.a);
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
  await worlds.pass(world.a);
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

describe("a provider's exception once no calendar is its series' source", () => {
  /** The provider moved `DAY`, which a member had opened, and the next week's untouched day; then the binding ended. */
  async function endedSeries() {
    const world = await worlds.newWorld();
    const { seriesId, remoteId } = await worlds.attachOwnRecurrence(world, world.a);
    await worlds.openOccurrence(world, world.b, seriesId, DAY);
    for (const day of [DAY, "2026-12-16"]) world.a.fake.putEvent("work", exceptionOf(remoteId, day));
    await worlds.pass(world.a);
    const exceptions = (await worlds.occurrencesOf(seriesId)).map((item) => item.id);
    expect(exceptions).toHaveLength(2);
    world.a.fake.removeCalendar("work");
    await worlds.pass(world.a);
    return { world, seriesId, exceptions };
  }

  it.each([
    { title: "on the same days", to: undefined, days: [DAY, "2026-12-16"] },
    { title: "to other days", to: "2026-12-10", days: ["2026-12-10", "2026-12-17"] },
  ])("moves with a split of the series $title", async ({ to, days }) => {
    const { world, seriesId, exceptions } = await endedSeries();

    const { item: later } = await worlds.split(world, world.b, seriesId, { from: DAY, ...(to && { to }) });

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    const moved = await worlds.occurrencesOf(later.id);
    expect(moved.map((item) => item.id)).toEqual(exceptions);
    expect(moved.map((item) => item.properties.date).sort()).toEqual(days);
    expect(moved.map((item) => item.properties.recurrenceId).sort()).toEqual(days.map((day) => `${day}T09:00`));
    expect(await shown(world)).toEqual(["2026-12-02 09:00", ...days.map((day) => `${day} 10:00`)]);
  });

  it("goes with the days an end of the series removes", async () => {
    const { world, seriesId, exceptions } = await endedSeries();

    await worlds.end(world, world.b, seriesId, "2026-12-16");

    const left = await onlyOccurrence(seriesId);
    expect(exceptions).toContain(left.id);
    expect(left.properties.recurrenceId).toBe(`${DAY}T09:00`);
    expect(await shown(world)).toEqual(["2026-12-02 09:00", `${DAY} 10:00`]);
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
