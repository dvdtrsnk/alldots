import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem, runDetachedAsSystem } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CalendarSyncProviderError, type CalendarSyncAdapter, type RemoteEvent } from "../calendar/sync/adapter.js";
import type { BoundChange } from "../calendar/sync/boundEventSync.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import { boundEventWorlds, exceptionOf, weekly, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The exceptions of a bound series that another remote series replaces in its binding: what their days show in the
// space when a pass ends between two of its steps, when a push meets the replacement, and when the provider tells less
// than every deleted exception and excluded day.

interface Hooks {
  before: ((change: BoundChange) => Promise<unknown> | undefined) | null;
  after: ((change: BoundChange) => Promise<unknown> | undefined) | null;
}
const HOOKS = vi.hoisted((): Hooks => ({ before: null, after: null }));
vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      await HOOKS.before?.(args[1]);
      const outcome = await original.applyBoundChangeInSpace(...args);
      await HOOKS.after?.(args[1]);
      return outcome;
    },
  };
});

/** Runs `step` once, around the space step of the first change of `kind` (any without one). */
function once(point: "before" | "after", kind: BoundChange["kind"] | null, step: () => Promise<unknown>): void {
  HOOKS[point] = (change) => {
    if (kind !== null && change.kind !== kind) return undefined;
    HOOKS[point] = null;
    return step();
  };
}

const stop = () => Promise.reject(new Error("the worker stopped"));

pinServerDay("2026-12-01");
const DAY = "2026-12-09";
const DAY2 = "2026-12-16";
/** Outside the sync window. */
const LATE_DAY = "2029-12-05";
const UID = { icalUid: "weekly@provider.example" };
const ELEVEN = { timeFrom: "11:00", timeTo: "11:30" };

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;
beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});
afterEach(() => {
  HOOKS.before = null;
  HOOKS.after = null;
});
afterAll(async () => {
  await pool.end();
});

const series = (id: string, fields: Parameters<typeof weekly>[1] = {}) => weekly(id, fields, UID);
const exc = (of: string, day: string, fields: Parameters<typeof exceptionOf>[2] = {}) =>
  exceptionOf(of, day, fields, UID);

/** `a`'s series `weekly` with `exceptions`, attached to the space. */
async function bind(exceptions: RemoteEvent[], master = series("weekly")) {
  const world = await worlds.newWorld();
  const { a } = world;
  const eventId = await worlds.attachRemote(world, a, master, { others: exceptions });
  const itemOf = async (day: string) => {
    const found = (await worlds.occurrencesOf(eventId)).find(
      ({ properties: { recurrenceId } }) => typeof recurrenceId === "string" && recurrenceId.startsWith(day),
    );
    if (found === undefined) throw new Error(`The space has no item of ${day}`);
    return found.id;
  };
  const shown = async (day: string) =>
    (await worlds.timeline(world, world.owner, day, day)).map(
      (entry) => `${entry.timeFrom ?? "-"}${entry.status === "cancelled" ? " cancelled" : ""}`,
    );
  const ids = async () => (await worlds.boundStates(a)).map((state) => state.remoteId);
  return { world, a, eventId, itemOf, shown, ids };
}
type Bound = Awaited<ReturnType<typeof bind>>;

/** The provider deletes the series `from` with its exceptions and has `events` instead. */
function replace(a: Person, from: string, events: RemoteEvent[]): void {
  for (const { remoteId, seriesRemoteId } of a.fake.events("work")) {
    if (seriesRemoteId === from || remoteId === from) a.fake.deleteEvent("work", remoteId);
  }
  for (const event of events) a.fake.putEvent("work", event);
}

/** Replaces parts of the provider's adapter; the answer puts it back. */
function adapt(a: Person, change: (adapter: CalendarSyncAdapter) => Partial<CalendarSyncAdapter>): () => void {
  const adapter = a.fake.adapter();
  const spy = vi.spyOn(a.fake, "registry").mockReturnValue({ imap: () => ({ ...adapter, ...change(adapter) }) });
  return () => spy.mockRestore();
}

/** The provider names a deleted series alone, not its exceptions. */
const unlisted = (a: Person) =>
  adapt(a, (adapter) => ({
    fetchChanges: async (...args) => {
      const changes = await adapter.fetchChanges(...args);
      return { ...changes, deletions: changes.deletions.filter((id) => !/-\d{4}-\d\d-\d\d$/.test(id)) };
    },
  }));

/** A fetch names the excluded days of the window only. */
const windowed = (a: Person, more: (adapter: CalendarSyncAdapter) => Partial<CalendarSyncAdapter> = () => ({})) =>
  adapt(a, (adapter) => ({
    fetchChanges: async (...args) => {
      const changes = await adapter.fetchChanges(...args);
      const upserts = changes.upserts.map((event) => {
        const kept = (event.fields.exceptionDates ?? []).filter((start) => start < "2028-12-02");
        return { ...event, fields: { ...event.fields, exceptionDates: kept.length === 0 ? null : kept } };
      });
      return { ...changes, upserts };
    },
    ...more(adapter),
  }));

/** What the new series says of `DAY`, what the space shows of it then, and the remote events bound to it. */
const OUTCOMES = [
  { what: "plain", fields: {}, others: [], shown: ["09:00"], ids: ["second"] },
  {
    what: "excluded",
    fields: { exceptionDates: [`${DAY}T09:00`] },
    others: [],
    shown: ["10:00 cancelled"],
    ids: ["second"],
  },
  {
    what: "overridden",
    fields: {},
    others: [exc("second", DAY, ELEVEN)],
    shown: ["11:00"],
    ids: ["second", `second-${DAY}`],
  },
];
const trash = ({ world, a }: Bound, itemId: string) =>
  worlds.as(world, a, () =>
    createChokePoint(pool).softDeleteItem(world.eventsDatabaseId, itemId, a.userId, { writerKind: "user" }),
  );

describe("a takeover that a pass or a push meets half done", () => {
  it.each(OUTCOMES.slice(0, 2))(
    "sets back or cancels an exception the provider did not list after the pass stopped, day $what",
    async (given) => {
      const bound = await bind([exc("weekly", DAY)]);
      unlisted(bound.a);
      replace(bound.a, "weekly", [series("second", given.fields)]);
      once("before", null, stop);
      await expect(worlds.pass(bound.a)).rejects.toThrow("the worker stopped");
      await worlds.pass(bound.a);
      await worlds.pass(bound.a);
      expect({ shown: await bound.shown(DAY), ids: await bound.ids() }).toEqual({ shown: given.shown, ids: given.ids });
    },
  );

  it("sets back the exceptions the provider did not list after another pass superseded the first", async () => {
    const bound = await bind([exc("weekly", DAY), exc("weekly", DAY2)]);
    const { a } = bound;
    unlisted(a);
    replace(a, "weekly", [series("second")]);
    once("before", null, () => runDetachedAsSystem("test", () => worlds.pass(a)));
    await expect(worlds.pass(a)).rejects.toThrow("superseded");
    await worlds.pass(a);
    expect([await bound.shown(DAY), await bound.shown(DAY2)]).toEqual([["09:00"], ["09:00"]]);
    expect(await bound.ids()).toEqual(["second"]);
  });

  it("sets the day back when a push stores its write only after the pass", async () => {
    const bound = await bind([exc("weekly", DAY)]);
    const { world, a } = bound;
    const item = await bound.itemOf(DAY);
    await worlds.edit(world, a, item, { place: "Terrace" });
    a.fake.beforeNextPutAnswer = async () => {
      replace(a, "weekly", [series("second")]);
      await worlds.pass(a);
    };
    expect(await worlds.push(world, a, item)).toEqual({ kind: "superseded" });
    await worlds.push(world, a, item);
    await worlds.pass(a);
    expect(await bound.shown(DAY)).toEqual(["09:00"]);
  });

  it("keeps the day's new exception when the old one still waited for a push", async () => {
    const bound = await bind([exc("weekly", DAY)]);
    const { world, a } = bound;
    const item = await bound.itemOf(DAY);
    await worlds.edit(world, a, item, { place: "Terrace" });
    replace(a, "weekly", [series("second")]);
    await worlds.pass(a);
    a.fake.putEvent("work", exc("second", DAY, { timeFrom: "15:00", timeTo: "15:30" }));
    await worlds.pass(a);
    await worlds.push(world, a, item);
    expect(await bound.shown(DAY)).toEqual(["15:00"]);
    await worlds.pass(a);
    expect(await bound.shown(DAY)).toEqual(["15:00"]);
  });

  it("sends a trash to the new series' override when the takeover overtakes its push", async () => {
    const bound = await bind([exc("weekly", DAY)]);
    const { world, a } = bound;
    const item = await bound.itemOf(DAY);
    await trash(bound, item);
    const restore = adapt(a, (adapter) => ({
      deleteEvent: async (...args) => {
        restore();
        replace(a, "weekly", [series("second"), exc("second", DAY, ELEVEN)]);
        await worlds.pass(a);
        return adapter.deleteEvent(...args);
      },
    }));
    await worlds.push(world, a, item);
    await worlds.push(world, a, item);
    expect(a.fake.events("work").map((event) => event.remoteId)).toEqual(["second", "unrelated"]);
  });

  it.each([
    // The override's content is that of the exception the item was before.
    { what: "cancelled", exceptionDates: [`${DAY}T09:00`], time: { timeFrom: "10:00", timeTo: "10:30" } },
    { what: "cancelled", exceptionDates: [`${DAY}T09:00`], time: ELEVEN },
    { what: "set back", exceptionDates: null, time: { timeFrom: "10:00", timeTo: "10:30" } },
  ])(
    "shows the new override at $time.timeFrom on an item $what by a pass that kept its state",
    async ({ exceptionDates, time }) => {
      const bound = await bind([exc("weekly", DAY)]);
      const { a } = bound;
      a.fake.deleteEvent("work", `weekly-${DAY}`);
      a.fake.putEvent("work", series("weekly", { exceptionDates }));
      once("after", "cancel", stop);
      await expect(worlds.pass(a)).rejects.toThrow("the worker stopped");
      replace(a, "weekly", [series("second"), exc("second", DAY, time)]);
      await worlds.pass(a);
      expect(await bound.shown(DAY)).toEqual([time.timeFrom]);
    },
  );

  it("sets back an exception whose state was not stored with its item", async () => {
    const bound = await bind([]);
    const { a } = bound;
    replace(a, "weekly", [series("second"), exc("second", DAY)]);
    once("after", "create", stop);
    await expect(worlds.pass(a)).rejects.toThrow("the worker stopped");
    expect(await bound.shown(DAY)).toEqual(["10:00"]);
    replace(a, "second", [series("third")]);
    await worlds.pass(a);
    expect(await bound.shown(DAY)).toEqual(["09:00"]);
  });

  it("reads the series whose Event the new one takes over when two deleted ones have its UID", async () => {
    const { world, a, eventId, itemOf } = await bind([exc("weekly", LATE_DAY)]);
    const item = await itemOf(LATE_DAY);
    const ownerUserId = world.owner.userId;
    const space = await createSpace(pool, { ownerUserId, name: "Second" });
    await updateSpace(pool, { actorUserId: ownerUserId, spaceId: space, update: { timezone: "Europe/Prague" } });
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, space, a.userId, "editor")),
    );
    const events = await worlds.inTenant(space, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
    if (events === null) throw new Error("The space has no Events database");
    const other = { ...world, space, eventsDatabaseId: events.id };
    const otherId = await worlds.attachRemote(other, a, series("zz"), { others: [exc("zz", LATE_DAY)] });
    const [exception] = await worlds.occurrencesOf(otherId);
    if (exception === undefined) throw new Error("The series has no exception");
    windowed(a);
    replace(a, "zz", []);
    replace(a, "weekly", [series("new", { exceptionDates: [`${LATE_DAY}T09:00`] })]);
    await worlds.passUntilDecided(a);
    const cancelled = async (id: string) => (await worlds.stored(id)).properties.cancelled ?? false;
    expect(await Promise.all([eventId, item].map(cancelled))).toEqual([false, true]);
    // The member has the event in another copy, so the Event that got none loses its source only.
    expect(await Promise.all([otherId, exception.id].map(cancelled))).toEqual([false, false]);
    expect(await worlds.bindings(other, otherId)).toMatchObject([{ role: "sourceOfTruth", state: "ended" }]);
  });

  it("sets an exception back to a day the space's series gets in the same pass", async () => {
    const recurrenceRule = "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z";
    const bound = await bind([exc("weekly", DAY)], series("weekly", { recurrenceRule }));
    replace(bound.a, "weekly", [series("second")]);
    await worlds.pass(bound.a);
    expect(await bound.shown(DAY)).toEqual(["09:00"]);
  });
});

describe("a series that takes over a binding", () => {
  it.each(OUTCOMES)("decides the day of an exception the provider did not list, day $what", async (given) => {
    const bound = await bind([exc("weekly", DAY)]);
    unlisted(bound.a);
    replace(bound.a, "weekly", [series("second", given.fields), ...given.others]);
    await worlds.pass(bound.a);
    expect({ shown: await bound.shown(DAY), ids: await bound.ids() }).toEqual({ shown: given.shown, ids: given.ids });
  });

  it.each(OUTCOMES)("decides the day of a listed exception after the pass stopped, day $what", async (given) => {
    const bound = await bind([exc("weekly", DAY)]);
    replace(bound.a, "weekly", [series("second", given.fields), ...given.others]);
    once("before", null, stop);
    await expect(worlds.pass(bound.a)).rejects.toThrow("the worker stopped");
    expect(await bound.shown(DAY)).toEqual(["10:00"]);
    await worlds.pass(bound.a);
    expect({ shown: await bound.shown(DAY), ids: await bound.ids() }).toEqual({ shown: given.shown, ids: given.ids });
  });

  it.each([
    { what: "starts at 11:00", fields: ELEVEN, shown: ["11:00"] },
    {
      what: "starts at 11:00 and excludes the day",
      fields: { ...ELEVEN, exceptionDates: [`${DAY}T11:00`] },
      shown: ["10:00 cancelled"],
    },
    {
      what: "has a rule without the day",
      fields: { recurrenceRule: "FREQ=WEEKLY;BYDAY=WE;UNTIL=20261203T000000Z" },
      shown: ["10:00 cancelled"],
    },
    { what: "is a single Event", fields: { recurrenceRule: null }, shown: [] },
  ])("sets back or cancels the day when it $what", async ({ fields, shown }) => {
    const bound = await bind([exc("weekly", DAY)]);
    const item = await bound.itemOf(DAY);
    replace(bound.a, "weekly", [series("second", fields)]);
    await worlds.pass(bound.a);
    expect(await bound.shown(DAY)).toEqual(shown);
    expect((await worlds.stored(item)).properties.cancelled ?? null).toBe(shown[0] === "11:00" ? null : true);
    expect((await worlds.stored(bound.eventId)).properties.cancelled ?? null).toBeNull();
  });

  it.each(
    [
      { day: DAY, moved: LATE_DAY },
      { day: LATE_DAY, moved: DAY },
    ].flatMap((given) => [true, false].map((excluded) => ({ ...given, excluded }))),
  )(
    "is read around both days of an exception of $day moved to $moved, excluded: $excluded",
    async ({ day, moved, excluded }) => {
      const bound = await bind([exc("weekly", day, { date: moved })]);
      const item = await bound.itemOf(day);
      windowed(bound.a);
      replace(bound.a, "weekly", [series("second", { exceptionDates: excluded ? [`${day}T09:00`] : null })]);
      await worlds.pass(bound.a);
      expect((await worlds.stored(item)).properties).toMatchObject(
        excluded ? { date: moved, cancelled: true } : { date: day, timeFrom: "09:00", occurrenceDate: day },
      );
    },
  );

  it.each(["gone", "invalidResponse", "providerUnavailable"] as const)(
    "decides a day outside the window when it is read as %s",
    async (code) => {
      const bound = await bind([exc("weekly", LATE_DAY)]);
      const item = await bound.itemOf(LATE_DAY);
      const restore = windowed(bound.a, (adapter) => ({
        getEvent: (calendar, ref, options) => {
          if (ref.remoteId !== "second") return adapter.getEvent(calendar, ref, options);
          return code === "gone" ? Promise.resolve(null) : Promise.reject(new CalendarSyncProviderError(code));
        },
      }));
      replace(bound.a, "weekly", [series("second")]);
      if (code === "providerUnavailable") {
        await expect(worlds.pass(bound.a)).rejects.toMatchObject({ code });
        expect(await bound.ids()).toEqual(["weekly", `weekly-${LATE_DAY}`]);
        restore();
      }
      await worlds.pass(bound.a);
      expect((await worlds.stored(item)).properties).toMatchObject(
        code === "providerUnavailable" ? { timeFrom: "09:00" } : { timeFrom: "10:00", cancelled: true },
      );
    },
  );

  it("gets a waiting change on its override", async () => {
    const bound = await bind([exc("weekly", DAY)]);
    const { world, a } = bound;
    const item = await bound.itemOf(DAY);
    await worlds.edit(world, a, item, { place: "Terrace" });
    replace(a, "weekly", [series("second"), exc("second", DAY, ELEVEN)]);
    await worlds.pass(a);
    expect(await worlds.push(world, a, item)).toMatchObject({ kind: "merged", overwritten: [] });
    expect((await worlds.stored(item)).properties).toMatchObject({ timeFrom: "11:00", place: "Terrace" });
    expect(a.fake.event("work", `second-${DAY}`).fields).toMatchObject({ timeFrom: "11:00", place: "Terrace" });
  });

  it("gets a waiting trash on its override", async () => {
    const bound = await bind([exc("weekly", DAY)]);
    const item = await bound.itemOf(DAY);
    await trash(bound, item);
    replace(bound.a, "weekly", [series("second"), exc("second", DAY, ELEVEN)]);
    await worlds.pass(bound.a);
    await worlds.push(bound.world, bound.a, item);
    expect(bound.a.fake.events("work").map((event) => event.remoteId)).toEqual(["second", "unrelated"]);
  });
});
