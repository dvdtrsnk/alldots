import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";

/**
 * Queues one run of the transfer's job; the payload is the transfer's id alone. A job of the transfer that waits is
 * replaced; with `keepPlace` it keeps its time, so a repeated enqueue does not move it behind newer jobs. On the client
 * of a transaction the job commits with it.
 */
export async function enqueueProjectTransfer(
  client: Pool | PoolClient,
  transferId: string,
  options: { runAt?: Date; keepPlace?: boolean } = {},
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.PROJECT_TRANSFER,
    { transferId },
    {
      jobKey: `project-transfer:${transferId}`,
      jobKeyMode: options.keepPlace === true ? "preserve_run_at" : "replace",
      runAt: options.runAt,
    },
  );
}
