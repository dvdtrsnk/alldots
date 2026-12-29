import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { takeOverEndedSource } from "../calendar/calendarBindingStore.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncProviderError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapterRegistry,
} from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import { withTransaction } from "../db/pool.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  activateMembership,
  endMembership,
  lockSpaceForMembershipChange,
  lockSpaceMemberships,
  setCalendarWriteThrough,
  setMembershipRole,
  type MembershipRole,
} from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { detachUsersFromSpaces } from "../tenancy/spaceMemberErasure.js";
import {
  changeSpaceMemberRole,
  leaveSpace,
  removeSpaceMember,
  transferSpaceOwnership,
} from "../tenancy/spaceMembers.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  runPassesUntilDecided,
  runQueuedPairingJobs,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction } from "../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// A space Event whose source-of-truth binding ends without a cancellation goes to another member's binding when one
// qualifies, then or later: every way the binding ends, who qualifies, the order of the candidates, what makes a binding
// qualify later, an ending that overlaps a pairing, and that the binding's sync, the write guard and the push follow the
// new source of truth, while a change still waiting for the old one reaches no other member's calendar. The trash of a
// space Event ends every member's binding with its push, so each gets their own meeting back, also when a pairing commits
// only after the Event ended; its restore pairs the meetings again.

const mocks = vi.hoisted((): { beforeNextIntent: (() => Promise<void>) | null } => ({ beforeNextIntent: null }));

// Lets a handover commit between a write's check and the recording of its push, which both read the source of truth.
vi.mock("../calendar/boundEventWriteGuard.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/boundEventWriteGuard.js")>();
  return {
    ...original,
    readActiveBinding: async (...args: Parameters<typeof original.readActiveBinding>) => {
      const before = mocks.beforeNextIntent;
      mocks.beforeNextIntent = null;
      await before?.();
      return original.readActiveBinding(...args);
    },
  };
});

const UID = "shared-lunch@provider.example";

interface Person {
  userId: string;
  tenantId: string;
  fake: FakeCalendarProvider;
  accountId: string;
}

interface World {
  owner: { userId: string };
  a: Person;
  b: Person;
  c: Person;
  space: string;
  spaceEventsDatabaseId: string;
}

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

const lunch = (remoteId: string, fields: Partial<Parameters<typeof remoteEvent>[1]> = {}, extra = {}) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", ...fields },
    { icalUid: UID, ...extra },
  );

async function newPerson(events: ReadonlyArray<ReturnType<typeof remoteEvent>> = []): Promise<Person> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  for (const event of events) fake.putEvent("work", event);
  return { userId: user.id, tenantId, fake, accountId: await syncAccountCalendars(pool, tenantId, user.id, fake) };
}

/** A space of an owner and three members, `a`, `b` and `c`, who are editors, each with a synced account. */
async function newWorld(roles: { b?: Exclude<MembershipRole, "owner">; c?: Exclude<MembershipRole, "owner"> } = {}) {
  const owner = await newPerson();
  const a = await newPerson([lunch("lunch")]);
  const b = await newPerson();
  const c = await newPerson();
  const space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, a.userId, "editor");
      await activateMembership(client, space, b.userId, roles.b ?? "editor");
      await activateMembership(client, space, c.userId, roles.c ?? "editor");
    }),
  );
  const world: World = { owner, a, b, c, space, spaceEventsDatabaseId: await databaseId(space, EVENTS_MODULE_ID) };
  return world;
}

const idRow = z.object({ id: z.uuid() });

const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);
const passUntilDecided = (person: Person) => runPassesUntilDecided(admin, pool, person);

/** `a` attaches its lunch, sharing its details by default, then each of `copies` syncs its copy of it, in that order. */
async function attachedLunch(
  world: World,
  copies: ReadonlyArray<{ person: Person; remoteId: string }>,
  privateDetails = false,
) {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'lunch'",
    [world.a.tenantId],
  );
  const attached = await bindSyncedEvent(pool, {
    userId: world.a.userId,
    eventId: idRow.parse(rows[0]).id,
    spaceId: world.space,
    projectId: null,
    privateDetails,
  });
  for (const { person, remoteId } of copies) {
    person.fake.putEvent("work", lunch(remoteId));
    await pass(person);
  }
  return attached.eventId;
}

const bindingRow = z.object({
  user_id: z.uuid().nullable(),
  role: z.string(),
  state: z.string(),
  writable: z.boolean(),
  private_details: z.boolean(),
});

/** Every binding of the Event in the order they were made, by member name. */
async function bindings(world: World, eventId: string) {
  const { rows } = await admin.query(
    `SELECT user_id, role, state, writable, private_details FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 ORDER BY created_at, id`,
    [world.space, eventId],
  );
  const names = new Map([
    [world.a.userId, "a"],
    [world.b.userId, "b"],
    [world.c.userId, "c"],
  ]);
  return z
    .array(bindingRow)
    .parse(rows)
    .map((row) => ({
      who: row.user_id === null ? "nobody" : (names.get(row.user_id) ?? "other"),
      role: row.role,
      state: row.state,
      writable: row.writable,
      privateDetails: row.private_details,
    }));
}

const itemRow = z.object({ deleted: z.boolean(), properties: z.record(z.string(), z.unknown()) });

async function spaceItem(world: World, itemId: string) {
  const { rows } = await admin.query(
    "SELECT deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND id = $2",
    [world.space, itemId],
  );
  return itemRow.parse(rows[0]);
}

const asSystem = <T>(fn: () => Promise<T>) => runAsSystem("test", fn);

const demote = (world: World, memberUserId: string) =>
  asSystem(() =>
    changeSpaceMemberRole(pool, {
      spaceId: world.space,
      actorUserId: world.owner.userId,
      memberUserId,
      role: "viewer",
    }),
  );

async function disconnectAccount(person: Person): Promise<void> {
  await runInTenant(person.tenantId, () =>
    removeMailbox(pool, person.accountId, { queueAffinity: createActionQueueAffinity() }),
  );
  await runInTenant(person.tenantId, () => handleCalendarAccountCleanupTask(pool, { accountItemId: person.accountId }));
}

/** Runs the jobs that an ending queued for the space, which choose the successors. */
const chooseSuccessors = (world: World) => runQueuedPairingJobs(admin, pool, world.space);

/** The ways member `a`'s source-of-truth binding ends without a cancellation. */
const ENDINGS: ReadonlyArray<{ what: string; end: (world: World) => Promise<void> }> = [
  { what: "a leaves the space", end: (world) => asSystem(() => leaveSpace(pool, world.space, world.a.userId)) },
  {
    what: "a is removed from the space",
    end: (world) =>
      asSystem(() =>
        removeSpaceMember(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          memberUserId: world.a.userId,
        }),
      ),
  },
  { what: "a becomes a viewer", end: (world) => demote(world, world.a.userId) },
  { what: "a's account is disconnected", end: (world) => disconnectAccount(world.a) },
  {
    what: "a's calendar is no longer listed by the provider",
    end: async (world) => {
      world.a.fake.removeCalendar("work");
      await pass(world.a);
    },
  },
  { what: "a's account is purged", end: (world) => asSystem(() => detachUsersFromSpaces(pool, [world.a.userId])) },
];

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("handing the source of truth over", () => {
  it.each(ENDINGS)(
    "makes the observer's binding the source of truth, whose details stay private, when $what",
    async ({ end }) => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);

      await end(world);
      await chooseSuccessors(world);

      const after = await bindings(world, eventId);
      expect(after.map(({ role, state }) => ({ role, state }))).toEqual([
        { role: "sourceOfTruth", state: "ended" },
        { role: "sourceOfTruth", state: "active" },
      ]);
      expect(after[1]?.who).toBe("b");
      expect(after[1]).toMatchObject({ writable: true, privateDetails: true });
      expect((await spaceItem(world, eventId)).properties.cancelled).toBeUndefined();
    },
  );

  it.each(ENDINGS)(
    "leaves the event without a source of truth when $what and no observer qualifies",
    async ({ end }) => {
      const world = await newWorld({ b: "viewer" });
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
      const before = await bindings(world, eventId);

      await end(world);
      await chooseSuccessors(world);

      const after = await bindings(world, eventId);
      expect(after.map(({ role, state }) => ({ role, state }))).toEqual([
        { role: "sourceOfTruth", state: "ended" },
        { role: "observer", state: "active" },
      ]);
      expect(after[1]).toEqual(before[1]);
      expect((await spaceItem(world, eventId)).properties.cancelled).toBeUndefined();
    },
  );

  it.each([
    { what: "the calendar is read-only", roles: {}, readOnly: true, attendee: false },
    { what: "the member is a viewer", roles: { b: "viewer" as const }, readOnly: false, attendee: false },
    { what: "the binding is an attendee binding", roles: {}, readOnly: false, attendee: true },
  ])("leaves the event without a source of truth when $what", async ({ roles, readOnly, attendee }) => {
    const world = await newWorld(roles);
    if (readOnly) {
      world.b.fake.updateCalendar("work", { readOnly: true });
      await pass(world.b);
    }
    const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
    world.b.fake.putEvent(
      "work",
      lunch("lunch-b", {}, attendee ? { organizer, attendees: [organizer], selfStatus: "needsAction" } : {}),
    );
    const eventId = await attachedLunch(world, []);
    await pass(world.b);
    const before = await bindings(world, eventId);
    expect(before[1]).toMatchObject({ who: "b", role: attendee ? "attendee" : "observer", state: "active" });

    await leave(world, world.a);

    expect(await bindings(world, eventId)).toEqual([{ ...before[0], state: "ended" }, before[1]]);
    expect((await spaceItem(world, eventId)).properties.cancelled).toBeUndefined();
  });

  it("chooses the oldest of two observers", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, [
      { person: world.c, remoteId: "lunch-c" },
      { person: world.b, remoteId: "lunch-b" },
    ]);

    await leave(world, world.a);

    expect((await bindings(world, eventId)).map(({ who, role, state }) => ({ who, role, state }))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "c", role: "sourceOfTruth", state: "active" },
      { who: "b", role: "observer", state: "active" },
    ]);
  });

  it("skips an older observer that does not qualify", async () => {
    const world = await newWorld({ c: "viewer" });
    const eventId = await attachedLunch(world, [
      { person: world.c, remoteId: "lunch-c" },
      { person: world.b, remoteId: "lunch-b" },
    ]);

    await leave(world, world.a);

    expect((await bindings(world, eventId)).map(({ who, role, state }) => ({ who, role, state }))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "c", role: "observer", state: "active" },
      { who: "b", role: "sourceOfTruth", state: "active" },
    ]);
  });

  it("follows the provider's read-only flag on the member's next pass, and the calendar is then not chosen", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
    expect((await bindings(world, eventId))[1]).toMatchObject({ who: "b", writable: true });

    world.b.fake.updateCalendar("work", { readOnly: true });
    expect((await bindings(world, eventId))[1]).toMatchObject({ writable: true });
    await pass(world.b);
    expect((await bindings(world, eventId))[1]).toMatchObject({ writable: false });

    await leave(world, world.a);
    expect(await bindings(world, eventId)).toMatchObject([
      { who: "a", state: "ended" },
      { who: "b", role: "observer", state: "active", writable: false },
    ]);

    world.b.fake.updateCalendar("work", { readOnly: false });
    await pass(world.b);
    expect((await bindings(world, eventId))[1]).toMatchObject({ role: "sourceOfTruth", writable: true });
  });
});

describe("after a handover", () => {
  async function handedOver() {
    const world = await newWorld();
    const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
    await leave(world, world.a);
    return { world, eventId };
  }

  const editAs = (
    world: World,
    eventId: string,
    userId: string,
    role: "owner" | "editor",
    patch: Record<string, unknown>,
  ) =>
    runInSpace(world.space, { userId, role }, () =>
      chokePoint.updateItem(
        { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch: patch },
        userId,
        userId,
        { writerKind: "user" },
      ),
    );

  const pushOf = (world: World, eventId: string) =>
    runInTenant(world.space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.b.fake.registry() }),
    );

  it("pushes the new source of truth's change of the time through its own account", async () => {
    const { world, eventId } = await handedOver();

    await editAs(world, eventId, world.b.userId, "editor", { date: "2026-12-11", timeFrom: "14:00", timeTo: "15:00" });

    expect(await pushOf(world, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.b.fake.event("work", "lunch-b").fields).toMatchObject({
      date: "2026-12-11",
      timeFrom: "14:00",
      timeTo: "15:00",
    });
    expect(world.b.fake.writes.filter((write) => write.kind === "put")).toHaveLength(1);
    expect(world.a.fake.writes.filter((write) => write.kind === "put")).toEqual([]);
  });

  it("lets another member change the event only while the new source of truth's switch is on", async () => {
    const { world, eventId } = await handedOver();
    const ownerEdit = () => editAs(world, eventId, world.owner.userId, "owner", { place: "Roof" });

    await expect(ownerEdit()).rejects.toMatchObject({ code: "calendar_binding_read_only" });

    await asSystem(() =>
      withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, world.b.userId, true)),
    );
    await ownerEdit();
    expect(await pushOf(world, eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(world.b.fake.event("work", "lunch-b").fields).toMatchObject({ place: "Roof" });
  });

  it("cancels the event when the provider deletes it from the new source of truth's calendar", async () => {
    const { world, eventId } = await handedOver();
    world.b.fake.deleteEvent("work", "lunch-b");

    await passUntilDecided(world.b);

    expect((await spaceItem(world, eventId)).properties.cancelled).toBe(true);
    expect((await bindings(world, eventId)).map(({ who, role, state }) => ({ who, role, state }))).toEqual([
      { who: "a", role: "sourceOfTruth", state: "ended" },
      { who: "b", role: "sourceOfTruth", state: "ended" },
    ]);
  });

  it("applies the new source of truth's own change of the event to the space Event", async () => {
    const { world, eventId } = await handedOver();
    world.b.fake.putEvent("work", lunch("lunch-b", { place: "Canteen" }, { sequence: 4, etag: '"lunch-b-2"' }));

    await pass(world.b);

    expect((await spaceItem(world, eventId)).properties).toMatchObject({ place: "Canteen" });
  });
});

const rolesOf = async (world: World, eventId: string) =>
  (await bindings(world, eventId)).map(({ who, role, state }) => ({ who, role, state }));

const A_ENDED = { who: "a", role: "sourceOfTruth", state: "ended" };
const B_SOURCE = { who: "b", role: "sourceOfTruth", state: "active" };
const B_OBSERVER = { who: "b", role: "observer", state: "active" };

async function leave(world: World, person: Person): Promise<void> {
  await asSystem(() => leaveSpace(pool, world.space, person.userId));
  await chooseSuccessors(world);
}

/** `b`'s provider gets its copy of the lunch, which its pass pairs. */
async function pairB(world: World): Promise<void> {
  world.b.fake.putEvent("work", lunch("lunch-b"));
  await pass(world.b);
}

const joinPairing = (world: World, person: Person) =>
  runInTenant(world.space, () => handleCalendarSpaceEventPairingTask(pool, { userId: person.userId }));

const setSpaceProperty = (eventId: string, patch: Record<string, unknown>) =>
  admin.query("UPDATE items SET properties = properties || $2::jsonb WHERE id = $1", [eventId, JSON.stringify(patch)]);

/** What makes `b`'s observer binding qualify after it was paired. */
const QUALIFYING: ReadonlyArray<{
  what: string;
  role: "editor" | "viewer";
  readOnly: boolean;
  qualify: (world: World) => Promise<void>;
}> = [
  {
    what: "b's read-only calendar becomes writable",
    role: "editor",
    readOnly: true,
    qualify: async (world) => {
      world.b.fake.updateCalendar("work", { readOnly: false });
      await pass(world.b);
    },
  },
  {
    what: "b, a viewer, becomes an editor",
    role: "viewer",
    readOnly: false,
    qualify: (world) =>
      asSystem(() =>
        changeSpaceMemberRole(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          memberUserId: world.b.userId,
          role: "editor",
        }),
      ),
  },
  {
    what: "b, a viewer, is handed the ownership",
    role: "viewer",
    readOnly: false,
    qualify: (world) =>
      asSystem(() =>
        transferSpaceOwnership(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          newOwnerUserId: world.b.userId,
        }),
      ),
  },
];

describe("taking the source of truth over later", () => {
  it("gives the source to a copy paired after it ended, whose details stay private, and pushes through it", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    await leave(world, world.a);

    await pairB(world);

    expect(await bindings(world, eventId)).toEqual([
      expect.objectContaining(A_ENDED),
      expect.objectContaining({ ...B_SOURCE, privateDetails: true }),
    ]);
    await asSystem(() =>
      withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, world.b.userId, true)),
    );
    await runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, () =>
      chokePoint.updateItem(
        { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch: { place: "Roof" } },
        world.owner.userId,
        world.owner.userId,
        { writerKind: "user" },
      ),
    );
    await runInTenant(world.space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.b.fake.registry() }),
    );
    expect(world.b.fake.event("work", "lunch-b").fields).toMatchObject({ place: "Roof" });
  });

  it.each([{ choice: false }, { choice: true }])(
    "gives the source back to the member whose source ended with their own choice of private details: $choice",
    async ({ choice }) => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [], choice);
      await demote(world, world.a.userId);
      world.a.fake.putEvent("work", lunch("lunch", {}, { sequence: 4, etag: '"lunch-2"' }));
      await pass(world.a);
      expect(await bindings(world, eventId)).toEqual([
        expect.objectContaining({ ...A_ENDED, privateDetails: choice }),
        expect.objectContaining({ who: "a", role: "observer", state: "active", privateDetails: true }),
      ]);

      await asSystem(() =>
        changeSpaceMemberRole(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          memberUserId: world.a.userId,
          role: "editor",
        }),
      );

      expect(await bindings(world, eventId)).toEqual([
        expect.objectContaining({ ...A_ENDED, privateDetails: choice }),
        expect.objectContaining({ who: "a", role: "sourceOfTruth", state: "active", privateDetails: choice }),
      ]);
    },
  );

  it.each(QUALIFYING)("gives an event without a source to b when $what", async ({ role, readOnly, qualify }) => {
    const world = await newWorld({ b: role });
    const eventId = await attachedLunch(world, []);
    world.b.fake.updateCalendar("work", { readOnly });
    await pairB(world);
    await leave(world, world.a);
    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_OBSERVER]);

    await qualify(world);

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_SOURCE]);
  });

  it.each(QUALIFYING)("leaves an active source in place when $what", async ({ role, readOnly, qualify }) => {
    const world = await newWorld({ b: role });
    const eventId = await attachedLunch(world, []);
    world.b.fake.updateCalendar("work", { readOnly });
    await pairB(world);

    await qualify(world);

    expect(await rolesOf(world, eventId)).toEqual([{ ...A_ENDED, state: "active" }, B_OBSERVER]);
  });

  it("keeps a role change whose takeover failed, and the member's next pass makes it", async () => {
    const world = await newWorld({ b: "viewer" });
    const eventId = await attachedLunch(world, []);
    await pairB(world);
    await leave(world, world.a);
    await admin.query(
      `CREATE FUNCTION fail_takeover() RETURNS trigger LANGUAGE plpgsql
         AS $$ BEGIN RAISE EXCEPTION 'takeover failed'; END $$`,
    );
    await admin.query(
      `CREATE TRIGGER fail_takeover BEFORE UPDATE ON space_event_bindings FOR EACH ROW
         WHEN (NEW.role = 'sourceOfTruth' AND OLD.role = 'observer') EXECUTE FUNCTION fail_takeover()`,
    );
    try {
      await asSystem(() =>
        changeSpaceMemberRole(pool, {
          spaceId: world.space,
          actorUserId: world.owner.userId,
          memberUserId: world.b.userId,
          role: "editor",
        }),
      );
    } finally {
      await admin.query("DROP TRIGGER fail_takeover ON space_event_bindings");
      await admin.query("DROP FUNCTION fail_takeover()");
    }
    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_OBSERVER]);

    await pass(world.b);

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_SOURCE]);
  });

  it.each([
    { what: "cancelled", change: (eventId: string) => setSpaceProperty(eventId, { cancelled: true }) },
    {
      what: "trashed",
      change: (eventId: string) => admin.query("UPDATE items SET deleted_at = now() WHERE id = $1", [eventId]),
    },
  ])("gives a $what event no source when an observer qualifies, and ends its binding", async ({ change }) => {
    const world = await newWorld({ b: "viewer" });
    const eventId = await attachedLunch(world, []);
    await pairB(world);
    await leave(world, world.a);
    await change(eventId);

    await asSystem(() =>
      changeSpaceMemberRole(pool, {
        spaceId: world.space,
        actorUserId: world.owner.userId,
        memberUserId: world.b.userId,
        role: "editor",
      }),
    );

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, { ...B_OBSERVER, state: "ended" }]);
  });

  it("gives a cancelled event no source from a pairing", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    await leave(world, world.a);
    await setSpaceProperty(eventId, { cancelled: true });

    await pairB(world);
    await joinPairing(world, world.b);

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED]);
  });

  it("gives a space event that was never attached no source from a pairing", async () => {
    const world = await newWorld();
    const event = await runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, () =>
      chokePoint.createItem({
        databaseId: world.spaceEventsDatabaseId,
        properties: { name: "Lunch", date: "2026-12-10", timeFrom: "12:00" },
      }),
    );
    // Only a sync or an attach writes a UID.
    await setSpaceProperty(event.id, { icalUid: UID });

    await pairB(world);
    await joinPairing(world, world.b);

    expect(await rolesOf(world, event.id)).toEqual([B_OBSERVER]);
  });
});

describe("an ending and a takeover that overlap", () => {
  it("ends the source a takeover was making of a member who becomes a viewer meanwhile", async () => {
    const world = await newWorld({ b: "viewer" });
    const eventId = await attachedLunch(world, []);
    await pairB(world);
    await leave(world, world.a);
    // An editor whose takeover has not run yet.
    await asSystem(() =>
      withTransaction(pool, (client) => setMembershipRole(client, world.space, world.b.userId, "editor")),
    );
    const takeover = await holdTransaction(
      (fn) => runInTenant(world.space, fn),
      pool,
      (client) => takeOverEndedSource(client, world.space, eventId),
    );

    const demoting = demote(world, world.b.userId);
    try {
      // `b` holds only an observer binding in what is committed, and the role change still waits.
      await waitForBackendBlockedBy(admin, takeover.pid);
    } finally {
      takeover.release();
    }
    await takeover.done;
    await demoting;

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, { ...B_SOURCE, state: "ended" }]);
  });
});

describe("an ending and a pairing that overlap", () => {
  it("leaves b the source when its pairing commits while the ending of a's source is open", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    const ending = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      pool,
      async (client) => {
        await lockSpaceForMembershipChange(client, world.space);
        await lockSpaceMemberships(client, world.space, [world.a.userId]);
        await endMembership(client, world.space, world.a.userId, "left");
      },
    );

    const pairing = pairB(world);
    let pairedWhileEnding: unknown;
    try {
      // The pairing committed; what follows it waits for the ending.
      await waitForBackendBlockedBy(admin, ending.pid);
      pairedWhileEnding = (await rolesOf(world, eventId))[1];
    } finally {
      ending.release();
    }
    await ending.done;
    await pairing;
    await chooseSuccessors(world);

    expect(pairedWhileEnding).toEqual(B_OBSERVER);
    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_SOURCE]);
  });

  it("leaves b the source when a's source ends while b's pairing is open", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    // Stops the pairing after its binding was inserted, before its transaction commits.
    const states = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      admin,
      (client) => client.query("LOCK TABLE bound_event_remote_state IN EXCLUSIVE MODE"),
    );

    const pairing = pairB(world);
    try {
      await waitForBackendBlockedBy(admin, states.pid);
      await leave(world, world.a);
      expect(await rolesOf(world, eventId)).toEqual([A_ENDED]);
    } finally {
      states.release();
    }
    await states.done;
    await pairing;

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_SOURCE]);
  });
});

const PROVIDER_DOWN = () => new CalendarSyncProviderError("providerUnavailable");

/** The Event's queued push as the worker runs it in the space, against the provider given. */
const push = (world: World, eventId: string, adapters: CalendarSyncAdapterRegistry) =>
  runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters }));

const change = (world: World, eventId: string, userId: string, propertiesPatch: Record<string, unknown>) =>
  runInSpace(world.space, { userId, role: "editor" }, () =>
    chokePoint.updateItem(
      { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch },
      userId,
      userId,
      { writerKind: "user" },
    ),
  );

const trash = (world: World, eventId: string, userId: string) =>
  runInSpace(world.space, { userId, role: "editor" }, () =>
    chokePoint.softDeleteItem(world.spaceEventsDatabaseId, eventId, userId, { writerKind: "user" }),
  );

const restore = (world: World, eventId: string, userId: string) =>
  runInSpace(world.space, { userId, role: "editor" }, () =>
    chokePoint.restoreItem(world.spaceEventsDatabaseId, eventId, userId, { writerKind: "user" }),
  );

const statusRow = z.object({ status: z.string() });

async function pushStatus(eventId: string): Promise<string | null> {
  const { rows } = await admin.query("SELECT status FROM bound_event_push_state WHERE event_item_id = $1", [eventId]);
  return rows[0] === undefined ? null : statusRow.parse(rows[0]).status;
}

const statesOf = async (world: World, eventId: string) => (await rolesOf(world, eventId)).map(({ state }) => state);

const personalRow = z.object({ remote_id: z.string(), series: z.string().nullable() });

/** The live Events of the person's own tenant that stand for a remote event, by remote id. */
async function personalEvents(person: Person) {
  const { rows } = await admin.query(
    `SELECT s.remote_id, i.properties->>'seriesId' AS series FROM items i
       JOIN event_remote_state s ON s.event_item_id = i.id
      WHERE i.tenant_id = $1 AND i.deleted_at IS NULL ORDER BY s.remote_id`,
    [person.tenantId],
  );
  return z.array(personalRow).parse(rows);
}

const remoteIds = (events: ReadonlyArray<{ remote_id: string }>) => events.map((event) => event.remote_id);
const countRow = z.object({ n: z.number() });

async function boundStates(person: Person): Promise<number> {
  const { rows } = await admin.query("SELECT count(*)::int AS n FROM bound_event_remote_state WHERE tenant_id = $1", [
    person.tenantId,
  ]);
  return countRow.parse(rows[0]).n;
}

const providerIds = (person: Person) => person.fake.events("work").map((event) => event.remoteId);

const PENDING = [
  {
    what: "trash",
    act: (world: World, eventId: string) => trash(world, eventId, world.a.userId),
    spaceStates: ["ended", "ended"],
  },
  {
    what: "change of the time and place",
    act: (world: World, eventId: string) =>
      change(world, eventId, world.a.userId, { timeFrom: "03:00", timeTo: "04:00", place: "Written by A" }),
    spaceStates: ["ended", "active"],
  },
];

describe("a change still waiting for its push when the source of truth is handed over", () => {
  describe.each(PENDING)("a pending $what", ({ act, spaceStates }) => {
    it.each(ENDINGS)("never reaches the new source's calendar when $what", async ({ end }) => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
      const before = world.b.fake.event("work", "lunch-b");
      await act(world, eventId);
      world.a.fake.failNextWrite = PROVIDER_DOWN();
      await expect(push(world, eventId, world.a.fake.registry())).rejects.toBeInstanceOf(CalendarSyncProviderError);
      expect(await pushStatus(eventId)).toBe("pending");

      await end(world);
      await chooseSuccessors(world);
      expect((await rolesOf(world, eventId))[1]).toEqual(B_SOURCE);

      expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "nothing" });

      expect(world.b.fake.writes).toEqual([]);
      expect(world.b.fake.event("work", "lunch-b")).toEqual(before);
      expect(await pushStatus(eventId)).toBe("sent");
      expect(await statesOf(world, eventId)).toEqual(spaceStates);
    });

    it("never reaches it when a leaves before the queued job ran at all", async () => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
      const before = world.b.fake.event("work", "lunch-b");
      await act(world, eventId);
      await leave(world, world.a);

      expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "nothing" });

      expect(world.b.fake.writes).toEqual([]);
      expect(world.b.fake.event("work", "lunch-b")).toEqual(before);
      expect(await pushStatus(eventId)).toBe("sent");
    });

    it("never reaches it when the account goes between the check of the write and its recording", async () => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
      const before = world.b.fake.event("work", "lunch-b");
      mocks.beforeNextIntent = () => runDetachedAsSystem("test", () => disconnectAccount(world.a));
      await act(world, eventId);
      expect(mocks.beforeNextIntent).toBeNull();

      expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "nothing" });

      expect(world.b.fake.writes).toEqual([]);
      expect(world.b.fake.event("work", "lunch-b")).toEqual(before);
      expect(await statesOf(world, eventId)).toEqual(spaceStates);
    });

    it("reaches a's calendar on the retry when nothing was handed over", async () => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
      await act(world, eventId);
      world.a.fake.failNextWrite = PROVIDER_DOWN();
      await expect(push(world, eventId, world.a.fake.registry())).rejects.toBeInstanceOf(CalendarSyncProviderError);

      expect(await push(world, eventId, world.a.fake.registry())).toMatchObject({ kind: "sent" });

      expect(world.a.fake.writes).toHaveLength(1);
      expect(world.b.fake.writes).toEqual([]);
      expect(await pushStatus(eventId)).toBe("sent");
    });
  });

  it("goes with the new source's own later change, which carries the event as the space has it", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);
    await change(world, eventId, world.a.userId, { place: "Written by A" });
    await leave(world, world.a);

    await change(world, eventId, world.b.userId, { name: "Late lunch" });

    expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "sent", operation: "update" });
    expect(world.b.fake.event("work", "lunch-b").fields).toMatchObject({ name: "Late lunch", place: "Written by A" });
  });
});

const organizer = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
const invitation = { organizer, attendees: [organizer], selfStatus: "accepted" };

/** `a` attached the lunch and `b`'s own copy, an invitation for an `attendee`, is paired to it. */
async function pairedLunch(role: "editor" | "viewer", binding: "observer" | "attendee") {
  const world = await newWorld({ b: role });
  const eventId = await attachedLunch(world, []);
  world.b.fake.putEvent("work", lunch("lunch-b", {}, binding === "attendee" ? invitation : {}));
  await pass(world.b);
  expect((await rolesOf(world, eventId))[1]).toEqual({ who: "b", role: binding, state: "active" });
  expect(await personalEvents(world.b)).toEqual([]);
  return { world, eventId };
}

/** `b`'s next pass, for which the provider reports no change, brings the meeting back, and a later one leaves it. */
async function expectBackAtB(world: World) {
  for (let passes = 0; passes < 2; passes += 1) {
    await pass(world.b);
    expect(await personalEvents(world.b)).toEqual([{ remote_id: "lunch-b", series: null }]);
  }
  expect(world.b.fake.writes).toEqual([]);
  expect(providerIds(world.b)).toEqual(["lunch-b"]);
}

/** `a`'s provider with a `deleteEvent` of its own. */
function deletingWith(person: Person, deleteEvent: () => Promise<void>): CalendarSyncAdapterRegistry {
  return { imap: () => ({ ...person.fake.adapter(), deleteEvent }) };
}

describe("trashing a bound event", () => {
  it.each([
    { role: "editor" as const, binding: "observer" as const },
    { role: "editor" as const, binding: "attendee" as const },
    { role: "viewer" as const, binding: "observer" as const },
    { role: "viewer" as const, binding: "attendee" as const },
  ])("gives b ($role, $binding) their own meeting back", async ({ role, binding }) => {
    const { world, eventId } = await pairedLunch(role, binding);

    await trash(world, eventId, world.a.userId);
    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
    expect(await push(world, eventId, world.a.fake.registry())).toEqual({ kind: "sent", operation: "delete" });

    expect(providerIds(world.a)).toEqual([]);
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    await expectBackAtB(world);
  });

  it("gives b theirs back when the event has no source of truth", async () => {
    const { world, eventId } = await pairedLunch("viewer", "observer");
    await leave(world, world.a);

    await trash(world, eventId, world.owner.userId);
    expect(await pushStatus(eventId)).toBe("pending");
    expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "nothing" });

    expect(await pushStatus(eventId)).toBe("sent");
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    await expectBackAtB(world);
  });

  it("records no push for an event no member's calendar follows any more", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    await leave(world, world.a);

    await trash(world, eventId, world.owner.userId);

    expect(await pushStatus(eventId)).toBeNull();
  });

  it.each([
    { what: "keeps failing", attempts: 5, error: PROVIDER_DOWN, status: "failed" },
    {
      what: "cannot make the deletion",
      attempts: 1,
      error: () => new CalendarSyncWriteUnsupportedError("refused"),
      status: "failed",
    },
    {
      what: "refuses the deletion for a newer version twice",
      attempts: 1,
      error: () => new CalendarSyncEventConflictError(),
      status: "conflict",
    },
  ])("gives both members theirs back when a's provider $what", async ({ attempts, error, status }) => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await trash(world, eventId, world.a.userId);
    const adapters = deletingWith(world.a, () => Promise.reject(error()));

    for (let attempt = 1; attempt < attempts; attempt += 1) {
      await expect(push(world, eventId, adapters)).rejects.toBeInstanceOf(CalendarSyncProviderError);
      expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
    }
    expect(await push(world, eventId, adapters)).toMatchObject({ kind: status });

    expect(await pushStatus(eventId)).toBe(status);
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    await expectBackAtB(world);
    await pass(world.a);
    expect(remoteIds(await personalEvents(world.a))).toEqual(["lunch"]);
  });

  it("ends the bindings on the retry of a job that failed after a's state was deleted", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await trash(world, eventId, world.a.userId);
    await admin.query(
      `CREATE FUNCTION fail_settle() RETURNS trigger LANGUAGE plpgsql
         AS $$ BEGIN RAISE EXCEPTION 'settle failed'; END $$`,
    );
    await admin.query(
      `CREATE TRIGGER fail_settle BEFORE UPDATE ON bound_event_push_state FOR EACH ROW
         WHEN (NEW.status = 'sent') EXECUTE FUNCTION fail_settle()`,
    );
    try {
      await expect(push(world, eventId, world.a.fake.registry())).rejects.toThrow("settle failed");
    } finally {
      await admin.query("DROP TRIGGER fail_settle ON bound_event_push_state");
      await admin.query("DROP FUNCTION fail_settle()");
    }
    const left = await admin.query("SELECT 1 FROM bound_event_remote_state WHERE tenant_id = $1", [world.a.tenantId]);
    expect(left.rowCount).toBe(0);
    expect(await pushStatus(eventId)).toBe("pending");
    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);

    expect(await push(world, eventId, world.a.fake.registry())).toEqual({ kind: "nothing" });

    expect(await pushStatus(eventId)).toBe("sent");
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    await expectBackAtB(world);
  });

  it("gives every copy back when the source's member leaves while the push settles", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await trash(world, eventId, world.a.userId);
    const leaving = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      pool,
      async (client) => {
        await lockSpaceForMembershipChange(client, world.space);
        await lockSpaceMemberships(client, world.space, [world.a.userId]);
        await endMembership(client, world.space, world.a.userId, "left");
      },
    );

    const pushing = push(world, eventId, world.a.fake.registry());
    try {
      await waitForBackendBlockedBy(admin, leaving.pid);
    } finally {
      leaving.release();
    }
    await leaving.done;
    await chooseSuccessors(world);

    expect(await pushing).toEqual({ kind: "sent", operation: "delete" });
    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, { ...B_OBSERVER, state: "ended" }]);
    await expectBackAtB(world);
  });

  it("holds no other binding while it waits for the source's row, which a handover locks first", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    // The observer's row comes first in id order; only a chosen id makes that certain.
    const observerId = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
    await admin.query("UPDATE space_event_bindings SET id = $1 WHERE event_id = $2 AND role = 'observer'", [
      observerId,
      eventId,
    ]);
    await trash(world, eventId, world.a.userId);
    const handover = await holdTransaction(
      (fn) => runAsSystem("test", fn),
      pool,
      (client) =>
        client.query("SELECT id FROM space_event_bindings WHERE event_id = $1 AND role = 'sourceOfTruth' FOR UPDATE", [
          eventId,
        ]),
    );

    const pushing = push(world, eventId, world.a.fake.registry());
    try {
      await waitForBackendBlockedBy(admin, handover.pid);
      const free = await admin.query("SELECT id FROM space_event_bindings WHERE id = $1 FOR UPDATE NOWAIT", [
        observerId,
      ]);
      expect(free.rowCount).toBe(1);
    } finally {
      handover.release();
    }
    await handover.done;

    expect(await pushing).toEqual({ kind: "sent", operation: "delete" });
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
  });

  it("ends no binding of an event restored before its push ran", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await trash(world, eventId, world.a.userId);
    await restore(world, eventId, world.a.userId);

    await push(world, eventId, world.a.fake.registry());

    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
    expect(providerIds(world.a)).toEqual(["lunch"]);
  });

  it("ends no binding of an event without a source restored before its push ran", async () => {
    const { world, eventId } = await pairedLunch("viewer", "observer");
    await leave(world, world.a);
    await trash(world, eventId, world.owner.userId);
    await restore(world, eventId, world.owner.userId);

    expect(await push(world, eventId, world.b.fake.registry())).toEqual({ kind: "nothing" });

    expect(await statesOf(world, eventId)).toEqual(["ended", "active"]);
  });

  it("waits for a restore that has not committed and then ends no binding", async () => {
    const { world, eventId } = await pairedLunch("viewer", "observer");
    await leave(world, world.a);
    await trash(world, eventId, world.owner.userId);
    // The Event has no source, so its restore records no newer change that would supersede the push.
    const restoring = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, fn),
      pool,
      (client) =>
        restoreItemWithClient(client, world.spaceEventsDatabaseId, eventId, createActionQueueAffinity(), undefined, {
          writerKind: "user",
        }),
    );

    const pushing = push(world, eventId, world.b.fake.registry());
    try {
      await waitForBackendBlockedBy(admin, restoring.pid);
    } finally {
      restoring.release();
    }
    await restoring.done;

    expect(await pushing).toEqual({ kind: "nothing" });
    expect(await pushStatus(eventId)).toBe("sent");
    expect(await statesOf(world, eventId)).toEqual(["ended", "active"]);
  });

  it("ends no binding while the push waits, through the member's passes and a restore", async () => {
    const { world, eventId } = await pairedLunch("viewer", "observer");
    await leave(world, world.a);
    await trash(world, eventId, world.owner.userId);
    expect(await pushStatus(eventId)).toBe("pending");
    await pass(world.b);
    expect(await statesOf(world, eventId)).toEqual(["ended", "active"]);

    await restore(world, eventId, world.owner.userId);
    await pass(world.b);

    expect(await statesOf(world, eventId)).toEqual(["ended", "active"]);
    expect(await personalEvents(world.b)).toEqual([]);
  });

  it("ends no binding of an event restored while its push runs", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await trash(world, eventId, world.a.userId);

    const result = await push(
      world,
      eventId,
      deletingWith(world.a, async () => {
        await runDetachedAsSystem("test", () => restore(world, eventId, world.a.userId));
      }),
    );

    expect(result).toEqual({ kind: "superseded" });
    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
  });
});

describe("trashing a bound series", () => {
  const WEEKLY_UID = "shared-weekly@provider.example";
  const weekly = (id: string) => [
    remoteEvent(
      id,
      {
        name: "Weekly",
        date: "2026-12-02",
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "Europe/Prague",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      },
      { icalUid: WEEKLY_UID },
    ),
    remoteEvent(
      `${id}-moved`,
      {
        name: "Weekly (moved)",
        date: "2026-12-10",
        timeFrom: "10:00",
        timeTo: "10:30",
        timeZone: "Europe/Prague",
        recurrenceId: "2026-12-09T09:00",
      },
      { seriesRemoteId: id, icalUid: WEEKLY_UID },
    ),
  ];

  /** `a` attached the series with its moved occurrence, and `b`'s copy of both is paired. */
  async function pairedSeries() {
    const world = await newWorld();
    for (const event of weekly("weekly")) world.a.fake.putEvent("work", event);
    await pass(world.a);
    const { rows } = await admin.query(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'weekly'",
      [world.a.tenantId],
    );
    const { eventId } = await bindSyncedEvent(pool, {
      userId: world.a.userId,
      eventId: idRow.parse(rows[0]).id,
      spaceId: world.space,
      projectId: null,
      privateDetails: false,
    });
    for (const event of weekly("weekly-b")) world.b.fake.putEvent("work", event);
    await pass(world.b);
    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
    expect(await personalEvents(world.b)).toEqual([]);
    const occurrences = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2 AND deleted_at IS NULL",
      [world.space, eventId],
    );
    expect(occurrences.rows).toHaveLength(1);
    return { world, eventId, occurrenceId: idRow.parse(occurrences.rows[0]).id };
  }

  it("gives b's series back with its exception", async () => {
    const { world, eventId } = await pairedSeries();
    await trash(world, eventId, world.a.userId);
    await push(world, eventId, world.a.fake.registry());

    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    await pass(world.b);
    const events = await personalEvents(world.b);
    expect(remoteIds(events)).toEqual(["weekly-b", "weekly-b-moved"]);
    expect(events.map((event) => event.series === null)).toEqual([true, false]);
    expect(world.b.fake.writes).toEqual([]);
  });

  it("ends no binding when only one occurrence is trashed", async () => {
    const { world, eventId, occurrenceId } = await pairedSeries();
    await trash(world, occurrenceId, world.a.userId);
    expect(await push(world, occurrenceId, world.a.fake.registry())).toEqual({ kind: "sent", operation: "delete" });

    expect(providerIds(world.a)).not.toContain("weekly-moved");
    expect(await pushStatus(occurrenceId)).toBe("sent");
    expect(await statesOf(world, eventId)).toEqual(["active", "active"]);
    await pass(world.b);
    expect(await personalEvents(world.b)).toEqual([]);
  });

  it("queues a pairing for the restore of the series, not for that of one occurrence", async () => {
    const { world, eventId, occurrenceId } = await pairedSeries();
    await runQueuedPairingJobs(admin, pool, world.space);
    await trash(world, occurrenceId, world.a.userId);
    await restore(world, occurrenceId, world.a.userId);
    expect((await spaceItem(world, occurrenceId)).deleted).toBe(false);
    expect(await runQueuedPairingJobs(admin, pool, world.space)).toBe(0);

    await trash(world, eventId, world.a.userId);
    await restore(world, eventId, world.a.userId);

    expect(await runQueuedPairingJobs(admin, pool, world.space)).toBe(1);
  });
});

/** The ways the attached Event ends for everyone. */
const EVENT_ENDINGS: ReadonlyArray<{
  what: string;
  /** Runs before the pairing that `endEvent` meets. */
  prepare: (world: World) => Promise<void>;
  endEvent: (world: World, eventId: string) => Promise<void>;
}> = [
  {
    what: "is cancelled by its source's sync",
    prepare: async (world) => {
      world.a.fake.deleteEvent("work", "lunch");
      for (let passes = 0; passes < 2; passes += 1) await pass(world.a);
    },
    endEvent: (world) => pass(world.a),
  },
  {
    what: "is trashed and its push settled",
    prepare: () => Promise.resolve(),
    endEvent: async (world, eventId) => {
      await trash(world, eventId, world.a.userId);
      expect(await push(world, eventId, world.a.fake.registry())).toEqual({ kind: "sent", operation: "delete" });
    },
  },
];

describe("an event that ends while b's copy is being paired", () => {
  /**
   * Runs `pairing` up to the transaction that pairs, which it has planned, then `meanwhile`, then the rest of it with
   * `alongside`.
   */
  async function whilePairing(
    world: World,
    pairing: () => Promise<void>,
    meanwhile: () => Promise<void>,
    alongside = () => Promise.resolve(),
  ) {
    const calendarsDatabaseId = await databaseId(world.b.tenantId, CALENDARS_MODULE_ID);
    const calendars = await holdTransaction(
      (fn) => runInTenant(world.b.tenantId, fn),
      pool,
      (client) => client.query("SELECT id FROM items WHERE database_id = $1 FOR UPDATE", [calendarsDatabaseId]),
    );
    const running = pairing();
    try {
      await waitForBackendBlockedBy(admin, calendars.pid);
      await meanwhile();
    } finally {
      calendars.release();
    }
    await calendars.done;
    await alongside();
    await running;
  }

  const PAIRINGS = [
    {
      by: "the pairing job",
      synced: true,
      pair: (world: World) => joinPairing(world, world.b),
    },
    { by: "b's own pass", synced: false, pair: (world: World) => pass(world.b) },
  ];

  it.each(PAIRINGS.flatMap((pairing) => EVENT_ENDINGS.map((ending) => ({ ...pairing, ...ending }))))(
    "keeps no binding that $by makes when it $what, and b's next pass brings the copy back",
    async ({ synced, pair, prepare, endEvent }) => {
      const world = await newWorld();
      world.b.fake.putEvent("work", lunch("lunch-b"));
      if (synced) await pass(world.b);
      const eventId = await attachedLunch(world, []);
      await prepare(world);

      await whilePairing(
        world,
        () => pair(world),
        () => endEvent(world, eventId),
      );

      expect(await rolesOf(world, eventId)).toEqual([A_ENDED, { ...B_OBSERVER, state: "ended" }]);
      await expectBackAtB(world);
      expect(await boundStates(world.b)).toBe(0);
    },
  );

  it("keeps the binding when a restore of the trashed event commits while the takeover looks at it", async () => {
    const world = await newWorld();
    world.b.fake.putEvent("work", lunch("lunch-b"));
    await pass(world.b);
    const eventId = await attachedLunch(world, []);
    let restoring: Awaited<ReturnType<typeof holdTransaction>> | null = null;

    await whilePairing(
      world,
      () => joinPairing(world, world.b),
      async () => {
        await trash(world, eventId, world.a.userId);
        await push(world, eventId, world.a.fake.registry());
        restoring = await holdTransaction(
          (fn) => runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, fn),
          pool,
          (client) =>
            restoreItemWithClient(
              client,
              world.spaceEventsDatabaseId,
              eventId,
              createActionQueueAffinity(),
              undefined,
              {
                writerKind: "user",
              },
            ),
        );
      },
      async () => {
        if (restoring === null) throw new Error("The restore did not start");
        try {
          await waitForBackendBlockedBy(admin, restoring.pid);
        } finally {
          restoring.release();
        }
        await restoring.done;
      },
    );

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_SOURCE]);
    expect(await personalEvents(world.b)).toEqual([]);
  });

  it("keeps no binding that b's own pass makes while a trash that found none is not committed", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, []);
    await leave(world, world.a);
    world.b.fake.updateCalendar("work", { readOnly: true });
    world.b.fake.putEvent("work", lunch("lunch-b"));
    const trashing = await holdTransaction(
      (fn) => runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, fn),
      pool,
      (client) =>
        itemDeleteWithClient(client, world.spaceEventsDatabaseId, eventId, {
          queueAffinity: createActionQueueAffinity(),
          actingUserId: world.owner.userId,
          writer: { writerKind: "user" },
        }),
    );

    const passing = pass(world.b);
    try {
      await waitForBackendBlockedBy(admin, trashing.pid);
      expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_OBSERVER]);
    } finally {
      trashing.release();
    }
    await trashing.done;
    await passing;

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, { ...B_OBSERVER, state: "ended" }]);
    await expectBackAtB(world);
    expect(await boundStates(world.b)).toBe(0);
  });
});

describe("restoring an event whose trash was settled", () => {
  const pairings = (world: World) => runQueuedPairingJobs(admin, pool, world.space);

  /** `a`'s attached lunch, paired with `b`'s copy, trashed by `a` and settled; the pairings queued so far are gone. */
  async function settledTrash() {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await pairings(world);
    await trash(world, eventId, world.a.userId);
    await push(world, eventId, world.a.fake.registry());
    expect(await statesOf(world, eventId)).toEqual(["ended", "ended"]);
    expect(await pairings(world)).toBe(0);
    return { world, eventId };
  }

  async function expectSourceAtB(world: World, eventId: string): Promise<void> {
    expect((await rolesOf(world, eventId)).filter(({ state }) => state === "active")).toEqual([B_SOURCE]);
    expect(await personalEvents(world.b)).toEqual([]);
    expect(await boundStates(world.b)).toBe(1);
    expect(world.b.fake.writes).toEqual([]);
    expect(world.a.fake.writes.map((write) => write.kind)).toEqual(["delete"]);
  }

  it("pairs the copy b got back, whose binding becomes the source", async () => {
    const { world, eventId } = await settledTrash();
    await expectBackAtB(world);

    await restore(world, eventId, world.owner.userId);
    expect(await pairings(world)).toBe(1);

    await expectSourceAtB(world, eventId);
    await pass(world.b);
    await joinPairing(world, world.b);
    await expectSourceAtB(world, eventId);
  });

  it.each([
    { order: "before the pairing job", steps: [(world: World) => pass(world.b), pairings] },
    { order: "after the pairing job", steps: [pairings, (world: World) => pass(world.b)] },
  ])("pairs the copy of a pass that runs only after the restore, $order", async ({ steps }) => {
    const { world, eventId } = await settledTrash();

    await restore(world, eventId, world.owner.userId);
    for (const step of steps) await step(world);

    await expectSourceAtB(world, eventId);
  });

  it("pairs the former source's own copy too, when its provider kept the event", async () => {
    const { world, eventId } = await pairedLunch("editor", "observer");
    await pairings(world);
    await trash(world, eventId, world.a.userId);
    await push(
      world,
      eventId,
      deletingWith(world.a, () => Promise.reject(new CalendarSyncWriteUnsupportedError("refused"))),
    );
    for (const person of [world.a, world.b]) await pass(person);
    expect(remoteIds(await personalEvents(world.a))).toEqual(["lunch"]);

    await restore(world, eventId, world.owner.userId);
    expect(await pairings(world)).toBe(1);

    const active = (await rolesOf(world, eventId)).filter(({ state }) => state === "active");
    expect(active.map(({ who }) => who).sort()).toEqual(["a", "b"]);
    expect(active.map(({ role }) => role).sort()).toEqual(["observer", "sourceOfTruth"]);
    for (const person of [world.a, world.b]) {
      expect(await personalEvents(person)).toEqual([]);
      expect(person.fake.writes).toEqual([]);
    }
  });

  it("queues nothing for an event that was never attached", async () => {
    const world = await newWorld();
    const { id } = await runInSpace(world.space, { userId: world.owner.userId, role: "owner" }, () =>
      chokePoint.createItem({
        databaseId: world.spaceEventsDatabaseId,
        properties: { name: "Dinner", date: "2026-12-10" },
      }),
    );
    await trash(world, id, world.a.userId);

    await restore(world, id, world.a.userId);

    expect((await spaceItem(world, id)).deleted).toBe(false);
    expect(await pairings(world)).toBe(0);
  });
});
