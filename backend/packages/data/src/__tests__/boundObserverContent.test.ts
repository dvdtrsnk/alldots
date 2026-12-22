import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import ICAL from "ical.js";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { googleRemoteEvent } from "../calendar/sync/adapters/google/googleCalendarMapping.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Which copies of a space Event write its content: the source of truth's always, an observer's only from a writable
// calendar and with the Event's own UID.

pinServerDay("2026-12-01");

const DAY = "2026-12-10";
const FEED_ADDRESS = "feed@import.calendar.google.com";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const uidOf = async (eventId: string): Promise<string> =>
  z.string().parse((await worlds.stored(eventId)).properties.icalUid);

/**
 * Puts what the person's provider makes of a feed text into their read-only calendar: Google's answer for an imported
 * calendar, whose times are in UTC, through the production mapping.
 */
function importFeed(person: Person, text: string): void {
  for (const component of new ICAL.Component(ICAL.parse(text)).getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
    const at = (time: ICAL.Time) => ({ dateTime: time.toJSDate().toISOString(), timeZone: "UTC" });
    const mapped = googleRemoteEvent(
      {
        id: `_${Buffer.from(event.uid).toString("hex")}`,
        etag: `"${randomUUID()}"`,
        iCalUID: event.uid,
        sequence: 0,
        status: "confirmed",
        summary: event.summary,
        start: at(event.startDate),
        end: at(event.endDate),
        organizer: { email: FEED_ADDRESS, displayName: "Family" },
      },
      { zone: "UTC", defaultReminders: [] },
      { series: null, recurrence: null, exceptionDates: [] },
    );
    if (mapped === null) throw new Error("The feed event was not mapped");
    person.fake.putEvent("feed", mapped);
  }
}

/** `b` follows the space's own feed in their account; `refresh` gives it the version before the feed's current one. */
async function followFeed(world: BoundWorld) {
  const readFeed = await worlds.feedOf(world, world.b);
  let previous = await readFeed();
  importFeed(world.b, previous);
  await worlds.pass(world.b);
  return {
    refresh: async () => {
      const current = await readFeed();
      importFeed(world.b, previous);
      previous = current;
      await worlds.pass(world.b);
    },
  };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe("the space's own feed in an editor's account", () => {
  it("does not move or rename a space Event back", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.create(world, world.owner, {
      name: "Meeting",
      date: DAY,
      timeFrom: "10:00",
      timeTo: "11:00",
    });
    const feed = await followFeed(world);
    expect(await worlds.bindings(world, eventId)).toEqual([
      { who: "b", calendar: "feed", role: "observer", state: "active", writable: false, privateDetails: false },
    ]);

    await worlds.edit(world, world.owner, eventId, { timeFrom: "11:00", timeTo: "12:00" });
    for (let refresh = 0; refresh < 3; refresh += 1) {
      await feed.refresh();
      expect((await worlds.stored(eventId)).properties).toMatchObject({
        date: DAY,
        timeFrom: "11:00",
        timeTo: "12:00",
      });
    }

    await worlds.edit(world, world.owner, eventId, { name: "Planning" });
    await feed.refresh();
    await worlds.edit(world, world.owner, eventId, { name: "Review" });
    await feed.refresh();
    expect((await worlds.stored(eventId)).properties.name).toBe("Review");
  });

  it("does not rename an attached Event back", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(
      world,
      world.a,
      remoteEvent("lunch", { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague" }),
    );
    const feed = await followFeed(world);
    for (const name of ["Dinner", "Supper"]) {
      await worlds.edit(world, world.a, eventId, { name });
      expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
      await feed.refresh();
      expect((await worlds.stored(eventId)).properties.name).toBe(name);
    }
    expect(world.a.fake.event("work", "lunch").fields.name).toBe("Supper");
  });

  it("adds no occurrence for an exception in the copy", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.create(world, world.owner, {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    const icalUid = await uidOf(seriesId);
    world.b.fake.putEvent("feed", weekly("copy", {}, { icalUid }));
    await worlds.pass(world.b);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([{ who: "b", role: "observer", state: "active" }]);

    world.b.fake.putEvent("feed", exceptionOf("copy", "2026-12-09", {}, { icalUid }));
    await worlds.pass(world.b);

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    const { version } = await worlds.stored(seriesId);
    world.b.fake.putEvent("feed", weekly("copy", { name: "Old name" }, { icalUid }));
    await worlds.pass(world.b);
    expect((await worlds.stored(seriesId)).version).toBe(version);
  });
});

describe("a copy with the Event's UID in a writable calendar", () => {
  it("applies its provider's changes and new exceptions as an observer", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    const icalUid = await uidOf(seriesId);
    world.b.fake.putEvent("work", weekly("copy", {}, { icalUid }));
    await worlds.pass(world.b);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);

    world.b.fake.putEvent("work", weekly("copy", { place: "Room B" }, { icalUid }));
    world.b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", {}, { icalUid }));
    await worlds.pass(world.b);
    expect((await worlds.stored(seriesId)).properties.place).toBe("Room B");
    const [created, ...more] = await worlds.occurrencesOf(seriesId);
    expect(more).toEqual([]);
    expect(created?.properties).toMatchObject({ recurrenceId: "2026-12-09T09:00", timeFrom: "10:00" });

    // The series' UID decides for its exception too, whatever the exception carries.
    world.b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", { timeFrom: "11:00", timeTo: "11:30" }));
    await worlds.pass(world.b);
    expect((await worlds.occurrencesOf(seriesId))[0]?.properties).toMatchObject({ timeFrom: "11:00" });
  });
});

describe("a merged copy with another UID", () => {
  /** `a` attached a series with an exception, and `b` accepted the proposal to merge their own lookalike. */
  async function mergedWorld() {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("own"));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09"));
    await worlds.pass(world.b);
    await worlds.acceptMerge(world.b, seriesId);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    return { world, seriesId, exceptionId: exception.id };
  }

  it("changes nothing in the space while the source of truth is another member's", async () => {
    const { world, seriesId, exceptionId } = await mergedWorld();
    const before = [await worlds.stored(seriesId), await worlds.stored(exceptionId)];

    world.b.fake.putEvent("work", weekly("own", { place: "Elsewhere", timeFrom: "08:00" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09", { timeFrom: "07:00", timeTo: "07:30" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-16"));
    await worlds.pass(world.b);
    await worlds.pass(world.a);
    await worlds.pass(world.b);

    expect([await worlds.stored(seriesId), await worlds.stored(exceptionId)]).toEqual(before);
    expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);

    world.a.fake.putEvent("work", weekly("weekly", { place: "Room B" }));
    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { timeFrom: "11:00", timeTo: "11:30" }));
    await worlds.pass(world.a);
    expect((await worlds.stored(seriesId)).properties.place).toBe("Room B");
    expect((await worlds.stored(exceptionId)).properties.timeFrom).toBe("11:00");
  });

  it("writes once it is the source of truth", async () => {
    const { world, seriesId, exceptionId } = await mergedWorld();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "sourceOfTruth", state: "active" },
    ]);

    world.b.fake.putEvent("work", weekly("own", { place: "Elsewhere" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09", { timeFrom: "07:00", timeTo: "07:30" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-16"));
    await worlds.pass(world.b);

    expect((await worlds.stored(seriesId)).properties.place).toBe("Elsewhere");
    expect((await worlds.stored(exceptionId)).properties.timeFrom).toBe("07:00");
    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.properties.recurrenceId).sort()).toEqual([
      "2026-12-09T09:00",
      "2026-12-16T09:00",
    ]);
  });
});
