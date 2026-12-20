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

/** The binding of a space Event; `null` when it has none. */
export async function getSpaceEventBinding(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT state, user_id, private_details FROM space_event_bindings WHERE tenant_id = $1 AND event_id = $2",
    [spaceId, eventId],
  );
  if (rows[0] === undefined) return null;
  const row = bindingRow.parse(rows[0]);
  return { state: row.state, userId: row.user_id, privateDetails: row.private_details };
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
