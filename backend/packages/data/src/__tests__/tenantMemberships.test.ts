import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { getActiveMembership, listActiveSpaceMemberships, lockActiveMembership } from "../tenancy/membershipsStore.js";
import { createTenant } from "../tenancy/tenantsStore.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  withTenantTransaction,
} from "../testSupport/testDb.js";

let adminPool: Pool;

const inSystem = <T>(fn: () => Promise<T>): Promise<T> => runAsSystem("tenantMembershipsTest", fn);

type MembershipRole = "owner" | "editor" | "viewer";
type MembershipState = "active" | "left" | "removed";

async function newUser(): Promise<{ id: string; tenantId: string }> {
  const tenantId = await createTestTenant(adminPool);
  const user = await createUser(adminPool, { email: `${randomUUID()}@example.test`, passwordHash: "x", tenantId });
  return { id: user.id, tenantId };
}

// The membership routes arrive later; a space member exists here only through this insert.
async function addMembership(
  tenantId: string,
  userId: string,
  role: MembershipRole,
  state: MembershipState = "active",
): Promise<void> {
  await adminPool.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, $4)", [
    tenantId,
    userId,
    role,
    state,
  ]);
}

async function membershipsOf(userId: string): Promise<{ tenant_id: string; role: string; state: string }[]> {
  const { rows } = await adminPool.query<{ tenant_id: string; role: string; state: string }>(
    "SELECT tenant_id, role, state FROM tenant_memberships WHERE user_id = $1",
    [userId],
  );
  return rows;
}

beforeAll(() => {
  adminPool = getTestPool();
});

afterAll(async () => {
  await adminPool?.end();
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

describe("personal tenant membership", () => {
  it("is created with the user by the store and by a raw insert", async () => {
    const viaStore = await newUser();
    const rawTenant = await createTestTenant(adminPool);
    const { rows } = await adminPool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, tenant_id) VALUES ($1, 'x', $2) RETURNING id",
      [`${randomUUID()}@example.test`, rawTenant],
    );
    const rawUserId = rows[0]!.id;

    expect(await membershipsOf(viaStore.id)).toEqual([
      { tenant_id: viaStore.tenantId, role: "owner", state: "active" },
    ]);
    expect(await membershipsOf(rawUserId)).toEqual([{ tenant_id: rawTenant, role: "owner", state: "active" }]);
  });

  it("refuses a user bound to a space tenant and writes no user and no membership", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });

    await expect(
      createUser(adminPool, { email: `${randomUUID()}@example.test`, passwordHash: "x", tenantId: spaceId }),
    ).rejects.toMatchObject({ code: "23514", table: "users" });

    const users = await adminPool.query("SELECT 1 FROM users");
    const memberships = await adminPool.query("SELECT 1 FROM tenant_memberships");
    expect([users.rowCount, memberships.rowCount]).toEqual([0, 0]);
  });

  it("refuses to rebind an existing user to a space tenant", async () => {
    const user = await newUser();
    const spaceId = await createTestTenant(adminPool, { kind: "space" });

    await expect(
      adminPool.query("UPDATE users SET tenant_id = $1 WHERE id = $2", [spaceId, user.id]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("is created for a tenant that createTenant makes with the personal kind", async () => {
    const tenantId = await inSystem(() =>
      withTransaction(adminPool, (client) => createTenant(client, "personal", "active")),
    );
    const kind = await adminPool.query<{ kind: string }>("SELECT kind FROM tenants WHERE id = $1", [tenantId]);
    expect(kind.rows).toEqual([{ kind: "personal" }]);
  });

  it("is created with kind space by createTenant for a space", async () => {
    const tenantId = await inSystem(() =>
      withTransaction(adminPool, (client) => createTenant(client, "space", "active")),
    );
    const kind = await adminPool.query<{ kind: string }>("SELECT kind FROM tenants WHERE id = $1", [tenantId]);
    expect(kind.rows).toEqual([{ kind: "space" }]);
  });
});

describe("tenant_memberships constraints", () => {
  it("accepts at most one active owner per tenant", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    const first = await newUser();
    const second = await newUser();
    await addMembership(spaceId, first.id, "owner");

    await expect(addMembership(spaceId, second.id, "owner")).rejects.toMatchObject({
      code: "23505",
      constraint: "tenant_memberships_active_owner_uq",
    });
    expect((await adminPool.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1", [spaceId])).rowCount).toBe(
      1,
    );
  });

  it("accepts a new active owner next to an owner who left, and more than one editor", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    const [previous, current, editorA, editorB] = [await newUser(), await newUser(), await newUser(), await newUser()];
    await addMembership(spaceId, previous.id, "owner", "left");
    await addMembership(spaceId, current.id, "owner");
    await addMembership(spaceId, editorA.id, "editor");
    await addMembership(spaceId, editorB.id, "editor");

    const { rows } = await adminPool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM tenant_memberships WHERE tenant_id = $1",
      [spaceId],
    );
    expect(rows).toEqual([{ n: "4" }]);
  });

  it.each([
    ["role", "admin", "active"],
    ["state", "owner", "pending"],
  ])("refuses an unknown %s", async (_column, role, state) => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    const user = await newUser();
    await expect(
      adminPool.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, $4)", [
        spaceId,
        user.id,
        role,
        state,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("user references of tenant tables", () => {
  const CASES: { table: string; column: string; deleteRule: "a" | "c"; insert: string }[] = [
    {
      table: "app_preferences",
      column: "user_id",
      deleteRule: "a",
      insert: "INSERT INTO app_preferences (tenant_id, user_id) VALUES ($1, $2)",
    },
    {
      table: "notification_preferences",
      column: "user_id",
      deleteRule: "a",
      insert: "INSERT INTO notification_preferences (tenant_id, user_id) VALUES ($1, $2)",
    },
    {
      table: "notifications",
      column: "user_id",
      deleteRule: "a",
      insert: `INSERT INTO notifications (tenant_id, user_id, kind, title, source_table, source_id, transition_instance)
               VALUES ($1, $2, 'approval_pending', 'title', 'approval_requests', 'source', 'instance')`,
    },
    {
      table: "tenant_exports",
      column: "requested_by",
      deleteRule: "a",
      insert: "INSERT INTO tenant_exports (tenant_id, requested_by) VALUES ($1, $2)",
    },
    {
      table: "mail_oauth_states",
      column: "user_id",
      deleteRule: "c",
      insert: `INSERT INTO mail_oauth_states (tenant_id, user_id, provider, state_hash, code_verifier_ciphertext,
                                             code_verifier_nonce, services)
               VALUES ($1, $2, 'gmail', 'hash', '\\x00', '\\x00', ARRAY['mail'])`,
    },
    {
      table: "member_calendar_addresses",
      column: "user_id",
      deleteRule: "c",
      insert: `INSERT INTO member_calendar_addresses (tenant_id, user_id, calendar_item_id, addresses)
               VALUES ($1, $2, gen_random_uuid(), ARRAY['member@example.test'])`,
    },
    {
      table: "semp_problems",
      column: "user_id",
      deleteRule: "a",
      insert: `INSERT INTO semp_problems (tenant_id, user_id, category, kind, severity, source_table, source_id, dedupe_key)
               VALUES ($1, $2, 'mail', 'sync', 'warning', 'mail_account_sync_state', gen_random_uuid(), 'key')`,
    },
    {
      table: "shared_health_records",
      column: "user_id",
      deleteRule: "c",
      insert: `INSERT INTO shared_health_records (tenant_id, item_id, user_id, source_item_id)
               VALUES ($1, gen_random_uuid(), $2, gen_random_uuid())`,
    },
    {
      table: "task_habits",
      column: "user_id",
      deleteRule: "a",
      insert: `INSERT INTO task_habits (tenant_id, user_id, series_id, enabled_on, schedule_epochs)
               VALUES ($1, $2, gen_random_uuid(), '2026-01-01', '[]')`,
    },
  ];
  const UNEXERCISED_TABLES = [
    ["agent_guidance_drift_findings", "resolved_by"],
    ["agent_runs", "actor_user_id"],
    ["approval_requests", "decided_by"],
    ["docs", "last_edited_by_user"],
    ["items", "created_by"],
    ["items", "last_edited_by"],
    ["member_property_values", "user_id"],
    ["project_agent_guidance", "owner_user_id"],
    ["space_calendar_feeds", "user_id"],
    ["space_event_bindings", "user_id"],
    ["space_invitations", "invited_by"],
  ];

  it("names tenant_memberships (tenant_id, user_id) in all nineteen keys, with the delete behavior they had", async () => {
    const { rows } = await adminPool.query<{ table_name: string; column_name: string; delete_rule: string }>(
      `SELECT c.relname::text AS table_name, a.attname::text AS column_name, k.confdeltype::text AS delete_rule
         FROM pg_constraint k
         JOIN pg_class c ON c.oid = k.conrelid
         JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[2]
        WHERE k.contype = 'f' AND k.confrelid = 'tenant_memberships'::regclass
          AND (SELECT a2.attname FROM pg_attribute a2 WHERE a2.attrelid = k.conrelid AND a2.attnum = k.conkey[1]) = 'tenant_id'
          AND c.relname <> 'tenant_memberships'
        ORDER BY 1, 2`,
    );
    const expected = [
      ...CASES.map((c) => [c.table, c.column, c.deleteRule]),
      ...UNEXERCISED_TABLES.map(([table, column]) => [table, column, "a"]),
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
    expect(rows.map((r) => [r.table_name, r.column_name, r.delete_rule])).toEqual(expected);
    const users = await adminPool.query(
      "SELECT 1 FROM pg_constraint WHERE confrelid = 'users'::regclass AND array_length(conkey, 1) = 2",
    );
    expect(users.rowCount).toBe(0);
  });

  describe.each(CASES)("$table.$column", ({ insert }) => {
    it("refuses a user without a membership in the row's tenant", async () => {
      const user = await newUser();
      const spaceId = await createTestTenant(adminPool, { kind: "space" });
      await expect(adminPool.query(insert, [spaceId, user.id])).rejects.toMatchObject({ code: "23503" });
    });

    it.each(["active", "left", "removed"] as const)(
      "accepts a member of the tenant whose membership is %s",
      async (state) => {
        const user = await newUser();
        const spaceId = await createTestTenant(adminPool, { kind: "space" });
        await addMembership(spaceId, user.id, "editor", state);
        await expect(adminPool.query(insert, [spaceId, user.id])).resolves.toMatchObject({ rowCount: 1 });
      },
    );

    it("accepts the user in its personal tenant", async () => {
      const user = await newUser();
      await expect(adminPool.query(insert, [user.tenantId, user.id])).resolves.toMatchObject({ rowCount: 1 });
    });
  });
});

describe("space_profiles", () => {
  const profile = { name: "Family", locale: "en", color: "#AABBCC", icon: "home" };
  const INSERT = "INSERT INTO space_profiles (tenant_id, name, locale, color, icon) VALUES ($1, $2, $3, $4, $5)";
  let dataPool: Pool;

  const inSpace = <T>(tenantId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> =>
    runAsSystem("tenantMembershipsTest", () => withTenantTransaction(dataPool, tenantId, fn));

  beforeAll(async () => {
    dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  });

  afterAll(async () => {
    await dataPool?.end();
  });

  it("refuses a row in a personal tenant and accepts one in a space tenant", async () => {
    const personalId = await createTestTenant(adminPool);
    const spaceId = await createTestTenant(adminPool, { kind: "space" });

    await expect(
      inSpace(personalId, (client) =>
        client.query(INSERT, [personalId, profile.name, profile.locale, profile.color, profile.icon]),
      ),
    ).rejects.toMatchObject({ code: "23514", table: "space_profiles" });
    await expect(
      inSpace(spaceId, (client) =>
        client.query(INSERT, [spaceId, profile.name, profile.locale, profile.color, profile.icon]),
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    expect((await adminPool.query("SELECT 1 FROM space_profiles")).rowCount).toBe(1);
  });

  it("is visible only in the scope of its own tenant and cannot be written for another", async () => {
    const spaceA = await createTestTenant(adminPool, { kind: "space" });
    const spaceB = await createTestTenant(adminPool, { kind: "space" });
    await inSpace(spaceA, (client) => client.query(INSERT, [spaceA, "Space A", "cs", null, null]));

    const seenInB = await inSpace(spaceB, (client) =>
      client.query<{ name: string }>("SELECT name FROM space_profiles"),
    );
    const seenInA = await inSpace(spaceA, (client) =>
      client.query<{ name: string }>("SELECT name FROM space_profiles"),
    );
    expect(seenInB.rows).toEqual([]);
    expect(seenInA.rows).toEqual([{ name: "Space A" }]);
    await expect(
      inSpace(spaceB, (client) => client.query(INSERT, [spaceA, "Other", "cs", null, null])),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it.each([
    ["a blank name", ["   ", "cs", null, null]],
    ["a name over 120 characters", ["x".repeat(121), "cs", null, null]],
    ["an unknown locale", ["Name", "de", null, null]],
    ["a lowercase color", ["Name", "cs", "#aabbcc", null]],
    ["an icon that is not kebab-case", ["Name", "cs", null, "Home Icon"]],
  ])("refuses %s", async (_name, values) => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    await expect(inSpace(spaceId, (client) => client.query(INSERT, [spaceId, ...values]))).rejects.toMatchObject({
      code: "23514",
    });
  });

  it("accepts a name of exactly 120 characters and no color or icon", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    await expect(
      inSpace(spaceId, (client) => client.query(INSERT, [spaceId, "x".repeat(120), "cs", null, null])),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});

describe("membershipsStore", () => {
  it.each([
    ["active", "editor", { role: "editor" }],
    ["left", "editor", null],
    ["removed", "viewer", null],
  ] as const)(
    "getActiveMembership and lockActiveMembership read a %s %s membership as %j",
    async (state, role, expected) => {
      const spaceId = await createTestTenant(adminPool, { kind: "space" });
      const user = await newUser();
      await addMembership(spaceId, user.id, role, state);

      expect(await getActiveMembership(adminPool, spaceId, user.id)).toEqual(expected);
      expect(
        await inSystem(() => withTransaction(adminPool, (client) => lockActiveMembership(client, spaceId, user.id))),
      ).toEqual(expected);
    },
  );

  it("returns null for a user without a membership in the tenant", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    const user = await newUser();

    expect(await getActiveMembership(adminPool, spaceId, user.id)).toBeNull();
    expect(
      await inSystem(() => withTransaction(adminPool, (client) => lockActiveMembership(client, spaceId, user.id))),
    ).toBeNull();
  });

  it.each(["provisioning", "suspended", "deleting"] as const)(
    "reads an active membership in a %s space as no membership",
    async (status) => {
      const spaceId = await createTestTenant(adminPool, { kind: "space", status });
      const user = await newUser();
      await addMembership(spaceId, user.id, "editor");

      expect(await getActiveMembership(adminPool, spaceId, user.id)).toBeNull();
      expect(
        await inSystem(() => withTransaction(adminPool, (client) => lockActiveMembership(client, spaceId, user.id))),
      ).toBeNull();
    },
  );

  it("reads the personal owner membership", async () => {
    const user = await newUser();
    expect(await getActiveMembership(adminPool, user.tenantId, user.id)).toEqual({ role: "owner" });
  });

  it("lockActiveMembership holds the row against a concurrent state change until its transaction ends", async () => {
    const spaceId = await createTestTenant(adminPool, { kind: "space" });
    const user = await newUser();
    await addMembership(spaceId, user.id, "editor");
    const other = await adminPool.connect();
    try {
      await inSystem(() =>
        withTransaction(adminPool, async (client) => {
          await lockActiveMembership(client, spaceId, user.id);
          await other.query("SET lock_timeout = '200ms'");
          await expect(
            other.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1 AND user_id = $2", [
              spaceId,
              user.id,
            ]),
          ).rejects.toMatchObject({ code: "55P03" });
        }),
      );
      await other.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1 AND user_id = $2", [
        spaceId,
        user.id,
      ]);
    } finally {
      other.release();
    }
    expect(await getActiveMembership(adminPool, spaceId, user.id)).toBeNull();
  });

  it("listActiveSpaceMemberships lists active memberships in active spaces only", async () => {
    const user = await newUser();
    const other = await newUser();
    const editorSpace = await createTestTenant(adminPool, { kind: "space" });
    const ownerSpace = await createTestTenant(adminPool, { kind: "space" });
    const leftSpace = await createTestTenant(adminPool, { kind: "space" });
    const removedSpace = await createTestTenant(adminPool, { kind: "space" });
    const suspendedSpace = await createTestTenant(adminPool, { kind: "space", status: "suspended" });
    const deletingSpace = await createTestTenant(adminPool, { kind: "space", status: "deleting" });
    const othersSpace = await createTestTenant(adminPool, { kind: "space" });
    await addMembership(editorSpace, user.id, "editor");
    await addMembership(ownerSpace, user.id, "owner");
    await addMembership(leftSpace, user.id, "viewer", "left");
    await addMembership(removedSpace, user.id, "viewer", "removed");
    await addMembership(suspendedSpace, user.id, "viewer");
    await addMembership(deletingSpace, user.id, "viewer");
    await addMembership(othersSpace, other.id, "owner");

    const listed = await listActiveSpaceMemberships(adminPool, user.id);

    expect(listed).toHaveLength(2);
    expect(listed).toEqual(
      expect.arrayContaining([
        { tenantId: editorSpace, role: "editor" },
        { tenantId: ownerSpace, role: "owner" },
      ]),
    );
    expect(await listActiveSpaceMemberships(adminPool, randomUUID())).toEqual([]);
  });
});
