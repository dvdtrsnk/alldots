import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { takeOverEndedSource } from "../calendar/calendarBindingStore.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { handleCalendarAccountCleanupTask } from "../calendar/sync/calendarAccountCleanupJob.js";
import { handleCalendarSpaceEventPairingTask } from "../calendar/sync/spaceEventPairingJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { removeMailbox } from "../mail/mailboxRemoval.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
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
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import { holdTransaction } from "../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A space Event whose source-of-truth binding ends without a cancellation goes to another member's binding when one
// qualifies, then or later: every way the binding ends, who qualifies, the order of the candidates, what makes a binding
// qualify later, an ending that overlaps a pairing, and that the binding's sync, the write guard and the push follow the
// new source of truth.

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
  const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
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

/** `a` attaches its lunch with private details, then each of `copies` syncs its copy of it, in that order. */
async function attachedLunch(world: World, copies: ReadonlyArray<{ person: Person; remoteId: string }>) {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = 'lunch'",
    [world.a.tenantId],
  );
  const attached = await attachEventToSpace(pool, {
    userId: world.a.userId,
    eventId: idRow.parse(rows[0]).id,
    spaceId: world.space,
    projectId: null,
    privateDetails: true,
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
    "makes the observer's binding the source of truth, with the private details, when $what",
    async ({ end }) => {
      const world = await newWorld();
      const eventId = await attachedLunch(world, [{ person: world.b, remoteId: "lunch-b" }]);

      await end(world);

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

    await asSystem(() => leaveSpace(pool, world.space, world.a.userId));

    expect(await bindings(world, eventId)).toEqual([{ ...before[0], state: "ended" }, before[1]]);
    expect((await spaceItem(world, eventId)).properties.cancelled).toBeUndefined();
  });

  it("chooses the oldest of two observers", async () => {
    const world = await newWorld();
    const eventId = await attachedLunch(world, [
      { person: world.c, remoteId: "lunch-c" },
      { person: world.b, remoteId: "lunch-b" },
    ]);

    await asSystem(() => leaveSpace(pool, world.space, world.a.userId));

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

    await asSystem(() => leaveSpace(pool, world.space, world.a.userId));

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

    await asSystem(() => leaveSpace(pool, world.space, world.a.userId));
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
    await asSystem(() => leaveSpace(pool, world.space, world.a.userId));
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

    await pass(world.b);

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

const leave = (world: World, person: Person) => asSystem(() => leaveSpace(pool, world.space, person.userId));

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
  it("gives the source to a copy paired after it ended, with its private details, and pushes through it", async () => {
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
  ])("gives a $what event no source when an observer qualifies", async ({ change }) => {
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

    expect(await rolesOf(world, eventId)).toEqual([A_ENDED, B_OBSERVER]);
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
