// How this module writes: in transactions of one tenant each, and in the space past the guard that refuses every other
// write of a copy.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { withTransaction } from "../../db/pool.js";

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

/** One transaction of one tenant, from outside every transaction. */
export function inOwnTransaction<T>(
  pool: Pool,
  tenantId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return runDetachedAsSystem("shared-health", () => runInTenant(tenantId, () => withTransaction(pool, work)));
}
