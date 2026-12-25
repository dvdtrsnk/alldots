import type { Pool } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { getTenantKind } from "../auth/usersStore.js";
import { createComputedKeyRegistry } from "../chokePoint/computedKeyRegistry.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { requireAffectedRows, withTransaction, type Queryable } from "../db/pool.js";
import { seedDefaultInboxItemTypes } from "../inbox/defaultInboxTypes.js";
import { isProjectSpace } from "../projectTransfer/transferStore.js";
import { seedSystem, type SeedSystemOptions } from "../seed/seedSystem.js";
import { logger } from "./logger.js";
import { publishSpaceActivated } from "./membershipSignal.js";
import { getSpaceProfile } from "./spaceProfilesStore.js";

/**
 * Throws unless RLS applies to the connection's role: provisioning reads "already seeded?", which a
 * superuser or table owner would answer across every tenant.
 */
export async function assertRowSecurityActive(queryable: Queryable): Promise<void> {
  const { rows } = await queryable.query<{ active: boolean }>(
    "SELECT row_security_active('public.databases') AS active",
  );
  if (rows[0]?.active !== true) {
    throw new Error(
      "Tenant provisioning must run as a role row-level security applies to (for example alldots_data), not as a superuser or table owner",
    );
  }
}

/** `left-to-transfer`: a project space without a profile, which only its transfer can complete. */
export type ProvisionOutcome = "created" | "already-provisioned" | "left-to-transfer";

/**
 * Seeds the tenant's system databases, then moves `provisioning` to `active`; a personal tenant also gets the default
 * Inbox item types, which a space never has. A `suspended` tenant is seeded and stays suspended; `deleting` or
 * unknown rejects. Runs in the tenant's scope on a role RLS applies to. `options.spaceTimezone` is the time zone of a
 * space created now; a space provisioned without it starts in the default one.
 *
 * A project space is never activated here: it stays `provisioning` until its project has moved in. One that has no
 * profile and gets none from `options.spaceProfile` is left as it is, since the name, locale and time zone are read in
 * its owner's tenant by the transfer.
 *
 * Resolves `"created"` exactly when this call wrote the structural seed, so of two concurrent calls
 * exactly one reports it.
 */
export async function provisionTenant(
  pool: Pool,
  tenantId: string,
  options: SeedSystemOptions = {},
): Promise<ProvisionOutcome> {
  return runInTenant(tenantId, async () => {
    await assertRowSecurityActive(pool);
    if (options.spaceProfile === undefined && (await awaitsProfileOfTransfer(pool, tenantId))) {
      return "left-to-transfer";
    }
    const seeded = await seedSystem(pool, createViewTypeRegistry(), createComputedKeyRegistry(), options);
    // After the system seed, whose databases the defaults target. Only defaults the tenant's marker does not
    // list are created, so a repeated provisioning adds none.
    if ((await getTenantKind(pool)) === "personal") {
      await withTransaction(pool, async (client) => {
        await seedDefaultInboxItemTypes(client);
      });
    }
    await withTransaction(pool, async (client) => {
      const { rows } = await client.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1 FOR UPDATE", [
        tenantId,
      ]);
      const status = rows[0]?.status;
      if (status === "provisioning") {
        if (await isProjectSpace(client, tenantId)) return;
        const result = await client.query(
          "UPDATE tenants SET status = 'active', status_changed_at = now() WHERE id = $1",
          [tenantId],
        );
        requireAffectedRows(result, "activating the provisioned tenant");
        await publishSpaceActivated(client, tenantId);
      } else if (status !== "active" && status !== "suspended") {
        throw new Error(`provisionTenant: tenant ${tenantId} is ${status ?? "missing"}`);
      }
    });
    return seeded === "created" ? "created" : "already-provisioned";
  });
}

async function awaitsProfileOfTransfer(pool: Pool, tenantId: string): Promise<boolean> {
  if ((await getTenantKind(pool)) !== "space" || (await getSpaceProfile(pool)) !== null) return false;
  return isProjectSpace(pool, tenantId);
}

/**
 * Runs `fn` sequentially in the scope of every `provisioning`, `active` and `suspended` tenant (never
 * `deleting`). A failure does not stop the rest; an `AggregateError` naming the failed ids follows.
 */
export async function forEachMaintainedTenant(pool: Pool, fn: (tenantId: string) => Promise<void>): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM tenants WHERE status IN ('provisioning','active','suspended') ORDER BY created_at, id",
  );
  const failed: string[] = [];
  const errors: unknown[] = [];
  for (const { id } of rows) {
    try {
      await runInTenant(id, () => fn(id));
    } catch (err) {
      logger.error({ errorName: errorName(err), tenantId: id }, "Per-tenant deploy work failed");
      failed.push(id);
      errors.push(err);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `${errors.length} of ${rows.length} tenants failed: ${failed.join(", ")}`);
  }
}
