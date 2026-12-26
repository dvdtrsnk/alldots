import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { runAsSystem, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getSourceOfTruthBinding, setFollowerRole } from "../calendar/calendarBindingStore.js";
import { CalendarSyncProviderError, CalendarSyncReauthorizationRequiredError } from "../calendar/sync/adapter.js";
import { withTransaction } from "../db/pool.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import {
  queuedMergeProposalJobs,
  remoteEvent,
  runAccountSyncPass,
  runQueuedPairingJobs,
  withoutDeletions,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A member merged a copy with another UID into a space Event, the copy became the Event's source of truth, and the member
// moves it to another of their calendars: the Event follows it there, as it follows a copy with the Event's own UID
// (`boundEventCalendarMove.test.ts`). A deletion with no new copy that can be the source cancels the Event.

const LOOKUP = vi.hoisted(() => ({ toCome: 0, after: () => Promise.resolve() }));

vi.mock("../calendar/sync/boundEventPairing.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPairing.js")>();
  return {
    ...original,
    findSpaceEventsByUid: async (...args: Parameters<typeof original.findSpaceEventsByUid>) => {
      const found = await original.findSpaceEventsByUid(...args);
      LOOKUP.toCome -= 1;
      if (LOOKUP.toCome === 0) await LOOKUP.after();
      return found;
    },
  };
});

const BINDING_READ = vi.hoisted(() => ({ after: null as (() => Promise<void>) | null }));

vi.mock("../calendar/calendarBindingStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/calendarBindingStore.js")>();
  return {
    ...original,
    insertActiveSpaceEventBinding: async (...args: Parameters<typeof original.insertActiveSpaceEventBinding>) => {
      const read = await original.insertActiveSpaceEventBinding(...args);
      const { after } = BINDING_READ;
      BINDING_READ.after = null;
      await after?.();
      return read;
    },
  };
});

/** Runs `step` once, when the `count`th lookup of Events by UID from here on has its answer. */
function afterLookup(count: number, step: () => Promise<void>): void {
  Object.assign(LOOKUP, { toCome: count, after: step });
}

pinServerDay("2026-12-01");

/** The UID of the space Event, and that of the copy that `a` merges into it. */
const UID = "lunch@provider.example";
const OWN_UID = "own-lunch@provider.example";

type Fields = Partial<Parameters<typeof remoteEvent>[1]>;
type Remote = ReturnType<typeof remoteEvent>;
type Calendar = "work" | "other" | "spare" | "feed";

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
  await pool.end();
});

const lunch = (remoteId: string, icalUid: string, fields: Fields = {}, etag = remoteId): Remote =>
  remoteEvent(
    remoteId,
    {
      name: "Lunch",
      place: "Room A",
      date: "2026-12-10",
      timeFrom: "12:00",
      timeTo: "13:00",
      timeZone: "Europe/Prague",
      ...fields,
    },
    { icalUid, etag: `"${etag}"` },
  );

/** An event that somebody else organizes and the account is invited to. */
const ORGANIZER = { email: "boss@example.com", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
const INVITED: Partial<Remote> = { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "needsAction" };

/** How the copy that `a` merged became the source of truth. */
const SETUPS = [
  { how: "accepted while the Event had no source", sharedByMember: true },
  { how: "made the source when the former source's member left", sharedByMember: false },
] as const;
type Setup = (typeof SETUPS)[number];
const [NO_SOURCE, MEMBER_LEFT] = SETUPS;

/** The Event as it is shared, and `a`'s copy in `other`, each with its exceptions. */
interface Events {
  shared: Remote[];
  copy: Remote[];
}
const LUNCHES: Events = { shared: [lunch("lunch", UID)], copy: [lunch("copy", OWN_UID)] };

/**
 * `a`'s merged copy `copy` in their calendar `other` is the source of the Event, and `owner` follows it with a younger
 * copy that has the Event's UID.
 */
async function mergedSource(
  { shared, copy }: Events = LUNCHES,
  { sharedByMember }: Setup = NO_SOURCE,
  world: BoundWorld | null = null,
) {
  world ??= await worlds.newWorld();
  const { a, b, owner } = world;
  const [event, ...others] = shared;
  if (event === undefined) throw new Error("Nothing is shared");
  const eventId = await worlds.attachRemote(world, sharedByMember ? a : b, event, { others });
  if (sharedByMember) {
    a.fake.removeCalendar("work");
    await worlds.pass(a);
  }
  await merge(world, eventId, copy);
  if (!sharedByMember) await runAsSystem("test", () => leaveSpace(pool, world.space, b.userId));
  await runQueuedPairingJobs(admin, pool, world.space);
  for (const { remoteId, ...followed } of shared) {
    const seriesRemoteId = followed.seriesRemoteId === null ? null : "followed";
    const id = seriesRemoteId === null ? "followed" : `followed-${remoteId}`;
    owner.fake.putEvent("work", { ...followed, remoteId: id, seriesRemoteId });
  }
  await worlds.pass(owner);
  await worlds.writeThrough(world, a, true);
  expect(await activeBindings(world, eventId)).toEqual([
    "a other sourceOfTruth merged private",
    "owner work observer private",
  ]);
  return { world, eventId };
}

/** `a` merges their own event into the Event; `copy` is it and its exceptions, in their calendar `other`. */
async function merge({ a }: BoundWorld, eventId: string, copy: readonly Remote[]): Promise<void> {
  for (const event of copy) a.fake.putEvent("other", event);
  await worlds.pass(a);
  await worlds.acceptMerge(a, eventId);
}

const activeBindings = async (world: BoundWorld, eventId: string) =>
  (await worlds.bindings(world, eventId))
    .filter(({ state }) => state === "active")
    .map(({ who, calendar, role, merged, privateDetails }) =>
      [who, calendar, role, ...(merged ? ["merged"] : []), ...(privateDetails ? ["private"] : [])].join(" "),
    );

const isCancelled = async (eventId: string) => (await worlds.stored(eventId)).properties.cancelled === true;

/** The Event stands, and `a`'s copy in `calendar` is its source. */
async function expectSourceIn(world: BoundWorld, eventId: string, calendar: string): Promise<void> {
  expect(await isCancelled(eventId)).toBe(false);
  expect(await activeBindings(world, eventId)).toEqual([
    "owner work observer private",
    `a ${calendar} sourceOfTruth merged private`,
  ]);
}

/** The member's app removes every event of the calendar. */
function clear({ fake }: Person, calendar: Calendar): void {
  for (const { remoteId } of fake.events(calendar)) fake.deleteEvent(calendar, remoteId);
}

const ORDERS = [
  { order: "in one pass", listedEarlier: false },
  { order: "in two passes, the new copy first", listedEarlier: true },
] as const;

/** `events` appear in `to`, and what `from` has is gone. */
async function move(
  a: Person,
  { from = "other", to = "spare" }: { from?: Calendar; to?: Calendar },
  events: readonly Remote[],
  { listedEarlier }: { listedEarlier: boolean } = { listedEarlier: false },
): Promise<void> {
  for (const event of events) a.fake.putEvent(to, event);
  if (listedEarlier) await worlds.pass(a);
  clear(a, from);
  await worlds.pass(a);
}

const contentOf = ({ place = null, timeFrom = null, description = null, url = null }: Record<string, unknown>) => ({
  place,
  timeFrom,
  description,
  url,
});
const inSpace = async (itemId: string) => contentOf((await worlds.stored(itemId)).properties);

describe.each(SETUPS)("a merged copy that is the source, $how", (setup) => {
  it.each(ORDERS)("takes the Event along to another calendar, twice, seen $order", async (order) => {
    const { world, eventId } = await mergedSource(LUNCHES, setup);
    const before = await worlds.stored(eventId);

    await move(world.a, {}, [lunch("moved", OWN_UID)], order);
    await expectSourceIn(world, eventId, "spare");
    expect(await worlds.stored(eventId)).toEqual(before);

    await move(world.a, { from: "spare", to: "other" }, [lunch("moved-again", OWN_UID)], order);
    await expectSourceIn(world, eventId, "other");
    expect(await worlds.stored(eventId)).toEqual(before);
    expect(await worlds.personalEventCount(world.a, "Lunch")).toBe(0);

    world.a.fake.putEvent("other", lunch("moved-again", OWN_UID, { timeFrom: "12:30" }, "later"));
    await worlds.pass(world.a);
    expect((await inSpace(eventId)).timeFrom).toBe("12:30");
    world.a.fake.deleteEvent("other", "moved-again");
    await worlds.settle(world, [world.a]);
    expect(await isCancelled(eventId)).toBe(true);
  });
});

describe("the new copy of a merged source", () => {
  it("takes the Event along to a calendar of the member's second account, whose pass runs first", async () => {
    const { world, eventId } = await mergedSource();
    const second = await worlds.secondAccount(world.a, "second");
    second.fake.putEvent("second", lunch("moved", OWN_UID, { timeFrom: "11:00" }));
    await worlds.pass(second);
    clear(world.a, "other");
    await worlds.pass(world.a);

    await expectSourceIn(world, eventId, "second");
    expect((await inSpace(eventId)).timeFrom).toBe("11:00");
  });

  it("writes nothing into the space while the former one is still there", async () => {
    const { world, eventId } = await mergedSource();
    const before = await worlds.stored(eventId);
    world.a.fake.putEvent("spare", lunch("moved", OWN_UID, { place: "Roof" }));
    await worlds.pass(world.a);
    expect(await queuedMergeProposalJobs(admin, world.a.tenantId)).toEqual([]);

    world.a.fake.putEvent("spare", lunch("moved", OWN_UID, { place: "Attic", timeFrom: "11:00" }, "moved-2"));
    await worlds.pass(world.a);

    expect(await worlds.stored(eventId)).toEqual(before);
    expect(await activeBindings(world, eventId)).toEqual([
      "a other sourceOfTruth merged private",
      "owner work observer private",
      "a spare observer merged private",
    ]);
  });

  it.each([
    { met: "a pass", byPush: false },
    { met: "the push", byPush: true },
  ])(
    "brings the time changed with the move and the waiting change of the space, met by $met first",
    async ({ byPush }) => {
      const { world, eventId } = await mergedSource();
      const { a, owner } = world;
      await worlds.edit(world, owner, eventId, { place: "Roof" });
      a.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
      expect(await worlds.push(world, a, eventId)).toEqual({ kind: "waiting", code: "reauthorizationRequired" });

      const details = { description: "My notes", url: "https://notes.example" };
      a.fake.putEvent("spare", lunch("moved", OWN_UID, { timeFrom: "11:00", ...details }));
      clear(a, "other");
      if (byPush) {
        expect(await worlds.push(world, a, eventId)).toEqual({ kind: "waiting", code: "remoteEventGone" });
        expect(await activeBindings(world, eventId)).toContain("a other sourceOfTruth merged private");
        await runAccountSyncPass(pool, a.tenantId, a.accountId, { registry: () => withoutDeletions(a.fake) });
      } else {
        await worlds.pass(a);
      }
      await expectSourceIn(world, eventId, "spare");
      const both = { place: "Roof", timeFrom: "11:00" };
      expect(await inSpace(eventId)).toEqual({ ...both, description: null, url: null });

      await worlds.push(world, a, eventId);
      expect(contentOf({ ...a.fake.event("spare", "moved").fields })).toEqual({ ...both, ...details });
      expect(await worlds.pushes(world)).toEqual([{ event_item_id: eventId, status: "sent" }]);
      await worlds.pass(a);
      expect(await inSpace(eventId)).toEqual({ ...both, description: null, url: null });
    },
  );

  it("does not make a read-only calendar the source, so the Event is cancelled", async () => {
    const { world, eventId } = await mergedSource();
    world.a.fake.putEvent("feed", lunch("moved", OWN_UID));
    await worlds.pass(world.a);
    expect(await activeBindings(world, eventId)).toContain("a feed observer merged private");
    clear(world.a, "other");
    await worlds.settle(world, [world.a]);
    expect(await isCancelled(eventId)).toBe(true);
    expect(await activeBindings(world, eventId)).toEqual([]);
  });

  it.each([
    { state: "as it was paired", changed: false },
    { state: "older than the source's last change", changed: true },
  ])(
    "takes the place of a copy with the Event's UID in its calendar, $state, brings only what changed, and can be moved on",
    async ({ changed }) => {
      const { world, eventId } = await mergedSource({
        ...LUNCHES,
        copy: [lunch("copy", OWN_UID, { place: "Cafe" })],
      });
      const { a, owner } = world;
      a.fake.putEvent("spare", lunch("same", UID));
      await worlds.pass(a);
      if (changed) {
        await worlds.edit(world, owner, eventId, { place: "Roof" });
        await worlds.push(world, a, eventId);
        await worlds.pass(a);
      }
      const place = changed ? "Roof" : "Cafe";
      clear(a, "spare");
      await move(a, {}, [lunch("moved", OWN_UID, { place, timeFrom: "11:00" })]);

      expect(await activeBindings(world, eventId)).toEqual([
        "owner work observer private",
        "a spare sourceOfTruth private",
      ]);
      const brought = { place: changed ? "Roof" : "Room A", timeFrom: "11:00", description: null, url: null };
      expect(await inSpace(eventId)).toEqual(brought);
      await worlds.pass(a);
      await move(a, { from: "spare", to: "other" }, [lunch("moved-again", OWN_UID, { place, timeFrom: "11:00" })]);
      await expectSourceIn(world, eventId, "other");
      expect(await inSpace(eventId)).toEqual(brought);
    },
  );

  it("keeps its description and link out of the space in the place of a copy that was not merged, though the member shared the Event with its details", async () => {
    const world = await worlds.newWorld();
    const { a, owner } = world;
    const shared = { description: "Agenda", url: "https://agenda.example" };
    const eventId = await worlds.attachRemote(world, a, lunch("lunch", UID, shared), { privateDetails: false });
    await merge(world, eventId, LUNCHES.copy);
    a.fake.putEvent("spare", lunch("same", UID, shared));
    await worlds.pass(a);
    clear(a, "work");
    await worlds.pass(a);
    expect(await activeBindings(world, eventId)).toEqual([
      "a other sourceOfTruth merged private",
      "a spare observer private",
    ]);

    clear(a, "spare");
    const secret = { description: "Secret", url: "https://secret.example" };
    await move(a, {}, [lunch("moved", OWN_UID, { ...secret, timeFrom: "11:00" })]);
    expect(await activeBindings(world, eventId)).toEqual(["a spare sourceOfTruth private"]);
    const inTheSpace = { place: "Room A", timeFrom: "11:00", ...shared };
    expect(await inSpace(eventId)).toEqual(inTheSpace);

    const later = { description: "Later secret", url: "https://later.example" };
    a.fake.putEvent("spare", lunch("moved", OWN_UID, { ...later, timeFrom: "11:00" }, "moved-2"));
    await worlds.pass(a);
    expect(await inSpace(eventId)).toEqual(inTheSpace);

    await worlds.writeThrough(world, a, true);
    await worlds.edit(world, owner, eventId, { place: "Roof" });
    await worlds.push(world, a, eventId);
    expect(contentOf({ ...a.fake.event("spare", "moved").fields })).toEqual({ ...inTheSpace, ...later, place: "Roof" });
    await worlds.pass(a);
    expect(await inSpace(eventId)).toEqual({ ...inTheSpace, place: "Roof" });
  });

  it.each(ORDERS)(
    "takes the place of the member's invitation to the Event and becomes the source, seen $order",
    async (order) => {
      const { world, eventId } = await mergedSource();
      const { a } = world;
      a.fake.putEvent("spare", { ...lunch("invited", UID), ...INVITED });
      await worlds.pass(a);
      expect(await activeBindings(world, eventId)).toContain("a spare attendee private");

      clear(a, "spare");
      await move(a, {}, [lunch("moved", OWN_UID, { timeFrom: "11:00" })], order);
      expect(await isCancelled(eventId)).toBe(false);
      expect(await activeBindings(world, eventId)).toEqual([
        "owner work observer private",
        "a spare sourceOfTruth private",
      ]);
      expect((await inSpace(eventId)).timeFrom).toBe("11:00");
    },
  );

  it("brings what changed with the move when the deleted copy, in another account, becomes the source after the lookup", async () => {
    const { world, eventId } = await mergedSource({ ...LUNCHES, copy: [lunch("copy", OWN_UID, { place: "Cafe" })] });
    const { a, owner } = world;
    const second = await worlds.secondAccount(a, "side");
    second.fake.putEvent("side", lunch("same", UID));
    await worlds.pass(second);

    a.fake.deleteEvent("other", "copy");
    second.fake.deleteEvent("side", "same");
    second.fake.putEvent("side", lunch("moved", OWN_UID, { place: "Cafe", timeFrom: "11:00" }));
    const sources: string[][] = [];
    afterLookup(1, async () => {
      await worlds.pass(a);
      sources.push(await activeBindings(world, eventId));
    });
    await worlds.pass(second);

    const bindings = ["owner work observer private", "a side sourceOfTruth private"];
    expect(sources).toEqual([bindings]);
    expect(await activeBindings(world, eventId)).toEqual(bindings);
    expect(await isCancelled(eventId)).toBe(false);
    const inTheSpace = { place: "Room A", timeFrom: "11:00", description: null, url: null };
    expect(await inSpace(eventId)).toEqual(inTheSpace);
    await worlds.pass(second);
    expect(await inSpace(eventId)).toEqual(inTheSpace);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(0);

    await worlds.edit(world, owner, eventId, { place: "Roof" });
    await worlds.push(world, second, eventId);
    expect(contentOf({ ...second.fake.event("side", "moved").fields })).toEqual({ ...inTheSpace, place: "Roof" });
  });

  it("has the role of an attendee in the place of an own copy when it is an invitation of someone else", async () => {
    const { world, eventId } = await mergedSource();
    const { a } = world;
    a.fake.putEvent("spare", lunch("same", UID));
    await worlds.pass(a);
    expect(await activeBindings(world, eventId)).toContain("a spare observer private");
    clear(a, "spare");
    a.fake.putEvent("spare", { ...lunch("invited", OWN_UID), ...INVITED });
    await worlds.pass(a);
    expect(await activeBindings(world, eventId)).toEqual([
      "a other sourceOfTruth merged private",
      "owner work observer private",
      "a spare attendee private",
    ]);
  });

  it("leaves the role of a binding that became the source meanwhile", async () => {
    const { world, eventId } = await mergedSource();
    const stored = await runInTenant(world.space, () =>
      withTransaction(pool, async (client) => {
        const source = await getSourceOfTruthBinding(client, world.space, eventId);
        return setFollowerRole(client, world.space, source?.id ?? "", "attendee");
      }),
    );
    expect(stored.role).toBe("sourceOfTruth");
    expect(await activeBindings(world, eventId)).toContain("a other sourceOfTruth merged private");
  });
});

describe("a copy with the Event's UID beside a merged source", () => {
  it.each(ORDERS)("takes over without being merged and brings its time, seen $order", async (order) => {
    const { world, eventId } = await mergedSource();
    await move(world.a, {}, [lunch("same", UID, { timeFrom: "11:00", description: "My notes" })], order);

    expect(await isCancelled(eventId)).toBe(false);
    expect(await activeBindings(world, eventId)).toEqual([
      "owner work observer private",
      "a spare sourceOfTruth private",
    ]);
    expect(await inSpace(eventId)).toEqual({ place: "Room A", timeFrom: "11:00", description: null, url: null });
  });
});

describe("an event with the UID of a merged copy that is no copy of the Event", () => {
  it.each(ORDERS)("stays personal when the merged copy only followed the Event, seen $order", async (order) => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.b, lunch("lunch", UID));
    await merge(world, eventId, LUNCHES.copy);
    await move(world.a, {}, [lunch("moved", OWN_UID)], order);

    expect(await isCancelled(eventId)).toBe(false);
    expect(await activeBindings(world, eventId)).toEqual(["b work sourceOfTruth"]);
    expect(await worlds.personalEventCount(world.a, "Lunch")).toBe(1);
    await worlds.acceptMerge(world.a, eventId);
    expect(await activeBindings(world, eventId)).toEqual(["b work sourceOfTruth", "a spare observer merged private"]);
  });

  it("stays personal in another member's calendar", async () => {
    const { world, eventId } = await mergedSource();
    const before = await activeBindings(world, eventId);
    world.b.fake.putEvent("work", lunch("theirs", OWN_UID));
    await worlds.pass(world.b);
    expect(await activeBindings(world, eventId)).toEqual(before);
    expect(await worlds.personalEventCount(world.b, "Lunch")).toBe(1);
    expect(await worlds.boundStates(world.b)).toEqual([]);
  });
});

describe("a merged copy whose UID is that of another Event", () => {
  it.each([
    { ...ORDERS[0], joinedFirst: true, follows: false },
    { ...ORDERS[1], joinedFirst: true, follows: false },
    { ...ORDERS[0], joinedFirst: false, follows: false },
    { ...ORDERS[0], joinedFirst: true, follows: true },
  ])(
    "goes to the Event the member is the source of, seen $order, the other space joined first: $joinedFirst, the other Event followed: $follows",
    async ({ joinedFirst, follows, ...order }) => {
      const older = await worlds.newWorld();
      const newer = await worlds.newWorld();
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => activateMembership(client, newer.space, older.a.userId, "editor")),
      );
      const joined: BoundWorld = { ...newer, a: older.a };
      const [elsewhere, shared] = joinedFirst ? [older, joined] : [joined, older];
      const theirs = { name: "Their lunch" };
      if (follows) older.a.fake.putEvent("feed", lunch("follows", OWN_UID, theirs));
      const { world, eventId } = await mergedSource(LUNCHES, NO_SOURCE, shared);
      const otherId = await worlds.attachRemote(elsewhere, elsewhere.b, lunch("lunch-b", OWN_UID, theirs));
      await runQueuedPairingJobs(admin, pool, elsewhere.space);
      const followed = (await activeBindings(elsewhere, otherId)).includes("a feed observer private");
      expect(followed).toBe(follows);
      const others = await worlds.bindings(elsewhere, otherId);

      await move(world.a, {}, [lunch("moved", OWN_UID)], order);

      await expectSourceIn(world, eventId, "spare");
      expect(await worlds.bindings(elsewhere, otherId)).toEqual(others);
      expect(await isCancelled(otherId)).toBe(false);
    },
  );

  it("does not take the new copy of an Event that has the UID itself and follows the member too", async () => {
    const world = await worlds.newWorld();
    const { a } = world;
    const own = lunch("own", OWN_UID, { name: "Own lunch" });
    a.fake.putEvent("spare", own);
    await worlds.pass(a);
    const { eventId } = await mergedSource(LUNCHES, MEMBER_LEFT, world);
    const ownEventId = await worlds.attachRemote(world, a, own, { calendar: "spare" });
    const before = await activeBindings(world, eventId);

    a.fake.putEvent("work", lunch("moved", OWN_UID, { name: "Own lunch" }));
    clear(a, "spare");
    await worlds.pass(a);

    expect(await isCancelled(ownEventId)).toBe(false);
    expect(await activeBindings(world, ownEventId)).toEqual(["a work sourceOfTruth"]);
    expect(await activeBindings(world, eventId)).toEqual(before);
  });
});

describe("a series", () => {
  const [CHANGED, EXCLUDED, LATER] = ["2026-12-09", "2026-12-16", "2026-12-23"] as const;
  const LEFT_OUT: Fields = { exceptionDates: [`${EXCLUDED}T09:00`] };
  const own = { icalUid: OWN_UID };
  /** The copy `remoteId`, in which one day is at 10:00 and one is left out, with the exceptions `more`. */
  const copyOf = (remoteId: string, ...more: Remote[]) => [
    weekly(remoteId, LEFT_OUT, own),
    exceptionOf(remoteId, CHANGED, {}, own),
    ...more,
  ];
  const SERIES: Events = {
    shared: [weekly("weekly", LEFT_OUT, { icalUid: UID }), exceptionOf("weekly", CHANGED, {}, { icalUid: UID })],
    copy: copyOf("copy"),
  };
  const shown = async (world: BoundWorld) =>
    (await worlds.timeline(world, world.owner, "2026-12-02", LATER)).map(
      (entry) => `${entry.date} ${entry.timeFrom ?? "-"}`,
    );
  const DAYS = ["2026-12-02 09:00", `${CHANGED} 10:00`];

  it.each(ORDERS.flatMap((order) => [true, false].map((opened) => ({ ...order, opened }))))(
    "moves with its days, and a day first changed with the move comes with the next pass, $order, opened $opened",
    async ({ opened, ...order }) => {
      const { world, eventId: seriesId } = await mergedSource(SERIES);
      if (opened) await worlds.openOccurrence(world, world.owner, seriesId, LATER);
      const before = await worlds.occurrencesOf(seriesId);
      expect(await shown(world)).toEqual([...DAYS, `${LATER} 09:00`]);

      await move(
        world.a,
        {},
        copyOf("moved", exceptionOf("moved", LATER, { timeFrom: "15:00", timeTo: "15:30" }, own)),
        order,
      );
      await expectSourceIn(world, seriesId, "spare");
      expect(await worlds.occurrencesOf(seriesId)).toEqual(before);
      expect(await shown(world)).toEqual([...DAYS, `${LATER} 09:00`]);

      await worlds.pass(world.a);
      expect(await shown(world)).toEqual([...DAYS, `${LATER} 15:00`]);
      expect(await worlds.occurrencesOf(seriesId)).toHaveLength(2);
      expect(await worlds.personalEventCount(world.a, "Weekly")).toBe(0);
    },
  );

  it("brings another time of a day that both copies have, and sets back one that only the former had", async () => {
    const { world, eventId: seriesId } = await mergedSource({
      shared: [...SERIES.shared, exceptionOf("weekly", LATER, {}, { icalUid: UID })],
      copy: copyOf("copy", exceptionOf("copy", LATER, {}, own)),
    });
    await move(world.a, {}, [
      weekly("moved", LEFT_OUT, own),
      exceptionOf("moved", CHANGED, { timeFrom: "16:00", timeTo: "17:00" }, own),
    ]);
    await expectSourceIn(world, seriesId, "spare");
    expect(await shown(world)).toEqual(["2026-12-02 09:00", `${CHANGED} 16:00`, `${LATER} 09:00`]);
  });

  describe("whose deleted copy in another account becomes the source after the lookup", () => {
    const [ONLY_SAME, ONLY_COPY, SET_BACK, LAST] = ["2026-12-30", "2027-01-06", "2027-01-13", "2027-01-20"] as const;
    const others = { icalUid: UID };
    const day = (series: string, on: string, fields: Fields = {}) =>
      exceptionOf(series, on, fields, { icalUid: `${on}-${OWN_UID}` });
    const daysOf = async (world: BoundWorld) =>
      (await worlds.timeline(world, world.owner, "2026-12-02", LAST)).map(
        (entry) => `${entry.date} ${entry.timeFrom ?? "-"}`,
      );
    /** The copy that `a` merged has not the exception of `ONLY_SAME`, and the one in the second account only that and `CHANGED`. */
    async function start() {
      const { world, eventId: seriesId } = await mergedSource({
        shared: [
          ...SERIES.shared,
          ...[ONLY_SAME, ONLY_COPY, SET_BACK].map((on) => exceptionOf("weekly", on, {}, others)),
        ],
        copy: [
          weekly("copy", LEFT_OUT, own),
          day("copy", CHANGED, { place: "Cafe" }),
          day("copy", ONLY_COPY, { place: "Cafe" }),
          day("copy", SET_BACK),
        ],
      });
      const second = await worlds.secondAccount(world.a, "side");
      second.fake.putEvent("side", weekly("same", LEFT_OUT, others));
      for (const on of [CHANGED, ONLY_SAME]) second.fake.putEvent("side", exceptionOf("same", on, {}, others));
      await worlds.pass(second);
      return { world, seriesId, second };
    }
    async function itemOf(seriesId: string, on: string): Promise<string> {
      const item = (await worlds.occurrencesOf(seriesId)).find(({ properties }) => properties.date === on);
      if (item === undefined) throw new Error("The space has no item of the day");
      return item.id;
    }
    async function moveBetween(
      { a }: BoundWorld,
      second: Person,
      moved: readonly Remote[],
      meanwhile?: () => Promise<unknown>,
    ): Promise<void> {
      clear(a, "other");
      for (const { remoteId } of second.fake.events("side")) second.fake.deleteEvent("side", remoteId);
      for (const event of moved) second.fake.putEvent("side", event);
      // The fetch looks the series up too, for the days of the deleted one.
      afterLookup(2, async () => {
        await worlds.pass(a);
        if (meanwhile !== undefined) await runDetachedAsSystem("test", meanwhile);
      });
      await worlds.pass(second);
      expect(LOOKUP.toCome).toBeLessThanOrEqual(0);
    }

    it.each([
      { record: "as it was paired", changed: false },
      { record: "older than the source's last change", changed: true },
    ])("brings the changes of the series and its days, and keeps the other days, $record", async ({ changed }) => {
      const { world, seriesId, second } = await start();
      const { a } = world;
      if (changed) {
        a.fake.putEvent("other", weekly("copy", { ...LEFT_OUT, place: "Roof" }, own));
        await worlds.pass(a);
        expect((await inSpace(seriesId)).place).toBe("Roof");
      }
      await moveBetween(world, second, [
        weekly("moved", { ...LEFT_OUT, place: "Attic" }, own),
        day("moved", CHANGED, { place: "Cafe", timeFrom: "16:00", timeTo: "17:00" }),
        day("moved", ONLY_COPY, { place: "Cafe" }),
        // First changed with the move: `a`'s copy had no exception of it.
        day("moved", ONLY_SAME, { timeFrom: "18:00", timeTo: "18:30" }),
      ]);

      for (const again of [false, true]) {
        if (again) await worlds.pass(second);
        expect(await isCancelled(seriesId)).toBe(false);
        expect(await activeBindings(world, seriesId)).toContain("a side sourceOfTruth private");
        expect((await inSpace(seriesId)).place).toBe("Attic");
        expect(await daysOf(world)).toEqual([
          "2026-12-02 09:00",
          `${CHANGED} 16:00`,
          `${LATER} 09:00`,
          `${ONLY_SAME} 18:00`,
          `${ONLY_COPY} 10:00`,
          `${SET_BACK} 09:00`,
          `${LAST} 09:00`,
        ]);
        const places = new Map(
          (await worlds.occurrencesOf(seriesId)).map(({ properties }) => [properties.date, properties.place ?? null]),
        );
        // The merged copy's own place of a day is no change.
        expect(places.get(CHANGED)).not.toBe("Cafe");
        if (changed) expect(places.get(ONLY_COPY)).not.toBe("Cafe");
      }
      expect(await worlds.personalEventCount(a, "Weekly")).toBe(0);
    });

    it("sets a day back that the new copy, whose details the provider hides, lacks, and keeps one it never had", async () => {
      const { world, seriesId, second } = await start();
      const hidden = weekly("moved", { ...LEFT_OUT, recurrenceRule: null }, { ...own, detailsHidden: true });
      await moveBetween(world, second, [hidden, day("moved", ONLY_COPY)]);
      const days = [`${CHANGED} 09:00`, `${LATER} 09:00`, `${ONLY_SAME} 10:00`, `${ONLY_COPY} 10:00`];
      expect(await daysOf(world)).toEqual(["2026-12-02 09:00", ...days, `${SET_BACK} 09:00`, `${LAST} 09:00`]);
      expect(await isCancelled(seriesId)).toBe(false);
    });

    it("takes the day off the new copy when that one lacks an exception of a day whose trash waits", async () => {
      const { world, seriesId, second } = await start();
      const item = await itemOf(seriesId, ONLY_COPY);
      await worlds.trash(world, world.owner, item);
      await moveBetween(world, second, [weekly("moved", LEFT_OUT, own)]);
      await worlds.push(world, second, item);
      const { exceptionDates } = second.fake.event("side", "moved").fields;
      expect(exceptionDates?.map((start) => start.slice(0, 10))).toEqual([EXCLUDED, ONLY_COPY]);
      expect(await isCancelled(seriesId)).toBe(false);
    });

    it("merges a new exception of a trashed day that is restored after the lookup", async () => {
      const { world, seriesId, second } = await start();
      const { a, owner } = world;
      a.fake.deleteEvent("other", `copy-${ONLY_COPY}`);
      await worlds.pass(a);
      await worlds.openOccurrence(world, owner, seriesId, ONLY_COPY);
      const item = await itemOf(seriesId, ONLY_COPY);
      await worlds.edit(world, owner, item, { place: "Roof" });
      await worlds.trash(world, owner, item);
      const changed = day("moved", ONLY_COPY, { timeFrom: "16:00", timeTo: "17:00" });
      await moveBetween(world, second, [weekly("moved", LEFT_OUT, own), changed], () =>
        worlds.restore(world, owner, item),
      );
      await worlds.push(world, second, item);
      await worlds.pass(second);
      expect(await inSpace(item)).toMatchObject({ place: "Roof", timeFrom: "16:00" });
      expect(second.fake.event("side", `moved-${ONLY_COPY}`).fields).toMatchObject({
        place: "Roof",
        timeFrom: "16:00",
      });
    });

    it("lets a day whose trash waits for its push go from the new copy too", async () => {
      const { world, seriesId, second } = await start();
      const item = await itemOf(seriesId, ONLY_COPY);
      await worlds.trash(world, world.owner, item);
      await moveBetween(world, second, [
        weekly("moved", LEFT_OUT, own),
        day("moved", CHANGED, { place: "Cafe" }),
        day("moved", ONLY_COPY, { place: "Cafe", timeFrom: "16:00", timeTo: "17:00" }),
        day("moved", SET_BACK),
      ]);
      const left = ["2026-12-02", CHANGED, LATER, ONLY_SAME, SET_BACK, LAST];
      expect((await daysOf(world)).map((entry) => entry.slice(0, 10))).toEqual(left);
      await worlds.push(world, second, item);
      expect(second.fake.events("side").map(({ remoteId }) => remoteId)).not.toContain(`moved-${ONLY_COPY}`);
      await worlds.pass(second);
      expect((await daysOf(world)).map((entry) => entry.slice(0, 10))).toEqual(left);
    });
  });

  it("takes the place of a series with the Event's UID, and brings what the source's copy had not", async () => {
    const { world, eventId: seriesId } = await mergedSource(SERIES);
    const { a } = world;
    a.fake.putEvent("spare", weekly("same", LEFT_OUT, { icalUid: UID }));
    a.fake.putEvent("spare", exceptionOf("same", CHANGED, { timeFrom: "11:00" }, { icalUid: UID }));
    await worlds.pass(a);
    clear(a, "spare");
    const moved = (remoteId: string) => [
      weekly(remoteId, { ...LEFT_OUT, place: "Attic" }, own),
      exceptionOf(remoteId, CHANGED, { timeFrom: "16:00", timeTo: "17:00" }, own),
    ];
    await move(a, {}, moved("moved"));

    expect(await activeBindings(world, seriesId)).toContain("a spare sourceOfTruth private");
    await move(a, { from: "spare", to: "other" }, moved("moved-again"));
    await expectSourceIn(world, seriesId, "other");
    expect((await inSpace(seriesId)).place).toBe("Attic");
    expect(await shown(world)).toEqual(["2026-12-02 09:00", `${CHANGED} 16:00`, `${LATER} 09:00`]);
  });
});

describe("the deletion of a merged source whose member has the event elsewhere", () => {
  /** An editor changes and trashes the Event, though the source's member lets nobody write through their calendar. */
  async function expectChangeable(world: BoundWorld, eventId: string): Promise<void> {
    await worlds.writeThrough(world, world.a, false);
    await worlds.edit(world, world.owner, eventId, { place: "Roof" });
    expect((await worlds.stored(eventId)).properties.place).toBe("Roof");
    await worlds.trash(world, world.owner, eventId);
    expect((await worlds.stored(eventId)).deleted).toBe(true);
  }

  it.each(["afterLookup", "afterBindingRead"] as const)(
    "brings what changed with the move when the pass of the other account overlaps, %s",
    async (point) => {
      const { world, eventId } = await mergedSource();
      const { a, owner } = world;
      const second = await worlds.secondAccount(a, "side");
      second.fake.putEvent("side", lunch("same", UID));
      await worlds.pass(second);
      a.fake.deleteEvent("other", "copy");
      second.fake.deleteEvent("side", "same");
      second.fake.putEvent("side", lunch("moved", OWN_UID, { timeFrom: "11:00" }));
      let between: string[] = [];
      const overlap = async () => {
        await worlds.pass(a);
        between = await activeBindings(world, eventId);
      };
      if (point === "afterLookup") afterLookup(1, overlap);
      else BINDING_READ.after = overlap;
      await worlds.pass(second);
      expect(between).toEqual(["owner work observer private", "a side sourceOfTruth private"]);
      await worlds.settle(world, [a, second]);

      await worlds.edit(world, owner, eventId, { place: "Roof" });
      expect((await worlds.push(world, second, eventId)).kind).toBe("sent");
      expect((await worlds.stored(eventId)).properties).toMatchObject({ timeFrom: "11:00", place: "Roof" });
      expect(second.fake.event("side", "moved").fields).toMatchObject({ timeFrom: "11:00", place: "Roof" });
    },
  );

  it.each([
    { listed: "after", ends: "moves to it" },
    { listed: "before", ends: "ends" },
  ])("$ends when a personal copy was listed $listed the merged one became the source", async ({ listed }) => {
    const world = await worlds.newWorld();
    const { a, b, owner, space } = world;
    const eventId = await worlds.attachRemote(world, b, lunch("lunch", UID));
    a.fake.putEvent("other", lunch("copy", OWN_UID));
    await worlds.pass(a);
    await worlds.acceptMerge(a, eventId);
    owner.fake.putEvent("work", lunch("followed", UID));
    await worlds.pass(owner);
    const list = async () => {
      a.fake.putEvent("spare", lunch("moved", OWN_UID));
      await worlds.pass(a);
    };
    if (listed === "before") await list();
    await runAsSystem("test", () => leaveSpace(pool, space, b.userId));
    await runQueuedPairingJobs(admin, pool, space);
    if (listed === "after") await list();
    expect(await activeBindings(world, eventId)).toContain("a other sourceOfTruth merged private");
    a.fake.deleteEvent("other", "copy");
    await worlds.settle(world, [a]);

    expect(await isCancelled(eventId)).toBe(false);
    if (listed === "after") {
      expect(await activeBindings(world, eventId)).toEqual([
        "owner work observer private",
        "a spare sourceOfTruth merged private",
      ]);
      return;
    }
    expect(await activeBindings(world, eventId)).toEqual(["owner work sourceOfTruth private"]);
    expect(await worlds.personalEventCount(a, "Lunch")).toBe(1);
    await expectChangeable(world, eventId);
  });

  it.each([["same", "follows"] as const, ["follows", "same"] as const])(
    "gives the new copy to its Event when two copies of that calendar go too, %s named first",
    async (...deleted) => {
      const elsewhere = await worlds.newWorld();
      const newer = await worlds.newWorld();
      const { a } = elsewhere;
      await runAsSystem("test", () =>
        withTransaction(pool, (client) => activateMembership(client, newer.space, a.userId, "editor")),
      );
      const theirs = { name: "Their lunch" };
      a.fake.putEvent("spare", lunch("follows", OWN_UID, theirs));
      const { world, eventId } = await mergedSource(LUNCHES, NO_SOURCE, { ...newer, a });
      const otherId = await worlds.attachRemote(elsewhere, elsewhere.b, lunch("lunch-b", OWN_UID, theirs));
      await runQueuedPairingJobs(admin, pool, elsewhere.space);
      a.fake.putEvent("spare", lunch("same", UID));
      await worlds.pass(a);
      expect(await activeBindings(elsewhere, otherId)).toContain("a spare observer private");
      expect(await activeBindings(world, eventId)).toContain("a spare observer private");

      for (const id of deleted) a.fake.deleteEvent("spare", id);
      a.fake.deleteEvent("other", "copy");
      a.fake.putEvent("spare", lunch("moved", OWN_UID));
      await worlds.settle([world, elsewhere], [a]);

      expect(await isCancelled(eventId)).toBe(false);
      expect(await activeBindings(world, eventId)).toEqual([
        "owner work observer private",
        "a spare sourceOfTruth private",
      ]);
      expect(await isCancelled(otherId)).toBe(false);
      expect(await activeBindings(elsewhere, otherId)).toEqual(["b work sourceOfTruth"]);
    },
  );

  it.each([false, true])(
    "lets the Event stand with the member's invitation beside the new copy: %s",
    async (invited) => {
      const { world, eventId } = await mergedSource();
      const { a } = world;
      if (invited) {
        a.fake.putEvent("spare", { ...lunch("invited", UID), ...INVITED });
        await worlds.pass(a);
        expect(await activeBindings(world, eventId)).toContain("a spare attendee private");
      }
      a.fake.putEvent("spare", lunch("moved", OWN_UID));
      a.fake.deleteEvent("other", "copy");
      await worlds.settle(world, [a]);

      expect(await isCancelled(eventId)).toBe(false);
      if (invited) await expectChangeable(world, eventId);
    },
  );

  it("lets the Event stand when the pass that decides brings the new copy, and the one before it failed", async () => {
    const { world, eventId } = await mergedSource();
    const { a } = world;
    a.fake.putEvent("spare", { ...lunch("invited", UID), ...INVITED });
    await worlds.pass(a);
    a.fake.deleteEvent("other", "copy");
    await worlds.pass(a);
    a.fake.failNext = new CalendarSyncProviderError("providerUnavailable");
    await expect(worlds.pass(a)).rejects.toThrow("providerUnavailable");
    a.fake.putEvent("spare", lunch("moved", OWN_UID));
    await worlds.pass(a);

    expect(await worlds.heldCopies(a)).toEqual([]);
    expect(await isCancelled(eventId)).toBe(false);
    await expectChangeable(world, eventId);
  });
});
