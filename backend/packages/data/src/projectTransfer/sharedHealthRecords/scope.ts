// How this module writes: in the space's scope from whatever transaction ends or follows a copy, and past the guard that
// refuses every other write of one.
import type { PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";

/**
 * Runs `work` with `app.tenant_id` set to `tenantId` and puts the tenant back. A failure leaves it, since the
 * transaction rolls back with it.
 */
export async function inTenantOf<T>(client: PoolClient, tenantId: string, work: () => Promise<T>): Promise<T> {
  const { rows } = await client.query<{ tenant_id: string }>(
    "SELECT coalesce(current_setting('app.tenant_id', true), '') AS tenant_id",
  );
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  const result = await runDetachedAsSystem("shared-health", () => runInTenant(tenantId, work));
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [rows[0]?.tenant_id ?? ""]);
  return result;
}

/** Runs `work` as the writer of health copies, which the database lets write them. */
export async function asHealthCopyWriter<T>(client: PoolClient, work: () => Promise<T>): Promise<T> {
  const { rows } = await client.query<{ prior: string }>(
    "SELECT coalesce(current_setting('alldots.health_copy_writer', true), '') AS prior",
  );
  await client.query("SELECT set_config('alldots.health_copy_writer', 'on', true)");
  const result = await work();
  await client.query("SELECT set_config('alldots.health_copy_writer', $1, true)", [rows[0]?.prior ?? ""]);
  return result;
}
