import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { claimCalendarSyncPass, getCalendarSyncPassClaim } from "../calendar/sync/calendarSyncStore.js";
import { withTransaction } from "../db/pool.js";
import {
  calendarResource,
  linesOf,
  movedDay,
  syncedCalDavSeries,
  WEEKLY,
  type SeriesPlace,
} from "../testSupport/calDavSeries.js";
import { backendPid, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A pass that ended after it stored a CalDAV series and before it stored a day the member had changed at the provider,
// and a day no pass can store: neither is ever written over, in a space and in a personal calendar.

pinServerDay("2026-12-01");

const DAY = "2026-12-09";
const AGENDA = [...WEEKLY, "DESCRIPTION:Agenda"];
/** The member's move of the day in their calendar app, with a text. */
const DENTIST = movedDay(DAY, "DESCRIPTION:Dentist");
/** The day moved into the hour that the clocks repeat, from 2:30 to 2:10: an Event rule refuses an end before the start. */
const REFUSED = [
  "SUMMARY:Weekly",
  "RECURRENCE-ID;TZID=Europe/Prague:20261209T090000",
  "DTSTART:20271031T003000Z",
  "DTEND:20271031T011000Z",
  "LOCATION:Room A",
  "DESCRIPTION:Dentist",
];
const LUNCH = calendarResource("lunch-uid", [
  "SUMMARY:Lunch",
  "DTSTART;TZID=Europe/Prague:20261210T120000",
  "DTEND;TZID=Europe/Prague:20261210T130000",
]);

type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;

let admin: Pool;
let pool: Pool;
let series: Series | null = null;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  await admin.query(
    `CREATE FUNCTION test_stop() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'the worker stopped'; END $$`,
  );
});

afterEach(async () => {
  await series?.close();
  series = null;
});

afterAll(async () => {
  await admin.query("DROP FUNCTION test_stop()");
  await pool.end();
});

async function synced(place: SeriesPlace, options: Parameters<typeof syncedCalDavSeries>[3] = {}): Promise<Series> {
  series = await syncedCalDavSeries(admin, pool, place, options);
  return series;
}

const claimOf = (s: Series) =>
  runInTenant(s.bound.a.tenantId, () =>
    withTransaction(pool, (client) => getCalendarSyncPassClaim(client, s.accountId)),
  );

/** What is left of a pass that stopped after it stored everything but its end. */
const claim = (s: Series) =>
  runInTenant(s.bound.a.tenantId, () =>
    withTransaction(pool, (client) => claimCalendarSyncPass(client, s.accountId, randomUUID())),
  );

/** The writes a worker can be stopped at: that of the moved day's item, and that of the stored version of a day. */
const STOPS = {
  movedDay: [
    `CREATE TRIGGER test_stop BEFORE INSERT OR UPDATE ON items FOR EACH ROW
       WHEN (NEW.properties->>'timeFrom' = '15:00') EXECUTE FUNCTION test_stop()`,
    "DROP TRIGGER test_stop ON items",
  ],
  boundDayVersion: [
    `CREATE TRIGGER test_stop BEFORE INSERT ON bound_event_remote_state FOR EACH ROW
       WHEN (NEW.remote_id LIKE '[%') EXECUTE FUNCTION test_stop()`,
    "DROP TRIGGER test_stop ON bound_event_remote_state",
  ],
  personalDayVersion: [
    `CREATE TRIGGER test_stop BEFORE INSERT ON event_remote_state FOR EACH ROW
       WHEN (NEW.remote_id LIKE '[%') EXECUTE FUNCTION test_stop()`,
    "DROP TRIGGER test_stop ON event_remote_state",
  ],
} as const;

async function expectStopAt(write: keyof typeof STOPS, act: () => Promise<unknown>): Promise<void> {
  const [create, drop] = STOPS[write];
  await admin.query(create);
  try {
    await expect(act()).rejects.toThrow("the worker stopped");
  } finally {
    await admin.query(drop);
  }
}

/** A pass that stores everything before the moved day, each Event in a batch of its own, and fails there. */
const stoppedPass = (s: Series) => expectStopAt("movedDay", () => s.pass({ batchEvents: 1 }));

/** The member's change of the day and of the series, and a pass that stops between the two. */
async function changedAndStopped(s: Series): Promise<void> {
  s.put(AGENDA, DENTIST);
  await stoppedPass(s);
  expect(await s.state(s.seriesId)).toMatchObject({
    etag: s.etag(),
    base_snapshot: { fields: { description: "Agenda" } },
  });
  expect(await claimOf(s)).not.toBeNull();
}

const heldDay = (s: Series) => linesOf(s.day(DAY), "DTSTART", "DESCRIPTION", "LOCATION").sort();
const dayWith = (place: string) => [
  "DESCRIPTION:Dentist",
  "DTSTART;TZID=Europe/Prague:20261209T150000",
  `LOCATION:${place}`,
];

/** The names of the resources whose content the calls of `act` ask the server for. */
async function askedFor(s: Series, act: () => Promise<unknown>): Promise<string[]> {
  const before = s.server.requests.length;
  await act();
  return s.server.requests
    .slice(before)
    .flatMap(({ method, path, hrefs }) => (method === "GET" ? [path] : hrefs))
    .map((href) => href.split("/").at(-1) ?? "")
    .sort();
}

const CASES = (["space", "personal"] as const).flatMap((place) =>
  [true, false].map((syncToken) => ({ place, syncToken })),
);

describe.each(CASES)("after a pass that stopped before the day ($place, sync token $syncToken)", (options) => {
  const { place, syncToken } = options;

  it("the next pass brings the day, and the one after it reads nothing again", async () => {
    const s = await synced(place, { syncToken });
    const dayId = await s.open(DAY);
    await changedAndStopped(s);

    expect(await s.pass()).toMatchObject({ kind: "applied" });

    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", timeTo: "15:30", description: "Dentist" });
    expect(await claimOf(s)).toBeNull();
    expect(await askedFor(s, () => s.pass())).toEqual([]);
  });

  it("the next pass brings a day never stored and one stored in an older version, after a push of a third", async () => {
    const olderDay = "2026-12-23";
    const newer = movedDay(olderDay, "DESCRIPTION:Dentist");
    const older = newer.map((line) => line.replace("T15", "T14"));
    const s = await synced(place, { ...options, vevents: [WEEKLY, older] });
    const [neverStoredId, olderId, pushedId] = [
      await s.open(DAY),
      await s.open(olderDay),
      await s.open("2026-12-16"),
    ] as const;
    expect(await s.properties(olderId)).toMatchObject({ timeFrom: "14:00" });
    const { etag } = await s.state(olderId);
    s.put(AGENDA, DENTIST, newer);
    await stoppedPass(s);
    expect((await s.state(s.seriesId)).etag).toBe(s.etag());
    await s.edit(pushedId, { place: "Room B" });
    expect(await s.push(pushedId)).toMatchObject({ kind: "sent" });
    expect((await s.state(olderId)).etag).toBe(etag);

    expect(await s.pass()).toMatchObject({ kind: "applied" });

    const dentist = { timeFrom: "15:00", description: "Dentist" };
    expect(await s.properties(neverStoredId)).toMatchObject(dentist);
    expect(await s.properties(olderId)).toMatchObject(dentist);
    expect(await s.properties(pushedId)).toMatchObject({ place: "Room B" });
  });

  it.each([{ passFirst: false }, { passFirst: true }])(
    "a change of the day is merged with the member's (a pass before the change: $passFirst)",
    async ({ passFirst }) => {
      const s = await synced(place, { syncToken });
      const dayId = await s.open(DAY);
      await changedAndStopped(s);
      if (passFirst) expect(await s.pass()).toMatchObject({ kind: "applied" });
      await s.edit(dayId, { place: "Room B" });

      if (!passFirst) {
        expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
        expect(heldDay(s)).toEqual(dayWith("Room A"));
        expect(await s.pass()).toMatchObject({ kind: "applied" });
      }
      expect(await s.push(dayId)).toMatchObject({ kind: passFirst ? "sent" : "merged" });

      const both = { timeFrom: "15:00", timeTo: "15:30", description: "Dentist", place: "Room B" };
      expect(heldDay(s)).toEqual(dayWith("Room B"));
      expect(await s.properties(dayId)).toMatchObject(both);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(await s.properties(dayId)).toMatchObject(both);
      expect(await s.told()).toBe(0);
    },
  );

  it("a field both changed takes the member's value, which is told once", async () => {
    const s = await synced(place, { syncToken });
    const dayId = await s.open(DAY);
    await changedAndStopped(s);
    await s.edit(dayId, { timeFrom: "11:00", timeTo: "11:30", place: "Room B" });

    expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.push(dayId)).toMatchObject({ kind: "merged" });

    expect(heldDay(s)).toEqual(dayWith("Room B"));
    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", timeTo: "15:30", place: "Room B" });
    expect(await s.told()).toBe(1);
  });

  it("a second stop keeps the claim, and the pass after it brings the day", async () => {
    const s = await synced(place, { syncToken });
    const dayId = await s.open(DAY);
    await changedAndStopped(s);

    await stoppedPass(s);

    expect(await claimOf(s)).not.toBeNull();
    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "09:00" });
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", description: "Dentist" });
  });

  it("a day cancelled and restored here is not written over the member's", async () => {
    const s = await synced(place, { syncToken });
    const dayId = await s.open(DAY);
    await changedAndStopped(s);
    await s.trash(dayId);
    // The member's tenant has stored the exception, so the trash waits for the next pass, as it does after a whole one.
    expect(await s.push(dayId)).toEqual(
      place === "space" ? { kind: "waiting", code: "seriesChanged" } : { kind: "sent", operation: "delete" },
    );
    await s.restore(dayId);

    expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });

    expect(heldDay(s)).toEqual(dayWith("Room A"));
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.push(dayId)).toMatchObject({ kind: place === "space" ? "sent" : "merged" });
    expect(heldDay(s)).toEqual(dayWith("Room A"));
    expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", description: "Dentist" });
  });
});

describe.each([
  ...CASES.map((options) => ({ ...options, etags: true })),
  { place: "space", syncToken: false, etags: false },
  { place: "personal", syncToken: false, etags: false },
] as const)(
  "a push that ended after its write reached the provider ($place, sync token $syncToken, ETags $etags)",
  (options) => {
    const { place } = options;

    it("finds that write again", async () => {
      const s = await synced(place, options);
      const dayId = await s.open(DAY);
      await s.edit(dayId, { place: "Room B" });
      await expectStopAt(place === "space" ? "boundDayVersion" : "personalDayVersion", () => s.push(dayId));
      const written = s.day(DAY);
      expect(linesOf(written, "LOCATION")).toEqual(["LOCATION:Room B"]);

      expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
      expect(s.day(DAY)).toEqual(written);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(await s.push(dayId)).toEqual({ kind: "merged", overwritten: [] });

      expect(s.vevents()).toHaveLength(2);
      expect(linesOf(s.day(DAY), "LOCATION")).toEqual(["LOCATION:Room B"]);
      expect((await s.worlds.occurrencesOf(s.seriesId)).map(({ id }) => id)).toEqual([dayId]);
      expect((await s.state(dayId)).base_snapshot).toMatchObject({ fields: { place: "Room B" } });
      expect(await s.told()).toBe(0);
    });
  },
);

describe.each([{ place: "space" }, { place: "personal" }] as const)(
  "a CalDAV server without a sync token ($place)",
  ({ place }) => {
    /** The series and a single event in resources of their own, as a finished pass stored them. */
    async function twoResources(): Promise<Series> {
      const s = await synced(place, { syncToken: false });
      s.server.putResource("work", "lunch.ics", LUNCH);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      return s;
    }

    it("is asked after a finished pass only for what changed", async () => {
      const s = await twoResources();
      s.server.putResource("work", "lunch.ics", LUNCH);

      expect(await askedFor(s, () => s.pass())).toEqual(["lunch.ics"]);
    });

    it("is asked for everything after an unfinished one, which writes no event and tells nobody", async () => {
      const s = await twoResources();
      const { tenantId } = s.bound.a;
      const stored = async () => {
        const { rows } = await admin.query<{ items: string; notifications: string }>(
          `SELECT (SELECT string_agg(id || ':' || version, ',' ORDER BY id) FROM items WHERE tenant_id = ANY($1)) AS items,
                (SELECT count(*) FROM notifications WHERE tenant_id = ANY($1)) AS notifications`,
          [[tenantId, s.bound.b.tenantId, s.bound.space]],
        );
        return rows[0];
      };
      const before = await stored();
      await claim(s);

      expect(await askedFor(s, () => s.pass())).toEqual(["lunch.ics", "weekly.ics"]);

      expect(await stored()).toEqual(before);
      expect(await claimOf(s)).toBeNull();
      expect(await askedFor(s, () => s.pass())).toEqual([]);
    });

    it("is asked for nothing after an unfinished one while the calendar's ctag is the same", async () => {
      const s = await synced(place, { syncToken: false });
      s.server.ctagSupported = true;
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      await claim(s);

      expect(await askedFor(s, () => s.pass())).toEqual([]);
    });

    it("is synced again after an unfinished pass though two of its resources hold one event", async () => {
      const s = await twoResources();
      s.server.putResource("work", "a-copy.ics", LUNCH);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      await claim(s);

      expect(await askedFor(s, async () => expect(await s.pass()).toMatchObject({ kind: "applied" }))).toEqual([
        "a-copy.ics",
        "lunch.ics",
        "weekly.ics",
      ]);
      expect(await claimOf(s)).toBeNull();
    });

    it("keeps an event where it is stored from while a second resource holds it, and a change made here", async () => {
      const s = await synced(place, { syncToken: false });
      const calendar = s.server.resource("work", "weekly.ics")?.text ?? "";
      s.server.putResource("work", "a-copy.ics", calendar);
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      await s.edit(s.seriesId, { place: "Room B" });
      expect(await s.push(s.seriesId)).toMatchObject({ kind: "sent" });

      await claim(s);

      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(await claimOf(s)).toBeNull();
      expect(await s.pass()).toMatchObject({ kind: "applied" });
      expect(await s.pass()).toMatchObject({ kind: "applied" });

      expect(await s.properties(s.seriesId)).toMatchObject({ place: "Room B" });
      expect(linesOf(s.vevents()[0], "LOCATION")).toEqual(["LOCATION:Room B"]);
      expect(s.server.resource("work", "a-copy.ics")?.text).toBe(calendar);
    });

    it.each([
      { listed: "at the stored address", escapesAtSigns: false },
      { listed: "with its address escaped differently", escapesAtSigns: true },
    ])("does not undo what is changed here while everything is read, $listed", async ({ escapesAtSigns }) => {
      const s = await synced(place, { syncToken: false, file: "weekly@example.test.ics" });
      s.server.escapesAtSigns = escapesAtSigns;
      await claim(s);
      s.afterNextFetch(async () => {
        await s.trash(s.seriesId);
        expect(await s.push(s.seriesId)).toMatchObject({ kind: "sent" });
        await s.restore(s.seriesId);
        // The trash ended the binding of a space's series, so its restore has no provider to go to.
        expect(await s.push(s.seriesId)).toMatchObject({ kind: place === "space" ? "nothing" : "sent" });
      });

      expect(await s.pass()).toMatchObject({ kind: "applied", added: [], changed: [], cancelled: [] });
      expect(await s.pass()).toMatchObject({ kind: "applied", cancelled: [] });

      const item = await s.worlds.stored(s.seriesId);
      expect(item.properties).toMatchObject({ name: "Weekly", timeFrom: "09:00" });
      expect(item.properties.cancelled ?? false).toBe(false);
      expect(await s.worlds.occurrencesOf(s.seriesId)).toEqual([]);
    });

    it("is asked for a day whose series another pass stored while this one read the stored events", async () => {
      const s = await synced(place, { syncToken: false });
      const dayId = await s.open(DAY);
      s.put(AGENDA, DENTIST);
      const { tenantId } = s.bound.a;
      const other = await admin.connect();
      let pass: ReturnType<typeof s.pass> | null = null;
      try {
        await other.query("BEGIN");
        await other.query("LOCK TABLE event_remote_state, bound_event_remote_state IN ACCESS EXCLUSIVE MODE");
        pass = s.pass();
        await waitForBackendBlockedBy(admin, await backendPid(other));
        // What another pass commits when it stops after the series. Written with the lock held, which would stop that pass.
        await other.query(
          "UPDATE calendar_account_sync_state SET apply_pass_id = gen_random_uuid() WHERE tenant_id = $1 AND account_item_id = $2",
          [tenantId, s.accountId],
        );
        await other.query("UPDATE event_remote_state SET etag = $2 WHERE tenant_id = $1", [tenantId, s.etag()]);
        await other.query("UPDATE bound_event_remote_state SET etag = $2 WHERE tenant_id = $1", [tenantId, s.etag()]);
        await other.query("COMMIT");
        expect(await pass).toMatchObject({ kind: "applied" });
      } finally {
        await other.query("ROLLBACK");
        other.release();
        await Promise.allSettled([pass]);
      }

      expect(await s.properties(dayId)).toMatchObject({ timeFrom: "15:00", description: "Dentist" });
    });
  },
);

describe.each((["space", "personal"] as const).flatMap((place) => [true, false].map((etags) => ({ place, etags }))))(
  "a day of the provider that an Event rule refuses ($place, ETags $etags)",
  ({ place, etags }) => {
    /** The pass skips the member's day, and the day is changed here afterwards. */
    async function changedAfterRefusal(): Promise<{ s: Series; dayId: string }> {
      const s = await synced(place, { syncToken: false, etags });
      const dayId = await s.open(DAY);
      s.put(AGENDA, REFUSED);
      expect(await s.pass()).toMatchObject({ kind: "applied", skippedEvents: 1 });
      expect(await s.properties(dayId)).toMatchObject({ date: DAY, timeFrom: "09:00" });
      await s.edit(dayId, { place: "Room B" });
      return { s, dayId };
    }

    it("is not written over by a change here, whose push ends as a conflict", async () => {
      const { s, dayId } = await changedAfterRefusal();
      const kinds: string[] = [];
      for (let i = 0; i < 5; i += 1) kinds.push((await s.push(dayId)).kind);

      expect(kinds).toEqual(["waiting", "waiting", "waiting", "waiting", "conflict"]);
      expect(s.day(DAY)).toEqual(expect.arrayContaining(REFUSED));
    });

    it("is not written over when a pass read it again while the change waited, and the push fails", async () => {
      const { s, dayId } = await changedAfterRefusal();
      expect(await s.push(dayId)).toEqual({ kind: "waiting", code: "seriesChanged" });
      // The member's app writes the resource again: a new ETag, for which the next pass reads it.
      s.put(AGENDA, REFUSED);
      expect(await s.pass()).toMatchObject({ kind: "applied" });

      let outcome: unknown = null;
      // The queue repeats a push that throws; in a personal calendar each does until its attempts are used up.
      for (let i = 0; i < 5 && outcome === null; i += 1) outcome = await s.push(dayId).catch(() => null);

      expect(outcome).toEqual({ kind: "failed", code: place === "space" ? "invalidEvent" : "unexpected" });
      expect(s.day(DAY)).toEqual(expect.arrayContaining(REFUSED));
    });
  },
);
