import type { Pool } from "pg";

/** The tables a test may reorder. The names reach SQL as identifiers, so the type is a closed list of literals. */
export type ReorderableTable =
  | "agent_runs"
  | "approval_requests"
  | "databases"
  | "items"
  | "mcp_tool_registrations"
  | "project_heartbeats"
  | "views";

/** Rewrites `tables` so that a scan meets their rows in id order, or in the reverse one. `pool` owns the tables. */
export async function storeInIdOrder(
  pool: Pool,
  tables: readonly ReorderableTable[],
  direction: "ASC" | "DESC",
): Promise<void> {
  for (const table of tables) {
    // `table` and `direction` are literals of closed types, never input.
    await pool.query(
      `CREATE INDEX heap_order_probe ON ${table} (id ${direction});
       CLUSTER ${table} USING heap_order_probe;
       DROP INDEX heap_order_probe;
       ANALYZE ${table}`,
    );
  }
}

/**
 * What `read` answers with the rows of `tables` stored in id order, and in the reverse one. An answer whose order
 * leaves ties open can differ between the two.
 */
export async function readInBothHeapOrders<T>(
  pool: Pool,
  tables: readonly ReorderableTable[],
  read: () => Promise<T>,
): Promise<{ ascending: T; descending: T }> {
  await storeInIdOrder(pool, tables, "ASC");
  const ascending = await read();
  await storeInIdOrder(pool, tables, "DESC");
  return { ascending, descending: await read() };
}
