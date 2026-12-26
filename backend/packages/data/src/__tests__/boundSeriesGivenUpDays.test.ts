import "../domainWriteHooks.js";
import { AsyncResource } from "node:async_hooks";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CalendarSyncWriteUnsupportedError } from "../calendar/sync/adapter.js";
import { keptRecurrenceLines } from "../calendar/sync/adapters/google/googleCalendarMapping.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { runQueuedPairingJobs } from "../testSupport/accountCalendarFixture.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import {
  CALDAV_SERIES_ID,
  linesOf,
  movedDay,
  syncedCalDavSeries,
  WEEKLY,
  type SeriesPlace,
} from "../testSupport/calDavSeries.js";
import { syncHttpCalendarAccount, useCalendarHttpProviders } from "../testSupport/calendarHttpProviders.js";
import { GoogleSeriesProvider } from "../testSupport/googleSeriesProvider.js";
import { holdTransaction } from "../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// When a day that a bound series leaves out is on its list, and that a day that is back stays. "CONTROL" cases show that
// the set-up works.

const mocks = vi.hoisted((): { stopsAfterDay: boolean } => ({ stopsAfterDay: false }));

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    // Ends the pass once the space's transaction that took a day's exception committed.
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      const outcome = await original.applyBoundChangeInSpace(...args);
      const [, { kind, live }] = args;
      if (mocks.stopsAfterDay && kind !== "cancel" && original.seriesRemoteIdOf(live.row) !== null) {
        mocks.stopsAfterDay = false;
        throw new Error("The process ended");
      }
      return outcome;
    },
  };
});

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
const NEXT = "2026-12-16";
const START = `${DAY}T09:00`;

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  useCalendarHttpProviders(pool, null);
  await pool.end();
});

type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;
type How = "LOSS" | "CONTROL";

async function withSeries(
  place: SeriesPlace,
  options: Parameters<typeof syncedCalDavSeries>[3],
  act: (series: Series) => Promise<void>,
): Promise<void> {
  const series = await syncedCalDavSeries(admin, pool, place, options);
  try {
    await act(series);
  } finally {
    await series.close();
  }
}

const shownOn = async (s: Series, day: string): Promise<string[]> =>
  (await s.worlds.timeline(s.bound, s.bound.owner, day, day)).map(({ timeFrom }) => `${day} ${timeFrom ?? "-"}`);

const copy = (fields = {}, remoteId = "copy") => weekly(remoteId, fields, { icalUid: CALDAV_SERIES_ID });

/** `a`'s day, opened in the space; unless `how` is the control, its trash is sent and it is restored. */
async function restoredDay(s: Series, how: How, { sent }: { sent: boolean }): Promise<string> {
  const dayId = await s.open(DAY);
  if (how === "CONTROL") return dayId;
  await s.trash(dayId);
  expect(await s.push(dayId)).toEqual({ kind: "sent", operation: "delete" });
  expect((await s.properties(s.seriesId)).exceptionDates).toEqual([START]);
  await s.restore(dayId);
  if (sent) expect(await s.push(dayId)).toMatchObject({ kind: "sent" });
  return dayId;
}

/** `a` leaves, and `b`'s copy, which has every day, is the source. */
async function handOver(s: Series, fields = {}): Promise<void> {
  const { a, b, space } = s.bound;
  b.fake.putEvent("work", copy(fields));
  await worlds.pass(b);
  await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
  await runQueuedPairingJobs(admin, pool, space);
  await worlds.pass(b);
}

const dayAt = (s: Series, remoteId = "copy") =>
  s.bound.b.fake.events("work").find((event) => event.seriesRemoteId === remoteId && event.fields.date === DAY)?.fields;

const HOWS: { how: How }[] = [{ how: "LOSS" }, { how: "CONTROL" }];

describe("a day the space restored leaves the list of the series", () => {
  it.each(HOWS)("$how: the restored day is edited under the new source: the calendar gets it", async ({ how }) => {
    await withSeries("space", {}, async (s) => {
      const { b } = s.bound;
      const dayId = await restoredDay(s, how, { sent: true });
      await handOver(s);
      const toldBefore = Number(await s.told());
      await s.edit(dayId, { place: "Room C" });
      const pushed: unknown[] = [];
      for (let round = 0; round < 3; round += 1) {
        const result = await worlds.push(s.bound, b, dayId);
        pushed.push(result);
        if (result?.kind !== "waiting") break;
        await worlds.pass(b);
      }
      const end = {
        last: pushed.at(-1),
        provider: dayAt(s)?.place,
        space: (await s.properties(dayId)).place,
        told: Number(await s.told()) - toldBefore,
      };
      expect(end).toMatchObject({ last: { kind: "sent" }, provider: "Room C", space: "Room C", told: 0 });
    });
  });

  it.each(HOWS)(
    "$how: the source changes while the restore waits, and the new source's member takes off another day: the day stays",
    async ({ how }) => {
      await withSeries("space", {}, async (s) => {
        const { b } = s.bound;
        const dayId = await restoredDay(s, how, { sent: false });
        await handOver(s);
        if (how !== "CONTROL") await s.push(dayId);
        b.fake.putEvent("work", copy({ exceptionDates: [`${NEXT}T09:00`] }));
        await worlds.pass(b);
        const end = {
          cancelled: (await s.properties(dayId)).cancelled === true,
          shown: await shownOn(s, DAY),
          other: await shownOn(s, NEXT),
        };
        expect(end).toEqual({ cancelled: false, shown: [START.replace("T", " ")], other: [] });
      });
    },
  );

  it.each(HOWS)(
    "$how: the provider refused the restore, and the source's member takes off another day: the day stays",
    async ({ how }) => {
      const world = await worlds.newWorld();
      const { a, owner } = world;
      await worlds.writeThrough(world, a, true);
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
      const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
      if (how !== "CONTROL") {
        await worlds.trash(world, a, item.id);
        expect(await worlds.push(world, a, item.id)).toEqual({ kind: "sent", operation: "delete" });
        await worlds.restore(world, a, item.id);
        a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
        expect(await worlds.push(world, a, item.id)).toEqual({ kind: "failed", code: "unsupported" });
      }
      const excluded = [...(how === "CONTROL" ? [] : [START]), `${NEXT}T09:00`];
      a.fake.putEvent("work", weekly("weekly", { exceptionDates: excluded }));
      await worlds.pass(a);
      const { cancelled } = (await worlds.stored(item.id)).properties;
      const shown = (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom);
      expect({ cancelled: cancelled === true, shown }).toEqual({ cancelled: false, shown: ["09:00"] });
    },
  );

  it.each(HOWS)(
    "$how: the new source's member moves the series and sets the day back in one step: the day is the series' own",
    async ({ how }) => {
      await withSeries("space", {}, async (s) => {
        const { b } = s.bound;
        const dayId = await restoredDay(s, how, { sent: true });
        await handOver(s);
        b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "14:00", timeTo: "14:30" }));
        await worlds.pass(b);
        expect(await shownOn(s, DAY)).toEqual([`${DAY} 14:00`]);
        b.fake.deleteEvent("work", exceptionOf("copy", DAY).remoteId);
        b.fake.deleteEvent("work", "copy");
        b.fake.putEvent("other", copy({}, "moved"));
        for (let round = 0; round < 2; round += 1) await worlds.pass(b);
        const end = { cancelled: (await s.properties(dayId)).cancelled === true, shown: await shownOn(s, DAY) };
        expect(end).toEqual({ cancelled: false, shown: [`${DAY} 09:00`] });
      });
    },
  );
});

describe("a restored day and a copy that had followed", () => {
  it("it sets the day back as it becomes the source, then takes off another day: the day stays", async () => {
    await withSeries("space", {}, async (s) => {
      const { a, b, space } = s.bound;
      const dayId = await restoredDay(s, "LOSS", { sent: true });
      await s.worlds.writeThrough(s.bound, b, true);
      b.fake.putEvent("work", copy());
      await worlds.pass(b);
      // The item is there already, so the exception itself brings nothing; its later change does.
      b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "11:00", timeTo: "11:30" }));
      await worlds.pass(b);
      b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "14:00", timeTo: "14:30" }));
      await worlds.pass(b);
      expect(await shownOn(s, DAY)).toEqual([`${DAY} 14:00`]);
      await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
      await runQueuedPairingJobs(admin, pool, space);
      b.fake.deleteEvent("work", exceptionOf("copy", DAY).remoteId);
      await worlds.pass(b);
      expect(await shownOn(s, DAY)).toEqual([`${DAY} 09:00`]);
      b.fake.putEvent("work", copy({ exceptionDates: [`${NEXT}T09:00`] }));
      await worlds.pass(b);
      const end = {
        cancelled: (await s.properties(dayId)).cancelled === true,
        shown: await shownOn(s, DAY),
        other: await shownOn(s, NEXT),
      };
      expect(end).toEqual({ cancelled: false, shown: [`${DAY} 09:00`], other: [] });
    });
  });
});

describe("a day trashed and restored in the member's own calendar", () => {
  it.each([{ how: "LOSS" }, { how: "CONTROL" }])(
    "$how: the series is shared after that: a later source's calendar keeps the day",
    async ({ how }) => {
      await withSeries("personal", {}, async (s) => {
        const { a, b } = s.bound;
        const own = await s.open(DAY);
        if (how === "LOSS") {
          await s.trash(own);
          expect(await s.push(own)).toMatchObject({ kind: "sent" });
          await s.restore(own);
          expect(await s.push(own)).toMatchObject({ kind: "sent" });
          await s.pass();
        }
        await s.worlds.writeThrough(s.bound, a, true);
        const seriesId = await s.worlds.attach(s.bound, a, s.seriesId);
        b.fake.putEvent("work", copy());
        await worlds.pass(b);
        await runAsSystem("test", () => leaveSpace(pool, s.bound.space, a.userId));
        await runQueuedPairingJobs(admin, pool, s.bound.space);
        await worlds.pass(b);
        await worlds.edit(s.bound, b, seriesId, { name: "Planning" });
        expect(await worlds.push(s.bound, b, seriesId)).toMatchObject({ kind: "sent" });
        const { name, exceptionDates } = b.fake.event("work", "copy").fields;
        const shown = (await s.worlds.timeline(s.bound, s.bound.owner, DAY, DAY)).map(({ timeFrom }) => timeFrom);
        expect({ name, exceptionDates, shown }).toEqual({ name: "Planning", exceptionDates: null, shown: ["09:00"] });
      });
    },
  );
});

describe("a pass of the calendar that was told of a restored day", () => {
  it.each([
    { restore: "was sent", sent: true },
    { restore: "waits", sent: false },
  ])("the resource still excludes it while the restore $restore: no entry comes back", async ({ sent }) => {
    await withSeries("space", {}, async (s) => {
      await restoredDay(s, "LOSS", { sent });
      const vevents = s.vevents();
      expect(linesOf(vevents[0], "EXDATE")).toHaveLength(1);
      s.put(
        ...vevents.map((lines) => [
          ...lines.filter((line) => !/^(UID|DTSTAMP|LOCATION)/.test(line)),
          "LOCATION:Room Z",
        ]),
      );
      await s.pass();
      const { place, exceptionDates } = await s.properties(s.seriesId);
      expect({ place, list: exceptionDates ?? null, shown: await shownOn(s, DAY) }).toEqual({
        place: "Room Z",
        list: null,
        shown: [`${DAY} 09:00`],
      });
    });
  });

  /** `a`'s series with an exception of the day, which `a` may write through. */
  async function withException() {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), { others: [exceptionOf("weekly", DAY)] });
    const read = async () => ({
      list: await listOf(seriesId),
      shown: (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom),
    });
    return { a, read };
  }

  it("an exclusion added for a day the calendar has an exception of does not come", async () => {
    const { a, read } = await withException();
    a.fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }));
    await worlds.pass(a);
    expect(await read()).toEqual({ list: null, shown: ["10:00"] });
  });

  it("stopped between its two transactions, it leaves list and item as one, and the next pass repeats it", async () => {
    const { a, read } = await withException();
    a.fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }));
    a.fake.putEvent("work", exceptionOf("weekly", DAY, { timeFrom: "11:00", timeTo: "11:30" }));
    mocks.stopsAfterDay = true;
    await expect(worlds.pass(a)).rejects.toThrow();
    expect(mocks.stopsAfterDay).toBe(false);
    expect(await read()).toEqual({ list: null, shown: ["11:00"] });
    await worlds.pass(a);
    expect(await read()).toEqual({ list: null, shown: ["11:00"] });
  });
});

describe("a day restored while a push is under way", () => {
  it("the trash of the day is at the provider: the series' list does not get it", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
    const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
    await worlds.trash(world, a, item.id);
    const restore = AsyncResource.bind(() => runAsSystem("test", () => worlds.restore(world, a, item.id)));
    a.fake.beforeNextPutAnswer = async () => void (await restore());

    await worlds.push(world, a, item.id);

    expect(await listOf(seriesId)).toBeNull();
    expect(await worlds.push(world, a, item.id)).toMatchObject({ kind: "sent" });
    expect(await listOf(seriesId)).toBeNull();
    const shown = (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom);
    expect(shown).toEqual(["09:00"]);
  });

  it("a push of the series that had read the list is run again, and the new source does not exclude it", async () => {
    await withSeries("space", {}, async (s) => {
      const { b } = s.bound;
      const dayId = await restoredDay(s, "CONTROL", { sent: false });
      await s.trash(dayId);
      await s.push(dayId);
      await handOver(s);
      await s.edit(s.seriesId, { name: "Planning" });
      expect(await listOf(s.seriesId)).toEqual([START]);
      // The push waits for this lock after it read the series and before it compares the list.
      const held = await holdTransaction(
        (fn) => runInTenant(b.tenantId, fn),
        pool,
        (client) => client.query("LOCK TABLE bound_event_remote_state IN ACCESS EXCLUSIVE MODE"),
      );
      const pushed = worlds.push(s.bound, b, s.seriesId);
      try {
        await waitForBackendBlockedBy(admin, held.pid);
        await s.restore(dayId);
      } finally {
        held.release();
      }
      await held.done;
      expect(await pushed).toEqual({ kind: "superseded" });
      expect(await worlds.push(s.bound, b, s.seriesId)).toMatchObject({ kind: "sent" });
      const { name, exceptionDates } = b.fake.event("work", "copy").fields;
      expect({ name, exceptionDates }).toEqual({ name: "Planning", exceptionDates: null });
    });
  });
});

describe("neighbours", () => {
  it("CONTROL the source's member takes off an opened, plain day: it is cancelled, from the same stored state as A1b2", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
    const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
    a.fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }));
    await worlds.pass(a);
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([START]);
    const { cancelled, occurrenceDate } = (await worlds.stored(item.id)).properties;
    expect({ cancelled, occurrenceDate }).toEqual({ cancelled: true, occurrenceDate: DAY });
  });

  it("CONTROL the regular meeting of a day is excluded, its extra date lives: the new source gets the exclusion", async () => {
    const at = (time: string) => `TZID=Europe/Prague:20261209T${time}`;
    const extra = [
      "SUMMARY:Weekly",
      `RECURRENCE-ID;${at("150000")}`,
      `DTSTART;${at("150000")}`,
      `DTEND;${at("153000")}`,
      "LOCATION:Room X",
    ];
    await withSeries(
      "space",
      { vevents: [[...WEEKLY, `RDATE;${at("150000")}`, `EXDATE;${at("090000")}`], extra] },
      async (s) => {
        const { b } = s.bound;
        const list = (await s.properties(s.seriesId)).exceptionDates;
        const items = (await s.worlds.occurrencesOf(s.seriesId)).map(({ properties }) => properties.recurrenceId);
        await handOver(s);
        await s.edit(s.seriesId, { name: "Planning" });
        expect(await worlds.push(s.bound, b, s.seriesId)).toMatchObject({ kind: "sent" });
        const { exceptionDates } = b.fake.event("work", "copy").fields;
        expect({ list, items, exceptionDates }).toEqual({
          list: [START],
          items: [`${DAY}T15:00`],
          exceptionDates: [START],
        });
      },
    );
  });
});

describe("an exclusion on the list that the rule set here does not have", () => {
  const FRIDAY = "2026-12-11";
  const rule = (...weekdays: string[]) => ({ recurrence: { kind: "weekdays", days: weekdays } });

  it.each([
    { kind: "LOSS", listed: true },
    { kind: "CONTROL", listed: false },
  ])(
    "$kind: the rule set here gets the day of the exclusion: the meeting is shown (exclusion listed: $listed)",
    async ({ listed }) => {
      await withSeries("space", {}, async (s) => {
        await s.edit(s.seriesId, rule("wed", "thu"));
        await s.push(s.seriesId);
        await s.pass();
        if (listed) {
          // What a kept exclusion of a further rule looks like, read from the resource by the next pass.
          const lines = (s.vevents()[0] ?? []).filter((line) => !/^(UID|DTSTAMP)/.test(line));
          s.put([...lines, "RRULE:FREQ=WEEKLY;BYDAY=FR", "EXDATE;TZID=Europe/Prague:20261211T090000"]);
          await s.pass();
          expect((await s.properties(s.seriesId)).exceptionDates).toEqual([`${FRIDAY}T09:00`]);
        }
        await s.edit(s.seriesId, rule("wed", "fri"));
        for (let run = 0; run < 3 && (await s.push(s.seriesId)).kind !== "sent"; run += 1) await s.pass();
        await s.pass();
        const end = {
          shown: await shownOn(s, FRIDAY),
          later: await shownOn(s, "2026-12-18"),
          provider: linesOf(s.vevents()[0], "EXDATE"),
        };
        expect(end).toEqual({ shown: [`${FRIDAY} 09:00`], later: ["2026-12-18 09:00"], provider: [] });
      });
    },
  );

  it("Google: a cancelled 15:00 of a further rule stays cancelled when the first rule gets that day at 9:00", () => {
    const further = "RRULE:FREQ=WEEKLY;BYDAY=FR;BYHOUR=15";
    const excluded = "EXDATE;TZID=Europe/Prague:20261211T150000";
    const event = {
      id: "weekly",
      start: { dateTime: "2026-12-02T09:00:00+01:00", timeZone: "Europe/Prague" },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", further, excluded],
    };
    const kept = keptRecurrenceLines(event, ["RRULE:FREQ=WEEKLY;BYDAY=WE,FR"], event.start);
    expect(kept).toEqual([further, excluded]);
  });

  it("a further rule's day cancelled by an override stays cancelled when another first rule is set here", async () => {
    const override = (...status: string[]) => [
      "SUMMARY:Weekly",
      "RECURRENCE-ID;TZID=Europe/Prague:20261211T090000",
      "DTSTART;TZID=Europe/Prague:20261211T090000",
      "DTEND;TZID=Europe/Prague:20261211T093000",
      ...status,
    ];
    await withSeries(
      "space",
      { vevents: [[...WEEKLY, "RRULE:FREQ=WEEKLY;BYDAY=FR"], override("STATUS:CANCELLED")] },
      async (s) => {
        await s.edit(s.seriesId, rule("wed", "thu"));
        for (let run = 0; run < 3 && (await s.push(s.seriesId)).kind !== "sent"; run += 1) await s.pass();
        const vevents = s.vevents();
        const isExcluded =
          linesOf(vevents[0], "EXDATE").some((line) => line.includes("20261211T090000")) ||
          vevents.slice(1).some((lines) => lines.includes("STATUS:CANCELLED"));
        expect(isExcluded).toBe(true);
      },
    );
  });
});

const at = (time: string) => `TZID=Europe/Prague:${DAY.replaceAll("-", "")}T${time}`;
const listOf = async (seriesId: string): Promise<unknown> =>
  (await worlds.stored(seriesId)).properties.exceptionDates ?? null;
const TEN = { timeFrom: "10:00", timeTo: "10:30" };

/** `a` leaves, `b`'s copy with every day is the source, the series is renamed: the days `b`'s calendar excludes then. */
async function excludedLater(world: Series["bound"], seriesId: string, fields = {}): Promise<unknown> {
  const { a, b, space } = world;
  b.fake.putEvent("work", copy(fields));
  await worlds.pass(b);
  await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
  await runQueuedPairingJobs(admin, pool, space);
  await worlds.pass(b);
  await worlds.edit(world, b, seriesId, { name: "Planning" });
  expect(await worlds.push(world, b, seriesId)).toMatchObject({ kind: "sent" });
  return b.fake.event("work", "copy").fields.exceptionDates;
}

describe("a provider's exception makes a live item of a day on the list", () => {
  it.each([
    { how: "LOSS", opened: true },
    { how: "LOSS", opened: false },
    { how: "CONTROL", opened: true },
  ])("$how: the source's resource gets an override beside its EXDATE (opened: $opened)", async (row) => {
    await withSeries("space", {}, async (s) => {
      if (row.opened) await s.open(DAY);
      const lines = row.how === "LOSS" ? [...WEEKLY, `EXDATE;${at("090000")}`] : WEEKLY;
      s.put(lines);
      await s.pass();
      s.put(lines, movedDay(DAY));
      await s.pass();
      const end = { shown: await shownOn(s, DAY), list: await listOf(s.seriesId) };
      const later = await excludedLater(s.bound, s.seriesId);
      expect({ ...end, later }).toEqual({ shown: [`${DAY} 15:00`], list: null, later: null });
    });
  });

  it.each([{ how: "LOSS" }, { how: "CONTROL" }])(
    "$how: a follower gives a day a time of its own that the space gave up",
    async ({ how }) => {
      const world = await worlds.newWorld();
      const { a, b, owner } = world;
      const own = { icalUid: CALDAV_SERIES_ID };
      await worlds.writeThrough(world, a, true);
      await worlds.writeThrough(world, b, true);
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
      b.fake.putEvent("work", copy());
      await worlds.pass(b);
      if (how === "LOSS") {
        a.fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }, own));
        await worlds.pass(a);
        expect(await listOf(seriesId)).toEqual([START]);
      }
      b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "14:00", timeTo: "14:30" }));
      await worlds.pass(b);
      if (how === "LOSS") {
        const shown = (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom);
        expect(shown).toEqual(["14:00"]);
      }
      const later = await excludedLater(world, seriesId);
      const end = { list: await listOf(seriesId), later };
      expect(end).toEqual({ list: null, later: null });
    },
  );
});

describe("the push of the trash wrote the space's list and stopped before it settled", () => {
  async function stoppedTrash() {
    const world = await worlds.newWorld();
    const { a } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, { icalUid: CALDAV_SERIES_ID }));
    const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
    await worlds.trash(world, a, item.id);
    await worlds.push(world, a, item.id);
    // What a worker leaves that ended before it settled the push.
    await admin.query("UPDATE bound_event_push_state SET status = 'pending' WHERE event_item_id = $1", [item.id]);
    return { world, a, seriesId, dayId: item.id };
  }

  it.each([{ then: "refused" }, { then: "not sent before the source changes" }])(
    "$then: day is restored and the restore ends so: it stays when the new source takes off another",
    async ({ then }) => {
      const { world, a, seriesId, dayId } = await stoppedTrash();
      await worlds.restore(world, a, dayId);
      if (then === "refused") {
        a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
        expect(await worlds.push(world, a, dayId)).toEqual({ kind: "failed", code: "unsupported" });
      }
      const later = await excludedLater(world, seriesId);
      const { b } = world;
      const excluded = Array.isArray(later) ? later : [];
      b.fake.putEvent("work", copy({ name: "Planning", exceptionDates: [...excluded, `${NEXT}T09:00`] }));
      await worlds.pass(b);
      const cancelled = (await worlds.stored(dayId)).properties.cancelled === true;
      const end = { later, cancelled, list: await listOf(seriesId) };
      expect(end).toEqual({ later: null, cancelled: false, list: [`${NEXT}T09:00`] });
    },
  );

  it("CONTROL the day is not restored: the repeat settles, and the later source excludes it", async () => {
    const { world, a, seriesId, dayId } = await stoppedTrash();
    expect(await worlds.push(world, a, dayId)).toEqual({ kind: "sent", operation: "delete" });
    expect(await excludedLater(world, seriesId)).toEqual([START]);
  });
});

it("a trash that waits while the series moves lists the day at the series' new time", async () => {
  await withSeries("space", {}, async (s) => {
    const dayId = await s.open(DAY);
    await s.trash(dayId);
    await s.edit(s.seriesId, TEN);
    await s.push(dayId);

    expect(await listOf(s.seriesId)).toEqual([`${DAY}T10:00`]);
  });
});

describe("a day with a version of its own is trashed", () => {
  it.each([{ how: "LOSS" }, { how: "CONTROL" }])(
    "$how: its restore is refused for good, and a pass reads the exclusion of the trash",
    async ({ how }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const own = { icalUid: CALDAV_SERIES_ID };
      await worlds.writeThrough(world, a, true);
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own), {
        others: [exceptionOf("weekly", DAY)],
      });
      const [item] = await worlds.occurrencesOf(seriesId);
      if (item === undefined) throw new Error("no item");
      await worlds.trash(world, a, item.id);
      expect(await worlds.push(world, a, item.id)).toEqual({ kind: "sent", operation: "delete" });
      const afterTrash = await listOf(seriesId);
      if (how === "LOSS") {
        await worlds.restore(world, a, item.id);
        a.fake.failNextWrite = new CalendarSyncWriteUnsupportedError("no such day");
        expect(await worlds.push(world, a, item.id)).toEqual({ kind: "failed", code: "unsupported" });
      }
      a.fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }, own));
      await worlds.pass(a);
      const list = await listOf(seriesId);
      const later = await excludedLater(world, seriesId);
      // The trash of a day with its own version puts it on no list; the next pass does.
      expect(afterTrash).toBeNull();
      const wanted = how === "LOSS" ? null : [START];
      expect({ list, later }).toEqual({ list: wanted, later: wanted });
    },
  );

  it.each([
    { change: { name: "Planning" }, start: START },
    { change: TEN, start: `${DAY}T10:00` },
  ])(
    "CONTROL Google refused the restore, then the series is pushed with $change: it still excludes the day",
    async ({ change, start }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const google = new GoogleSeriesProvider();
      useCalendarHttpProviders(pool, google);
      try {
        const accountItemId = await syncHttpCalendarAccount(pool, a.tenantId, "google");
        const push = (id: string) =>
          runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }));
        const { rows } = await admin.query<{ id: string }>(
          "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
          [a.tenantId, google.seriesId],
        );
        await worlds.writeThrough(world, a, true);
        const seriesId = await worlds.attach(world, a, rows[0]?.id ?? "");
        const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
        await worlds.trash(world, a, item.id);
        await push(item.id);
        await worlds.restore(world, a, item.id);
        for (let round = 0; round < 6 && (await push(item.id)).kind === "waiting"; round += 1) {
          await runInTenant(a.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }));
        }
        await worlds.edit(world, a, seriesId, change);
        expect(await push(seriesId)).toMatchObject({ kind: "sent" });
        expect(google.held().excluded).toEqual([start]);
      } finally {
        useCalendarHttpProviders(pool, null);
      }
    },
  );
});

describe("the series gets another start time around the restore of a day", () => {
  it.each([{ when: "before" }, { when: "after" }, { when: "once sent" }])(
    "$when: the later source's calendar keeps the day",
    async ({ when }) => {
      await withSeries("space", {}, async (s) => {
        const dayId = await s.open(DAY);
        await s.trash(dayId);
        await s.push(dayId);
        const move = async () => {
          await s.edit(s.seriesId, TEN);
          await s.push(s.seriesId);
        };
        if (when === "before") await move();
        await s.restore(dayId);
        if (when === "after") await move();
        for (let round = 0; round < 3 && (await s.push(dayId)).kind === "waiting"; round += 1) await s.pass();
        if (when === "once sent") await move();
        await s.pass();
        const end = { list: await listOf(s.seriesId), later: await excludedLater(s.bound, s.seriesId, TEN) };
        expect(end).toEqual({ list: null, later: null });
      });
    },
  );
});

it.each([{ then: "is sent" }, { then: "is refused" }, { then: "is not sent before the source changes" }])(
  "an exception of the provider's own is trashed, the series moves, and the restore $then",
  async ({ then }) => {
    await withSeries("space", { vevents: [WEEKLY, movedDay(DAY)] }, async (s) => {
      const [item] = await s.worlds.occurrencesOf(s.seriesId);
      if (item === undefined) throw new Error("no item");
      await s.trash(item.id);
      await s.push(item.id);
      await s.pass();
      await s.edit(s.seriesId, TEN);
      await s.push(s.seriesId);
      await s.restore(item.id);
      const { b } = s.bound;
      if (then === "is not sent before the source changes") {
        await handOver(s, TEN);
        for (let round = 0; round < 3 && (await worlds.push(s.bound, b, item.id))?.kind === "waiting"; round += 1) {
          await worlds.pass(b);
        }
        await s.edit(s.seriesId, { name: "Planning" });
        expect(await worlds.push(s.bound, b, s.seriesId)).toMatchObject({ kind: "sent" });
        const { exceptionDates } = b.fake.event("work", "copy").fields;
        expect({ list: await listOf(s.seriesId), later: exceptionDates }).toEqual({ list: null, later: null });
        return;
      }
      if (then === "is refused") {
        // The CalDAV server takes no write that has the override of the day, until the push gives up.
        s.server.refusedText = "RECURRENCE-ID";
        for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
          await expect(s.push(item.id)).rejects.toThrow("403");
        }
        expect(await s.push(item.id)).toMatchObject({ kind: "failed" });
        s.server.refusedText = null;
      } else {
        let result = await s.push(item.id);
        for (let round = 0; round < 3 && result.kind === "waiting"; round += 1) {
          await s.pass();
          result = await s.push(item.id);
        }
        expect(result.kind).toBe("sent");
      }
      await s.pass();
      const list = await listOf(s.seriesId);
      const later = await excludedLater(s.bound, s.seriesId, TEN);
      expect({ list, later }).toEqual({ list: null, later: null });
    });
  },
);

describe("an extra date at 15:00 of a day of the rule is trashed and restored", () => {
  const extra = movedDay(DAY).map((line) => line.replace("T090000", "T150000"));
  it.each([
    { how: "LOSS", sent: true, read: true, nine: true },
    { how: "LOSS", sent: true, read: false, nine: true },
    { how: "CONTROL", sent: false, read: false, nine: true },
    { how: "CONTROL", sent: true, read: true, nine: false },
    { how: "CONTROL", sent: true, read: false, nine: false },
    { how: "CONTROL", sent: false, read: false, nine: false },
  ])("$how: trash sent: $sent, read by a pass: $read, the 9:00 is held: $nine", async ({ sent, read, nine }) => {
    const excluded = nine ? [] : [`EXDATE;${at("090000")}`];
    await withSeries("space", { vevents: [[...WEEKLY, `RDATE;${at("150000")}`, ...excluded], extra] }, async (s) => {
      const [item] = await s.worlds.occurrencesOf(s.seriesId);
      if (item === undefined) throw new Error("no item");
      await s.trash(item.id);
      if (sent) await s.push(item.id);
      if (read) await s.pass();
      await s.restore(item.id);
      for (let round = 0; round < 3 && (await s.push(item.id)).kind === "waiting"; round += 1) await s.pass();
      await s.pass();
      await s.pass();
      const replaced = s.vevents().flatMap((lines) => linesOf(lines, "RECURRENCE-ID"));
      const shown = await shownOn(s, DAY);
      const later = await excludedLater(s.bound, s.seriesId);
      const isNineExcluded = Array.isArray(later) && later.includes(START);
      // The app shows one start of a day; what counts is which start the calendars have.
      expect({ shown, isNineExcluded }).toEqual({ shown: [`${DAY} 15:00`], isNineExcluded: !nine });
      if (nine) expect(replaced).toEqual([`RECURRENCE-ID;${at("150000")}`]);
    });
  });
});

it.each([{ how: "LOSS" }, { how: "CONTROL" }])(
  "$how: an extra date is trashed again before its restore was sent: the 9:00 is not excluded",
  async ({ how }) => {
    const extra = movedDay(DAY).map((line) => line.replace("T090000", "T150000"));
    await withSeries("space", { vevents: [[...WEEKLY, `RDATE;${at("150000")}`], extra] }, async (s) => {
      const [item] = await s.worlds.occurrencesOf(s.seriesId);
      if (item === undefined) throw new Error("no item");
      await s.trash(item.id);
      await s.push(item.id);
      await s.pass();
      if (how === "LOSS") {
        await s.restore(item.id);
        await s.trash(item.id);
        await s.push(item.id);
        await s.pass();
      }
      const excluded = linesOf(s.vevents()[0], "EXDATE");
      const list = await listOf(s.seriesId);
      expect({ excluded, list }).toEqual({ excluded: [`EXDATE;${at("150000")}`], list: [`${DAY}T15:00`] });
    });
  },
);

describe("a restored day in the member's own calendar whose series moved, shared after that", () => {
  it.each([
    { how: "LOSS", day: "opened in the app", isMoved: true },
    { how: "LOSS", day: "the provider's own exception", isMoved: true },
    { how: "CONTROL", day: "opened in the app", isMoved: false },
  ])("$how: the day is $day (moved: $isMoved)", async ({ how, day, isMoved }) => {
    const isOwn = day === "the provider's own exception";
    await withSeries("personal", isOwn ? { vevents: [WEEKLY, movedDay(DAY)] } : {}, async (s) => {
      const dayId = isOwn ? (await s.worlds.occurrencesOf(s.seriesId))[0]?.id : await s.open(DAY);
      if (dayId === undefined) throw new Error("no day");
      if (how === "LOSS") {
        await s.trash(dayId);
        await s.push(dayId);
        await s.pass();
        await s.restore(dayId);
        expect(await s.push(dayId)).toMatchObject({ kind: "sent" });
        await s.pass();
      }
      if (isMoved) {
        await s.edit(s.seriesId, TEN);
        await s.push(s.seriesId);
        await s.pass();
      }
      await s.worlds.writeThrough(s.bound, s.bound.a, true);
      const seriesId = await s.worlds.attach(s.bound, s.bound.a, s.seriesId);
      const list = await listOf(seriesId);
      const later = await excludedLater(s.bound, seriesId, isMoved ? TEN : {});
      expect({ list, later }).toEqual({ list: null, later: null });
    });
  });
});
