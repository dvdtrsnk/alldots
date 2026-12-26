// An Event a calendar decides about: who may change its calendar fields, who takes over its source, and what a mirror
// refuses, with three members of one space who each have an account at a fake provider.
import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runAsSystem, runInTenant } from "@alldots/shared";
import {
  getEventCalendarFacts,
  listEventCalendarFacts,
  nextLock,
  restateEventCalendarFacts,
} from "../calendar/eventCalendarFactsStore.js";
import { listCalendarLocks } from "../calendar/calendarLockRead.js";
import { assertBoundEventWritable } from "../calendar/boundEventWriteGuard.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withCalendarLocks } from "../calendar/calendarLockRead.js";
import { followsLockedEvent } from "../calendar/calendarLockRule.js";
import {
  deleteCalendarAddressesOfFormerMember,
  getActiveAnsweringBinding,
  getEventSource,
  endEventSource,
  liesInOrganizersCalendar,
  listEventsWithSuccessor,
  moveSourceToOwnCopy,
  takeOverEndedSource,
  type SpaceEventBinding,
} from "../calendar/calendarBindingStore.js";
import {
  createChangeEventInviteesRouteHandler,
  createEventAttendanceRouteHandler,
  createRespondToEventAttendanceRouteHandler,
} from "../calendar/eventAttendanceRouteHandlers.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { withTransaction } from "../db/pool.js";
import { removeUserFromSpaces } from "../tenancy/membershipsStore.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { changeSpaceMemberRole, leaveSpace, removeSpaceMember } from "../tenancy/spaceMembers.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { remoteEvent, runBoundEventReply, runQueuedBoundEventPushes } from "../testSupport/accountCalendarFixture.js";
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

const boss = { email: "boss@example.test", name: "Boss", role: null, status: "accepted" };

/** An Event `a` attached, whose meeting then got a guest at the provider. */
async function guestMeeting(): Promise<{ world: BoundWorld; eventId: string }> {
  const world = await kit.newWorld();
  const eventId = await kit.attachRemote(world, world.a, meeting());
  world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
  await kit.settle(world, [world.a]);
  return { world, eventId };
}

const removeFromSpace = (world: BoundWorld, person: Person) =>
  runAsSystem("test", () =>
    removeSpaceMember(pool, { spaceId: world.space, actorUserId: world.owner.userId, memberUserId: person.userId }),
  );

async function disconnect(person: Person): Promise<void> {
  await runInTenant(person.tenantId, () =>
    removeMailbox(pool, person.accountId, { queueAffinity: createActionQueueAffinity() }),
  );
  await runInTenant(person.tenantId, () => handleCalendarAccountCleanupTask(pool, { accountItemId: person.accountId }));
}

/** What a binding knows of its copy's calendar, which the fake accounts, all of one address, cannot differ in. */
const setCalendarAddresses = (world: BoundWorld, person: Person, addresses: string[]) =>
  admin.query("UPDATE member_calendar_addresses SET addresses = $3 WHERE tenant_id = $1 AND user_id = $2", [
    world.space,
    person.userId,
    addresses,
  ]);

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

  it("sends a waiting description to the member's other copy when the source moves there", async () => {
    const { world, seriesId } = await privateMeeting();
    const fields = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH", ...mine };
    world.a.fake.putEvent("other", meeting({ etag: '"copy"', organizer: ME, attendees: [GUEST] }, fields));
    await kit.settle(world, [world.a]);

    await kit.edit(world, world.a, seriesId, { description: "Agenda" });
    world.a.fake.deleteEvent("work", "meeting");
    await kit.pass(world.a);
    await runQueuedBoundEventPushes(admin, pool, world.space, world.a.fake.registry());

    expect(await kit.active(world, seriesId)).toEqual(["a other sourceOfTruth"]);
    expect(world.a.fake.event("other", "meeting").fields).toMatchObject({ description: "Agenda", url: mine.url });
  });
});

describe("which copy that is no source writes a locked Event", () => {
  it.each([
    [
      "an attendee's copy, or an imported invitation that lists its importer",
      "attendee",
      true,
      false,
      "guestsInvited",
      false,
    ],
    ["an attendee's copy of a meeting others organize", "attendee", true, true, "organizedByOthers", false],
    ["a writable copy outside the organizer's calendar", "observer", true, false, "organizedByOthers", false],
    ["a writable copy in the organizer's calendar", "observer", true, true, "organizedByOthers", true],
    ["a read-only copy in the organizer's calendar", "observer", false, true, "organizedByOthers", false],
    ["an imported or own invitation to a meeting with guests", "observer", true, false, "guestsInvited", false],
    [
      "a writable copy of a meeting with guests in the organizer's calendar",
      "observer",
      true,
      true,
      "guestsInvited",
      true,
    ],
    ["a read-only copy of a meeting with guests", "observer", false, false, "guestsInvited", false],
    ["a writable copy of a read-only calendar's event", "observer", true, false, "readOnlyCalendar", true],
    ["a read-only copy of a read-only calendar's event", "observer", false, false, "readOnlyCalendar", false],
  ] as const)("%s", (_what, role, writable, organizerCalendar, lock, expected) => {
    expect(followsLockedEvent({ role, writable, merged: false }, lock, organizerCalendar)).toBe(expected);
  });

  it.each(["readOnlyCalendar", "guestsInvited", "organizedByOthers"] as const)(
    "takes nothing of a merged copy of an Event locked as %s",
    (lock) => {
      expect(followsLockedEvent({ role: "observer", writable: true, merged: true }, lock, true)).toBe(false);
    },
  );

  it("leaves a meeting with guests as it is when a read-only copy raises its SEQUENCE", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("feed", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    const before = (await kit.stored(eventId)).properties.timeFrom;

    world.b.fake.putEvent(
      "feed",
      meeting({ etag: '"meeting-3"', sequence: 9, organizer: ME, attendees: [GUEST] }, { timeFrom: "16:00" }),
    );
    await kit.settle(world, [world.b]);

    expect((await kit.stored(eventId)).properties.timeFrom).toBe(before);
  });
});

describe("whose calendar is the organizer's", () => {
  it.each([
    ["the source's sync first", ["a", "b"]],
    ["the other member's sync first", ["b", "a"]],
  ] as const)("is decided for a member bound before the first guest, with %s", async (_what, order) => {
    const world = await kit.newWorld();
    const eventId = await kit.attachRemote(world, world.a, meeting());
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-1"' }));
    await kit.settle(world, [world.a, world.b]);

    for (const who of order) {
      world[who].fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
      await kit.settle(world, [world[who]]);
    }

    await kit.edit(world, world.b, eventId, { timeFrom: "08:00" });
    expect(await kit.active(world, eventId)).toEqual(["a work observer", "b work sourceOfTruth"]);
  });

  it("is not what a file says that names its importer as the organizer", async () => {
    const { world, eventId } = await guestMeeting();
    const importer = { ...ME, email: "importer@example.test" };
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await setCalendarAddresses(world, world.b, [importer.email]);
    const before = (await kit.stored(eventId)).properties.timeFrom;

    world.b.fake.putEvent(
      "work",
      meeting({ etag: '"meeting-3"', sequence: 9, organizer: importer, attendees: [GUEST] }, { timeFrom: "16:00" }),
    );
    await kit.settle(world, [world.b]);

    expect((await kit.stored(eventId)).properties.timeFrom).toBe(before);
    await expect(kit.edit(world, world.b, eventId, { timeFrom: "08:00" })).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
  });

  const endings = [
    ["leaves", (world: BoundWorld) => runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId))],
    [
      "becomes a viewer",
      (world: BoundWorld) =>
        runAsSystem("test", () =>
          changeSpaceMemberRole(pool, {
            spaceId: world.space,
            actorUserId: world.owner.userId,
            memberUserId: world.a.userId,
            role: "viewer",
          }),
        ),
    ],
    [
      // As the first step of an account's deletion ends the memberships, from the personal tenant.
      "deletes their account",
      (world: BoundWorld) =>
        runInTenant(world.a.tenantId, () =>
          withTransaction(pool, (client) => removeUserFromSpaces(client, world.a.userId, async () => {})),
        ),
    ],
  ] as const;

  it.each(
    endings.flatMap(([ending, end]) => [
      {
        ending,
        end,
        copy: "writes it as its source",
        addresses: ["me@example.test"],
        expected: "b work sourceOfTruth",
      },
      { ending, end, copy: "is a mirror of it", addresses: ["importer@example.test"], expected: "b work mirror" },
    ]),
  )("when the source's member $ending, the other copy $copy", async ({ end, addresses, expected }) => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await setCalendarAddresses(world, world.b, addresses);

    await end(world);
    await kit.settle(world, [world.b]);

    const active = await kit.active(world, eventId);
    expect(active.filter((binding) => binding.startsWith("b "))).toEqual([expected]);
  });

  it("forgets the calendar addresses of a member who left", async () => {
    const { world } = await guestMeeting();
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, []);

    const kept = await admin.query("SELECT 1 FROM member_calendar_addresses WHERE tenant_id = $1 AND user_id = $2", [
      world.space,
      world.a.userId,
    ]);
    expect(kept.rows).toEqual([]);
  });
});

// Row-level security shows the facts and the addresses to their space alone; any other reader would see an open Event.
describe("reading what a calendar decides outside the space's scope", () => {
  const readers: [
    string,
    (client: PoolClient, spaceId: string, eventId: string, userId: string) => Promise<unknown>,
  ][] = [
    ["the facts of an Event", (client, space, event) => getEventCalendarFacts(client, space, event)],
    ["the facts of no Event at all", (client, space) => listEventCalendarFacts(client, space, [])],
    [
      "a restated copy",
      (client, space, event) =>
        restateEventCalendarFacts(client, space, event, { lock: null, organizer: null, attendees: [] }, true),
    ],
    ["the organizer's calendar", (client, space) => liesInOrganizersCalendar(client, space, randomUUID(), ME.email)],
    ["the locks of a page", (client, space, event, user) => listCalendarLocks(client, space, user, [event])],
    ["the answering binding", (client, space, event, user) => getActiveAnsweringBinding(client, space, event, user)],
    ["who has a successor", (client, space, event) => listEventsWithSuccessor(client, space, [event])],
    ["a late takeover", (client, space, event) => takeOverEndedSource(client, space, event)],
    [
      "the member's other copy",
      async (client, space, event) => {
        const source = await getEventSource(client, space, event);
        return moveSourceToOwnCopy(client, space, event, source as SpaceEventBinding);
      },
    ],
    ["the addresses of a former member", (client, space, _event, user) => forget(client, space, user)],
  ];
  const forget = deleteCalendarAddressesOfFormerMember;

  let world: BoundWorld;
  let other: BoundWorld;
  let eventId: string;
  beforeAll(async () => {
    ({ world, eventId } = await guestMeeting());
    other = await kit.newWorld();
  });

  const scopes: [string, <T>(work: () => Promise<T>) => Promise<T>][] = [
    ["the system scope", (work) => runAsSystem("test", work)],
    ["a personal tenant", (work) => runInTenant(world.a.tenantId, work)],
    ["another space", (work) => runInTenant(other.space, work)],
  ];

  it.each(readers.flatMap(([reader, read]) => scopes.map(([scope, within]) => ({ reader, read, scope, within }))))(
    "refuses $reader from $scope",
    async ({ read, within }) => {
      await expect(
        within(() => withTransaction(pool, (client) => read(client, world.space, eventId, world.a.userId))),
      ).rejects.toThrow("read in its own scope");
    },
  );

  it("refuses to judge a write of an Event from no tenant's scope", async () => {
    await expect(
      runAsSystem("test", () => withTransaction(pool, (client) => assertBoundEventWritable(client, eventId, "user"))),
    ).rejects.toThrow("read in its own scope");
  });
});

// What a copy may do to a locked Event: the guard, the sync and the choice of a successor give one answer, and whether
// its member may answer the meeting is the copy's own.
describe("a copy of a locked Event that is no source", () => {
  const cells = (["organizedByOthers", "readOnlyCalendar", "guestsInvited"] as const).flatMap((lock) =>
    (["attendee", "observer"] as const).flatMap((role) =>
      [true, false].flatMap((writable) =>
        [true, false].flatMap((merged) =>
          [true, false].map((organizers) => ({ lock, role, writable, merged, organizers })),
        ),
      ),
    ),
  );

  /** The role the copy takes over with when the source ends; nothing is kept of the ending. */
  async function successorRole(world: BoundWorld, eventId: string): Promise<string> {
    const rollback = new Error("rollback");
    let role = "";
    await runInTenant(world.space, () =>
      withTransaction(pool, async (client) => {
        const source = await getEventSource(client, world.space, eventId);
        await endEventSource(client, world.space, eventId, source!.id);
        const { rows } = await client.query<{ role: string }>(
          "SELECT role FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3",
          [world.space, eventId, world.b.userId],
        );
        role = rows[0]!.role;
        throw rollback;
      }),
    ).catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
    return role;
  }

  it.each(cells)(
    "$lock, $role, writable $writable, merged $merged, in the organizer's calendar $organizers",
    async ({ lock, role, writable, merged, organizers }) => {
      const { world, eventId } = await guestMeeting();
      const calendar = writable ? "work" : "feed";
      const invited = [ME, GUEST];
      world.b.fake.putEvent(calendar, meeting({ etag: '"meeting-2"', organizer: boss, attendees: invited }));
      await kit.settle(world, [world.a, world.b]);
      await admin.query("UPDATE event_calendar_facts SET lock = $2 WHERE event_id = $1", [eventId, lock]);
      await admin.query(
        `UPDATE space_event_bindings SET role = $3, merged = $4
          WHERE tenant_id = $1 AND user_id = $2 AND state = 'active'`,
        [world.space, world.b.userId, role, merged],
      );
      await setCalendarAddresses(world, world.b, organizers ? ["me@example.test"] : ["other@example.test"]);
      const may = role === "observer" && writable && !merged && (lock === "readOnlyCalendar" || organizers);

      // Answering asks nothing of the lock, the merge or the organizer's calendar.
      expect(await attendanceOf(world, world.b, eventId)).toMatchObject({ canRespond: writable });
      expect(await successorRole(world, eventId)).toBe(may ? "sourceOfTruth" : "mirror");

      world.b.fake.putEvent(
        calendar,
        meeting({ etag: '"meeting-3"', sequence: 9, organizer: boss, attendees: invited }, { timeFrom: "16:00" }),
      );
      await kit.settle(world, [world.b]);

      expect((await kit.stored(eventId)).properties.timeFrom === "16:00").toBe(may);
      const change = kit.edit(world, world.b, eventId, { timeFrom: "08:00" });
      if (may) await change;
      else await expect(change).rejects.toMatchObject({ code: "calendar_event_locked" });
    },
  );
});

describe("how a lock changes", () => {
  it.each([
    ["organizedByOthers stays without a guest", "organizedByOthers", null, true, "organizedByOthers"],
    ["readOnlyCalendar stays without a guest", "readOnlyCalendar", null, true, "readOnlyCalendar"],
    ["readOnlyCalendar gives way to the organizer", "readOnlyCalendar", "organizedByOthers", true, "organizedByOthers"],
    ["a mirror lifts no guest lock", "guestsInvited", null, false, "guestsInvited"],
    ["a read-only mirror does not replace it", "guestsInvited", "readOnlyCalendar", false, "guestsInvited"],
    ["a mirror adds the organizer's lock", "guestsInvited", "organizedByOthers", false, "organizedByOthers"],
    ["the source of truth lifts it", "guestsInvited", null, true, null],
    ["an open Event is locked by the first guest", null, "guestsInvited", false, "guestsInvited"],
  ] as const)("%s", (_what, stored, next, isSourceOfTruth, expected) => {
    expect(nextLock(stored, next, isSourceOfTruth)).toBe(expected);
  });

  const lockOf = (world: BoundWorld, eventId: string) =>
    kit.as(world, world.a, () =>
      withTransaction(
        pool,
        async (client) => (await getEventCalendarFacts(client, world.space, eventId))?.lock ?? null,
      ),
    );
  const weekly = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" };
  const day = (etag: string, attendees: (typeof GUEST)[]) =>
    remoteEvent(
      "meeting-day",
      {
        name: "Planning",
        date: "2027-01-14",
        timeFrom: "11:00",
        timeZone: "Europe/Prague",
        recurrenceId: "2027-01-14T10:00",
      },
      { etag, organizer: ME, attendees, seriesRemoteId: "meeting", icalUid: "meeting@provider.example" },
    );

  it("is lifted by the sync of the source that finds the last guest gone", async () => {
    const { world, eventId } = await guestMeeting();
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-3"', organizer: ME, attendees: [] }));
    await kit.settle(world, [world.a]);

    expect(await lockOf(world, eventId)).toBeNull();
  });

  it("is a series' for a guest of one day alone, until that day has none", async () => {
    const world = await kit.newWorld();
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    world.a.fake.putEvent("work", day('"day-1"', [GUEST]));
    await kit.settle(world, [world.a]);
    expect(await lockOf(world, seriesId)).toBe("guestsInvited");

    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"' }, { ...weekly, name: "Renamed" }));
    await kit.settle(world, [world.a]);
    expect(await lockOf(world, seriesId)).toBe("guestsInvited");

    world.a.fake.putEvent("work", day('"day-2"', []));
    await kit.settle(world, [world.a]);
    expect(await lockOf(world, seriesId)).toBeNull();
  });

  it.each([
    ["reset", false, [], null],
    ["cancelled", true, [], null],
    ["reset, the series itself having a guest", false, [GUEST], "guestsInvited"],
  ] as const)("is restated when the only day with a guest of its own is %s", async (_how, cancelled, own, expected) => {
    const world = await kit.newWorld();
    const master = meeting({ organizer: ME, attendees: [...own] }, weekly);
    const seriesId = await kit.attachRemote(world, world.a, master);
    world.a.fake.putEvent("work", day('"day-1"', [GUEST]));
    await kit.settle(world, [world.a]);
    expect(await lockOf(world, seriesId)).toBe("guestsInvited");

    if (cancelled) {
      const fields = { ...master.fields, exceptionDates: ["2027-01-14T10:00"] };
      world.a.fake.putEvent("work", { ...master, etag: '"meeting-2"', fields });
    }
    world.a.fake.deleteEvent("work", "meeting-day");
    await kit.settle(world, [world.a]);

    expect(await lockOf(world, seriesId)).toBe(expected);
  });

  it("stays a series' when the source brings a day of its own without guests", async () => {
    const world = await kit.newWorld();
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }, weekly));
    await kit.settle(world, [world.a]);

    world.a.fake.putEvent("work", day('"day-1"', []));
    await kit.settle(world, [world.a]);

    expect(await lockOf(world, seriesId)).toBe("guestsInvited");
  });

  it("is a series' for a guest of a day that is in another project", async () => {
    const world = await kit.newWorld();
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    // What the move of a project leaves of such a day.
    await admin.query(
      `INSERT INTO event_days_elsewhere (tenant_id, series_id, day, item_series_id, item_day)
       VALUES ($1, $2, '2027-01-14', $2, '2027-01-14')`,
      [world.space, seriesId],
    );

    world.a.fake.putEvent("work", day('"day-1"', [GUEST]));
    await kit.settle(world, [world.a]);

    expect(await lockOf(world, seriesId)).toBe("guestsInvited");
  });

  it("is not lifted by the sync of a mirror whose copy shows no guest", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await setCalendarAddresses(world, world.b, ["importer@example.test"]);
    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, [world.b]);
    expect(await kit.active(world, eventId)).toContain("b work mirror");

    world.b.fake.putEvent("work", meeting({ etag: '"meeting-3"', organizer: ME, attendees: [] }));
    await kit.settle(world, [world.b]);

    const facts = await kit.as(world, world.b, () =>
      withTransaction(pool, (client) => getEventCalendarFacts(client, world.space, eventId)),
    );
    expect(facts?.lock).toBe("guestsInvited");
  });

  it.each([
    ["the first guest", [], [GUEST], "guestsInvited"],
    ["the last guest gone", [GUEST], [], null],
  ] as const)("is restated by a push that merges %s", async (_what, before, after, expected) => {
    const world = await kit.newWorld();
    const eventId = await kit.attachRemote(world, world.a, meeting());
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [...before] }));
    await kit.settle(world, [world.a]);
    await kit.edit(world, world.a, eventId, { name: "Renamed" });
    world.a.fake.putEvent("work", meeting({ etag: '"meeting-3"', organizer: ME, attendees: [...after] }));

    await kit.push(world, world.a, eventId);

    expect(world.a.fake.event("work", "meeting").fields.name).toBe("Renamed");
    expect(await lockOf(world, eventId)).toBe(expected);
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

describe("the end of a member's copy of a locked Event", () => {
  it.each([
    ["the removal of the other member", (world: BoundWorld) => removeFromSpace(world, world.b)],
    ["the disconnected account of the source", (world: BoundWorld) => disconnect(world.a)],
  ] as const)("sends nothing to a provider or by mail at %s", async (_what, end) => {
    const { world } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    const written = writesOf(world.a).length + writesOf(world.b).length;

    await end(world);
    await kit.settle(world, [world.b]);

    expect(writesOf(world.a).length + writesOf(world.b).length).toBe(written);
    expect(
      (await queuedJobs(admin)).filter(({ task }) =>
        /InvitationRespond|BoundEventReply|Attendees|mailSend/i.test(task),
      ),
    ).toEqual([]);
  });

  it("hands a mirror's Event to the next copy when its member becomes a viewer", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: ME, attendees: [GUEST] }));
    await kit.settle(world, [world.a, world.b]);
    await admin.query("UPDATE space_event_bindings SET role = 'mirror' WHERE tenant_id = $1 AND role = $2", [
      world.space,
      "sourceOfTruth",
    ]);

    await runAsSystem("test", () =>
      changeSpaceMemberRole(pool, {
        spaceId: world.space,
        actorUserId: world.owner.userId,
        memberUserId: world.a.userId,
        role: "viewer",
      }),
    );
    await kit.settle(world, [world.b]);

    expect(await kit.active(world, eventId)).toContain("b work sourceOfTruth");
  });

  it("takes over a series with a day in another project without telling a calendar of that day", async () => {
    const weekly = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" };
    const world = await kit.newWorld();
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"' }, weekly));
    await kit.settle(world, [world.a, world.b]);
    // What the move of a project leaves of such a day.
    await admin.query(
      `INSERT INTO event_days_elsewhere (tenant_id, series_id, day, item_series_id, item_day)
       VALUES ($1, $2, '2027-01-14', $2, '2027-01-14')`,
      [world.space, seriesId],
    );
    await admin.query(
      `UPDATE items SET properties = properties || '{"exceptionDates":["2027-01-14T10:00"]}'
        WHERE tenant_id = $1 AND id = $2`,
      [world.space, seriesId],
    );

    await runAsSystem("test", () => leaveSpace(pool, world.space, world.a.userId));
    await kit.settle(world, [world.b]);
    await kit.edit(world, world.b, seriesId, { name: "Renamed" });
    await kit.settle(world, [world.b]);

    const master = world.b.fake.event("work", "meeting");
    expect(master.fields.name).toBe("Renamed");
    expect(master.fields.exceptionDates ?? []).toEqual([]);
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

  it.each([
    ["a member whose copy names them", "b", "work", [ME], true],
    ["a member whose copy does not name them", "b", "work", [GUEST], false],
    ["a member whose copy is in a read-only calendar", "b", "feed", [ME], false],
    ["the member of the source of truth", "a", null, [ME], false],
  ] as const)("is answered in the space by %s: %s", async (_who, person, calendar, attendees, canRespond) => {
    const { world, eventId } = await foreignMeeting();
    if (calendar !== null) {
      world.b.fake.putEvent(calendar, meeting({ etag: '"copy"', organizer: boss, attendees: [...attendees] }));
      await kit.settle(world, [world.a, world.b]);
    }

    expect(await attendanceOf(world, world[person], eventId)).toMatchObject({
      canRespond,
      canInvite: false,
      canRemove: false,
    });
  });

  it("is answered by an invited member who is an observer of a meeting with guests", async () => {
    const { world, eventId } = await guestMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"copy"', organizer: boss, attendees: [ME] }));
    await kit.settle(world, [world.a, world.b]);
    await admin.query("UPDATE space_event_bindings SET role = 'observer' WHERE tenant_id = $1 AND user_id = $2", [
      world.space,
      world.b.userId,
    ]);

    expect(await attendanceOf(world, world.b, eventId)).toMatchObject({ canRespond: true });
  });

  it("is not answered by the source's member through a second copy that names them", async () => {
    const { world, eventId } = await guestMeeting();
    world.a.fake.putEvent("other", meeting({ etag: '"copy"', organizer: boss, attendees: [ME] }));
    await kit.settle(world, [world.a]);

    expect(await attendanceOf(world, world.a, eventId)).toMatchObject({ canRespond: false });
  });

  it("takes no version from another invited member's copy, however late its SEQUENCE", async () => {
    const { world, eventId } = await foreignMeeting();
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-2"', organizer: boss, attendees: [ME] }));
    await kit.settle(world, [world.a, world.b]);
    const before = (await kit.stored(eventId)).properties.timeFrom;

    world.b.fake.putEvent(
      "work",
      meeting({ etag: '"meeting-3"', sequence: 9, organizer: boss, attendees: [ME] }, { timeFrom: "16:00" }),
    );
    await kit.settle(world, [world.b]);

    expect((await kit.stored(eventId)).properties.timeFrom).toBe(before);
  });

  it("sends an invited member's answer to one day for that day alone", async () => {
    const world = await kit.newWorld();
    const weekly = { recurrenceRule: "FREQ=WEEKLY;BYDAY=TH" };
    const seriesId = await kit.attachRemote(world, world.a, meeting({}, weekly));
    const invited = { ...ME, status: "needsAction" };
    const asked = meeting({ etag: '"meeting-2"', organizer: boss, attendees: [invited] }, weekly);
    world.a.fake.putEvent("work", asked);
    await kit.settle(world, [world.a]);
    world.b.fake.putEvent("work", asked);
    await kit.settle(world, [world.a, world.b]);

    const answer = await kit.as(world, world.b, () =>
      createRespondToEventAttendanceRouteHandler(pool)({
        params: { id: `${seriesId}@2027-01-14` },
        body: { response: "accepted", onlyOccurrence: true },
        identity: { user: { id: world.b.userId } },
      }),
    );
    expect(answer.status).toBe(202);
    const replies = (await queuedJobs(admin)).filter((job) => job.task === CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY);
    expect(replies.map((job) => job.payload)).toMatchObject([{ userId: world.b.userId }]);
    for (const reply of replies) await runBoundEventReply(pool, reply.tenantId!, reply.payload, world.b.fake);

    const { rows } = await admin.query<{ item_id: string }>(
      "SELECT item_id FROM member_property_values WHERE tenant_id = $1 AND user_id = $2",
      [world.space, world.b.userId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.item_id).not.toBe(seriesId);
    expect((await kit.stored(rows[0]!.item_id)).properties.date).toBe("2027-01-14");
    const writes = world.b.fake.writes.filter(({ kind }) => kind !== "get");
    expect(writes).toMatchObject([{ kind: "respond" }]);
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
    await setCalendarAddresses(world, world.b, [boss.email]);

    await kit.edit(world, world.b, eventId, { timeFrom: "08:00" });

    expect(await kit.active(world, eventId)).toEqual(["a work observer", "b work sourceOfTruth"]);
    const read = await kit.as(world, world.a, () =>
      createEventAttendanceRouteHandler(pool)({ params: { id: eventId }, identity: { user: { id: world.a.userId } } }),
    );
    expect(read.body).toMatchObject({ canRespond: true });

    // The meeting gets another organizer: the calendar is no longer the organizer's.
    await kit.settle(world, [world.b]);
    world.b.fake.putEvent("work", meeting({ etag: '"meeting-9"', sequence: 6, organizer: GUEST, attendees: [ME] }));
    await kit.settle(world, [world.b]);
    await expect(kit.edit(world, world.b, eventId, { name: "Mine" })).rejects.toMatchObject({
      code: "calendar_event_locked",
    });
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
