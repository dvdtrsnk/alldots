import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import ICAL from "ical.js";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getSourceOfTruthBinding, lockSourceRows, moveSourceToOwnCopy } from "../calendar/calendarBindingStore.js";
import { googleRemoteEvent } from "../calendar/sync/adapters/google/googleCalendarMapping.js";
import { withTransaction } from "../db/pool.js";
import { setMembershipRole } from "../tenancy/membershipsStore.js";
import { changeSpaceMemberRole, leaveSpace } from "../tenancy/spaceMembers.js";
import {
  remoteEvent,
  runQueuedMergeProposalJobs,
  runQueuedPairingJobs,
} from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Which copies of a space Event write its content: the source of truth's always, an observer's only from a writable
// calendar, with the Event's own UID and while the source of truth's member lets others write, and never the Event's
// description or link.

pinServerDay("2026-12-01");

const DAY = "2026-12-10";
const FEED_ADDRESS = "feed@import.calendar.google.com";

let admin: Pool;
let pool: Pool;
let worlds: ReturnType<typeof boundEventWorlds>;

const uidOf = async (eventId: string): Promise<string> =>
  z.string().parse((await worlds.stored(eventId)).properties.icalUid);

/**
 * Puts what the person's provider makes of a feed text into their read-only calendar: Google's answer for an imported
 * calendar, whose times are in UTC, through the production mapping.
 */
function importFeed(person: Person, text: string): void {
  for (const component of new ICAL.Component(ICAL.parse(text)).getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
    const at = (time: ICAL.Time) => ({ dateTime: time.toJSDate().toISOString(), timeZone: "UTC" });
    const mapped = googleRemoteEvent(
      {
        id: `_${Buffer.from(event.uid).toString("hex")}`,
        etag: `"${randomUUID()}"`,
        iCalUID: event.uid,
        sequence: 0,
        status: "confirmed",
        summary: event.summary,
        start: at(event.startDate),
        end: at(event.endDate),
        organizer: { email: FEED_ADDRESS, displayName: "Family" },
      },
      { zone: "UTC", defaultReminders: [] },
      { series: null, recurrence: null, exceptionDates: [] },
    );
    if (mapped === null) throw new Error("The feed event was not mapped");
    person.fake.putEvent("feed", mapped);
  }
}

/** `b` follows the space's own feed in their account; `refresh` gives it the version before the feed's current one. */
async function followFeed(world: BoundWorld) {
  const readFeed = await worlds.feedOf(world, world.b);
  let previous = await readFeed();
  importFeed(world.b, previous);
  await worlds.pass(world.b);
  return {
    refresh: async () => {
      const current = await readFeed();
      importFeed(world.b, previous);
      previous = current;
      await worlds.pass(world.b);
    },
  };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  worlds = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool.end();
});

describe("the space's own feed in an editor's account", () => {
  it("does not move or rename a space Event back", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.create(world, world.owner, {
      name: "Meeting",
      date: DAY,
      timeFrom: "10:00",
      timeTo: "11:00",
    });
    const feed = await followFeed(world);
    expect(await worlds.bindings(world, eventId)).toEqual([
      {
        who: "b",
        calendar: "feed",
        role: "observer",
        state: "active",
        writable: false,
        privateDetails: true,
        merged: false,
      },
    ]);

    await worlds.edit(world, world.owner, eventId, { timeFrom: "11:00", timeTo: "12:00" });
    for (let refresh = 0; refresh < 3; refresh += 1) {
      await feed.refresh();
      expect((await worlds.stored(eventId)).properties).toMatchObject({
        date: DAY,
        timeFrom: "11:00",
        timeTo: "12:00",
      });
    }

    await worlds.edit(world, world.owner, eventId, { name: "Planning" });
    await feed.refresh();
    await worlds.edit(world, world.owner, eventId, { name: "Review" });
    await feed.refresh();
    expect((await worlds.stored(eventId)).properties.name).toBe("Review");
  });

  it("does not rename an attached Event back", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(
      world,
      world.a,
      remoteEvent("lunch", { name: "Lunch", date: DAY, timeFrom: "12:00", timeTo: "13:00", timeZone: "Europe/Prague" }),
    );
    await worlds.writeThrough(world, world.a, true);
    const feed = await followFeed(world);
    for (const name of ["Dinner", "Supper"]) {
      await worlds.edit(world, world.a, eventId, { name });
      expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
      await feed.refresh();
      expect((await worlds.stored(eventId)).properties.name).toBe(name);
    }
    expect(world.a.fake.event("work", "lunch").fields.name).toBe("Supper");
  });

  it("adds no occurrence for an exception in the copy", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.create(world, world.owner, {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      recurrence: { kind: "weekdays", days: ["wed"] },
    });
    const icalUid = await uidOf(seriesId);
    world.b.fake.putEvent("feed", weekly("copy", {}, { icalUid }));
    await worlds.pass(world.b);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([{ who: "b", role: "observer", state: "active" }]);

    world.b.fake.putEvent("feed", exceptionOf("copy", "2026-12-09", {}, { icalUid }));
    await worlds.pass(world.b);

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    const { version } = await worlds.stored(seriesId);
    world.b.fake.putEvent("feed", weekly("copy", { name: "Old name" }, { icalUid }));
    await worlds.pass(world.b);
    expect((await worlds.stored(seriesId)).version).toBe(version);
  });
});

describe("a copy with the Event's UID in a writable calendar", () => {
  it("applies its provider's changes and new exceptions as an observer", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"));
    await worlds.writeThrough(world, world.a, true);
    const icalUid = await uidOf(seriesId);
    world.b.fake.putEvent("work", weekly("copy", {}, { icalUid }));
    await worlds.pass(world.b);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);

    world.b.fake.putEvent("work", weekly("copy", { place: "Room B" }, { icalUid }));
    world.b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", {}, { icalUid }));
    await worlds.pass(world.b);
    expect((await worlds.stored(seriesId)).properties.place).toBe("Room B");
    const [created, ...more] = await worlds.occurrencesOf(seriesId);
    expect(more).toEqual([]);
    expect(created?.properties).toMatchObject({ recurrenceId: "2026-12-09T09:00", timeFrom: "10:00" });

    // The series' UID decides for its exception too, whatever the exception carries.
    world.b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", { timeFrom: "11:00", timeTo: "11:30" }));
    await worlds.pass(world.b);
    expect((await worlds.occurrencesOf(seriesId))[0]?.properties).toMatchObject({ timeFrom: "11:00" });
  });
});

describe("a merged copy with another UID", () => {
  /** `a` attached a series with an exception, and `b` accepted the proposal to merge their own lookalike. */
  async function mergedWorld() {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    world.b.fake.putEvent("work", weekly("own"));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09"));
    await worlds.pass(world.b);
    await worlds.acceptMerge(world.b, seriesId);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active", writable: true },
    ]);
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    await worlds.writeThrough(world, world.a, true);
    return { world, seriesId, exceptionId: exception.id };
  }

  it("changes nothing in the space while the source of truth is another member's", async () => {
    const { world, seriesId, exceptionId } = await mergedWorld();
    const before = [await worlds.stored(seriesId), await worlds.stored(exceptionId)];

    world.b.fake.putEvent("work", weekly("own", { place: "Elsewhere", timeFrom: "08:00" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09", { timeFrom: "07:00", timeTo: "07:30" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-16"));
    await worlds.pass(world.b);
    await worlds.pass(world.a);
    await worlds.pass(world.b);

    expect([await worlds.stored(seriesId), await worlds.stored(exceptionId)]).toEqual(before);
    expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);

    world.a.fake.putEvent("work", weekly("weekly", { place: "Room B" }));
    world.a.fake.putEvent("work", exceptionOf("weekly", "2026-12-09", { timeFrom: "11:00", timeTo: "11:30" }));
    await worlds.pass(world.a);
    expect((await worlds.stored(seriesId)).properties.place).toBe("Room B");
    expect((await worlds.stored(exceptionId)).properties.timeFrom).toBe("11:00");
  });

  it("writes once it is the source of truth", async () => {
    const { world, seriesId, exceptionId } = await mergedWorld();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "sourceOfTruth", state: "active" },
    ]);

    world.b.fake.putEvent("work", weekly("own", { place: "Elsewhere" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-09", { timeFrom: "07:00", timeTo: "07:30" }));
    world.b.fake.putEvent("work", exceptionOf("own", "2026-12-16"));
    await worlds.pass(world.b);

    expect((await worlds.stored(seriesId)).properties.place).toBe("Elsewhere");
    expect((await worlds.stored(exceptionId)).properties.timeFrom).toBe("07:00");
    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.properties.recurrenceId).sort()).toEqual([
      "2026-12-09T09:00",
      "2026-12-16T09:00",
    ]);
  });
});

describe("an observer's copy while the source of truth's member lets nobody else write", () => {
  const CALL = { name: "Client call", place: "Room A", date: DAY, timeFrom: "12:00", timeTo: "13:00" };
  const call = (remoteId: string, fields: Partial<typeof CALL> = {}, icalUid?: string) =>
    remoteEvent(
      remoteId,
      { ...CALL, timeZone: "Europe/Prague", ...fields },
      { etag: `"${randomUUID()}"`, ...(icalUid === undefined ? {} : { icalUid }) },
    );

  /** `a` attached the call, and `b` has a separate event with its UID. */
  async function observedCall() {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, call("call"));
    const icalUid = await uidOf(eventId);
    world.b.fake.putEvent("work", call("copy", {}, icalUid));
    await worlds.pass(world.b);
    return { world, eventId, icalUid };
  }

  it("changes neither the name nor the time, also not later, and nothing of it reaches the source's provider", async () => {
    const { world, eventId, icalUid } = await observedCall();
    const before = await worlds.stored(eventId);

    world.b.fake.putEvent("work", call("copy", { name: "Moved by B", timeFrom: "07:00", timeTo: "08:00" }, icalUid));
    await worlds.pass(world.b);
    expect(await worlds.stored(eventId)).toEqual(before);
    expect(await worlds.boundStates(world.b)).toEqual([{ calendar: "work", remoteId: "copy", spaceEventId: eventId }]);

    await worlds.edit(world, world.a, eventId, { place: "Room C" });
    expect(await worlds.push(world, world.a, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.a.fake.event("work", "call").fields).toMatchObject({ ...CALL, place: "Room C" });

    // The state holds the version the switch kept out, so only what changes after it applies.
    await worlds.writeThrough(world, world.a, true);
    await worlds.forgetCursors(world.b);
    await worlds.pass(world.b);
    expect((await worlds.stored(eventId)).properties).toMatchObject({ ...CALL, place: "Room C" });
    world.b.fake.putEvent("work", call("copy", { name: "Renamed", timeFrom: "07:00", timeTo: "08:00" }, icalUid));
    await worlds.pass(world.b);
    expect((await worlds.stored(eventId)).properties.name).toBe("Renamed");
  });

  it("takes no day off the series, changes none and adds none", async () => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly"), {
      others: [exceptionOf("weekly", "2026-12-09")],
    });
    const icalUid = await uidOf(seriesId);
    b.fake.putEvent("work", weekly("copy", {}, { icalUid }));
    b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", {}, { icalUid }));
    await worlds.pass(b);
    const days = () => worlds.timeline(world, a, "2026-12-01", "2026-12-24");
    const before = await days();

    b.fake.putEvent("work", weekly("copy", { exceptionDates: ["2026-12-16T09:00"] }, { icalUid }));
    b.fake.putEvent("work", exceptionOf("copy", "2026-12-09", { timeFrom: "07:00", timeTo: "07:30" }, { icalUid }));
    b.fake.putEvent("work", exceptionOf("copy", "2026-12-23", {}, { icalUid }));
    await worlds.pass(b);

    expect(await days()).toEqual(before);
    expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);
    // The exception the space has no item for is held back, for the copy may become the source.
    expect((await worlds.boundStates(b)).map((state) => state.remoteId)).toEqual([
      "copy",
      "copy-2026-12-09",
      "copy-2026-12-23",
    ]);
    expect(await worlds.exceptionStates(b)).toMatchObject([
      { remoteId: "copy-2026-12-09", own: false, held: false },
      { remoteId: "copy-2026-12-23", spaceEventId: seriesId, own: true, held: true },
    ]);
    await worlds.edit(world, a, seriesId, { place: "Room C" });
    expect(await worlds.push(world, a, seriesId)).toEqual({ kind: "sent", operation: "update" });
    const { fields } = a.fake.event("work", "weekly");
    expect([fields.place, fields.exceptionDates ?? []]).toEqual(["Room C", []]);
  });

  it("applies when it is the source member's own second copy", async () => {
    const world = await worlds.newWorld();
    const eventId = await worlds.attachRemote(world, world.a, call("call"));
    const icalUid = await uidOf(eventId);
    world.a.fake.putEvent("other", call("second", {}, icalUid));
    await worlds.pass(world.a);

    const changed = call("second", { name: "Moved", timeFrom: "07:00", timeTo: "08:00" }, icalUid);
    world.a.fake.putEvent("other", { ...changed, fields: { ...changed.fields, description: "A note of the copy" } });
    await worlds.pass(world.a);

    const { properties } = await worlds.stored(eventId);
    expect(properties).toMatchObject({ name: "Moved", timeFrom: "07:00", timeTo: "08:00" });
    expect(properties.description ?? null).toBeNull();
  });

  it("applies once the Event has no active source of truth", async () => {
    const world = await worlds.newWorld({ bRole: "viewer" });
    const eventId = await worlds.attachRemote(world, world.a, call("call"));
    const icalUid = await uidOf(eventId);
    world.b.fake.putEvent("work", call("copy", {}, icalUid));
    await worlds.pass(world.b);
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => setMembershipRole(client, world.space, world.b.userId, "editor")),
    );
    expect((await worlds.bindings(world, eventId)).map(({ who, role, state }) => `${who} ${role} ${state}`)).toEqual([
      "a sourceOfTruth ended",
      "b observer active",
    ]);

    const changed = call("copy", { name: "Moved" }, icalUid);
    world.b.fake.putEvent("work", { ...changed, fields: { ...changed.fields, description: "A note of the copy" } });
    await worlds.pass(world.b);

    const { properties } = await worlds.stored(eventId);
    expect(properties.name).toBe("Moved");
    expect(properties.description ?? null).toBeNull();
  });
});

describe("the description and link of a member's separate copy", () => {
  const SHARED = { description: "Agenda by A", url: "https://shared.example/a" };
  const OWN = { description: "My own notes: bring the contract", url: "https://own.example/b" };
  const LATER = { description: "Access code 4711", url: "https://own.example/new" };
  const UID = "weekly@provider.example";
  const OWN_UID = "own-weekly@provider.example";

  /** How `b`'s own copy comes to follow the series `a` shares. */
  const WAYS = [
    { way: "at the sync after the share", uid: UID, isThere: false, pair: async () => undefined },
    {
      way: "by the job of the share",
      uid: UID,
      isThere: true,
      pair: async (world: BoundWorld) => {
        await runQueuedPairingJobs(admin, pool, world.space);
      },
    },
    {
      way: "by the lookup after the sync",
      uid: UID,
      isThere: true,
      pair: async (world: BoundWorld) => {
        await runQueuedMergeProposalJobs(admin, pool, world.b.tenantId);
      },
    },
    {
      way: "by an accepted merge",
      uid: OWN_UID,
      isThere: true,
      pair: (world: BoundWorld, eventId: string) => worlds.acceptMerge(world.b, eventId),
    },
  ];

  it.each(WAYS)("stays out of the space and at the member's provider, paired $way", async ({ uid, isThere, pair }) => {
    const world = await worlds.newWorld();
    const { a, b } = world;
    const extra = { icalUid: uid };
    const syncCopy = async (event: ReturnType<typeof remoteEvent>) => {
      b.fake.putEvent("work", event);
      await worlds.pass(b);
    };
    if (isThere) await syncCopy(weekly("copy", OWN, extra));
    const seriesId = await worlds.attachRemote(world, a, weekly("weekly", SHARED));
    await worlds.writeThrough(world, a, true);
    if (!isThere) await syncCopy(weekly("copy", OWN, extra));
    await pair(world, seriesId);
    expect(await worlds.bindings(world, seriesId)).toMatchObject([
      { who: "a", role: "sourceOfTruth", state: "active", privateDetails: false, merged: false },
      { who: "b", role: "observer", state: "active", privateDetails: true, merged: uid === OWN_UID },
    ]);
    const shared = async (itemId: string) => {
      const { description, url } = (await worlds.stored(itemId)).properties;
      return { description, url };
    };
    // A merged copy has a UID of its own, so nothing of it applies before its member is the source.
    const appliesAsObserver = uid === UID;

    await syncCopy(weekly("copy", { ...LATER, place: "Room B" }, extra));
    await syncCopy(exceptionOf("copy", "2026-12-09", LATER, extra));
    expect((await worlds.stored(seriesId)).properties.place).toBe(appliesAsObserver ? "Room B" : "Room A");
    expect(await shared(seriesId)).toEqual(SHARED);
    const exceptions = await worlds.occurrencesOf(seriesId);
    expect(exceptions).toHaveLength(appliesAsObserver ? 1 : 0);
    for (const exception of exceptions) expect(await shared(exception.id)).toEqual(SHARED);

    await runAsSystem("test", () => leaveSpace(pool, world.space, a.userId));
    await runQueuedPairingJobs(admin, pool, world.space);
    expect((await worlds.bindings(world, seriesId))[1]).toMatchObject({
      who: "b",
      role: "sourceOfTruth",
      state: "active",
      privateDetails: true,
    });
    await syncCopy(weekly("copy", { ...OWN, place: "Room C" }, extra));
    await syncCopy(exceptionOf("copy", "2026-12-16", LATER, extra));
    expect((await worlds.stored(seriesId)).properties.place).toBe("Room C");
    expect(await shared(seriesId)).toEqual(SHARED);
    const [added] = (await worlds.occurrencesOf(seriesId)).filter(
      (item) => item.properties.recurrenceId === "2026-12-16T09:00",
    );
    expect(added?.properties).toMatchObject(SHARED);

    await worlds.edit(world, b, seriesId, { name: "Retro" });
    expect(await worlds.push(world, b, seriesId)).toEqual({ kind: "sent", operation: "update" });
    expect(b.fake.event("work", "copy").fields).toMatchObject({ name: "Retro", ...OWN });
  });
});

describe("the member's own copy that takes over from the event they shared", () => {
  const UID = "weekly@provider.example";
  const OWN_UID = "own-weekly@provider.example";
  const SHARED = { description: "Agenda", url: "https://shared.example/a" };
  const OWN = { description: "Access code 4711", url: "https://own.example/b" };
  const LATER = { description: "Access code 0815", url: "https://own.example/c" };

  const setRole = async (world: BoundWorld, role: "editor" | "viewer") => {
    await runAsSystem("test", () =>
      changeSpaceMemberRole(pool, {
        spaceId: world.space,
        actorUserId: world.owner.userId,
        memberUserId: world.a.userId,
        role,
      }),
    );
    await runQueuedPairingJobs(admin, pool, world.space);
  };

  const loseCalendar = async ({ a, space }: BoundWorld, calendar: string) => {
    a.fake.removeCalendar(calendar);
    await worlds.pass(a);
    await runQueuedPairingJobs(admin, pool, space);
  };

  const WAYS = [
    {
      way: "the shared event is deleted at the provider",
      end: async ({ a }: BoundWorld) => {
        a.fake.deleteEvent("work", "weekly");
        await worlds.pass(a);
      },
    },
    { way: "the calendar of the shared event is gone", end: (world: BoundWorld) => loseCalendar(world, "work") },
    {
      way: "the member is a viewer for a while",
      end: async (world: BoundWorld) => {
        await setRole(world, "viewer");
        await setRole(world, "editor");
      },
    },
  ];

  /** Puts the event into the member's calendar `other`, unless named otherwise, and syncs it. */
  async function sync({ a }: BoundWorld, event: ReturnType<typeof remoteEvent>, calendar = "other"): Promise<void> {
    a.fake.putEvent(calendar, event);
    await worlds.pass(a);
  }

  const detailsOf = ({ description = null, url = null }: Record<string, unknown>) => ({ description, url });

  /** The description and link of the series and of each of its days in the space. */
  const inSpace = async (seriesId: string) =>
    [await worlds.stored(seriesId), ...(await worlds.occurrencesOf(seriesId))].map((item) =>
      detailsOf(item.properties),
    );

  const activeBindings = async (world: BoundWorld, seriesId: string) =>
    (await worlds.bindings(world, seriesId)).filter((binding) => binding.state === "active");

  /** `a` shared a series with its details and merged a series of theirs, which has another UID and own details. */
  async function mergedCopy() {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", SHARED));
    await sync(world, weekly("copy", OWN, { icalUid: OWN_UID }));
    await worlds.acceptMerge(world.a, seriesId);
    expect(await activeBindings(world, seriesId)).toMatchObject([
      { calendar: "work", role: "sourceOfTruth", privateDetails: false, merged: false },
      { calendar: "other", role: "observer", privateDetails: true, merged: true },
    ]);
    return { world, a: world.a, seriesId };
  }

  describe.each(WAYS)("a merged one, when $way", ({ end }) => {
    it("becomes the source with private details, and the takeover writes to neither the space nor the provider", async () => {
      const { world, a, seriesId } = await mergedCopy();
      const before = await worlds.stored(seriesId);
      const written = () => a.fake.writes.filter(({ kind }) => kind !== "get");
      const writtenBefore = written();
      await end(world);

      expect(await activeBindings(world, seriesId)).toMatchObject([
        { calendar: "other", role: "sourceOfTruth", privateDetails: true, merged: true },
      ]);
      expect((await worlds.readBindings(world, a, seriesId)).privateDetails).toBe(true);
      expect(await worlds.stored(seriesId)).toEqual(before);
      expect(await worlds.occurrencesOf(seriesId)).toEqual([]);

      await worlds.edit(world, a, seriesId, LATER);
      expect(await inSpace(seriesId)).toEqual([LATER]);
      expect(await worlds.pushes(world)).toEqual([]);
      expect(written()).toEqual(writtenBefore);
    });

    it("keeps its description and link out of the space", async () => {
      const { world, seriesId } = await mergedCopy();
      await end(world);

      await sync(world, exceptionOf("copy", "2026-12-16", OWN, { icalUid: OWN_UID }));
      expect((await worlds.occurrencesOf(seriesId)).map((day) => day.properties.timeFrom)).toEqual(["10:00"]);
      expect(await inSpace(seriesId)).toEqual([SHARED, SHARED]);

      world.a.fake.putEvent("other", exceptionOf("copy", "2026-12-16", LATER, { icalUid: OWN_UID }));
      await sync(world, weekly("copy", { ...LATER, place: "Room B" }, { icalUid: OWN_UID }));
      expect((await worlds.stored(seriesId)).properties.place).toBe("Room B");
      expect(await inSpace(seriesId)).toEqual([SHARED, SHARED]);
    });

    it("keeps them at the member's provider when the series and its days are renamed in the space", async () => {
      const { world, a, seriesId } = await mergedCopy();
      await end(world);
      // The provider has an exception of the first day and none of the second.
      await sync(world, exceptionOf("copy", "2026-12-16", OWN, { icalUid: OWN_UID }));
      const [changedDay] = await worlds.occurrencesOf(seriesId);
      if (changedDay === undefined) throw new Error("The series has no item of the changed day");
      const openedDay = await worlds.openOccurrence(world, a, seriesId, "2026-12-23");

      const renamed = [
        { itemId: seriesId, name: "Retro" },
        { itemId: changedDay.id, name: "Demo" },
        { itemId: openedDay.item.id, name: "Party" },
      ];
      for (const { itemId, name } of renamed) {
        await worlds.edit(world, a, itemId, { name });
        expect(await worlds.push(world, a, itemId)).toEqual({ kind: "sent", operation: "update" });
      }

      const sent = a.fake.events("other").map(({ fields }) => ({ name: fields.name, ...detailsOf({ ...fields }) }));
      expect(sent).toHaveLength(3);
      expect(sent).toEqual(expect.arrayContaining(renamed.map(({ name }) => ({ name, ...OWN }))));
      expect(await inSpace(seriesId)).toEqual([SHARED, SHARED, SHARED]);
    });
  });

  describe.each(WAYS)("one with the Event's UID, when $way", ({ end }) => {
    it.each([{ privateDetails: false }, { privateDetails: true }])(
      "takes the member's choice over: $privateDetails",
      async ({ privateDetails }) => {
        const world = await worlds.newWorld();
        const { a } = world;
        const seriesId = await worlds.attachRemote(world, a, weekly("weekly", SHARED), { privateDetails });
        await sync(world, weekly("copy", SHARED, { icalUid: UID }));
        await end(world);
        expect(await activeBindings(world, seriesId)).toMatchObject([
          { calendar: "other", role: "sourceOfTruth", privateDetails, merged: false },
        ]);

        await sync(world, weekly("copy", LATER, { icalUid: UID }));
        const nothing = { description: null, url: null };
        expect(await inSpace(seriesId)).toEqual([privateDetails ? nothing : LATER]);
        await worlds.edit(world, a, seriesId, { ...OWN, name: "Retro" });
        expect(await worlds.push(world, a, seriesId)).toEqual({ kind: "sent", operation: "update" });
        expect(a.fake.event("other", "copy").fields).toMatchObject({
          name: "Retro",
          ...(privateDetails ? LATER : OWN),
        });
      },
    );
  });

  it("goes on with the private details it stored when the source moves to a merged copy", async () => {
    const { world, seriesId } = await mergedCopy();
    await runInTenant(world.space, () =>
      withTransaction(pool, async (client) => {
        await lockSourceRows(client, world.space, [seriesId]);
        const source = await getSourceOfTruthBinding(client, world.space, seriesId);
        if (source === null) throw new Error("The series has no source");
        const successor = await moveSourceToOwnCopy(client, world.space, seriesId, source);
        expect(successor).toMatchObject({ merged: true, privateDetails: true });
        expect(successor).toEqual(await getSourceOfTruthBinding(client, world.space, seriesId));
      }),
    );
  });

  it("keeps a merged copy's details private when the accept itself makes it the source", async () => {
    const world = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(world, world.a, weekly("weekly", SHARED));
    await sync(world, weekly("copy", OWN, { icalUid: OWN_UID }));
    await loseCalendar(world, "work");
    expect(await activeBindings(world, seriesId)).toEqual([]);

    await worlds.acceptMerge(world.a, seriesId);

    expect(await activeBindings(world, seriesId)).toMatchObject([
      { calendar: "other", role: "sourceOfTruth", privateDetails: true, merged: true },
    ]);
    await sync(world, weekly("copy", LATER, { icalUid: OWN_UID }));
    expect(await inSpace(seriesId)).toEqual([SHARED]);
  });

  it("keeps the details of the member's next copy private once a merged one was the source", async () => {
    const { world, a, seriesId } = await mergedCopy();
    await sync(world, weekly("next", SHARED, { icalUid: UID }), "spare");
    await loseCalendar(world, "work");
    await loseCalendar(world, "other");

    expect(await activeBindings(world, seriesId)).toMatchObject([
      { calendar: "spare", role: "sourceOfTruth", privateDetails: true, merged: false },
    ]);
    await sync(world, weekly("next", LATER, { icalUid: UID }), "spare");
    expect(await inSpace(seriesId)).toEqual([SHARED]);
    await worlds.edit(world, a, seriesId, { name: "Retro" });
    expect(await worlds.push(world, a, seriesId)).toEqual({ kind: "sent", operation: "update" });
    expect(a.fake.event("spare", "next").fields).toMatchObject({ name: "Retro", ...LATER });
  });

  it("keeps the details of an event private that took the place of the merged one, also with the Event's UID", async () => {
    const { world, a, seriesId } = await mergedCopy();
    a.fake.deleteEvent("other", "copy");
    await sync(world, weekly("replacement", OWN, { icalUid: UID }));
    await loseCalendar(world, "work");

    expect(await activeBindings(world, seriesId)).toMatchObject([
      { calendar: "other", role: "sourceOfTruth", privateDetails: true, merged: true },
    ]);
    await sync(world, weekly("replacement", LATER, { icalUid: UID }));
    expect(await inSpace(seriesId)).toEqual([SHARED]);
  });
});
