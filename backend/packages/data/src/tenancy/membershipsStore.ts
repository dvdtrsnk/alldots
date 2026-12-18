import type { Pool, PoolClient } from "pg";

export type MembershipRole = "owner" | "editor" | "viewer";

const MEMBERSHIP_ROLES: readonly MembershipRole[] = ["owner", "editor", "viewer"];

function isMembershipRole(value: unknown): value is MembershipRole {
  return typeof value === "string" && (MEMBERSHIP_ROLES as readonly string[]).includes(value);
}

function checkedRole(value: unknown): MembershipRole {
  if (!isMembershipRole(value)) throw new Error("Unknown value in column tenant_memberships.role");
  return value;
}

async function readActiveMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
  lock: "" | " FOR SHARE",
): Promise<{ role: MembershipRole } | null> {
  // `lock` is one of the two constants of the type, never caller input, so the interpolation is safe.
  const { rows } = await client.query<{ role: unknown }>(
    `SELECT role FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND state = 'active'${lock}`,
    [tenantId, userId],
  );
  const row = rows[0];
  return row ? { role: checkedRole(row.role) } : null;
}

/** The user's role in the tenant, `null` unless the membership is `active`. */
export function getActiveMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
): Promise<{ role: MembershipRole } | null> {
  return readActiveMembership(client, tenantId, userId, "");
}

/** `getActiveMembership` that keeps the row from changing until the caller's transaction ends. */
export function lockActiveMembership(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<{ role: MembershipRole } | null> {
  return readActiveMembership(client, tenantId, userId, " FOR SHARE");
}

/**
 * The user's role in the tenant, `null` unless the tenant is an `active` space and the membership is `active`. A
 * personal tenant, an unknown id and a user without a membership are the same `null`.
 */
export async function getActiveSpaceMembership(
  client: Pool | PoolClient,
  tenantId: string,
  userId: string,
): Promise<{ role: MembershipRole } | null> {
  const { rows } = await client.query<{ role: unknown }>(
    `SELECT m.role
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.state = 'active' AND t.kind = 'space' AND t.status = 'active'`,
    [tenantId, userId],
  );
  const row = rows[0];
  return row ? { role: checkedRole(row.role) } : null;
}

/** The user's active memberships in spaces whose tenant is `active`; personal tenants are not listed. */
export async function listActiveSpaceMemberships(
  client: Pool | PoolClient,
  userId: string,
): Promise<{ tenantId: string; role: MembershipRole }[]> {
  const { rows } = await client.query<{ tenant_id: string; role: unknown }>(
    `SELECT m.tenant_id, m.role
       FROM tenant_memberships m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND m.state = 'active' AND t.kind = 'space' AND t.status = 'active'
      ORDER BY m.created_at, m.tenant_id`,
    [userId],
  );
  return rows.map((row) => ({ tenantId: row.tenant_id, role: checkedRole(row.role) }));
}

/** The first membership of a new space: its owner, `active`. */
export async function insertSpaceOwnerMembership(client: PoolClient, tenantId: string, userId: string): Promise<void> {
  await client.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')",
    [tenantId, userId],
  );
}

/** Erases every membership row of the tenant; the purge calls it before it deletes the users and the tenant. */
export async function deleteTenantMemberships(client: PoolClient, tenantId: string): Promise<number> {
  const result = await client.query("DELETE FROM tenant_memberships WHERE tenant_id = $1", [tenantId]);
  return result.rowCount ?? 0;
}
