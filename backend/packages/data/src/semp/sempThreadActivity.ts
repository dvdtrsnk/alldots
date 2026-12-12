import type { Queryable } from "../db/pool.js";

/**
 * Moves the thread an agent run belongs to up the activity ordering, inside the caller's transaction. GREATEST never
 * lowers newer activity (`now()` is the transaction start). A run without a thread leaves every row alone.
 */
export async function touchSempThreadActivityOfRun(client: Queryable, agentRunId: string): Promise<void> {
  await client.query(
    `UPDATE semp_threads SET last_activity_at = GREATEST(last_activity_at, now())
      WHERE id = (SELECT thread_id FROM agent_runs WHERE id = $1)`,
    [agentRunId],
  );
}
