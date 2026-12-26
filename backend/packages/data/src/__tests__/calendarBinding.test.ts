import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { attachEventToSpace, removePersonalItems, type AttachEventToSpaceInput } from "../calendar/calendarBinding.js";
import { insertActiveSpaceEventBinding, listEventBindings } from "../calendar/calendarBindingStore.js";
import { CALENDAR_MODULE_ID } from "../calendar/calendarModuleId.js";
import { CALENDARS_MODULE_ID } from "../seed/calendarsKeys.js";
import { createInvitation } from "../calendar/__tests__/invitationFixtures.js";
import { calendarEventPushJobKey } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { handleCalendarEventPushTask } from "../calendar/sync/eventPushJob.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { createDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationWithClient, setRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { readPageMarkdown } from "../docs/pageMarkdown.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSpace } from "../tenancy/createSpace.js";
import { activateMembership } from "../tenancy/membershipsStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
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
import { guestMails, inviteGuestByEmail, recordGuestAnswer } from "../testSupport/eventGuestFixture.js";
import { holdTransaction, outcomeOf } from "../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { appendPageText, writeFirstPageText, writePageTextBlocks } from "../testSupport/pageFixtures.js";
import {
  changeSeriesDay,
  inviteGuest,
  holdRemoteState,
  linkFromJournal,
  linkNewItem,
  linkSeries,
  makeAttendee,
  openSeriesDay,
  OWN_DAY_CHANGES,
  SERIES_DAY_STATES,
} from "../testSupport/seriesDayFixture.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// Attaching an Event of a member's account calendar to a space: what moves, what is refused, the retry after a failure
// between the two tenants, the sync that applies a bound remote event to its space Event and the memberships that end a binding.

const mocks = vi.hoisted(() => ({ failNextBind: false }));

vi.mock("../calendar/sync/calendarSyncStore.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../calendar/sync/calendarSyncStore.js")>();
  return {
    ...original,
    bindEventRemoteStates: async (...args: Parameters<typeof original.bindEventRemoteStates>) => {
      if (mocks.failNextBind) {
        mocks.failNextBind = false;
        throw new Error("injected failure between the space and the personal transaction");
      }
      return original.bindEventRemoteStates(...args);
    },
  };
});

const USER_WRITER = { writerKind: "user" } as const;

interface Member {
  userId: string;
  tenantId: string;
}

interface World {
  space: string;
  editor: Member;
  viewer: Member;
  outsider: Member;
  projectId: string;
  /** Personal Event ids by the remote id they came from, or the name of a local Event. */
  events: Map<string, string>;
  eventsDatabaseId: string;
  fake: FakeCalendarProvider;
  accountId: string;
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

async function newSpace(
  ownerUserId: string,
  members: ReadonlyArray<{ userId: string; role: "editor" | "viewer" }> = [],
) {
  const id = await createSpace(pool, { ownerUserId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      for (const member of members) await activateMembership(client, id, member.userId, member.role);
    }),
  );
  return id;
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

const inSpace = <T>(spaceId: string, userId: string, role: "owner" | "editor", fn: () => Promise<T>): Promise<T> =>
  runInSpace(spaceId, { userId, role }, fn);

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  fake.addCalendar({ remoteId: "holidays", url: null, name: "Holidays", color: null, readOnly: true, ctag: null });
  fake.putEvent(
    "work",
    remoteEvent("lunch", {
      name: "Lunch",
      date: "2026-11-26",
      timeFrom: "12:00",
      timeTo: "13:00",
      place: "Canteen",
      description: "Bring the slides",
      url: "https://example.test/lunch",
      alertMinutes: 15,
    }),
  );
  for (const id of ["private", "retry", "synced", "invited", "linked", "refused"]) {
    fake.putEvent("work", remoteEvent(id, { name: id, date: "2026-11-27", timeFrom: "09:00", timeTo: "10:00" }));
  }
  fake.putEvent(
    "work",
    remoteEvent("standup", {
      name: "Standup",
      date: "2026-11-18",
      timeFrom: "09:00",
      timeTo: "09:15",
      timeZone: "America/New_York",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      exceptionDates: ["2026-12-02T09:00"],
    }),
  );
  fake.putEvent(
    "work",
    remoteEvent(
      "standup-2026-11-25",
      {
        name: "Standup (late)",
        date: "2026-11-25",
        timeFrom: "10:00",
        timeTo: "10:15",
        timeZone: "America/New_York",
        recurrenceId: "2026-11-25T09:00",
      },
      { seriesRemoteId: "standup" },
    ),
  );
  fake.putEvent("holidays", remoteEvent("new-year", { name: "New Year", date: "2027-01-01" }));
  return fake;
}

const idRow = z.object({ id: z.uuid() });

async function personalEventByRemoteId(remoteId: string): Promise<string> {
  const { rows } = await admin.query(
    "SELECT event_item_id AS id FROM event_remote_state WHERE tenant_id = $1 AND remote_id = $2",
    [world.editor.tenantId, remoteId],
  );
  return idRow.parse(rows[0]).id;
}

const countRow = z.object({ n: z.number() });

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await admin.query(sql, params);
  return countRow.parse(rows[0]).n;
}

const spaceEvents = (spaceId: string) =>
  admin
    .query(
      `SELECT id, properties FROM items WHERE tenant_id = $1 AND deleted_at IS NULL
          AND database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events')
        ORDER BY properties->>'name', id`,
      [spaceId],
    )
    .then(({ rows }) => z.array(z.object({ id: z.uuid(), properties: z.record(z.string(), z.unknown()) })).parse(rows));

async function memberValues(spaceId: string, userId: string, itemId: string): Promise<Record<string, unknown>> {
  const { rows } = await admin.query(
    `SELECT p.key, m.value FROM member_property_values m JOIN properties p ON p.id = m.property_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.item_id = $3`,
    [spaceId, userId, itemId],
  );
  return Object.fromEntries(
    z
      .array(z.object({ key: z.string(), value: z.unknown() }))
      .parse(rows)
      .map((r) => [r.key, r.value]),
  );
}

async function edgeCount(tenantId: string, a: string, b: string): Promise<number> {
  return count(
    `SELECT count(*)::int AS n FROM item_relations WHERE tenant_id = $1
        AND ((item_a = $2 AND item_b = $3) OR (item_a = $3 AND item_b = $2))`,
    [tenantId, a, b],
  );
}

/** Rows that an attach changes in either tenant, to show that a refusal changed nothing. */
async function footprint(): Promise<unknown> {
  return {
    personalItems: await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1", [world.editor.tenantId]),
    personalStates: await count("SELECT count(*)::int AS n FROM event_remote_state WHERE tenant_id = $1", [
      world.editor.tenantId,
    ]),
    bound: await count("SELECT count(*)::int AS n FROM bound_event_remote_state WHERE tenant_id = $1", [
      world.editor.tenantId,
    ]),
    spaceItems: await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1", [world.space]),
    bindings: await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE tenant_id = $1", [world.space]),
  };
}

function attach(eventId: string, overrides: Partial<AttachEventToSpaceInput> = {}) {
  return attachEventToSpace(pool, {
    userId: world.editor.userId,
    eventId,
    spaceId: world.space,
    projectId: null,
    privateDetails: false,
    ...overrides,
  });
}

/** Links a new task to the personal Event as its action item. */
async function linkActionItem(client: PoolClient, eventItemId: string): Promise<void> {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  const property = await getPropertyByKey(client, world.eventsDatabaseId, "actionItems");
  if (!tasks || !property) throw new Error("Missing Events.actionItems");
  const task = await createItemWithClient(client, { databaseId: tasks.id, properties: { name: "Follow up" } });
  await createRelationWithClient(client, {
    relationPropertyId: property.id,
    callerItemId: eventItemId,
    targetItemId: task.id,
  });
}

async function clearJobs(): Promise<void> {
  await admin.query("DELETE FROM graphile_worker._private_jobs");
}

async function pushJobs(eventIds: string[]): Promise<number> {
  return count("SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE key = ANY($1::text[])", [
    eventIds.map(calendarEventPushJobKey),
  ]);
}

describe("attaching an account calendar Event to a space", () => {
  beforeAll(async () => {
    admin = getTestPool();
    await resetDatabase(admin);
    pool = await createRuntimeRolePool(admin, "alldots_data");
    chokePoint = createChokePoint(pool);
    const editor = await newUser();
    const viewer = await newUser();
    const outsider = await newUser();
    const space = await newSpace(editor.userId, [{ userId: viewer.userId, role: "viewer" }]);
    const fake = provider();
    const accountId = await syncAccountCalendars(pool, editor.tenantId, editor.userId, fake);
    const projectsDatabase = await databaseId(space, PROJECTS_MODULE_ID);
    const project = await inSpace(space, editor.userId, "owner", () =>
      chokePoint.createItem({ databaseId: projectsDatabase, properties: { name: "Plan" } }),
    );
    const eventsDatabaseId = await databaseId(editor.tenantId, EVENTS_MODULE_ID);
    world = {
      space,
      editor,
      viewer,
      outsider,
      projectId: project.id,
      events: new Map(),
      eventsDatabaseId,
      fake,
      accountId,
    };
    for (const remoteId of ["lunch", "private", "retry", "synced", "invited", "linked", "refused", "standup"]) {
      world.events.set(remoteId, await personalEventByRemoteId(remoteId));
    }
    world.events.set("exception", await personalEventByRemoteId("standup-2026-11-25"));
    world.events.set("holiday", await personalEventByRemoteId("new-year"));
  }, 120_000);

  afterAll(async () => {
    await pool.end();
  });

  it("moves a single Event into the space with its shared content, personal values and project", async () => {
    const lunch = world.events.get("lunch")!;
    await runInTenant(world.editor.tenantId, () =>
      chokePoint.updateItem(
        { databaseId: world.eventsDatabaseId, itemId: lunch, propertiesPatch: { travelMinutes: 20 } },
        world.editor.userId,
        world.editor.userId,
        USER_WRITER,
      ),
    );
    await clearJobs();

    const result = await attach(lunch, { projectId: world.projectId });

    expect(result.spaceId).toBe(world.space);
    const events = (await spaceEvents(world.space)).filter((event) => event.properties.name === "Lunch");
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event?.id).toBe(result.eventId);
    expect(event?.properties).toMatchObject({
      name: "Lunch",
      date: "2026-11-26",
      timeFrom: "12:00",
      timeTo: "13:00",
      place: "Canteen",
      description: "Bring the slides",
      url: "https://example.test/lunch",
      icalUid: "lunch@provider.example",
      icalSequence: 3,
    });
    expect(await memberValues(world.space, world.editor.userId, result.eventId)).toEqual({
      alertMinutes: 15,
      travelMinutes: 20,
    });
    expect(await edgeCount(world.space, result.eventId, world.projectId)).toBe(1);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM item_relations r
           JOIN items c ON c.tenant_id = r.tenant_id AND c.id IN (r.item_a, r.item_b)
           JOIN databases d ON d.tenant_id = c.tenant_id AND d.id = c.database_id AND d.owner_module_id = $3
          WHERE r.tenant_id = $1 AND $2 IN (r.item_a, r.item_b)`,
        [world.space, result.eventId, CALENDARS_MODULE_ID],
      ),
    ).toBe(1);

    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [lunch])).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM event_remote_state WHERE remote_id = 'lunch'", [])).toBe(0);
    expect(await pushJobs([lunch])).toBe(0);
    const { rows } = await admin.query(
      "SELECT space_tenant_id, space_event_id, remote_href, etag FROM bound_event_remote_state WHERE remote_id = 'lunch'",
    );
    expect(rows).toEqual([
      {
        space_tenant_id: world.space,
        space_event_id: result.eventId,
        remote_href: "/cal/work/lunch.ics",
        etag: '"lunch-1"',
      },
    ]);
    expect(
      await inSpace(world.space, world.editor.userId, "owner", () =>
        withTransaction(pool, (client) => listEventBindings(client, world.space, result.eventId)),
      ),
    ).toMatchObject([
      {
        role: "sourceOfTruth",
        state: "active",
        userId: world.editor.userId,
        writable: true,
        privateDetails: false,
      },
    ]);
    expect(world.fake.writes.filter((write) => write.kind === "delete")).toEqual([]);
  });

  it("moves a series with its exception as one space series, attached from the exception", async () => {
    const result = await attach(world.events.get("exception")!);

    const events = (await spaceEvents(world.space)).filter((event) =>
      String(event.properties.name).startsWith("Standup"),
    );
    const master = events.find((event) => event.id === result.eventId);
    const exception = events.find((event) => event.id !== result.eventId);
    expect(events).toHaveLength(2);
    expect(master?.properties).toMatchObject({
      name: "Standup",
      timeZone: "America/New_York",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      exceptionDates: ["2026-12-02T09:00"],
      icalUid: "standup@provider.example",
    });
    expect(master?.properties).not.toHaveProperty("seriesId");
    expect(exception?.properties).toMatchObject({
      name: "Standup (late)",
      seriesId: result.eventId,
      recurrenceId: "2026-11-25T09:00",
    });
    const { rows } = await admin.query(
      "SELECT remote_id, space_event_id FROM bound_event_remote_state WHERE remote_id LIKE 'standup%' ORDER BY remote_id",
    );
    expect(rows).toEqual([
      { remote_id: "standup", space_event_id: master?.id },
      { remote_id: "standup-2026-11-25", space_event_id: exception?.id },
    ]);
    expect(
      await count("SELECT count(*)::int AS n FROM items WHERE id = ANY($1::uuid[])", [
        [world.events.get("standup"), world.events.get("exception")],
      ]),
    ).toBe(0);
    expect(
      await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE event_id = $1", [result.eventId]),
    ).toBe(1);
    expect(
      await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE event_id = $1", [exception!.id]),
    ).toBe(0);
  });

  it("keeps the description and link as the member's private note with privateDetails", async () => {
    const id = world.events.get("private")!;
    await runInTenant(world.editor.tenantId, () =>
      chokePoint.updateItem(
        {
          databaseId: world.eventsDatabaseId,
          itemId: id,
          propertiesPatch: { description: "Secret agenda", url: "https://example.test/secret" },
        },
        world.editor.userId,
        world.editor.userId,
        USER_WRITER,
      ),
    );
    // The edit is pushed; the provider's state, which the binding takes over, is the one in the base snapshot.

    const result = await attach(id, { privateDetails: true });

    const event = (await spaceEvents(world.space)).find((candidate) => candidate.id === result.eventId);
    expect(event?.properties).toMatchObject({ name: "private" });
    expect(event?.properties.description ?? null).toBeNull();
    expect(event?.properties.url ?? null).toBeNull();
    expect(await memberValues(world.space, world.editor.userId, result.eventId)).toEqual({
      privateNote: "Secret agenda\nhttps://example.test/secret",
    });
    expect(
      await inSpace(world.space, world.editor.userId, "owner", () =>
        withTransaction(pool, (client) => listEventBindings(client, world.space, result.eventId)),
      ),
    ).toMatchObject([{ privateDetails: true }]);
  });

  it("finishes the attach on a retry after a failure between the space and the personal transaction", async () => {
    const id = world.events.get("retry")!;
    const before = (await spaceEvents(world.space)).length;

    mocks.failNextBind = true;
    await expect(attach(id)).rejects.toThrow("injected failure");
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [id])).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM event_remote_state WHERE remote_id = 'retry'", [])).toBe(1);
    expect((await spaceEvents(world.space)).length).toBe(before + 1);

    const result = await attach(id);

    expect((await spaceEvents(world.space)).length).toBe(before + 1);
    expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [id])).toBe(0);
    expect(
      await count("SELECT count(*)::int AS n FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2", [
        world.space,
        result.eventId,
      ]),
    ).toBe(1);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM bound_event_remote_state WHERE remote_id = 'retry' AND space_event_id = $1",
        [result.eventId],
      ),
    ).toBe(1);
  });

  it("applies a bound remote event to its space Event, never to a personal Event, on an incremental and a full pass", async () => {
    const id = world.events.get("synced")!;
    const result = await attach(id);
    const personalEvents = () =>
      count(
        "SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND database_id = $2 AND properties->>'name' LIKE 'synced%'",
        [world.editor.tenantId, world.eventsDatabaseId],
      );
    expect(await personalEvents()).toBe(0);

    world.fake.putEvent(
      "work",
      remoteEvent(
        "synced",
        { name: "synced (moved)", date: "2026-11-28", timeFrom: "09:00", timeTo: "10:00" },
        { etag: '"synced-2"' },
      ),
    );
    await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
    expect(await personalEvents()).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM event_remote_state WHERE remote_id = 'synced'", [])).toBe(0);

    await admin.query("UPDATE calendar_remote_state SET sync_token = NULL WHERE tenant_id = $1", [
      world.editor.tenantId,
    ]);
    await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
    expect(await personalEvents()).toBe(0);
    expect(await count("SELECT count(*)::int AS n FROM event_remote_state WHERE remote_id = 'synced'", [])).toBe(0);
    expect(
      await count(
        "SELECT count(*)::int AS n FROM bound_event_remote_state WHERE remote_id = 'synced' AND space_event_id = $1",
        [result.eventId],
      ),
    ).toBe(1);
    const event = (await spaceEvents(world.space)).find((candidate) => candidate.id === result.eventId);
    expect(event?.properties).toMatchObject({ name: "synced (moved)", date: "2026-11-28" });
  });

  describe("refusals", () => {
    it.each([
      ["a viewer", () => ({ userId: world.viewer.userId }), ForbiddenError, "space_read_only"],
      ["a user who is no member", () => ({ userId: world.outsider.userId }), NotFoundError, "not_found"],
      ["an unknown space", () => ({ spaceId: randomUUID() }), NotFoundError, "not_found"],
      [
        "a project that is no project of the space",
        () => ({ projectId: randomUUID() }),
        ValidationError,
        "validation_failed",
      ],
    ] satisfies Array<[string, () => Partial<AttachEventToSpaceInput>, new (...args: never[]) => Error, string]>)(
      "refuses %s and changes nothing",
      async (_name, overrides, errorClass, code) => {
        const before = await footprint();
        const attempt = attach(world.events.get("refused")!, overrides());

        await expect(attempt).rejects.toBeInstanceOf(errorClass);
        await expect(attempt).rejects.toMatchObject({ code });
        expect(await footprint()).toEqual(before);
      },
    );

    it("refuses an Event of a calendar that is not an account calendar", async () => {
      const databaseIdOfEvents = world.eventsDatabaseId;
      const local = await runInTenant(world.editor.tenantId, () =>
        chokePoint.createItem({
          databaseId: databaseIdOfEvents,
          properties: { name: "Local", date: "2026-12-01" },
        }),
      );
      const before = await footprint();

      const attempt = attach(local.id);

      await expect(attempt).rejects.toMatchObject({
        status: 409,
        code: "event_not_attachable",
        details: { reason: "notAccountCalendar" },
      });
      expect(await footprint()).toEqual(before);
    });

    it("refuses an Event of a read-only account calendar", async () => {
      const before = await footprint();

      await expect(attach(world.events.get("holiday")!)).rejects.toMatchObject({
        code: "event_not_attachable",
        details: { reason: "readOnlyCalendar" },
      });
      expect(await footprint()).toEqual(before);
    });

    it("refuses an Event an invitation points at", async () => {
      const id = world.events.get("invited")!;
      await runInTenant(world.editor.tenantId, async () => {
        const invitation = await createInvitation(pool, { uid: "invited@provider.example" }, null);
        await withTransaction(pool, async (client) => {
          const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
          const property = invitations ? await getPropertyByKey(client, invitations.id, "event") : null;
          if (!property) throw new Error("Missing Invitations.event");
          await createRelationWithClient(
            client,
            { relationPropertyId: property.id, callerItemId: invitation, targetItemId: id },
            { ownerProcess: CALENDAR_MODULE_ID },
          );
        });
      });
      const before = await footprint();

      await expect(attach(id)).rejects.toMatchObject({
        code: "event_not_attachable",
        details: { reason: "invitation" },
      });
      expect(await footprint()).toEqual(before);
    });

    it("refuses an Event with linked content", async () => {
      const id = world.events.get("linked")!;
      await inTenant(world.editor.tenantId, (client) => linkActionItem(client, id));
      const before = await footprint();

      await expect(attach(id)).rejects.toMatchObject({
        code: "event_not_attachable",
        details: { reason: "linkedContent" },
      });
      expect(await footprint()).toEqual(before);
    });
  });

  const personal = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.editor.tenantId, fn);

  /** A new series with one exception. */
  async function newSeries(remoteId: string): Promise<{ master: string; exception: string }> {
    const at = { timeFrom: "09:00", timeTo: "09:30", timeZone: "Europe/Prague" };
    world.fake.putEvent(
      "work",
      remoteEvent(remoteId, {
        name: remoteId,
        date: "2026-12-02",
        ...at,
        recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
      }),
    );
    world.fake.putEvent(
      "work",
      remoteEvent(
        `${remoteId}-1`,
        { name: `${remoteId}-1`, date: "2026-12-10", ...at, recurrenceId: "2026-12-09T09:00" },
        { seriesRemoteId: remoteId },
      ),
    );
    await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
    return {
      master: await personalEventByRemoteId(remoteId),
      exception: await personalEventByRemoteId(`${remoteId}-1`),
    };
  }

  /** Attaches while `work` is written but not committed, commits it once the attach waits for it, and returns the answer. */
  async function attachDuring(id: string, work: (client: PoolClient) => Promise<unknown>): Promise<unknown> {
    const held = await holdTransaction(personal, pool, work);
    const attached = outcomeOf(attach(id));
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    await held.done;
    return attached;
  }

  describe("the guests invited by e-mail", () => {
    let mails: ReturnType<typeof guestMails>;

    beforeAll(() => {
      mails = guestMails(admin, pool);
    });

    afterAll(() => {
      mails.close();
    });

    const personalStatesOf = (ids: string[]) =>
      count("SELECT count(*)::int AS n FROM event_remote_state WHERE event_item_id = ANY($1::uuid[])", [ids]);

    /** The member makes a meeting in a local calendar, invites a guest and moves it to `work`, which takes it over. */
    async function movedMeeting() {
      const { editor, fake, accountId, eventsDatabaseId } = world;
      const eventId = await personal(async () => {
        const properties = { name: "Review", date: "2026-12-10", timeFrom: "12:00", timeTo: "13:00" };
        return (await chokePoint.createItem({ databaseId: eventsDatabaseId, properties }, editor.userId)).id;
      });
      const guest = await inTenant(editor.tenantId, (client) => inviteGuestByEmail(client, eventId));
      await mails.send();
      const { rows } = await admin.query(
        "SELECT calendar_item_id AS id FROM calendar_remote_state WHERE tenant_id = $1 AND remote_id = 'work'",
        [editor.tenantId],
      );
      const { id: targetItemId } = idRow.parse(rows[0]);
      await inTenant(editor.tenantId, async (client) => {
        const calendar = await getPropertyByKey(client, eventsDatabaseId, "calendar");
        if (calendar === null) throw new Error("no calendar relation");
        const edge = { relationPropertyId: calendar.id, callerItemId: eventId, targetItemId };
        await setRelationWithClient(client, edge, USER_WRITER, editor.userId);
      });
      const pushed = await personal(() =>
        handleCalendarEventPushTask(pool, { eventItemId: eventId }, { adapters: fake.registry() }),
      );
      expect(pushed).toEqual({ kind: "sent", operation: "create" });
      await runAccountSyncPass(pool, editor.tenantId, accountId, fake);
      return { eventId, guest };
    }

    it.each([
      { on: "series", mail: "sent" },
      { on: "exception", mail: "waiting" },
    ])("refuses a series while a guest of its $on is invited by e-mail, whose mail is $mail", async ({ on, mail }) => {
      const { master, exception } = await newSeries(`guests of the ${on}`);
      const itemId = on === "series" ? master : exception;
      const guest = await inTenant(world.editor.tenantId, (client) => inviteGuestByEmail(client, itemId));
      if (mail === "sent") await mails.send();
      const before = await footprint();

      await expect(attach(master)).rejects.toMatchObject({
        status: 409,
        code: "event_not_attachable",
        details: { reason: "linkedContent" },
      });

      expect(await footprint()).toEqual(before);
      expect(await mails.waitingFor(guest)).toEqual(mail === "sent" ? [] : ["REQUEST"]);
      await mails.send();
      await personal(() => changeSeriesDay(pool, itemId, { timeFrom: "08:00" }));
      await mails.send();
      expect(mails.sentTo(guest)).toEqual(["REQUEST", "REQUEST"]);

      await inTenant(world.editor.tenantId, (client) => recordGuestAnswer(client, itemId, guest, "declined"));
      await attach(master);
      await mails.send();
      expect(await personalStatesOf([master, exception])).toBe(0);
      expect(mails.sentTo(guest)).toEqual(["REQUEST", "REQUEST"]);
    });

    it.each(["accepted", "tentative"] as const)(
      "refuses, undone, an Event whose guest had declined and turns %s while it is attached",
      async (status) => {
        const { master } = await newSeries(`guest turns ${status}`);
        const guest = await inTenant(world.editor.tenantId, (client) => inviteGuestByEmail(client, master));
        await mails.send();
        await inTenant(world.editor.tenantId, (client) => recordGuestAnswer(client, master, guest, "declined"));

        const answer = await attachDuring(master, (client) => recordGuestAnswer(client, master, guest, status));

        expect(answer).toMatchObject({
          status: 409,
          code: "event_not_attachable",
          details: { reason: "linkedContent" },
        });
        expect(await personalStatesOf([master])).toBe(1);
        const name = `guest turns ${status}`;
        expect((await spaceEvents(world.space)).filter((event) => event.properties.name === name)).toEqual([]);
        expect(await mails.waitingFor(guest)).toEqual([]);
      },
    );

    it("refuses a meeting made in a local calendar whose guest was invited before it moved to the account's", async () => {
      const { eventId, guest } = await movedMeeting();
      const before = await footprint();

      await expect(attach(eventId)).rejects.toMatchObject({ details: { reason: "linkedContent" } });

      expect(await footprint()).toEqual(before);
      expect(mails.sentTo(guest)).toEqual(["REQUEST"]);
      expect(await mails.waitingFor(guest)).toEqual([]);
    });
  });

  describe("the stored days of a series", () => {
    const space = () => spaceEvents(world.space);

    const occurrencesOf = async (masterId: string) =>
      (await space()).filter((event) => event.properties.seriesId === masterId).map((event) => event.properties.name);

    const personalItems = (ids: string[]) =>
      count("SELECT count(*)::int AS n FROM items WHERE id = ANY($1::uuid[])", [ids]);

    const open = (seriesId: string, day: string) =>
      personal(() => openSeriesDay(pool, seriesId, day, world.editor.userId));

    it("go with it when they were only opened: only the exception is stored in the space, and no day is cancelled", async () => {
      const { master, exception } = await newSeries("opened days");
      const days = [await open(master, "2026-12-16"), await open(master, "2026-12-23")];

      const { eventId } = await attach(days[0]!);

      expect(await occurrencesOf(eventId)).toEqual(["opened days-1"]);
      const series = (await space()).find((event) => event.id === eventId);
      expect(series?.properties.exceptionDates ?? null).toBeNull();
      expect(
        await count("SELECT count(*)::int AS n FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2", [
          world.space,
          eventId,
        ]),
      ).toBe(1);
      expect(await personalItems([master, exception, ...days])).toBe(0);
      expect(
        await count(
          "SELECT count(*)::int AS n FROM bound_event_remote_state WHERE remote_id IN ('opened days', 'opened days-1')",
          [],
        ),
      ).toBe(2);
      expect(await pushJobs([master, exception, ...days])).toBe(0);
    });

    it("go with it when it lasts whole days", async () => {
      world.fake.putEvent(
        "work",
        remoteEvent("offsite", {
          name: "offsite",
          date: "2026-12-02",
          endDate: "2026-12-03",
          recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
        }),
      );
      await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
      const master = await personalEventByRemoteId("offsite");
      const day = await open(master, "2026-12-16");

      const { eventId } = await attach(master);

      expect(await occurrencesOf(eventId)).toEqual([]);
      expect(await personalItems([master, day])).toBe(0);
    });

    it("go with it while their edges are the series', and refuse it when a person has another role or an invitation on one", async () => {
      const { master } = await newSeries("linked series");
      const { organizer, guest } = await personal(() => linkSeries(pool, master));
      const day = await open(master, "2026-12-16");
      await personal(() => makeAttendee(pool, day, guest));
      const { master: other } = await newSeries("linked series two");
      const otherPeople = await personal(() => linkSeries(pool, other));
      const otherDay = await open(other, "2026-12-16");
      await personal(() => makeAttendee(pool, otherDay, otherPeople.organizer));
      const { master: third } = await newSeries("linked series three");
      const thirdPeople = await personal(() => linkSeries(pool, third));
      const thirdDay = await open(third, "2026-12-16");
      await personal(() => inviteGuest(pool, thirdDay, thirdPeople.guest));

      await attach(master);
      for (const id of [other, third]) {
        await expect(attach(id)).rejects.toMatchObject({ details: { reason: "linkedContent" } });
      }

      expect(await personalItems([master, day])).toBe(0);
      expect(await personalItems([organizer, guest, other, otherDay, third, thirdDay])).toBe(6);
    });

    it("go with it when the provider set them back to the series", async () => {
      const { master, exception } = await newSeries("set back");
      world.fake.deleteEvent("work", "set back-1");
      await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
      expect(await personalItems([exception])).toBe(1);

      const { eventId } = await attach(master);

      expect(await occurrencesOf(eventId)).toEqual([]);
      expect(await personalItems([master, exception])).toBe(0);
    });

    it("are cancelled in the space when they are in the trash", async () => {
      const { master } = await newSeries("cancelled day");
      const day = await open(master, "2026-12-16");
      await personal(() => chokePoint.softDeleteItem(world.eventsDatabaseId, day));

      const { eventId } = await attach(master);

      expect((await space()).find((event) => event.id === eventId)?.properties.exceptionDates).toEqual([
        "2026-12-16T09:00",
      ]);
    });

    it("refuse it while one of them differs from it in any value, and changes nothing", async () => {
      const { master } = await newSeries("own values");
      const day = await open(master, "2026-12-16");
      const { rows } = await admin.query("SELECT properties FROM items WHERE id = $1", [day]);
      const opened = z.object({ properties: z.record(z.string(), z.unknown()) }).parse(rows[0]).properties;
      const before = await footprint();

      for (const change of OWN_DAY_CHANGES) {
        await personal(() => changeSeriesDay(pool, day, change));
        await expect(attach(master), JSON.stringify(change)).rejects.toMatchObject({
          code: "event_not_attachable",
          details: { reason: "notAccountCalendar" },
        });
        expect(await footprint()).toEqual(before);
        const restored = Object.fromEntries(Object.keys(change).map((key) => [key, opened[key] ?? null]));
        await personal(() => changeSeriesDay(pool, day, restored));
      }

      await attach(master);
      expect(await personalItems([master, day])).toBe(0);
    });

    it.each(SERIES_DAY_STATES)("with $what answer $attach", async ({ what, make, attach: reason }) => {
      const { master } = await newSeries(`day with ${what}`);
      const day = await open(master, "2026-12-16");
      await personal(() => make(pool, day));
      const before = await footprint();

      const answer = await outcomeOf(attach(master));

      if (reason === null) {
        expect(answer).toBe("committed");
        expect(await personalItems([master, day])).toBe(0);
      } else {
        expect(answer).toMatchObject({ code: "event_not_attachable", details: { reason } });
        expect(await footprint()).toEqual(before);
      }
    });

    it.each([
      {
        what: "renamed",
        reason: "notAccountCalendar",
        write: async (client: PoolClient, id: string) => {
          await updateItemWithClient(
            client,
            { databaseId: world.eventsDatabaseId, itemId: id, propertiesPatch: { name: "Renamed" } },
            { writer: USER_WRITER, actingUserId: world.editor.userId },
          );
        },
        kept: async (id: string) =>
          (await count("SELECT count(*)::int AS n FROM items WHERE id = $1 AND properties->>'name' = 'Renamed'", [
            id,
          ])) === 1,
      },
      {
        what: "given a page",
        reason: "linkedContent",
        write: (client: PoolClient, id: string) => writeFirstPageText(client, id, "Ask about the budget"),
        kept: async (id: string) =>
          (await inTenant(world.editor.tenantId, (client) => readPageMarkdown(client, id))).markdown.includes("budget"),
      },
      {
        what: "given a person",
        reason: "linkedContent",
        write: (client: PoolClient, id: string) => linkNewItem(client, id, "people"),
        kept: async (id: string) =>
          (await count("SELECT count(*)::int AS n FROM item_relations WHERE item_b = $1 OR item_a = $1", [id])) === 2,
      },
    ])("refuse it, undone, when one is $what while it is attached", async ({ what, reason, write, kept }) => {
      const { master, exception } = await newSeries(`day ${what}`);
      const day = await open(master, "2026-12-16");

      const answer = await attachDuring(master, (client) => write(client, day));

      expect(answer).toMatchObject({ code: "event_not_attachable", details: { reason } });
      expect(await kept(day)).toBe(true);
      expect(await personalItems([master, exception, day])).toBe(3);
      expect((await space()).filter((event) => String(event.properties.name).startsWith(`day ${what}`))).toEqual([]);
    });

    it("never lose a Journal link that commits after they were judged: the link or the attach fails", async () => {
      const { master } = await newSeries("late link");
      const day = await open(master, "2026-12-16");
      // What the attach waits for once it has judged the days.
      const held = await holdTransaction(personal, pool, (client) => holdRemoteState(client, master));
      const attached = outcomeOf(attach(master));
      let linked: Promise<unknown>;
      try {
        const attachPid = await waitForBackendBlockedBy(admin, held.pid);
        linked = outcomeOf(personal(() => withTransaction(pool, (client) => linkFromJournal(client, day))));
        await waitForBackendBlockedBy(admin, attachPid);
      } finally {
        held.release();
      }
      await held.done;

      const outcomes = [await attached, await linked];
      const linkStays = outcomes[1] === "committed";
      // The link finds the day gone, or Postgres ends one of the two as a deadlock, which its caller retries.
      expect(outcomes[linkStays ? 0 : 1]).toMatchObject({ code: expect.stringMatching(/^(23503|40P01)$/) });
      expect(outcomes[linkStays ? 1 : 0]).toBe("committed");
      expect(await personalItems([master, day])).toBe(linkStays ? 2 : 0);
    });
  });

  describe("the page of the Event", () => {
    const note = "Ask about the budget";

    /** The personal Event a sync made of a new event of the provider. */
    async function newEvent(remoteId: string): Promise<string> {
      world.fake.putEvent(
        "work",
        remoteEvent(remoteId, { name: remoteId, date: "2026-12-10", timeFrom: "09:00", timeTo: "10:00" }),
      );
      await runAccountSyncPass(pool, world.editor.tenantId, world.accountId, world.fake);
      return personalEventByRemoteId(remoteId);
    }

    const inlineDatabase = (parentItemId: string) =>
      personal(() => chokePoint.createDatabase({ name: "Budget", parentItemId }));

    const markdownOf = async (itemId: string) =>
      (await inTenant(world.editor.tenantId, (client) => readPageMarkdown(client, itemId))).markdown;

    const remoteStates = (itemId: string) =>
      count("SELECT count(*)::int AS n FROM event_remote_state WHERE event_item_id = $1", [itemId]);

    it.each([
      { what: "text", write: (id: string) => personal(() => writePageTextBlocks(pool, id, [note])) },
      {
        what: "a block other than text",
        write: (id: string) =>
          personal(() => createDocStore(pool).putBlock(id, { id: randomUUID(), flavour: "todo" }, "user")),
      },
      { what: "only an inline database", write: inlineDatabase },
      {
        what: "only a trashed inline database",
        write: async (id: string) => {
          const database = await inlineDatabase(id);
          await personal(() => chokePoint.archiveDatabase(database.id));
        },
      },
      {
        what: "no block for its subpage",
        write: (id: string) =>
          personal(async () => {
            const docs = createDocStore(pool);
            const { pages } = await docs.createSubpage({ parent: { itemId: id }, title: "Minutes" }, "user");
            for (const { blockId } of pages) await docs.deleteBlock(id, blockId, "user");
          }),
      },
    ])("refuses an Event whose page holds $what, and changes nothing", async ({ what, write }) => {
      const id = await newEvent(`holds ${what}`);
      await write(id);
      const before = [await footprint(), await markdownOf(id)];

      await expect(attach(id)).rejects.toMatchObject({
        status: 409,
        code: "event_not_attachable",
        details: { reason: "linkedContent" },
      });
      expect([await footprint(), await markdownOf(id)]).toEqual(before);
    });

    it("refuses a series whose exception has text on its page, and changes nothing", async () => {
      const { master, exception } = await newSeries("noted series");
      await personal(() => writePageTextBlocks(pool, exception, [note]));
      const before = await footprint();

      await expect(attach(master)).rejects.toMatchObject({
        code: "event_not_attachable",
        details: { reason: "linkedContent" },
      });
      expect(await footprint()).toEqual(before);
      expect(await markdownOf(exception)).toContain(note);
    });

    it.each([
      {
        what: "was opened and never written to",
        open: async (id: string) => {
          await createDocStore(pool).ensurePage(id);
        },
      },
      {
        what: "holds one empty text placeholder",
        open: (id: string) => writePageTextBlocks(pool, id, [""]),
      },
      {
        what: "had a subpage that was trashed",
        open: async (id: string) => {
          const { pages } = await createDocStore(pool).createSubpage({ parent: { itemId: id } }, "user");
          const pagesDatabase = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "pages"));
          if (pagesDatabase === null || pages[0] === undefined) throw new Error("no subpage");
          await chokePoint.softDeleteItem(pagesDatabase.id, pages[0].pageItemId);
        },
      },
    ])("attaches an Event whose page $what", async ({ what, open }) => {
      const id = await newEvent(`empty: ${what}`);
      await personal(() => open(id));

      const { eventId } = await attach(id);

      expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [id])).toBe(0);
      expect(
        await count("SELECT count(*)::int AS n FROM bound_event_remote_state WHERE space_event_id = $1", [eventId]),
      ).toBe(1);
    });

    const hasNote = async (id: string) => (await markdownOf(id)).includes(note);

    it.each([
      {
        // Holds the Event's row, so the attach waits before the check of the relations.
        what: "a task",
        prepare: async () => {},
        write: async (client: PoolClient, id: string) => {
          await client.query("SELECT id FROM items WHERE id = $1 FOR NO KEY UPDATE", [id]);
          await linkActionItem(client, id);
        },
        kept: async (id: string) =>
          (await count(
            `SELECT count(*)::int AS n FROM item_relations r JOIN items t ON t.id IN (r.item_a, r.item_b)
              WHERE $1 IN (r.item_a, r.item_b) AND t.properties->>'name' = 'Follow up'`,
            [id],
          )) === 1,
      },
      {
        what: "the first note of the page",
        prepare: async () => {},
        write: (client: PoolClient, id: string) => writeFirstPageText(client, id, note),
        kept: hasNote,
      },
      {
        what: "a note on a page that was opened before",
        prepare: async (id: string) => {
          await createDocStore(pool).ensurePage(id);
        },
        write: (client: PoolClient, id: string) => appendPageText(client, id, note),
        kept: hasNote,
      },
      {
        what: "an inline database",
        prepare: async () => {},
        write: (client: PoolClient, id: string) => createDatabase(client, { name: "Budget", parentItemId: id }),
        kept: async (id: string) =>
          (await count("SELECT count(*)::int AS n FROM databases WHERE parent_item_id = $1", [id])) === 1,
      },
    ])(
      "refuses, undone, and keeps $what that commits after the plan was read",
      async ({ what, prepare, write, kept }) => {
        const id = await newEvent(`window: ${what}`);
        await personal(() => prepare(id));

        const answer = await attachDuring(id, (client) => write(client, id));

        expect(answer).toMatchObject({
          status: 409,
          code: "event_not_attachable",
          details: { reason: "linkedContent" },
        });
        expect(await remoteStates(id)).toBe(1);
        expect(await kept(id)).toBe(true);
        const name = `window: ${what}`;
        expect((await spaceEvents(world.space)).filter((event) => event.properties.name === name)).toEqual([]);
        expect(
          await count(
            `SELECT count(*)::int AS n FROM space_event_bindings b JOIN items i ON i.id = b.event_id
              WHERE i.properties->>'name' = $1 AND b.state = 'active'`,
            [name],
          ),
        ).toBe(0);
        await expect(attach(id)).rejects.toMatchObject({ details: { reason: "linkedContent" } });
      },
    );

    it.each([
      {
        what: "a first note",
        prepare: async () => {},
        write: (id: string) => writePageTextBlocks(pool, id, [note]),
        refused: { constraint: expect.stringMatching(/^docs_item_id/) },
      },
      {
        what: "a later note",
        prepare: async (id: string) => {
          await createDocStore(pool).ensurePage(id);
        },
        write: async (id: string) => {
          await withTransaction(pool, (client) => appendPageText(client, id, note));
        },
        refused: { constraint: expect.stringMatching(/^doc_updates_doc_id/) },
      },
      {
        what: "an inline database",
        prepare: async () => {},
        write: (id: string) => chokePoint.createDatabase({ name: "Budget", parentItemId: id }),
        refused: { code: "validation_failed", details: { field: "parentItemId" } },
      },
    ])("fails $what that meets the open removal of its Event", async ({ what, prepare, write, refused }) => {
      const id = await newEvent(`removal: ${what}`);
      await personal(() => prepare(id));
      const held = await holdTransaction(personal, pool, (client) =>
        removePersonalItems(client, world.eventsDatabaseId, [id], () => new ConflictError("content")),
      );

      const written = outcomeOf(personal(async () => write(id)));
      try {
        await waitForBackendBlockedBy(admin, held.pid);
      } finally {
        held.release();
      }
      await held.done;

      expect(await written).toMatchObject(refused);
      expect(await count("SELECT count(*)::int AS n FROM items WHERE id = $1", [id])).toBe(0);
      expect(await count("SELECT count(*)::int AS n FROM databases WHERE parent_item_id = $1", [id])).toBe(0);
    });
  });
});

describe("a binding follows the membership of its member", () => {
  let poolForMembers: Pool;

  beforeAll(async () => {
    admin = getTestPool();
    poolForMembers = await createRuntimeRolePool(admin, "alldots_data");
    pool = poolForMembers;
  });

  afterAll(async () => {
    await poolForMembers.end();
  });

  async function boundSpace() {
    const owner = await newUser();
    const member = await newUser();
    const other = await newUser();
    const space = await newSpace(owner.userId, [
      { userId: member.userId, role: "editor" },
      { userId: other.userId, role: "editor" },
    ]);
    const events = { member: randomUUID(), other: randomUUID() };
    await runAsSystem("test", () =>
      withTransaction(pool, async (client) => {
        await insertActiveSpaceEventBinding(client, {
          spaceId: space,
          eventId: events.member,
          userId: member.userId,
          role: "sourceOfTruth",
          calendarItemId: randomUUID(),
          writable: true,
          privateDetails: false,
          merged: false,
        });
        await insertActiveSpaceEventBinding(client, {
          spaceId: space,
          eventId: events.other,
          userId: other.userId,
          role: "sourceOfTruth",
          calendarItemId: randomUUID(),
          writable: true,
          privateDetails: true,
          merged: false,
        });
      }),
    );
    return { owner, member, other, space, events };
  }

  async function state(space: string, eventId: string): Promise<unknown> {
    const { rows } = await admin.query(
      "SELECT state, user_id, ended_at IS NOT NULL AS ended FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2",
      [space, eventId],
    );
    return rows[0];
  }

  it.each([
    ["leaves", (s: Awaited<ReturnType<typeof boundSpace>>) => leaveSpace(pool, s.space, s.member.userId)],
    [
      "is removed",
      (s: Awaited<ReturnType<typeof boundSpace>>) =>
        removeSpaceMember(pool, { spaceId: s.space, actorUserId: s.owner.userId, memberUserId: s.member.userId }),
    ],
    [
      "is demoted to viewer",
      (s: Awaited<ReturnType<typeof boundSpace>>) =>
        changeSpaceMemberRole(pool, {
          spaceId: s.space,
          actorUserId: s.owner.userId,
          memberUserId: s.member.userId,
          role: "viewer",
        }),
    ],
  ])("ends the bindings of a member who %s and no one else's", async (_what, change) => {
    const s = await boundSpace();

    await runAsSystem("test", () => change(s));

    expect(await state(s.space, s.events.member)).toMatchObject({
      state: "ended",
      user_id: s.member.userId,
      ended: true,
    });
    expect(await state(s.space, s.events.other)).toMatchObject({ state: "active", ended: false });
  });

  it("keeps the bindings when the ownership is transferred", async () => {
    const s = await boundSpace();

    await runAsSystem("test", () =>
      transferSpaceOwnership(pool, { spaceId: s.space, actorUserId: s.owner.userId, newOwnerUserId: s.member.userId }),
    );

    expect(await state(s.space, s.events.member)).toMatchObject({ state: "active" });
    expect(await state(s.space, s.events.other)).toMatchObject({ state: "active" });
  });
});

describe("the shape of space_event_bindings", () => {
  beforeAll(() => {
    admin = getTestPool();
  });

  it("names the columns of a binding by role, calendar and writability", async () => {
    const { rows } = await admin.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'space_event_bindings' ORDER BY column_name`,
    );
    expect(rows.map((row) => `${row.column_name}:${row.is_nullable}`)).toEqual([
      "calendar_item_id:NO",
      "cancellation:YES",
      "created_at:NO",
      "ended_at:YES",
      "event_id:NO",
      "id:NO",
      "merged:NO",
      "organizer_calendar:NO",
      "private_details:NO",
      "role:NO",
      "state:NO",
      "tenant_id:NO",
      "user_id:YES",
      "writable:NO",
    ]);
  });

  it("names its indexes: the id key alone and with its tenant, one active binding per member and calendar, one active source of truth", async () => {
    const { rows } = await admin.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'space_event_bindings' ORDER BY indexname`,
    );
    expect(rows.map((row) => row.indexname)).toEqual([
      "space_event_bindings_active_uq",
      "space_event_bindings_event_idx",
      "space_event_bindings_pkey",
      "space_event_bindings_source_uq",
      "space_event_bindings_tenant_id_id_uq",
      "space_event_bindings_user_idx",
    ]);
    const byName = new Map(rows.map((row) => [row.indexname, row.indexdef]));
    expect(byName.get("space_event_bindings_pkey")).toContain("(id)");
    expect(byName.get("space_event_bindings_tenant_id_id_uq")).toMatch(/UNIQUE.*\(tenant_id, id\)$/);
    expect(byName.get("space_event_bindings_active_uq")).toMatch(
      /UNIQUE.*\(tenant_id, event_id, user_id, calendar_item_id\) WHERE \(state = 'active'::text\)/,
    );
    expect(byName.get("space_event_bindings_source_uq")).toMatch(
      /UNIQUE.*\(tenant_id, event_id\) WHERE .*state = 'active'::text.*'sourceOfTruth'::text, 'mirror'::text/,
    );
  });

  it("indexes the calendar's items by UID within a tenant", async () => {
    const { rows } = await admin.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'items_ical_uid_idx'",
    );
    expect(rows[0]?.indexdef).toContain("(tenant_id, ((properties ->> 'icalUid'::text)))");
  });
});
