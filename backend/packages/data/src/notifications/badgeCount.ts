import type { Pool, PoolClient } from "pg";
import { countPendingInvitations } from "../calendar/pendingInvitationCount.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import { countPendingApprovalRequests } from "../mcp/approvalRequestsStore.js";
import { withTransaction } from "../db/pool.js";
import { acrossUserTenants, inPersonalTenantOf } from "../tenancy/userTenants.js";
import { leaveOutFailedSpace } from "./failedSpace.js";
import { getNotificationPreferences } from "./notificationPreferencesStore.js";

export interface BadgeCounts {
  /** Every source kind, so it equals the approval queue's pending count. */
  pendingApprovals: number;
  pendingInvites: number;
  /** Open Inbox cards only; pending approvals are `pendingApprovals`, so none is counted twice. */
  openInboxItems: number;
}

/** The counts of the tenant the client is in. */
async function loadTenantBadgeCounts(client: PoolClient, userId: string): Promise<BadgeCounts> {
  const pendingApprovals = await countPendingApprovalRequests(client, { ownerUserId: userId, sourceKinds: null });
  const pendingInvites = await countPendingInvitations(client);
  const openInboxItems = await countOpenInboxCards(client, { ownerUserId: userId, approvalSourceKinds: [] });
  return { pendingApprovals, pendingInvites, openInboxItems };
}

/**
 * The user's counts summed over their personal tenant and every space they are an active member of, read one tenant
 * at a time. A space that cannot be read is logged and counts as nothing. Shared by `GET /api/badge-counts` and
 * `computeBadgeForUser` so preview and device badge agree.
 */
export async function loadBadgeCounts(pool: Pool, userId: string): Promise<BadgeCounts> {
  const perTenant = await acrossUserTenants(
    pool,
    userId,
    () => withTransaction(pool, (client) => loadTenantBadgeCounts(client, userId)),
    leaveOutFailedSpace,
  );
  return perTenant.reduce<BadgeCounts>(
    (sum, { value }) => ({
      pendingApprovals: sum.pendingApprovals + value.pendingApprovals,
      pendingInvites: sum.pendingInvites + value.pendingInvites,
      openInboxItems: sum.openInboxItems + value.openInboxItems,
    }),
    { pendingApprovals: 0, pendingInvites: 0, openInboxItems: 0 },
  );
}

/**
 * Sum of the counts the user's preferences enable; `0` clears the badge. The preferences are the user's own, read in
 * their personal tenant.
 */
export async function computeBadgeForUser(pool: Pool, userId: string): Promise<number> {
  const preferences = await inPersonalTenantOf(pool, userId, (client) => getNotificationPreferences(client, userId));
  const counts = await loadBadgeCounts(pool, userId);
  return (
    (preferences.badgeApprovals ? counts.pendingApprovals : 0) +
    (preferences.badgeInvites ? counts.pendingInvites : 0) +
    (preferences.badgeInbox ? counts.openInboxItems : 0)
  );
}
