// `space_event_bindings`: which member's calendar copy follows which space Event, and as what. A global table of ids,
// roles, flags and states; this module is its only writer. The provider identity of the bound Event is in the member's
// `bound_event_remote_state` (`sync/calendarSyncStore.ts`).
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

const BINDING_STATES = ["active", "ended"] as const;

export const BINDING_ROLES = ["sourceOfTruth", "observer", "attendee"] as const;

export type BindingRole = (typeof BINDING_ROLES)[number];

export interface SpaceEventBinding {
  id: string;
  role: BindingRole;
  state: (typeof BINDING_STATES)[number];
  /** `null` once the member's account is purged. */
  userId: string | null;
  /** The member's calendar, an item of their personal tenant. */
  calendarItemId: string;
  writable: boolean;
  privateDetails: boolean;
}

const bindingRow = z.object({
  id: z.uuid(),
  role: z.enum(BINDING_ROLES),
  state: z.enum(BINDING_STATES),
  user_id: z.uuid().nullable(),
  calendar_item_id: z.uuid(),
  writable: z.boolean(),
  private_details: z.boolean(),
});

const BINDING_COLUMNS = "id, role, state, user_id, calendar_item_id, writable, private_details";

function bindingOf(row: z.infer<typeof bindingRow>): SpaceEventBinding {
  return {
    id: row.id,
    role: row.role,
    state: row.state,
    userId: row.user_id,
    calendarItemId: row.calendar_item_id,
    writable: row.writable,
    privateDetails: row.private_details,
  };
}

/** The active `sourceOfTruth` binding of a space Event; `null` when it has none. With `lock`, the row stays as it is until the transaction ends. */
export async function getSourceOfTruthBinding(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
  options: { lock?: "share" } = {},
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND state = 'active' AND role = 'sourceOfTruth'
     ${options.lock === "share" ? "FOR SHARE" : ""}`,
    [spaceId, eventId],
  );
  return rows[0] === undefined ? null : bindingOf(bindingRow.parse(rows[0]));
}

/** A binding by its id; `null` when there is none. With `lock`, the row stays as it is until the transaction ends. */
export async function getSpaceEventBindingById(
  client: Pool | PoolClient,
  spaceId: string,
  bindingId: string,
  options: { lock?: "share" } = {},
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings WHERE tenant_id = $1 AND id = $2
     ${options.lock === "share" ? "FOR SHARE" : ""}`,
    [spaceId, bindingId],
  );
  return rows[0] === undefined ? null : bindingOf(bindingRow.parse(rows[0]));
}

/** Every binding of a space Event, active and ended, in the order they were made. */
export async function listEventBindings(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
): Promise<SpaceEventBinding[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2
      ORDER BY created_at, id`,
    [spaceId, eventId],
  );
  return rows.map((row) => bindingOf(bindingRow.parse(row)));
}

const sourceOfTruthRow = z.object({ event_id: z.uuid() });

/** The ids of the space Events whose active `sourceOfTruth` binding is another member's than `userId`. */
export async function listSourceOfTruthEventIdsOfOthers(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
): Promise<string[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_id FROM space_event_bindings
      WHERE tenant_id = $1 AND state = 'active' AND role = 'sourceOfTruth' AND user_id <> $2
      ORDER BY event_id`,
    [spaceId, userId],
  );
  return rows.map((row) => sourceOfTruthRow.parse(row).event_id);
}

export interface MemberBindingKey {
  spaceId: string;
  /** The space Event the binding is of: the series master for a series. */
  eventId: string;
  calendarItemId: string;
}

const memberBindingRow = bindingRow.extend({ tenant_id: z.uuid(), event_id: z.uuid() });

export const memberBindingKey = (key: MemberBindingKey): string =>
  `${key.spaceId}:${key.eventId}:${key.calendarItemId}`;

/** The user's active bindings of `keys`, by `memberBindingKey`; a key with no active binding is absent. */
export async function listActiveMemberBindings(
  client: Pool | PoolClient,
  userId: string,
  keys: readonly MemberBindingKey[],
): Promise<Map<string, SpaceEventBinding>> {
  if (keys.length === 0) return new Map();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT b.tenant_id, b.event_id, b.id, b.role, b.state, b.user_id, b.calendar_item_id, b.writable, b.private_details
       FROM space_event_bindings b
       JOIN unnest($2::uuid[], $3::uuid[], $4::uuid[]) AS k(tenant_id, event_id, calendar_item_id)
         ON b.tenant_id = k.tenant_id AND b.event_id = k.event_id AND b.calendar_item_id = k.calendar_item_id
      WHERE b.user_id = $1 AND b.state = 'active'`,
    [userId, keys.map((key) => key.spaceId), keys.map((key) => key.eventId), keys.map((key) => key.calendarItemId)],
  );
  return new Map(
    rows.map((raw) => {
      const row = memberBindingRow.parse(raw);
      return [
        memberBindingKey({ spaceId: row.tenant_id, eventId: row.event_id, calendarItemId: row.calendar_item_id }),
        bindingOf(row),
      ];
    }),
  );
}

export interface NewSpaceEventBinding {
  spaceId: string;
  eventId: string;
  userId: string;
  role: BindingRole;
  calendarItemId: string;
  writable: boolean;
  privateDetails: boolean;
}

/**
 * Inserts an active binding, or answers the member's active binding of the same Event and calendar when there is one,
 * which is what a retried attach or pairing relies on.
 */
export async function insertActiveSpaceEventBinding(
  client: PoolClient,
  input: NewSpaceEventBinding,
): Promise<SpaceEventBinding> {
  const values = [
    input.spaceId,
    input.eventId,
    input.userId,
    input.role,
    input.calendarItemId,
    input.writable,
    input.privateDetails,
  ];
  const inserted = await client.query<Record<string, unknown>>(
    `INSERT INTO space_event_bindings (tenant_id, event_id, user_id, role, calendar_item_id, writable, private_details, state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')
     ON CONFLICT (tenant_id, event_id, user_id, calendar_item_id) WHERE state = 'active' DO NOTHING
     RETURNING ${BINDING_COLUMNS}`,
    values,
  );
  if (inserted.rows[0] !== undefined) return bindingOf(bindingRow.parse(inserted.rows[0]));
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND calendar_item_id = $4 AND state = 'active'`,
    [input.spaceId, input.eventId, input.userId, input.calendarItemId],
  );
  if (rows[0] === undefined) throw new Error("The member's active binding disappeared during its insert");
  return bindingOf(bindingRow.parse(rows[0]));
}

/**
 * Whether the Event's description and link stay out of the space: the setting of its latest `sourceOfTruth` binding,
 * active or ended, so a member who pairs a copy later never writes what the attached member kept private.
 */
export async function eventKeepsDetailsPrivate(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ private_details: boolean }>(
    `SELECT private_details FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND role = 'sourceOfTruth'
      ORDER BY created_at DESC, id
      LIMIT 1`,
    [spaceId, eventId],
  );
  return rows[0]?.private_details === true;
}

/**
 * Ends the member's active `sourceOfTruth` bindings in the space; zero rows is valid, the member may have attached
 * nothing. Returns how many ended.
 */
export async function endMemberSourceOfTruthBindings(
  client: PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND user_id = $2 AND state = 'active' AND role = 'sourceOfTruth'`,
    [spaceId, userId],
  );
  return result.rowCount ?? 0;
}

/**
 * Ends every active binding of the member in the space; zero rows is valid, the member may hold none. Returns how many
 * ended.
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

/** Ends the active bindings among `bindingIds`; an ended or unknown id changes nothing. Returns how many ended. */
export async function endSpaceEventBindingsById(
  client: Pool | PoolClient,
  spaceId: string,
  bindingIds: readonly string[],
): Promise<number> {
  if (bindingIds.length === 0) return 0;
  const result = await client.query(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND state = 'active'`,
    [spaceId, bindingIds],
  );
  return result.rowCount ?? 0;
}

/** Ends every active binding of a space Event, whoever's. Returns how many ended. */
export async function endAllEventBindings(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND event_id = $2 AND state = 'active'`,
    [spaceId, eventId],
  );
  return result.rowCount ?? 0;
}

/**
 * Ends the member's active bindings of `keys`: the account the Event was bound to is gone or no longer lists its
 * calendar. A key of another member, or already ended, changes nothing. Returns how many ended.
 */
export async function endMemberBindings(
  client: Pool | PoolClient,
  userId: string,
  keys: readonly MemberBindingKey[],
): Promise<number> {
  if (keys.length === 0) return 0;
  const result = await client.query(
    `UPDATE space_event_bindings b SET state = 'ended', ended_at = now()
       FROM unnest($2::uuid[], $3::uuid[], $4::uuid[]) AS k(tenant_id, event_id, calendar_item_id)
      WHERE b.tenant_id = k.tenant_id AND b.event_id = k.event_id AND b.calendar_item_id = k.calendar_item_id
        AND b.user_id = $1 AND b.state = 'active'`,
    [userId, keys.map((key) => key.spaceId), keys.map((key) => key.eventId), keys.map((key) => key.calendarItemId)],
  );
  return result.rowCount ?? 0;
}
