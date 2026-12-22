import type { Pool, PoolClient } from "pg";

/** The member whose link the token is, and the space it reads. */
export interface CalendarFeedOwner {
  tenantId: string;
  userId: string;
}

/**
 * Gives the member of the space a new link, replacing the one they had; only the hash is stored. Returns when the
 * link was made, as the database reads it.
 */
export async function replaceMemberCalendarFeed(
  client: PoolClient,
  spaceId: string,
  userId: string,
  tokenHash: string,
): Promise<Date> {
  const { rows } = await client.query<{ created_at: Date }>(
    `INSERT INTO space_calendar_feeds (tenant_id, user_id, token_hash) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now()
     RETURNING created_at`,
    [spaceId, userId, tokenHash],
  );
  const row = rows[0];
  if (!row) throw new Error("The calendar feed upsert returned no row");
  return row.created_at;
}

/** When the member's link in the space was made; `null` without one. */
export async function readMemberCalendarFeedCreatedAt(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
): Promise<Date | null> {
  const { rows } = await client.query<{ created_at: Date }>(
    "SELECT created_at FROM space_calendar_feeds WHERE tenant_id = $1 AND user_id = $2",
    [spaceId, userId],
  );
  return rows[0]?.created_at ?? null;
}

/** Zero rows is valid: the member may have no link. Returns how many links were deleted. */
export async function deleteMemberCalendarFeed(client: PoolClient, spaceId: string, userId: string): Promise<number> {
  const result = await client.query("DELETE FROM space_calendar_feeds WHERE tenant_id = $1 AND user_id = $2", [
    spaceId,
    userId,
  ]);
  return result.rowCount ?? 0;
}

/** Erases every link of the space; the purge calls it before it deletes the space's memberships. */
export async function deleteSpaceCalendarFeeds(client: PoolClient, spaceId: string): Promise<number> {
  const result = await client.query("DELETE FROM space_calendar_feeds WHERE tenant_id = $1", [spaceId]);
  return result.rowCount ?? 0;
}

/**
 * Whose link the token is; `null` for a hash no link has and while the member's own account (the tenant of their
 * `users` row) is not `active`. The link's row stays, so it answers again once the account is `active` again.
 */
export async function findCalendarFeedOwner(
  client: Pool | PoolClient,
  tokenHash: string,
): Promise<CalendarFeedOwner | null> {
  const { rows } = await client.query<{ tenant_id: string; user_id: string }>(
    `SELECT f.tenant_id, f.user_id
       FROM space_calendar_feeds f
       JOIN users u ON u.id = f.user_id
       JOIN tenants account ON account.id = u.tenant_id
      WHERE f.token_hash = $1 AND account.status = 'active'`,
    [tokenHash],
  );
  const row = rows[0];
  return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
}
