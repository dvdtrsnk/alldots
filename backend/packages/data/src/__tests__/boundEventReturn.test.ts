import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { detachUserFromSpaceEventBindings } from "../calendar/calendarBindingStore.js";
import type { CalendarSyncAdapter } from "../calendar/sync/adapter.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { changeSpaceMemberRole } from "../tenancy/spaceMembers.js";
import { syncedEventId } from "../testSupport/accountCalendarFixture.js";
import {
  boundEventWorlds,
  exceptionOf,
  lunch,
  weekly,
  type BoundWorld,
  type Person,
} from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A space Event that the deletion of its source's copy cancelled comes back when that copy does.

/** Run once: when a pass looked its copies up, before it takes an Event back, and after that, before the pairing. */
let afterLookup: (() => Promise<void>) | null = null;
let beforeReturn: (() => Promise<void>) | null = null;
let afterReturn: (() => Promise<void>) | null = null;

vi.mock("../calendar/sync/boundEventPairing.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPairing.js")>();
  return {
    ...original,
    findSpaceEventsByUid: async (...args: Parameters<typeof original.findSpaceEventsByUid>) => {
      const found = await original.findSpaceEventsByUid(...args);
      const hook = afterLookup;
      afterLookup = null;
      await hook?.();
      return found;
    },
  };
});

vi.mock("../calendar/sync/boundEventReturn.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventReturn.js")>();
  return {
    ...original,
    returnCancelledEvent: async (...args: Parameters<typeof original.returnCancelledEvent>) => {
      const before = beforeReturn;
      beforeReturn = null;
      await before?.();
      const returned = await original.returnCancelledEvent(...args);
      const hook = afterReturn;
      afterReturn = null;
      await hook?.();
      return returned;
    },
  };
});

pinServerDay("2026-12-01");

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
  afterLookup = null;
  beforeReturn = null;
  afterReturn = null;
  vi.restoreAllMocks();
});

afterAll(async () => {
  await pool.end();
});

describe("a single event", () => {
  it.each(["lunch", "again"])("comes back as the space has it with the member's copy %s", async (remoteId) => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const eventId = await worlds.attachRemote(world, a, lunch("lunch"));
    await worlds.edit(world, owner, eventId, { place: "Roof" });
    await worlds.push(world, a, eventId);
    await worlds.setOwn(world, owner, eventId, { alertMinutes: 45 });
    a.fake.deleteEvent("work", "lunch");
    await worlds.settle(world, [a]);
    expect(await worlds.isCancelled(eventId)).toBe(true);
    expect(await worlds.active(world, eventId)).toEqual([]);

    a.fake.putEvent("work", lunch(remoteId, { place: "Roof" }));
    await worlds.settle(world, [a]);

    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect(await worlds.active(world, eventId)).toEqual(["a work sourceOfTruth"]);
    expect(await worlds.readAs(world, owner, eventId)).toMatchObject({
      name: "Lunch",
      place: "Roof",
      timeFrom: "12:00",
      alertMinutes: 45,
    });
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
  });
});

/** `a`'s single event, attached to a space whose members may change it, and deleted: the Event is cancelled. */
async function cancelledLunch() {
  const world = await worlds.newWorld();
  await worlds.writeThrough(world, world.a, true);
  const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
  world.a.fake.deleteEvent("work", "lunch");
  await worlds.settle(world, [world.a]);
  expect(await worlds.isCancelled(eventId)).toBe(true);
  return { world, eventId };
}

describe("a series", () => {
  const SPACE_UID = "weekly@provider.example";
  const OWN_UID = "own@provider.example";
  const [FIRST, OFF, THEIR_OFF, CHANGED, KEPT] = ["12-02", "12-09", "12-16", "12-23", "12-30"].map(
    (day) => `2026-${day}`,
  ) as [string, string, string, string, string];
  /** Outside the sync window. */
  const FAR = "2028-12-06";
  const starts = (...days: string[]) => days.map((day) => `${day}T09:00`);

  /** A fetch names the excluded days of the window only. */
  function windowed(a: Person): void {
    const adapter = a.fake.adapter();
    const fetchChanges: CalendarSyncAdapter["fetchChanges"] = async (...args) => {
      const changes = await adapter.fetchChanges(...args);
      const upserts = changes.upserts.map((event) => {
        const kept = (event.fields.exceptionDates ?? []).filter((start) => start < "2028-12-02");
        return { ...event, fields: { ...event.fields, exceptionDates: kept.length === 0 ? null : kept } };
      });
      return { ...changes, upserts };
    };
    vi.spyOn(a.fake, "registry").mockReturnValue({ imap: () => ({ ...adapter, fetchChanges }) });
  }

  const shown = async (world: BoundWorld): Promise<string[]> =>
    (await worlds.timeline(world, world.owner, FIRST, KEPT)).map(
      (entry) => `${entry.date} ${entry.timeFrom ?? "-"}${entry.status === "cancelled" ? " cancelled" : ""}`,
    );

  /**
   * `a`'s series, whose copy is the source under the Event's UID or, once merged, under its own, and which `b` follows.
   * Before the deletion of the whole series, `a`'s calendar cancelled the days `OFF` and `FAR` and `b`'s the day
   * `THEIR_OFF`.
   */
  async function cancelledSeries(merged: boolean) {
    const world = await worlds.newWorld();
    const { a, b } = world;
    windowed(a);
    await worlds.writeThrough(world, a, true);
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, { icalUid: SPACE_UID }));
    const [calendar, icalUid] = merged ? ["other", OWN_UID] : ["work", SPACE_UID];
    if (merged) {
      a.fake.removeCalendar("work");
      await worlds.pass(a);
      a.fake.putEvent("other", weekly("weekly", {}, { icalUid }));
      await worlds.pass(a);
      await worlds.acceptMerge(a, seriesId);
    }
    b.fake.putEvent("work", weekly("theirs", {}, { icalUid: SPACE_UID }));
    for (const day of [OFF, KEPT, FAR]) a.fake.putEvent(calendar, exceptionOf("weekly", day, {}, { icalUid }));
    await worlds.settle(world, [a, b]);
    await worlds.openOccurrence(world, world.owner, seriesId, THEIR_OFF);

    b.fake.putEvent("work", weekly("theirs", { exceptionDates: starts(THEIR_OFF) }, { icalUid: SPACE_UID }));
    for (const day of [OFF, FAR]) a.fake.deleteEvent(calendar, `weekly-${day}`);
    a.fake.putEvent(calendar, weekly("weekly", { exceptionDates: starts(OFF, FAR) }, { icalUid }));
    await worlds.settle(world, [a, b]);
    const live = [`${FIRST} 09:00`, `${OFF} 10:00 cancelled`, `${THEIR_OFF} 09:00 cancelled`];
    expect(await shown(world)).toEqual([...live, `${CHANGED} 09:00`, `${KEPT} 10:00`]);

    for (const { remoteId } of a.fake.events(calendar)) a.fake.deleteEvent(calendar, remoteId);
    await worlds.settle(world, [a, b]);
    expect(await worlds.isCancelled(seriesId)).toBe(true);
    expect(await worlds.active(world, seriesId)).toEqual([]);

    const items = await worlds.occurrencesOf(seriesId);
    expect(items.map(({ properties }) => properties.cancelled)).toEqual(items.map(() => true));

    /** The provider has the series again, without the day `b` took off and with another time on the day `CHANGED`. */
    const putBack = (): void => {
      a.fake.putEvent(calendar, weekly("again", { exceptionDates: starts(OFF, FAR) }, { icalUid }));
      a.fake.putEvent(calendar, exceptionOf("again", KEPT, {}, { icalUid }));
      a.fake.putEvent(calendar, exceptionOf("again", CHANGED, { timeFrom: "11:00", timeTo: "11:30" }, { icalUid }));
    };
    return { world, seriesId, calendar, putBack, live };
  }

  const itemOf = async (seriesId: string, day: string) =>
    (await worlds.occurrencesOf(seriesId)).find(({ properties }) => properties.date === day);

  it.each([
    { copy: "its copy", merged: false, stopped: false },
    { copy: "its copy", merged: false, stopped: true },
    { copy: "a merged copy", merged: true, stopped: false },
    { copy: "a merged copy", merged: true, stopped: true },
  ])("comes back with $copy, only the days cancelled before stay so, stopped in between: $stopped", async (given) => {
    const { world, seriesId, calendar, putBack, live } = await cancelledSeries(given.merged);
    const { a, b } = world;
    putBack();
    if (given.stopped) {
      afterReturn = () => Promise.reject(new Error("The worker stopped"));
      await expect(worlds.pass(a)).rejects.toThrow("The worker stopped");
      expect(await worlds.isCancelled(seriesId)).toBe(false);
      expect(await worlds.active(world, seriesId)).toEqual([]);
    }
    await worlds.pass(a);
    expect(await worlds.active(world, seriesId)).toEqual([`a ${calendar} sourceOfTruth`]);
    await worlds.settle(world, [a, b]);

    expect(await worlds.isCancelled(seriesId)).toBe(false);
    expect(await shown(world)).toEqual([...live, `${CHANGED} 11:00`, `${KEPT} 10:00`]);
    expect((await itemOf(seriesId, FAR))?.properties.cancelled).toBe(true);
    expect((await worlds.active(world, seriesId)).sort()).toEqual([`a ${calendar} sourceOfTruth`, "b work observer"]);
    for (const person of [a, b]) expect(await worlds.personalEventCount(person, "Weekly")).toBe(0);
    expect(JSON.stringify(await worlds.readBindings(world, b, seriesId))).not.toContain(OWN_UID);
  });
});

describe("a series in between", () => {
  const [FIRST, SECOND, THIRD, FOURTH] = ["2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23"] as const;

  it.each([
    { times: {}, start: "09:00" },
    { times: { timeFrom: "10:00", timeTo: "10:30" }, start: "10:00" },
  ])(
    "comes back with a copy at $start on the days that one has, also on one first opened while cancelled",
    async (copy) => {
      const world = await worlds.newWorld();
      const { a, owner } = world;
      const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
      for (const day of [FIRST, SECOND]) await worlds.openOccurrence(world, owner, seriesId, day);
      a.fake.deleteEvent("work", "weekly");
      await worlds.settle(world, [a]);
      for (const day of [THIRD, FOURTH]) await worlds.openOccurrence(world, owner, seriesId, day);
      const cancelledDays = async () =>
        (await worlds.occurrencesOf(seriesId))
          .filter(({ properties }) => properties.cancelled === true)
          .map(({ properties }) => properties.date)
          .sort();
      expect(await cancelledDays()).toEqual([FIRST, SECOND, THIRD, FOURTH]);

      const exceptionDates = [SECOND, FOURTH].map((day) => `${day}T${copy.start}`);
      a.fake.putEvent(
        "work",
        weekly("again", { ...copy.times, exceptionDates }, { icalUid: "weekly@provider.example" }),
      );
      await worlds.settle(world, [a]);
      expect(await worlds.isCancelled(seriesId)).toBe(false);
      expect(await cancelledDays()).toEqual([SECOND, FOURTH]);
    },
  );

  it("comes back on a day that only the space's own rule has", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    await worlds.writeThrough(world, a, true);
    const { seriesId, remoteId } = await worlds.attachOwnRecurrence(world, a);
    const copy = a.fake.event("work", remoteId);
    a.fake.deleteEvent("work", remoteId);
    await worlds.pass(a);
    await worlds.edit(world, owner, seriesId, { recurrence: { kind: "weekdays", days: ["wed", "thu"] } });
    const own = "2026-12-10";
    for (const day of [SECOND, own]) await worlds.openOccurrence(world, owner, seriesId, day);
    await worlds.settle(world, [a]);
    expect(await worlds.isCancelled(seriesId)).toBe(true);

    a.fake.putEvent("work", copy);
    await worlds.settle(world, [a]);
    expect((await worlds.timeline(world, owner, SECOND, own)).map(({ date, status }) => [date, status])).toEqual([
      [SECOND, null],
      [own, null],
    ]);
  });

  it("comes back with a copy that a pass looked up before the cancellation and binds after it", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const icalUid = "weekly@provider.example";
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"));
    const second = await worlds.secondAccount(a, "second");
    a.fake.deleteEvent("work", "weekly");
    for (const person of [a, second, a]) await worlds.pass(person);
    expect(await worlds.isCancelled(seriesId)).toBe(false);
    second.fake.putEvent("second", weekly("moved", {}, { icalUid }));
    second.fake.putEvent("second", exceptionOf("moved", THIRD, {}, { icalUid }));
    afterLookup = () => runDetachedAsSystem("test", () => worlds.pass(a));
    await worlds.pass(second);
    expect(await worlds.isCancelled(seriesId)).toBe(true);
    await worlds.settle(world, [a, second]);

    expect(await worlds.isCancelled(seriesId)).toBe(false);
    expect(await worlds.active(world, seriesId)).toEqual(["a second sourceOfTruth"]);
    expect((await worlds.timeline(world, world.owner, SECOND, THIRD)).map(({ timeFrom }) => timeFrom)).toEqual([
      "09:00",
      "10:00",
    ]);
    expect(await worlds.personalEventCount(a, "Weekly")).toBe(0);
  });
});

describe("another member's copy is read", () => {
  it("before the Event is back: the member's copy follows the Event of that one", async () => {
    const { world, eventId } = await cancelledLunch();
    const { a, b } = world;
    let otherId = "";
    beforeReturn = async () => {
      otherId = await runDetachedAsSystem("test", () => worlds.attachRemote(world, b, lunch("theirs")));
    };
    a.fake.putEvent("work", lunch("again"));
    await worlds.settle(world, [a, b]);

    expect(otherId).not.toBe(eventId);
    expect(await worlds.isCancelled(eventId)).toBe(true);
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect((await worlds.active(world, otherId)).sort()).toEqual(["a work observer", "b work sourceOfTruth"]);
  });

  it("once the Event is back and before the member's is paired: it is the source, which the member's follows", async () => {
    const { world, eventId } = await cancelledLunch();
    const { a, b } = world;
    afterReturn = async () => {
      b.fake.putEvent("work", lunch("theirs"));
      await runDetachedAsSystem("test", () => worlds.pass(b));
    };
    a.fake.putEvent("work", lunch("again"));
    await worlds.settle(world, [a, b]);

    expect(await worlds.isCancelled(eventId)).toBe(false);
    expect((await worlds.active(world, eventId)).sort()).toEqual(["a work observer", "b work sourceOfTruth"]);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);
  });
});

it("forgets what was cancelled with the user it belonged to", async () => {
  const { world, eventId } = await cancelledLunch();
  const { space, a } = world;
  const stored = async () => {
    const { rows } = await admin.query<{ user_id: string | null; kept: boolean }>(
      "SELECT user_id, cancellation IS NOT NULL AS kept FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2",
      [space, eventId],
    );
    return rows;
  };
  expect(await stored()).toEqual([{ user_id: a.userId, kept: true }]);
  await runInTenant(space, () =>
    withTransaction(pool, (client) => detachUserFromSpaceEventBindings(client, space, a.userId)),
  );
  expect(await stored()).toEqual([{ user_id: null, kept: false }]);
});

describe("the Event stays as it is", () => {
  it("in the trash, when it is trashed before the copy is paired", async () => {
    const { world, eventId } = await cancelledLunch();
    const { a, owner } = world;
    a.fake.putEvent("work", lunch("again"));
    afterReturn = async () => {
      await runDetachedAsSystem("test", () => worlds.trash(world, owner, eventId));
    };
    await worlds.settle(world, [a]);

    expect(await worlds.stored(eventId)).toMatchObject({ deleted: true });
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(1);
  });

  const invitation = {
    organizer: { email: "boss@example.test", name: null, role: null, status: null },
    attendees: [{ email: "me@example.test", name: null, role: null, status: "NEEDS-ACTION" }],
  };
  const COPIES: Record<string, (world: BoundWorld) => Promise<void>> = {
    "of a member who is a viewer by now": async ({ space, owner, a }) => {
      const change = { actorUserId: owner.userId, spaceId: space, memberUserId: a.userId, role: "viewer" } as const;
      await runAsSystem("test", () => changeSpaceMemberRole(pool, change));
      a.fake.putEvent("work", lunch("again"));
    },
    "in a read-only calendar": ({ a }) => {
      a.fake.putEvent("feed", lunch("again"));
      return Promise.resolve();
    },
    "that is an invitation": ({ a }) => {
      a.fake.putEvent("work", { ...lunch("again"), ...invitation });
      return Promise.resolve();
    },
  };
  it.each(Object.entries(COPIES))("cancelled with a copy %s", async (_what, putCopy) => {
    const { world, eventId } = await cancelledLunch();
    const { a } = world;
    await putCopy(world);
    await worlds.settle(world, [a]);

    expect(await worlds.isCancelled(eventId)).toBe(true);
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(1);
  });

  it("cancelled when the space has another live Event with the UID, which the copy follows", async () => {
    const { world, eventId } = await cancelledLunch();
    const { a, b } = world;
    const otherId = await worlds.attachRemote(world, b, lunch("theirs"));
    expect(otherId).not.toBe(eventId);
    a.fake.putEvent("work", lunch("again"));
    await worlds.settle(world, [a, b]);

    expect(await worlds.isCancelled(eventId)).toBe(true);
    expect(await worlds.active(world, eventId)).toEqual([]);
    expect((await worlds.active(world, otherId)).sort()).toEqual(["a work observer", "b work sourceOfTruth"]);
  });
});

it("comes back with the copy the member can write to, whatever else of its UID the pass brings", async () => {
  const { world, eventId } = await cancelledLunch();
  const { a } = world;
  a.fake.putEvent("feed", lunch("listed"));
  a.fake.putEvent("other", lunch("again"));
  await worlds.settle(world, [a]);

  expect(await worlds.isCancelled(eventId)).toBe(false);
  expect((await worlds.active(world, eventId)).sort()).toEqual(["a other sourceOfTruth"]);
});

it.each(["work", "spare"])(
  "brings back, of two Events, the one whose copy was in %s, where the new one is",
  async (calendar) => {
    const world = await worlds.newWorld();
    const { a } = world;
    a.fake.putEvent("spare", lunch("twin"));
    const eventId = await worlds.attachRemote(world, a, lunch("lunch"));
    const other = await worlds.newWorld();
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, other.space, a.userId, "editor")),
    );
    const otherId = await worlds.attach(other, a, await syncedEventId(admin, a.tenantId, "twin"));
    a.fake.deleteEvent("work", "lunch");
    a.fake.deleteEvent("spare", "twin");
    await worlds.settle([world, other], [a]);
    expect([await worlds.isCancelled(eventId), await worlds.isCancelled(otherId)]).toEqual([true, true]);

    a.fake.putEvent(calendar, lunch("again"));
    await worlds.settle([world, other], [a]);
    const isFirst = calendar === "work";
    expect([await worlds.isCancelled(eventId), await worlds.isCancelled(otherId)]).toEqual([!isFirst, isFirst]);
    expect(await worlds.active({ ...(isFirst ? world : other), a }, isFirst ? eventId : otherId)).toEqual([
      `a ${calendar} sourceOfTruth`,
    ]);
  },
);
