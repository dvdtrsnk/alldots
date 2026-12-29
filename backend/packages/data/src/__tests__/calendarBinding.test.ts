import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { hashPassword } from "../auth/passwordHash.js";
import { createUser } from "../auth/usersStore.js";
import { insertActiveSpaceEventBinding } from "../calendar/calendarBindingStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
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
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createSeededSpace } from "../testSupport/spaceFixtures.js";
import { bindSyncedEvent } from "../testSupport/boundEventAttach.js";

// A bound remote event is applied to its space Event, the memberships that end a binding and the binding table's shape.

interface Member {
  userId: string;
  tenantId: string;
}

interface World {
  space: string;
  editor: Member;
  eventsDatabaseId: string;
  fake: FakeCalendarProvider;
  accountId: string;
  eventId: string;
}

let admin: Pool;
let pool: Pool;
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
  const id = await createSeededSpace(pool, { ownerUserId, name: "Family" });
  await runAsSystem("test", () =>
    withTransaction(pool, async (client) => {
      for (const member of members) await activateMembership(client, id, member.userId, member.role);
    }),
  );
  return id;
}

const inTenant = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  runInTenant(tenantId, () => withTransaction(pool, fn));

async function databaseId(tenantId: string, moduleId: string): Promise<string> {
  const database = await inTenant(tenantId, (client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`no ${moduleId} database`);
  return database.id;
}

function provider(): FakeCalendarProvider {
  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  fake.putEvent(
    "work",
    remoteEvent("synced", { name: "synced", date: "2026-11-27", timeFrom: "09:00", timeTo: "10:00" }),
  );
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

describe("a bound remote event", () => {
  beforeAll(async () => {
    admin = getTestPool();
    await resetDatabase(admin);
    pool = await createRuntimeRolePool(admin, "alldots_data");
    const editor = await newUser();
    const space = await newSpace(editor.userId);
    const fake = provider();
    const accountId = await syncAccountCalendars(pool, editor.tenantId, editor.userId, fake);
    const eventsDatabaseId = await databaseId(editor.tenantId, EVENTS_MODULE_ID);
    world = { space, editor, eventsDatabaseId, fake, accountId, eventId: "" };
    world.eventId = await personalEventByRemoteId("synced");
  }, 120_000);

  afterAll(async () => {
    await pool.end();
  });

  it("applies a bound remote event to its space Event, never to a personal Event, on an incremental and a full pass", async () => {
    const result = await bindSyncedEvent(pool, {
      userId: world.editor.userId,
      eventId: world.eventId,
      spaceId: world.space,
      projectId: null,
      privateDetails: false,
    });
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
