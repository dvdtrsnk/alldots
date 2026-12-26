import "../domainWriteHooks.js";
import { syncAccountCalendars } from "../testSupport/accountCalendarFixture.js";
import { DateTime } from "luxon";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { RemoteEventFields } from "../calendar/sync/adapter.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withKnownFields } from "../calendar/sync/remoteEventPatch.js";
import { parseCalendarResource, updateResource } from "../calendar/sync/adapters/caldav/caldavIcal.js";
import { keptRecurrenceLines } from "../calendar/sync/adapters/google/googleCalendarMapping.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { exclusionsAt } from "../calendar/syncedEventFields.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { boundEventWorlds, exceptionOf, weekly } from "../testSupport/boundEventWorld.js";
import {
  calendarResource,
  CALDAV_SERIES_ID,
  startCalDavSeries,
  linesOf,
  syncedCalDavSeries,
  veventsOf,
  WEEKLY,
  type SeriesPlace,
} from "../testSupport/calDavSeries.js";
import { syncHttpCalendarAccount, useCalendarHttpProviders } from "../testSupport/calendarHttpProviders.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Which starts a bound or personal series leaves out when its times or rules change, and what stays of a day that is
// back. "CONTROL" cases show that the set-up works.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";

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

/** Pushes the change of the item, with a pass before each repeat, until the provider has it. */
async function send(series: Series, itemId: string): Promise<void> {
  for (let run = 0; run < 4; run += 1) {
    const { kind } = await series.push(itemId);
    if (kind === "sent" || kind === "merged") return;
    await series.pass();
  }
  throw new Error("The change was not sent");
}

/** What the calendar of the space, or the member's own, shows of `day`. */
const shownOn = async (s: Series, place: SeriesPlace, day: string): Promise<string[]> =>
  place === "space"
    ? (await s.worlds.timeline(s.bound, s.bound.owner, day, day)).map(({ timeFrom }) => `${day} ${timeFrom ?? "-"}`)
    : s.worlds.personalDays(s.bound.a, day, day);

// ---------------------------------------------------------------------------------------------------------------------
const jsonObject = z.record(z.string(), z.unknown());
type JsonObject = z.infer<typeof jsonObject>;
const ZONE = "Europe/Prague";

/** Microsoft Graph with one weekly series, Wednesdays at 9:00 in Prague from 2 December 2026, as Exchange keeps it. */
class GraphSeries {
  private version = 1;
  readonly deleted: string[] = [];
  readonly exceptions = new Map<string, JsonObject>();
  master: JsonObject = {
    id: "copy",
    "@odata.etag": 'W/"1"',
    type: "seriesMaster",
    subject: "Weekly",
    body: { contentType: "text", content: "" },
    location: { displayName: "Room A" },
    isAllDay: false,
    isCancelled: false,
    isOrganizer: true,
    isReminderOn: false,
    originalStartTimeZone: ZONE,
    start: { dateTime: "2026-12-02T08:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-02T08:30:00.0000000", timeZone: "UTC" },
    attendees: [],
    iCalUId: CALDAV_SERIES_ID,
    recurrence: {
      pattern: { type: "weekly", interval: 1, daysOfWeek: ["wednesday"], firstDayOfWeek: "monday" },
      range: { type: "noEnd", startDate: "2026-12-02", recurrenceTimeZone: ZONE },
    },
  };

  private etag(): string {
    this.version += 1;
    return `W/"${this.version}"`;
  }

  /** The member moves the day in Outlook. */
  move(day: string, hour: string): void {
    const at = (minute: string) => ({ dateTime: `${day}T${hour}:${minute}:00.0000000`, timeZone: "UTC" });
    this.exceptions.set(day, { type: "exception", start: at("00"), end: at("30"), "@odata.etag": this.etag() });
  }

  /** The starts of the live instances of December 2026, by their original day. */
  december(): string[] {
    return this.instances("2026-12-01", "2027-01-01").map(({ originalStart, start }) =>
      `${String(originalStart).slice(0, 10)} ${jsonObject.parse(start).dateTime as string}`.slice(0, 27),
    );
  }

  private instances(from: string, to: string): JsonObject[] {
    const found: JsonObject[] = [];
    const first = DateTime.fromISO("2026-12-02T09:00", { zone: ZONE });
    const { recurrence: _rule, ...shared } = this.master;
    for (let week = 0; week < 140; week += 1) {
      const local = first.plus({ weeks: week });
      const day = local.toFormat("yyyy-MM-dd");
      if (day < from || day >= to || this.deleted.includes(day)) continue;
      const utc = (time: DateTime) => time.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss");
      found.push({
        ...shared,
        id: `copy_${day}`,
        type: "occurrence",
        seriesMasterId: "copy",
        originalStart: `${utc(local)}Z`,
        start: { dateTime: utc(local), timeZone: "UTC" },
        end: { dateTime: utc(local.plus({ minutes: 30 })), timeZone: "UTC" },
        ...this.exceptions.get(day),
      });
    }
    return found;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.endsWith("/token")) {
      return Response.json({ access_token: "access", expires_in: 3600, token_type: "Bearer" });
    }
    const path = decodeURIComponent(url.pathname).replace("/v1.0/me", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? jsonObject.parse(JSON.parse(init.body)) : {};
    const ifMatch = new Headers(init?.headers).get("if-match");
    if (method === "GET" && path === "/calendars") {
      return Response.json({ value: [{ id: "work", name: "Calendar", canEdit: true }] });
    }
    if (method === "GET" && path === "/calendars/work/calendarView/delta") {
      const value = this.instances("2026-12-01", "2027-01-01");
      return Response.json({ value, "@odata.deltaLink": `${url.origin}${url.pathname}?$deltatoken=t${this.version}` });
    }
    if (method === "GET" && path === "/events/copy/instances") {
      const bound = (name: string) => (url.searchParams.get(name) ?? "").slice(0, 10);
      return Response.json({ value: this.instances(bound("startDateTime"), bound("endDateTime")) });
    }
    if (path === "/events/copy" && method === "GET") return Response.json(this.master);
    if (path === "/events/copy" && method === "PATCH") {
      if (ifMatch !== null && ifMatch !== this.master["@odata.etag"]) return Response.json({}, { status: 412 });
      this.master = { ...this.master, ...body, "@odata.etag": this.etag() };
      return Response.json(this.master);
    }
    const day = /^\/events\/copy_(\d{4}-\d{2}-\d{2})$/.exec(path)?.[1];
    if (day !== undefined) {
      const instance = this.instances(day, DateTime.fromISO(day).plus({ days: 1 }).toFormat("yyyy-MM-dd"))[0];
      if (instance === undefined) return Response.json({}, { status: 404 });
      if (method === "GET") return Response.json(instance);
      if (method === "DELETE") {
        this.deleted.push(day);
        this.exceptions.delete(day);
        this.master = { ...this.master, "@odata.etag": this.etag() };
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH") {
        this.exceptions.set(day, {
          ...this.exceptions.get(day),
          ...body,
          type: "exception",
          "@odata.etag": this.etag(),
        });
        return this.fetch(url.href);
      }
    }
    throw new Error(`The Graph stand-in has no answer to ${method} ${path}`);
  };
}

describe("a day trashed and restored in the space, whose source is then another member's calendar", () => {
  const appliedPass = async (tenantId: string, accountItemId: string) => {
    const result = await runInTenant(tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }));
    expect(result).toMatchObject({ kind: "applied" });
  };

  /** `a` shares the series from a CalDAV server; the day is trashed there and, unless `kept` says so, restored. */
  async function trashedDay(s: Series, { restored }: { restored: boolean }): Promise<string> {
    const dayId = await s.open(DAY);
    await s.trash(dayId);
    expect(await s.push(dayId)).toEqual({ kind: "sent", operation: "delete" });
    if (restored) {
      await s.restore(dayId);
      expect(await s.push(dayId)).toMatchObject({ kind: "sent" });
      expect(linesOf(s.day(DAY), "RECURRENCE-ID")).toHaveLength(1);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
    }
    expect((await s.properties(s.seriesId)).exceptionDates ?? []).toEqual(restored ? [] : [`${DAY}T09:00`]);
    expect(await shownOn(s, "space", DAY)).toEqual(restored ? [`${DAY} 09:00`] : []);
    return dayId;
  }

  const leave = (s: Series) => runAsSystem("test", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
  const source = async (s: Series) =>
    (await s.worlds.bindings(s.bound, s.seriesId))
      .filter(({ role, state }) => role === "sourceOfTruth" && state === "active")
      .map(({ who }) => who);

  it.each([
    { how: "day restored, own time in the copy before", restored: true, own: "before" },
    { how: "day restored, own time in the copy after", restored: true, own: "after" },
    { how: "day restored, plain in the copy", restored: true, own: "no" },
    { how: "CONTROL never trashed, own time before", restored: null, own: "before" },
    { how: "CONTROL never trashed, own time after", restored: null, own: "after" },
    { how: "CONTROL trashed, not restored: goes", restored: false, own: "no" },
  ])("Microsoft: $how, and the series is renamed", async ({ restored, own }) => {
    const graph = new GraphSeries();
    useCalendarHttpProviders(pool, graph);
    await withSeries("space", {}, async (s) => {
      const { b, owner } = s.bound;
      const dayId = restored === null ? await s.open(DAY) : await trashedDay(s, { restored });
      if (own === "before") graph.move(DAY, "13");
      const accountId = await syncHttpCalendarAccount(pool, b.tenantId, "graph");
      await leave(s);
      expect(await source(s)).toEqual(["b"]);
      await appliedPass(b.tenantId, accountId);
      if (own === "after") {
        graph.move(DAY, "13");
        await appliedPass(b.tenantId, accountId);
      }
      if (own === "after") expect(await shownOn(s, "space", DAY)).toEqual([`${DAY} 14:00`]);
      expect(graph.deleted).toEqual([]);

      await s.edit(s.seriesId, { name: "Planning" });
      const pushed = await runInTenant(s.bound.space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: s.seriesId }),
      );
      expect(pushed).toMatchObject({ kind: "sent" });
      expect(graph.master.subject).toBe("Planning");
      for (let round = 0; round < 3; round += 1) await appliedPass(b.tenantId, accountId);
      const day = await s.properties(dayId);
      const end = {
        deleted: graph.deleted,
        cancelled: day.cancelled === true,
        shown: (await s.worlds.timeline(s.bound, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom),
      };
      if (restored === false) expect(end.deleted).toEqual([DAY]);
      else expect(end).toEqual({ deleted: [], cancelled: false, shown: [own === "no" ? "09:00" : "14:00"] });
    });
  });

  it.each([
    { how: "restored", restored: true },
    { how: "CONTROL: never trashed", restored: null },
  ])(
    "any provider: the renamed series excludes the live day in the new source's calendar ($how)",
    async ({ restored }) => {
      await withSeries("space", {}, async (s) => {
        const { b } = s.bound;
        if (restored === null) await s.open(DAY);
        else await trashedDay(s, { restored });
        b.fake.putEvent("work", weekly("copy", {}, { icalUid: CALDAV_SERIES_ID }));
        await worlds.pass(b);
        await leave(s);
        expect(await source(s)).toEqual(["b"]);
        await worlds.pass(b);
        expect(b.fake.event("work", "copy").fields.exceptionDates ?? []).toEqual([]);

        await s.edit(s.seriesId, { name: "Planning" });
        expect(await worlds.push(s.bound, b, s.seriesId)).toMatchObject({ kind: "sent" });
        for (let round = 0; round < 2; round += 1) await worlds.pass(b);

        const { name, exceptionDates } = b.fake.event("work", "copy").fields;
        const end = {
          name,
          exceptionDates: exceptionDates ?? [],
          shown: await shownOn(s, "space", DAY),
        };
        expect(end).toMatchObject({ name: "Planning", shown: [`${DAY} 09:00`], exceptionDates: [] });
      });
    },
  );
});

// ---------------------------------------------------------------------------------------------------------------------
const PLACES: { place: SeriesPlace }[] = [{ place: "space" }, { place: "personal" }];
const WITH_THURSDAY = { recurrence: { kind: "weekdays", days: ["wed", "thu"] } };

describe("a cancelled day of a second rule", () => {
  const SECOND = "RRULE:FREQ=WEEKLY;BYDAY=FR";
  const EXCLUDED = "EXDATE;TZID=Europe/Prague:20261211T090000";

  it.each([
    ...PLACES.map((p) => ({ ...p, what: "another rule", patch: WITH_THURSDAY })),
    { place: "space" as const, what: "CONTROL: another place", patch: { place: "Room B" } },
  ])("CalDAV, $place: stays cancelled at the provider after $what is set here", async ({ place, patch }) => {
    await withSeries(place, { vevents: [[...WEEKLY, SECOND, EXCLUDED]] }, async (s) => {
      expect((await s.properties(s.seriesId)).exceptionDates).toEqual(["2026-12-11T09:00"]);
      await s.edit(s.seriesId, patch);
      await send(s, s.seriesId);
      const lines = linesOf(s.vevents()[0], "RRULE", "EXDATE");
      expect(lines).toContain(SECOND);
      expect(lines).toContain(EXCLUDED);
    });
  });

  it("Google: stays cancelled at the provider after another rule is set here", () => {
    const event = {
      id: "weekly",
      start: { dateTime: "2026-12-02T09:00:00+01:00", timeZone: ZONE },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE", SECOND, EXCLUDED],
    };
    const written = ["RRULE:FREQ=WEEKLY;BYDAY=WE,TH"];
    const lines = [...written, ...keptRecurrenceLines(event, written, event.start)];
    expect(lines).toContain(SECOND);
    expect(lines).toContain(EXCLUDED);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
const at = (day: string, time: string) => `TZID=Europe/Prague:${day.replaceAll("-", "")}T${time}`;

describe("a cancelled extra date on a day that the rule has too, and the series starts at another time", () => {
  const EXTRA = `RDATE;${at(DAY, "150000")}`;
  const EXCLUSION = `EXDATE;${at(DAY, "150000")}`;

  it.each(
    PLACES.flatMap((p) => [
      { ...p, cancelled: true, to: "10:00" },
      { ...p, cancelled: false, to: "10:00" },
      // The extra date's own time, so its entry would come to name the regular occurrence.
      { ...p, cancelled: true, to: "15:00" },
    ]),
  )(
    "$place: the regular occurrence of the day stays at $to, the extra date cancelled: $cancelled (false: CONTROL)",
    async ({ place, cancelled, to }) => {
      await withSeries(place, { vevents: [[...WEEKLY, EXTRA, ...(cancelled ? [EXCLUSION] : [])]] }, async (s) => {
        expect(await shownOn(s, place, DAY)).toEqual([`${DAY} 09:00`]);
        await s.edit(s.seriesId, { timeFrom: to, timeTo: plusHalf(to) });
        await send(s, s.seriesId);
        await s.pass();
        const end = {
          shown: await shownOn(s, place, DAY),
          regularExcluded: linesOf(s.vevents()[0], "EXDATE").some((line) => line.includes(`20261209T${wall(to)}`)),
        };
        expect(end).toMatchObject({ shown: [`${DAY} ${to}`], regularExcluded: false });
      });
    },
  );
});

describe("the resource itself", () => {
  const FLOATING = ["SUMMARY:Weekly", "DTSTART:20261202T090000", "DTEND:20261202T093000", "RRULE:FREQ=WEEKLY;BYDAY=WE"];
  const fieldsOf = (text: string): RemoteEventFields => {
    const event = parseCalendarResource(text, { href: "https://x.test/a.ics", etag: null })?.events[0];
    if (event === undefined) throw new Error("the resource cannot be read");
    return event.fields;
  };
  const write = (text: string, change: Partial<RemoteEventFields>): string =>
    updateResource(text, { ...fieldsOf(text), ...change }).text;
  const schedule = (text: string) => linesOf(veventsOf(text)[0], "DTSTART", "RRULE", "RDATE", "EXDATE");
  /** A later start as the app gives it: the exclusions at the series' own start move with it, any other stays. */
  const later = (text: string, time: string): string => {
    const { exceptionDates, timeFrom } = fieldsOf(text);
    return write(text, {
      timeFrom: time,
      timeTo: null,
      timeZone: "Europe/Prague",
      exceptionDates: exceptionDates === null ? null : exclusionsAt(exceptionDates, timeFrom, time, "Europe/Prague"),
    });
  };

  it("a cancelled extra date named only through the zone of the tenant does not come back", () => {
    const text = calendarResource("u", [...FLOATING, "EXDATE:20261212T150000", "RDATE:20261212T140000Z"]);
    const moved = later(text, "10:00");
    expect(linesOf(veventsOf(moved)[0], "RDATE", "EXDATE")).toEqual([
      "RDATE:20261212T140000Z",
      "EXDATE;TZID=Europe/Prague:20261212T150000",
    ]);
  });

  it("a change to whole days and back keeps a live timed extra date", () => {
    const extra = `RDATE;${at("2026-12-12", "150000")}`;
    const text = calendarResource("u", [...WEEKLY, extra, `EXDATE;${at(DAY, "090000")}`]);
    const whole = write(text, { timeFrom: null, timeTo: null, timeZone: null, exceptionDates: [DAY] });
    const back = write(whole, { timeFrom: "09:00", timeTo: "09:30", timeZone: ZONE, exceptionDates: [`${DAY}T09:00`] });
    expect(schedule(back)).toContain(extra);
  });
});

describe("neighbouring cases of named starts", () => {
  const EXTRA = `RDATE;${at(DAY, "150000")}`;
  const EXTRA_OFF = `EXDATE;${at(DAY, "150000")}`;

  it.each(
    PLACES.flatMap((p) => [
      { ...p, ownRule: true },
      { ...p, ownRule: false },
    ]),
  )(
    "$place: the member cancels an extra date on a rule day, the rule was set here: $ownRule (false: CONTROL)",
    async ({ place, ownRule }) => {
      await withSeries(place, { vevents: [[...WEEKLY, EXTRA]] }, async (s) => {
        const itemId = await s.open(DAY);
        if (ownRule) {
          await s.edit(s.seriesId, WITH_THURSDAY);
          await send(s, s.seriesId);
          await s.pass();
        }
        const lines = (s.vevents()[0] ?? []).filter((line) => !/^(UID|DTSTAMP)/.test(line));
        s.put([...lines, EXTRA_OFF]);
        await s.pass();
        const end = {
          shown: await shownOn(s, place, DAY),
          item: (await s.properties(itemId)).cancelled === true,
        };
        expect(end).toMatchObject({ shown: [`${DAY} 09:00`], item: false });
      });
    },
  );

  it.each(
    PLACES.flatMap((p) => [
      { ...p, off: true },
      { ...p, off: false },
    ]),
  )(
    "$place: a new start time that waits meets a provider's change, the extra date cancelled: $off (false: CONTROL)",
    async ({ place, off }) => {
      await withSeries(place, { vevents: [[...WEEKLY, EXTRA]] }, async (s) => {
        await s.edit(s.seriesId, { timeFrom: "10:00", timeTo: "10:30" });
        s.put([...WEEKLY, EXTRA, `EXDATE;${at("2026-12-16", "090000")}`, ...(off ? [EXTRA_OFF] : [])]);
        await send(s, s.seriesId);
        await s.pass();
        const end = {
          shown: await shownOn(s, place, DAY),
          other: await shownOn(s, place, "2026-12-16"),
        };
        expect(end).toMatchObject({ shown: [`${DAY} 10:00`], other: [] });
      });
    },
  );

  it.each([
    { what: "an extra date at 15:00", start: "15:00", shown: ["09:00"], list: [`${DAY}T15:00`] },
    { what: "an entry at 9:00, where the space's series starts", start: "09:00", shown: ["09:00"], list: null },
    { what: "CONTROL: its own occurrence at 10:00", start: "10:00", shown: [], list: [`${DAY}T09:00`] },
  ])("a member whose copy starts at 10:00 takes off $what", async ({ start, shown, list }) => {
    const world = await worlds.newWorld();
    const { a, b, owner } = world;
    const own = { icalUid: CALDAV_SERIES_ID };
    const seriesId = await worlds.attachRemote(world, b, weekly("weekly", {}, own));
    const times = { timeFrom: "10:00", timeTo: "10:30" };
    a.fake.putEvent("work", weekly("copy", times, own));
    await worlds.pass(a);
    await worlds.writeThrough(world, b, true);
    a.fake.putEvent("work", weekly("copy", { ...times, exceptionDates: [`${DAY}T${start}`] }, own));
    await worlds.pass(a);
    const end = (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom);
    expect(end).toEqual(shown);
    expect((await worlds.stored(seriesId)).properties.exceptionDates ?? null).toEqual(list);
  });

  it("the source moves to another calendar, the time changed here and there: the extra date keeps its start", async () => {
    const world = await worlds.newWorld();
    const { a, b, owner } = world;
    const own = { icalUid: CALDAV_SERIES_ID };
    await worlds.writeThrough(world, a, true);
    await worlds.writeThrough(world, b, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
    // Another member's calendar changes the time in the space, which queues no push.
    b.fake.putEvent("work", weekly("copy-b", {}, own));
    await worlds.pass(b);
    b.fake.putEvent("work", weekly("copy-b", { timeFrom: "14:00", timeTo: "14:30" }, own));
    await worlds.pass(b);
    expect((await worlds.stored(seriesId)).properties.timeFrom).toBe("14:00");

    const moved = { timeFrom: "11:00", timeTo: "11:30", exceptionDates: [`${DAY}T15:00`] };
    a.fake.putEvent("other", weekly("copy", moved, own));
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);

    const end = {
      shown: (await worlds.timeline(world, owner, DAY, DAY)).map(({ timeFrom }) => timeFrom),
      list: (await worlds.stored(seriesId)).properties.exceptionDates,
    };
    expect(end).toEqual({ shown: ["14:00"], list: [`${DAY}T15:00`] });
  });

  it.each(PLACES)(
    "$place: the provider gives the series another zone while a change waits: its list stands as it reads",
    async ({ place }) => {
      await withSeries(place, { vevents: [[...WEEKLY, `EXDATE;${at(DAY, "090000")}`]] }, async (s) => {
        await s.edit(s.seriesId, { name: "Planning" });
        const london = (time: string) => `TZID=Europe/London:${time}`;
        s.put([
          "SUMMARY:Weekly",
          `DTSTART;${london("20261202T080000")}`,
          `DTEND;${london("20261202T083000")}`,
          "RRULE:FREQ=WEEKLY;BYDAY=WE",
          `RDATE;${london("20261216T140000")}`,
          `EXDATE;${london("20261209T080000")}`,
          `EXDATE;${london("20261216T140000")}`,
          "LOCATION:Room A",
        ]);
        await send(s, s.seriesId);
        await s.pass();
        const end = {
          list: (await s.properties(s.seriesId)).exceptionDates,
          excluded: (await shownOn(s, place, DAY)).length,
          regular: (await shownOn(s, place, "2026-12-16")).length,
        };
        expect(end).toEqual({ list: [`${DAY}T08:00`, "2026-12-16T14:00"], excluded: 0, regular: 1 });
      });
    },
  );

  it.each(PLACES)(
    "$place: the entry of the day a clock change skips the series' time hides it under a rule set here",
    async ({ place }) => {
      const vevent = [
        "SUMMARY:Weekly",
        "DTSTART;TZID=Europe/Prague:20270321T023000",
        "DTEND;TZID=Europe/Prague:20270321T030000",
        "RRULE:FREQ=WEEKLY;BYDAY=SU",
      ];
      await withSeries(place, { vevents: [vevent] }, async (s) => {
        await s.edit(s.seriesId, { recurrence: { kind: "weekdays", days: ["sun", "mon"] } });
        await send(s, s.seriesId);
        await s.pass();
        // The provider names the skipped day by the time the clocks show instead.
        const lines = (s.vevents()[0] ?? []).filter((line) => !/^(UID|DTSTAMP)/.test(line));
        s.put([...lines, `EXDATE;${at("2027-03-28", "033000")}`]);
        await s.pass();
        expect((await s.properties(s.seriesId)).exceptionDates).toEqual(["2027-03-28T03:30"]);
        const end = {
          skipped: (await shownOn(s, place, "2027-03-28")).length,
          next: (await shownOn(s, place, "2027-04-04")).length,
        };
        expect(end).toEqual({ skipped: 0, next: 1 });
      });
    },
  );

  it("a series whose details are hidden moves to 10:00: the exclusion of its extra date stays at 15:00", () => {
    const fieldsAt = (timeFrom: string) => weekly("x", { timeFrom, timeTo: null }).fields;
    const known = { ...fieldsAt("09:00"), exceptionDates: [`${DAY}T15:00`, "2026-12-16T09:00"] };
    const answered = { ...fieldsAt("10:00"), recurrenceRule: null, exceptionDates: null };
    const { exceptionDates } = withKnownFields(answered, known);
    expect(exceptionDates).toEqual([`${DAY}T15:00`, "2026-12-16T10:00"]);
  });

  it.each(PLACES)("$place: a series with a cancelled extra date becomes a series of whole days", async ({ place }) => {
    await withSeries(place, { vevents: [[...WEEKLY, EXTRA, EXTRA_OFF]] }, async (s) => {
      await s.edit(s.seriesId, { timeFrom: null, timeTo: null });
      await send(s, s.seriesId);
      await s.pass();
      const end = {
        shown: (await shownOn(s, place, DAY)).length,
      };
      expect(end.shown).toBe(1);
    });
  });

  it("the push that renames the series meets a change of the new source's member: the restored day stays", async () => {
    await withSeries("space", {}, async (s) => {
      const { b } = s.bound;
      const dayId = await s.open(DAY);
      await s.trash(dayId);
      await s.push(dayId);
      await s.restore(dayId);
      await s.push(dayId);
      b.fake.putEvent("work", weekly("copy", {}, { icalUid: CALDAV_SERIES_ID }));
      await worlds.pass(b);
      await runAsSystem("test", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
      await worlds.pass(b);
      await s.edit(s.seriesId, { name: "Planning" });
      b.fake.putEvent("work", weekly("copy", { place: "Room Z" }, { icalUid: CALDAV_SERIES_ID }));
      expect(await worlds.push(s.bound, b, s.seriesId)).toMatchObject({ kind: "merged" });
      const { name, place, exceptionDates } = b.fake.event("work", "copy").fields;
      expect({ name, place, exceptionDates: exceptionDates ?? [] }).toEqual({
        name: "Planning",
        place: "Room Z",
        exceptionDates: [],
      });
    });
  });

  it.each([{ first: "series" }, { first: "day" }])(
    "Microsoft: a day trashed under the former source and restored under the new one, the $first pushed first",
    async ({ first }) => {
      const graph = new GraphSeries();
      useCalendarHttpProviders(pool, graph);
      await withSeries("space", {}, async (s) => {
        const { b } = s.bound;
        const dayId = await s.open(DAY);
        await s.trash(dayId);
        await s.push(dayId);
        const accountId = await syncHttpCalendarAccount(pool, b.tenantId, "graph");
        await runAsSystem("test", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
        const pass = () =>
          runInTenant(b.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId: accountId }));
        const push = (id: string) =>
          runInTenant(s.bound.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: id }));
        await pass();
        await s.restore(dayId);
        await s.edit(s.seriesId, { name: "Planning" });
        const order = first === "series" ? [s.seriesId, dayId] : [dayId, s.seriesId];
        for (const id of order) expect(await push(id)).toMatchObject({ kind: "sent" });
        expect(graph.master.subject).toBe("Planning");
        await pass();
        const end = {
          deleted: graph.deleted,
          cancelled: (await s.properties(dayId)).cancelled === true,
        };
        expect(end).toMatchObject({ deleted: [], cancelled: false });
      });
    },
  );

  it.each([
    {
      what: "wed, thu at 10:00",
      patch: { ...WITH_THURSDAY, timeFrom: "10:00", timeTo: "10:30" },
      kept: ["EXDATE;TZID=Europe/Prague:20261211T090000,20261211T100000"],
    },
    {
      what: "wed, thu as whole days",
      patch: { ...WITH_THURSDAY, timeFrom: null, timeTo: null },
      kept: ["EXDATE;VALUE=DATE:20261211"],
    },
    {
      what: "CONTROL: fri, which has the day itself",
      patch: { recurrence: { kind: "weekdays", days: ["wed", "fri"] } },
      kept: [],
    },
  ])("a cancelled day of a second rule, another first rule: $what", async ({ patch, kept }) => {
    const vevent = [...WEEKLY, "RRULE:FREQ=WEEKLY;BYDAY=FR", `EXDATE;${at("2026-12-11", "090000")}`];
    await withSeries("space", { vevents: [vevent] }, async (s) => {
      await s.edit(s.seriesId, patch);
      await send(s, s.seriesId);
      const lines = linesOf(s.vevents()[0], "DTSTART", "RRULE", "EXDATE");
      expect(lines.filter((line) => line.startsWith("EXDATE"))).toEqual(kept);
    });
  });

  it.each([{ restored: true }, { restored: false }])(
    "the new source's member sets their own version of the day back, the day restored before: $restored (false: CONTROL)",
    async ({ restored }) => {
      await withSeries("space", {}, async (s) => {
        const { b } = s.bound;
        const dayId = await s.open(DAY);
        if (restored) {
          await s.trash(dayId);
          await s.push(dayId);
          await s.restore(dayId);
          await s.push(dayId);
        }
        b.fake.putEvent("work", weekly("copy", {}, { icalUid: CALDAV_SERIES_ID }));
        await worlds.pass(b);
        await runAsSystem("test", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
        await worlds.pass(b);
        b.fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "14:00", timeTo: "14:30" }));
        await worlds.pass(b);
        expect(await shownOn(s, "space", DAY)).toEqual([`${DAY} 14:00`]);
        b.fake.deleteEvent("work", exceptionOf("copy", DAY).remoteId);
        await worlds.pass(b);
        const end = {
          cancelled: (await s.properties(dayId)).cancelled === true,
          shown: await shownOn(s, "space", DAY),
          list: (await s.properties(s.seriesId)).exceptionDates ?? null,
          provider: b.fake.event("work", "copy").fields.exceptionDates,
        };
        expect(end).toEqual({ cancelled: false, shown: [`${DAY} 09:00`], list: null, provider: null });
      });
    },
  );
});

const wall = (time: string) => time.replace(":", "") + "00";
const plusHalf = (time: string) => `${time.slice(0, 3)}30`;
async function calDavCopy() {
  const world = await worlds.newWorld();
  const { a, owner } = world;
  const own = { icalUid: CALDAV_SERIES_ID };
  await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
  const itemId = (await worlds.openOccurrence(world, owner, seriesId, DAY)).item.id;
  const provider = await startCalDavSeries();
  const { adapters } = provider;
  const accountId = await syncAccountCalendars(pool, a.tenantId, a.userId, { registry: () => adapters });
  const pass = async () => {
    const result = await runInTenant(a.tenantId, () =>
      handleCalendarAccountSyncTask(pool, { accountItemId: accountId }, { adapters }),
    );
    expect(result).toMatchObject({ kind: "applied" });
  };
  return {
    ...provider,
    world,
    seriesId,
    itemId,
    pass,
    push: (eventItemId: string) =>
      runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }, { adapters })),
    edit: (id: string, properties: Record<string, unknown>) => worlds.edit(world, owner, id, properties),
    takeOver: async () => {
      a.fake.removeCalendar("work");
      await worlds.pass(a);
    },
    shown: async () =>
      (await worlds.timeline(world, owner, DAY, DAY)).map(
        ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
      ),
    /** The overrides in the resource: original start and lines. */
    overrides: () => provider.vevents().filter((lines) => lines.some((line) => line.startsWith("RECURRENCE-ID"))),
  };
}

const seriesAt = (time: string, name = "Weekly") => [
  `SUMMARY:${name}`,
  `DTSTART;TZID=Europe/Prague:20261202T${wall(time)}`,
  `DTEND;TZID=Europe/Prague:20261202T${wall(plusHalf(time))}`,
  "RRULE:FREQ=WEEKLY;BYDAY=WE",
  "LOCATION:Room A",
];
const dayAt = (start: string, time: string, name: string, ...more: string[]) => [
  `SUMMARY:${name}`,
  `RECURRENCE-ID;TZID=Europe/Prague:20261209T${wall(start)}`,
  `DTSTART;TZID=Europe/Prague:20261209T${wall(time)}`,
  `DTEND;TZID=Europe/Prague:20261209T${wall(plusHalf(time))}`,
  "LOCATION:Room A",
  ...more,
];

it.each([
  { kind: "CONTROL", start: "09:00" },
  { kind: "LOSS", start: "10:00" },
])("$kind: one exception of the day in a CalDAV calendar whose series starts at $start by now", async ({ start }) => {
  const c = await calDavCopy();
  try {
    if (start !== "09:00") {
      c.put(seriesAt(start));
      await c.pass();
    }
    const alarm = ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Weekly", "TRIGGER:-PT25M", "END:VALARM"];
    c.put(seriesAt(start), dayAt(start, start, "Weekly", ...alarm));
    await c.pass();
    await c.takeOver();
    await c.pass();
    await c.edit(c.itemId, { name: "Retro" });
    expect(await c.push(c.itemId)).toMatchObject({ kind: "sent" });
    await c.pass();
    await c.pass();
    const overrides = c
      .overrides()
      .map((lines) => lines.filter((line) => /^(SUMMARY|RECURRENCE-ID|DTSTART|TRIGGER)/.test(line)));

    expect(overrides).toHaveLength(1);
    expect(overrides[0]).toContain("SUMMARY:Retro");
    expect(await c.shown()).toEqual([`${start} Retro`]);
  } finally {
    await c.close();
  }
});

describe("a trashed extra date on a day whose regular occurrence has a live item", () => {
  const exception = (name: string, start: string, from: string, to: string): string[] => [
    `SUMMARY:${name}`,
    `RECURRENCE-ID;${at(DAY, start)}`,
    `DTSTART;${at(DAY, from)}`,
    `DTEND;${at(DAY, to)}`,
  ];
  const VEVENTS = {
    vevents: [
      [...WEEKLY, `RDATE;${at(DAY, "150000")}`],
      exception("Nine", "090000", "090000", "093000"),
      exception("Extra", "150000", "160000", "163000"),
    ],
  };
  const EXCLUDED = [`EXDATE;${at(DAY, "150000")}`];

  const extraItem = async (tenantId: string): Promise<string> => {
    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties->>'recurrenceId' = $2",
      [tenantId, `${DAY}T15:00`],
    );
    return z.object({ id: z.uuid() }).parse(rows[0]).id;
  };

  it("its purge lists 15:00 and leaves 9:00 in the space and the calendar", async () => {
    await withSeries("space", VEVENTS, async (s) => {
      const { space } = s.bound;
      const extraId = await extraItem(space);
      await s.trash(extraId);
      await runInTenant(space, () =>
        createChokePoint(pool).purgeExpiredTrashSubtree(extraId, new Date("2100-01-01T00:00:00Z")),
      );
      expect((await s.properties(s.seriesId)).exceptionDates).toEqual([`${DAY}T15:00`]);

      await s.edit(s.seriesId, { name: "Standup" });
      await send(s, s.seriesId);
      await s.pass();

      expect(await shownOn(s, "space", DAY)).toEqual([`${DAY} 09:00`]);
      expect(linesOf(s.vevents()[0], "EXDATE")).toEqual(EXCLUDED);
    });
  });

  it("the attach of its series lists 15:00 and leaves 9:00 in the space and the calendar", async () => {
    await withSeries("personal", VEVENTS, async (s) => {
      const { bound, worlds: attached } = s;
      const { a, b, space } = bound;
      await s.trash(await extraItem(a.tenantId));

      await attached.writeThrough(bound, a, true);
      const seriesId = await attached.attach(bound, a, s.seriesId);
      expect((await attached.stored(seriesId)).properties.exceptionDates).toEqual([`${DAY}T15:00`]);

      await attached.edit(bound, b, seriesId, { name: "Standup" });
      await runInTenant(space, () =>
        handleCalendarBoundEventPushTask(pool, { eventItemId: seriesId }, { adapters: s.adapters }),
      );
      await s.pass();

      const shown = await attached.timeline(bound, bound.owner, DAY, DAY);
      expect(shown.map(({ timeFrom }) => timeFrom)).toEqual(["09:00"]);
      expect(linesOf(s.vevents()[0], "EXDATE")).toEqual(EXCLUDED);
    });
  });
});

describe("a trashed exception of the provider's, and the series then starts at another time", () => {
  const VEVENTS = {
    vevents: [
      WEEKLY,
      [
        "SUMMARY:Moved",
        `RECURRENCE-ID;${at(DAY, "090000")}`,
        `DTSTART;${at(DAY, "140000")}`,
        `DTEND;${at(DAY, "143000")}`,
      ],
    ],
  };
  const tenantOf = (s: Series, place: SeriesPlace): string => (place === "space" ? s.bound.space : s.bound.a.tenantId);
  const exception = async (tenantId: string): Promise<string> => {
    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties->>'recurrenceId' = $2",
      [tenantId, `${DAY}T09:00`],
    );
    return z.object({ id: z.uuid() }).parse(rows[0]).id;
  };
  const trashedAndMoved = async (s: Series, place: SeriesPlace): Promise<string> => {
    const itemId = await exception(tenantOf(s, place));
    await s.trash(itemId);
    await s.edit(s.seriesId, { timeFrom: "10:00", timeTo: "10:30" });
    return itemId;
  };

  it.each(PLACES)("$place: its purge keeps the day off the series", async ({ place }) => {
    await withSeries(place, VEVENTS, async (s) => {
      const itemId = await trashedAndMoved(s, place);
      await runInTenant(tenantOf(s, place), () =>
        createChokePoint(pool).purgeExpiredTrashSubtree(itemId, new Date("2100-01-01T00:00:00Z")),
      );

      expect((await s.properties(s.seriesId)).exceptionDates).toEqual([`${DAY}T10:00`]);
      expect(await shownOn(s, place, DAY)).toEqual([]);
    });
  });

  it.each(PLACES)("$place: its restore puts the day back at the series' new start", async ({ place }) => {
    await withSeries(place, VEVENTS, async (s) => {
      const itemId = await trashedAndMoved(s, place);
      await s.restore(itemId);

      expect((await s.properties(s.seriesId)).exceptionDates ?? []).toEqual([]);
      expect((await s.properties(itemId)).occurrenceDate).toBe(DAY);
    });
  });
});

describe("a provider's exception that a pass had trashed, restored in a personal calendar", () => {
  it("is sent, though it has only what its series gives the day", async () => {
    const same = [
      "SUMMARY:Weekly",
      "LOCATION:Room A",
      `RECURRENCE-ID;${at(DAY, "090000")}`,
      `DTSTART;${at(DAY, "090000")}`,
      `DTEND;${at(DAY, "093000")}`,
    ];
    await withSeries("personal", { vevents: [WEEKLY, same] }, async (s) => {
      const { rows } = await admin.query(
        "SELECT id FROM items WHERE tenant_id = $1 AND properties->>'recurrenceId' = $2",
        [s.bound.a.tenantId, `${DAY}T09:00`],
      );
      const itemId = z.object({ id: z.uuid() }).parse(rows[0]).id;
      s.put([...WEEKLY, `EXDATE;${at(DAY, "090000")}`]);
      await s.pass();

      await s.restore(itemId);
      await send(s, itemId);

      expect(s.day(DAY)).toBeDefined();
    });
  });
});
