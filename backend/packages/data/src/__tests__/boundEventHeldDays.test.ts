import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CalendarSyncEventConflictError, type RemoteEvent } from "../calendar/sync/adapter.js";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  hiddenEvent,
  runQueuedPairingJobs,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import {
  boundEventWorlds,
  exceptionOf,
  keptDays,
  weekly,
  type BoundWorld,
  type Person,
} from "../testSupport/boundEventWorld.js";
import {
  CALDAV_SERIES_ID,
  calendarResource,
  linesOf,
  movedDay,
  startCalDavSeries,
  syncedCalDavSeries,
  veventsOf,
  WEEKLY,
} from "../testSupport/calDavSeries.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A day that a member changed in a copy of a space series that only follows it: the space does not get it, the sync
// holds it back, and it comes to the space once the copy is the source of truth, or to the member's own calendar once
// the binding ended. A change of the day in the space meets it and never writes over it unseen.

type After = (() => Promise<unknown>) | null;
interface Hooks {
  beforeCreate: After;
  afterCreate: After;
  afterCancel: After;
}
const HOOKS = vi.hoisted((): Hooks => ({ beforeCreate: null, afterCreate: null, afterCancel: null }));
// Runs something before the space transaction of a new exception, or between that one, or a deletion's, and the member's.
vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      const change: BoundChange = args[1];
      const before = change.kind === "create" ? HOOKS.beforeCreate : null;
      if (before !== null) {
        HOOKS.beforeCreate = null;
        await before();
      }
      const outcome = await original.applyBoundChangeInSpace(...args);
      const hook = change.kind === "create" ? "afterCreate" : change.kind === "cancel" ? "afterCancel" : null;
      const after = hook === null ? null : HOOKS[hook];
      if (hook !== null && after !== null) {
        HOOKS[hook] = null;
        await after();
      }
      return outcome;
    },
  };
});

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const DAY2 = "2026-12-16";
const SHARED_UID = "weekly@provider.example";

type Series = Awaited<ReturnType<typeof syncedCalDavSeries>>;

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
let calDav: Pick<Series, "close"> | null = null;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});
afterEach(async () => {
  HOOKS.beforeCreate = null;
  HOOKS.afterCreate = null;
  HOOKS.afterCancel = null;
  await calDav?.close();
  calDav = null;
});
afterAll(async () => {
  await pool.end();
});

/** Pushes and passes by turns until the push neither waits nor was superseded; answers every kind it ended with. */
async function settle(push: () => Promise<{ kind: string }>, pass: () => Promise<unknown>): Promise<string[]> {
  const kinds: string[] = [];
  for (;;) {
    const { kind } = await push();
    kinds.push(kind);
    if (kinds.length === 8 || (kind !== "waiting" && kind !== "superseded")) return kinds;
    await pass();
  }
}

/** The provider keeps one version per day and refuses a new exception of a day that has one, as Google and Microsoft do. */
function refuseSecondExceptions(fake: FakeCalendarProvider): void {
  const adapter = fake.adapter();
  vi.spyOn(fake, "registry").mockReturnValue({
    imap: () => ({
      ...adapter,
      putEvent: async (calendar, input, signal) => {
        const taken = fake
          .events(calendar.remoteId)
          .some(({ fields }) => fields.recurrenceId !== null && fields.recurrenceId === input.fields.recurrenceId);
        if (input.ref === null && taken) throw new CalendarSyncEventConflictError();
        return adapter.putEvent(calendar, input, signal);
      },
    }),
  });
}

/** The space's owner makes the viewer `b` an editor. */
const makeEditor = ({ space: spaceId, owner, b }: BoundWorld) =>
  runAsSystem("test", () =>
    changeSpaceMemberRole(pool, {
      spaceId,
      actorUserId: owner.userId,
      memberUserId: b.userId,
      role: "editor",
    }),
  );

/** The ways a member's copy follows a series `a` shares, and how it becomes the source of truth later. */
const COPIES = [
  { copy: "a merged copy", way: "merged" },
  { copy: "a viewer's copy", way: "viewer" },
  { copy: "a copy held back by the source's switch", way: "switch" },
] as const;
/** `second`: a copy in another account of `a`'s. */
type Way = (typeof COPIES)[number]["way"] | "second";

/** `holder`'s copy `copy` of the series that `a` shared, in the calendar `calendar`; nobody changed it yet. */
async function following(way: Way) {
  const world = await worlds.newWorld(way === "viewer" ? { bRole: "viewer" } : {});
  const { a, b, owner } = world;
  if (way !== "switch") await worlds.writeThrough(world, a, true);
  const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
  const holder = way === "merged" ? a : way === "second" ? await worlds.secondAccount(a, "second") : b;
  const calendar = way === "merged" ? "other" : way === "second" ? "second" : "work";
  const icalUid = way === "merged" ? "own@provider.example" : SHARED_UID;
  refuseSecondExceptions(holder.fake);
  holder.fake.putEvent(calendar, weekly("copy", {}, { icalUid }));
  await worlds.pass(holder);
  if (way === "merged") await worlds.acceptMerge(a, seriesId);
  await worlds.pass(holder);
  if (way === "switch") await worlds.writeThrough(world, b, true);

  const change = async (...days: RemoteEvent[]) => {
    for (const day of days) holder.fake.putEvent(calendar, day);
    await worlds.pass(holder);
  };
  return {
    world,
    seriesId,
    holder,
    /** The one who changes the day in the space while the copy follows, and whose source it is. */
    a,
    /** The member's version of `day`: 10:00, "Dentist" in the notes. */
    moved: (day: string, fields: Parameters<typeof exceptionOf>[2] = {}) =>
      exceptionOf("copy", day, { description: "Dentist", ...fields }, { icalUid }),
    /** The member changes days in their calendar app, and a pass reads it. */
    change,
    copyOf: (fields: Parameters<typeof weekly>[1]) => weekly("copy", fields, { icalUid }),
    deleteDay: (day: string) => holder.fake.deleteEvent(calendar, `copy-${day}`),
    /** The copy becomes the source of truth; no pass has read it as the source yet but for a merged one. */
    takeOver: async () => {
      if (way === "merged" || way === "second") {
        if (way === "merged") a.fake.deleteEvent("work", "weekly");
        else a.fake.removeCalendar("work");
        await worlds.pass(a);
        await runQueuedPairingJobs(admin, pool, world.space);
        return;
      }
      await runAsSystem("test", () => leaveSpace(pool, world.space, a.userId));
      await runQueuedPairingJobs(admin, pool, world.space);
      if (way !== "viewer") return;
      await makeEditor(world);
      await worlds.writeThrough(world, b, true);
    },
    pass: () => worlds.pass(holder),
    open: async (person: Person, day = DAY) => (await worlds.openOccurrence(world, person, seriesId, day)).item.id,
    push: (itemId: string) => worlds.push(world, holder, itemId),
    states: () => worlds.exceptionStates(holder),
    versions: () => worlds.exceptionVersions(holder),
    /** What the provider has of the day; `null` without an exception of it. */
    atProvider: (day = DAY) => {
      const found = holder.fake
        .events(calendar)
        .find(({ fields }) => fields.recurrenceId?.startsWith(day) === true)?.fields;
      if (found === undefined) return null;
      const { name, timeFrom, place, description } = found;
      return { name, timeFrom, place, description };
    },
    /** The day as the owner sees it in the space's calendar. */
    shown: async (day = DAY) =>
      (await worlds.timeline(world, owner, day, day)).map(
        ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
      ),
  };
}
type Following = Awaited<ReturnType<typeof following>>;

const heldState = (seriesId: string, day = DAY) => ({
  remoteId: `copy-${day}`,
  spaceEventId: seriesId,
  own: true,
  held: true,
});

const countRow = z.object({ n: z.number() });
async function count(sql: string, params: readonly unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, [...params]);
  return countRow.parse(rows[0]).n;
}
const toldOverwritten = ({ owner, a, b }: BoundWorld) =>
  count(
    "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1) AND kind = 'calendar_change_overwritten'",
    [[owner.tenantId, a.tenantId, b.tenantId]],
  );

/** Changes the day's title as the space's owner. */
const retitle = (f: Following, itemId: string) => worlds.edit(f.world, f.world.owner, itemId, { name: "Retro" });

/** Changes the day's title, and lets the push and the passes settle. */
async function rename(f: Following, itemId: string): Promise<string[]> {
  await retitle(f, itemId);
  return settle(() => f.push(itemId), f.pass);
}

describe("a day changed in a copy on a CalDAV server", () => {
  const OWN = [...WEEKLY, "DESCRIPTION:Own agenda"];
  const AT_FIVE = ["DTSTART;TZID=Europe/Prague:20261209T170000", "DTEND;TZID=Europe/Prague:20261209T173000"];

  /** The member's own series, merged with the one they shared, in the calendar `other` of the server. */
  async function mergedAtServer(syncToken: boolean) {
    const s = await syncedCalDavSeries(admin, pool, "space", { syncToken });
    calDav = s;
    s.server.addCalendar("other", { displayName: "Other", color: null, privileges: ["all"], components: ["VEVENT"] });
    const put = (...events: string[][]) =>
      s.server.putResource("other", "own.ics", calendarResource("own-uid", ...events));
    put(OWN);
    await s.pass();
    await s.worlds.acceptMerge(s.bound.a, s.seriesId);
    await s.pass();
    const takeOver = async () => {
      s.server.deleteResource("work", "weekly.ics");
      await s.pass();
      await s.pass();
    };
    const dayAtServer = () =>
      linesOf(
        veventsOf(s.server.resource("other", "own.ics")?.text ?? "").find(
          (event) => linesOf(event, "RECURRENCE-ID").length > 0,
        ),
        "SUMMARY",
        "DTSTART",
        "DESCRIPTION",
        "LOCATION",
      ).sort();
    const shown = async () =>
      (await s.worlds.timeline(s.bound, s.bound.owner, DAY, DAY)).map(
        ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
      );
    return { s, put, takeOver, dayAtServer, shown };
  }

  it.each([
    { syncToken: true, opened: false },
    { syncToken: true, opened: true },
    { syncToken: false, opened: false },
    { syncToken: false, opened: true },
  ])(
    "keeps the member's time, place and notes after the takeover, sync token $syncToken, opened in the space $opened",
    async ({ syncToken, opened }) => {
      const { s, put, takeOver, dayAtServer, shown } = await mergedAtServer(syncToken);
      if (opened) await s.open(DAY);
      const moved = movedDay(DAY, "DESCRIPTION:Dentist").map((line) =>
        line.startsWith("LOCATION") ? "LOCATION:Clinic" : line,
      );
      put(OWN, moved);
      await s.pass();
      expect(await shown()).toEqual(["09:00 Weekly"]);

      await takeOver();
      expect(await shown()).toEqual(["15:00 Weekly"]);
      const id = await s.open(DAY);
      await s.edit(id, { name: "Retro" });
      const kinds = await settle(
        () => s.push(id),
        () => s.pass(),
      );

      expect(kinds).toEqual(["sent"]);
      expect(dayAtServer()).toEqual([
        "DESCRIPTION:Dentist",
        "DTSTART;TZID=Europe/Prague:20261209T150000",
        "LOCATION:Clinic",
        "SUMMARY:Retro",
      ]);
      expect(await shown()).toEqual(["15:00 Retro"]);
      expect(await s.told()).toBe(0);
    },
  );

  it("does not write over a day the space changed when the series alone changes, which gives every day a new ETag", async () => {
    const { s, put, takeOver, shown } = await mergedAtServer(true);
    put(OWN, movedDay(DAY, "DESCRIPTION:Dentist"));
    await s.pass();
    const id = await s.open(DAY);
    await s.edit(id, { name: "Retro" });
    expect((await s.push(id))?.kind).toBe("sent");

    put([...WEEKLY, "DESCRIPTION:Another agenda"], movedDay(DAY, "DESCRIPTION:Dentist"));
    await takeOver();

    expect(await shown()).toEqual(["09:00 Retro"]);
  });

  it("comes to the member's own calendar in the first pass after they left, which reads nothing new", async () => {
    const { s, put } = await mergedAtServer(true);
    put(OWN, movedDay(DAY));
    await s.pass();
    const own = () => s.worlds.personalDays(s.bound.a, "2026-12-08", "2026-12-10");
    expect(await own()).toEqual([]);

    await runAsSystem("test", () => leaveSpace(pool, s.bound.space, s.bound.a.userId));
    await runQueuedPairingJobs(admin, pool, s.bound.space);
    await s.pass();

    // Both of the member's series come back: the one they had shared, and the merged one with the day they moved.
    expect((await own()).sort()).toEqual([`${DAY} 09:00`, `${DAY} 15:00`]);
    expect(await s.worlds.exceptionStates(s.bound.a)).toEqual([]);
  });

  it("is not written over unseen when the member left before its merge and changes it here and there", async () => {
    const provider = await startCalDavSeries();
    calDav = provider;
    const { adapters } = provider;
    const world = await worlds.newWorld({ bRole: "viewer" });
    const { a, b, owner, space } = world;
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, { icalUid: CALDAV_SERIES_ID }));
    const accountItemId = await syncAccountCalendars(pool, b.tenantId, b.userId, { registry: () => adapters });
    const pass = () =>
      runInTenant(b.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }, { adapters }));
    provider.put(WEEKLY, movedDay(DAY, "DESCRIPTION:Dentist"));
    await pass();
    const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);
    await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
    await runQueuedPairingJobs(admin, pool, space);
    await makeEditor(world);
    await worlds.writeThrough(world, b, true);
    await worlds.edit(world, owner, item.id, { name: "Retro" });
    await pass();
    expect(await worlds.exceptionVersions(b)).toMatchObject([{ awaitsMerge: true }]);
    await runAsSystem("test", () => leaveSpace(pool, space, b.userId));
    await runQueuedPairingJobs(admin, pool, space);
    await pass();

    const { rows } = await admin.query(
      `SELECT id, database_id AS "databaseId" FROM items
        WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'recurrenceId' IS NOT NULL`,
      [b.tenantId],
    );
    const { id: itemId, databaseId } = z.object({ id: z.string(), databaseId: z.string() }).parse(rows[0]);
    provider.put(WEEKLY, [...movedDay(DAY).filter((line) => !line.startsWith("DT")), ...AT_FIVE]);
    const push = await runInTenant(b.tenantId, async () => {
      const change = { databaseId, itemId, propertiesPatch: { name: "Mine" } };
      await createChokePoint(pool).updateItem(change, b.userId, b.userId, { writerKind: "user" });
      return handleCalendarEventPushTask(pool, { eventItemId: itemId }, { adapters });
    });

    expect(push.kind).toBe("merged");
    expect(linesOf(provider.day(DAY), "SUMMARY", "DTSTART")).toEqual(
      expect.arrayContaining(["SUMMARY:Mine", AT_FIVE[0]]),
    );
  });
});

describe.each(COPIES)("a day changed in $copy at a provider with one version per day", ({ way }) => {
  it.each([{ opened: false }, { opened: true }])(
    "comes to the space after the takeover and meets a change there, opened $opened",
    async ({ opened }) => {
      const f = await following(way);
      if (opened) await f.open(f.a);
      await f.change(f.moved(DAY));
      expect(await f.states()).toEqual([heldState(f.seriesId)]);

      await f.takeOver();
      await f.pass();
      expect(await f.shown()).toEqual(["10:00 Weekly"]);
      const id = await f.open(f.world.owner);
      // The member's notes are not the space's: the copy keeps its description and link to itself.
      expect((await worlds.stored(id)).properties.description ?? null).toBeNull();
      expect(await f.states()).toEqual([{ remoteId: `copy-${DAY}`, spaceEventId: id, own: false, held: false }]);
      const kinds = await rename(f, id);

      expect(kinds).toEqual(["sent"]);
      expect(f.atProvider()).toEqual({ name: "Retro", timeFrom: "10:00", place: "Room A", description: "Dentist" });
      expect(await f.shown()).toEqual(["10:00 Retro"]);
      expect(await toldOverwritten(f.world)).toBe(0);
    },
  );

  it("does not replace what the space changed on the day before the takeover", async () => {
    const f = await following(way);
    await f.change(f.moved(DAY));
    const id = await f.open(f.a);
    await worlds.edit(f.world, f.a, id, { name: "Retro" });
    await worlds.push(f.world, f.a, id);

    await f.takeOver();
    // Another ETag, as a CalDAV server gives every day with a change of the series alone, is no new version of the day.
    await f.change(f.copyOf({ description: "Agenda" }), f.moved(DAY));
    await f.pass();

    expect(await f.shown()).toEqual(["09:00 Retro"]);
    expect(await f.states()).toEqual([{ remoteId: `copy-${DAY}`, spaceEventId: id, own: false, held: false }]);
  });

  it("is the series' own day again after the member set it back", async () => {
    const f = await following(way);
    await f.change(f.moved(DAY));
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
    f.deleteDay(DAY);
    await f.pass();
    expect(await f.states()).toEqual([]);

    await f.takeOver();
    await f.pass();
    expect(await f.shown()).toEqual(["09:00 Weekly"]);
    expect(await rename(f, await f.open(f.world.owner))).toEqual(["sent"]);
    expect(f.atProvider()).toMatchObject({ name: "Retro", timeFrom: "09:00" });
  });

  it("makes no item of a day the space trashed, and stays in the member's calendar", async () => {
    const f = await following(way);
    await f.change(f.moved(DAY));
    const id = await f.open(f.a);
    await worlds.trash(f.world, f.a, id);
    await worlds.push(f.world, f.a, id);
    await f.pass();

    await f.takeOver();
    await f.pass();
    await f.pass();

    expect(await worlds.occurrencesOf(f.seriesId)).toEqual([]);
    expect(f.atProvider()).toMatchObject({ timeFrom: "10:00", description: "Dentist" });
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
  });

  it("brings two days of one series side by side", async () => {
    const f = await following(way);
    await f.change(f.moved(DAY));
    await f.change(f.moved(DAY2, { timeFrom: "11:00", timeTo: "11:30" }));
    expect(await f.states()).toEqual([heldState(f.seriesId), heldState(f.seriesId, DAY2)]);

    await f.takeOver();
    await f.pass();

    expect([await f.shown(DAY), await f.shown(DAY2)]).toEqual([["10:00 Weekly"], ["11:00 Weekly"]]);
    expect(await worlds.occurrencesOf(f.seriesId)).toHaveLength(2);
  });
});

describe("a day changed in the space between the takeover and the pass", () => {
  /** A viewer's copy with the day `fields` held back; each test makes it the source. */
  async function heldByViewer(fields: Parameters<Following["moved"]>[1] = {}) {
    const f = await following("viewer");
    await f.change(f.moved(DAY, fields));
    return f;
  }

  it("waits and is merged, and a field both changed takes the provider's and is told once", async () => {
    const f = await heldByViewer({ name: "Dentist" });
    await f.takeOver();
    const id = await f.open(f.world.owner);
    await worlds.edit(f.world, f.world.owner, id, { name: "Retro", place: "Room B" });

    expect(await f.push(id)).toEqual({ kind: "waiting", code: "seriesChanged" });
    expect(f.atProvider()).toMatchObject({ name: "Dentist", place: "Room A" });
    await f.pass();
    const kinds = await settle(() => f.push(id), f.pass);

    expect(["sent", "merged"]).toContain(kinds.at(-1));
    expect(f.atProvider()).toEqual({ name: "Dentist", timeFrom: "10:00", place: "Room B", description: "Dentist" });
    expect((await worlds.stored(id)).properties).toMatchObject({
      name: "Dentist",
      timeFrom: "10:00",
      place: "Room B",
    });
    expect((await worlds.stored(id)).properties.description ?? null).toBeNull();
    expect(await toldOverwritten(f.world)).toBe(1);
  });

  it("goes from the provider when it was trashed", async () => {
    const f = await heldByViewer();
    const id = await f.open(f.a);
    await f.takeOver();
    await worlds.trash(f.world, f.world.owner, id);

    expect(await f.push(id)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await f.pass();
    expect(await f.push(id)).toEqual({ kind: "sent", operation: "delete" });

    expect(f.atProvider()).toBeNull();
    expect(await worlds.occurrencesOf(f.seriesId)).toEqual([]);
    await f.pass();
    expect(await f.states()).toEqual([]);
  });

  it.each([
    { how: "changed", inTrash: false, change: retitle },
    { how: "trashed", inTrash: false, change: (f: Following, id: string) => worlds.trash(f.world, f.world.owner, id) },
    { how: "read with its series in the trash", inTrash: true, change: retitle },
  ])("comes to the member's own calendar as they have it when they leave before a day $how is sent", async (row) => {
    const f = await following("viewer");
    if (row.inTrash) await worlds.trash(f.world, f.a, f.seriesId);
    await f.change(f.moved(DAY));
    if (row.inTrash) await worlds.restore(f.world, f.a, f.seriesId);
    const id = await f.open(f.a);
    await f.takeOver();
    await row.change(f, id);
    await f.pass();
    expect(await f.states()).toMatchObject([{ spaceEventId: id, own: false, held: false }]);

    await runAsSystem("test", () => leaveSpace(pool, f.world.space, f.holder.userId));
    await runQueuedPairingJobs(admin, pool, f.world.space);
    await f.pass();

    expect(await worlds.personalDays(f.holder, "2026-12-08", "2026-12-10")).toEqual([`${DAY} 10:00`]);
    expect(f.atProvider()).toMatchObject({ timeFrom: "10:00", description: "Dentist" });
  });

  it("keeps the member's version while it waits when the provider gives the whole series new ids", async () => {
    const f = await heldByViewer();
    const id = await f.open(f.a);
    await f.takeOver();
    await retitle(f, id);
    await f.pass();
    f.deleteDay(DAY);
    f.holder.fake.deleteEvent("work", "copy");
    const own = { icalUid: SHARED_UID };
    f.holder.fake.putEvent("work", weekly("again", {}, own));
    const day = exceptionOf("again", DAY, { timeFrom: "11:00", timeTo: "11:30" }, { ...own, etag: '"again-day"' });
    f.holder.fake.putEvent("work", day);
    await f.pass();

    expect(await f.versions()).toMatchObject([
      { awaitsMerge: true, fields: { timeFrom: "09:00" }, provided: { fields: day.fields, etag: '"again-day"' } },
    ]);
  });

  it("comes back with its last valid values when a move brought some that an Event rule refuses", async () => {
    const world = await worlds.newWorld();
    const { a, space } = world;
    const own = { icalUid: SHARED_UID };
    await worlds.attachRemote(world, a, weekly("weekly", {}, own), {
      others: [exceptionOf("weekly", DAY, { timeFrom: "11:00", timeTo: "12:00" }, own)],
    });
    a.fake.putEvent("other", weekly("moved", {}, own));
    a.fake.putEvent("other", exceptionOf("moved", DAY, { timeFrom: "17:00", timeTo: "16:00" }, own));
    a.fake.deleteEvent("work", `weekly-${DAY}`);
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await runAsSystem("test", () => leaveSpace(pool, space, a.userId));
    await runQueuedPairingJobs(admin, pool, space);
    await worlds.pass(a);

    expect(await worlds.personalDays(a, "2026-12-08", "2026-12-10")).toEqual([`${DAY} 11:00`]);
  });

  it.each([{ passes: 1 }, { passes: 2 }])(
    "is merged when it was trashed, and restored before that was sent but after $passes passes",
    async ({ passes }) => {
      const f = await heldByViewer();
      const id = await f.open(f.a);
      await f.takeOver();
      await worlds.trash(f.world, f.world.owner, id);
      for (let i = 0; i < passes; i += 1) await f.pass();
      await worlds.restore(f.world, f.world.owner, id);
      await worlds.edit(f.world, f.world.owner, id, { name: "Retro" });

      const kinds = await settle(() => f.push(id), f.pass);

      expect(["sent", "merged"]).toContain(kinds.at(-1));
      expect(f.atProvider()).toEqual({ name: "Retro", timeFrom: "10:00", place: "Room A", description: "Dentist" });
      await f.pass();
      expect(await f.shown()).toEqual(["10:00 Retro"]);
    },
  );

  it("is merged once when it was trashed before the takeover and restored after it", async () => {
    const f = await heldByViewer();
    const id = await f.open(f.a);
    await worlds.edit(f.world, f.a, id, { name: "Retro" });
    await worlds.push(f.world, f.a, id);
    await worlds.trash(f.world, f.a, id);
    await worlds.push(f.world, f.a, id);
    await f.takeOver();
    await worlds.restore(f.world, f.world.owner, id);

    const kinds = await settle(() => f.push(id), f.pass);

    expect(kinds[0]).toBe("waiting");
    expect(["sent", "merged"]).toContain(kinds.at(-1));
    expect(f.atProvider()).toEqual({ name: "Retro", timeFrom: "10:00", place: "Room A", description: "Dentist" });
    expect(await f.shown()).toEqual(["10:00 Retro"]);
    expect(await worlds.occurrencesOf(f.seriesId)).toHaveLength(1);
    expect(await worlds.pushes(f.world)).toContainEqual({ event_item_id: id, status: "sent" });
  });
});

describe("a held day of a copy that became the source, before a pass read it", () => {
  /** The space has the day with a title of its own, which the former source's calendar brought. */
  async function withDayOfTheSource() {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    f.a.fake.putEvent("work", exceptionOf("weekly", DAY, { name: "Retro", timeFrom: "08:00", timeTo: "08:30" }));
    await worlds.pass(f.a);
    await f.takeOver();
    return f;
  }

  it("takes the item when the provider sends another version of it", async () => {
    const f = await withDayOfTheSource();
    await f.change(f.moved(DAY, { timeFrom: "11:00", timeTo: "11:30" }));

    expect(await f.shown()).toEqual(["11:00 Retro"]);
    expect(await worlds.occurrencesOf(f.seriesId)).toHaveLength(1);
  });

  it("leaves an item with content of its own as it is after its series was trashed and restored", async () => {
    const f = await withDayOfTheSource();
    await worlds.trash(f.world, f.world.owner, f.seriesId);
    await f.pass();
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
    await worlds.restore(f.world, f.world.owner, f.seriesId);
    await f.pass();

    expect(await f.shown()).toEqual(["08:00 Retro"]);
    expect(f.atProvider()).toMatchObject({ timeFrom: "10:00" });
  });

  it("leaves the item as it is when the member set the day back", async () => {
    const f = await withDayOfTheSource();
    f.deleteDay(DAY);
    await f.pass();

    expect(await f.states()).toEqual([]);
    expect(await f.shown()).toEqual(["08:00 Retro"]);
  });

  it("stays held while the series is in the trash, and comes to the space once it is restored", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    await f.takeOver();
    await worlds.trash(f.world, f.world.owner, f.seriesId);
    await f.pass();
    expect(await f.states()).toEqual([heldState(f.seriesId)]);

    await worlds.restore(f.world, f.world.owner, f.seriesId);
    await f.pass();
    expect(await f.shown()).toEqual(["10:00 Weekly"]);
  });
});

describe("a held day while the copy follows", () => {
  it("is nothing any other member learns of, and passes that read nothing new leave it as it is", async () => {
    const f = await following("viewer");
    const { world, seriesId } = f;
    const seen = async () => ({
      items: await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1", [world.space]),
      notifications: await count("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = ANY($1)", [
        [world.space, world.owner.tenantId, world.a.tenantId, world.b.tenantId],
      ]),
      pushes: await worlds.pushes(world),
      bindings: [
        await worlds.readBindings(world, world.owner, seriesId),
        await worlds.readBindings(world, world.a, seriesId),
      ],
      days: [
        await worlds.timeline(world, world.owner, "2026-12-01", "2026-12-24"),
        await worlds.timeline(world, world.a, "2026-12-01", "2026-12-24"),
      ],
    });
    const before = await seen();

    await f.change(f.moved(DAY));
    expect(await f.states()).toEqual([heldState(seriesId)]);
    const versions = await f.versions();
    await f.pass();
    await f.pass();

    expect(await f.states()).toEqual([heldState(seriesId)]);
    expect(await f.versions()).toEqual(versions);
    expect(await seen()).toEqual(before);
  });

  it("makes no item of a day the space trashed once a viewer may write and still follows", async () => {
    const f = await following("viewer");
    const { world } = f;
    await f.change(f.moved(DAY));
    const id = await f.open(f.a);
    await worlds.trash(world, f.a, id);
    await worlds.push(world, f.a, id);
    await makeEditor(world);
    await f.pass();
    await f.pass();

    expect(await worlds.occurrencesOf(f.seriesId)).toEqual([]);
    expect(f.atProvider()).toMatchObject({ timeFrom: "10:00" });
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
  });

  it("comes to the space once a viewer may write, although their copy still follows", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    await makeEditor(f.world);
    await f.pass();

    expect(await f.shown()).toEqual(["10:00 Weekly"]);
    const [item] = await worlds.occurrencesOf(f.seriesId);
    expect(await f.states()).toEqual([{ remoteId: `copy-${DAY}`, spaceEventId: item?.id, own: false, held: false }]);
  });

  it("is held in the version the provider sent last", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    await f.change(f.moved(DAY, { timeFrom: "11:00", timeTo: "11:30" }));

    expect(await f.states()).toEqual([heldState(f.seriesId)]);
    expect(await f.versions()).toMatchObject([{ fields: { timeFrom: "11:00" } }]);
    await f.takeOver();
    await f.pass();
    expect(await f.shown()).toEqual(["11:00 Weekly"]);
  });

  it("stays held while the series is in the trash, where another one the pass reads gets no mark", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    await worlds.trash(f.world, f.a, f.seriesId);
    await f.change(f.moved(DAY2));
    expect(await f.states()).toEqual([heldState(f.seriesId), { ...heldState(f.seriesId, DAY2), held: false }]);

    await worlds.restore(f.world, f.a, f.seriesId);
    await f.pass();
    expect(await f.states()).toEqual([heldState(f.seriesId), heldState(f.seriesId, DAY2)]);
  });

  it("makes no item of a day the space trashed after its series was trashed and restored", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    const id = await f.open(f.a);
    await worlds.trash(f.world, f.a, id);
    await worlds.push(f.world, f.a, id);
    await makeEditor(f.world);
    await worlds.trash(f.world, f.a, f.seriesId);
    await f.pass();
    await worlds.restore(f.world, f.a, f.seriesId);
    await f.pass();

    expect(await worlds.occurrencesOf(f.seriesId)).toEqual([]);
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
  });

  it.each([
    { what: "was set back to its series", setBack: true, seriesTrashed: false },
    { what: "was set back to its series, which is in the trash", setBack: true, seriesTrashed: true },
    { what: "is in the trash", setBack: false, seriesTrashed: false },
    { what: "is in the trash, as its series is", setBack: false, seriesTrashed: true },
  ])("holds back what the member changes on a day whose item $what", async ({ setBack, seriesTrashed }) => {
    const f = await following("viewer");
    f.a.fake.putEvent("work", exceptionOf("weekly", DAY, { name: "Retro" }));
    await worlds.pass(f.a);
    await f.change(f.moved(DAY, { name: "Retro" }));
    const [item] = await worlds.occurrencesOf(f.seriesId);
    if (item === undefined) throw new Error("The space has no item of the day");
    expect(await f.states()).toMatchObject([{ spaceEventId: item.id, own: false }]);
    if (setBack) {
      f.a.fake.deleteEvent("work", `weekly-${DAY}`);
      await worlds.pass(f.a);
    } else {
      await worlds.trash(f.world, f.a, item.id);
      await worlds.push(f.world, f.a, item.id);
    }

    if (seriesTrashed) await worlds.trash(f.world, f.a, f.seriesId);

    await f.change(f.moved(DAY, { timeFrom: "11:00", timeTo: "11:30" }));
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
    if (seriesTrashed) await worlds.restore(f.world, f.a, f.seriesId);
    await f.takeOver();
    if (!setBack) await worlds.restore(f.world, f.world.owner, item.id);
    await f.pass();
    await worlds.edit(f.world, f.world.owner, item.id, { place: "Room B" });
    const kinds = await settle(() => f.push(item.id), f.pass);

    expect(["sent", "merged"]).toContain(kinds.at(-1));
    expect(f.atProvider()).toMatchObject({ timeFrom: "11:00", place: "Room B", description: "Dentist" });
  });

  it.each([{ seriesTrashed: false }, { seriesTrashed: true }])(
    "goes on naming an item in a trash that waits, for a day only the second copy has; its series trashed: $seriesTrashed",
    async ({ seriesTrashed }) => {
      const world = await worlds.newWorld();
      const { a } = world;
      const own = { icalUid: SHARED_UID };
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
      a.fake.putEvent("other", weekly("copy", {}, own));
      await worlds.pass(a);
      const { item } = await worlds.openOccurrence(world, a, seriesId, DAY);
      a.fake.putEvent("other", exceptionOf("copy", DAY, {}, own));
      await worlds.pass(a);
      const named = [{ remoteId: `copy-${DAY}`, spaceEventId: item.id, own: false, held: false }];
      expect(await worlds.exceptionStates(a)).toEqual(named);
      await worlds.trash(world, a, item.id);
      if (seriesTrashed) await worlds.trash(world, a, seriesId);

      const changed = exceptionOf("copy", DAY, { timeFrom: "11:00", timeTo: "11:30" }, { ...own, etag: '"changed"' });
      a.fake.putEvent("other", changed);
      await worlds.pass(a);

      expect(await worlds.exceptionStates(a)).toEqual(named);
      // The space takes nothing of a trashed item: the version is left beside what the day had.
      expect(await worlds.exceptionVersions(a)).toMatchObject([
        { fields: { timeFrom: "09:00" }, provided: { fields: { timeFrom: "11:00" } } },
      ]);
    },
  );

  it("names the item once the space changed the day itself", async () => {
    const f = await following("viewer");
    await f.change(f.moved(DAY));
    const id = await f.open(f.a);
    await worlds.edit(f.world, f.a, id, { name: "Retro" });
    await f.pass();
    expect(await f.states()).toEqual([{ remoteId: `copy-${DAY}`, spaceEventId: id, own: false, held: false }]);
  });
});

/** `person` with a second account of theirs, whose passes run beside those of the first one. */
async function secondAccount(person: Person): Promise<Person> {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "second", color: null, readOnly: false, ctag: null });
  return { ...person, fake, accountId: await syncAccountCalendars(pool, person.tenantId, person.userId, fake) };
}

describe("a copy that becomes the source while a pass reads its day", () => {
  it("holds the day back, which the next pass brings to the space", async () => {
    const f = await following("switch");
    HOOKS.afterCreate = () => runDetachedAsSystem("test", f.takeOver);
    await f.change(f.moved(DAY));
    expect(await f.states()).toEqual([heldState(f.seriesId)]);
    expect(await f.shown()).toEqual(["09:00 Weekly"]);

    await f.pass();
    expect(await f.shown()).toEqual(["10:00 Weekly"]);
    expect(await f.states()).toMatchObject([{ remoteId: `copy-${DAY}`, own: false, held: false }]);
  });

  it("applies the day of a second copy as the source's, although the space has the day", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY, { name: "Retro" })],
    });
    const second = await secondAccount(a);
    const { fake } = second;
    fake.putEvent("work", weekly("copy", {}, { icalUid: SHARED_UID }));
    await worlds.pass(second);
    a.fake.putEvent("work", exceptionOf("weekly", DAY, { name: "Planning" }));
    await worlds.pass(a);

    HOOKS.afterCreate = () =>
      runDetachedAsSystem("test", async () => {
        a.fake.deleteEvent("work", `weekly-${DAY}`);
        a.fake.deleteEvent("work", "weekly");
        await worlds.pass(a);
      });
    fake.putEvent("work", exceptionOf("copy", DAY, { timeFrom: "11:00", timeTo: "11:30" }, { icalUid: SHARED_UID }));
    await worlds.pass(second);
    expect((await worlds.exceptionStates(a)).filter(({ remoteId }) => remoteId === `copy-${DAY}`)).toEqual([
      { remoteId: `copy-${DAY}`, spaceEventId: seriesId, own: true, held: false },
    ]);

    await worlds.pass(second);
    const days = await worlds.timeline(world, world.owner, DAY, DAY);
    expect(days.map(({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`)).toEqual(["11:00 Planning"]);
  });

  it("keeps the base of a day that waits for its merge when its hidden details are completed", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    const own = { icalUid: SHARED_UID };
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own));
    const second = await secondAccount(a);
    second.fake.putEvent("work", weekly("copy", {}, own));
    await worlds.pass(second);
    const { item } = await worlds.openOccurrence(world, owner, seriesId, DAY);

    const moved = exceptionOf("copy", DAY, { timeFrom: "11:00", timeTo: "11:30" }, own);
    HOOKS.afterCancel = () =>
      runDetachedAsSystem("test", async () => {
        await worlds.edit(world, owner, item.id, { place: "Room B" });
        second.fake.putEvent("work", hiddenEvent(moved));
        await worlds.pass(second);
      });
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);

    expect(await worlds.exceptionVersions(a)).toMatchObject([
      { awaitsMerge: true, fields: { timeFrom: "09:00" }, provided: { fields: { timeFrom: "11:00", name: "Weekly" } } },
    ]);
    // The provider shows the details again, which a write would else replace unseen.
    second.fake.putEvent("work", moved);
    const kinds = await settle(
      () => worlds.push(world, second, item.id),
      () => worlds.pass(second),
    );
    expect(["sent", "merged"]).toContain(kinds.at(-1));
    expect(second.fake.event("work", `copy-${DAY}`).fields).toMatchObject({ timeFrom: "11:00", place: "Room B" });
  });
});

describe("a day changed in a copy before the copy followed the space", () => {
  /** What the day has in the space when `b`'s copy is paired: an item somebody only opened, or one with content of its own. */
  const DAYS = [
    { what: "somebody only opened", item: "opened", shown: "09:00 Weekly" },
    { what: "the space renamed", item: "renamed", shown: "09:00 Retro" },
    { what: "the source's calendar changed", item: "exception", shown: "08:00 Weekly" },
  ] as const;
  type Item = (typeof DAYS)[number]["item"];
  const PAIRINGS = [{ by: "the pass" }, { by: "the pairing job" }, { by: "a merge" }] as const;

  /** `a`'s series is in the space with the day as `item` says, and `b` has a copy with the day at 10:00 as "Dentist". */
  async function changedCopy(item: Item, by: (typeof PAIRINGS)[number]["by"]) {
    const world = await worlds.newWorld();
    const { a, b, owner } = world;
    await worlds.writeThrough(world, a, true);
    const own = { icalUid: by === "a merge" ? "own@provider.example" : SHARED_UID };
    refuseSecondExceptions(b.fake);
    b.fake.putEvent("work", weekly("copy", {}, own));
    b.fake.putEvent("work", exceptionOf("copy", DAY, { name: "Dentist" }, own));
    if (by === "the pairing job") await worlds.pass(b);
    const others = item === "exception" ? [exceptionOf("weekly", DAY, { timeFrom: "08:00", timeTo: "08:30" })] : [];
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), { others });
    if (item !== "exception") await worlds.openOccurrence(world, owner, seriesId, DAY);
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The space has no item of the day");
    if (item === "renamed") await worlds.edit(world, owner, day.id, { name: "Retro" });
    const named = [{ remoteId: `copy-${DAY}`, spaceEventId: day.id, own: false, held: false }];
    const inSpace = await worlds.stored(day.id);
    return {
      world,
      itemId: day.id,
      states: item === "opened" ? [heldState(seriesId)] : named,
      pair: async () => {
        if (by === "the pairing job") {
          await runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { eventId: seriesId }));
          return;
        }
        await worlds.pass(b);
        if (by === "a merge") await worlds.acceptMerge(b, seriesId);
      },
      takeOver: async () => {
        await runAsSystem("test", () => leaveSpace(pool, world.space, a.userId));
        await runQueuedPairingJobs(admin, pool, world.space);
        await worlds.writeThrough(world, b, true);
      },
      isUntouched: async () => expect(await worlds.stored(day.id)).toEqual(inSpace),
      shown: async () =>
        (await worlds.timeline(world, owner, DAY, DAY)).map(
          ({ title, timeFrom }) => `${timeFrom ?? "-"} ${title ?? "-"}`,
        ),
    };
  }

  describe.each(PAIRINGS)("paired by $by", ({ by }) => {
    it.each(DAYS)("changes nothing in the space on a day $what", async ({ item, shown }) => {
      const f = await changedCopy(item, by);
      await f.pair();
      expect(await worlds.exceptionStates(f.world.b)).toEqual(f.states);
      await worlds.pass(f.world.b);

      expect(await worlds.exceptionStates(f.world.b)).toEqual(f.states);
      expect(await f.shown()).toEqual([shown]);
      await f.isUntouched();
    });

    it("comes to a day somebody only opened after the takeover, and a change there goes out with it", async () => {
      const f = await changedCopy("opened", by);
      const { b, owner } = f.world;
      await f.pair();
      await f.takeOver();
      await worlds.edit(f.world, owner, f.itemId, { place: "Room B" });
      const kinds = await settle(
        () => worlds.push(f.world, b, f.itemId),
        () => worlds.pass(b),
      );

      expect(["sent", "merged"]).toContain(kinds.at(-1));
      expect(b.fake.event("work", `copy-${DAY}`).fields).toMatchObject({
        name: "Dentist",
        timeFrom: "10:00",
        place: "Room B",
      });
      expect(await f.shown()).toEqual(["10:00 Dentist"]);
    });
  });

  it.each([
    { item: "opened", takenOver: false, shown: "09:00 Weekly" },
    { item: "renamed", takenOver: false, shown: "09:00 Retro" },
    { item: "opened", takenOver: true, shown: "10:00 Dentist" },
    { item: "renamed", takenOver: true, shown: "09:00 Retro" },
  ] as const)(
    "is decided by the next pass when one stopped after the pairing: $item in the space, taken over $takenOver",
    async ({ item, takenOver, shown }) => {
      const f = await changedCopy(item, "the pass");
      const { b } = f.world;
      HOOKS.beforeCreate = () => Promise.reject(new Error("The pass stopped"));
      await expect(f.pair()).rejects.toThrow("The pass stopped");
      expect(await worlds.exceptionStates(b)).toMatchObject([{ own: true, held: true }]);
      if (takenOver) await f.takeOver();
      await worlds.pass(b);

      const named = [{ remoteId: `copy-${DAY}`, spaceEventId: f.itemId, own: false, held: false }];
      expect(await worlds.exceptionStates(b)).toEqual(takenOver ? named : f.states);
      expect(await f.shown()).toEqual([shown]);
      if (shown !== "10:00 Dentist") await f.isUntouched();
    },
  );

  it.each([
    { item: "opened", shown: "10:00 Dentist" },
    { item: "renamed", shown: "09:00 Retro" },
    { item: "exception", shown: "08:00 Weekly" },
  ] as const)(
    "meets the day of the space when the copy becomes the source while the pass pairs it: $item",
    async ({ item, shown }) => {
      const f = await changedCopy(item, "the pass");
      HOOKS.beforeCreate = () => runDetachedAsSystem("test", f.takeOver);
      await f.pair();

      expect(await f.shown()).toEqual([shown]);
      expect(await worlds.exceptionStates(f.world.b)).toEqual([
        { remoteId: `copy-${DAY}`, spaceEventId: f.itemId, own: false, held: false },
      ]);
      if (item !== "opened") await f.isUntouched();
    },
  );

  it("makes no item of a day the space trashed", async () => {
    const f = await changedCopy("opened", "the pass");
    const { a, b, owner } = f.world;
    await worlds.trash(f.world, owner, f.itemId);
    expect(await worlds.push(f.world, a, f.itemId)).toMatchObject({ kind: "sent" });
    await f.pair();

    expect(await f.shown()).toEqual([]);
    expect(await worlds.exceptionStates(b)).toEqual(f.states);
  });

  it.each([
    { what: "both calendars have", inSource: true, stops: false },
    { what: "somebody only opened", inSource: false, stops: false },
    { what: "somebody only opened, after a pass that stopped", inSource: false, stops: true },
  ])("names the item of a day $what when the source is the member's own", async ({ inSource, stops }) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    const own = { icalUid: SHARED_UID };
    const others = inSource ? [exceptionOf("weekly", DAY, {}, own)] : [];
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, own), { others });
    if (!inSource) await worlds.openOccurrence(world, owner, seriesId, DAY);
    const [day] = await worlds.occurrencesOf(seriesId);
    a.fake.putEvent("other", weekly("copy", {}, own));
    a.fake.putEvent("other", exceptionOf("copy", DAY, {}, own));
    if (stops) {
      HOOKS.beforeCreate = () => Promise.reject(new Error("The pass stopped"));
      await expect(worlds.pass(a)).rejects.toThrow("The pass stopped");
    }
    await worlds.pass(a);

    const states = await worlds.exceptionStates(a);
    expect(states.filter(({ remoteId }) => remoteId === `copy-${DAY}`)).toEqual([
      { remoteId: `copy-${DAY}`, spaceEventId: day?.id, own: false, held: false },
    ]);
  });
});

describe("what the member had on a held day whose trash was sent", () => {
  const at = (f: Following, calendar: string) => {
    const found = f.holder.fake.events(calendar).find(({ fields }) => fields.recurrenceId?.startsWith(DAY) === true);
    if (found === undefined) return null;
    const { name, timeFrom, place, description, alertMinutes } = found.fields;
    return { name, timeFrom, place, description, alertMinutes };
  };
  const kept = (f: Following) => keptDays(admin, f.holder.tenantId);

  it.each([
    { how: "as the pass read it", way: "viewer", between: null, text: "Dentist", name: "Dentist" },
    { how: "changed again before the trash was sent", way: "viewer", between: "change", text: "Newer", name: "Weekly" },
    { how: "set back before the trash was sent", way: "viewer", between: "delete", text: "Dentist", name: "Dentist" },
    {
      how: "of a marked day of a second account's copy",
      way: "second",
      between: null,
      text: "Dentist",
      name: "Dentist",
    },
  ] as const)("comes back when the day is restored: $how", async ({ way, between, text, name }) => {
    const calendar = way === "second" ? "second" : "work";
    const f = await following(way);
    await f.change(f.moved(DAY, { alertMinutes: 25, name: "Dentist" }));
    const id = await f.open(f.a);
    await f.takeOver();
    await worlds.trash(f.world, f.world.owner, id);
    expect(await f.push(id)).toEqual({ kind: "waiting", code: "seriesChanged" });
    await f.pass();
    if (between === "change")
      f.holder.fake.putEvent(calendar, f.moved(DAY, { alertMinutes: 25, description: "Newer" }));
    if (between === "delete") f.deleteDay(DAY);
    expect(await f.push(id)).toEqual({ kind: "sent", operation: "delete" });
    expect(at(f, calendar)).toBeNull();
    expect(await kept(f)).toEqual({ [DAY]: { alertMinutes: 25, description: text, url: null } });
    await worlds.restore(f.world, f.world.owner, id);
    const kinds = await settle(() => f.push(id), f.pass);
    expect({ last: kinds.at(-1), at: at(f, calendar), shown: await f.shown() }).toEqual({
      last: "sent",
      at: { name, timeFrom: "10:00", place: "Room A", description: text, alertMinutes: 25 },
      shown: [`10:00 ${name}`],
    });
    expect(await kept(f)).toEqual({});
  });
});
