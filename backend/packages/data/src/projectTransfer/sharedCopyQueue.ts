// Queues the work that keeps a shared project's copies of people, companies and health records in step with their
// originals. The job of one copy runs in the tenant of its original, under one job key per space and original, so a
// burst of writes is one run. See docs/architecture/data-model-and-writes.md#one-owner-one-writer.
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { requireSingleRow } from "../db/pool.js";
import { tenantLane } from "../tenancy/tenantLane.js";
import { isProjectSpace } from "./transferStore.js";
import { hasFollowedOriginals, listFollowedOriginals } from "./copiesStore.js";

const SHARED_COPY_LANE = "shared-copy";

/** Edits of a notes page come in bursts; the run waits this long from the first. */
const PAGE_DEBOUNCE_MS = 10_000;

export async function enqueueSharedCopySync(
  client: PoolClient,
  spaceTenantId: string,
  originalId: string,
  options: { delayMs?: number } = {},
): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.SYNC_SHARED_COPY,
    { spaceId: spaceTenantId, originalId },
    {
      jobKey: `shared-copy:${spaceTenantId}:${originalId}`,
      jobKeyMode: options.delayMs === undefined ? "replace" : "preserve_run_at",
      runAt: options.delayMs === undefined ? undefined : new Date(Date.now() + options.delayMs),
      queueName: tenantLane(SHARED_COPY_LANE),
    },
  );
}

/** Queues, in the transaction of the write, the copies that show what one of the written items holds. */
export async function queueCopiesOfWrittenItems(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  for (const { spaceTenantId, originalId } of await listFollowedOriginals(client, itemIds)) {
    await enqueueSharedCopySync(client, spaceTenantId, originalId);
  }
}

/** The same for a write of a page, which the owner types in bursts. */
export async function queueCopiesOfWrittenPage(client: PoolClient, itemId: string): Promise<void> {
  // Most tenants have no copy anywhere, and a page is written at every keystroke.
  if (!(await hasFollowedOriginals(client))) return;
  for (const { spaceTenantId, originalId } of await listFollowedOriginals(client, [itemId])) {
    await enqueueSharedCopySync(client, spaceTenantId, originalId, { delayMs: PAGE_DEBOUNCE_MS });
  }
}

/**
 * Queues, in the transaction that gives a member their place in a project's space, the catch-up of the copies that
 * member brought there, which stopped following while they could not write.
 */
export async function queueCopiesOfReturningMember(
  client: PoolClient,
  spaceTenantId: string,
  userId: string,
): Promise<void> {
  if (!(await isProjectSpace(client, spaceTenantId))) return;
  const { rows } = await client.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [userId]);
  const personalTenantId = requireSingleRow(rows, "user personal tenant").tenant_id;
  // A job runs in the tenant of the scope that queued it, and the caller's is the space or nobody's.
  await runDetachedAsSystem("shared-copy", () =>
    runInTenant(personalTenantId, () =>
      enqueueJob(
        client,
        CORE_TASK_NAMES.SYNC_SHARED_COPIES_OF_MEMBER,
        { spaceId: spaceTenantId },
        { jobKey: `shared-copies-of-member:${spaceTenantId}:${userId}` },
      ),
    ),
  );
}
