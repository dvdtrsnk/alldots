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

/** The user's unread notifications of their personal tenant and of every space they are an active member of. */
export async function listUnreadNotificationsAcrossTenants(pool: Pool, userId: string): Promise<UserNotification[]> {
  const perTenant = await acrossUserTenants(pool, userId, () =>
    withTransaction(pool, (client) => listUnreadNotificationsForUser(client, userId)),
  );
  return perTenant
    .flatMap(({ tenant, value }) => value.map((notification) => ({ ...notification, spaceId: tenant.spaceId })))
    .sort(byCreation)
    .slice(0, MAX_UNREAD_NOTIFICATIONS_PER_QUERY);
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
  return perTenant
    .flatMap(({ tenant, value }) => value.map((entry) => ({ ...entry, spaceId: tenant.spaceId })))
    .sort((a, b) => byText(a.resolvedAt, b.resolvedAt) || byText(a.id, b.id))
    .slice(0, limit);
}

/** Marks the user's unread notifications read in each tenant, one transaction per tenant. */
export async function markAllNotificationsReadAcrossTenants(pool: Pool, userId: string): Promise<UserNotification[]> {
  const perTenant = await acrossUserTenants(pool, userId, () =>
    withTransaction(pool, (client) => markAllNotificationsRead(client, userId)),
  );
  return perTenant
    .flatMap(({ tenant, value }) => value.map((notification) => ({ ...notification, spaceId: tenant.spaceId })))
    .sort(byCreation);
}
