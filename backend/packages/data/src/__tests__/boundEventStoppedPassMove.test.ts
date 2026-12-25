import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { CalendarSyncReauthorizationRequiredError } from "../calendar/sync/adapter.js";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import {
  AT_ELEVEN,
  AT_FOUR,
  AT_THREE,
  boundDayCopies,
  DAY,
  SHARED_UID,
  type DayFields,
} from "../testSupport/boundDayCopies.js";
import { boundSyncEnds } from "../testSupport/boundSyncEnd.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { STOP } from "../testSupport/stoppedRun.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The member moves an Event to a copy in another of their accounts after a run of one of the two wrote the space and
// stopped: the move ends as it does when that run went on.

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

/** An Event of one day with the times of the series. */
const singleEvent: typeof weekly = (remoteId, fields, extra) =>
  weekly(remoteId, { ...fields, recurrenceRule: null }, extra);

const HERE = { place: "Room A" };
const THERE = { place: "Clinic" };
const STOPS = [{ stops: false }, { stops: true }] as const;

/** A run of `kind` that ends, or one that stops after the space's transaction. */
const runOrStop = (stops: boolean, kind: BoundChange["kind"], run: () => Promise<unknown>) =>
  stops ? stopping(kind, run) : run();

describe("a copy with a version of its own that the Event moves to, after a pass that may have stopped", () => {
  /** The member's calendar has the series in Room A, and the day at 16:00 unless `day` says otherwise. */
  async function beforeMove({ day = {} }: { day?: DayFields | null } = {}) {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", HERE, SHARED_UID), {
      others: day === null ? [] : [exceptionOf("weekly", DAY, { ...AT_FOUR, ...HERE, ...day }, SHARED_UID)],
    });
    const items = await worlds.occurrencesOf(seriesId);
    const second = await worlds.secondAccount(a, "second");
    const put = (fields: DayFields, dayFields: DayFields | null) => {
      second.fake.putEvent("second", weekly("moved", { ...HERE, ...fields }, SHARED_UID));
      if (dayFields === null) return;
      second.fake.putEvent("second", exceptionOf("moved", DAY, { ...AT_FOUR, ...HERE, ...dayFields }, SHARED_UID));
    };
    return {
      world,
      a,
      second,
      seriesId,
      dayId: items[0]?.id ?? seriesId,
      put,
      edit: (id: string, properties: Record<string, unknown>) => worlds.edit(world, owner, id, properties),
      async move() {
        a.fake.deleteEvent("work", "weekly");
        if (day !== null) a.fake.deleteEvent("work", `weekly-${DAY}`);
        await worlds.settle(world, [a, second]);
      },
      async ends() {
        const { place, timeFrom } = (await worlds.stored(seriesId)).properties;
        const { fields } = second.fake.event("second", "moved");
        return {
          space: { place, timeFrom },
          provider: { place: fields.place, timeFrom: fields.timeFrom },
          days: await copies.shownDay(world),
          told: await copies.toldOverwritten(world),
          open: await ends.openRecords([a, second]),
        };
      },
    };
  }

  it.each(STOPS)("brings a place that the former one never had (it stopped: $stops)", async ({ stops }) => {
    const t = await beforeMove();
    t.a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
    await runOrStop(stops, "update", () => worlds.pass(t.a));
    t.put({ place: "Attic" }, {});
    await worlds.pass(t.second);
    await t.move();

    const both = { place: "Attic", timeFrom: "09:00" };
    expect(await t.ends()).toMatchObject({ space: both, provider: both, told: 0, open: 0 });
  });

  it.each(STOPS)("brings a time of a day that the former one never had (it stopped: $stops)", async ({ stops }) => {
    const t = await beforeMove();
    t.a.fake.putEvent("work", exceptionOf("weekly", DAY, { ...AT_THREE, ...HERE }, SHARED_UID));
    await runOrStop(stops, "update", () => worlds.pass(t.a));
    t.put({}, AT_ELEVEN);
    await worlds.pass(t.second);
    await t.move();

    expect(await t.ends()).toMatchObject({ days: ["11:00 Weekly"], told: 0, open: 0 });
  });

  it.each(STOPS)(
    "wins over a place that a person took back meanwhile, which the member is told (it stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
      await runOrStop(stops, "update", () => worlds.pass(t.a));
      t.put({ place: "Attic" }, {});
      await worlds.pass(t.second);
      await t.edit(t.seriesId, HERE);
      await t.move();

      const both = { place: "Attic", timeFrom: "09:00" };
      expect(await t.ends()).toMatchObject({ space: both, provider: both, told: 1, open: 0 });
    },
  );

  it.each(STOPS)(
    "tells the member that the space keeps its time when the two had lived side by side (it stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.put(AT_THREE, {});
      await worlds.pass(t.second);
      t.a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
      await runOrStop(stops, "update", () => worlds.pass(t.a));
      await t.move();

      expect(await t.ends()).toMatchObject({ space: { place: "Clinic", timeFrom: "09:00" }, told: 1, open: 0 });
    },
  );

  it.each(STOPS)(
    "tells the member that the space keeps its place when it was paired before the former one's change was stored (it stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.a.fake.putEvent("work", weekly("weekly", THERE, SHARED_UID));
      await runOrStop(stops, "update", () => worlds.pass(t.a));
      t.put({ place: "Attic" }, {});
      await worlds.pass(t.second);
      t.a.fake.putEvent("work", weekly("weekly", { ...THERE, ...AT_THREE }, SHARED_UID));
      await worlds.pass(t.a);
      await t.move();

      expect(await t.ends()).toMatchObject({ space: { place: "Clinic", timeFrom: "15:00" }, told: 1, open: 0 });
    },
  );

  it.each(STOPS)(
    "tells the member once that the space keeps its time after its own last pass, when the two had lived side by side (that stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.put(AT_THREE, {});
      await worlds.pass(t.second);
      t.a.fake.putEvent("work", weekly("weekly", { ...HERE, name: "Renamed" }, SHARED_UID));
      await worlds.pass(t.a);
      t.put({ ...AT_THREE, ...THERE }, {});
      await runOrStop(stops, "update", () => worlds.pass(t.second));
      await t.move();

      expect(await t.ends()).toMatchObject({ space: { place: "Clinic", timeFrom: "09:00" }, told: 1, open: 0 });
    },
  );

  it.each([
    { what: "a series", event: weekly, stops: false },
    { what: "a series", event: weekly, stops: true },
    { what: "a single Event", event: singleEvent, stops: false },
    { what: "a single Event", event: singleEvent, stops: true },
  ])(
    "tells the member once that the space keeps the time of $what when its last pass stopped and its account waits for a sign-in (the move stopped: $stops)",
    async ({ event, stops }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      await worlds.writeThrough(world, a, true);
      const eventId = await worlds.attachRemote(world, a, event("former", HERE, SHARED_UID));
      const second = await worlds.secondAccount(a, "second");
      second.fake.putEvent("second", event("moved", { ...HERE, ...AT_THREE }, SHARED_UID));
      await worlds.pass(second);
      second.fake.putEvent("second", event("moved", { ...THERE, ...AT_THREE }, SHARED_UID));
      await stopping("update", () => worlds.pass(second));
      a.fake.deleteEvent("work", "former");
      second.fake.failNext = new CalendarSyncReauthorizationRequiredError();
      await runInTenant(a.tenantId, () =>
        handleCalendarAccountSyncTask(pool, { accountItemId: second.accountId }, { adapters: second.fake.registry() }),
      );
      // The passes that mark the deletion and that read the calendars after the mark.
      for (let passes = 0; passes < 2; passes += 1) await worlds.pass(a);
      expect(await worlds.active(world, eventId)).toContainEqual("a work sourceOfTruth");
      await runOrStop(stops, "cancel", () => worlds.pass(a));
      expect(await worlds.active(world, eventId)).toEqual(["a second sourceOfTruth"]);
      await worlds.settle(world, [a, second]);
      for (const account of [a, second, a, second]) await worlds.pass(account);

      expect((await worlds.stored(eventId)).properties).toMatchObject({ place: "Clinic", timeFrom: "09:00" });
      expect(await copies.toldOverwritten(world)).toBe(1);
      expect(await ends.openRecords([a, second])).toBe(0);
    },
  );

  it.each(STOPS)(
    "brings the time of a day that it had from the start, beside what its own last pass brought (that stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.put({}, AT_THREE);
      await worlds.pass(t.second);
      t.put({}, { ...AT_THREE, ...THERE });
      await runOrStop(stops, "update", () => worlds.pass(t.second));
      await t.move();

      expect(await t.ends()).toMatchObject({ days: ["15:00 Weekly"], told: 0, open: 0 });
      expect((await worlds.stored(t.dayId)).properties.place).toBe("Clinic");
    },
  );

  it.each(STOPS)(
    "brings its time after the Event was in the trash, beside what its own last pass brought (that stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove({ day: null });
      t.put(AT_THREE, null);
      await worlds.pass(t.second);
      t.put({ ...AT_THREE, ...THERE }, null);
      await runOrStop(stops, "update", () => worlds.pass(t.second));
      await worlds.trash(t.world, t.world.owner, t.seriesId);
      t.a.fake.deleteEvent("work", "weekly");
      await worlds.pass(t.a);
      await worlds.pass(t.second);
      await worlds.pass(t.a);
      await worlds.restore(t.world, t.world.owner, t.seriesId);
      await worlds.settle(t.world, [t.a, t.second]);

      const both = { place: "Clinic", timeFrom: "15:00" };
      expect(await t.ends()).toMatchObject({ space: both, provider: both, told: 0, open: 0 });
    },
  );

  it.each(STOPS)(
    "tells the member that a time a person took back is lost with its day (it stopped: $stops)",
    async ({ stops }) => {
      const t = await beforeMove();
      t.a.fake.putEvent("work", exceptionOf("weekly", DAY, { ...AT_THREE, ...HERE }, SHARED_UID));
      await runOrStop(stops, "update", () => worlds.pass(t.a));
      t.put({}, null);
      await worlds.pass(t.second);
      await t.edit(t.dayId, AT_FOUR);
      await t.move();

      expect(await t.ends()).toMatchObject({ days: ["09:00 Weekly"], told: 1, open: 0 });
    },
  );
});
