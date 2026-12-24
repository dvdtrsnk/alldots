import "../domainWriteHooks.js";
import type { Pool, PoolClient } from "pg";
import { runAsSystem } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CalendarSyncReauthorizationRequiredError } from "../calendar/sync/adapter.js";
import { withTransaction } from "../db/pool.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent, runAccountSyncPass, withoutDeletions } from "../testSupport/accountCalendarFixture.js";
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
    // Ends the pass or push once the space's transaction that took the deleted master or single Event committed.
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
      { who: "a", calendar: "work", role: "sourceOfTruth", state: "ended", writable: true, privateDetails },
      { who: "b", calendar: "work", role: "observer", state: "active", writable: true, privateDetails: true },
      { who: "a", calendar: "other", role: "sourceOfTruth", state: "active", writable: true, privateDetails },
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

  it("makes the oldest of the member's writable copies the source, a merged one with another UID included", async () => {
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
      { calendar: "other", role: "sourceOfTruth", state: "active", privateDetails: false },
      { calendar: "spare", role: "observer", state: "active", privateDetails: true },
    ]);
    expect((await worlds.stored(eventId)).properties.cancelled ?? null).toBeNull();
  });

  it("leaves the copy in a read-only calendar an observer and cancels", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, lunch("lunch"));
    world.a.fake.putEvent("feed", lunch("subscribed"));
    world.a.fake.deleteEvent("work", "lunch");
    await worlds.pass(world.a);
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

  /** How the deletion of the old copy is met: by a pass, or by a push first; either may end once the space is written. */
  const WAYS = [
    { way: "a pass", byPush: false, stops: false },
    { way: "a pass that stops after the space was written", byPush: false, stops: true },
    { way: "a push", byPush: true, stops: false },
    { way: "a push that stops after the space was written", byPush: true, stops: true },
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

  /** The deletion of the old copy is met; `waitingId` is an item whose change waits. Everything queued then runs. */
  async function meet(world: BoundWorld, { byPush, stops }: Way, waitingId: string): Promise<void> {
    const { a } = world;
    if (byPush) {
      expect(await worlds.push(world, a, waitingId)).toEqual({ kind: "waiting", code: "remoteEventGone" });
      await passWithoutDeletions(a);
    }
    mocks.stopsAfterMove = stops;
    const met = byPush ? worlds.push(world, a, waitingId) : worlds.pass(a);
    if (stops) await met.catch(() => undefined);
    else await met;
    expect(mocks.stopsAfterMove).toBe(false);
    await settle(world);
  }

  /** Runs what is left to do on both sides, a listing of every event included, until nothing waits. */
  async function settle(world: BoundWorld): Promise<void> {
    const { a } = world;
    for (let round = 0; round < 2; round += 1) {
      await worlds.pass(a);
      for (const { event_item_id: itemId, status } of await worlds.pushes(world)) {
        if (status === "pending") await worlds.push(world, a, itemId);
      }
      await worlds.forgetCursors(a);
    }
    await worlds.pass(a);
    expect((await worlds.pushes(world)).filter(({ status }) => status !== "sent")).toEqual([]);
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

  /** The kinds of the notifications about the item, in every tenant. */
  async function noticesOf(itemId: string): Promise<string[]> {
    const { rows } = await admin.query("SELECT kind FROM notifications WHERE source_id = $1 ORDER BY kind", [itemId]);
    return z
      .array(z.object({ kind: z.string() }))
      .parse(rows)
      .map(({ kind }) => kind);
  }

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
    // A run that stops after the space was written loses the notification.
    expect(await noticesOf(eventId)).toEqual(told && !way.stops ? TOLD : []);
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

  describe("a second copy that lived beside the source's", () => {
    /** The second copy, paired with another time; the space then goes on without it. */
    async function pairedBeside(others: ReturnType<typeof remoteEvent>[] = []) {
      const { world, eventId: seriesId } = await shared(weekly("weekly", {}, WEEKLY), { others });
      world.a.fake.putEvent("other", weekly("copy", { ...THEIRS }, WEEKLY));
      await worlds.pass(world.a);
      expect(await inSpace(seriesId)).toMatchObject({ timeFrom: "09:00" });
      return { world, seriesId };
    }

    /** The pass of another member's copy changes the time in the space, which queues no push. */
    async function bringOursBySync(world: BoundWorld, seriesId: string): Promise<void> {
      world.b.fake.putEvent("work", weekly("weekly-b", {}, WEEKLY));
      await worlds.pass(world.b);
      world.b.fake.putEvent("work", weekly("weekly-b", { ...OURS }, WEEKLY));
      await worlds.pass(world.b);
      expect(await inSpace(seriesId)).toMatchObject(OURS);
      expect(await worlds.pushes(world)).toEqual([]);
    }

    const sends = async (world: BoundWorld, itemId: string) =>
      expect(await worlds.push(world, world.a, itemId)).toMatchObject({ kind: "sent" });

    it.each([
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
    ])("changes nothing in the space when $what", async ({ others, meanwhile }) => {
      const { world, seriesId } = await pairedBeside(others);
      await meanwhile(world, seriesId);
      const before = [await worlds.stored(seriesId), ...(await worlds.occurrencesOf(seriesId))];
      const days = await shown(world);
      move(world, []);
      await worlds.pass(world.a);

      expect([await worlds.stored(seriesId), ...(await worlds.occurrencesOf(seriesId))]).toEqual(before);
      expect(await shown(world)).toEqual(days);
      expect(await worlds.boundStates(world.a)).toEqual([
        { calendar: "other", remoteId: "copy", spaceEventId: seriesId },
      ]);
    });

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
      expect(await noticesOf(seriesId)).toEqual([]);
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
      expect(await noticesOf(id)).toEqual(told && !way.stops ? TOLD : []);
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
      { what: "both copies have an exception of", others: [exceptionOf("weekly", DAY)] },
      { what: "only the new copy has an exception of", others: [] },
    ])(
      "sends a waiting change of a day $what over a value a sync brought after the new copy got the exception",
      async ({ others }) => {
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
        expect(await noticesOf(itemId)).toEqual([]);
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
