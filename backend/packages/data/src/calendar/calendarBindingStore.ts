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

/** The member's oldest active `attendee` binding of a space Event (the series master for a series); `null` when they hold none. */
export async function getActiveAttendeeBinding(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
  userId: string,
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND state = 'active' AND role = 'attendee'
      ORDER BY created_at, id
      LIMIT 1`,
    [spaceId, eventId, userId],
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

/** Which of a space's active bindings end; the statements below take the conditions from constants only. */
type Ending =
  | { kind: "memberSourceOfTruth"; userId: string }
  | { kind: "member"; userId: string }
  | { kind: "keys"; userId: string; keys: readonly { eventId: string; calendarItemId: string }[] };

/** The condition on `b` (an active binding of the space, `$1`) that selects the ending bindings, and its parameters from `$2`. */
function endingCondition(ending: Ending): { condition: string; sourceOfTruthOnly: boolean; params: unknown[] } {
  switch (ending.kind) {
    case "memberSourceOfTruth":
      return { condition: "b.user_id = $2", sourceOfTruthOnly: true, params: [ending.userId] };
    case "member":
      return { condition: "b.user_id = $2", sourceOfTruthOnly: false, params: [ending.userId] };
    case "keys":
      return {
        condition:
          "b.user_id = $2 AND (b.event_id, b.calendar_item_id) IN (SELECT k.event_id, k.calendar_item_id FROM unnest($3::uuid[], $4::uuid[]) AS k(event_id, calendar_item_id))",
        sourceOfTruthOnly: false,
        params: [ending.userId, ending.keys.map((key) => key.eventId), ending.keys.map((key) => key.calendarItemId)],
      };
  }
}

const endedSourceOfTruthRow = z.object({ event_id: z.uuid(), private_details: z.boolean() });

/**
 * Ends the active bindings that `ending` selects. Where that ends an Event's `sourceOfTruth` binding, the Event's
 * oldest active `observer` binding that is writable and whose member holds an active `owner` or `editor` membership
 * becomes its `sourceOfTruth`, keeping the ended binding's `private_details`; with no such binding the Event keeps
 * none. An `attendee` binding never takes over. The memberships of the possible successors are read `FOR SHARE`, in
 * user id order, before any binding row is locked, so a role change or a leave of a successor waits or is seen.
 * Returns how many bindings ended. Call it inside the transaction of the change that causes the ending.
 */
async function endBindingsWithHandover(client: PoolClient, spaceId: string, ending: Ending): Promise<number> {
  const { condition, sourceOfTruthOnly, params } = endingCondition(ending);
  const successors = await client.query<{ user_id: string }>(
    `SELECT m.user_id
       FROM tenant_memberships m
      WHERE m.tenant_id = $1 AND m.state = 'active' AND m.role IN ('owner', 'editor')
        AND m.user_id IN (
          SELECT o.user_id FROM space_event_bindings o
           WHERE o.tenant_id = $1 AND o.state = 'active' AND o.role = 'observer' AND o.writable
             AND o.event_id IN (
               SELECT b.event_id FROM space_event_bindings b
                WHERE b.tenant_id = $1 AND b.state = 'active' AND b.role = 'sourceOfTruth' AND ${condition}))
      ORDER BY m.user_id
        FOR SHARE OF m`,
    [spaceId, ...params],
  );
  const ended = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings b SET state = 'ended', ended_at = now()
      WHERE b.tenant_id = $1 AND b.state = 'active' AND ${condition}${sourceOfTruthOnly ? " AND b.role = 'sourceOfTruth'" : ""}
      RETURNING b.event_id, b.role, b.private_details`,
    [spaceId, ...params],
  );
  const lostSource = ended.rows
    .filter((row) => row.role === "sourceOfTruth")
    .map((row) => endedSourceOfTruthRow.parse(row));
  if (lostSource.length > 0 && successors.rows.length > 0) {
    await client.query(
      `UPDATE space_event_bindings s SET role = 'sourceOfTruth', private_details = e.private_details
         FROM (
           SELECT DISTINCT ON (o.event_id) o.id, lost.private_details
             FROM unnest($2::uuid[], $3::boolean[]) AS lost(event_id, private_details)
             JOIN space_event_bindings o ON o.event_id = lost.event_id
             JOIN tenant_memberships m ON m.tenant_id = o.tenant_id AND m.user_id = o.user_id
            WHERE o.tenant_id = $1 AND o.state = 'active' AND o.role = 'observer' AND o.writable
              AND o.user_id = ANY($4::uuid[]) AND m.state = 'active' AND m.role IN ('owner', 'editor')
            ORDER BY o.event_id, o.created_at, o.id
         ) e
        WHERE s.id = e.id AND s.state = 'active' AND s.role = 'observer' AND s.writable`,
      [
        spaceId,
        lostSource.map((row) => row.event_id),
        lostSource.map((row) => row.private_details),
        successors.rows.map((row) => row.user_id),
      ],
    );
  }
  return ended.rowCount ?? 0;
}

/**
 * Ends the member's active `sourceOfTruth` bindings in the space and hands each to its Event's successor; zero rows is
 * valid, the member may have attached nothing. Returns how many ended.
 */
export function endMemberSourceOfTruthBindings(client: PoolClient, spaceId: string, userId: string): Promise<number> {
  return endBindingsWithHandover(client, spaceId, { kind: "memberSourceOfTruth", userId });
}

/**
 * Ends every active binding of the member in the space and hands each `sourceOfTruth` to its Event's successor; zero
 * rows is valid, the member may hold none. Returns how many ended.
 */
export function endMemberSpaceEventBindings(client: PoolClient, spaceId: string, userId: string): Promise<number> {
  return endBindingsWithHandover(client, spaceId, { kind: "member", userId });
}

/**
 * Ends the user's active bindings, handing each `sourceOfTruth` to its Event's successor, and leaves all their bindings
 * ended and without a member, so the purge of their account can delete the user. Returns how many rows changed.
 */
export async function detachUserFromSpaceEventBindings(
  client: PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  await endMemberSpaceEventBindings(client, spaceId, userId);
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
 * calendar. A key of another member, or already ended, changes nothing; a `sourceOfTruth` binding goes to its Event's
 * successor. The spaces are taken in id order. Returns how many ended.
 */
export async function endMemberBindings(
  client: PoolClient,
  userId: string,
  keys: readonly MemberBindingKey[],
): Promise<number> {
  const bySpace = new Map<string, { eventId: string; calendarItemId: string }[]>();
  for (const key of keys) {
    bySpace.set(key.spaceId, [...(bySpace.get(key.spaceId) ?? []), key]);
  }
  let ended = 0;
  for (const spaceId of [...bySpace.keys()].sort()) {
    ended += await endBindingsWithHandover(client, spaceId, {
      kind: "keys",
      userId,
      keys: bySpace.get(spaceId) ?? [],
    });
  }
  return ended;
}

/**
 * Sets `writable` on the member's active bindings of a calendar, in every space, to match whether the calendar accepts
 * writes; rows that already hold the value are not touched. Returns how many changed.
 */
export async function setMemberBindingsWritable(
  client: PoolClient,
  userId: string,
  calendarItemId: string,
  writable: boolean,
): Promise<number> {
  const result = await client.query(
    `UPDATE space_event_bindings SET writable = $3
      WHERE user_id = $1 AND calendar_item_id = $2 AND state = 'active' AND writable <> $3`,
    [userId, calendarItemId, writable],
  );
  return result.rowCount ?? 0;
}
