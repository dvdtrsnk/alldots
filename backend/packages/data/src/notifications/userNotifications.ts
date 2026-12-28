import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { acrossUserTenants } from "../tenancy/userTenants.js";
import {
  listResolvedNotificationIds,
  listUnreadNotificationsForUser,
  MAX_UNREAD_NOTIFICATIONS_PER_QUERY,
  markAllNotificationsRead,
  type NotificationRow,
} from "./notificationsStore.js";
import { leaveOutFailedSpace } from "./failedSpace.js";

/** A notification of a user and the space it lives in; `null` for their personal tenant. */
export type UserNotification = NotificationRow & { spaceId: string | null };

export interface ResolvedNotificationId {
  id: string;
  resolvedAt: string;
  spaceId: string | null;
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const byCreation = (a: NotificationRow, b: NotificationRow): number =>
  byText(a.createdAt, b.createdAt) || byText(a.id, b.id);

/** Merges lists that are each ordered by `compare`, keeping each list's own order for entries that tie. */
function mergeOrdered<T>(lists: readonly (readonly T[])[], compare: (a: T, b: T) => number): T[] {
  const next = lists.map(() => 0);
  const merged: T[] = [];
  for (;;) {
    let best = -1;
    for (const [index, list] of lists.entries()) {
      const candidate = list[next[index]!];
      if (candidate === undefined) continue;
      const leader = best === -1 ? undefined : lists[best]![next[best]!];
      if (leader === undefined || compare(candidate, leader) < 0) best = index;
    }
    if (best === -1) return merged;
    merged.push(lists[best]![next[best]!++]!);
  }
}

/**
 * The user's unread notifications of their personal tenant and of every space they are an active member of; a space
 * that cannot be read is logged and left out.
 */
export async function listUnreadNotificationsAcrossTenants(pool: Pool, userId: string): Promise<UserNotification[]> {
  const perTenant = await acrossUserTenants(
    pool,
    userId,
    () => withTransaction(pool, (client) => listUnreadNotificationsForUser(client, userId)),
    leaveOutFailedSpace,
  );
  return mergeOrdered(
    perTenant.map(({ tenant, value }) => value.map((notification) => ({ ...notification, spaceId: tenant.spaceId }))),
    byCreation,
  ).slice(0, MAX_UNREAD_NOTIFICATIONS_PER_QUERY);
}

/** The next `limit` resolved ids after the cursor in `(resolvedAt, id)` order, over the same tenants. */
export async function listResolvedNotificationIdsAcrossTenants(
  pool: Pool,
  userId: string,
  since: string,
  limit: number,
  afterId?: string,
): Promise<ResolvedNotificationId[]> {
  const perTenant = await acrossUserTenants(pool, userId, () =>
    withTransaction(pool, (client) => listResolvedNotificationIds(client, userId, since, limit, afterId)),
  );
  return mergeOrdered(
    perTenant.map(({ tenant, value }) => value.map((entry) => ({ ...entry, spaceId: tenant.spaceId }))),
    (a, b) => byText(a.resolvedAt, b.resolvedAt) || byText(a.id, b.id),
  ).slice(0, limit);
}

/** Marks the user's unread notifications read in each tenant, one transaction per tenant. */
export async function markAllNotificationsReadAcrossTenants(pool: Pool, userId: string): Promise<UserNotification[]> {
  const perTenant = await acrossUserTenants(pool, userId, () =>
    withTransaction(pool, (client) => markAllNotificationsRead(client, userId)),
  );
  return mergeOrdered(
    perTenant.map(({ tenant, value }) => value.map((notification) => ({ ...notification, spaceId: tenant.spaceId }))),
    byCreation,
  );
}
