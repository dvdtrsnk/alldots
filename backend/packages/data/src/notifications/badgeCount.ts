import type { PoolClient } from "pg";
import { countPendingInvitations } from "../calendar/pendingInvitationCount.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import { countPendingApprovalRequests } from "../mcp/approvalRequestsStore.js";
import { getNotificationPreferences } from "./notificationPreferencesStore.js";

export interface BadgeCounts {
  /** Every source kind, so it equals the approval queue's pending count. */
  pendingApprovals: number;
  pendingInvites: number;
  /** Open Inbox cards only; pending approvals are `pendingApprovals`, so none is counted twice. */
  openInboxItems: number;
}

/** Shared by `GET /api/badge-counts` and `computeBadgeForUser` so preview and device badge agree. */
export async function loadBadgeCounts(client: PoolClient, userId: string): Promise<BadgeCounts> {
  const pendingApprovals = await countPendingApprovalRequests(client, { ownerUserId: userId, sourceKinds: null });
  const pendingInvites = await countPendingInvitations(client);
  const openInboxItems = await countOpenInboxCards(client, { ownerUserId: userId, approvalSourceKinds: [] });
  return { pendingApprovals, pendingInvites, openInboxItems };
}

/** Sum of the counts the user's preferences enable; `0` clears the badge. */
export async function computeBadgeForUser(client: PoolClient, userId: string): Promise<number> {
  const preferences = await getNotificationPreferences(client, userId);
  const counts = await loadBadgeCounts(client, userId);
  return (
    (preferences.badgeApprovals ? counts.pendingApprovals : 0) +
    (preferences.badgeInvites ? counts.pendingInvites : 0) +
    (preferences.badgeInbox ? counts.openInboxItems : 0)
  );
}
