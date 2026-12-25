import "../domainWriteHooks.js";
import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { DateTime } from "luxon";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { createEventInCalendar } from "../calendar/defaultCalendarCreateHook.js";
import { splitEventSeries } from "../calendar/eventSeriesFuture.js";
import { materializeEventOccurrence } from "../calendar/materializeEventOccurrence.js";
import { readSpaceCalendarFeed } from "../calendar/spaceCalendarFeed.js";
import {
  CalendarSyncProviderError,
  type CalendarSyncAdapterRegistry,
  type RemoteEvent,
} from "../calendar/sync/adapter.js";
import { handleCalendarAccountSyncTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { leaveVersionToMerge, listBoundEventRemoteStates } from "../calendar/sync/calendarSyncStore.js";
import { handleCalendarEventPushTask, MAX_EVENT_PUSH_ATTEMPTS } from "../calendar/sync/eventPushJob.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, setRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { getSystemSettingsDatabaseId, getSystemSettingsItemId, getSystemTimezone } from "../systemSettings.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, getCalendarWriteThrough, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { updateSpace } from "../tenancy/updateSpace.js";
import {
  FakeCalendarProvider,
  hiddenEvent,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
} from "../testSupport/accountCalendarFixture.js";
import {
  CalendarHttpProviders,
  GOOGLE_REMINDERS,
  GRAPH_HTML_BODY,
  syncHttpCalendarAccount,
  useCalendarHttpProviders,
} from "../testSupport/calendarHttpProviders.js";
import { boundEventWorlds, exceptionOf, weekly, type BoundWorld } from "../testSupport/boundEventWorld.js";
import {
  CALDAV_SERIES_ID,
  linesOf,
  movedDay,
  startCalDavSeries,
  syncedCalDavSeries,
  WEEKLY,
} from "../testSupport/calDavSeries.js";
import { describeDaysOfCalDavSeries } from "../testSupport/calDavSeriesDaySuite.js";
import { GoogleSeriesProvider } from "../testSupport/googleSeriesProvider.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A bound space Event's changes written through the member's account calendar: who may change the Event, the member's
// switch, the push and its conflicts, private details, the deletion of the Event, a push repeated after a failure, what a
// push leaves alone of the member's event at Microsoft and Google, and one day of a series sent to CalDAV and Google.

const mocks = vi.hoisted(() => ({
  failNextOutcome: false,
  /** The store of a sent day that fails next: the member's tenant or the space. */
  failNextDayStore: null as "member" | "space" | null,
  /** The stores in the member's tenant that go through before `failNextDayStore` fails one. */
  memberStoresBefore: 0,
  /** Run once by the next push after it read the Event, before it reads the member's tenant. */
  beforeNextPlan: null as (() => Promise<unknown>) | null,
  /** Run once by the next push after its write at the provider, before it stores that in the member's tenant. */
  beforeNextDayStore: null as (() => Promise<unknown>) | null,
}));

vi.mock("../calendar/sync/boundEventPushStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPushStore.js")>();
  return {
    ...original,
    recordBoundEventPushOutcome: async (...args: Parameters<typeof original.recordBoundEventPushOutcome>) => {
      if (mocks.failNextOutcome) {
        mocks.failNextOutcome = false;
        throw new Error("injected failure between the member's tenant and the space");
      }
      return original.recordBoundEventPushOutcome(...args);
    },
  };
});

vi.mock("../tenancy/userTenants.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../tenancy/userTenants.js")>();
  return {
    ...original,
    hasActivePersonalTenant: async (...args: Parameters<typeof original.hasActivePersonalTenant>) => {
      const act = mocks.beforeNextPlan;
      mocks.beforeNextPlan = null;
      await act?.();
      return original.hasActivePersonalTenant(...args);
    },
  };
});

vi.mock("../calendar/sync/boundEventPushContext.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventPushContext.js")>();
  return {
    ...original,
    storeInMemberTenant: async (...args: Parameters<typeof original.storeInMemberTenant>) => {
      if (mocks.failNextDayStore === "member" && mocks.memberStoresBefore > 0) {
        mocks.memberStoresBefore -= 1;
      } else if (mocks.failNextDayStore === "member") {
        mocks.failNextDayStore = null;
        throw new Error("injected failure before the member's tenant");
      }
      const act = mocks.beforeNextDayStore;
      mocks.beforeNextDayStore = null;
      await act?.();
      return original.storeInMemberTenant(...args);
    },
  };
});

vi.mock("../calendar/sync/boundEventSync.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/boundEventSync.js")>();
  return {
    ...original,
    writeAsSource: async (...args: Parameters<typeof original.writeAsSource>) => {
      if (mocks.failNextDayStore === "space") {
        mocks.failNextDayStore = null;
        throw new Error("injected failure before the space");
      }
      return original.writeAsSource(...args);
    },
  };
});

const USER_WRITER = { writerKind: "user" } as const;

interface Member {
  userId: string;
  tenantId: string;
}

interface World {
  /** Owner of the space. */
  owner: Member;
  /** An editor whose account calendar the Events are bound to. */
  member: Member;
  /** Another editor. */
  other: Member;
  space: string;
  fake: FakeCalendarProvider;
  accountId: string;
  eventsDatabaseId: string;
  spaceEventsDatabaseId: string;
}

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let world: World;

async function newUser(): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, {
    email: `${randomUUID()}@example.test`,
    passwordHash: await hashPassword("s3cret-password"),
    tenantId,
    locale: "en",
  });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

const inSpaceAs = <T>(who: Member, role: SpaceMemberRole, fn: () => Promise<T>): Promise<T> =>
  runInSpace(world.space, { userId: who.userId, role }, fn);

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  return fake;
}

const timed = (remoteId: string, name: string, extra: Record<string, unknown> = {}, etag?: string) =>
  remoteEvent(
    remoteId,
    { name, date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00", ...extra },
    etag === undefined ? {} : { etag },
  );

const idRow = z.object({ id: z.uuid() });
const countRow = z.object({ n: z.number() });
const itemRow = z.object({
  id: z.uuid(),
  deleted: z.boolean(),
  properties: z.record(z.string(), z.unknown()),
});

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

async function personalEventId(remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [world.member.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

/** Binds the remote event to the space as the member's. */
async function attach(remoteId: string, privateDetails = false): Promise<string> {
  const result = await attachEventToSpace(pool, {
    userId: world.member.userId,
    eventId: await personalEventId(remoteId),
    spaceId: world.space,
    projectId: null,
    privateDetails,
  });
  return result.eventId;
}

async function spaceItem(eventId: string) {
  const { rows } = await admin.query(
    "SELECT id, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND id = $2",
    [world.space, eventId],
  );
  return itemRow.parse(rows[0]);
}

const pushRow = z.object({ status: z.string(), desired_revision: z.coerce.number(), operation: z.string() });

async function pushState(eventId: string) {
  const { rows } = await admin.query(
    "SELECT status, desired_revision, operation FROM bound_event_push_state WHERE tenant_id = $1 AND event_item_id = $2",
    [world.space, eventId],
  );
  return rows[0] === undefined ? null : pushRow.parse(rows[0]);
}

const bindingRow = z.object({ state: z.string() });

async function bindingState(eventId: string): Promise<string> {
  const { rows } = await admin.query("SELECT state FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2", [
    world.space,
    eventId,
  ]);
  return bindingRow.parse(rows[0]).state;
}

const boundRow = z.object({ etag: z.string().nullable(), base_snapshot: z.record(z.string(), z.unknown()) });

async function boundRows(remoteId: string) {
  const { rows } = await admin.query(
    "SELECT etag, base_snapshot FROM bound_event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [world.member.tenantId, remoteId],
  );
  return z.array(boundRow).parse(rows);
}

const putsOf = () => world.fake.writes.filter((write) => write.kind === "put").length;

/** The queued job, as the worker runs it. */
const push = (eventId: string) =>
  runInTenant(world.space, () =>
    handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: world.fake.registry() }),
  );

const update = (who: Member, role: SpaceMemberRole, eventId: string, propertiesPatch: Record<string, unknown>) =>
  inSpaceAs(who, role, () =>
    chokePoint.updateItem(
      { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch },
      who.userId,
      who.userId,
      USER_WRITER,
    ),
  );

const trash = (who: Member, role: SpaceMemberRole, eventId: string) =>
  inSpaceAs(who, role, () => chokePoint.softDeleteItem(world.spaceEventsDatabaseId, eventId, who.userId, USER_WRITER));

const setSwitch = (on: boolean) =>
  runAsSystem("test", () =>
    withTransaction(pool, (client) => setCalendarWriteThrough(client, world.space, world.member.userId, on)),
  );

const REFUSED = { code: "calendar_binding_read_only" };

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  const owner = await newUser();
  const member = await newUser();
  const other = await newUser();
  const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      await activateMembership(client, space, member.userId, "editor");
      await activateMembership(client, space, other.userId, "editor");
    }),
  );
  const fake = provider();
  for (const event of [
    timed("lunch", "Lunch", { place: "Canteen", description: "Bring the slides", alertMinutes: 15 }),
    timed("shift", "Shift"),
    timed("personal", "Personal"),
    timed("secret", "Secret", { description: "Salary talk", url: "https://example.test/secret" }),
    timed("conflict", "Conflict", { place: "Canteen" }),
    timed("trashed", "Trashed"),
    timed("retry", "Retry"),
    timed("restore", "Restore"),
    timed("move", "Move"),
    remoteEvent("weekly", {
      name: "Weekly",
      date: "2026-12-02",
      timeFrom: "09:00",
      timeTo: "09:30",
      timeZone: "Europe/Prague",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
    }),
    remoteEvent(
      "weekly-2026-12-09",
      {
        name: "Weekly (late)",
        date: "2026-12-09",
        timeFrom: "10:00",
        timeTo: "10:30",
        timeZone: "Europe/Prague",
        recurrenceId: "2026-12-09T09:00",
      },
      { seriesRemoteId: "weekly" },
    ),
  ]) {
    fake.putEvent("work", event);
  }
  const accountId = await syncAccountCalendars(pool, member.tenantId, member.userId, fake);
  world = {
    owner,
    member,
    other,
    space,
    fake,
    accountId,
    eventsDatabaseId: await databaseId(member.tenantId, EVENTS_MODULE_ID),
    spaceEventsDatabaseId: await databaseId(space, EVENTS_MODULE_ID),
  };
}, 180_000);

afterAll(async () => {
  await pool.end();
});

describe("a bound space Event's changes written through the member's calendar", () => {
  it("writes the binding member's change of name and time with one conditional update", async () => {
    const eventId = await attach("lunch");
    const before = world.fake.event("work", "lunch");

    await update(world.member, "editor", eventId, { name: "Team lunch", timeFrom: "12:30", timeTo: "13:30" });
    expect(await pushState(eventId)).toMatchObject({ status: "pending", operation: "update", desired_revision: 1 });
    const puts = putsOf();

    expect(await push(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(putsOf()).toBe(puts + 1);
    const sent = world.fake.event("work", "lunch");
    expect(sent.fields).toMatchObject({
      name: "Team lunch",
      timeFrom: "12:30",
      timeTo: "13:30",
      place: "Canteen",
      description: "Bring the slides",
      alertMinutes: 15,
    });
    expect(sent.etag).not.toBe(before.etag);
    const [state] = await boundRows("lunch");
    expect(state?.etag).toBe(sent.etag);
    expect(state?.base_snapshot).toMatchObject({ fields: { name: "Team lunch", timeFrom: "12:30" } });
    expect(await pushState(eventId)).toMatchObject({ status: "sent" });
    expect(await push(eventId)).toEqual({ kind: "nothing" });
    expect(putsOf()).toBe(puts + 1);
  });

  it("refuses another editor's change while the switch is off and writes it through once it is on", async () => {
    const eventId = await attach("shift");
    const before = await spaceItem(eventId);
    const puts = putsOf();

    await expect(update(world.other, "editor", eventId, { timeFrom: "07:00", timeTo: "08:00" })).rejects.toMatchObject(
      REFUSED,
    );
    await expect(update(world.owner, "owner", eventId, { name: "Renamed" })).rejects.toMatchObject(REFUSED);

    expect(await spaceItem(eventId)).toEqual(before);
    expect(await pushState(eventId)).toBeNull();
    expect(putsOf()).toBe(puts);

    await setSwitch(true);
    await update(world.other, "editor", eventId, { timeFrom: "07:00", timeTo: "08:00" });
    expect(await push(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(await spaceItem(eventId)).toMatchObject({ properties: { timeFrom: "07:00", timeTo: "08:00" } });
    expect(putsOf()).toBe(puts + 1);
    expect(world.fake.event("work", "shift").fields).toMatchObject({ timeFrom: "07:00", timeTo: "08:00" });
    await setSwitch(false);
    await expect(update(world.other, "editor", eventId, { timeFrom: "06:00" })).rejects.toMatchObject(REFUSED);
  });

  it("guards the end of a repeat as the repeat itself, and sends it to no provider", async () => {
    world.fake.putEvent(
      "work",
      remoteEvent("ending", {
        name: "Ending",
        date: "2026-12-02",
        timeFrom: "09:00",
        timeTo: "09:30",
        timeZone: "Europe/Prague",
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      }),
    );
    await runAccountSyncPass(pool, world.member.tenantId, world.accountId, world.fake);
    const eventId = await attach("ending");
    // An end belongs to a rule of the app's own, so the member first makes the series one.
    await update(world.member, "editor", eventId, { recurrence: { kind: "weekdays", days: ["wed"] } });
    await push(eventId);
    const sent = await pushState(eventId);
    const puts = putsOf();
    const updateAsAgent = (propertiesPatch: Record<string, unknown>) =>
      inSpaceAs(world.other, "editor", () =>
        chokePoint.updateItem(
          { databaseId: world.spaceEventsDatabaseId, itemId: eventId, propertiesPatch },
          undefined,
          undefined,
          { writerKind: "agent", onBehalfOfUserId: world.other.userId },
        ),
      );
    const patchAsOther = (propertiesPatch: Record<string, unknown>) =>
      update(world.other, "editor", eventId, propertiesPatch);
    const endOf = async () => (await spaceItem(eventId)).properties.recurrenceEnd ?? null;

    for (const write of [patchAsOther, updateAsAgent]) {
      await expect(write({ recurrenceEnd: "2026-12-09" })).rejects.toMatchObject({ status: 403, ...REFUSED });
    }
    expect(await endOf()).toBeNull();

    await update(world.member, "editor", eventId, { recurrenceEnd: "2026-12-16" });
    expect(await endOf()).toBe("2026-12-16");
    for (const write of [patchAsOther, updateAsAgent]) {
      for (const recurrenceEnd of ["2026-12-09", null]) {
        await expect(write({ recurrenceEnd })).rejects.toMatchObject({ status: 403, ...REFUSED });
      }
    }
    expect(await endOf()).toBe("2026-12-16");

    await setSwitch(true);
    await patchAsOther({ recurrenceEnd: "2026-12-23" });
    expect(await endOf()).toBe("2026-12-23");
    await updateAsAgent({ recurrenceEnd: null });
    expect(await endOf()).toBeNull();
    await setSwitch(false);

    expect(await pushState(eventId)).toEqual(sent);
    expect(await push(eventId)).toEqual({ kind: "nothing" });
    expect(putsOf()).toBe(puts);
  });

  it("lets another editor change the member's own values, the project and the timeline without writing anything", async () => {
    const eventId = await attach("personal");
    const puts = putsOf();
    const projectId = await inSpaceAs(
      world.owner,
      "owner",
      async () =>
        (
          await chokePoint.createItem({
            databaseId: await databaseId(world.space, PROJECTS_MODULE_ID),
            properties: { name: "Plan" },
          })
        ).id,
    );

    await inSpaceAs(world.other, "editor", () =>
      chokePoint.setPersonalValues(
        { itemId: eventId, values: { alertMinutes: 10, timelineVisibility: "hidden" } },
        world.other.userId,
        world.other.userId,
        USER_WRITER,
      ),
    );
    await inSpaceAs(world.other, "editor", () =>
      withTransaction(pool, async (client) => {
        const property = await getPropertyByKey(client, world.spaceEventsDatabaseId, "project");
        if (!property) throw new Error("no Events.project");
        await createRelationWithClient(
          client,
          { relationPropertyId: property.id, callerItemId: eventId, targetItemId: projectId },
          undefined,
          USER_WRITER,
          world.other.userId,
        );
      }),
    );

    expect(
      await count(
        `SELECT count(*)::int AS n FROM item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2) AND (item_a = $3 OR item_b = $3)`,
        [world.space, eventId, projectId],
      ),
    ).toBe(1);
    expect(await pushState(eventId)).toBeNull();
    expect(await push(eventId)).toEqual({ kind: "nothing" });
    expect(putsOf()).toBe(puts);
  });

  it("stores a change of the description of a binding with private details and does not send it", async () => {
    const eventId = await attach("secret", true);
    const puts = putsOf();

    await update(world.member, "editor", eventId, { description: "New agenda" });

    expect(await spaceItem(eventId)).toMatchObject({ properties: { description: "New agenda" } });
    expect(await pushState(eventId)).toBeNull();
    expect(putsOf()).toBe(puts);

    await update(world.member, "editor", eventId, { name: "Secret (moved)", description: "Newer agenda" });
    expect(await push(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(putsOf()).toBe(puts + 1);
    expect(world.fake.event("work", "secret").fields).toMatchObject({
      name: "Secret (moved)",
      description: "Salary talk",
      url: "https://example.test/secret",
    });
    expect(await spaceItem(eventId)).toMatchObject({ properties: { description: "Newer agenda" } });
  });

  it("merges a conflict with the provider into the space Event and tells the member", async () => {
    const eventId = await attach("conflict");
    world.fake.putEvent("work", timed("conflict", "Remote name", { place: "Roof" }, '"conflict-2"'));
    const providerEtag = world.fake.event("work", "conflict").etag;
    await update(world.member, "editor", eventId, { name: "Local name", timeFrom: "15:00", timeTo: "16:00" });

    expect(await push(eventId)).toEqual({ kind: "merged", overwritten: ["name"] });

    expect(await spaceItem(eventId)).toMatchObject({
      properties: { name: "Remote name", place: "Roof", timeFrom: "15:00", timeTo: "16:00" },
    });
    const sent = world.fake.event("work", "conflict");
    expect(sent.etag).not.toBe(providerEtag);
    expect(sent.fields).toMatchObject({ name: "Remote name", place: "Roof", timeFrom: "15:00", timeTo: "16:00" });
    const [state] = await boundRows("conflict");
    expect(state?.etag).toBe(sent.etag);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten'",
        [world.member.tenantId],
      ),
    ).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM notifications WHERE tenant_id = $1", [world.space])).toBe(0);
    expect(await pushState(eventId)).toMatchObject({ status: "sent" });
  });

  it("deletes the remote event and ends the binding when the member trashes the bound Event", async () => {
    const eventId = await attach("trashed");

    await trash(world.member, "editor", eventId);
    expect(await pushState(eventId)).toMatchObject({ status: "pending", operation: "delete" });
    expect(await bindingState(eventId)).toBe("active");

    expect(await push(eventId)).toEqual({ kind: "sent", operation: "delete" });

    expect(world.fake.events("work").map((event) => event.remoteId)).not.toContain("trashed");
    expect(await bindingState(eventId)).toBe("ended");
    expect(await boundRows("trashed")).toEqual([]);
    expect(await pushState(eventId)).toMatchObject({ status: "sent" });
  });

  it("refuses another editor's trash and restore of the bound Event while the switch is off", async () => {
    const eventId = await attach("restore");

    await expect(trash(world.other, "editor", eventId)).rejects.toMatchObject(REFUSED);
    expect((await spaceItem(eventId)).deleted).toBe(false);

    await trash(world.member, "editor", eventId);
    await expect(
      inSpaceAs(world.other, "editor", () =>
        chokePoint.restoreItem(world.spaceEventsDatabaseId, eventId, world.other.userId, USER_WRITER),
      ),
    ).rejects.toMatchObject(REFUSED);
    expect((await spaceItem(eventId)).deleted).toBe(true);

    await inSpaceAs(world.member, "editor", () =>
      chokePoint.restoreItem(world.spaceEventsDatabaseId, eventId, world.member.userId, USER_WRITER),
    );
    expect((await spaceItem(eventId)).deleted).toBe(false);
    expect(await pushState(eventId)).toMatchObject({ operation: "update", desired_revision: 2 });
  });

  it("refuses another editor's move of the bound Event to another calendar while the switch is off", async () => {
    const eventId = await attach("move");
    const calendarId = await inSpaceAs(
      world.owner,
      "owner",
      async () =>
        (
          await chokePoint.createItem({
            databaseId: await databaseId(world.space, CALENDARS_MODULE_ID),
            properties: { name: "Second" },
          })
        ).id,
    );
    const move = (who: Member) =>
      inSpaceAs(who, "editor", () =>
        withTransaction(pool, async (client) => {
          const property = await getPropertyByKey(client, world.spaceEventsDatabaseId, "calendar");
          if (!property) throw new Error("no Events.calendar");
          await setRelationWithClient(
            client,
            { relationPropertyId: property.id, callerItemId: eventId, targetItemId: calendarId },
            USER_WRITER,
            who.userId,
          );
        }),
      );
    const linked = () =>
      count(
        `SELECT count(*)::int AS n FROM item_relations WHERE tenant_id = $1 AND (item_a = $2 OR item_b = $2) AND (item_a = $3 OR item_b = $3)`,
        [world.space, eventId, calendarId],
      );

    await expect(move(world.other)).rejects.toMatchObject(REFUSED);
    expect(await linked()).toBe(0);

    await setSwitch(true);
    await move(world.other);
    expect(await linked()).toBe(1);
    await setSwitch(false);
  });

  it("writes a change of an exception of a bound series through the exception's own remote event", async () => {
    const masterId = await attach("weekly");
    const { rows } = await admin.query("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2", [
      world.space,
      masterId,
    ]);
    const exceptionId = idRow.parse(rows[0]).id;

    await update(world.member, "editor", exceptionId, { name: "Weekly (later)", timeFrom: "11:00", timeTo: "11:30" });
    await expect(update(world.other, "editor", exceptionId, { place: "Roof" })).rejects.toMatchObject(REFUSED);

    expect(await push(exceptionId)).toEqual({ kind: "sent", operation: "update" });

    expect(world.fake.event("work", "weekly-2026-12-09").fields).toMatchObject({
      name: "Weekly (later)",
      timeFrom: "11:00",
      recurrenceId: "2026-12-09T09:00",
    });
    expect(world.fake.event("work", "weekly").fields.name).toBe("Weekly");
    expect(await bindingState(masterId)).toBe("active");
  });

  it("writes the provider once when a push fails between the member's tenant and the space", async () => {
    const eventId = await attach("retry");
    const puts = putsOf();
    await update(world.member, "editor", eventId, { name: "Retry (moved)" });
    mocks.failNextOutcome = true;

    await expect(push(eventId)).rejects.toThrow("injected failure");

    expect(putsOf()).toBe(puts + 1);
    expect(await pushState(eventId)).toMatchObject({ status: "pending" });

    expect(await push(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(putsOf()).toBe(puts + 1);
    expect(await pushState(eventId)).toMatchObject({ status: "sent" });
    expect(world.fake.event("work", "retry").fields.name).toBe("Retry (moved)");
  });
});

describe("a push that meets another version at the provider", () => {
  const noon = { timeFrom: "12:00", timeTo: "13:00" };
  const evening = { timeFrom: "18:00", timeTo: "19:00" };

  /** A new event of the member's calendar, attached, which the member then moves to the evening in the space. */
  async function movedToEvening(remoteId: string): Promise<string> {
    world.fake.putEvent("work", timed(remoteId, remoteId));
    await runAccountSyncPass(pool, world.member.tenantId, world.accountId, world.fake);
    const eventId = await attach(remoteId);
    await update(world.member, "editor", eventId, evening);
    return eventId;
  }

  const overwrittenNotices = (eventId: string) =>
    count(
      "SELECT count(*)::int AS n FROM notifications WHERE kind = 'calendar_change_overwritten' AND source_id = $1",
      [eventId],
    );

  it.each([
    {
      what: "takes the provider's schedule when it changed only the end",
      remoteId: "ends-later",
      provider: { timeTo: "14:00" },
      both: { timeFrom: "12:00", timeTo: "14:00" },
      overwritten: ["timeFrom", "timeTo"],
    },
    {
      what: "takes the provider's schedule when it changed only the zone",
      remoteId: "other-zone",
      provider: { timeZone: "America/New_York" },
      both: { ...noon, timeZone: "America/New_York" },
      overwritten: ["timeFrom", "timeTo"],
    },
    {
      what: "keeps the member's times when the provider changed only the place",
      remoteId: "other-place",
      provider: { place: "Roof" },
      both: { ...evening, place: "Roof" },
      overwritten: [],
    },
  ])("$what", async ({ remoteId, provider: changed, both, overwritten }) => {
    const eventId = await movedToEvening(remoteId);
    world.fake.putEvent("work", timed(remoteId, remoteId, changed, `"${remoteId}-2"`));

    expect(await push(eventId)).toEqual({ kind: "merged", overwritten });

    expect((await spaceItem(eventId)).properties).toMatchObject(both);
    expect(world.fake.event("work", remoteId).fields).toMatchObject(both);
    expect(await overwrittenNotices(eventId)).toBe(overwritten.length === 0 ? 0 : 1);
    expect(await pushState(eventId)).toMatchObject({ status: "sent" });
  });

  it("does not give an event without an end the end the space derived for it", async () => {
    world.fake.putEvent("work", timed("open-end", "Open end", { timeTo: null }));
    await runAccountSyncPass(pool, world.member.tenantId, world.accountId, world.fake);
    const eventId = await attach("open-end");
    expect((await spaceItem(eventId)).properties).toMatchObject(noon);
    await update(world.member, "editor", eventId, { name: "Renamed" });

    expect(await push(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(world.fake.event("work", "open-end").fields).toMatchObject({
      name: "Renamed",
      timeFrom: "12:00",
      timeTo: null,
    });
    expect((await spaceItem(eventId)).properties).toMatchObject({ name: "Renamed", ...noon });
    expect(await overwrittenNotices(eventId)).toBe(0);
  });

  it("fails at once and writes nothing when an Event rule refuses the provider's version", async () => {
    const eventId = await movedToEvening("backwards");
    // No Event ends before it starts on one day.
    world.fake.putEvent("work", timed("backwards", "Backwards", { timeTo: "11:00" }, '"backwards-2"'));
    const states = await boundRows("backwards");
    const puts = putsOf();

    expect(await push(eventId)).toEqual({ kind: "failed", code: "invalidEvent" });

    expect(await pushState(eventId)).toMatchObject({ status: "failed" });
    expect((await spaceItem(eventId)).properties).toMatchObject({ name: "backwards", ...evening });
    // The version is not stored, only noted as one the space refuses.
    const refused = { base_snapshot: expect.objectContaining({ refused: expect.anything() }) };
    expect(await boundRows("backwards")).toEqual(states.map((state) => ({ ...state, ...refused })));
    expect(await boundRows("backwards")).toMatchObject(
      states.map(({ etag, base_snapshot: snapshot }) => ({ etag, base_snapshot: snapshot })),
    );
    expect(putsOf()).toBe(puts);
    expect(await overwrittenNotices(eventId)).toBe(0);
  });
});

describe.each([
  {
    provider: "graph" as const,
    remoteId: "graph-review",
    renamed: { subject: "Renamed" },
    described: { body: { contentType: "text", content: "Agenda" } },
    moved: { location: { displayName: "Room 9", address: { city: "Brno" } } },
    shortened: { end: { dateTime: "2026-11-24T13:45:00.0000000", timeZone: "UTC" } },
    madePrivate: { sensitivity: "private" },
    timeTo: "14:45",
    kept: { body: { contentType: "html", content: GRAPH_HTML_BODY }, reminderMinutesBeforeStart: 15 },
  },
  {
    provider: "google" as const,
    remoteId: "google-dentist",
    renamed: { summary: "Renamed" },
    described: { description: "Agenda" },
    moved: { location: "Room 9" },
    shortened: { end: { dateTime: "2026-11-25T10:45:00+01:00", timeZone: "Europe/Prague" } },
    madePrivate: { visibility: "private" },
    timeTo: "10:45",
    kept: { description: "<b>Bring</b> the card", reminders: GOOGLE_REMINDERS },
  },
])("a push to a $provider account", (given) => {
  const { provider: name, remoteId, renamed, described, moved, kept } = given;
  let providers: CalendarHttpProviders;

  beforeEach(() => {
    providers = new CalendarHttpProviders();
    useCalendarHttpProviders(pool, providers);
  });

  afterEach(() => useCalendarHttpProviders(pool, null));

  const stored = () => (name === "graph" ? providers.graphEvent : providers.googleEvent);

  /** The provider's event attached to the space by a new editor with the switch on. */
  async function attached(
    privateDetails: boolean,
  ): Promise<{ member: Member; eventId: string; pass: () => Promise<unknown> }> {
    const member = await newUser();
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await activateMembership(client, world.space, member.userId, "editor");
        await setCalendarWriteThrough(client, world.space, member.userId, true);
      }),
    );
    const accountItemId = await syncHttpCalendarAccount(pool, member.tenantId, name);
    const { rows } = await admin.query(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [member.tenantId, remoteId],
    );
    const { eventId } = await attachEventToSpace(pool, {
      userId: member.userId,
      eventId: idRow.parse(rows[0]).id,
      spaceId: world.space,
      projectId: null,
      privateDetails,
    });
    const pass = () => runInTenant(member.tenantId, () => handleCalendarAccountSyncTask(pool, { accountItemId }));
    return { member, eventId, pass };
  }

  /** From here on the member's access hides the details of the event, which is a private one. */
  function hideDetails(): void {
    providers.googleRole = "writerWithoutPrivateAccess";
    providers.canViewPrivateItems = false;
  }

  /** Runs the push until it is given up; each attempt before the last one fails. */
  async function pushUntilGivenUp(eventId: string): Promise<void> {
    for (let attempt = 1; attempt < MAX_EVENT_PUSH_ATTEMPTS; attempt += 1) {
      await expect(pushToProvider(eventId)).rejects.toThrow("403");
    }
    expect(await pushToProvider(eventId)).toMatchObject({ kind: "failed" });
    expect(await pushState(eventId)).toMatchObject({ status: "failed" });
  }

  const pushToProvider = (eventId: string) =>
    runInTenant(world.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }));

  it("sends only the name when another editor renames an event whose details are private", async () => {
    const { eventId } = await attached(true);

    await update(world.other, "editor", eventId, { name: "Renamed" });
    expect(await pushToProvider(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(providers.patches).toEqual([{ provider: name, status: 200, body: renamed }]);
    expect(stored()).toMatchObject({ ...renamed, ...kept });
  });

  it("sends a changed description", async () => {
    const { member, eventId } = await attached(false);

    await update(member, "editor", eventId, { description: "Agenda" });
    expect(await pushToProvider(eventId)).toEqual({ kind: "sent", operation: "update" });

    expect(providers.patches).toEqual([{ provider: name, status: 200, body: described }]);
  });

  it("sends after a conflict only what differs from the version it read", async () => {
    const { eventId } = await attached(true);
    providers.changeAtProvider(name, moved);

    await update(world.other, "editor", eventId, { name: "Renamed" });
    expect(await pushToProvider(eventId)).toEqual({ kind: "merged", overwritten: [] });

    expect(providers.patches).toEqual([
      { provider: name, status: 412, body: renamed },
      { provider: name, status: 200, body: renamed },
    ]);
    expect(stored()).toMatchObject({ ...renamed, ...moved, ...kept });
    expect(await spaceItem(eventId)).toMatchObject({ properties: { name: "Renamed", place: "Room 9" } });
  });

  it("keeps the waiting title and every detail when it meets a version whose details are hidden, and is given up", async () => {
    const { eventId } = await attached(false);
    const textOf = async () => {
      const { name, place, description, url } = (await spaceItem(eventId)).properties;
      return { name, place, description, url };
    };
    const before = await textOf();
    expect(before.description).toBeTypeOf("string");
    hideDetails();
    providers.changeAtProvider(name, { ...given.madePrivate, ...given.shortened });

    await update(world.other, "editor", eventId, { name: "Renamed" });
    await pushUntilGivenUp(eventId);

    expect(await textOf()).toEqual({ ...before, name: "Renamed" });
    expect((await spaceItem(eventId)).properties).toMatchObject({ timeTo: given.timeTo });
    expect(providers.patches[0]).toEqual({ provider: name, status: 412, body: renamed });
    expect(providers.patches.slice(1)).toEqual(
      Array.from({ length: MAX_EVENT_PUSH_ATTEMPTS }, () => ({ provider: name, status: 403, body: renamed })),
    );
    expect(await count("SELECT count(*)::int AS n FROM notifications WHERE source_id = $1", [eventId])).toBe(0);
  });

  it("names only what was changed here after a pass that read the event without its details", async () => {
    const { eventId, pass } = await attached(false);
    hideDetails();
    providers.changeAtProvider(name, { ...given.madePrivate, ...given.shortened });
    expect(await pass()).toMatchObject({ kind: "applied" });

    await update(world.other, "editor", eventId, { name: "Renamed" });
    await expect(pushToProvider(eventId)).rejects.toThrow("403");
    expect(providers.patches).toEqual([{ provider: name, status: 403, body: renamed }]);

    // The member sees the details again.
    providers.googleRole = "writer";
    providers.canViewPrivateItems = true;
    expect(await pushToProvider(eventId)).toEqual({ kind: "sent", operation: "update" });
    expect(stored()).toMatchObject({ ...renamed, ...kept });
  });
});

describe("the push of one day of a series whose details are hidden from the member", () => {
  const EXCEPTION = `weekly-${DAY}`;
  const theirs = { place: "Roof", description: "Agenda", url: "https://agenda.example" };

  /** The source member's series and its exception of a day; another editor's change of the day's place waits. */
  async function changedDay() {
    const worlds = boundEventWorlds(admin, pool);
    const bound = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(bound, bound.a, weekly("weekly", theirs), {
      others: [exceptionOf("weekly", DAY, { ...theirs, name: "Their day" })],
    });
    await worlds.writeThrough(bound, bound.a, true);
    const [day] = await worlds.occurrencesOf(seriesId);
    if (day === undefined) throw new Error("The series has no exception");
    await worlds.edit(bound, bound.b, day.id, { place: "Ours" });
    return { worlds, bound, seriesId, dayId: day.id, fake: bound.a.fake };
  }

  it.each([{ hidden: true }, { hidden: false }])(
    "merges with a new time of the day and empties nothing, hidden: $hidden",
    async ({ hidden }) => {
      const { worlds, bound, dayId, fake } = await changedDay();
      const moved = exceptionOf("weekly", DAY, { ...theirs, name: "Their day", timeFrom: "11:00", timeTo: "11:30" });
      fake.putEvent("work", hidden ? hiddenEvent(moved) : moved);

      expect(await worlds.push(bound, bound.a, dayId)).toEqual({ kind: "merged", overwritten: [] });

      const merged = { ...theirs, name: "Their day", place: "Ours", timeFrom: "11:00", timeTo: "11:30" };
      expect((await worlds.stored(dayId)).properties).toMatchObject(merged);
      expect(fake.event("work", EXCEPTION).fields).toMatchObject(merged);
      await worlds.pass(bound.a);
      expect((await worlds.stored(dayId)).properties).toMatchObject(merged);
    },
  );

  it.each([{ hidden: true }, { hidden: false }])(
    "finds a day the provider set back to its series, whose rule it knows, hidden: $hidden",
    async ({ hidden }) => {
      const { worlds, bound, seriesId, dayId, fake } = await changedDay();
      const series = (await worlds.stored(seriesId)).properties;
      fake.deleteEvent("work", EXCEPTION);
      if (hidden) fake.putEvent("work", hiddenEvent(fake.event("work", "weekly")));

      await worlds.push(bound, bound.a, dayId);

      const { cancelled, timeFrom, name } = (await worlds.stored(dayId)).properties;
      expect({ cancelled: cancelled ?? null, timeFrom, name }).toEqual({
        cancelled: null,
        timeFrom: "09:00",
        name: "Weekly",
      });
      await worlds.pass(bound.a);
      expect((await worlds.stored(seriesId)).properties).toEqual(series);
    },
  );
});

describe("the member's switch", () => {
  it("starts off again for a member who left with it on and is invited back", async () => {
    const visitor = await newUser();
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await activateMembership(client, world.space, visitor.userId, "editor");
        await setCalendarWriteThrough(client, world.space, visitor.userId, true);
      }),
    );
    const read = () =>
      runAsSystem("test", () =>
        withTransaction(pool, (client) => getCalendarWriteThrough(client, world.space, visitor.userId)),
      );
    expect(await read()).toBe(true);

    await runAsSystem("test", () => leaveSpace(pool, world.space, visitor.userId));
    await runAsSystem("test", () =>
      withTransaction(pool, (client) => activateMembership(client, world.space, visitor.userId, "editor")),
    );

    expect(await read()).toBe(false);
  });
});

describe("the zone of an Event in a space whose zone is not its member's", () => {
  const DAY = "2026-12-10";
  const RANGE = { from: "2026-12-01", to: "2026-12-31", shape: "full" } as const;

  /** A space in America/New_York of a member and an observer in Europe/Prague, each with a calendar `work`. */
  async function newZonedWorld() {
    const owner = await newUser();
    const member = await newUser();
    const observer = await newUser();
    const space = await createSpace(pool, { ownerUserId: owner.userId, name: "Overseas" });
    await setZone(space, owner, "America/New_York");
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await activateMembership(client, space, member.userId, "editor");
        await activateMembership(client, space, observer.userId, "editor");
      }),
    );
    expect(await inTenant(member.tenantId, getSystemTimezone)).toBe("Europe/Prague");
    expect(await inTenant(space, getSystemTimezone)).toBe("America/New_York");
    const fake = provider();
    const accountId = await syncAccountCalendars(pool, member.tenantId, member.userId, fake);
    return { owner, member, observer, space, fake, accountId };
  }
  type ZonedWorld = Awaited<ReturnType<typeof newZonedWorld>>;

  const setZone = (space: string, owner: Member, timezone: string) =>
    updateSpace(pool, { spaceId: space, actorUserId: owner.userId, update: { timezone } });

  /** Creates an Event in the member's calendar in the app and sends it to the provider; answers its remote id. */
  async function createAndPush(zoned: ZonedWorld, properties: Record<string, unknown>): Promise<string> {
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
      [zoned.member.tenantId],
    );
    const created = await inTenant(zoned.member.tenantId, (client) =>
      createEventInCalendar(client, { properties }, idRow.parse(rows[0]).id, {
        writer: USER_WRITER,
        actingUserId: zoned.member.userId,
      }),
    );
    expect(
      await runInTenant(zoned.member.tenantId, () =>
        handleCalendarEventPushTask(pool, { eventItemId: created.id }, { adapters: zoned.fake.registry() }),
      ),
    ).toEqual({ kind: "sent", operation: "create" });
    const [remote] = zoned.fake.events("work").filter((event) => event.fields.name === properties.name);
    if (remote === undefined) throw new Error("the event was not sent");
    return remote.remoteId;
  }

  async function sync(zoned: ZonedWorld, event: RemoteEvent): Promise<void> {
    zoned.fake.putEvent("work", event);
    await runAccountSyncPass(pool, zoned.member.tenantId, zoned.accountId, zoned.fake);
  }

  async function attachRemote(zoned: ZonedWorld, remoteId: string): Promise<string> {
    const { rows } = await admin.query(
      "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
      [zoned.member.tenantId, remoteId],
    );
    const { eventId } = await attachEventToSpace(pool, {
      userId: zoned.member.userId,
      eventId: idRow.parse(rows[0]).id,
      spaceId: zoned.space,
      projectId: null,
      privateDetails: false,
    });
    return eventId;
  }

  const propertiesOf = async (itemId: string) => {
    const { rows } = await admin.query(
      "SELECT id, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE id = $1",
      [itemId],
    );
    return itemRow.parse(rows[0]).properties;
  };

  /** The start of every Event the tenant's timeline shows, in the tenant's zone. */
  const starts = (tenantId: string) =>
    inTenant(tenantId, async (client) =>
      (await readCalendarTimeline(client, RANGE)).items.flatMap((item) =>
        item.kind === "event" ? [`${item.date} ${item.timeFrom ?? "all day"}`] : [],
      ),
    );

  const instantIn = (zone: string, start: string) =>
    DateTime.fromFormat(start, "yyyy-MM-dd HH:mm", { zone }).toMillis();

  async function editAndPush(zoned: ZonedWorld, eventId: string, patch: Record<string, unknown>) {
    const databaseIdOfEvents = await databaseId(zoned.space, EVENTS_MODULE_ID);
    await runInSpace(zoned.space, { userId: zoned.member.userId, role: "editor" }, () =>
      chokePoint.updateItem(
        { databaseId: databaseIdOfEvents, itemId: eventId, propertiesPatch: patch },
        zoned.member.userId,
        zoned.member.userId,
        USER_WRITER,
      ),
    );
    return runInTenant(zoned.space, () =>
      handleCalendarBoundEventPushTask(pool, { eventItemId: eventId }, { adapters: zoned.fake.registry() }),
    );
  }

  it("is the member's for an Event made in Alldots, in the timeline, the feed and what a change sends", async () => {
    const zoned = await newZonedWorld();
    const remoteId = await createAndPush(zoned, { name: "Call", date: DAY, timeFrom: "10:00", timeTo: "11:00" });
    const writes = zoned.fake.writes.length;

    const eventId = await attachRemote(zoned, remoteId);

    expect(await propertiesOf(eventId)).toMatchObject({ timeFrom: "10:00", timeZone: "Europe/Prague" });
    expect(await starts(zoned.space)).toEqual([`${DAY} 04:00`]);
    const feed = await inTenant(zoned.space, (client) =>
      readSpaceCalendarFeed(client, new Date("2026-12-01T08:00:00Z")),
    );
    expect(feed).toContain("DTSTART:20261210T090000Z");
    expect(zoned.fake.writes).toHaveLength(writes);

    expect(await editAndPush(zoned, eventId, { name: "Weekly call" })).toEqual({ kind: "sent", operation: "update" });
    expect(zoned.fake.event("work", remoteId).fields).toMatchObject({
      name: "Weekly call",
      date: DAY,
      timeFrom: "10:00",
      timeTo: "11:00",
      timeZone: "Europe/Prague",
    });

    await editAndPush(zoned, eventId, { timeFrom: "11:00", timeTo: "12:00" });
    expect(zoned.fake.event("work", remoteId).fields).toMatchObject({
      date: DAY,
      timeFrom: "17:00",
      timeTo: "18:00",
      timeZone: "Europe/Prague",
    });
    expect(await starts(zoned.space)).toEqual([`${DAY} 11:00`]);
  });

  it("is the one its provider got it in, not the member's own after that changed", async () => {
    const zoned = await newZonedWorld();
    const remoteId = await createAndPush(zoned, { name: "Call", date: DAY, timeFrom: "10:00", timeTo: "11:00" });
    const settings = await inTenant(zoned.member.tenantId, async (client) => ({
      databaseId: await getSystemSettingsDatabaseId(client),
      itemId: await getSystemSettingsItemId(client),
    }));
    await runInTenant(zoned.member.tenantId, () =>
      chokePoint.updateItem({ ...settings, propertiesPatch: { timezone: "Asia/Tokyo" } }),
    );
    expect(await inTenant(zoned.member.tenantId, getSystemTimezone)).toBe("Asia/Tokyo");

    const eventId = await attachRemote(zoned, remoteId);

    expect(await propertiesOf(eventId)).toMatchObject({ timeFrom: "10:00", timeZone: "Europe/Prague" });
  });

  it.each([{ seriesZone: null }, { seriesZone: "Europe/London" }])(
    "keeps the instants of a series in zone $seriesZone and of its exception without a zone",
    async ({ seriesZone }) => {
      const zoned = await newZonedWorld();
      const at = { timeFrom: "09:00", timeTo: "09:30" };
      zoned.fake.putEvent(
        "work",
        remoteEvent("swim", {
          name: "Swim",
          date: "2026-12-02",
          ...at,
          timeZone: seriesZone,
          recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
        }),
      );
      await sync(
        zoned,
        remoteEvent(
          "swim-1",
          {
            name: "Swim (late)",
            date: "2026-12-09",
            timeFrom: "12:00",
            timeTo: "12:30",
            recurrenceId: "2026-12-09T09:00",
          },
          { seriesRemoteId: "swim" },
        ),
      );
      const zone = seriesZone ?? "Europe/Prague";

      await attachRemote(zoned, "swim");

      const expected = [
        "2026-12-02 09:00",
        "2026-12-09 12:00",
        "2026-12-16 09:00",
        "2026-12-23 09:00",
        "2026-12-30 09:00",
      ];
      expect((await starts(zoned.space)).map((start) => instantIn("America/New_York", start))).toEqual(
        expected.map((start) => instantIn(zone, start)),
      );
    },
  );

  it.each([
    { prague: ["10:00", "11:00"], later: { timeFrom: "05:00", timeTo: "06:00" }, laterInPrague: "11:00" },
    // The day before in New York.
    { prague: ["01:00", "02:00"], later: { timeFrom: "20:00", timeTo: "21:00" }, laterInPrague: "02:00" },
  ])(
    "stays with the stored occurrences and the split of a series made at $prague.0 in Alldots",
    async ({ prague: [timeFrom, timeTo], later, laterInPrague }) => {
      const zoned = await newZonedWorld();
      const remoteId = await createAndPush(zoned, {
        name: "Swim",
        date: "2026-12-02",
        timeFrom,
        timeTo,
        recurrence: { kind: "weekdays", days: ["wed"] },
      });
      const seriesId = await attachRemote(zoned, remoteId);
      const asUser = <T>(userId: string, work: (client: PoolClient) => Promise<T>) =>
        runInSpace(zoned.space, { userId, role: "editor" }, () => withTransaction(pool, work));
      const instants = async () =>
        (await starts(zoned.space)).map((start) => instantIn("America/New_York", start)).sort((a, b) => a - b);
      const inPrague = (days: string[], time: string) =>
        days.map((day) => instantIn("Europe/Prague", `2026-12-${day} ${time}`));
      const weeks = ["02", "09", "16", "23", "30"];
      expect(await instants()).toEqual(inPrague(weeks, timeFrom ?? ""));

      for (const occurrenceDate of ["2026-12-09", "2026-12-23"]) {
        const { created } = await asUser(zoned.member.userId, (client) =>
          materializeEventOccurrence(client, {
            seriesId,
            occurrenceDate,
            options: { writer: USER_WRITER, actingUserId: zoned.member.userId },
          }),
        );
        expect(created).toBe(true);
      }
      expect(await instants()).toEqual(inPrague(weeks, timeFrom ?? ""));

      await editAndPush(zoned, seriesId, later);
      expect(await instants()).toEqual(inPrague(weeks, laterInPrague));

      await runAsSystem("test", () => leaveSpace(pool, zoned.space, zoned.member.userId));
      await asUser(zoned.observer.userId, (client) =>
        splitEventSeries(client, {
          seriesId,
          from: "2026-12-16",
          to: "2026-12-17",
          userId: zoned.observer.userId,
        }),
      );
      expect(await instants()).toEqual(inPrague(["02", "09", "17", "24", "31"], laterInPrague));
    },
  );

  it("is the space's for a time given in the space to an all-day Event, also after the space's zone changed", async () => {
    const zoned = await newZonedWorld();
    await sync(zoned, remoteEvent("trip", { name: "Trip", date: DAY }, { icalUid: "trip@provider.example" }));
    const eventId = await attachRemote(zoned, "trip");
    const observerFake = provider();
    const copy = remoteEvent("trip-b", { name: "Trip", date: DAY }, { icalUid: "trip@provider.example" });
    observerFake.putEvent("work", copy);
    const observerAccount = await syncAccountCalendars(
      pool,
      zoned.observer.tenantId,
      zoned.observer.userId,
      observerFake,
    );
    const { rows } = await admin.query(
      "SELECT role FROM space_event_bindings WHERE event_id = $1 AND user_id = $2 AND state = 'active'",
      [eventId, zoned.observer.userId],
    );
    expect(z.array(z.object({ role: z.string() })).parse(rows)).toEqual([{ role: "observer" }]);
    const sent = () => zoned.fake.event("work", "trip").fields;
    /** The observer's calendar shows what the provider got, as a shared calendar does. */
    const observe = async () => {
      observerFake.putEvent("work", { ...copy, etag: `"${randomUUID()}"`, sequence: null, fields: sent() });
      await runAccountSyncPass(pool, zoned.observer.tenantId, observerAccount, observerFake);
    };

    await editAndPush(zoned, eventId, { timeFrom: "10:00", timeTo: "11:00" });
    expect(sent()).toMatchObject({ date: DAY, timeFrom: "10:00", timeZone: "America/New_York" });
    await editAndPush(zoned, eventId, { timeFrom: "12:00", timeTo: "13:00" });
    expect(sent()).toMatchObject({ date: DAY, timeFrom: "12:00", timeZone: "America/New_York" });

    await setZone(zoned.space, zoned.owner, "Asia/Tokyo");
    await editAndPush(zoned, eventId, { timeFrom: "15:00", timeTo: "16:00" });
    expect(sent()).toMatchObject({ date: DAY, timeFrom: "15:00", timeZone: "Asia/Tokyo" });
    await observe();
    expect(await starts(zoned.space)).toEqual([`${DAY} 15:00`]);
  });

  it("is an Event's own when it has one, and none for an all-day Event", async () => {
    const zoned = await newZonedWorld();
    zoned.fake.putEvent("work", remoteEvent("fair", { name: "Fair", date: DAY }));
    await sync(
      zoned,
      remoteEvent("flight", { name: "Flight", date: DAY, timeFrom: "09:00", timeTo: "10:00", timeZone: "Asia/Tokyo" }),
    );
    const flightId = await attachRemote(zoned, "flight");
    const fairId = await attachRemote(zoned, "fair");
    expect((await propertiesOf(fairId)).timeZone ?? null).toBeNull();

    await editAndPush(zoned, flightId, { place: "Gate 4" });
    await editAndPush(zoned, fairId, { place: "Hall 2" });

    expect(zoned.fake.event("work", "flight").fields).toMatchObject({
      place: "Gate 4",
      timeFrom: "09:00",
      timeZone: "Asia/Tokyo",
    });
    expect(zoned.fake.event("work", "fair").fields).toMatchObject({
      place: "Hall 2",
      date: DAY,
      timeFrom: null,
      timeZone: null,
    });
  });
});

const DAY = "2026-12-09";
const OTHER_DAY = "2026-12-16";
const START = `${DAY}T09:00`;

describe("the push of one day of a series that stopped", () => {
  let worlds: ReturnType<typeof boundEventWorlds>;

  beforeAll(() => {
    worlds = boundEventWorlds(admin, pool);
  });

  /** `a`'s weekly series in a space with one day opened. */
  async function openedDay(): Promise<{ bound: BoundWorld; seriesId: string; itemId: string }> {
    const bound = await worlds.newWorld();
    const seriesId = await worlds.attachRemote(bound, bound.a, weekly("weekly"));
    const { item } = await worlds.openOccurrence(bound, bound.a, seriesId, DAY);
    return { bound, seriesId, itemId: item.id };
  }

  /** The stops of a push, each after the provider's write; `passes` is whether a sync pass runs before the repeat. */
  const STOPS = [
    { stop: "before its answer was read", store: null, passes: false },
    { stop: "before its answer was read, with a pass before the repeat", store: null, passes: true },
    { stop: "before the member's tenant", store: "member" as const, passes: false },
    { stop: "before the member's tenant, with a pass before the repeat", store: "member" as const, passes: true },
    { stop: "before the space", store: "space" as const, passes: false },
    { stop: "before the space, with a pass before the repeat", store: "space" as const, passes: true },
  ];

  async function stopPush(bound: BoundWorld, itemId: string, stop: (typeof STOPS)[number]): Promise<void> {
    if (stop.store === null) {
      bound.a.fake.beforeNextPutAnswer = () => Promise.reject(new CalendarSyncProviderError("providerUnavailable"));
    }
    mocks.failNextDayStore = stop.store;
    await expect(worlds.push(bound, bound.a, itemId)).rejects.toThrow();
    expect(mocks.failNextDayStore).toBeNull();
    if (stop.passes) await worlds.pass(bound.a);
  }

  /** A repeated push and a full pass leave the space and the provider as they are. */
  async function expectSettled(bound: BoundWorld, ids: readonly string[], itemId: string): Promise<void> {
    const stored = () => Promise.all(ids.map((id) => worlds.stored(id)));
    const [before, events] = [await stored(), bound.a.fake.events("work")];
    await worlds.forgetCursors(bound.a);
    await worlds.pass(bound.a);
    await worlds.push(bound, bound.a, itemId);
    expect(await stored()).toEqual(before);
    expect(bound.a.fake.events("work")).toEqual(events);
    expect((await worlds.pushes(bound)).filter((row) => row.status !== "sent")).toEqual([]);
  }

  it.each(STOPS)("$stop writes one exception, which the item becomes", async (stop) => {
    const { bound, seriesId, itemId } = await openedDay();
    await worlds.edit(bound, bound.a, itemId, { timeFrom: "14:00", timeTo: "14:30" });
    await stopPush(bound, itemId, stop);

    await worlds.push(bound, bound.a, itemId);

    const exceptions = bound.a.fake.events("work").filter((event) => event.seriesRemoteId === "weekly");
    expect(exceptions.map(({ fields }) => fields)).toMatchObject([{ timeFrom: "14:00", recurrenceId: START }]);
    expect((await worlds.occurrencesOf(seriesId)).map((item) => item.id)).toEqual([itemId]);
    expect((await worlds.stored(itemId)).properties).toMatchObject({
      timeFrom: "14:00",
      recurrenceId: START,
      occurrenceDate: null,
    });
    expect((await worlds.boundStates(bound.a)).filter((state) => state.spaceEventId === itemId)).toHaveLength(1);
    await expectSettled(bound, [seriesId, itemId], itemId);
  });

  it.each(STOPS)("$stop excludes a cancelled day once", async (stop) => {
    const { bound, seriesId, itemId } = await openedDay();
    await worlds.trash(bound, bound.a, itemId);
    await stopPush(bound, itemId, stop);

    // A first repeat with the version the stop left behind is refused, and a pass brings the new one.
    if ((await worlds.push(bound, bound.a, itemId))?.kind === "waiting") {
      await worlds.pass(bound.a);
      await worlds.push(bound, bound.a, itemId);
    }

    expect(bound.a.fake.event("work", "weekly").fields.exceptionDates).toEqual([START]);
    expect((await worlds.stored(seriesId)).properties.exceptionDates).toEqual([START]);
    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    await expectSettled(bound, [seriesId, itemId], itemId);
    // A later push of the series keeps the day excluded.
    await worlds.edit(bound, bound.a, seriesId, { place: "Room C" });
    await worlds.push(bound, bound.a, seriesId);
    expect(bound.a.fake.event("work", "weekly").fields).toMatchObject({ place: "Room C", exceptionDates: [START] });
  });

  it("before the member's tenant writes no second item for a day that was trashed since", async () => {
    const { bound, seriesId, itemId } = await openedDay();
    await worlds.edit(bound, bound.a, itemId, { timeFrom: "14:00", timeTo: "14:30" });
    await stopPush(bound, itemId, { stop: "", store: "member", passes: false });
    await worlds.trash(bound, bound.a, itemId);
    await worlds.pass(bound.a);

    expect(await worlds.push(bound, bound.a, itemId)).toEqual({ kind: "sent", operation: "delete" });

    expect(await worlds.occurrencesOf(seriesId)).toEqual([]);
    expect(bound.a.fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toEqual([]);
    expect((await worlds.boundStates(bound.a)).map((state) => state.remoteId)).toEqual(["weekly"]);
  });

  it("before the space has its item marked by the repeat that merges a newer version of the exception", async () => {
    const { bound, itemId } = await openedDay();
    const { fake } = bound.a;
    await worlds.edit(bound, bound.a, itemId, { timeFrom: "14:00", timeTo: "14:30" });
    await stopPush(bound, itemId, { stop: "", store: "space", passes: false });
    const sent = fake.event("work", `weekly@${START}`);
    fake.putEvent("work", { ...sent, etag: '"newer"', fields: { ...sent.fields, place: "Room 9" } });

    expect(await worlds.push(bound, bound.a, itemId)).toEqual({ kind: "merged", overwritten: [] });

    expect((await worlds.stored(itemId)).properties).toMatchObject({
      timeFrom: "14:00",
      place: "Room 9",
      recurrenceId: START,
      occurrenceDate: null,
    });
  });

  it("after the provider cancelled its own exception's day sends the restore as a new exception", async () => {
    const bound = await worlds.newWorld();
    const { fake } = bound.a;
    const seriesId = await worlds.attachRemote(bound, bound.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    await worlds.trash(bound, bound.a, exception.id);
    // The first store keeps the member's own values of the day, before the exception is deleted.
    mocks.memberStoresBefore = 1;
    await stopPush(bound, exception.id, { stop: "", store: "member", passes: false });
    expect(fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toEqual([]);
    // As the providers do, the series excludes the day of the deleted exception.
    fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }));
    await worlds.restore(bound, bound.a, exception.id);

    expect(await worlds.push(bound, bound.a, exception.id)).toEqual({ kind: "superseded" });
    await worlds.push(bound, bound.a, exception.id);

    expect(fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toHaveLength(1);
    expect((await worlds.stored(exception.id)).properties).toMatchObject({ timeFrom: "10:00", recurrenceId: START });
  });

  it("before the space brings a restored day back that the provider's deletion had cancelled", async () => {
    const bound = await worlds.newWorld();
    const { fake } = bound.a;
    const seriesId = await worlds.attachRemote(bound, bound.a, weekly("weekly"), {
      others: [exceptionOf("weekly", DAY)],
    });
    const [exception] = await worlds.occurrencesOf(seriesId);
    if (exception === undefined) throw new Error("The series has no exception");
    fake.deleteEvent("work", `weekly-${DAY}`);
    fake.putEvent("work", weekly("weekly", { exceptionDates: [START] }));
    await worlds.pass(bound.a);
    expect((await worlds.stored(exception.id)).properties.cancelled).toBe(true);
    await worlds.trash(bound, bound.a, exception.id);
    await worlds.push(bound, bound.a, exception.id);
    await worlds.restore(bound, bound.a, exception.id);
    mocks.failNextDayStore = "space";
    await expect(worlds.push(bound, bound.a, exception.id)).rejects.toThrow("injected failure");

    await worlds.push(bound, bound.a, exception.id);

    expect((await worlds.stored(exception.id)).properties).toMatchObject({ cancelled: null, recurrenceId: START });
    expect(fake.events("work").filter((event) => event.seriesRemoteId === "weekly")).toHaveLength(1);
    await expectSettled(bound, [seriesId, exception.id], exception.id);
  });
});

it("a push of a series that read it before one of its days was cancelled does not give the day back", async () => {
  const worlds = boundEventWorlds(admin, pool);
  const bound = await worlds.newWorld();
  const { a } = bound;
  const seriesId = await worlds.attachRemote(bound, a, weekly("weekly"));
  const { item } = await worlds.openOccurrence(bound, a, seriesId, DAY);
  await worlds.edit(bound, a, seriesId, { place: "Room C" });
  await worlds.trash(bound, a, item.id);
  mocks.beforeNextPlan = async () =>
    expect(await worlds.push(bound, a, item.id)).toEqual({ kind: "sent", operation: "delete" });

  expect(await worlds.push(bound, a, seriesId)).toEqual({ kind: "superseded" });

  expect(a.fake.event("work", "weekly").fields).toMatchObject({ place: "Room A", exceptionDates: [START] });
  expect(await worlds.push(bound, a, seriesId)).toEqual({ kind: "sent", operation: "update" });
  expect(a.fake.event("work", "weekly").fields).toMatchObject({ place: "Room C", exceptionDates: [START] });
});

/** An account of the member at a provider's stand-in, and what that holds of the weekly series. */
interface SeriesAccount {
  seriesRemoteId: string;
  accountId: string;
  /** The adapters the sync and the push use; the production ones when absent. */
  adapters?: CalendarSyncAdapterRegistry;
  /** The changed days, as `<original start> -> <start>`, and the excluded ones, as local starts. */
  held: () => { exceptions: string[]; excluded: string[] };
  close: () => Promise<void>;
}

const localStart = (value: string) => value.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)00$/, "$1-$2-$3T$4:$5");

async function calDavAccount(member: Member): Promise<SeriesAccount> {
  const { adapters, vevents, close } = await startCalDavSeries();
  return {
    seriesRemoteId: CALDAV_SERIES_ID,
    accountId: await syncAccountCalendars(pool, member.tenantId, member.userId, { registry: () => adapters }),
    adapters,
    held: () => {
      const valuesOf = (vevent: string[], name: string) =>
        linesOf(vevent, name).flatMap((line) =>
          line
            .slice(line.lastIndexOf(":") + 1)
            .split(",")
            .map(localStart),
        );
      return {
        exceptions: vevents()
          .filter((vevent) => linesOf(vevent, "RECURRENCE-ID").length > 0)
          .map((vevent) => `${valuesOf(vevent, "RECURRENCE-ID").join()} -> ${valuesOf(vevent, "DTSTART").join()}`),
        excluded: vevents().flatMap((vevent) => valuesOf(vevent, "EXDATE")),
      };
    },
    close,
  };
}

async function googleAccount(member: Member): Promise<SeriesAccount> {
  const google = new GoogleSeriesProvider();
  useCalendarHttpProviders(pool, google);
  return {
    seriesRemoteId: google.seriesId,
    accountId: await syncHttpCalendarAccount(pool, member.tenantId, "google"),
    held: () => google.held(),
    close: async () => useCalendarHttpProviders(pool, null),
  };
}

describe.each([
  { provider: "CalDAV", accountOf: calDavAccount },
  { provider: "Google", accountOf: googleAccount },
])("one day of a series in a $provider calendar", ({ accountOf }) => {
  it("arrives there as an exception when moved, and excluded when cancelled, and a full pass keeps the space", async () => {
    const worlds = boundEventWorlds(admin, pool);
    const bound = await worlds.newWorld();
    const account = await accountOf(bound.a);
    try {
      const options = account.adapters === undefined ? {} : { adapters: account.adapters };
      const pass = () =>
        runInTenant(bound.a.tenantId, () =>
          handleCalendarAccountSyncTask(pool, { accountItemId: account.accountId }, options),
        );
      const pushOf = (eventItemId: string) =>
        runInTenant(bound.space, () => handleCalendarBoundEventPushTask(pool, { eventItemId }, options));
      const { rows } = await admin.query(
        "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
        [bound.a.tenantId, account.seriesRemoteId],
      );
      const seriesId = await worlds.attach(bound, bound.a, idRow.parse(rows[0]).id);
      const { item: movedDay } = await worlds.openOccurrence(bound, bound.a, seriesId, DAY);
      const { item: cancelledDay } = await worlds.openOccurrence(bound, bound.a, seriesId, OTHER_DAY);
      await worlds.edit(bound, bound.a, movedDay.id, { timeFrom: "14:00", timeTo: "14:30" });

      expect(await pushOf(movedDay.id)).toEqual({ kind: "sent", operation: "update" });
      expect(account.held()).toEqual({ exceptions: [`${START} -> ${DAY}T14:00`], excluded: [] });

      expect(await pass()).toMatchObject({ kind: "applied" });
      await worlds.trash(bound, bound.a, cancelledDay.id);
      expect(await pushOf(cancelledDay.id)).toEqual({ kind: "sent", operation: "delete" });
      const held = { exceptions: [`${START} -> ${DAY}T14:00`], excluded: [`${OTHER_DAY}T09:00`] };
      expect(account.held()).toEqual(held);

      const stored = () => Promise.all([seriesId, movedDay.id, cancelledDay.id].map((id) => worlds.stored(id)));
      const before = await stored();
      expect(before).toMatchObject([
        { deleted: false, properties: { exceptionDates: [`${OTHER_DAY}T09:00`] } },
        { deleted: false, properties: { timeFrom: "14:00", recurrenceId: START, occurrenceDate: null } },
        { deleted: true },
      ]);
      await worlds.forgetCursors(bound.a);
      expect(await pass()).toMatchObject({ kind: "applied" });
      expect(await stored()).toEqual(before);
      expect(await worlds.occurrencesOf(seriesId)).toHaveLength(1);
      expect(account.held()).toEqual(held);
    } finally {
      await account.close();
    }
  });
});

describeDaysOfCalDavSeries("space", () => ({ admin, pool }));

it("a cancelled day whose push ends after a merge of its CalDAV series leaves the merged version", async () => {
  const s = await syncedCalDavSeries(admin, pool, "space");
  try {
    const dayId = await s.open(DAY);
    const { etag: read } = await s.state(s.seriesId);
    await s.edit(s.seriesId, { name: "Weekly review" });
    await s.trash(dayId);
    // Bound to this scope: the push it interrupts runs in the member's tenant.
    mocks.beforeNextDayStore = AsyncResource.bind(async () => {
      // The member's app writes the resource with a day of its own, on what the cancelled day's push left there.
      const [current = []] = s.vevents();
      s.put(
        current.filter((line) => !/^(UID|DTSTAMP)/.test(line)).map((line) => line.replace("Room A", "Room 9")),
        movedDay(OTHER_DAY),
      );
      expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
    });

    expect(await s.push(dayId)).toEqual({ kind: "sent", operation: "delete" });

    expect(mocks.beforeNextDayStore).toBeNull();
    const merged = { name: "Weekly review", place: "Room 9", exceptionDates: [START] };
    expect(await s.state(s.seriesId)).toMatchObject({ etag: read, base_snapshot: { fields: merged } });
    expect(await s.pass()).toMatchObject({ kind: "applied" });
    expect(await s.properties(s.seriesId)).toMatchObject(merged);
    expect((await s.worlds.occurrencesOf(s.seriesId)).map(({ properties }) => properties.timeFrom)).toEqual(["15:00"]);
  } finally {
    await s.close();
  }
});

it("a version is left to a merge only while the state holds what was read of it, not a later one with its ETag", async () => {
  const s = await syncedCalDavSeries(admin, pool, "space");
  try {
    const { tenantId } = s.bound.a;
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id FROM bound_event_remote_state WHERE tenant_id = $1 AND space_event_id = $2",
      [tenantId, s.seriesId],
    );
    const calendarItemId = idRow.parse(rows[0]).id;
    const states = () => inTenant(tenantId, (client) => listBoundEventRemoteStates(client, [calendarItemId]));
    const [read] = await states();
    if (read === undefined) throw new Error("The series has no state");
    s.put(WEEKLY, movedDay(DAY));
    await s.edit(s.seriesId, { name: "Weekly review" });
    expect(await s.push(s.seriesId)).toEqual({ kind: "merged", overwritten: [] });
    const [merged] = await states();
    if (merged === undefined) throw new Error("The series has no state");
    expect(merged.etag).toBe(read.etag);
    const leave = (version: typeof read) =>
      inTenant(tenantId, (client) => leaveVersionToMerge(client, version, { ...version.baseSnapshot, left: true }));

    expect(await leave(read)).toBe(0);
    expect(await states()).toEqual([merged]);
    expect(await leave(merged)).toBe(1);
    expect(await states()).toEqual([{ ...merged, etag: null, baseSnapshot: { ...merged.baseSnapshot, left: true } }]);
  } finally {
    await s.close();
  }
});
