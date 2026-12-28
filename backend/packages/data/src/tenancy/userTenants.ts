import type { Pool, PoolClient } from "pg";
import { currentTenantScope, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { getTenantKind, getTenantUserId } from "../auth/usersStore.js";
import { requireSingleRow, withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { getActiveSpaceMembership, listActiveSpaceMemberships, type MembershipRole } from "./membershipsStore.js";

/** One tenant of a user: their personal tenant (`spaceId` `null`) or a space they are an active member of. */
export interface UserTenant {
  tenantId: string;
  spaceId: string | null;
  /** The user's role in the space; `null` in their personal tenant. */
  role: MembershipRole | null;
}

async function personalTenantIdOf(pool: Pool, userId: string): Promise<string> {
  const { rows } = await pool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [userId]);
  return requireSingleRow(rows, "user personal tenant").tenant_id;
}

function runInUserTenant<T>(tenant: UserTenant, userId: string, work: () => Promise<T>): Promise<T> {
  return tenant.role === null
    ? runInTenant(tenant.tenantId, work)
    : runInSpace(tenant.tenantId, { userId, role: tenant.role }, work);
}

/**
 * A user's work that spans their tenants: runs `work` in the user's personal tenant, then in each space in which they
 * hold an active membership, one tenant at a time, and returns the results in that order. It leaves the caller's
 * tenant scope, so a queue job or a request of any tenant can call it, and `work` must not depend on the caller's
 * transaction. A space whose membership ended after the list was read is left out, as `work` found it closed.
 * Without `onFailure` any other error ends the whole call. With it, the tenant that failed is left out of the results,
 * `onFailure` is told which one, and the rest are run; what `onFailure` throws ends the call.
 * `userId` is the session user or the verified recipient of the caller's job, never a value the caller claimed.
 */
export function acrossUserTenants<T>(
  pool: Pool,
  userId: string,
  work: (tenant: UserTenant) => Promise<T>,
  onFailure?: (tenant: UserTenant, error: unknown) => void,
): Promise<{ tenant: UserTenant; value: T }[]> {
  return runDetachedAsSystem("user-tenants", async () => {
    const tenants: UserTenant[] = [
      { tenantId: await personalTenantIdOf(pool, userId), spaceId: null, role: null },
      ...(await listActiveSpaceMemberships(pool, userId)).map(({ tenantId, role }): UserTenant => ({
        tenantId,
        spaceId: tenantId,
        role,
      })),
    ];
    const results: { tenant: UserTenant; value: T }[] = [];
    for (const tenant of tenants) {
      try {
        results.push({ tenant, value: await runInUserTenant(tenant, userId, () => work(tenant)) });
      } catch (error) {
        if (tenant.spaceId !== null && error instanceof NotFoundError) continue;
        if (!onFailure) throw error;
        onFailure(tenant, error);
      }
    }
    return results;
  });
}

/**
 * Whether the user's personal tenant is `active`, read from any scope. `inPersonalTenantScopeOf` opens a suspended one
 * too, so work that would reach the user's provider accounts asks this first.
 */
export function hasActivePersonalTenant(pool: Pool, userId: string): Promise<boolean> {
  return runDetachedAsSystem("user-personal-tenant", async () => {
    const { rows } = await pool.query<{ active: boolean }>(
      "SELECT t.status = 'active' AS active FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1",
      [userId],
    );
    return requireSingleRow(rows, "user personal tenant").active;
  });
}

/** `work` in the scope of the user's personal tenant, from any scope, with no transaction open. */
export function inPersonalTenantScopeOf<T>(pool: Pool, userId: string, work: () => Promise<T>): Promise<T> {
  return runDetachedAsSystem("user-personal-tenant", async () =>
    runInTenant(await personalTenantIdOf(pool, userId), work),
  );
}

/** `work` in a transaction of the user's personal tenant, from any scope. */
export function inPersonalTenantOf<T>(
  pool: Pool,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return inPersonalTenantScopeOf(pool, userId, () => withTransaction(pool, work));
}

/**
 * Whether the user is the user of the personal tenant in scope, or an active member of the space in scope. A job that
 * reads a table without row-level security for a user it was given checks this first.
 */
export async function belongsToCurrentTenant(client: PoolClient, userId: string): Promise<boolean> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return false;
  if ((await getTenantKind(client)) === "space") {
    return (await getActiveSpaceMembership(client, scope.tenantId, userId)) !== null;
  }
  return (await getTenantUserId(client)) === userId;
}
