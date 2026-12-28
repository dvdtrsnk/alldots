import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { currentTenantScope } from "@alldots/shared";
import { getTenantKind } from "../auth/usersStore.js";
import type { Queryable } from "../db/pool.js";

/** Debounce: each enqueue pushes the run time out, so changes within the window send one push. */
export const BADGE_REFRESH_DELAY_MS = 5_000;

export const BADGE_REFRESH_MAX_ATTEMPTS = 3;

/**
 * One key per user in their personal tenant and one per space, so a refresh enqueued in a space and one in the user's
 * personal tenant do not replace each other.
 */
export function badgeRefreshJobKey(userId: string, spaceId: string | null = null): string {
  return spaceId === null ? `badge-refresh:${userId}` : `badge-refresh:${spaceId}:${userId}`;
}

/**
 * Commits with the caller's write. The job carries no badge; it is computed over all of the user's tenants when the job
 * runs. While a keyed job is running, graphile-worker adds a second one, so a change during a send is still sent.
 */
export async function enqueueBadgeRefresh(client: Queryable, userId: string): Promise<void> {
  const scope = currentTenantScope();
  const spaceId = scope?.kind === "tenant" && (await getTenantKind(client)) === "space" ? scope.tenantId : null;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.PUSH_BADGE_REFRESH,
    { userId },
    {
      jobKey: badgeRefreshJobKey(userId, spaceId),
      jobKeyMode: "replace",
      maxAttempts: BADGE_REFRESH_MAX_ATTEMPTS,
      runAt: new Date(Date.now() + BADGE_REFRESH_DELAY_MS),
    },
  );
}
