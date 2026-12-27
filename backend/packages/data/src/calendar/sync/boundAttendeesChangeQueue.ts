// The queue of the guest changes of bound Events (`boundAttendeesChangeJob.ts`): one per Event, so they run in order.
import { requireSingleRow, type Queryable } from "../../db/pool.js";

export function boundAttendeesQueueName(eventItemId: string): string {
  return `calendar-bound-attendees:${eventItemId}`;
}

/**
 * Whether a change of the guests of the space's series or single Event waits, is being retried or runs. A job whose
 * attempts are used up keeps its row until it is pruned and is not on its way. Reads graphile-worker 0.17.3's `jobs`
 * view.
 */
export async function hasWaitingBoundAttendeesChange(client: Queryable, eventItemId: string): Promise<boolean> {
  const { rows } = await client.query<{ waiting: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM graphile_worker.jobs
        WHERE queue_name = $1 AND (locked_at IS NOT NULL OR attempts < max_attempts)
     ) AS waiting`,
    [boundAttendeesQueueName(eventItemId)],
  );
  return requireSingleRow(rows, "bound attendees change job lookup").waiting;
}
