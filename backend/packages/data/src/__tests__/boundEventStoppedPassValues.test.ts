import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runAsSystem } from "@alldots/shared";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { detachUsersFromSpaces } from "../tenancy/spaceMemberErasure.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  runQueuedPairingJobs,
  listingNothing,
  remoteEvent,
  runAccountSyncPass,
} from "../testSupport/accountCalendarFixture.js";
import {
  AT_ELEVEN,
  AT_FOUR,
  AT_NINE,
  AT_THREE,
  boundDayCopies,
  DAY,
  SHARED_UID,
  type DayFields,
} from "../testSupport/boundDayCopies.js";
import { boundSyncEnds } from "../testSupport/boundSyncEnd.js";
import { boundEventWorlds, exceptionOf, weekly, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { STOP } from "../testSupport/stoppedRun.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// What a person or a member chose after a pass or a push wrote the space and stopped: the next run tells it from what the
// stopped one wrote, by a record that says nothing to anybody else.

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  const { throughStop } = await import("../testSupport/stoppedRun.js");
  return {
    ...original,
    applyBoundChangeInSpace: (...args: Parameters<typeof original.applyBoundChangeInSpace>) =>
      throughStop(args[1], () => original.applyBoundChangeInSpace(...args)),
  };
});

pinServerDay("2026-12-01");
const NEXT_DAY = "2026-12-16";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let ends: ReturnType<typeof boundSyncEnds>;
let copies: ReturnType<typeof boundDayCopies>;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
  ends = boundSyncEnds(admin, pool);
  copies = boundDayCopies(admin, pool, worlds);
});
afterEach(() => {
  STOP.at = null;
});
afterAll(async () => {
  await pool.end();
});

/** Lets `run` write a change of `kind` into the space and ends it there. */
async function stopping(kind: BoundChange["kind"], run: () => Promise<unknown>): Promise<void> {
  Object.assign(STOP, { at: "after", kind });
  await expect(run()).rejects.toThrow("The run stopped");
}

/** A pass of the person that does not list the event, as for one outside the days it reads. */
const passUnlisted = (person: Person, answers: boolean) =>
  runAccountSyncPass(pool, person.tenantId, person.accountId, {
    registry: () => listingNothing(person.fake, { answers }),
  });

const SHAPES = ["a series", "a single Event", "an exception", "a new exception"] as const;
type Shape = (typeof SHAPES)[number];
const HERE = { place: "Room A" };
const THERE = { place: "Clinic" };

/** An event of `a`'s that is the source of the space's, in `Room A` until `put` changes it at the provider. */
async function sourceEvent(shape: Shape, date = DAY) {
  const world = await worlds.newWorld();
  const { a, owner } = world;
  await worlds.writeThrough(world, a, true);
  const dayWith = (fields: DayFields) => exceptionOf("weekly", DAY, { ...AT_THREE, ...fields }, SHARED_UID);
  const single = (fields: DayFields) =>
    remoteEvent(
      "lunch",
      { name: "Lunch", date, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague", ...fields },
      { icalUid: "lunch@provider.example", etag: `"${JSON.stringify(fields)}"` },
    );
  const versions = {
    "a series": { remoteId: "weekly", of: (fields: DayFields) => weekly("weekly", fields, SHARED_UID) },
    "a single Event": { remoteId: "lunch", of: single },
    "an exception": { remoteId: `weekly-${DAY}`, of: dayWith },
    "a new exception": { remoteId: `weekly-${DAY}`, of: dayWith },
  };
  const { remoteId, of } = versions[shape];
  const isWhole = shape === "a series" || shape === "a single Event";
  const eventId = await worlds.attachRemote(world, a, isWhole ? of(HERE) : weekly("weekly", {}, SHARED_UID), {
    others: shape === "an exception" ? [dayWith(HERE)] : [],
  });
  const itemId = isWhole ? eventId : (await worlds.openOccurrence(world, owner, eventId, DAY)).item.id;
  const pass = () => worlds.pass(a);
  const push = () => worlds.push(world, a, itemId);
  return {
    world,
    itemId,
    remoteId,
    pass,
    push,
    put: (fields: DayFields) => a.fake.putEvent("work", of(fields)),
    edit: (properties: Record<string, unknown>) => worlds.edit(world, owner, itemId, properties),
    stopPass: () => stopping(shape === "a new exception" ? "create" : "update", pass),
    settle: () => copies.settlePush(world, a, itemId),
    place: async () => (await worlds.stored(itemId)).properties.place,
    ends: async () => ({
      space: (await worlds.stored(itemId)).properties.place,
      provider: a.fake.event("work", remoteId).fields.place,
      told: await copies.toldOverwritten(world),
      open: await ends.openRecords([a]),
    }),
  };
}

describe("a place that a pass brought into the space before it stopped", () => {
  it.each(SHAPES)("is taken back in the space, and goes to the calendar as that: %s", async (shape) => {
    const t = await sourceEvent(shape);
    t.put(THERE);
    await t.stopPass();
    expect(await t.place()).toBe("Clinic");
    await t.edit(HERE);
    await t.pass();
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: "Room A", provider: "Room A", told: 0, open: 0 });
  });

  it.each(SHAPES.filter((shape) => shape !== "a new exception"))(
    "is taken back in the calendar, and goes from the space: %s",
    async (shape) => {
      const t = await sourceEvent(shape);
      t.put(THERE);
      await t.stopPass();
      t.put(HERE);
      await t.pass();

      expect(await t.ends()).toEqual({ space: "Room A", provider: "Room A", told: 0, open: 0 });
    },
  );
});

describe("a place that a push merged into the space before it stopped", () => {
  it.each([
    { what: "the space's place goes out when a person takes it back", taken: "back", place: "Room A" },
    { what: "stays when nobody changes it", taken: "not", place: "Clinic" },
  ])("$what", async ({ taken, place }) => {
    const t = await sourceEvent("a series");
    t.put(THERE);
    await t.edit({ name: "Planning" });
    await stopping("update", t.push);
    expect(await t.place()).toBe("Clinic");
    if (taken === "back") await t.edit(HERE);
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: place, provider: place, told: 0, open: 0 });
    expect(t.world.a.fake.event("work", "weekly").fields.name).toBe("Planning");
  });

  it("stays, of an Event no pass lists, and only the provider's answer for it ends the record", async () => {
    const t = await sourceEvent("a single Event", "2029-03-07");
    const { a } = t.world;
    t.put(THERE);
    await t.edit({ name: "Planning" });
    await stopping("update", t.push);

    await passUnlisted(a, false);
    expect({ place: await t.place(), open: await ends.openRecords([a]) }).toEqual({ place: "Clinic", open: 1 });
    await passUnlisted(a, true);
    await t.settle();

    expect(await t.ends()).toEqual({ space: "Clinic", provider: "Clinic", told: 0, open: 0 });
    expect(a.fake.event("work", "lunch").fields.name).toBe("Planning");
  });
});

describe("a value that waited for its push and was replaced by a run that stopped before it told so", () => {
  it.each([
    { next: "a push", isPass: false },
    { next: "a pass", isPass: true },
  ])("is told once by $next after it", async ({ isPass }) => {
    const t = await sourceEvent("an exception");
    t.put(THERE);
    await t.edit({ place: "Roof" });
    await stopping("update", t.push);
    expect(await copies.toldOverwritten(t.world)).toBe(0);
    await (isPass ? t.pass() : t.push());
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: "Clinic", provider: "Clinic", told: 1, open: 0 });
  });

  it.each([
    { what: "of the Event, whose copy has another one", brings: "place" },
    { what: "of a day that only the former calendar had", brings: "nothing" },
  ])("is told once by the pass after a move: a place $what", async ({ brings }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
      others: [exceptionOf("weekly", DAY, AT_THREE, SHARED_UID)],
    });
    const [item] = await worlds.occurrencesOf(seriesId);
    if (item === undefined) throw new Error("The space has no item of the day");
    a.fake.putEvent("other", weekly("moved", brings === "place" ? THERE : {}, SHARED_UID));
    await worlds.pass(a);
    await worlds.edit(world, owner, brings === "place" ? seriesId : item.id, { place: "Roof" });
    a.fake.deleteEvent("work", "weekly");
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    await stopping("cancel", () => worlds.pass(a));
    expect(await copies.toldOverwritten(world)).toBe(0);
    await worlds.pass(a);
    await worlds.pass(a);

    expect(await copies.toldOverwritten(world)).toBe(1);
    expect(await ends.openRecords([a])).toBe(0);
  });
});

describe("an event that goes, or whose member does, after a run that stopped", () => {
  it.each([
    { what: "keeps a time a person chose meanwhile", edits: AT_ELEVEN, shown: "11:00 Weekly" },
    { what: "keeps the time of the run", edits: null, shown: "15:00 Weekly" },
  ])("$what when the member moves the series with that time", async ({ edits, shown }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
      others: [exceptionOf("weekly", DAY, AT_FOUR, SHARED_UID)],
    });
    const [item] = await worlds.occurrencesOf(seriesId);
    if (item === undefined) throw new Error("The space has no item of the day");
    a.fake.putEvent("work", exceptionOf("weekly", DAY, AT_THREE, SHARED_UID));
    await stopping("update", () => worlds.pass(a));
    if (edits !== null) await worlds.edit(world, owner, item.id, edits);
    a.fake.putEvent("other", weekly("moved", {}, SHARED_UID));
    a.fake.putEvent("other", exceptionOf("moved", DAY, AT_THREE, SHARED_UID));
    a.fake.deleteEvent("work", "weekly");
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    await worlds.pass(a);
    await copies.settlePush(world, a, item.id);
    await worlds.pass(a);

    expect(await copies.shownDay(world)).toEqual([shown]);
    expect(copies.dayAtProvider(a, "other")).toMatchObject({ timeFrom: shown.slice(0, 5) });
    expect(await copies.toldOverwritten(world)).toBe(0);
    expect(await ends.openRecords([a])).toBe(0);
  });

  it.each(["a series", "a single Event"] as const)(
    "is cancelled, and the value of the space that the run replaced is told once: %s",
    async (shape) => {
      const t = await sourceEvent(shape);
      const { a } = t.world;
      t.put(THERE);
      await t.edit({ place: "Roof" });
      await stopping("update", t.push);
      a.fake.deleteEvent("work", t.remoteId);
      await worlds.passUntilDecided(a);

      expect((await worlds.stored(t.itemId)).properties).toMatchObject({ cancelled: true, place: "Clinic" });
      expect(await copies.toldOverwritten(t.world)).toBe(1);
      expect(await ends.openRecords([a])).toBe(0);
    },
  );

  it("comes back with what a person chose while its deletion was held", async () => {
    const t = await sourceEvent("a single Event");
    t.put(THERE);
    await t.stopPass();
    t.world.a.fake.deleteEvent("work", t.remoteId);
    await t.pass();
    await t.edit(HERE);
    t.put(THERE);
    await t.pass();
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: "Room A", provider: "Room A", told: 0, open: 0 });
  });

  it("sends what a person chose before its deletion was held, once the event is there again", async () => {
    const t = await sourceEvent("a single Event");
    t.put(THERE);
    await t.stopPass();
    await t.edit(HERE);
    t.world.a.fake.deleteEvent("work", t.remoteId);
    await t.pass();
    t.put(THERE);
    await t.pass();
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: "Room A", provider: "Room A", told: 0, open: 0 });
  });

  it("has no value of the member's left when a copy that follows gets a new id", async () => {
    const world = await worlds.newWorld();
    const { a, b, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID));
    b.fake.putEvent("work", weekly("copy", {}, SHARED_UID));
    await worlds.pass(b);
    b.fake.putEvent("work", weekly("copy", THERE, SHARED_UID));
    await stopping("update", () => worlds.pass(b));
    await worlds.edit(world, owner, seriesId, HERE);
    expect((await worlds.push(world, a, seriesId)).kind).toBe("sent");
    b.fake.deleteEvent("work", "copy");
    b.fake.putEvent("work", weekly("copy again", THERE, SHARED_UID));
    await worlds.pass(b);

    expect((await worlds.stored(seriesId)).properties.place).toBe("Room A");
    expect(await copies.toldOverwritten(world)).toBe(0);
    expect(await ends.openRecords([b])).toBe(0);
  });

  it.each([
    { what: "of the copy it moves to", stopped: "second" },
    { what: "of the copy it leaves", stopped: "first" },
  ])("moves with the time of the other copy after a run $what", async ({ stopped }) => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
      others: [exceptionOf("weekly", DAY, AT_FOUR, SHARED_UID)],
    });
    const second = await worlds.secondAccount(a, "second");
    const putSecond = (fields: DayFields) => {
      second.fake.putEvent("second", weekly("moved", { ...AT_THREE, ...fields }, SHARED_UID));
    };
    if (stopped === "first") {
      a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
      await stopping("update", () => worlds.pass(a));
    }
    putSecond(stopped === "first" ? THERE : {});
    await worlds.pass(second);
    if (stopped === "second") {
      putSecond(THERE);
      await stopping("update", () => worlds.pass(second));
    }
    a.fake.deleteEvent("work", "weekly");
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    // The first deletion is held while the other copy has a change its own pass did not finish.
    for (const account of [a, second, a, second]) await worlds.pass(account);

    expect((await worlds.stored(seriesId)).properties).toMatchObject({ timeFrom: "15:00", place: "Clinic" });
    expect(await copies.shownDay(world)).toEqual(["15:00 Weekly"]);
    expect(second.fake.event("second", "moved").fields).toMatchObject({ timeFrom: "15:00", place: "Clinic" });
    expect(await copies.toldOverwritten(world)).toBe(0);
    expect(await ends.openRecords([a, second])).toBe(0);
  });

  it("stays in the space as the run left it when the member leaves", async () => {
    const t = await sourceEvent("an exception");
    const { a, space } = t.world;
    t.put(THERE);
    await t.stopPass();
    await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
    await runQueuedPairingJobs(admin, pool, space);
    await t.pass();

    expect(await t.place()).toBe("Clinic");
    expect(await copies.toldOverwritten(t.world)).toBe(0);
    expect(await ends.openRecords([a])).toBe(0);
  });

  it.each([{ stops: false }, { stops: true }])(
    "a place that a person took back is told as lost when the Event is cancelled (the last pass stopped: $stops)",
    async ({ stops }) => {
      const t = await sourceEvent("a single Event");
      t.put(THERE);
      await (stops ? t.stopPass() : t.pass());
      await t.edit(HERE);
      t.world.a.fake.deleteEvent("work", t.remoteId);
      await worlds.settle(t.world, [t.world.a]);

      expect((await worlds.stored(t.itemId)).properties.cancelled).toBe(true);
      expect(await copies.toldOverwritten(t.world)).toBe(1);
      expect(await ends.openRecords([t.world.a])).toBe(0);
    },
  );
});

describe("an exception that a run found gone before it stopped", () => {
  async function goneDay() {
    const t = await sourceEvent("an exception");
    t.world.a.fake.deleteEvent("work", t.remoteId);
    await stopping("cancel", t.pass);
    expect(await copies.shownDay(t.world)).toEqual(["09:00 Weekly"]);
    return t;
  }

  it("is a new one when the member's calendar has it again", async () => {
    const t = await goneDay();
    t.put(THERE);
    await t.pass();

    expect(await copies.shownDay(t.world)).toEqual(["15:00 Weekly"]);
    expect(await t.ends()).toEqual({ space: "Clinic", provider: "Clinic", told: 0, open: 0 });
  });

  it.each([
    { what: "that is still gone", isBack: false, timeFrom: "09:00", push: "sent" },
    { what: "that is there again", isBack: true, timeFrom: "15:00", push: "merged" },
  ])("$what is met by the push of what a person changed since", async ({ isBack, timeFrom, push }) => {
    const t = await goneDay();
    await t.edit({ name: "Standup" });
    if (isBack) t.put(THERE);
    expect(await t.settle()).toBe(push);
    await t.pass();

    expect(await copies.shownDay(t.world)).toEqual([`${timeFrom} Standup`]);
    expect(copies.dayAtProvider(t.world.a, "work")).toMatchObject({ name: "Standup", timeFrom });
    expect(await copies.toldOverwritten(t.world)).toBe(0);
    expect(await ends.openRecords([t.world.a])).toBe(0);
  });
});

describe("a day whose exception a run found gone before it stopped", () => {
  const gone = async () => {
    const t = await sourceEvent("an exception");
    t.world.a.fake.deleteEvent("work", t.remoteId);
    await stopping("cancel", t.pass);
    return t;
  };

  it.each([
    { what: "that is still gone", isBack: false },
    { what: "that is there again", isBack: true },
  ])("is off the member's calendar once a person trashed it: $what", async ({ isBack }) => {
    const t = await gone();
    if (isBack) t.put(THERE);
    await worlds.trash(t.world, t.world.owner, t.itemId);
    await t.settle();
    await t.pass();

    const { fake } = t.world.a;
    expect(copies.dayAtProvider(t.world.a, "work")).toBeNull();
    // A provider takes the day off with the exception that is deleted; without one the series has to leave it out.
    if (isBack) expect(fake.writes).toContainEqual(expect.objectContaining({ kind: "delete", remoteId: t.remoteId }));
    else expect(fake.event("work", "weekly").fields.exceptionDates).toEqual([`${DAY}T09:00`]);
    expect(await copies.shownDay(t.world)).toEqual([]);
    expect(await ends.openRecords([t.world.a])).toBe(0);
  });

  it("tells the member's former place that a person chose again, once another copy takes the day off", async () => {
    const t = await gone();
    const { a, b } = t.world;
    b.fake.putEvent("work", weekly("copy", {}, SHARED_UID));
    await worlds.pass(b);
    await t.edit({ ...HERE, ...AT_THREE });
    b.fake.putEvent("work", weekly("copy", { recurrenceRule: "FREQ=WEEKLY;COUNT=1" }, SHARED_UID));
    await worlds.pass(b);
    expect((await worlds.stored(t.itemId)).properties.cancelled).toBe(true);
    await t.settle();

    expect(await copies.toldOverwritten(t.world)).toBe(1);
    await t.pass();
    expect(await ends.openRecords([a])).toBe(0);
  });
});

describe("the next version after a run that stopped", () => {
  it("is merged with what a person chose of a new exception, each with its own field", async () => {
    const t = await sourceEvent("a new exception");
    t.put(THERE);
    await t.stopPass();
    await t.edit({ place: "Roof" });
    t.put({ ...THERE, ...AT_FOUR });
    await t.pass();
    await t.settle();
    await t.pass();

    expect(await copies.shownDay(t.world)).toEqual(["16:00 Weekly"]);
    expect(copies.dayAtProvider(t.world.a, "work")).toMatchObject({ timeFrom: "16:00", place: "Roof" });
    expect(await t.ends()).toEqual({ space: "Roof", provider: "Roof", told: 0, open: 0 });
  });

  it("is compared with that of the run once a rule no longer refuses it", async () => {
    const t = await sourceEvent("a single Event");
    t.put(THERE);
    await t.stopPass();
    t.put({ ...THERE, timeFrom: "17:00", timeTo: "16:00" });
    await t.pass();
    expect({ place: await t.place(), open: await ends.openRecords([t.world.a]) }).toEqual({ place: "Clinic", open: 1 });
    await t.edit(HERE);
    t.put({ ...THERE, name: "Lunch out" });
    await t.pass();
    await t.settle();
    await t.pass();

    expect(await t.ends()).toEqual({ space: "Room A", provider: "Room A", told: 0, open: 0 });
    expect((await worlds.stored(t.itemId)).properties.name).toBe("Lunch out");
  });

  it("is that of each copy when the runs of two of them stopped", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID));
    b.fake.putEvent("work", weekly("copy", {}, SHARED_UID));
    await worlds.pass(b);
    b.fake.putEvent("work", weekly("copy", { name: "Standup" }, SHARED_UID));
    await stopping("update", () => worlds.pass(b));
    a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
    await stopping("update", () => worlds.pass(a));
    expect(await ends.openRecords([a, b])).toBe(2);
    await worlds.pass(b);
    await worlds.pass(a);

    expect((await worlds.stored(seriesId)).properties).toMatchObject({ name: "Standup", place: "Clinic" });
    expect(await ends.openRecords([a, b])).toBe(0);
    expect(await copies.toldOverwritten(world)).toBe(0);
  });
});

describe("a day of a copy that has just become the source, whose settling pass stopped", () => {
  it("has the space's time in the calendar when a person sets it back", async () => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(AT_THREE);
    await t.takeOver();
    await stopping("update", t.pass);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    await t.edit(id, AT_NINE);
    await t.pass();
    await t.settle(id);
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Weekly"]);
    expect(t.atProvider()).toMatchObject({ name: "Weekly", timeFrom: "09:00" });
  });

  it.each([
    { what: "that the space had opened", isOpened: true },
    { what: "that the space had not opened", isOpened: false },
  ])("goes back to its series when the member sets it back: a day $what", async ({ isOpened }) => {
    const t = await copies.dayCopy("viewer");
    if (isOpened) await t.open();
    await t.move(AT_THREE);
    await t.takeOver();
    await stopping("create", t.pass);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    t.setBack();
    await t.pass();

    expect(await t.shown()).toEqual(["09:00 Weekly"]);
    expect(await t.told()).toBe(0);
  });
});

describe("what a copy still has to bring when it becomes the source", () => {
  it("is a new time, after both of the member's calendars had the former one", async () => {
    const t = await copies.dayCopy("second");
    const { a } = t.world;
    await t.open();
    await t.move(AT_THREE);
    a.fake.putEvent("work", exceptionOf("weekly", DAY, AT_THREE, SHARED_UID));
    await worlds.pass(a);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    await t.takeOver();
    await t.move(AT_FOUR);

    expect(await t.shown()).toEqual(["16:00 Weekly"]);
    expect(await t.told()).toBe(0);
  });

  it.each([
    { what: "stopped", stops: true },
    { what: "went on", stops: false },
  ])("is a place, after a pass that still followed brought a time and $what", async ({ stops }) => {
    const t = await copies.dayCopy("second");
    const id = await t.open();
    await t.move(THERE);
    t.put({ ...THERE, ...AT_FOUR });
    if (stops) await stopping("update", t.pass);
    else await t.pass();
    expect((await worlds.stored(id)).properties).toMatchObject({ timeFrom: "16:00", place: "Room A" });
    await t.takeOver();
    await t.pass();

    expect((await worlds.stored(id)).properties).toMatchObject({ timeFrom: "16:00", place: "Clinic" });
    expect(await ends.openRecords([t.holder])).toBe(0);
  });

  it("is not a day that the space has trashed, which a pass of the copy found new and stopped", async () => {
    const t = await copies.dayCopy("viewer");
    const id = await t.open();
    await t.trash(id);
    expect(await t.pushToFirst(id)).toBe("sent");
    t.put(AT_THREE);
    await stopping("create", t.pass);
    await t.takeOver();
    await t.pass();

    expect(await t.shown()).toEqual([]);
  });
});

it("takes a time a person chose for a change when the provider names neither the zone nor the end of the exception", async () => {
  const world = await worlds.newWorld();
  const { a, owner } = world;
  await worlds.writeThrough(world, a, true);
  const bare = { timeTo: null, timeZone: null };
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", bare, SHARED_UID));
  const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
  const day = () => exceptionOf("weekly", DAY, { timeFrom: "15:00", ...bare }, SHARED_UID);
  a.fake.putEvent("work", day());
  await stopping("create", () => worlds.pass(a));
  expect(await copies.shownDay(world)).toEqual(["15:00 Weekly"]);
  const { version } = await worlds.stored(item.id);
  // The provider lists the same day again, as another version.
  a.fake.putEvent("work", day());
  await worlds.edit(world, owner, item.id, { place: "Roof" });
  await worlds.pass(a);
  await copies.settlePush(world, a, item.id);
  await worlds.pass(a);

  expect((await worlds.stored(item.id)).properties).toMatchObject({ timeFrom: "15:00", place: "Roof" });
  expect((await worlds.stored(item.id)).version).toBe(version + 1);
  expect(a.fake.event("work", `weekly-${DAY}`).fields).toMatchObject({ timeFrom: "15:00", place: "Roof" });
  expect(await ends.openRecords([a])).toBe(0);
});

it("drops the title of a day with a move to a calendar that has another new exception", async () => {
  const world = await worlds.newWorld();
  const { a } = world;
  await worlds.writeThrough(world, a, true);
  const titled = { name: "Retro", ...AT_THREE };
  await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), {
    others: [exceptionOf("weekly", DAY, titled, SHARED_UID)],
  });
  a.fake.putEvent("other", weekly("moved", {}, SHARED_UID));
  await worlds.pass(a);
  a.fake.putEvent("other", exceptionOf("moved", DAY, AT_THREE, SHARED_UID));
  a.fake.putEvent("other", exceptionOf("moved", NEXT_DAY, AT_ELEVEN, SHARED_UID));
  a.fake.deleteEvent("work", "weekly");
  a.fake.deleteEvent("work", `weekly-${DAY}`);
  await worlds.pass(a);

  const shown = (await worlds.timeline(world, world.owner, DAY, NEXT_DAY)).map(({ title, timeFrom }) => [
    timeFrom,
    title,
  ]);
  expect(shown).toEqual([
    ["15:00", "Weekly"],
    ["11:00", "Weekly"],
  ]);
  expect(await ends.openRecords([a])).toBe(0);
});

describe("what the space records of a member's version", () => {
  const recordRow = z.object({
    fingerprint: z.record(z.string(), z.unknown()),
    tag: z.string(),
    whole: z.string(),
  });
  // The table is read as it is: no route and no store answers what another member could find in it.
  const recordsOf = async (space: string) => {
    const { rows } = await admin.query(
      `SELECT fingerprint, encode(tag, 'base64') AS tag, r::text AS whole
         FROM bound_event_sync_records r WHERE tenant_id = $1 ORDER BY event_item_id`,
      [space],
    );
    return z.array(recordRow).parse(rows);
  };

  it("has nothing of the description and the link that the member keeps to themselves, nor any value", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.attachRemote(world, a, weekly("weekly", {}, SHARED_UID), { privateDetails: true });
    const secrets = { description: "Dentist first", url: "https://day.example/", alertMinutes: 45 };
    a.fake.putEvent("work", exceptionOf("weekly", DAY, { ...AT_THREE, ...THERE, ...secrets }, SHARED_UID));
    await worlds.pass(a);

    const records = await recordsOf(world.space);
    expect(records.map(({ fingerprint }) => Object.keys(fingerprint).sort())).toEqual([["name", "place", "schedule"]]);
    expect(records[0]?.whole).not.toMatch(/Dentist|day\.example|Clinic|Weekly|15:00/);
  });

  it.each(["viewer", "second"] as const)(
    "has nothing of a day that a %s copy has beside the space's",
    async (follower) => {
      const t = await copies.dayCopy(follower);
      await t.open();
      await t.move(AT_THREE);
      expect(await t.shown()).toEqual(["09:00 Weekly"]);

      expect(await recordsOf(t.world.space)).toEqual([]);
    },
  );

  it("goes when the member's account is purged, and that of another member stays", async () => {
    const t = await sourceEvent("a series");
    const { a, b, space } = t.world;
    b.fake.putEvent("work", weekly("copy", HERE, SHARED_UID));
    await worlds.pass(b);
    b.fake.putEvent("work", weekly("copy", { ...HERE, name: "Standup" }, SHARED_UID));
    await worlds.pass(b);
    const ofFollower = await recordsOf(space);
    expect(ofFollower).toHaveLength(1);
    t.put(THERE);
    await worlds.pass(a);
    expect(await recordsOf(space)).toHaveLength(2);
    await runAsSystem("test", () => detachUsersFromSpaces(pool, [a.userId]));

    expect(await recordsOf(space)).toEqual(ofFollower);
  });

  it("has other HMACs for the same content each time", async () => {
    const t = await sourceEvent("an exception");
    t.put(THERE);
    await t.pass();
    const [first] = await recordsOf(t.world.space);
    for (const place of [{ place: "Roof" }, THERE]) {
      t.put(place);
      await t.pass();
    }
    const [second] = await recordsOf(t.world.space);

    expect(first?.fingerprint.place).toEqual(expect.any(String));
    expect(second?.fingerprint.place).toEqual(expect.any(String));
    expect(second?.fingerprint.place).not.toBe(first?.fingerprint.place);
    expect(second?.tag).not.toBe(first?.tag);
  });
});
