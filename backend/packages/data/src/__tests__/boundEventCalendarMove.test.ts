import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CalendarSyncReauthorizationRequiredError, type RemoteEventFields } from "../calendar/sync/adapter.js";
import { MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { SERIES_CHANGED_PUSH_CODE, SERIES_HIDDEN_PUSH_CODE } from "../calendar/sync/eventPushStore.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  hiddenEvent,
  remoteEvent,
  runAccountSyncPass,
  runQueuedPairingJobs,
  withoutDeletions,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { actWhileParked } from "../testSupport/lockWaitFixtures.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// The source member's event leaves the calendar it is bound to: into another of their calendars, where the binding
// goes with it and so does what the member and the space changed meanwhile, or away, which cancels the space Event.

const mocks = vi.hoisted((): { stopsAfterMove: boolean } => ({ stopsAfterMove: false }));

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    // Ends the pass once the space's transaction that took the deleted master or single Event committed.
    applyBoundChangeInSpace: async (...args: Parameters<typeof original.applyBoundChangeInSpace>) => {
      const outcome = await original.applyBoundChangeInSpace(...args);
      const [, { kind, live }] = args;
      if (mocks.stopsAfterMove && kind === "cancel" && original.seriesRemoteIdOf(live.row) === null) {
        mocks.stopsAfterMove = false;
        throw new Error("The process ended");
      }
      return outcome;
    },
  };
});

pinServerDay("2026-12-01");

const UID = "lunch@provider.example";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const lunch = (remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, etag = remoteId) =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid: UID, etag: `"${etag}"` },
  );

/**
 * `a`, who lets others write through their calendar, attached the event of their calendar `work`; `b`'s writable copy is
 * an observer made before any copy of `a`.
 */
async function attachedLunch(options: { privateDetails?: boolean } = {}) {
  const world = await worlds.newWorld();
  const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"), options);
  await worlds.writeThrough(world, world.a, true);
  world.b.fake.putEvent("work", lunch("lunch-b"));
  await worlds.pass(world.b);
  return { world, eventId };
}

const bindingsBrief = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId)).map(
    ({ who, calendar, role, state }) => `${who} ${calendar} ${role} ${state}`,
  );

/** What an attempt to push fails with when it would replace details that nobody has seen. */
const HIDDEN_REFUSAL = "replace details that the provider hides";

/** The push is refused at every attempt, and given up after the last; nothing is written. */
async function expectRefused(world: BoundWorld, person: Person, itemId: string): Promise<void> {
  const written = () => person.fake.writes.filter(({ kind }) => kind !== "get");
  const before = written();
  for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
    await expect(worlds.push(world, person, itemId)).rejects.toThrow(HIDDEN_REFUSAL);
  }
  expect(await worlds.push(world, person, itemId)).toMatchObject({ kind: "failed" });
  expect(await worlds.pushes(world)).toContainEqual({ event_item_id: itemId, status: "failed" });
  expect(written()).toEqual(before);
}

/** The kinds of the notifications about the item, in every tenant. */
async function noticesOf(itemId: string): Promise<string[]> {
  const { rows } = await admin.query("SELECT kind FROM notifications WHERE source_id = $1 ORDER BY kind", [itemId]);
  return z
    .array(z.object({ kind: z.string() }))
    .parse(rows)
    .map(({ kind }) => kind);
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterEach(() => {
  mocks.stopsAfterMove = false;
});

afterAll(async () => {
  await pool.end();
});

describe("the source member moves the event to another writable calendar of the account", () => {
  it.each([
    { title: "seen in one pass", pairedEarlier: false, privateDetails: false },
    { title: "with the new copy paired in an earlier pass", pairedEarlier: true, privateDetails: true },
  ])("keeps the Event and its other bindings, $title", async ({ pairedEarlier, privateDetails }) => {
    const { world, eventId } = await attachedLunch({ privateDetails });
    const before = await worlds.stored(eventId);
    world.a.fake.putEvent("other", lunch("moved"));
    if (pairedEarlier) await worlds.pass(world.a);
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);

    expect(await worlds.stored(eventId)).toEqual(before);
    expect(await worlds.bindings(world, eventId)).toEqual([
      {
        who: "a",
        calendar: "work",
        role: "sourceOfTruth",
        state: "ended",
        writable: true,
        privateDetails,
        merged: false,
      },
      {
        who: "b",
        calendar: "work",
        role: "observer",
        state: "active",
        writable: true,
        privateDetails: true,
        merged: false,
      },
      {
        who: "a",
        calendar: "other",
        role: "sourceOfTruth",
        state: "active",
        writable: true,
        privateDetails,
        merged: false,
      },
    ]);
    expect(await worlds.boundStates(world.a)).toEqual([
      { calendar: "other", remoteId: "moved", spaceEventId: eventId },
    ]);

    world.a.fake.putEvent("other", lunch("moved", { timeFrom: "12:30", timeTo: "13:30" }, "moved-2"));
    await worlds.pass(world.a);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ timeFrom: "12:30", timeTo: "13:30" });
    await worlds.edit(world, world.a, eventId, { place: "Roof" });
    expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("other", "moved").fields).toMatchObject({ place: "Roof", timeFrom: "12:30" });
    expect(await worlds.personalEventCount(world.a, "Lunch")).toBe(0);
  });

  it.each([{ privateDetails: false }, { privateDetails: true }])(
    "applies a change of the new copy that comes in the same pass by the member's choice: $privateDetails",
    async ({ privateDetails }) => {
      const { world, eventId } = await attachedLunch({ privateDetails });
      world.a.fake.putEvent("other", lunch("moved"));
      await worlds.pass(world.a);
      const own = { description: "Agenda", url: "https://agenda.example" };

      // The pass reads the copy as an observer, and the deletion makes it the source before its change is applied.
      world.a.fake.deleteEvent("work", "lunch");
      world.a.fake.putEvent("other", lunch("moved", { ...own, place: "Roof" }, "moved-2"));
      await worlds.pass(world.a);

      const { place, description = null, url = null } = (await worlds.stored(eventId)).properties;
      expect({ place, description, url }).toEqual({
        place: "Roof",
        ...(privateDetails ? { description: null, url: null } : own),
      });
    },
  );

  it("cancels no exception of a series", async () => {
    const world = await worlds.newWorld();
    const icalUid = "weekly@provider.example";
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const before = await worlds.occurrencesOf(seriesId);
    expect(before).toHaveLength(1);

    world.a.fake.deleteEvent("work", "weekly-2026-12-09");
    world.a.fake.deleteEvent("work", "weekly");
    world.a.fake.putEvent("other", weekly("moved", {}, { icalUid }));
    world.a.fake.putEvent("other", exceptionOf("moved", "2026-12-09", {}, { icalUid }));
    world.a.fake.putEvent("other", exceptionOf("moved", "2026-12-16", {}, { icalUid }));
    await worlds.pass(world.a);

    expect((await worlds.stored(seriesId)).properties.cancelled ?? null).toBeNull();
    const after = await worlds.occurrencesOf(seriesId);
    expect(after).toHaveLength(2);
    expect(after.filter((item) => item.id === before[0]?.id)).toEqual(before);
    expect(after.map((item) => item.properties.cancelled ?? null)).toEqual([null, null]);
    expect((await worlds.boundStates(world.a)).map((state) => `${state.calendar} ${state.remoteId}`)).toEqual([
      "other moved",
      "other moved-2026-12-09",
      "other moved-2026-12-16",
    ]);
    expect(await worlds.personalEventCount(world.a, "Weekly")).toBe(0);
  });

  it("makes the oldest of the member's writable copies the source, also a merged one, whose details stay private", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
    world.a.fake.putEvent("other", { ...lunch("merged"), icalUid: "merged@provider.example" });
    await worlds.pass(world.a);
    await worlds.acceptMerge(world.a, eventId);
    world.a.fake.putEvent("spare", lunch("copy"));
    await worlds.pass(world.a);

    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);

    expect(await worlds.bindings(world, eventId)).toMatchObject([
      { calendar: "work", role: "sourceOfTruth", state: "ended" },
      { calendar: "other", role: "sourceOfTruth", state: "active", privateDetails: true, merged: true },
      { calendar: "spare", role: "observer", state: "active", privateDetails: true, merged: false },
    ]);
    expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
  });

  it("leaves the copy in a read-only calendar an observer and cancels", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
    world.a.fake.putEvent("feed", lunch("subscribed"));
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.settle(world, [world.a]);
    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
    expect(await bindingsBrief(world, eventId)).toEqual(["a work sourceOfTruth ended", "a feed observer ended"]);
  });
});

describe("what changes while the source member moves the event to another of their calendars", () => {
  const OLD = { timeFrom: "12:00", timeTo: "13:00" };
  /** The change made in the space. */
  const OURS = { timeFrom: "14:00", timeTo: "15:00" };
  /** The member's change at the provider. */
  const THEIRS = { timeFrom: "16:00", timeTo: "17:00" };
  const ROOM = { place: "Room A" };
  const ROOF = { place: "Roof" };
  const WEEKLY = { icalUid: "weekly@provider.example" };
  const [DAY, SECOND_DAY, THIRD_DAY] = ["2026-12-09", "2026-12-16", "2026-12-23"] as const;

  /** How the deletion of the old copy is met: by a pass, or by a push first; the pass may end once the space is written. */
  const WAYS = [
    { way: "a pass", byPush: false, stops: false },
    { way: "a pass that stops after the space was written", byPush: false, stops: true },
    { way: "a push before the pass", byPush: true, stops: false },
    { way: "a push before the pass, which stops after the space was written", byPush: true, stops: true },
  ];
  type Way = (typeof WAYS)[number];
  const PASS_WAYS = WAYS.filter(({ byPush }) => !byPush);
  const BY_PASS: Way = { way: "a pass", byPush: false, stops: false };
  const each = <T extends object>(rows: readonly T[], ways: readonly Way[] = WAYS) =>
    rows.flatMap((row) => ways.map((way) => ({ ...row, ...way })));

  /** `a`, who lets the others write, attached the event of their calendar `work`; nobody else has a copy. */
  async function shared(
    event: ReturnType<typeof remoteEvent> = lunch("lunch", ROOM),
    options: { others?: ReturnType<typeof remoteEvent>[]; privateDetails?: boolean } = {},
  ) {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, event, options);
    await worlds.writeThrough(world, world.a, true);
    return { world, eventId };
  }

  /** `b` changes the item while `a`'s sign-in has expired, so that the change waits. */
  async function changeWaiting(world: BoundWorld, itemId: string, patch: Record<string, unknown>): Promise<void> {
    await worlds.edit(world, world.b, itemId, patch);
    await leaveWaiting(world, itemId);
  }

  async function leaveWaiting(world: BoundWorld, itemId: string): Promise<void> {
    world.a.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
    expect(await worlds.push(world, world.a, itemId)).toEqual({ kind: "waiting", code: "reauthorizationRequired" });
  }

  /** The member's app moves the events of `work` to `other`, where they are `events`. */
  function move({ a }: BoundWorld, events: readonly ReturnType<typeof remoteEvent>[]): void {
    for (const event of events) a.fake.putEvent("other", event);
    for (const { remoteId } of a.fake.events("work")) {
      if (remoteId !== "unrelated") a.fake.deleteEvent("work", remoteId);
    }
  }

  const passWithoutDeletions = (person: Person) =>
    runAccountSyncPass(pool, person.tenantId, person.accountId, { registry: () => withoutDeletions(person.fake) });

  /**
   * The deletion of the old copy is met, by a pass the provider does not tell it when a push was first; `waitingId` is an
   * item whose change waits. Everything queued then runs, and is
   * `refused` when that is what the pushes left are expected to end with.
   */
  async function meet(world: BoundWorld, { byPush, stops }: Way, waitingId: string, refused = false): Promise<void> {
    const { a } = world;
    if (byPush) {
      expect(await worlds.push(world, a, waitingId)).toEqual({ kind: "waiting", code: "remoteEventGone" });
    }
    mocks.stopsAfterMove = stops;
    const met = byPush ? passWithoutDeletions(a) : worlds.pass(a);
    if (stops) await met.catch(() => undefined);
    else await met;
    expect(mocks.stopsAfterMove).toBe(false);
    await settle(world, refused);
  }

  /**
   * Runs what is left to do on both sides, a listing of every event included, until nothing waits but the push that is
   * expected to be `refused`.
   */
  async function settle(world: BoundWorld, refused = false): Promise<void> {
    const { a } = world;
    for (let round = 0; round < 2; round += 1) {
      await worlds.pass(a);
      for (const { event_item_id: itemId, status } of await worlds.pushes(world)) {
        if (status !== "pending") continue;
        const push = worlds.push(world, a, itemId);
        await (refused ? expect(push).rejects.toThrow(HIDDEN_REFUSAL) : push);
      }
      await worlds.forgetCursors(a);
    }
    await worlds.pass(a);
    const left = (await worlds.pushes(world)).filter(({ status }) => status !== "sent");
    expect(left.map(({ status }) => status)).toEqual(refused ? ["pending"] : []);
    expect(a.fake.events("work").map(({ remoteId }) => remoteId)).toEqual(["unrelated"]);
  }

  const contentOf = ({ place = null, timeFrom = null, timeTo = null }: Record<string, unknown>) => ({
    place,
    timeFrom,
    timeTo,
  });
  const inSpace = async (itemId: string) => contentOf((await worlds.stored(itemId)).properties);
  const atProvider = ({ a }: BoundWorld, remoteId: string) => contentOf({ ...a.fake.event("other", remoteId).fields });
  const putsOf = ({ a }: BoundWorld) => a.fake.writes.filter(({ kind }) => kind === "put").length;

  const TOLD = ["calendar_change_overwritten"];

  async function expectSource(world: BoundWorld, eventId: string): Promise<void> {
    expect(await bindingsBrief(world, eventId)).toEqual(["a work sourceOfTruth ended", "a other sourceOfTruth active"]);
  }

  /** The occurrence items of the series by their original day. */
  async function dayItems(seriesId: string) {
    const items = new Map<string, Awaited<ReturnType<typeof worlds.stored>>>();
    for (const item of await worlds.occurrencesOf(seriesId)) {
      const { recurrenceId, occurrenceDate } = item.properties;
      const start = z.string().parse(recurrenceId ?? occurrenceDate);
      items.set(start.slice(0, 10), item);
    }
    return items;
  }

  async function dayItem(seriesId: string, day: string) {
    const item = (await dayItems(seriesId)).get(day);
    if (item === undefined) throw new Error(`The series has no item of ${day}`);
    return item;
  }

  async function openDay(world: BoundWorld, seriesId: string, day: string): Promise<string> {
    return (await worlds.openOccurrence(world, world.b, seriesId, day)).item.id;
  }

  /** What the space's calendar shows of the series, as `<date> <start> <place>`. */
  const shown = async (world: BoundWorld): Promise<string[]> =>
    (await worlds.timeline(world, world.owner, "2026-12-02", "2026-12-23")).map(
      (entry) => `${entry.date} ${entry.timeFrom ?? "-"}`,
    );

  it.each(PASS_WAYS)(
    "brings the time changed with the move to the space, met by $way, and a later change sends itself alone",
    async (way) => {
      const { world, eventId } = await shared();
      move(world, [lunch("moved", { ...ROOM, ...THEIRS })]);
      await meet(world, way, eventId);

      await expectSource(world, eventId);
      expect(await inSpace(eventId)).toEqual({ ...ROOM, ...THEIRS });
      expect(putsOf(world)).toBe(0);
      await worlds.edit(world, world.b, eventId, ROOF);
      expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
      expect(atProvider(world, "moved")).toEqual({ ...ROOF, ...THEIRS });
      await worlds.pass(world.a);
      expect(await inSpace(eventId)).toEqual({ ...ROOF, ...THEIRS });
      expect(await noticesOf(eventId)).toEqual([]);
    },
  );

  it.each(
    each([
      { what: "the provider's change of the same field", ours: OURS, theirs: THEIRS, both: THEIRS, told: true },
      { what: "both changes of two fields", ours: ROOF, theirs: THEIRS, both: { ...ROOF, ...THEIRS }, told: false },
      { what: "the space's change of an event that only moved", ours: ROOF, theirs: {}, both: ROOF, told: false },
      { what: "one change that both sides made", ours: THEIRS, theirs: THEIRS, both: THEIRS, told: false },
    ]),
  )("ends with $what on both sides, met by $way", async ({ ours, theirs, both, told, ...way }) => {
    const { world, eventId } = await shared();
    await changeWaiting(world, eventId, ours);
    move(world, [lunch("moved", { ...ROOM, ...theirs })]);
    await meet(world, way, eventId);

    await expectSource(world, eventId);
    const expected = { ...ROOM, ...OLD, ...both };
    expect(await inSpace(eventId)).toEqual(expected);
    expect(atProvider(world, "moved")).toEqual(expected);
    expect(await noticesOf(eventId)).toEqual(told ? TOLD : []);
    expect(await worlds.personalEventCount(world.a, "Lunch")).toBe(0);
  });

  it("merges with the version the new copy got after it was paired", async () => {
    const { world, eventId } = await shared();
    world.a.fake.putEvent("other", lunch("moved", ROOM));
    await worlds.pass(world.a);
    await changeWaiting(world, eventId, OURS);
    move(world, [lunch("moved", { ...ROOM, ...THEIRS }, "moved-2")]);
    await meet(world, BY_PASS, eventId);

    expect(await inSpace(eventId)).toEqual({ ...ROOM, ...THEIRS });
    expect(atProvider(world, "moved")).toEqual({ ...ROOM, ...THEIRS });
    expect(await noticesOf(eventId)).toEqual(TOLD);
  });

  it("merges with the version a pass read of the new copy while the change waited", async () => {
    const { world, eventId } = await shared();
    world.a.fake.putEvent("other", lunch("moved", ROOM));
    await worlds.pass(world.a);
    await changeWaiting(world, eventId, OURS);
    world.a.fake.putEvent("other", lunch("moved", { ...ROOM, ...THEIRS }, "moved-2"));
    await worlds.pass(world.a);
    expect(await inSpace(eventId)).toEqual({ ...ROOM, ...OURS });
    move(world, []);
    await meet(world, BY_PASS, eventId);

    expect(await inSpace(eventId)).toEqual({ ...ROOM, ...THEIRS });
    expect(atProvider(world, "moved")).toEqual({ ...ROOM, ...THEIRS });
    expect(await noticesOf(eventId)).toEqual(TOLD);
  });

  it.each([{ what: "an Event" }, { what: "a day of a series" }])(
    "sends a waiting change of $what over the value a sync of the new copy had brought before",
    async ({ what }) => {
      const isDay = what !== "an Event";
      const { world, eventId } = isDay ? await shared(weekly("weekly", {}, WEEKLY)) : await shared();
      const copyId = isDay ? `moved-${DAY}` : "moved";
      const copy = (fields: Parameters<typeof lunch>[1]) =>
        isDay ? exceptionOf("moved", DAY, fields, WEEKLY) : lunch("moved", { ...ROOM, ...fields }, "moved-2");
      world.a.fake.putEvent("other", isDay ? weekly("moved", {}, WEEKLY) : lunch("moved", ROOM));
      await worlds.pass(world.a);
      world.a.fake.putEvent("other", copy(THEIRS));
      await worlds.pass(world.a);
      const itemId = isDay ? (await dayItem(eventId, DAY)).id : eventId;
      expect(await inSpace(itemId)).toEqual({ ...ROOM, ...THEIRS });
      await worlds.edit(world, world.b, itemId, OURS);
      move(world, []);
      await meet(world, BY_PASS, itemId);

      expect(await inSpace(itemId)).toEqual({ ...ROOM, ...OURS });
      expect(atProvider(world, copyId)).toEqual({ ...ROOM, ...OURS });
      expect(await noticesOf(itemId)).toEqual([]);
    },
  );

  it("compares with the version of the old copy that the pass which pairs the new one brings", async () => {
    const { world, eventId } = await shared();
    world.a.fake.putEvent("work", lunch("lunch", ROOF, "lunch-2"));
    world.a.fake.putEvent("other", lunch("moved", { ...ROOF, ...THEIRS }));
    await worlds.pass(world.a);
    expect(await inSpace(eventId)).toEqual({ ...ROOF, ...OLD });
    move(world, []);
    await worlds.pass(world.a);
    expect(await inSpace(eventId)).toEqual({ ...ROOF, ...THEIRS });
  });

  it("takes an end the first provider had left out for no change of the member's", async () => {
    const { world, eventId } = await shared(lunch("lunch", { ...ROOM, timeTo: null }));
    await changeWaiting(world, eventId, OURS);
    move(world, [lunch("moved", { ...ROOM, ...OLD })]);
    await meet(world, BY_PASS, eventId);
    expect(await inSpace(eventId)).toEqual({ ...ROOM, ...OURS });
    expect(atProvider(world, "moved")).toEqual({ ...ROOM, ...OURS });
    expect(await noticesOf(eventId)).toEqual([]);
  });

  it("brings an event that became an all-day one without the zone it had", async () => {
    const { world, eventId } = await shared();
    move(world, [lunch("moved", { ...ROOM, timeFrom: null, timeTo: null, timeZone: null })]);
    await worlds.pass(world.a);
    const { timeFrom = null, timeZone = null } = (await worlds.stored(eventId)).properties;
    expect({ timeFrom, timeZone }).toEqual({ timeFrom: null, timeZone: null });
  });

  it.each(each([{ waits: true }, { waits: false }], PASS_WAYS))(
    "keeps the space's values when an Event rule refuses the member's, met by $way, and never overwrites those; change waits: $waits",
    async ({ waits, stops }) => {
      const { world, eventId } = await shared();
      if (waits) await changeWaiting(world, eventId, ROOF);
      const refused = { timeFrom: "17:00", timeTo: "16:00" };
      move(world, [lunch("moved", { ...ROOM, ...refused })]);
      mocks.stopsAfterMove = stops;
      if (stops) await worlds.pass(world.a).catch(() => undefined);
      expect(mocks.stopsAfterMove).toBe(false);
      await worlds.pass(world.a);

      await expectSource(world, eventId);
      expect(await worlds.push(world, world.a, eventId)).toEqual(
        waits ? { kind: "failed", code: "invalidEvent" } : { kind: "nothing" },
      );
      const kept = { ...(waits ? ROOF : ROOM), ...OLD };
      expect(await inSpace(eventId)).toEqual(kept);
      await worlds.edit(world, world.b, eventId, { name: "Ours" });
      expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "failed", code: "invalidEvent" });
      expect(await inSpace(eventId)).toEqual(kept);
      expect(atProvider(world, "moved")).toEqual({ ...ROOM, ...refused });
      expect(putsOf(world)).toBe(0);
    },
  );

  describe("with private details", () => {
    const own = { description: "Agenda", url: "https://agenda.example" };

    it.each(WAYS)("keeps the new copy's description and link on their side, met by $way", async (way) => {
      const { world, eventId } = await shared(lunch("lunch", ROOM), { privateDetails: true });
      await changeWaiting(world, eventId, { ...ROOF, description: "Bring the cake" });
      move(world, [lunch("moved", { ...ROOM, ...THEIRS, ...own })]);
      await meet(world, way, eventId);

      const { description = null, url = null } = (await worlds.stored(eventId)).properties;
      expect({ description, url }).toEqual({ description: "Bring the cake", url: null });
      expect(await inSpace(eventId)).toEqual({ ...ROOF, ...THEIRS });
      expect(world.a.fake.event("other", "moved").fields).toMatchObject({ ...own, ...ROOF, ...THEIRS });
      expect(await noticesOf(eventId)).toEqual([]);
    });
  });

  describe("to a calendar that hides the event's details from them", () => {
    const TEXT = { ...ROOM, description: "Agenda", url: "https://agenda.example" };

    it.each(
      // A run that stopped has not stored what the new copy's details are compared with, so nobody has seen them.
      [...each([{ waits: true }]), ...each([{ waits: false }], PASS_WAYS)].map((row) => ({
        ...row,
        titleSeen: row.stops ? (row.waits ? "Ours" : "Lunch") : "Theirs",
      })),
    )(
      "empties nothing and brings the new time, met by $way; a title waits: $waits; its title once they are seen: $titleSeen",
      async ({ waits, titleSeen, ...way }) => {
        const { world, eventId } = await shared(lunch("lunch", TEXT));
        if (waits) await changeWaiting(world, eventId, { name: "Ours" });
        move(world, [hiddenEvent(lunch("moved", { ...TEXT, ...THEIRS }))]);
        const refused = waits && way.stops;
        await meet(world, way, eventId, refused);

        await expectSource(world, eventId);
        const expected = { ...TEXT, ...THEIRS, name: waits ? "Ours" : "Lunch" };
        expect((await worlds.stored(eventId)).properties).toMatchObject(expected);
        expect(await noticesOf(eventId)).toEqual([]);
        if (waits) {
          const written = refused ? { ...THEIRS, name: null, place: null } : expected;
          expect(world.a.fake.event("other", "moved").fields).toMatchObject(written);
        }

        // The new copy's details are seen: the space then follows its calendar.
        world.a.fake.putEvent("other", lunch("moved", { ...TEXT, ...THEIRS, name: "Theirs" }, "seen"));
        await worlds.pass(world.a);
        if (refused) expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "merged", overwritten: [] });
        expect((await worlds.stored(eventId)).properties).toMatchObject({ ...expected, name: titleSeen });
        world.a.fake.putEvent("other", lunch("moved", { ...TEXT, ...THEIRS, name: "Renamed" }, "renamed"));
        await worlds.pass(world.a);
        expect((await worlds.stored(eventId)).properties).toMatchObject({ ...expected, name: "Renamed" });
      },
    );

    it.each([{ way: "a pass" }, { way: "the push of a day" }] as const)(
      "keeps a series' rule and the text of its days, and compares what is seen then with theirs, met by $way",
      async ({ way }) => {
        const EXCLUDED_DAY = "2026-12-30";
        const { world, eventId: seriesId } = await shared(
          weekly("weekly", { ...TEXT, exceptionDates: [`${EXCLUDED_DAY}T09:00`] }, WEEKLY),
          {
            others: [
              exceptionOf("weekly", DAY, { ...ROOF, name: "Day" }, WEEKLY),
              exceptionOf("weekly", THIRD_DAY, {}, WEEKLY),
            ],
          },
        );
        const series = (await worlds.stored(seriesId)).properties;
        const { id: dayId } = await dayItem(seriesId, DAY);
        const byPush = way === "the push of a day";
        if (byPush) {
          await changeWaiting(world, dayId, { description: "Ours" });
          await worlds.openOccurrence(world, world.a, seriesId, SECOND_DAY);
        }
        const day = exceptionOf("moved", DAY, THEIRS, WEEKLY);
        const added = exceptionOf("moved", SECOND_DAY, THEIRS, WEEKLY);
        move(world, [weekly("moved", {}, WEEKLY), day, added].map(hiddenEvent));
        await meet(world, { way, byPush, stops: false }, dayId);

        expect((await worlds.stored(seriesId)).properties).toMatchObject({
          name: "Weekly",
          ...TEXT,
          recurrenceRule: series.recurrenceRule,
          exceptionDates: series.exceptionDates,
        });
        expect((await worlds.stored(dayId)).properties).toMatchObject({ ...ROOF, ...THEIRS, name: "Day" });
        expect((await dayItem(seriesId, SECOND_DAY)).properties).toMatchObject({ ...TEXT, ...THEIRS, name: "Weekly" });
        // The new copy has no exception of the day, and the rule it does not name still has it.
        expect(await shown(world)).toEqual([
          "2026-12-02 09:00",
          "2026-12-09 16:00",
          "2026-12-16 16:00",
          "2026-12-23 09:00",
        ]);

        world.a.fake.putEvent("other", weekly("moved", { ...TEXT, name: "Their series" }, WEEKLY));
        world.a.fake.putEvent("other", exceptionOf("moved", DAY, { ...ROOF, ...THEIRS, name: "Their day" }, WEEKLY));
        await worlds.pass(world.a);
        expect((await worlds.stored(seriesId)).properties).toMatchObject({ name: "Their series" });
        expect((await worlds.stored(dayId)).properties).toMatchObject({ name: "Their day" });
      },
    );
  });

  describe("a second copy that lived beside the source's", () => {
    type Shape = (remoteId: string, fields: Parameters<typeof weekly>[1]) => ReturnType<typeof remoteEvent>;
    const aSeries: Shape = (remoteId, fields) => weekly(remoteId, fields, WEEKLY);
    const aSingleEvent: Shape = (remoteId, fields) => lunch(remoteId, { ...ROOM, ...fields });
    const TEXT = { description: "Agenda", url: "https://agenda.example" };

    /** The second copy, paired with another time; the space then goes on without it. */
    async function pairedBeside(others: ReturnType<typeof remoteEvent>[] = []) {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), { others });
      world.a.fake.putEvent("other", weekly("copy", { ...THEIRS }, WEEKLY));
      await worlds.pass(world.a);
      expect(await inSpace(seriesId)).toMatchObject({ timeFrom: "09:00" });
      return { world, seriesId };
    }

    /** The pass of another member's copy changes the time in the space, which queues no push. */
    async function bringOursBySync(world: BoundWorld, eventId: string, shape: Shape = aSeries): Promise<void> {
      world.b.fake.putEvent("work", shape("copy-b", {}));
      await worlds.pass(world.b);
      world.b.fake.putEvent("work", shape("copy-b", OURS));
      await worlds.pass(world.b);
      expect(await inSpace(eventId)).toMatchObject(OURS);
      expect(await worlds.pushes(world)).toEqual([]);
    }

    const sends = async (world: BoundWorld, itemId: string) =>
      expect(await worlds.push(world, world.a, itemId)).toMatchObject({ kind: "sent" });

    const MEANWHILE = [
      {
        what: "a push changed the source's copy",
        others: [],
        meanwhile: async (world: BoundWorld, seriesId: string) => {
          await worlds.edit(world, world.b, seriesId, ROOF);
          await sends(world, seriesId);
        },
      },
      {
        what: "a push gave one of its days an exception",
        others: [],
        meanwhile: async (world: BoundWorld, seriesId: string) => {
          const itemId = await openDay(world, seriesId, DAY);
          await worlds.edit(world, world.b, itemId, ROOF);
          await sends(world, itemId);
        },
      },
      {
        what: "a push took the exception of one of its days away",
        others: [exceptionOf("weekly", DAY)],
        meanwhile: async (world: BoundWorld, seriesId: string) => {
          const { id } = await dayItem(seriesId, DAY);
          await worlds.trash(world, world.b, id);
          await sends(world, id);
        },
      },
      {
        what: "another member's sync changed the time in the space",
        others: [],
        meanwhile: bringOursBySync,
      },
    ];

    it.each(each(MEANWHILE, PASS_WAYS))(
      "keeps the space's time, which the member is told once, when $what, met by $way",
      async ({ others, meanwhile, ...way }) => {
        const { world, seriesId } = await pairedBeside(others);
        await meanwhile(world, seriesId);
        const before = [await worlds.stored(seriesId), ...(await worlds.occurrencesOf(seriesId))];
        const days = await shown(world);
        move(world, []);
        await meet(world, way, seriesId);

        expect([await worlds.stored(seriesId), ...(await worlds.occurrencesOf(seriesId))]).toEqual(before);
        expect(await shown(world)).toEqual(days);
        expect(await worlds.boundStates(world.a)).toEqual([
          { calendar: "other", remoteId: "copy", spaceEventId: seriesId },
        ]);
        expect(await noticesOf(seriesId)).toEqual(TOLD);
      },
    );

    it.each(each([{ bySync: false }, { bySync: true }], PASS_WAYS))(
      "keeps the space's time of a single Event, which the member is told once, met by $way, another member's sync: $bySync",
      async ({ bySync, ...way }) => {
        const { world, eventId } = await shared(aSingleEvent("lunch", {}));
        world.a.fake.putEvent("other", aSingleEvent("copy", THEIRS));
        await worlds.pass(world.a);
        if (bySync) {
          await bringOursBySync(world, eventId, aSingleEvent);
        } else {
          await worlds.edit(world, world.b, eventId, OURS);
          await sends(world, eventId);
        }
        move(world, []);
        await meet(world, way, eventId);

        expect(await inSpace(eventId)).toEqual({ ...ROOM, ...OURS });
        expect(await noticesOf(eventId)).toEqual(TOLD);
      },
    );

    it.each(PASS_WAYS)(
      "keeps the space's time, which the member is told once, when the two were paired beside another member's source, met by $way",
      async (way) => {
        const world = await worlds.newWorld();
        const { a, b, space } = world;
        const eventId = await worlds.attachRemote(world, b, aSingleEvent("lunch-b", {}));
        a.fake.putEvent("work", aSingleEvent("lunch", {}));
        await worlds.pass(a);
        a.fake.putEvent("other", aSingleEvent("copy", {}));
        await worlds.pass(a);
        a.fake.putEvent("other", aSingleEvent("copy", THEIRS));
        await worlds.pass(a);
        await runAsSystem("test", () => leaveSpace(pool, space, b.userId));
        await runQueuedPairingJobs(admin, pool, space);
        expect(await worlds.active(world, eventId)).toEqual(["a work sourceOfTruth", "a other observer"]);
        move(world, []);
        await meet(world, way, eventId);

        expect(await worlds.active(world, eventId)).toEqual(["a other sourceOfTruth"]);
        expect(await inSpace(eventId)).toEqual({ ...ROOM, ...OLD });
        expect(await noticesOf(eventId)).toEqual(TOLD);
      },
    );

    it.each([
      { what: "another title", paired: { name: "Theirs" }, told: true },
      { what: "another rule", paired: { recurrenceRule: "FREQ=WEEKLY;INTERVAL=2" }, told: true },
      { what: "another description that is shared", paired: { description: "Theirs" }, told: true },
      { what: "another link that is shared", paired: { url: "https://theirs.example" }, told: true },
      { what: "another private description", paired: { description: "Theirs" }, privateDetails: true, told: false },
      { what: "another private link", paired: { url: "https://theirs.example" }, privateDetails: true, told: false },
      { what: "what it was paired with", paired: {}, told: false },
      { what: "what its own sync brought", paired: {}, brought: { name: "Theirs" }, told: false },
      { what: "the time the space has", paired: THEIRS, ours: THEIRS, told: false },
    ])(
      "tells the member that the space's series stays: $told, when the copy has $what",
      async ({ paired, brought, ours = {}, privateDetails = false, told }) => {
        const { world, eventId } = await shared(aSeries("weekly", TEXT), { privateDetails });
        world.a.fake.putEvent("other", aSeries("copy", { ...TEXT, ...paired }));
        await worlds.pass(world.a);
        if (brought !== undefined) {
          world.a.fake.putEvent("other", aSeries("copy", { ...TEXT, ...brought }));
          await worlds.pass(world.a);
          expect((await worlds.stored(eventId)).properties).toMatchObject(brought);
        }
        await worlds.edit(world, world.b, eventId, { ...ROOF, name: "Ours", ...ours });
        await sends(world, eventId);
        const { properties } = await worlds.stored(eventId);
        move(world, []);
        await meet(world, BY_PASS, eventId);

        expect((await worlds.stored(eventId)).properties).toEqual(properties);
        expect(await noticesOf(eventId)).toEqual(told ? TOLD : []);
      },
    );

    it("wins over a time another member's sync brought when the push of another change waits to send it too", async () => {
      const { world, seriesId } = await pairedBeside();
      await bringOursBySync(world, seriesId);
      await changeWaiting(world, seriesId, ROOF);
      move(world, []);
      await meet(world, BY_PASS, seriesId);

      expect(await inSpace(seriesId)).toEqual({ ...ROOF, ...THEIRS });
      expect(atProvider(world, "copy")).toEqual({ ...ROOF, ...THEIRS });
      expect(await noticesOf(seriesId)).toEqual(TOLD);
    });

    it("brings its time when both the source's copy and the space are as they were", async () => {
      const { world, seriesId } = await pairedBeside();
      move(world, []);
      await worlds.pass(world.a);
      expect(await inSpace(seriesId)).toMatchObject(THEIRS);
    });

    it("sends a change that waits, and none of its own values reach the space, once the source's copy changed", async () => {
      const { world, seriesId } = await pairedBeside();
      await worlds.edit(world, world.b, seriesId, ROOF);
      await sends(world, seriesId);
      await changeWaiting(world, seriesId, { name: "Ours" });
      move(world, []);
      await meet(world, BY_PASS, seriesId);

      const expected = { name: "Ours", ...ROOF, timeFrom: "09:00", timeTo: "09:30" };
      expect((await worlds.stored(seriesId)).properties).toMatchObject(expected);
      expect(world.a.fake.event("other", "copy").fields).toMatchObject(expected);
      expect(await noticesOf(seriesId)).toEqual(TOLD);
    });
  });

  describe("of a series", () => {
    const COPY = [weekly("moved", {}, WEEKLY)];
    const moved = (day: string, fields: Parameters<typeof exceptionOf>[2] = {}) =>
      exceptionOf("moved", day, fields, WEEKLY);

    it.each(PASS_WAYS)("brings the days only one of the copies has, met by $way", async (way) => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", DAY), exceptionOf("weekly", THIRD_DAY, ROOF)],
      });
      const both = await dayItem(seriesId, DAY);
      const formerOnly = await dayItem(seriesId, THIRD_DAY);
      move(world, [...COPY, moved(DAY, THEIRS), moved(SECOND_DAY, { ...THEIRS, date: "2026-12-17" })]);
      await meet(world, way, seriesId);

      expect(await shown(world)).toEqual([
        "2026-12-02 09:00",
        "2026-12-09 16:00",
        "2026-12-17 16:00",
        "2026-12-23 09:00",
      ]);
      expect(await inSpace(both.id)).toEqual({ ...ROOM, ...THEIRS });
      const back = await worlds.stored(formerOnly.id);
      expect(contentOf(back.properties)).toEqual({ ...ROOM, timeFrom: "09:00", timeTo: "09:30" });
      expect(back.properties.cancelled ?? false).toBe(false);
      expect(putsOf(world)).toBe(0);

      await worlds.edit(world, world.b, both.id, ROOF);
      expect(await worlds.push(world, world.a, both.id)).toEqual({ kind: "sent", operation: "update" });
      expect(atProvider(world, `moved-${DAY}`)).toEqual({ ...ROOF, ...THEIRS });
    });

    it.each(PASS_WAYS)("cancels a day the new copy's series does not have, met by $way", async (way) => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", DAY)],
      });
      const { id } = await dayItem(seriesId, DAY);
      move(world, [weekly("moved", { exceptionDates: [`${DAY}T09:00`] }, WEEKLY)]);
      await meet(world, way, seriesId);

      expect((await worlds.stored(id)).properties.cancelled).toBe(true);
      expect((await worlds.stored(seriesId)).properties.cancelled ?? false).toBe(false);
    });

    it("leaves a day outside the window of the sync as it is", async () => {
      const far = "2028-12-06";
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", far)],
      });
      const before = await worlds.occurrencesOf(seriesId);
      expect(before).toHaveLength(1);
      move(world, COPY);
      await worlds.pass(world.a);
      expect(await worlds.occurrencesOf(seriesId)).toEqual(before);
    });

    it.each(
      each([
        {
          what: "with one of another field on both sides",
          ours: ROOF,
          moved: [moved(DAY, THEIRS)],
          both: { ...ROOF, ...THEIRS },
          told: false,
        },
        {
          what: "with the provider's of the same field",
          ours: OURS,
          moved: [moved(DAY, THEIRS)],
          both: { ...ROOM, ...THEIRS },
          told: true,
        },
        {
          what: "lost with the exception only the old copy had",
          ours: ROOF,
          moved: [],
          both: { ...ROOM, timeFrom: "09:00", timeTo: "09:30" },
          told: true,
        },
      ]),
    )("ends a waiting change of a moved day $what, met by $way", async ({ ours, moved: days, both, told, ...way }) => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", DAY)],
      });
      const { id } = await dayItem(seriesId, DAY);
      await changeWaiting(world, id, ours);
      move(world, [...COPY, ...days]);
      await meet(world, way, id);

      expect(await inSpace(id)).toEqual(both);
      const exceptions = world.a.fake.events("other").filter(({ seriesRemoteId }) => seriesRemoteId !== null);
      expect(exceptions.map(({ fields }) => contentOf({ ...fields }))).toEqual(days.length === 0 ? [] : [both]);
      expect(await noticesOf(id)).toEqual(told ? TOLD : []);
    });

    it.each(
      each([
        {
          what: "no exception of either",
          days: [],
          changed: { ...ROOF, timeFrom: "09:00", timeTo: "09:30" },
          excluded: [`${SECOND_DAY}T09:00`],
        },
        {
          what: "an exception of each",
          days: [moved(DAY, THEIRS), moved(SECOND_DAY, THEIRS)],
          changed: { ...ROOF, ...THEIRS },
          // The provider deletes its own exception of the day instead.
          excluded: [],
        },
      ]),
    )(
      "sends a changed and a trashed day to a new copy with $what, met by $way",
      async ({ days, changed, excluded, ...way }) => {
        const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
        const changedId = await openDay(world, seriesId, DAY);
        const trashedId = await openDay(world, seriesId, SECOND_DAY);
        await changeWaiting(world, changedId, ROOF);
        await worlds.trash(world, world.b, trashedId);
        await leaveWaiting(world, trashedId);
        // A push of a day leaves the deletion of its series to a pass; that of the series meets it.
        await changeWaiting(world, seriesId, { name: "Ours" });
        move(world, [...COPY, ...days]);
        await meet(world, way, seriesId);

        expect(await inSpace(changedId)).toEqual(changed);
        expect(await worlds.stored(trashedId)).toMatchObject({ deleted: true });
        expect(await shown(world)).toEqual(["2026-12-02 09:00", `2026-12-09 ${changed.timeFrom}`, "2026-12-23 09:00"]);
        const provided = world.a.fake.events("other").map(({ fields }) => fields);
        expect(provided.flatMap(({ exceptionDates }) => exceptionDates ?? [])).toEqual(excluded);
        const exceptions = provided.filter(({ recurrenceId }) => recurrenceId !== null);
        expect(exceptions.map((fields) => contentOf({ ...fields }))).toEqual([changed]);
        expect(world.a.fake.event("other", "moved").fields.name).toBe("Ours");
        expect([...(await noticesOf(changedId)), ...(await noticesOf(trashedId))]).toEqual([]);
      },
    );

    it.each([
      { what: "a trashed", waiting: "trash" },
      { what: "a changed", waiting: "change" },
    ])(
      "takes the new copy's exception of $what day that comes with the deletion for that day's",
      async ({ waiting }) => {
        const isTrash = waiting === "trash";
        const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
          others: isTrash ? [] : [exceptionOf("weekly", DAY)],
        });
        world.a.fake.putEvent("other", weekly("moved", {}, WEEKLY));
        await worlds.pass(world.a);
        const itemId = await openDay(world, seriesId, DAY);
        if (isTrash) await worlds.trash(world, world.b, itemId);
        else await worlds.edit(world, world.b, itemId, ROOF);
        await leaveWaiting(world, itemId);
        move(world, [moved(DAY, THEIRS)]);
        await meet(world, BY_PASS, itemId);

        const days = [
          "2026-12-02 09:00",
          ...(isTrash ? [] : [`${DAY} 16:00`]),
          `${SECOND_DAY} 09:00`,
          `${THIRD_DAY} 09:00`,
        ];
        expect(await shown(world)).toEqual(days);
        const exceptions = world.a.fake.events("other").filter(({ seriesRemoteId }) => seriesRemoteId !== null);
        expect(exceptions.map(({ fields }) => contentOf({ ...fields }))).toEqual(
          isTrash ? [] : [{ ...ROOF, ...THEIRS }],
        );
        expect(await noticesOf(itemId)).toEqual([]);
      },
    );

    it.each([
      { what: "both copies have an exception of", others: [exceptionOf("weekly", DAY)], notices: 1 },
      { what: "only the new copy has an exception of", others: [], notices: 0 },
    ])(
      "sends a waiting change of a day $what over a value a sync brought after the new copy got the exception",
      async ({ others, notices }) => {
        const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), { others });
        const itemId = others.length > 0 ? (await dayItem(seriesId, DAY)).id : await openDay(world, seriesId, DAY);
        for (const event of COPY) world.a.fake.putEvent("other", event);
        await worlds.pass(world.a);
        // The item is there already, so the exception itself brings nothing; its later change does.
        world.a.fake.putEvent("other", moved(DAY, { timeFrom: "11:00", timeTo: "12:00" }));
        await worlds.pass(world.a);
        const before = await inSpace(itemId);
        expect(before).not.toMatchObject({ timeFrom: "11:00" });
        world.a.fake.putEvent("other", { ...moved(DAY, THEIRS), etag: `moved-${DAY}-2` });
        await worlds.pass(world.a);
        expect(await inSpace(itemId)).toEqual({ ...before, ...THEIRS });
        await changeWaiting(world, itemId, OURS);
        move(world, []);
        await meet(world, BY_PASS, itemId);

        expect(await inSpace(itemId)).toEqual({ ...before, ...OURS });
        expect(atProvider(world, `moved-${DAY}`)).toEqual({ ...before, ...OURS });
        expect(await noticesOf(itemId)).toHaveLength(notices);
      },
    );

    it.each([
      { what: "both copies have", others: [exceptionOf("weekly", DAY)] },
      { what: "only the new copy has", others: [] },
    ])("moves the source without the values an Event rule refuses of an exception $what", async ({ others }) => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), { others });
      const itemId = others.length > 0 ? (await dayItem(seriesId, DAY)).id : await openDay(world, seriesId, DAY);
      const before = await inSpace(itemId);
      const refused = { timeFrom: "17:00", timeTo: "16:00" };
      move(world, [...COPY, moved(DAY, refused), moved(SECOND_DAY, THEIRS)]);
      await worlds.pass(world.a);

      await expectSource(world, seriesId);
      expect(await inSpace(itemId)).toEqual(before);
      expect(await shown(world)).toContain(`${SECOND_DAY} 16:00`);
      await worlds.edit(world, world.b, itemId, { name: "Ours" });
      expect(await worlds.push(world, world.a, itemId)).toEqual({ kind: "failed", code: "invalidEvent" });
      expect(atProvider(world, `moved-${DAY}`)).toMatchObject(refused);
      expect(putsOf(world)).toBe(0);
    });

    it("moves the source past a refused day whose exception names no zone, while a change of it waits", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
      const itemId = await openDay(world, seriesId, DAY);
      const before = await inSpace(itemId);
      await changeWaiting(world, itemId, ROOF);
      move(world, [...COPY, moved(DAY, { timeFrom: "17:00", timeTo: "16:00", timeZone: null })]);
      await worlds.pass(world.a);

      await expectSource(world, seriesId);
      expect(await inSpace(itemId)).toEqual({ ...before, ...ROOF });
      expect(await worlds.push(world, world.a, itemId)).toEqual({ kind: "failed", code: "invalidEvent" });
    });

    it("sends a waiting change of a day over the time a sync of the new copy's series had brought before", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
      for (const event of COPY) world.a.fake.putEvent("other", event);
      await worlds.pass(world.a);
      world.a.fake.putEvent("other", { ...weekly("moved", THEIRS, WEEKLY), etag: "moved-2" });
      await worlds.pass(world.a);
      const itemId = await openDay(world, seriesId, DAY);
      expect(await inSpace(itemId)).toEqual({ ...ROOM, ...THEIRS });
      world.a.fake.putEvent("other", moved(DAY, { ...THEIRS, ...ROOF }));
      await worlds.pass(world.a);
      await changeWaiting(world, itemId, OURS);
      move(world, []);
      await meet(world, BY_PASS, itemId);

      expect(await inSpace(itemId)).toEqual({ ...ROOF, ...OURS });
      expect(atProvider(world, `moved-${DAY}`)).toEqual({ ...ROOF, ...OURS });
      expect(await noticesOf(itemId)).toEqual([]);
    });

    it("sets a day back to its series when the member takes off the exception an Event rule refused", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
      const itemId = await openDay(world, seriesId, DAY);
      move(world, [...COPY, moved(DAY, { timeFrom: "17:00", timeTo: "16:00" })]);
      await worlds.pass(world.a);
      world.a.fake.deleteEvent("other", `moved-${DAY}`);
      await worlds.pass(world.a);
      expect((await worlds.stored(itemId)).properties.cancelled ?? false).toBe(false);
    });

    it("cancels a day the new copy's series does not have although an Event rule refuses that series", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", DAY)],
      });
      const { id } = await dayItem(seriesId, DAY);
      const refused = { timeFrom: "17:00", timeTo: "16:00", exceptionDates: [`${DAY}T17:00`] };
      move(world, [weekly("moved", refused, WEEKLY)]);
      await worlds.pass(world.a);
      await expectSource(world, seriesId);
      expect((await worlds.stored(id)).properties.cancelled).toBe(true);
    });

    it("brings the description the member changed on the series and on a day only the new copy has", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", { description: "Old agenda" }, WEEKLY));
      const agenda = { description: "New agenda" };
      world.a.fake.putEvent("other", weekly("moved", agenda, WEEKLY));
      world.a.fake.putEvent("other", moved(DAY, agenda));
      await worlds.pass(world.a);
      const { id } = await dayItem(seriesId, DAY);
      expect((await worlds.stored(id)).properties).toMatchObject({ description: "Old agenda" });
      move(world, []);
      await worlds.pass(world.a);
      expect((await worlds.stored(seriesId)).properties).toMatchObject(agenda);
      expect((await worlds.stored(id)).properties).toMatchObject(agenda);
    });

    it("sends a change of a day only the old copy had at the time the new copy's series starts", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), {
        others: [exceptionOf("weekly", DAY)],
      });
      const { id } = await dayItem(seriesId, DAY);
      world.a.fake.putEvent("other", weekly("moved", THEIRS, WEEKLY));
      await worlds.pass(world.a);
      // The source's copy gets another version, so the two are not compared and the day stays as it is.
      await worlds.edit(world, world.b, seriesId, { name: "Ours" });
      expect(await worlds.push(world, world.a, seriesId)).toMatchObject({ kind: "sent" });
      await changeWaiting(world, id, ROOF);
      move(world, []);
      await meet(world, BY_PASS, id);
      const exceptions = world.a.fake.events("other").filter(({ seriesRemoteId }) => seriesRemoteId !== null);
      expect(exceptions.map(({ fields }) => fields)).toMatchObject([{ ...ROOF, recurrenceId: `${DAY}T16:00` }]);
    });

    it("merges the days either side excluded, and sends a day that waits to be restored", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
      const restoredId = await openDay(world, seriesId, THIRD_DAY);
      await worlds.trash(world, world.b, restoredId);
      expect(await worlds.push(world, world.a, restoredId)).toEqual({ kind: "sent", operation: "delete" });
      await worlds.restore(world, world.b, restoredId);
      await leaveWaiting(world, restoredId);
      const trashedId = await openDay(world, seriesId, SECOND_DAY);
      await worlds.trash(world, world.b, trashedId);
      await leaveWaiting(world, trashedId);
      const excluded = [`${DAY}T09:00`, `${THIRD_DAY}T09:00`];
      move(world, [weekly("moved", { exceptionDates: excluded }, WEEKLY)]);
      await meet(world, BY_PASS, seriesId);

      expect(await shown(world)).toEqual(["2026-12-02 09:00", `${THIRD_DAY} 09:00`]);
      const { exceptionDates } = world.a.fake.event("other", "moved").fields;
      expect(exceptionDates).toEqual(expect.arrayContaining([`${DAY}T09:00`, `${SECOND_DAY}T09:00`]));
      const exceptions = world.a.fake.events("other").filter(({ seriesRemoteId }) => seriesRemoteId !== null);
      expect(exceptions.map(({ fields }) => fields.date)).toEqual([THIRD_DAY]);
    });

    it("ends its bindings when the whole series waits in the trash", async () => {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY));
      await worlds.trash(world, world.b, seriesId);
      move(world, COPY);
      await worlds.pass(world.a);
      await worlds.push(world, world.a, seriesId);
      expect((await worlds.bindings(world, seriesId)).map(({ state }) => state)).not.toContain("active");
      await worlds.pass(world.a);
      expect(await worlds.personalEventCount(world.a, "Weekly")).toBe(1);
    });
  });

  it("gives a second copy back as a personal Event with its content once its binding ends without a move", async () => {
    const { world } = await shared(weekly("weekly", {}, WEEKLY), { others: [exceptionOf("weekly", DAY)] });
    world.a.fake.putEvent("other", weekly("copy", { name: "Copy", ...THEIRS }, WEEKLY));
    world.a.fake.putEvent(
      "other",
      exceptionOf("copy", DAY, { name: "Copy", timeFrom: "18:00", timeTo: "19:00" }, WEEKLY),
    );
    await worlds.pass(world.a);
    expect(await worlds.personalEventCount(world.a, "Copy")).toBe(0);
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    await worlds.pass(world.a);

    expect(await worlds.boundStates(world.a)).toEqual([]);
    expect(await worlds.personalDays(world.a, DAY, SECOND_DAY)).toEqual([
      `${DAY} 10:00`,
      `${DAY} 18:00`,
      `${SECOND_DAY} 09:00`,
      `${SECOND_DAY} 16:00`,
    ]);
  });

  it("keeps the space's values and drops a waiting change when a merged copy with another UID becomes the source", async () => {
    const { world, eventId } = await shared();
    world.a.fake.putEvent("other", { ...lunch("merged", ROOM), icalUid: "merged@provider.example" });
    await worlds.pass(world.a);
    await worlds.acceptMerge(world.a, eventId);
    await changeWaiting(world, eventId, ROOF);
    move(world, []);
    await worlds.pass(world.a);

    await expectSource(world, eventId);
    expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "nothing" });
    expect(await inSpace(eventId)).toEqual({ ...ROOF, ...OLD });
    expect(atProvider(world, "merged")).toEqual({ ...ROOM, ...OLD });
    expect(await noticesOf(eventId)).toEqual([]);
  });
});

describe("a move while another space of the member's has an Event with the same UID", () => {
  const ORDERS = ["the other space", "the shared space"] as const;
  const PASSES = [
    { passes: "one pass", listedEarlier: false },
    { passes: "two passes", listedEarlier: true },
  ];

  /**
   * `a` of `shared` is an editor of `other` too, whose `b` attached an event with the UID. `joinedFirst` is the space
   * whose membership of theirs is the older one.
   */
  async function twoSpaces(joinedFirst: (typeof ORDERS)[number]) {
    const older = await worlds.newWorld();
    const newer = await worlds.newWorld();
    const member = older.a;
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, newer.space, member.userId, "editor")),
    );
    const joined: BoundWorld = { ...newer, a: member };
    const [other, shared] = joinedFirst === "the other space" ? [older, joined] : [joined, older];
    return { other, shared, member };
  }

  async function shareInOther(other: BoundWorld): Promise<string> {
    const otherEventId = await worlds.attachRemote(other, other.b, lunch("lunch-c"));
    await runQueuedPairingJobs(admin, pool, other.space);
    return otherEventId;
  }

  /** The event moves from `work` to `other`; `listedEarlier`: a pass sees the new copy before the old one is gone. */
  async function move(member: Person, listedEarlier: boolean): Promise<void> {
    member.fake.putEvent("other", lunch("moved"));
    if (listedEarlier) await worlds.pass(member);
    member.fake.deleteEvent("work", "lunch");
    await worlds.pass(member);
  }

  it.each(ORDERS.flatMap((joinedFirst) => PASSES.map((row) => ({ joinedFirst, ...row }))))(
    "follows the Event the member is the source of when they joined $joinedFirst first, seen in $passes",
    async ({ joinedFirst, listedEarlier }) => {
      const { other, shared, member } = await twoSpaces(joinedFirst);
      const eventId = await worlds.attachRemote(shared, member, lunch("lunch"));
      shared.b.fake.putEvent("work", lunch("lunch-b"));
      await worlds.pass(shared.b);
      const otherEventId = await shareInOther(other);
      const others = [await worlds.stored(otherEventId), await bindingsBrief(other, otherEventId)];
      expect(others[1]).toEqual(["b work sourceOfTruth active"]);

      await move(member, listedEarlier);

      expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
      expect(await bindingsBrief(shared, eventId)).toEqual([
        "a work sourceOfTruth ended",
        "b work observer active",
        "a other sourceOfTruth active",
      ]);
      expect([await worlds.stored(otherEventId), await bindingsBrief(other, otherEventId)]).toEqual(others);

      member.fake.putEvent("other", lunch("moved", { place: "Roof" }, "moved-2"));
      await worlds.pass(member);
      expect((await worlds.stored(eventId)).properties.place).toBe("Roof");
      expect([await worlds.stored(otherEventId), await bindingsBrief(other, otherEventId)]).toEqual(others);
    },
  );

  it.each(PASSES)(
    "follows the Event of the space joined later that the member observes, seen in $passes",
    async ({ listedEarlier }) => {
      const { other, shared, member } = await twoSpaces("the other space");
      const eventId = await worlds.attachRemote(shared, shared.b, lunch("lunch-b"));
      member.fake.putEvent("work", lunch("lunch"));
      await worlds.pass(member);
      const otherEventId = await shareInOther(other);

      await move(member, listedEarlier);

      expect(await bindingsBrief(shared, eventId)).toEqual([
        "b work sourceOfTruth active",
        "a work observer ended",
        "a other observer active",
      ]);
      expect(await bindingsBrief(other, otherEventId)).toEqual(["b work sourceOfTruth active"]);
    },
  );

  it("cancels the Event when the member deletes the event instead", async () => {
    const { other, shared, member } = await twoSpaces("the other space");
    const eventId = await worlds.attachRemote(shared, member, lunch("lunch"));
    const otherEventId = await shareInOther(other);

    member.fake.deleteEvent("work", "lunch");
    await worlds.passUntilDecided(member);

    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
    expect(await bindingsBrief(shared, eventId)).toEqual(["a work sourceOfTruth ended"]);
    expect((await worlds.stored(otherEventId)).properties.cancelled ?? null).toBeNull();
  });
});

describe("a day of the series trashed after the provider changed it, before a pass brings the change", () => {
  const WEEKLY = { icalUid: "weekly@provider.example" };
  const [DAY, NEXT_DAY] = ["2026-12-09", "2026-12-10"] as const;
  const THEIRS = { date: NEXT_DAY, timeFrom: "16:00", timeTo: "17:00", place: "Roof" };

  /** What makes the push of the trash wait for the pass that brings the provider's exception of the day. */
  const WAITS = [
    { wait: "the day shares the version of the series", sharesVersion: true, code: SERIES_CHANGED_PUSH_CODE },
    { wait: "the sign-in expired", sharesVersion: false, code: "reauthorizationRequired" },
  ];

  /** `a`'s series in the space, which `a` moved to their calendar `other` some passes ago. */
  async function movedSeries() {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, WEEKLY));
    await worlds.writeThrough(world, a, true);
    a.fake.putEvent("other", weekly("moved", {}, WEEKLY));
    a.fake.deleteEvent("work", "weekly");
    await worlds.pass(a);
    await worlds.forgetCursors(a);
    await worlds.pass(a);
    expect(await bindingsBrief(world, seriesId)).toEqual([
      "a work sourceOfTruth ended",
      "a other sourceOfTruth active",
    ]);
    return { world, seriesId };
  }

  it.each(WAITS.flatMap((wait) => (["a", "b"] as const).map((by) => ({ ...wait, by }))))(
    "stays at the provider as the provider has it and comes to the space when $by trashed it and $wait",
    async ({ sharesVersion, code, by }) => {
      const { world, seriesId } = await movedSeries();
      const { a } = world;
      const { item } = await worlds.openOccurrence(world, world[by], seriesId, DAY);
      if (sharesVersion) a.fake.putEvent("other", { ...a.fake.event("other", "moved"), etag: '"moved-2"' });
      a.fake.putEvent("other", exceptionOf("moved", DAY, THEIRS, WEEKLY));
      await worlds.trash(world, world[by], item.id);
      if (!sharesVersion) a.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
      expect(await worlds.push(world, a, item.id)).toEqual({ kind: "waiting", code });
      await worlds.pass(a);

      expect(await worlds.push(world, a, item.id)).toEqual({ kind: "conflict" });

      expect(a.fake.event("other", `moved-${DAY}`).fields).toMatchObject(THEIRS);
      const shown = await worlds.timeline(world, world.owner, "2026-12-08", "2026-12-15");
      expect(shown.map((entry) => `${entry.date} ${entry.timeFrom ?? "-"}`)).toEqual([`${NEXT_DAY} 16:00`]);
    },
  );

  it("goes from a second copy beside the member's own source too, whatever that copy has on the day", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, WEEKLY));
    await worlds.writeThrough(world, a, true);
    a.fake.putEvent("other", weekly("second", {}, WEEKLY));
    await worlds.pass(a);
    const { item } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
    await worlds.trash(world, world.b, item.id);
    a.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
    expect(await worlds.push(world, a, item.id)).toEqual({ kind: "waiting", code: "reauthorizationRequired" });
    a.fake.putEvent("other", exceptionOf("second", DAY, THEIRS, WEEKLY));
    await worlds.pass(a);

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    const { rows } = await admin.query(
      "SELECT space_event_id AS id FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [a.tenantId, `second-${DAY}`],
    );
    expect(z.array(z.object({ id: z.uuid() })).parse(rows)).toEqual([{ id: item.id }]);
  });

  it("comes to the trashed day, once it is restored, from a second copy whose member's source gave way", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", {}, WEEKLY));
    await worlds.writeThrough(world, b, true);
    b.fake.putEvent("work", weekly("theirs", {}, WEEKLY));
    await worlds.pass(b);
    a.fake.putEvent("other", weekly("second", {}, WEEKLY));
    await worlds.pass(a);
    a.fake.removeCalendar("work");
    await worlds.pass(a);
    expect(await bindingsBrief(world, seriesId)).toEqual([
      "a null sourceOfTruth ended",
      "b work sourceOfTruth active",
      "a other observer active",
    ]);
    const { item } = await worlds.openOccurrence(world, b, seriesId, DAY);
    await worlds.trash(world, b, item.id);
    b.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
    expect(await worlds.push(world, b, item.id)).toEqual({ kind: "waiting", code: "reauthorizationRequired" });
    a.fake.putEvent("other", exceptionOf("second", DAY, THEIRS, WEEKLY));
    await worlds.pass(a);

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);

    await worlds.restore(world, b, item.id);
    for (let round = 0; round < 3; round += 1) {
      await worlds.push(world, b, item.id);
      await worlds.pass(b);
      await worlds.pass(a);
    }

    const [day, ...others] = await worlds.occurrencesOf(seriesId);
    expect(others).toEqual([]);
    expect(day).toMatchObject({ id: item.id, properties: THEIRS });
  });
});

describe("the source member deletes the event", () => {
  /** `b` holds the oldest writable observer; `a` a second copy in `other` unless it is the only one. */
  it.each([
    { title: "the only copy", second: false, passes: [["work"]] },
    { title: "every copy in one pass", second: true, passes: [["work", "other"]] },
    { title: "the bound copy first", second: true, passes: [["work"], ["other"]] },
    { title: "the other copy first", second: true, passes: [["other"], ["work"]] },
  ] as const)("cancels it and ends every binding: $title", async ({ second, passes }) => {
    const { world, eventId } = await attachedLunch();
    if (second) {
      world.a.fake.putEvent("other", lunch("lunch"));
      await worlds.pass(world.a);
    }
    for (const calendars of passes) {
      expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
      for (const calendar of calendars) world.a.fake.deleteEvent(calendar, "lunch");
      await worlds.pass(world.a);
    }
    await worlds.passUntilDecided(world.a);

    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
    expect((await worlds.bindings(world, eventId)).map((binding) => binding.state)).toEqual(
      second ? ["ended", "ended", "ended"] : ["ended", "ended"],
    );
    expect(await worlds.boundStates(world.a)).toEqual([]);
  });

  it("deletes the states of a series' exceptions with it, also when the binding had ended", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    world.a.fake.deleteEvent("work", "weekly-2026-12-09");
    world.a.fake.deleteEvent("work", "weekly");
    // The binding ends between the pass's own read of it and its step in the space, which waits for the membership. Raw
    // SQL: every production ending changes the membership, which is held here, or the account's calendars.
    const parked = await actWhileParked(
      admin,
      (fn) => runAsSystem("test", () => withTransaction(pool, fn)),
      (client) => holdMembership(client, world),
      () => worlds.pass(world.a),
      () =>
        admin.query(
          "UPDATE space_event_bindings SET state = 'ended', ended_at = now() WHERE event_id = $1 AND state = 'active'",
          [seriesId],
        ),
    );
    expect(parked).toMatchObject({ parkedSeen: true, parked: { status: "fulfilled" } });

    expect((await worlds.stored(seriesId)).properties.cancelled ?? null).toBeNull();
    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.properties.cancelled ?? null)).toEqual([null]);
    expect(await worlds.boundStates(world.a)).toEqual([]);
  });

  const holdMembership = (client: PoolClient, world: BoundWorld) =>
    client.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE", [
      world.space,
      world.a.userId,
    ]);

  it("waits for another member's pass that is about to write the Event, and then cancels", async () => {
    const { world, eventId } = await attachedLunch();
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.holdDeletions(world.a);
    world.b.fake.putEvent("work", lunch("lunch-b", { place: "Roof" }, "lunch-b-2"));

    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      (fn) => worlds.inTenant(world.space, fn),
      (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [eventId]),
      () => worlds.pass(world.b),
      () => worlds.pass(world.a),
    );

    expect({ parkedSeen, waited, parked: parked.status, outcome: outcome?.status }).toEqual({
      parkedSeen: true,
      waited: true,
      parked: "fulfilled",
      outcome: "fulfilled",
    });
    expect((await worlds.stored(eventId)).properties).toMatchObject({ cancelled: true, place: "Roof" });
    expect((await worlds.bindings(world, eventId)).map((binding) => binding.state)).toEqual(["ended", "ended"]);
  });

  it("does not deadlock with another member's pass that takes its binding before it writes the Event", async () => {
    const { world, eventId } = await attachedLunch();
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.holdDeletions(world.a);
    world.b.fake.putEvent("work", lunch("lunch-b", { place: "Roof" }, "lunch-b-2"));
    const { rows } = await admin.query("SELECT id FROM space_event_bindings WHERE event_id = $1 AND user_id = $2", [
      eventId,
      world.b.userId,
    ]);
    const { id: bindingOfB } = z.object({ id: z.uuid() }).parse(rows[0]);

    // `b`'s pass waits for its own binding while `a`'s cancellation wants the source's and then `b`'s.
    const { parkedSeen, waited, parked, outcome } = await actWhileParked(
      admin,
      (fn) => runAsSystem("test", () => withTransaction(pool, fn)),
      (client) => client.query("SELECT 1 FROM space_event_bindings WHERE id = $1 FOR UPDATE", [bindingOfB]),
      () => worlds.pass(world.b),
      () => worlds.pass(world.a),
    );

    expect({ parkedSeen, waited, parked: parked.status, outcome: outcome?.status }).toEqual({
      parkedSeen: true,
      waited: true,
      parked: "fulfilled",
      outcome: "fulfilled",
    });
    expect((await worlds.stored(eventId)).properties.cancelled).toBe(true);
  });
});

describe("the details of a copy first seen hidden, once they are seen after the space changed the Event", () => {
  const WEEKLY = { icalUid: "weekly@provider.example" };
  const DAY = "2026-12-09";
  const TEXT = { name: "Lunch", place: "Room" };

  /** `a`'s Event with the hidden copy `copy` of it in a calendar of `person`, and the title `Ours` in the space. */
  async function renamedBeside(person: "a" | "b", calendar: string, text: Partial<RemoteEventFields> = TEXT) {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch", text));
    await worlds.writeThrough(world, world.a, true);
    world[person].fake.putEvent(calendar, hiddenEvent(lunch("copy", TEXT)));
    await worlds.pass(world[person]);
    await worlds.edit(world, world.a, eventId, { name: "Ours" });
    await worlds.push(world, world.a, eventId);
    return { world, eventId };
  }

  const sourceOf = async (world: BoundWorld, eventId: string) =>
    (await bindingsBrief(world, eventId)).filter((binding) => binding.endsWith("sourceOfTruth active"));

  it("leave the space's title when another member's copy became the source, and bring what the Event has not", async () => {
    const { world, eventId } = await renamedBeside("b", "work", { name: "Lunch", place: null });
    expect((await worlds.stored(eventId)).properties.place ?? null).toBeNull();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    expect(await sourceOf(world, eventId)).toEqual(["b work sourceOfTruth active"]);

    world.b.fake.putEvent("work", lunch("copy", TEXT, "seen"));
    await worlds.pass(world.b);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Ours", place: "Room" });

    world.b.fake.putEvent("work", lunch("copy", { ...TEXT, name: "Theirs" }, "renamed"));
    await worlds.pass(world.b);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Theirs", place: "Room" });
  });

  it("leave a waiting title that the push of the new source merges with them, and count as seen after it", async () => {
    const { world, eventId } = await renamedBeside("b", "work");
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    await worlds.edit(world, world.b, eventId, { name: "Ours again" });

    world.b.fake.putEvent("work", lunch("copy", TEXT, "seen"));
    expect(await worlds.push(world, world.b, eventId)).toEqual({ kind: "merged", overwritten: [] });
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Ours again", place: "Room" });
    expect(world.b.fake.event("work", "copy").fields).toMatchObject({ name: "Ours again", place: "Room" });
    expect(await noticesOf(eventId)).toEqual([]);

    // The push read the details, so they count as seen.
    world.b.fake.putEvent("work", lunch("copy", { ...TEXT, name: "Theirs" }, "renamed"));
    await worlds.edit(world, world.b, eventId, { name: "Ours once more" });
    expect(await worlds.push(world, world.b, eventId)).toEqual({ kind: "merged", overwritten: ["name"] });
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Theirs" });
    expect(await noticesOf(eventId)).toEqual(["calendar_change_overwritten"]);
  });

  it.each([{ changed: false }, { changed: true }])(
    "refuse the push of a title while they stay hidden, and stay unseen after it; its time changed there: $changed",
    async ({ changed }) => {
      const { world, eventId } = await renamedBeside("b", "work");
      await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
      await runQueuedPairingJobs(admin, pool, world.space);
      await worlds.edit(world, world.b, eventId, { name: "Ours again" });
      if (changed) {
        const moved = hiddenEvent(lunch("copy", { ...TEXT, timeTo: "14:00" }));
        world.b.fake.putEvent("work", { ...moved, etag: '"moved"' });
      }
      await expectRefused(world, world.b, eventId);
      const kept = { name: "Ours again", timeTo: changed ? "14:00" : "13:00" };
      expect((await worlds.stored(eventId)).properties).toMatchObject(kept);

      world.b.fake.putEvent("work", lunch("copy", { ...TEXT, timeTo: kept.timeTo, name: "Theirs" }, "seen"));
      await worlds.edit(world, world.b, eventId, { name: "Ours once more" });
      expect(await worlds.push(world, world.b, eventId)).toEqual({ kind: "merged", overwritten: [] });
      expect((await worlds.stored(eventId)).properties).toMatchObject({ ...kept, name: "Ours once more" });
      expect(await noticesOf(eventId)).toEqual([]);
    },
  );

  it("leave the space's title when the source's calendar is gone and the member's other copy became the source", async () => {
    const { world, eventId } = await renamedBeside("a", "other");
    world.a.fake.removeCalendar("work");
    await worlds.pass(world.a);
    expect(await sourceOf(world, eventId)).toEqual(["a other sourceOfTruth active"]);

    world.a.fake.putEvent("other", lunch("copy", TEXT, "seen"));
    await worlds.pass(world.a);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Ours", place: "Room" });
  });

  it("bring nothing of an observer's when a visible event takes its place", async () => {
    const { world, eventId } = await renamedBeside("b", "work");
    world.b.fake.deleteEvent("work", "copy");
    world.b.fake.putEvent("work", lunch("second", TEXT));
    await worlds.pass(world.b);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ name: "Ours", place: "Room" });
    expect(await worlds.boundStates(world.b)).toMatchObject([{ remoteId: "second", spaceEventId: eventId }]);
  });

  it.each([
    { what: "seen with its rule", detailsHidden: false },
    { what: "answered with its rule and nothing else", detailsHidden: true },
  ])("leave the space's own repeat and its excluded days when an observer's series is $what", async (row) => {
    const world = await worlds.newWorld();
    const { seriesId } = await worlds.attachOwnRecurrence(world, world.a);
    const before = (await worlds.stored(seriesId)).properties;
    await worlds.writeThrough(world, world.a, true);
    const copy = weekly(
      "copy",
      { recurrenceRule: "FREQ=WEEKLY;WKST=MO;BYDAY=WE", exceptionDates: ["2026-12-16T09:00"] },
      { icalUid: z.string().parse(before.icalUid) },
    );
    world.b.fake.putEvent("work", hiddenEvent(copy));
    await worlds.pass(world.b);

    const { recurrenceRule, exceptionDates } = copy.fields;
    const hidden = hiddenEvent(copy);
    const answer = row.detailsHidden
      ? { ...hidden, fields: { ...hidden.fields, recurrenceRule, exceptionDates } }
      : { ...copy };
    world.b.fake.putEvent("work", { ...answer, etag: '"next"' });
    await worlds.pass(world.b);
    expect((await worlds.stored(seriesId)).properties).toEqual(before);
  });

  it.each([
    { renamed: true, name: "Ours" },
    { renamed: false, name: "Theirs" },
  ])(
    "give an observer's exception its own title unless the space renamed the day: $renamed",
    async ({ renamed, name }) => {
      const world = await worlds.newWorld();
      const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", {}, WEEKLY), {
        others: renamed ? [exceptionOf("weekly", DAY, {}, WEEKLY)] : [],
      });
      await worlds.writeThrough(world, world.a, true);
      world.b.fake.putEvent("work", weekly("copy", {}, WEEKLY));
      await worlds.pass(world.b);
      const exception = exceptionOf("copy", DAY, { name: "Theirs" }, WEEKLY);
      world.b.fake.putEvent("work", hiddenEvent(exception));
      await worlds.pass(world.b);
      const [day] = await worlds.occurrencesOf(seriesId);
      if (day === undefined) throw new Error("The space series has no exception");
      expect(day.properties).toMatchObject({ name: "Weekly" });
      if (renamed) {
        await worlds.edit(world, world.a, day.id, { name: "Ours" });
        expect(await worlds.push(world, world.a, day.id)).toMatchObject({ kind: "sent" });
      }

      world.b.fake.putEvent("work", { ...exception, etag: '"seen"' });
      await worlds.pass(world.b);
      expect((await worlds.stored(day.id)).properties).toMatchObject({ name });
    },
  );

  it("are no change of the member's that a later move of the series brings over a waiting title", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", {}, WEEKLY));
    const copies = [weekly("copy", {}, WEEKLY), exceptionOf("copy", DAY, {}, WEEKLY)];
    for (const copy of copies) {
      world.a.fake.putEvent("other", hiddenEvent(copy));
      await worlds.pass(world.a);
    }
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The space series has no exception");
    await worlds.edit(world, world.a, day.id, { name: "Ours" });
    for (const copy of copies) world.a.fake.putEvent("other", { ...copy, etag: `"${copy.remoteId}-seen"` });
    await worlds.pass(world.a);

    world.a.fake.deleteEvent("work", "weekly");
    await worlds.pass(world.a);
    await worlds.push(world, world.a, day.id);
    expect((await worlds.stored(day.id)).properties).toMatchObject({ name: "Ours" });
    expect(world.a.fake.event("other", `copy-${DAY}`).fields).toMatchObject({ name: "Ours" });
  });

  it("of an exception that a move brought are no change either, so a waiting title of its day stays", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", {}, WEEKLY));
    await worlds.writeThrough(world, world.a, true);
    const exception = exceptionOf("copy", DAY, { name: "Theirs" }, WEEKLY);
    world.a.fake.putEvent("other", hiddenEvent(weekly("copy", {}, WEEKLY)));
    world.a.fake.putEvent("other", hiddenEvent(exception));
    world.a.fake.deleteEvent("work", "weekly");
    await worlds.pass(world.a);
    expect(await sourceOf(world, seriesId)).toEqual(["a other sourceOfTruth active"]);
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The space series has no exception");
    expect(day.properties).toMatchObject({ name: "Weekly" });
    await worlds.edit(world, world.b, day.id, { name: "Ours" });

    world.a.fake.putEvent("other", { ...exception, etag: '"seen"' });
    expect(await worlds.push(world, world.a, day.id)).toEqual({ kind: "merged", overwritten: [] });
    expect((await worlds.stored(day.id)).properties).toMatchObject({ name: "Ours" });
    expect(await noticesOf(day.id)).toEqual([]);
  });

  describe("of a series whose source they were hidden from", () => {
    const FIRST_DAY = "2026-12-02";
    /** The day the space excludes, which the source's copy does not. */
    const OWN_DAY = "2026-12-23";
    const RULE = "FREQ=WEEKLY;BYDAY=WE";
    const at = (...days: string[]) => days.map((day) => `${day}T09:00`);

    /** A series of the space whose source is `b`'s copy, seen without its details only. */
    async function hiddenSource() {
      const world = await worlds.newWorld();
      const seriesId = await worlds.attachRemote(
        world,
        world.a,
        weekly("weekly", { exceptionDates: at(OWN_DAY) }, WEEKLY),
      );
      const hidden = hiddenEvent(weekly("copy", {}, WEEKLY));
      world.b.fake.putEvent("work", hidden);
      await worlds.pass(world.b);
      await worlds.writeThrough(world, world.b, true);
      await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
      await runQueuedPairingJobs(admin, pool, world.space);
      expect(await sourceOf(world, seriesId)).toEqual(["b work sourceOfTruth active"]);
      expect((await worlds.stored(seriesId)).properties).toMatchObject({ exceptionDates: at(OWN_DAY) });

      /** `b` sees the details of the series, with the ETag it had while they were hidden. */
      const show = (fields: Partial<Parameters<typeof remoteEvent>[1]> = {}) =>
        world.b.fake.putEvent("work", weekly("copy", fields, { ...WEEKLY, etag: hidden.etag }));
      const seriesAtProvider = () => world.b.fake.event("work", "copy").fields;
      return { world, seriesId, show, seriesAtProvider };
    }

    /** Takes the queued sync of `b`'s account from the queue; returns how many there were. */
    async function takeSyncJob({ b }: BoundWorld): Promise<number | null> {
      const { rowCount } = await admin.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
        `calendar-account-sync:${b.accountId}`,
      ]);
      return rowCount;
    }

    const putsOf = ({ b }: BoundWorld) => b.fake.writes.filter(({ kind }) => kind === "put").length;

    it.each([{ way: "a pass" }, { way: "a push" }] as const)(
      "take a day the provider excluded off the space's series and cancel its occurrence, seen by $way",
      async ({ way }) => {
        const { world, seriesId, show, seriesAtProvider } = await hiddenSource();
        const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
        show({ exceptionDates: at(DAY) });

        if (way === "a pass") await worlds.pass(world.b);
        else {
          await worlds.edit(world, world.b, seriesId, { name: "Ours" });
          expect(await worlds.push(world, world.b, seriesId)).toEqual({ kind: "merged", overwritten: [] });
          expect(seriesAtProvider()).toMatchObject({
            name: "Ours",
            recurrenceRule: RULE,
            exceptionDates: at(DAY, OWN_DAY),
          });
        }

        expect((await worlds.stored(seriesId)).properties).toMatchObject({
          recurrenceRule: RULE,
          exceptionDates: at(DAY, OWN_DAY),
        });
        expect((await worlds.stored(occurrence.id)).properties).toMatchObject({ cancelled: true });
      },
    );

    it.each([{ day: FIRST_DAY }, { day: DAY }])(
      "are awaited by the push of the trashed day $day, which then excludes it at the provider and leaves the rule there",
      async ({ day }) => {
        const { world, seriesId, show, seriesAtProvider } = await hiddenSource();
        const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, day);
        await worlds.trash(world, world.b, occurrence.id);
        const push = () => worlds.push(world, world.b, occurrence.id);

        const WAITS = { kind: "waiting", code: SERIES_HIDDEN_PUSH_CODE };
        await takeSyncJob(world);

        expect(await push()).toEqual(WAITS);
        expect(await takeSyncJob(world)).toBe(1);
        // However many passes find the rule still hidden, the push waits on, and only its first wait queues one.
        for (let pass = 0; pass <= MAX_EVENT_PUSH_ATTEMPTS; pass += 1) {
          await worlds.pass(world.b);
          expect(await push()).toEqual(WAITS);
        }
        expect(await takeSyncJob(world)).toBe(0);
        show();
        expect(await push()).toEqual(WAITS);
        expect(putsOf(world)).toBe(0);

        await worlds.pass(world.b);
        expect(await push()).toEqual({ kind: "sent", operation: "delete" });
        expect(seriesAtProvider()).toMatchObject({ recurrenceRule: RULE, exceptionDates: at(day) });
        expect((await worlds.stored(seriesId)).properties).toMatchObject({ exceptionDates: at(day, OWN_DAY) });
      },
    );

    it("leave a day whose change waits the title of the renamed series, once its new exception is seen", async () => {
      const { world, seriesId } = await hiddenSource();
      await worlds.edit(world, world.b, seriesId, { name: "Ours" });
      const { item: day } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
      await worlds.edit(world, world.b, day.id, { place: "Our room" });
      const exception = exceptionOf("copy", DAY, { name: "Weekly" }, WEEKLY);
      world.b.fake.putEvent("work", hiddenEvent(exception));
      await worlds.pass(world.b);

      world.b.fake.putEvent("work", { ...exception, etag: '"seen"' });
      expect(await worlds.push(world, world.b, day.id)).toEqual({ kind: "merged", overwritten: [] });
      const kept = { name: "Ours", place: "Our room" };
      expect((await worlds.stored(day.id)).properties).toMatchObject(kept);
      expect(world.b.fake.event("work", `copy-${DAY}`).fields).toMatchObject(kept);
    });

    it("do not keep the trashed series at the provider", async () => {
      const { world, seriesId } = await hiddenSource();
      await worlds.trash(world, world.b, seriesId);
      expect(await worlds.push(world, world.b, seriesId)).toEqual({ kind: "sent", operation: "delete" });
      expect(world.b.fake.events("work").map(({ remoteId }) => remoteId)).not.toContain("copy");
    });

    it.each([{ restored: false }, { restored: true }])(
      "are awaited by a trashed day with one queued pass while a change of the series waits; restored between: $restored",
      async ({ restored }) => {
        const { world, seriesId } = await hiddenSource();
        const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
        await worlds.edit(world, world.b, seriesId, { name: "Ours" });
        await worlds.trash(world, world.b, occurrence.id);
        if (restored) {
          await worlds.restore(world, world.b, occurrence.id);
          await worlds.trash(world, world.b, occurrence.id);
        }
        await takeSyncJob(world);

        const queued: (number | null)[] = [];
        for (let wait = 0; wait < 3; wait += 1) {
          expect(await worlds.push(world, world.b, occurrence.id)).toMatchObject({ kind: "waiting" });
          queued.push(await takeSyncJob(world));
          await worlds.pass(world.b);
        }
        expect(queued).toEqual([1, 0, 0]);
      },
    );

    it("are those of the new copy where the space has them from it, so its next change is told as any other", async () => {
      const { world, seriesId } = await hiddenSource();
      const second = (name: string) => weekly("moved", { name }, { ...WEEKLY, etag: `"${name}"` });
      for (const name of ["Weekly", "First"]) {
        world.b.fake.putEvent("other", second(name));
        await worlds.pass(world.b);
      }
      expect((await worlds.stored(seriesId)).properties).toMatchObject({ name: "First" });
      await worlds.edit(world, world.b, seriesId, { name: "Ours" });
      world.b.fake.putEvent("other", second("Second"));
      await worlds.pass(world.b);

      world.b.fake.deleteEvent("work", "copy");
      await worlds.pass(world.b);
      expect((await worlds.stored(seriesId)).properties).toMatchObject({ name: "Second" });
      expect(await noticesOf(seriesId)).toEqual(["calendar_change_overwritten"]);
    });

    it.each([{ waits: true }, { waits: false }])(
      "leave the space its own when the member moves the event to a calendar that shows them; a title of the series waits: $waits",
      async ({ waits }) => {
        const { world, seriesId } = await hiddenSource();
        const CHANGED_DAY = "2026-12-16";
        world.b.fake.putEvent("work", hiddenEvent(exceptionOf("copy", CHANGED_DAY, {}, WEEKLY)));
        await worlds.pass(world.b);
        const [exception] = await worlds.occurrencesOf(seriesId);
        if (exception === undefined) throw new Error("The space series has no exception");
        await worlds.edit(world, world.b, exception.id, { name: "Our day" });
        const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
        if (waits) await worlds.edit(world, world.b, seriesId, { name: "Ours" });
        const name = waits ? "Ours" : "Weekly";
        const theirs = { name: "Theirs", place: "Room", recurrenceRule: "FREQ=WEEKLY;WKST=MO;BYDAY=WE" };
        for (const remoteId of ["copy", `copy-${CHANGED_DAY}`]) world.b.fake.deleteEvent("work", remoteId);
        world.b.fake.putEvent("other", weekly("moved", { ...theirs, exceptionDates: at(DAY) }, WEEKLY));
        world.b.fake.putEvent("other", exceptionOf("moved", CHANGED_DAY, { name: "Their day" }, WEEKLY));
        await worlds.pass(world.b);

        expect(await sourceOf(world, seriesId)).toEqual(["b other sourceOfTruth active"]);
        const expected = { name, place: "Room A", recurrenceRule: RULE, exceptionDates: at(DAY, OWN_DAY) };
        expect((await worlds.stored(seriesId)).properties).toMatchObject(expected);
        expect((await worlds.stored(occurrence.id)).properties).toMatchObject({ cancelled: true });
        expect((await worlds.stored(exception.id)).properties).toMatchObject({ name: "Our day" });
        expect(await noticesOf(seriesId)).toEqual([]);
        expect(await noticesOf(exception.id)).toEqual([]);
        if (!waits) return;
        expect(await worlds.push(world, world.b, seriesId)).toMatchObject({ kind: "sent" });
        expect(world.b.fake.event("other", "moved").fields).toMatchObject(expected);
      },
    );

    it.each([{ way: "a pass" }, { way: "a push" }] as const)(
      "leave the space its own rule when an answer names one while it hides the rest, met by $way",
      async ({ way }) => {
        const { world, seriesId } = await hiddenSource();
        const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
        const hidden = hiddenEvent(weekly("copy", {}, WEEKLY));
        const named = { recurrenceRule: "FREQ=WEEKLY;WKST=MO;BYDAY=WE", exceptionDates: at(DAY) };
        world.b.fake.putEvent("work", { ...hidden, etag: '"named"', fields: { ...hidden.fields, ...named } });
        if (way === "a pass") await worlds.pass(world.b);
        else {
          await worlds.edit(world, world.b, seriesId, { name: "Ours" });
          await expectRefused(world, world.b, seriesId);
        }

        expect((await worlds.stored(seriesId)).properties).toMatchObject({
          name: way === "a pass" ? "Weekly" : "Ours",
          recurrenceRule: RULE,
          exceptionDates: at(DAY, OWN_DAY),
        });
        expect((await worlds.stored(occurrence.id)).properties).toMatchObject({ cancelled: true });
      },
    );

    it("refuse the push of a renamed day whose exception the provider lacks, while they stay hidden", async () => {
      const { world, seriesId } = await hiddenSource();
      const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
      await worlds.edit(world, world.b, occurrence.id, { name: "Our day" });
      await expectRefused(world, world.b, occurrence.id);
      expect((await worlds.stored(occurrence.id)).properties).toMatchObject({ name: "Our day" });
    });

    it("let a trashed day be excluded once the rule is known, without a waiting title of the series", async () => {
      const { world, seriesId, seriesAtProvider } = await hiddenSource();
      const hidden = hiddenEvent(weekly("copy", {}, WEEKLY));
      const fields = { ...hidden.fields, recurrenceRule: RULE, exceptionDates: null };
      world.b.fake.putEvent("work", { ...hidden, etag: '"named"', fields });
      await worlds.pass(world.b);
      await worlds.edit(world, world.b, seriesId, { name: "Ours" });
      const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
      await worlds.trash(world, world.b, occurrence.id);

      expect(await worlds.push(world, world.b, occurrence.id)).toEqual({ kind: "sent", operation: "delete" });
      expect(seriesAtProvider()).toEqual({ ...fields, exceptionDates: at(DAY) });
      expect((await worlds.stored(seriesId)).properties).toMatchObject({
        name: "Ours",
        exceptionDates: at(DAY, OWN_DAY),
      });
    });

    it("are awaited by the push of a changed day once they are shown", async () => {
      const { world, seriesId, show, seriesAtProvider } = await hiddenSource();
      const { item: occurrence } = await worlds.openOccurrence(world, world.b, seriesId, DAY);
      await worlds.edit(world, world.b, occurrence.id, { name: "Our day" });
      show({ exceptionDates: at("2026-12-30") });
      expect(await worlds.push(world, world.b, occurrence.id)).toEqual({
        kind: "waiting",
        code: SERIES_CHANGED_PUSH_CODE,
      });
      expect(putsOf(world)).toBe(0);

      await worlds.pass(world.b);
      expect(await worlds.push(world, world.b, occurrence.id)).toMatchObject({ kind: "sent" });
      expect(world.b.fake.event("work", `copy@${DAY}T09:00`).fields).toMatchObject({ name: "Our day" });
      expect(seriesAtProvider()).toMatchObject({ recurrenceRule: RULE, exceptionDates: at("2026-12-30") });
    });
  });
});
