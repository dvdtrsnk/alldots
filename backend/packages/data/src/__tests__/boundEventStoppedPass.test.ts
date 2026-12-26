import "../domainWriteHooks.js";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { listingNothing, runAccountSyncPass } from "../testSupport/accountCalendarFixture.js";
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
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { STOP } from "../testSupport/stoppedRun.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A pass or a push writes the space first and the member's state after. One that stops at either border of the space's
// transaction, with or without another copy's write before the next one, ends where one that did not stop ends.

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
/** The third and the fourth Wednesday of `weekly`. */
const NEXT_DAY = "2026-12-16";
const LAST_DAY = "2026-12-23";
const AT_TEN = { timeFrom: "10:00", timeTo: "10:30" };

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

/** One world of a case, at the point where the run comes. */
interface Situation {
  world: BoundWorld;
  run: () => Promise<unknown>;
  /** What follows the next run until nothing is left to do; without it one more run. */
  settle?: () => Promise<unknown>;
  /** What another copy writes into the space, or a person, before the next run. */
  between: () => Promise<unknown>;
  calendars: (readonly [Person, string])[];
  shown: () => Promise<string[]>;
}
interface Case {
  what: string;
  change: BoundChange["kind"];
  begin: () => Promise<Situation>;
  /** What the space shows in the end, without and with what comes between. */
  shown: string[];
  shownWithBetween: string[];
  /** How many versions the stopped run leaves in the space that no state names. */
  open: number;
}

/** `a` shares the weekly series of their calendar `work`, and `b`'s copy follows it. ETags count the versions. */
async function sharedSeries(sourceDay?: DayFields) {
  const world = await worlds.newWorld();
  const { a, b, owner } = world;
  let versions = 0;
  const extra = () => {
    versions += 1;
    return { ...SHARED_UID, etag: `"v${versions}"` };
  };
  const series = (id: string, fields: DayFields = {}) => weekly(id, fields, extra());
  const day = (id: string, fields: DayFields, of = DAY) => exceptionOf(id, of, fields, extra());
  await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, series("weekly"), {
    others: sourceDay === undefined ? [] : [day("weekly", sourceDay)],
  });
  /** With `copyDay`, which is what the source has of the day too, the copy may bring the next version of it. */
  const follow = async (copyDay?: DayFields) => {
    b.fake.putEvent("work", series("copy"));
    await worlds.pass(b);
    if (copyDay === undefined) return;
    b.fake.putEvent("work", day("copy", copyDay));
    await worlds.pass(b);
  };
  /** The person changes the title of the day alone, in their own copy. */
  const rename = async (person: Person, id: string, fields: DayFields = AT_NINE) => {
    person.fake.putEvent("work", day(id, { ...fields, name: "Standup" }));
    await worlds.pass(person);
  };
  const itemId = async () => {
    const [item] = await worlds.occurrencesOf(seriesId);
    if (item === undefined) throw new Error("The space has no item of the day");
    return item.id;
  };
  /** Where no other copy brings anything, beside a new day of the source `person` or a waiting change: an edit. */
  const editedBetween = (person: Person) => ({
    between: async () => worlds.edit(world, owner, await itemId(), { name: "Standup" }),
    settle: async () => {
      await copies.settlePush(world, person, await itemId());
      await worlds.pass(person);
    },
  });
  return {
    world,
    seriesId,
    series,
    day,
    follow,
    itemId,
    editedBetween,
    situation: (person: Person, run?: () => Promise<unknown>): Situation => ({
      world,
      run: run ?? (() => worlds.pass(person)),
      between: person === b ? () => rename(a, "weekly", sourceDay) : () => rename(b, "copy", sourceDay),
      calendars: [
        [a, "work"],
        [b, "work"],
      ],
      shown: async () =>
        (await worlds.timeline(world, owner, DAY, DAY))
          .filter(({ status }) => status !== "cancelled")
          .map(({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`),
    }),
    owner,
  };
}

const SOURCE_CASES: Case[] = [
  {
    what: "a new exception",
    change: "create",
    begin: async () => {
      const t = await sharedSeries();
      await t.follow();
      const { a } = t.world;
      a.fake.putEvent("work", t.day("weekly", AT_THREE));
      return { ...t.situation(a), ...t.editedBetween(a) };
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
  {
    what: "another version of an exception",
    change: "update",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow(AT_TEN);
      t.world.a.fake.putEvent("work", t.day("weekly", AT_THREE));
      return t.situation(t.world.a);
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
  {
    what: "another version of the series",
    change: "update",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow(AT_TEN);
      t.world.a.fake.putEvent("work", t.series("weekly", { place: "Clinic" }));
      return t.situation(t.world.a);
    },
    shown: ["10:00 Weekly"],
    shownWithBetween: ["10:00 Standup"],
    open: 1,
  },
  {
    what: "an exception that goes back to its series",
    change: "cancel",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow(AT_TEN);
      t.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
      return t.situation(t.world.a);
    },
    shown: ["09:00 Weekly"],
    shownWithBetween: ["09:00 Standup"],
    open: 1,
  },
  {
    what: "an exception whose day the series loses",
    change: "cancel",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow(AT_TEN);
      t.world.a.fake.deleteEvent("work", `weekly-${DAY}`);
      t.world.a.fake.putEvent("work", t.series("weekly", { exceptionDates: [`${DAY}T09:00`] }));
      return t.situation(t.world.a);
    },
    shown: [],
    shownWithBetween: [],
    open: 1,
  },
  {
    what: "a day that is settled, for the copy has become the source",
    change: "update",
    begin: async () => {
      const t = await sharedSeries();
      const { a, owner } = t.world;
      await worlds.openOccurrence(t.world, owner, t.seriesId, DAY);
      const second = await worlds.secondAccount(a, "second");
      second.fake.putEvent("second", t.series("second"));
      second.fake.putEvent("second", t.day("second", AT_THREE));
      await worlds.pass(second);
      await t.follow();
      a.fake.removeCalendar("work");
      await worlds.pass(a);
      await runQueuedPairingJobs(admin, pool, t.world.space);
      return { ...t.situation(second), ...t.editedBetween(second), calendars: [[second, "second"]] };
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
  {
    what: "a version that a push of the space's change merges",
    change: "update",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow();
      const { a, owner } = t.world;
      const itemId = await t.itemId();
      a.fake.putEvent("work", t.day("weekly", AT_THREE));
      await worlds.edit(t.world, owner, itemId, { place: "Roof" });
      return { ...t.situation(a, () => worlds.push(t.world, a, itemId)), ...t.editedBetween(a) };
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
];

const FOLLOWER_CASES: Case[] = [
  {
    what: "a new exception",
    change: "create",
    begin: async () => {
      const t = await sharedSeries();
      await t.follow();
      t.world.b.fake.putEvent("work", t.day("copy", AT_THREE));
      return t.situation(t.world.b);
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
  {
    what: "another version of an exception",
    change: "update",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      const { b } = t.world;
      b.fake.putEvent("work", t.day("copy", AT_TEN));
      await t.follow();
      await worlds.pass(b);
      b.fake.putEvent("work", t.day("copy", AT_THREE));
      return t.situation(b);
    },
    shown: ["15:00 Weekly"],
    shownWithBetween: ["15:00 Standup"],
    open: 1,
  },
  {
    what: "another version of the series",
    change: "update",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      await t.follow();
      t.world.b.fake.putEvent("work", t.series("copy", { place: "Clinic" }));
      return t.situation(t.world.b);
    },
    shown: ["10:00 Weekly"],
    shownWithBetween: ["10:00 Standup"],
    open: 1,
  },
  {
    what: "an exception that goes back to its series",
    change: "cancel",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      const { b } = t.world;
      b.fake.putEvent("work", t.day("copy", AT_THREE));
      await t.follow();
      await worlds.pass(b);
      b.fake.deleteEvent("work", `copy-${DAY}`);
      return t.situation(b);
    },
    shown: ["10:00 Weekly"],
    shownWithBetween: ["10:00 Standup"],
    open: 0,
  },
  {
    what: "an exception whose day the series loses",
    change: "cancel",
    begin: async () => {
      const t = await sharedSeries(AT_TEN);
      const { b } = t.world;
      b.fake.putEvent("work", t.day("copy", AT_THREE));
      await t.follow();
      await worlds.pass(b);
      b.fake.deleteEvent("work", `copy-${DAY}`);
      b.fake.putEvent("work", t.series("copy", { exceptionDates: [`${DAY}T09:00`] }));
      return t.situation(b);
    },
    shown: ["10:00 Weekly"],
    shownWithBetween: ["10:00 Standup"],
    open: 0,
  },
];

/** `a` moves the series from `work` to `other`; what they changed there each day a pass has read before. */
async function movedSeries(): Promise<Situation> {
  const t = await sharedSeries(AT_TEN);
  const { a, owner } = t.world;
  a.fake.putEvent("work", t.day("weekly", AT_TEN, NEXT_DAY));
  a.fake.putEvent("work", t.day("weekly", { ...AT_TEN, name: "Retro" }, LAST_DAY));
  await worlds.pass(a);
  const items = await worlds.occurrencesOf(t.seriesId);
  const itemOf = (day: string) => {
    const item = items.find(({ properties }) => properties.date === day);
    if (item === undefined) throw new Error(`The space has no item of ${day}`);
    return item.id;
  };
  a.fake.putEvent("other", t.series("moved"));
  a.fake.putEvent("other", t.day("moved", AT_TEN));
  a.fake.putEvent("other", t.day("moved", AT_TEN, NEXT_DAY));
  await worlds.pass(a);
  a.fake.putEvent("other", t.day("moved", AT_THREE));
  a.fake.putEvent("other", t.day("moved", AT_THREE, NEXT_DAY));
  await worlds.pass(a);
  await worlds.trash(t.world, owner, itemOf(NEXT_DAY));
  for (const remoteId of ["weekly", ...[DAY, NEXT_DAY, LAST_DAY].map((day) => `weekly-${day}`)]) {
    a.fake.deleteEvent("work", remoteId);
  }
  return {
    world: t.world,
    run: () => worlds.pass(a),
    between: () => worlds.edit(t.world, owner, itemOf(DAY), { name: "Board", ...AT_ELEVEN }),
    calendars: [
      [a, "work"],
      [a, "other"],
    ],
    shown: async () =>
      (await worlds.timeline(t.world, owner, DAY, LAST_DAY)).map(
        ({ date, title, timeFrom }) => `${date.slice(8)} ${timeFrom ?? "-"} ${title ?? "-"}`,
      ),
  };
}

const MOVE_CASE: Case = {
  what: "a move to another calendar",
  change: "cancel",
  begin: movedSeries,
  // One day was compared, one was in the trash, and one had its exception only in the former calendar.
  shown: ["09 15:00 Weekly", "23 09:00 Weekly"],
  shownWithBetween: ["09 11:00 Board", "23 09:00 Weekly"],
  open: 3,
};

/** Where the case ends when nothing stops. */
const endings = new Map<Case, Map<boolean, ReturnType<typeof endingOf>>>();
async function endingOf(each: Case, hasBetween: boolean) {
  const { world, run, between, calendars, settle = run } = await each.begin();
  await run();
  if (hasBetween) await between();
  await run();
  await settle();
  return ends.endOf(world, calendars);
}
function uninterrupted(each: Case, hasBetween: boolean) {
  const ofCase = endings.get(each) ?? new Map<boolean, ReturnType<typeof endingOf>>();
  endings.set(each, ofCase);
  const ending = ofCase.get(hasBetween) ?? endingOf(each, hasBetween);
  ofCase.set(hasBetween, ending);
  return ending;
}

describe.each([
  { copy: "the source", cases: [...SOURCE_CASES, MOVE_CASE] },
  { copy: "a copy that follows", cases: FOLLOWER_CASES },
])("a run of $copy", ({ cases }) => {
  describe.each(cases)("with $what", (each) => {
    it.each([
      { at: "before", hasBetween: false, when: "stops before the space's transaction" },
      { at: "after", hasBetween: false, when: "stops after the space's transaction" },
      { at: "after", hasBetween: true, when: "stops after it, and somebody else writes before the next run" },
    ] as const)("ends as one that did not stop when it $when", async ({ at, hasBetween }) => {
      const expected = await uninterrupted(each, hasBetween);
      const { world, run, between, calendars, shown, settle = run } = await each.begin();
      Object.assign(STOP, { at, kind: each.change });
      await expect(run()).rejects.toThrow("The run stopped");
      expect(await ends.openRecords([world.a, world.b])).toBe(at === "after" ? each.open : 0);
      if (hasBetween) await between();
      await run();
      await settle();

      expect(await shown()).toEqual(hasBetween ? each.shownWithBetween : each.shown);
      expect(await ends.endOf(world, calendars)).toEqual(expected);
      expect(await ends.openRecords([world.a, world.b])).toBe(0);
    });
  });
});

describe("a pass that stopped after the space's transaction, at a provider that names a version by its content", () => {
  /** `a`'s exception of the day, or none, with an ETag that is that of the content. */
  async function sourceDay(before: DayFields | null) {
    const t = await sharedSeries();
    const { a } = t.world;
    const put = (fields: DayFields | null) => {
      if (fields === null) a.fake.deleteEvent("work", `weekly-${DAY}`);
      else {
        const etag = `"${JSON.stringify(fields)}"`;
        a.fake.putEvent("work", exceptionOf("weekly", DAY, fields, { ...SHARED_UID, etag }));
      }
    };
    if (before !== null) {
      put(before);
      await worlds.pass(a);
    }
    /** A pass whose fetch lists nothing, as when no version differs from the stored one. */
    const quietPass = (answers = true) =>
      runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => listingNothing(a.fake, { answers }) });
    return {
      put,
      quietPass,
      pass: () => worlds.pass(a),
      stopPass: async () => {
        Object.assign(STOP, { at: "after", kind: before === null ? "create" : "update" });
        await expect(worlds.pass(a)).rejects.toThrow("The run stopped");
      },
      shown: () => copies.shownDay(t.world),
      told: () => copies.toldOverwritten(t.world),
      open: () => ends.openRecords([a]),
    };
  }

  it.each(
    [
      { what: "takes the former version back", before: AT_TEN, then: AT_TEN, shown: "10:00 Weekly" },
      { what: "takes the new exception back", before: null, then: null, shown: "09:00 Weekly" },
      { what: "leaves the version as it is", before: AT_TEN, then: AT_THREE, shown: "15:00 Weekly" },
      { what: "leaves the new exception as it is", before: null, then: AT_THREE, shown: "15:00 Weekly" },
      { what: "changes the version once more", before: AT_TEN, then: AT_FOUR, shown: "16:00 Weekly" },
    ].flatMap((row) => [
      { ...row, how: "lists what changed", isQuiet: false },
      { ...row, how: "lists nothing", isQuiet: true },
    ]),
  )("ends with what the calendar has when the member $what and the provider $how", async (row) => {
    const t = await sourceDay(row.before);
    t.put(AT_THREE);
    await t.stopPass();
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    t.put(row.then);
    await (row.isQuiet ? t.quietPass() : t.pass());

    expect(await t.shown()).toEqual([row.shown]);
    expect(await t.open()).toBe(0);
    expect(await t.told()).toBe(0);
  });

  it("applies nothing while the provider does not answer for the event, and goes on once it does", async () => {
    const t = await sourceDay(AT_TEN);
    t.put(AT_THREE);
    await t.stopPass();
    t.put(AT_TEN);
    await t.quietPass(false);
    expect(await t.shown()).toEqual(["15:00 Weekly"]);
    expect(await t.open()).toBe(1);

    await t.quietPass();

    expect(await t.shown()).toEqual(["10:00 Weekly"]);
    expect(await t.open()).toBe(0);
  });
});
