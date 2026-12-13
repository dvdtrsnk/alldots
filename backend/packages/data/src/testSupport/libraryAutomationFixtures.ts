import type { PoolClient } from "pg";

/** No production path sets `locked`, so the fixture writes the row directly. */
export async function lockItemAutomation(client: PoolClient, itemId: string): Promise<void> {
  const result = await client.query(`UPDATE item_automation SET status = 'locked' WHERE item_id = $1`, [itemId]);
  if (result.rowCount !== 1) throw new Error(`item_automation row for item ${itemId} not found`);
}
