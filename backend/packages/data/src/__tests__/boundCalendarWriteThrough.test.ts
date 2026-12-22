import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace } from "../calendar/calendarBinding.js";
import { handleCalendarBoundEventPushTask } from "../calendar/sync/boundEventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, setRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership, getCalendarWriteThrough, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { leaveSpace } from "../tenancy/spaceMembers.js";
import { FakeCalendarProvider, remoteEvent, syncAccountCalendars } from "../testSupport/accountCalendarFixture.js";
import {
  CalendarHttpProviders,
  GOOGLE_REMINDERS,
  GRAPH_HTML_BODY,
  syncHttpCalendarAccount,
  useCalendarHttpProviders,
} from "../testSupport/calendarHttpProviders.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A bound space Event's changes written through the member's account calendar: who may change the Event, the member's
// switch, the push and its conflicts, private details, the deletion of the Event, a push repeated after a failure, and
// what a push leaves alone of the member's event at Microsoft and Google.

const mocks = vi.hoisted(() => ({ failNextOutcome: false }));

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

describe.each([
  {
    provider: "graph" as const,
    remoteId: "graph-review",
    renamed: { subject: "Renamed" },
    described: { body: { contentType: "text", content: "Agenda" } },
    moved: { location: { displayName: "Room 9", address: { city: "Brno" } } },
    kept: { body: { contentType: "html", content: GRAPH_HTML_BODY }, reminderMinutesBeforeStart: 15 },
  },
  {
    provider: "google" as const,
    remoteId: "google-dentist",
    renamed: { summary: "Renamed" },
    described: { description: "Agenda" },
    moved: { location: "Room 9" },
    kept: { description: "<b>Bring</b> the card", reminders: GOOGLE_REMINDERS },
  },
])("a push to a $provider account", ({ provider: name, remoteId, renamed, described, moved, kept }) => {
  let providers: CalendarHttpProviders;

  beforeEach(() => {
    providers = new CalendarHttpProviders();
    useCalendarHttpProviders(pool, providers);
  });

  afterEach(() => useCalendarHttpProviders(pool, null));

  const stored = () => (name === "graph" ? providers.graphEvent : providers.googleEvent);

  /** The provider's event attached to the space by a new editor with the switch on. */
  async function attached(privateDetails: boolean): Promise<{ member: Member; eventId: string }> {
    const member = await newUser();
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await activateMembership(client, world.space, member.userId, "editor");
        await setCalendarWriteThrough(client, world.space, member.userId, true);
      }),
    );
    await syncHttpCalendarAccount(pool, member.tenantId, name);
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
    return { member, eventId };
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
