import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { endMemberSpaceEventBindings } from "../calendar/calendarBindingStore.js";
import {
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  type CalendarSyncProviderErrorCode,
} from "../calendar/sync/adapter.js";
import { handleCalendarBoundEventReplyTask } from "../calendar/sync/boundEventReplyJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { SYSTEM_WRITER } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setTestTenantStatus,
} from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// An attendee member's `response` on a space Event goes to their own account's provider, for a series and for one
// occurrence; a member without an attendee binding, and a system writer's write, send nothing.

const UID = "shared-lunch@provider.example";
const WEEKLY_UID = "shared-weekly@provider.example";
const ORGANIZER = { email: "boss@example.test", name: "Boss", role: "CHAIR", status: "ACCEPTED" };
const INVITED = { organizer: ORGANIZER, attendees: [ORGANIZER], selfStatus: "needsAction" };

interface Person {
  userId: string;
  tenantId: string;
  fake: FakeCalendarProvider;
  accountId: string;
}

interface World {
  a: Person;
  b: Person;
  /** An editor of the space who has no calendar copy of the Event. */
  c: Person;
  space: string;
  spaceEventsDatabaseId: string;
}

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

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

const lunch = (remoteId: string, extra = {}) =>
  remoteEvent(
    remoteId,
    { name: "Lunch", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00" },
    { icalUid: UID, ...extra },
  );

const weekly = (remoteId: string, extra = {}) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
    },
    { icalUid: WEEKLY_UID, ...extra },
  );

const exception = (remoteId: string, series: string, extra = {}) =>
  remoteEvent(
    remoteId,
    {
      name: "Weekly (moved)",
      date: "2026-12-09",
      timeFrom: "10:00",
      timeTo: "10:30",
      timeZone: "Europe/Prague",
      recurrenceId: "2026-12-09T09:00",
    },
    { seriesRemoteId: series, icalUid: WEEKLY_UID, ...extra },
  );

/** A space of an owner and the editors `a` (who attaches `aEvents`), `b` and `c`. */
async function newWorld(aEvents: ReadonlyArray<ReturnType<typeof remoteEvent>>): Promise<World> {
  const owner = await newPerson();
  const a = await newPerson(aEvents);
  const b = await newPerson();
  const c = await newPerson();
  const space = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      for (const member of [a, b, c]) await activateMembership(client, space, member.userId, "editor");
    }),
  );
  const events = await inTenant(space, (client) => getDatabaseByModuleId(client, EVENTS_MODULE_ID));
  if (!events) throw new Error("no events database");
  return { a, b, c, space, spaceEventsDatabaseId: events.id };
}

const idRow = z.object({ id: z.uuid() });

/** `a` attaches the remote event `remoteId`; answers the space Event. */
async function attach(world: World, remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [world.a.tenantId, remoteId],
  );
  const attached = await bindSyncedEvent(pool, {
    userId: world.a.userId,
    eventId: idRow.parse(rows[0]).id,
    spaceId: world.space,
    projectId: null,
    privateDetails: false,
  });
  return attached.eventId;
}

const pass = (person: Person) => runAccountSyncPass(pool, person.tenantId, person.accountId, person.fake);

/** `a` attached its lunch and `b`'s provider holds the same event; `b` is invited to it when `invited`. */
async function pairedLunch(invited: boolean) {
  const world = await newWorld([lunch("lunch")]);
  const eventId = await attach(world, "lunch");
  world.b.fake.putEvent("work", lunch("lunch-b", invited ? INVITED : {}));
  await pass(world.b);
  return { world, eventId };
}

const bindingRoles = z.array(z.object({ role: z.string(), user_id: z.uuid() }));

async function rolesOf(world: World, eventId: string) {
  const { rows } = await admin.query(
    "SELECT role, user_id FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2 AND state = 'active' ORDER BY created_at, id",
    [world.space, eventId],
  );
  return bindingRoles.parse(rows).map((row) => ({
    who: row.user_id === world.a.userId ? "a" : row.user_id === world.b.userId ? "b" : "c",
    role: row.role,
  }));
}

const writeAs = (world: World, who: Person, itemId: string, value: string | null) =>
  runInSpace(world.space, { userId: who.userId, role: "editor" }, () =>
    chokePoint.setPersonalValues({ itemId, values: { response: value } }, who.userId, who.userId, {
      writerKind: "user",
    }),
  );

const jobRow = z.object({
  key: z.string(),
  payload: z.object({ tenantId: z.uuid().nullable(), payload: z.record(z.string(), z.unknown()) }),
});

async function replyJobs() {
  const { rows } = await admin.query(
    `SELECT jobs.key, jobs.payload FROM graphile_worker._private_jobs jobs
       JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
      WHERE tasks.identifier = $1 ORDER BY jobs.key`,
    [CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY],
  );
  return z.array(jobRow).parse(rows);
}

const runReply = (world: World, who: Person, eventItemId: string, options: { isFinalAttempt?: boolean } = {}) =>
  runInTenant(world.space, () =>
    handleCalendarBoundEventReplyTask(
      pool,
      { eventItemId, userId: who.userId },
      { adapters: who.fake.registry(), ...options },
    ),
  );

const valueRow = z.object({ value: z.string() });

async function storedResponse(world: World, who: Person, itemId: string): Promise<string | null> {
  const { rows } = await admin.query(
    "SELECT value FROM member_property_values WHERE tenant_id = $1 AND user_id = $2 AND item_id = $3",
    [world.space, who.userId, itemId],
  );
  return rows[0] === undefined ? null : valueRow.parse(rows[0]).value;
}

const statusRow = z.object({ status: z.string(), last_error_code: z.string().nullable() });

async function calendarStatus(person: Person) {
  const { rows } = await admin.query(
    "SELECT status, last_error_code FROM calendar_account_sync_state WHERE account_item_id = $1",
    [person.accountId],
  );
  return rows[0] === undefined ? null : statusRow.parse(rows[0]);
}

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
});

beforeEach(async () => {
  await resetDatabase(admin);
});

afterAll(async () => {
  await pool.end();
});

describe("an attendee member's response", () => {
  it("is sent through the member's own account for the series, and the organizer's account receives nothing", async () => {
    const { world, eventId } = await pairedLunch(true);
    expect(await rolesOf(world, eventId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "attendee" },
    ]);

    await writeAs(world, world.b, eventId, "declined");

    expect((await replyJobs()).map((job) => [job.key, job.payload.payload])).toEqual([
      [`calendar-bound-event-reply:${eventId}:${world.b.userId}`, { eventItemId: eventId, userId: world.b.userId }],
    ]);
    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "answered" });
    expect(world.b.fake.responses).toMatchObject([{ remoteId: "lunch-b", response: "declined" }]);
    expect(world.b.fake.responses[0]).not.toHaveProperty("occurrence");
    expect(world.a.fake.responses).toEqual([]);
    expect(world.a.fake.writes.filter((write) => write.kind === "respond")).toEqual([]);
    expect(await storedResponse(world, world.b, eventId)).toBe("declined");
  });

  it.each([
    { what: "one occurrence", isReset: false },
    { what: "one occurrence that the source's provider set back to its series", isReset: true },
  ])("answers $what by its original start and the series' zone", async ({ isReset }) => {
    const world = await newWorld([weekly("weekly"), exception("weekly-1", "weekly")]);
    const masterId = await attach(world, "weekly");
    const { rows } = await admin.query(
      "SELECT id FROM items WHERE tenant_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2",
      [world.space, masterId],
    );
    const occurrenceId = idRow.parse(rows[0]).id;
    world.b.fake.putEvent("work", weekly("weekly-b", INVITED));
    world.b.fake.putEvent("work", exception("weekly-b-1", "weekly-b", INVITED));
    await pass(world.b);
    expect(await rolesOf(world, masterId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "attendee" },
    ]);
    if (isReset) {
      world.a.fake.deleteEvent("work", "weekly-1");
      await pass(world.a);
      const item = await inTenant(world.space, (client) =>
        getItemById(client, world.spaceEventsDatabaseId, occurrenceId),
      );
      expect(item?.properties).toMatchObject({ occurrenceDate: "2026-12-09", timeFrom: "09:00" });
      expect(item?.properties.recurrenceId ?? null).toBeNull();
    }

    await writeAs(world, world.b, occurrenceId, "tentative");

    expect((await replyJobs()).map((job) => job.payload.payload)).toEqual([
      { eventItemId: occurrenceId, userId: world.b.userId },
    ]);
    expect(await runReply(world, world.b, occurrenceId)).toEqual({ kind: "answered" });
    expect(world.b.fake.responses).toMatchObject([
      {
        remoteId: "weekly-b",
        response: "tentative",
        occurrence: { recurrenceId: "2026-12-09T09:00", timeZone: "Europe/Prague" },
      },
    ]);
    expect(world.a.fake.responses).toEqual([]);
  });

  it("is only stored for an observer, for a member without a binding and for a system writer's write", async () => {
    const observer = await pairedLunch(false);
    const attendee = await pairedLunch(true);
    expect(await rolesOf(observer.world, observer.eventId)).toEqual([
      { who: "a", role: "sourceOfTruth" },
      { who: "b", role: "observer" },
    ]);

    await writeAs(observer.world, observer.world.b, observer.eventId, "declined");
    await writeAs(attendee.world, attendee.world.c, attendee.eventId, "accepted");
    await runInSpace(attendee.world.space, { userId: attendee.world.b.userId, role: "editor" }, () =>
      withTransaction(pool, (client) =>
        setPersonalValuesWithClient(
          client,
          { itemId: attendee.eventId, values: { response: "accepted" } },
          { writer: SYSTEM_WRITER, actingUserId: attendee.world.b.userId },
        ),
      ),
    );

    expect(await replyJobs()).toEqual([]);
    expect(await storedResponse(observer.world, observer.world.b, observer.eventId)).toBe("declined");
    expect(await storedResponse(attendee.world, attendee.world.c, attendee.eventId)).toBe("accepted");
    expect(await storedResponse(attendee.world, attendee.world.b, attendee.eventId)).toBe("accepted");
    expect(observer.world.b.fake.responses).toEqual([]);
    expect(attendee.world.b.fake.responses).toEqual([]);
  });

  it("sends nothing once the member clears it", async () => {
    const { world, eventId } = await pairedLunch(true);
    await writeAs(world, world.b, eventId, "accepted");
    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "answered" });

    await writeAs(world, world.b, eventId, null);

    expect((await replyJobs()).map((job) => job.payload.payload)).toEqual([
      { eventItemId: eventId, userId: world.b.userId },
    ]);
    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "nothing" });
    expect(world.b.fake.responses).toHaveLength(1);
    expect(await storedResponse(world, world.b, eventId)).toBeNull();
  });

  it("sends nothing after the member's binding ended", async () => {
    const { world, eventId } = await pairedLunch(true);
    await writeAs(world, world.b, eventId, "declined");
    await inTenant(world.space, (client) => endMemberSpaceEventBindings(client, world.space, world.b.userId));

    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "nothing" });
    expect(world.b.fake.responses).toEqual([]);
  });

  it("is given up while the member's account is suspended, and the next one after the reactivation is sent", async () => {
    const { world, eventId } = await pairedLunch(true);
    await writeAs(world, world.b, eventId, "declined");
    const status = await calendarStatus(world.b);
    const writes = world.b.fake.writes.length;

    await setTestTenantStatus(pool, world.b.tenantId, "suspended");
    world.b.fake.failNextWrite = new CalendarSyncReauthorizationRequiredError();
    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "failed", reason: "memberSuspended" });
    // The refusal still waits for a call: none reached the provider.
    expect(world.b.fake.failNextWrite).not.toBeNull();
    expect(world.b.fake.writes).toHaveLength(writes);
    expect(await calendarStatus(world.b)).toEqual(status);
    expect(await storedResponse(world, world.b, eventId)).toBe("declined");

    world.b.fake.failNextWrite = null;
    await setTestTenantStatus(pool, world.b.tenantId, "active");
    await writeAs(world, world.b, eventId, "tentative");
    expect(await runReply(world, world.b, eventId)).toEqual({ kind: "answered" });
    expect(world.b.fake.responses).toMatchObject([{ remoteId: "lunch-b", response: "tentative" }]);
  });

  describe("when the provider does not take it", () => {
    const refused = (): Error => new CalendarSyncReauthorizationRequiredError();
    const failing = (code: CalendarSyncProviderErrorCode) => (): Error => new CalendarSyncProviderError(code);

    it.each([
      {
        what: "refuses the credential",
        fail: refused,
        status: "needsReauthorization",
        reason: "reauthorizationRequired",
      },
      { what: "fails", fail: failing("providerUnavailable"), status: "ok", reason: "providerUnavailable" },
    ])(
      "keeps the member's response and retries until the last attempt when the provider $what",
      async ({ fail, status, reason }) => {
        const { world, eventId } = await pairedLunch(true);
        await writeAs(world, world.b, eventId, "declined");

        world.b.fake.failNextWrite = fail();
        await expect(runReply(world, world.b, eventId)).rejects.toThrow();
        world.b.fake.failNextWrite = fail();
        expect(await runReply(world, world.b, eventId, { isFinalAttempt: true })).toEqual({ kind: "failed", reason });

        expect((await calendarStatus(world.b))?.status).toBe(status);
        expect(world.b.fake.responses).toEqual([]);
        expect(await storedResponse(world, world.b, eventId)).toBe("declined");
      },
    );
  });
});
