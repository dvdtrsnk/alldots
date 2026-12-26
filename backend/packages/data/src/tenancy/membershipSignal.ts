import type { PoolClient } from "pg";

/** Cross-process membership signal; payload `{"spaceId":"<uuid>","userId":"<uuid>"}`, built by Postgres. */
export const MEMBERSHIP_CHANNEL = "alldots_membership";

/**
 * The expression that publishes the signal for each row of the CTE `changed(tenant_id, user_id)` a membership write
 * returns. It runs in the writing statement, so Postgres delivers it when that transaction commits and never when it
 * rolls back. A constant, never built from input.
 */
export const PUBLISH_MEMBERSHIP_SIGNAL_SQL = `pg_notify('${MEMBERSHIP_CHANNEL}', json_build_object('spaceId', changed.tenant_id, 'userId', changed.user_id)::text)`;

/**
 * Signals the accounts that have one of `emails` that what the space offers them changed. One statement whether or not
 * an account has an address, in the caller's transaction, like the signal of a membership write.
 */
export async function publishInvitationsChanged(
  client: PoolClient,
  spaceId: string,
  emails: readonly string[],
): Promise<void> {
  await client.query(
    `SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL}
       FROM (SELECT $1::uuid AS tenant_id, id AS user_id FROM users WHERE email = ANY($2::text[])) changed`,
    [spaceId, emails],
  );
}

/**
 * Signals each active member of the space, for the moment it becomes `active` and so starts to count in their list of
 * spaces. In the caller's transaction, like the signal of a membership write.
 */
export async function publishSpaceActivated(client: PoolClient, spaceId: string): Promise<void> {
  await client.query(
    `SELECT ${PUBLISH_MEMBERSHIP_SIGNAL_SQL}
       FROM tenant_memberships changed
       JOIN tenants t ON t.id = changed.tenant_id
      WHERE changed.tenant_id = $1 AND changed.state = 'active' AND t.kind = 'space'`,
    [spaceId],
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MembershipSignal {
  spaceId: string;
  userId: string;
}

/** Validates a membership payload, or `null` for anything but exactly the two uuids. */
export function parseMembershipSignal(payload: string): MembershipSignal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const keys = Object.keys(parsed).sort();
  if (keys.length !== 2 || keys[0] !== "spaceId" || keys[1] !== "userId") return null;
  const { spaceId, userId } = parsed as { spaceId: unknown; userId: unknown };
  if (typeof spaceId !== "string" || !UUID_PATTERN.test(spaceId)) return null;
  if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) return null;
  return { spaceId: spaceId.toLowerCase(), userId: userId.toLowerCase() };
}
