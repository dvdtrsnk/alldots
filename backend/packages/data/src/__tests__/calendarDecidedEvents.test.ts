// An Event a calendar decides about: who may change its calendar fields, who takes over its source, and what a mirror
// refuses, with three members of one space who each have an account at a fake provider.
import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withCalendarLocks } from "../calendar/calendarLockRead.js";
import {
  createChangeEventInviteesRouteHandler,
  createEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { withTransaction } from "../db/pool.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { remoteEvent, runQueuedBoundEventPushes } from "../testSupport/accountCalendarFixture.js";
import { boundEventWorlds, type BoundWorld, type Person } from "../testSupport/boundEventWorld.js";
import { queuedJobs } from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const ME = { email: "me@example.test", name: null, role: null, status: "needsAction" };
const GUEST = { email: "guest@example.test", name: "Guest", role: null, status: "accepted" };

let admin: Pool;
let pool: Pool;
let kit: ReturnType<typeof boundEventWorlds>;

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  kit = boundEventWorlds(admin, pool);
});

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

const writesOf = (...people: Person[]) =>
  people.flatMap((person) => person.fake.writes.filter(({ kind }) => kind !== "get").map(({ kind }) => kind));

const meeting = (
  extra: Parameters<typeof remoteEvent>[2] = {},
  fields: Partial<Parameters<typeof remoteEvent>[1]> = {},
) =>
  remoteEvent(
    "meeting",
    { name: "Planning", date: "2027-01-07", timeFrom: "10:00", timeZone: "Europe/Prague", ...fields },
    extra,
  );

/** An Event `a` attached, whose meeting then got a guest at the provider. */
async function guestMeeting(): Promise<{ world: BoundWorld; eventId: string }> {
  const world = await kit.newWorld();
  const eventId = await kit.attachRemote(world, world.a, meeting());
  world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
  await kit.settle(world, [world.a]);
  return { world, eventId };
}

const attendanceOf = async (world: BoundWorld, person: Person, eventId: string) =>
  (
    await kit.as(world, person, () =>
      createEventAttendanceRouteHandler(pool)({ params: { id: eventId }, identity: { user: { id: person.userId } } }),
    )
  ).body;

describe("an Event whose meeting has guests", () => {
  let world: BoundWorld;
  let eventId: string;

  beforeAll(async () => {
    ({ world, eventId } = await guestMeeting());
  });

  it.each([
    ["name", { name: "Renamed" }],
    ["time", { timeFrom: "09:00" }],
    ["place", { place: "Elsewhere" }],
    ["description", { description: "Other" }],
    ["link", { url: "https://example.test/x" }],
  ])("refuses a change of its %s to a member without a binding of their own, the owner too", async (_what, patch) => {
    for (const person of [world.owner, world.b]) {
      await expect(kit.edit(world, person, eventId, patch)).rejects.toMatchObject({
        code: "calendar_event_locked",
        details: { reason: "guestsInvited" },
      });
    }
  });

  it("refuses the trash to a member without such a binding", async () => {
    await expect(kit.trash(world, world.b, eventId)).rejects.toMatchObject({ code: "calendar_event_locked" });
  });

  it("keeps everything else open to every editor", async () => {
    await expect(kit.edit(world, world.b, eventId, { type: "meeting" })).resolves.toBeDefined();
  });

  it("answers the reader what they may do, and every member the guests", async () => {
    expect(await kit.readBindings(world, world.a, eventId)).toMatchObject({ canChange: true, lock: "guestsInvited" });
    expect(await kit.readBindings(world, world.b, eventId)).toMatchObject({ canChange: false, lock: "guestsInvited" });
    expect(await attendanceOf(world, world.b, eventId)).toMatchObject({
      attendees: [{ email: "guest@example.test" }],
      canRespond: false,
      canInvite: false,
      canRemove: false,
    });
  });

  it.each([
    ["a member without a binding", "b", "calendar_event_locked"],
    ["the member of the source", "a", "conflict"],
  ] as const)("takes no change of its guests through the space from %s", async (_who, name, code) => {
    const person = world[name];
    await expect(
      kit.as(world, person, () =>
        createChangeEventInviteesRouteHandler(pool)({
          params: { id: eventId },
          body: { add: [{ email: "new@example.test" }] },
          identity: { user: { id: person.userId } },
        }),
      ),
    ).rejects.toMatchObject({ code });
    expect((await queuedJobs(admin)).filter((job) => /Attendees/i.test(job.task))).toEqual([]);
  });

  it("lets the member of the source change it through their own calendar", async () => {
    await kit.edit(world, world.a, eventId, { timeFrom: "09:00" });
    await runQueuedBoundEventPushes(admin, pool, world.space, world.a.fake.registry());
    expect(writesOf(world.a)).toEqual(["put"]);
    expect(writesOf(world.owner, world.b)).toEqual([]);
  });
});

describe("the reads of a locked series", () => {
  let world: BoundWorld;
  let seriesId: string;

  beforeAll(async () => {
    world = await kit.newWorld();
    const weekly = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" };
    seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }, weekly));
    await kit.settle(world, [world.a]);
  });

  it.each([
    ["the member who may change it", "a", null],
    ["another member", "b", "guestsInvited"],
  ] as const)("carry the lock on the item and on every occurrence for %s", async (_who, name, lock) => {
    const person = world[name];
    const { items, occurrences } = await kit.as(world, person, async () => ({
      items: await withCalendarLocks(pool, person.userId, [{ id: seriesId, databaseId: world.eventsDatabaseId }]),
      occurrences: await withTransaction(pool, (client) =>
        readCalendarTimeline(client, { from: "2027-01-07", to: "2027-01-14", shape: "full" }),
      ),
    }));
    expect(items.map((item) => item.calendarLock)).toEqual([lock]);
    expect(occurrences.items.flatMap((item) => ("calendarLock" in item ? [item.calendarLock] : []))).toEqual([
      lock,
      lock,
    ]);
  });
});

describe("private details of a locked Event", () => {
  const mine = { description: "Mine", url: "https://example.test/mine" };

  /** A weekly meeting `a` attached with private details, which then got a guest. */
  async function privateMeeting() {
    const world = await kit.newWorld();
    const fields = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH", ...mine };
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, fields), { privateDetails: true });
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }, fields));
    await kit.settle(world, [world.a]);
    return { world, seriesId };
  }

  const dayOf = (world: BoundWorld, seriesId: string) =>
    kit.as(world, world.a, () =>
      withTransaction(pool, async (client) => {
        const { item } = await materializeEventOccurrence(client, {
          seriesId,
          occurrenceDate: "2027-01-14",
          options: { writer: { writerKind: "user" }, actingUserId: world.a.userId },
        });
        return item.id;
      }),
    );

  it.each([
    ["the series", "description", "Agenda", "url"],
    ["the series", "url", "https://example.test/room", "description"],
    ["one day", "description", "Agenda", "url"],
    ["one day", "url", "https://example.test/room", "description"],
  ] as const)("sends of %s the %s the space wrote and keeps the other", async (what, written, value, other) => {
    const { world, seriesId } = await privateMeeting();
    const eventId = what === "one day" ? await dayOf(world, seriesId) : seriesId;
    const sent = () =>
      world.a.fake.events("work").find((event) => (event.fields.recurrenceId === null) === (what === "the series"))
        ?.fields;
    const push = () => runQueuedBoundEventPushes(admin, pool, world.space, world.a.fake.registry());

    await kit.edit(world, world.a, eventId, { [written]: value });
    // The calendar has a newer version by the time the push gets there.
    const before = world.a.fake.event("work", "meeting");
    world.a.fake.putEvent("work", { ...before, etag: '"meeting-3"', fields: { ...before.fields, place: "Moved" } });
    await push();
    expect(sent()).toMatchObject({ [written]: value, [other]: mine[other] });

    await kit.edit(world, world.a, eventId, { timeFrom: "09:00" });
    await push();
    await kit.settle(world, [world.a]);

    expect(sent()).toMatchObject({ timeFrom: "09:00", [written]: value, [other]: mine[other] });
    const inSpace = await kit.readAs(world, world.a, eventId);
    expect(inSpace[written]).toBe(value);
    expect(inSpace[other]).toBeUndefined();
    expect((await kit.readBindings(world, world.a, seriesId)).privateDetails).toBe(true);
  });
});

describe("a second copy of the meeting", () => {
  it("waits for the push of the former source before its member changes the Event", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await kit.edit(world, world.a, eventId, { timeFrom: "09:00" });

    await expect(kit.edit(world, world.b, eventId, { timeFrom: "08:00" })).rejects.toMatchObject({
      code: "conflict",
    });
    expect(await kit.active(world, eventId)).toEqual(["a work sourceOfTruth", "b work observer"]);
  });

  it("is refused to an agent run of the member who may change the Event", async () => {
    const { world, eventId } = await guestMeeting();

    // A run has no acting user.
    await expect(
      runInTenant(world.space, () =>
        createChokePoint(pool).updateItem(
          { databaseId: world.eventsDatabaseId, itemId: eventId, propertiesPatch: { timeFrom: "09:00" } },
          undefined,
          undefined,
          { writerKind: "agent", onBehalfOfUserId: world.a.userId },
        ),
      ),
    ).rejects.toMatchObject({ code: "calendar_event_locked" });
  });

  it("takes over as the source when its member changes the Event, and only that account writes", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    expect(await kit.active(world, eventId)).toEqual(["a work sourceOfTruth", "b work observer"]);

    await kit.edit(world, world.b, eventId, { timeFrom: "08:00" });
    await runQueuedBoundEventPushes(admin, pool, world.space, world.b.fake.registry());

    expect(await kit.active(world, eventId)).toEqual(["a work observer", "b work sourceOfTruth"]);
    expect(writesOf(world.b)).toEqual(["put"]);
    expect(writesOf(world.a, world.owner)).toEqual([]);
  });

  it("stays a second copy when a save repeats the description it already has", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    const description = (await kit.stored(eventId)).properties.description ?? "";

    await kit.edit(world, world.b, eventId, { description });

    expect(await kit.active(world, eventId)).toEqual(["a work sourceOfTruth", "b work observer"]);
  });

  it("is not cancelled when the copy that took over is deleted while another one remains", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await kit.edit(world, world.b, eventId, { timeFrom: "08:00" });
    await runQueuedBoundEventPushes(admin, pool, world.space, world.b.fake.registry());

    world.b.fake.deleteEvent("work", "meeting");
    await kit.passUntilDecided(world.b);
    await kit.settle(world, [world.b]);

    expect(await kit.isCancelled(eventId)).toBe(false);
  });

  it("opens nothing from a read-only calendar", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("feed", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);

    await expect(kit.edit(world, world.b, eventId, { name: "Mine" })).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
    expect(writesOf(world.a, world.b)).toEqual([]);
  });

  it("takes over without a write when the source's member leaves", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);

    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, [world.b]);

    expect(await kit.active(world, eventId)).toEqual(["b work sourceOfTruth"]);
    expect(writesOf(world.a, world.b, world.owner)).toEqual([]);
  });
});

describe("an Event nobody is left to change", () => {
  it("stays locked with everything in it, and the guests are still read", async () => {
    const { world, eventId } = await guestMeeting();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, [world.a]);

    expect(await kit.active(world, eventId)).toEqual([]);
    expect((await kit.stored(eventId)).deleted).toBe(false);
    await expect(kit.edit(world, world.owner, eventId, { name: "Mine" })).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
    await expect(kit.trash(world, world.owner, eventId)).resolves.toBeDefined();
    expect(writesOf(world.a, world.b, world.owner)).toEqual([]);
  });
});

describe("a meeting somebody else organizes", () => {
  const boss = { email: "boss@example.test", name: "Boss", role: null, status: "accepted" };

  async function foreignMeeting() {
    const world = await kit.newWorld();
    const eventId = await kit.attachRemote(world, world.a, meeting());
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: boss, attendees: [ME] }));
    await kit.settle(world, [world.a]);
    return { world, eventId };
  }

  it("follows the organizer once and is marked cancelled with its page kept", async () => {
    const { world, eventId } = await foreignMeeting();
    world.a.fake.putEvent(
      "work",
      meeting({ etag: '"meeting-3"', sequence: 4, organizer: boss, attendees: [ME] }, { timeFrom: "15:00" }),
    );
    await kit.settle(world, [world.a]);
    expect((await kit.stored(eventId)).properties.timeFrom).toBe("15:00");

    world.a.fake.deleteEvent("work", "meeting");
    await kit.passUntilDecided(world.a);
    await kit.settle(world, [world.a]);

    expect(await kit.isCancelled(eventId)).toBe(true);
    expect((await kit.stored(eventId)).deleted).toBe(false);
    expect(writesOf(world.a)).toEqual([]);
  });

  it("takes no version from a copy a member imported, however late its SEQUENCE", async () => {
    const { world, eventId } = await foreignMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: boss, attendees: [] }));
    await kit.settle(world, [world.a, world.b]);
    world.b.fake.putEvent(
      "work",
      meeting({ etag: '"meeting-3"', sequence: 9, organizer: boss, attendees: [] }, { timeFrom: "16:00" }),
    );
    await kit.settle(world, [world.b]);

    expect((await kit.stored(eventId)).properties.timeFrom).toBe("10:00");
  });

  it("is taken over by another invited member's copy as a mirror when the source's member leaves", async () => {
    const { world, eventId } = await foreignMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: boss, attendees: [ME] }));
    await kit.settle(world, [world.a, world.b]);

    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, [world.b]);

    expect(await kit.active(world, eventId)).toEqual(["b work mirror"]);
  });

  it("leaves the invited member answering when the organizer's own copy takes over", async () => {
    const { world, eventId } = await foreignMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: boss, attendees: [] }));
    await kit.settle(world, [world.a, world.b]);
    // The member's calendar is the organizer's own: the fake accounts all have one address.
    await admin.query(
      "UPDATE space_event_bindings SET own_organizer = $3 WHERE tenant_id = $1 AND user_id = $2 AND state = 'active'",
      [world.space, world.b.userId, boss.email],
    );

    await kit.edit(world, world.b, eventId, { timeFrom: "08:00" });

    expect(await kit.active(world, eventId)).toEqual(["a work attendee", "b work sourceOfTruth"]);
  });

  it("is changed by nobody who holds no calendar of the organizer's", async () => {
    const { world, eventId } = await foreignMeeting();
    for (const person of [world.a, world.b, world.owner]) {
      await expect(kit.edit(world, person, eventId, { name: "Mine" })).rejects.toMatchObject({
        code: "calendar_event_locked",
        details: { reason: "organizedByOthers" },
      });
    }
  });
});

describe("a mirror", () => {
  it("has no push state: the database refuses one", async () => {
    const { world, eventId } = await guestMeeting();
    const binding = await admin.query<{ id: string }>(
      "UPDATE space_event_bindings SET role = 'mirror' WHERE tenant_id = $1 AND event_id = $2 RETURNING id",
      [world.space, eventId],
    );
    await expect(
      runInTenant(world.space, () =>
        withTransaction(pool, (client) =>
          client.query(
            `INSERT INTO bound_event_push_state (event_item_id, source_binding_id, status, desired_revision, attempts)
             VALUES ($1, $2, 'pending', 1, 0)`,
            [eventId, binding.rows[0]!.id],
          ),
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
