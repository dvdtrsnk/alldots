import type { PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { requireRowCount } from "./movedRows.js";

/**
 * Assigns each live task among `itemIds`, open or finished, to `userId` alone, whatever it had, so that it stays in
 * that member's day, also on the day it was done, and in no other member's. Writes the rows directly, as a move does, so nobody is told. Runs
 * in the scope of the space the items moved into.
 */
export async function assignMovedTasks(client: PoolClient, itemIds: readonly string[], userId: string): Promise<void> {
  const tasks = await getDatabaseByModuleId(client, TASKS_MODULE_ID);
  if (!tasks) throw new Error("The space has no Tasks database");
  const moved = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $2 AND id = ANY($1::uuid[]) AND deleted_at IS NULL`,
    [itemIds, tasks.id],
  );
  const assigned = await client.query(
    `UPDATE items SET properties = jsonb_set(properties, '{assignees}', jsonb_build_array($2::text))
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [moved.rows.map((row) => row.id), userId],
  );
  requireRowCount({ rowCount: assigned.rowCount }, moved.rows.length, "the assignment of the moved tasks");
}
