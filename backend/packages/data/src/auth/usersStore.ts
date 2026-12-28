import type { Pool, PoolClient } from "pg";
import { requireAffectedRows, requireSingleRow } from "../db/pool.js";
import type { SupportedLocale } from "./locales.js";
import type { UserRole, UserRow } from "./types.js";

// Re-exported here because `index.ts` is at the ESLint line cap.
export { publishAccountInvalidation } from "./accountInvalidation.js";

type UserDbRow = {
  id: string;
  email: string;
  display_name: string | null;
  password_hash: string | null;
  locale: string;
  created_at: Date;
};

function mapRow(row: UserDbRow): UserRow {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    locale: row.locale,
    createdAt: row.created_at.toISOString(),
  };
}

export interface CreateUserInput {
  email: string;
  /** `null` for an account an external identity creates; it can get a password through a reset. */
  passwordHash: string | null;
  /** Column default (`cs`) when omitted. */
  locale?: string;
  tenantId: string;
  /** Column default (`member`) when omitted. */
  role?: UserRole;
  /** Request-supplied names must go through `normalizeDisplayName` first. */
  displayName?: string;
}

/** Throws `23505` if `email` is already taken. */
export async function createUser(client: Pool | PoolClient, input: CreateUserInput): Promise<UserRow> {
  const columns = ["email", "password_hash", "tenant_id"];
  const values: unknown[] = [input.email, input.passwordHash, input.tenantId];
  const optional: [string, unknown][] = [
    ["locale", input.locale],
    ["role", input.role],
    ["display_name", input.displayName],
  ];
  for (const [column, value] of optional) {
    if (value === undefined) continue;
    columns.push(column);
    values.push(value);
  }
  const placeholders = values.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await client.query<UserDbRow>(
    `INSERT INTO users (${columns.join(", ")}) VALUES (${placeholders})
     RETURNING id, email, display_name, password_hash, locale, created_at`,
    values,
  );
  return mapRow(requireSingleRow(rows, "users row"));
}

export async function getUserByEmail(client: Pool | PoolClient, email: string): Promise<UserRow | null> {
  const { rows } = await client.query<UserDbRow>(
    `SELECT id, email, display_name, password_hash, locale, created_at FROM users WHERE email = $1`,
    [email],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function getUserById(client: Pool | PoolClient, id: string): Promise<UserRow | null> {
  const { rows } = await client.query<UserDbRow>(
    `SELECT id, email, display_name, password_hash, locale, created_at FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function anyUserExists(client: Pool | PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ exists: boolean }>(`SELECT EXISTS(SELECT 1 FROM users) AS "exists"`);
  return rows[0]?.exists ?? false;
}

export type TenantKind = "personal" | "space";

/** A space has no user row, so a lookup that asks for "the user of this tenant" has no answer there. */
export class SpaceTenantUserLookupError extends Error {
  constructor(lookup: string) {
    super(`${lookup} asks for the user of the tenant, and a space tenant has none`);
    this.name = "SpaceTenantUserLookupError";
  }
}

type TenantUserRow = { kind: unknown; user_id: string | null; user_locale: string | null; space_locale: string | null };

function checkedTenantKind(value: unknown): TenantKind {
  if (value !== "personal" && value !== "space") throw new Error("Unknown value in column tenants.kind");
  return value;
}

async function readCurrentTenant(client: Pool | PoolClient) {
  const { rows } = await client.query<TenantUserRow>(
    `SELECT t.kind, u.id AS user_id, u.locale AS user_locale, p.locale AS space_locale
       FROM tenants t
       LEFT JOIN users u ON u.tenant_id = t.id
       LEFT JOIN space_profiles p ON p.tenant_id = t.id
      WHERE t.id = (SELECT app_tenant_default())
      LIMIT 1`,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    kind: checkedTenantKind(row.kind),
    userId: row.user_id,
    userLocale: row.user_locale,
    spaceLocale: row.space_locale,
  };
}

/** The kind of the tenant in scope; `null` outside a tenant scope. */
export async function getTenantKind(client: Pool | PoolClient): Promise<TenantKind | null> {
  return (await readCurrentTenant(client))?.kind ?? null;
}

/** Throws `SpaceTenantUserLookupError` for `lookup` when the tenant in scope is a space. */
export async function assertPersonalTenant(client: Pool | PoolClient, lookup: string): Promise<void> {
  if ((await getTenantKind(client)) === "space") throw new SpaceTenantUserLookupError(lookup);
}

/**
 * The user of a personal tenant, `null` without one or outside a tenant scope. Throws
 * `SpaceTenantUserLookupError` in a space.
 */
export async function getTenantUserId(client: Pool | PoolClient): Promise<string | null> {
  const tenant = await readCurrentTenant(client);
  if (tenant?.kind === "space") throw new SpaceTenantUserLookupError("getTenantUserId");
  return tenant?.userId ?? null;
}

/**
 * The language of the content stored in the tenant: the user's `locale` in a personal tenant and the
 * profile's in a space. `null` outside a tenant scope, without a user or a profile.
 */
export async function getTenantLocale(client: Pool | PoolClient): Promise<string | null> {
  const tenant = await readCurrentTenant(client);
  if (!tenant) return null;
  return tenant.kind === "space" ? tenant.spaceLocale : tenant.userLocale;
}

/**
 * The person responsible for the tenant: the user of a personal tenant, the active owner of a space.
 * `null` without one or outside a tenant scope.
 */
export async function getTenantOwnerUserId(client: Pool | PoolClient): Promise<string | null> {
  const tenant = await readCurrentTenant(client);
  if (!tenant) return null;
  if (tenant.kind === "personal") return tenant.userId;
  const { rows } = await client.query<{ user_id: string }>(
    `SELECT user_id FROM tenant_memberships
      WHERE tenant_id = (SELECT app_tenant_default()) AND role = 'owner' AND state = 'active'`,
  );
  return rows[0]?.user_id ?? null;
}

/**
 * In a space, holds the rows of every active membership `FOR SHARE`, in `user_id` order, until the transaction ends;
 * nothing in a personal tenant. A writer of something that an ownership transfer moves calls it in its write's
 * transaction before it names the owner: it then reads the owner a running transfer committed, and a later transfer
 * waits and sees what it wrote.
 */
export async function holdSpaceOwner(client: Pool | PoolClient): Promise<void> {
  if ((await getTenantKind(client)) !== "space") return;
  await client.query(
    `SELECT 1 FROM tenant_memberships
      WHERE tenant_id = (SELECT app_tenant_default()) AND state = 'active'
      ORDER BY user_id
        FOR SHARE`,
  );
}

/**
 * Who is told about the failure of work `userId` started: that user while they are an active member of the tenant in
 * scope, otherwise the tenant's owner.
 */
export async function getActiveMemberOrOwnerUserId(
  client: Pool | PoolClient,
  userId: string | null,
): Promise<string | null> {
  if (userId !== null) {
    const { rows } = await client.query(
      `SELECT 1 FROM tenant_memberships
        WHERE tenant_id = (SELECT app_tenant_default()) AND user_id = $1 AND state = 'active'`,
      [userId],
    );
    if (rows.length > 0) return userId;
  }
  return getTenantOwnerUserId(client);
}

/** Operator-alert recipients. Reads across tenants, so the caller must be in a system scope. */
export async function listAdminRecipients(
  client: Pool | PoolClient,
): Promise<Array<{ userId: string; tenantId: string }>> {
  const { rows } = await client.query<{ user_id: string; tenant_id: string }>(
    `SELECT u.id AS user_id, u.tenant_id
     FROM users u JOIN tenants t ON t.id = u.tenant_id
     WHERE u.role = 'admin' AND t.status = 'active'
     ORDER BY u.created_at, u.id`,
  );
  return rows.map((row) => ({ userId: row.user_id, tenantId: row.tenant_id }));
}

/** The locale of the user of a personal tenant. Same `null` cases and space failure as `getTenantUserId`. */
export async function getTenantUserLocale(client: Pool | PoolClient): Promise<string | null> {
  const tenant = await readCurrentTenant(client);
  if (tenant?.kind === "space") throw new SpaceTenantUserLookupError("getTenantUserLocale");
  return tenant?.userLocale ?? null;
}

export async function updateUserPasswordHash(
  client: Pool | PoolClient,
  id: string,
  passwordHash: string,
): Promise<void> {
  requireAffectedRows(
    await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, id]),
    "the users password hash update",
  );
}

/** `null` when nothing changed (same locale or no such user); a returned row means this call changed it. */
export async function updateUserLocale(
  client: Pool | PoolClient,
  userId: string,
  locale: SupportedLocale,
): Promise<UserRow | null> {
  const result = await client.query<UserDbRow>(
    `UPDATE users SET locale = $2 WHERE id = $1 AND locale IS DISTINCT FROM $2
     RETURNING id, email, display_name, password_hash, locale, created_at`,
    [userId, locale],
  );
  if ((result.rowCount ?? 0) === 0) return null;
  return mapRow(requireSingleRow(result.rows, "users row"));
}
