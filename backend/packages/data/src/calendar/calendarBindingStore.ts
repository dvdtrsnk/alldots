// `space_event_bindings`: which space Event follows which member's account calendar Event. A global table of ids, a
// flag and a state; this module is its only writer. The provider identity of the bound Event is in the member's
// `bound_event_remote_state` (`sync/calendarSyncStore.ts`).
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

const BINDING_STATES = ["active", "ended"] as const;

export interface SpaceEventBinding {
  state: (typeof BINDING_STATES)[number];
  /** `null` once the member's account is purged. */
  userId: string | null;
  privateDetails: boolean;
}

const bindingRow = z.object({
  state: z.enum(BINDING_STATES),
  user_id: z.uuid().nullable(),
  private_details: z.boolean(),
});

/** The binding of a space Event; `null` when it has none. With `lock`, the row stays as it is until the transaction ends. */
export async function getSpaceEventBinding(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
  options: { lock?: "share" } = {},
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT state, user_id, private_details FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2
     ${options.lock === "share" ? "FOR SHARE" : ""}`,
    [spaceId, eventId],
  );
  if (rows[0] === undefined) return null;
  const row = bindingRow.parse(rows[0]);
  return { state: row.state, userId: row.user_id, privateDetails: row.private_details };
}

export interface SpaceEventBindingKey {
  spaceId: string;
  /** The space Event the binding is of: the series master for a series. */
  eventId: string;
}

const bindingKeyRow = bindingRow.extend({ tenant_id: z.uuid(), event_id: z.uuid() });

/** The bindings of `keys`, by `${spaceId}:${eventId}`; a key with no binding is absent. */
export async function listSpaceEventBindings(
  client: Pool | PoolClient,
  keys: readonly SpaceEventBindingKey[],
): Promise<Map<string, SpaceEventBinding>> {
  if (keys.length === 0) return new Map();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT b.tenant_id, b.event_id, b.state, b.user_id, b.private_details
       FROM space_event_bindings b
       JOIN unnest($1::uuid[], $2::uuid[]) AS k(tenant_id, event_id)
         ON b.tenant_id = k.tenant_id AND b.event_id = k.event_id`,
    [keys.map((key) => key.spaceId), keys.map((key) => key.eventId)],
  );
  return new Map(
    rows.map((raw) => {
      const row = bindingKeyRow.parse(raw);
      return [
        `${row.tenant_id}:${row.event_id}`,
        { state: row.state, userId: row.user_id, privateDetails: row.private_details },
      ];
    }),
  );
}

/** A binding that already exists is left as it is, which is what a retried attach relies on. */
export async function insertActiveSpaceEventBinding(
  client: PoolClient,
  input: { spaceId: string; eventId: string; userId: string; privateDetails: boolean },
): Promise<void> {
  await client.query(
    `INSERT INTO space_event_bindings (tenant_id, event_id, user_id, private_details, state)
     VALUES ($1, $2, $3, $4, 'active')
     ON CONFLICT (tenant_id, event_id) DO NOTHING`,
    [input.spaceId, input.eventId, input.userId, input.privateDetails],
  );
}

/**
 * Ends the member's active bindings in the space; zero rows is valid, the member may have attached nothing. Returns
 * how many ended.
 */
export async function endMemberSpaceEventBindings(
  client: PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND state = 'active'`,
    [spaceId, userId],
  );
  return result.rowCount ?? 0;
}

/**
 * Leaves the user's bindings in the space ended and without a member, so the purge of their account can delete the
 * user. Returns how many rows changed.
 */
export async function detachUserFromSpaceEventBindings(
  client: PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE space_event_bindings
        SET user_id = NULL, state = 'ended', ended_at = COALESCE(ended_at, now())
      WHERE tenant_id = $1 AND user_id = $2`,
    [spaceId, userId],
  );
  return result.rowCount ?? 0;
}

/** Erases every binding of the space; the purge calls it before it deletes the space's memberships. */
export async function deleteSpaceEventBindings(client: PoolClient, spaceId: string): Promise<number> {
  const result = await client.query("DELETE FROM space_event_bindings WHERE tenant_id = $1", [spaceId]);
  return result.rowCount ?? 0;
}

/**
 * Ends the member's active bindings of `keys`: the account the Event was bound to is gone or no longer lists its
 * calendar. A key of another member, or already ended, changes nothing. Returns how many ended.
 */
export async function endSpaceEventBindings(
  client: Pool | PoolClient,
  userId: string,
  keys: readonly SpaceEventBindingKey[],
): Promise<number> {
  if (keys.length === 0) return 0;
  const result = await client.query(
    `UPDATE space_event_bindings b SET state = 'ended', ended_at = now()
       FROM unnest($2::uuid[], $3::uuid[]) AS k(tenant_id, event_id)
      WHERE b.tenant_id = k.tenant_id AND b.event_id = k.event_id AND b.user_id = $1 AND b.state = 'active'`,
    [userId, keys.map((key) => key.spaceId), keys.map((key) => key.eventId)],
  );
  return result.rowCount ?? 0;
}
