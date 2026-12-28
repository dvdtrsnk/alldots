// `space_event_bindings`: which member's calendar copy follows which space Event, and as what. A global table of ids,
// roles, flags and states; this module is its only writer. The provider identity of the bound Event is in the member's
// `bound_event_remote_state` (`sync/calendarSyncStore.ts`).
import { enqueuePairingOfSpace } from "./sync/calendarAccountSyncEnqueue.js";
import { lockedCopySql } from "./calendarLockRule.js";
import { assertSpaceScope } from "./calendarSpaceScope.js";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../db/pool.js";

const BINDING_STATES = ["active", "ended"] as const;

export const BINDING_ROLES = ["sourceOfTruth", "mirror", "observer", "attendee"] as const;

export type BindingRole = (typeof BINDING_ROLES)[number];

/** The roles of an Event's source, of which it has at most one: what its values are taken from. */
const SOURCE_ROLES_SQL = "('sourceOfTruth', 'mirror')";

/** Whether the Event takes its values from a binding of this role. */
export const isSourceRole = (role: BindingRole): boolean => role === "sourceOfTruth" || role === "mirror";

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
  /**
   * Made for a copy that was another event than the space Event: by an accepted merge proposal, or by the sync for the new
   * copy of a source of truth that was one. It never changes.
   */
  merged: boolean;
}

const bindingRow = z.object({
  id: z.uuid(),
  role: z.enum(BINDING_ROLES),
  state: z.enum(BINDING_STATES),
  user_id: z.uuid().nullable(),
  calendar_item_id: z.uuid(),
  writable: z.boolean(),
  private_details: z.boolean(),
  merged: z.boolean(),
});

const BINDING_COLUMNS = "id, role, state, user_id, calendar_item_id, writable, private_details, merged";

function bindingOf(row: z.infer<typeof bindingRow>): SpaceEventBinding {
  return {
    id: row.id,
    role: row.role,
    state: row.state,
    userId: row.user_id,
    calendarItemId: row.calendar_item_id,
    writable: row.writable,
    privateDetails: row.private_details,
    merged: row.merged,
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

/** The active source of a space Event, its `sourceOfTruth` or `mirror`; `null` when it has none. */
export async function getEventSource(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
): Promise<SpaceEventBinding | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND state = 'active' AND role IN ${SOURCE_ROLES_SQL}`,
    [spaceId, eventId],
  );
  return rows[0] === undefined ? null : bindingOf(bindingRow.parse(rows[0]));
}

/**
 * The binding a member answers a space Event through: their oldest active `attendee` one, else their `mirror`, else,
 * of a locked Event, their `observer`; `null` when they hold none, and for the member of the `sourceOfTruth`, who
 * answers in their own calendar. Whether its account may answer is the provider copy's to say.
 */
export async function getActiveAnsweringBinding(
  client: Pool | PoolClient,
  spaceId: string,
  eventId: string,
  userId: string,
): Promise<SpaceEventBinding | null> {
  assertSpaceScope(spaceId);
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings b
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND state = 'active'
        AND (role IN ('attendee', 'mirror') OR role = 'observer' AND EXISTS (
          SELECT 1 FROM event_calendar_facts f
           WHERE f.tenant_id = b.tenant_id AND f.event_id = b.event_id AND f.lock IS NOT NULL))
        AND NOT EXISTS (SELECT 1 FROM space_event_bindings s
                         WHERE s.tenant_id = b.tenant_id AND s.event_id = b.event_id AND s.user_id = b.user_id
                           AND s.state = 'active' AND s.role = 'sourceOfTruth')
      ORDER BY (role <> 'attendee'), (role <> 'mirror'), created_at, id
      LIMIT 1`,
    [spaceId, eventId, userId],
  );
  return rows[0] === undefined ? null : bindingOf(bindingRow.parse(rows[0]));
}

/**
 * Records the addresses of the calendar of a member's copy, which says whether it is an organizer's own. The caller's
 * transaction runs in the space.
 */
export async function putCalendarAddresses(
  client: PoolClient,
  userId: string,
  calendarItemId: string,
  addresses: readonly string[],
): Promise<void> {
  const result = await client.query(
    `INSERT INTO member_calendar_addresses (user_id, calendar_item_id, addresses) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, user_id, calendar_item_id) DO UPDATE SET addresses = EXCLUDED.addresses`,
    [userId, calendarItemId, addresses],
  );
  requireAffectedRows(result, "the addresses of the copy's calendar");
}

/**
 * Deletes what the space holds of the calendars of a user who is no `active` member of it; the caller's transaction runs
 * in the space.
 */
export async function deleteCalendarAddressesOfFormerMember(
  client: PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  assertSpaceScope(spaceId);
  const result = await client.query(
    `DELETE FROM member_calendar_addresses c
      WHERE c.tenant_id = $1 AND c.user_id = $2
        AND NOT EXISTS (SELECT 1 FROM tenant_memberships m
                         WHERE m.tenant_id = c.tenant_id AND m.user_id = c.user_id AND m.state = 'active')`,
    [spaceId, userId],
  );
  return result.rowCount ?? 0;
}

/** Whether the calendar of the binding's copy is the own calendar of `organizer`, an address; never of none. */
export async function liesInOrganizersCalendar(
  client: PoolClient,
  spaceId: string,
  bindingId: string,
  organizer: string | null,
): Promise<boolean> {
  assertSpaceScope(spaceId);
  if (organizer === null) return false;
  const { rows } = await client.query(
    `SELECT 1 FROM space_event_bindings b
       JOIN member_calendar_addresses c
         ON c.tenant_id = b.tenant_id AND c.user_id = b.user_id AND c.calendar_item_id = b.calendar_item_id
      WHERE b.tenant_id = $1 AND b.id = $2 AND b.state = 'active' AND $3 = ANY(c.addresses)`,
    [spaceId, bindingId, organizer.toLowerCase()],
  );
  return rows.length > 0;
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

const eventIdRow = z.object({ event_id: z.uuid() });

/**
 * The ids of the space Events whose copies a member pairs when they join: those with another member's active
 * `sourceOfTruth` binding, and those whose `sourceOfTruth` binding ended with no other taking its place.
 */
export async function listEventIdsToPairFor(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
): Promise<string[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_id FROM space_event_bindings
      WHERE tenant_id = $1 AND role IN ${SOURCE_ROLES_SQL}
      GROUP BY event_id
     HAVING bool_and(state <> 'active' OR user_id <> $2)
      ORDER BY event_id`,
    [spaceId, userId],
  );
  return rows.map((row) => eventIdRow.parse(row).event_id);
}

const awaitingSourceRow = z.object({ tenant_id: z.uuid(), event_id: z.uuid() });

/** Which of a user's bindings to look through for Events without a source: one space's, or some calendars' in any. */
export type AwaitingSourceFilter = { spaceId: string } | { calendars: readonly { calendarItemId: string }[] };

/** The Events of the user's active `observer` and `attendee` bindings; `$2` or `$3` narrows them, the other is `null`. */
const FOLLOWED_EVENTS = `SELECT o.tenant_id, o.event_id FROM space_event_bindings o
  WHERE o.user_id = $1 AND o.state = 'active' AND o.role <> 'sourceOfTruth'
    AND ($2::uuid IS NULL OR o.tenant_id = $2)
    AND ($3::uuid[] IS NULL OR o.calendar_item_id = ANY($3::uuid[]))`;

/**
 * The space Events of which the user holds an active binding and that have no active `sourceOfTruth` binding, whether
 * one ended, the source is a `mirror`, or the Event was never attached. The rows of their sources are first held `FOR SHARE`, so an ending that
 * has not committed yet is waited for instead of being read as an active source. Call it inside a transaction.
 */
export async function listEventsAwaitingSource(
  client: PoolClient,
  userId: string,
  filter: AwaitingSourceFilter,
): Promise<{ spaceId: string; eventId: string }[]> {
  const params = [
    userId,
    "spaceId" in filter ? filter.spaceId : null,
    "spaceId" in filter ? null : filter.calendars.map((calendar) => calendar.calendarItemId),
  ];
  await client.query(
    `SELECT 1 FROM space_event_bindings s
      WHERE s.role IN ${SOURCE_ROLES_SQL} AND (s.tenant_id, s.event_id) IN (${FOLLOWED_EVENTS})
      ORDER BY s.tenant_id, s.event_id, s.created_at, s.id
        FOR SHARE`,
    params,
  );
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT w.tenant_id, w.event_id FROM (${FOLLOWED_EVENTS}) w
      WHERE NOT EXISTS (SELECT 1 FROM space_event_bindings a
                         WHERE a.tenant_id = w.tenant_id AND a.event_id = w.event_id
                           AND a.role = 'sourceOfTruth' AND a.state = 'active')
      ORDER BY w.tenant_id, w.event_id`,
    params,
  );
  return rows.map((raw) => {
    const row = awaitingSourceRow.parse(raw);
    return { spaceId: row.tenant_id, eventId: row.event_id };
  });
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
    `SELECT b.tenant_id, b.event_id, b.id, b.role, b.state, b.user_id, b.calendar_item_id, b.writable, b.private_details,
            b.merged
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

const ownBindingRow = z.object({ event_id: z.uuid(), is_source: z.boolean() });

/** What the user's active bindings make of a space Event: its source of truth is theirs, or they only follow it. */
export type OwnBinding = "source" | "follower";

/** The Events of the space among `eventIds` of which the user has an active binding, through any calendar. */
export async function listOwnBindingsOfEvents(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
  eventIds: readonly string[],
): Promise<Map<string, OwnBinding>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_id, bool_or(role IN ${SOURCE_ROLES_SQL}) AS is_source FROM space_event_bindings
      WHERE tenant_id = $1 AND user_id = $2 AND state = 'active' AND event_id = ANY($3::uuid[])
      GROUP BY event_id`,
    [spaceId, userId, eventIds],
  );
  return new Map(
    rows.map((raw) => {
      const row = ownBindingRow.parse(raw);
      return [row.event_id, row.is_source ? "source" : "follower"];
    }),
  );
}

const eventCancellation = z.strictObject({ icalUid: z.string().nullable(), cancelledBefore: z.array(z.uuid()) });

/** The deletion of a source's copy that cancelled the Event: the copy's UID and the items `cancelled` already then. */
export type EventCancellation = z.infer<typeof eventCancellation>;

/** Stores on the binding, which ended as the Event's source of truth with the cancellation, what that cancelled. */
export async function recordEventCancellation(
  client: PoolClient,
  spaceId: string,
  bindingId: string,
  cancellation: EventCancellation,
): Promise<void> {
  const result = await client.query(
    `UPDATE space_event_bindings SET cancellation = $3
      WHERE tenant_id = $1 AND id = $2 AND state = 'ended' AND role IN ${SOURCE_ROLES_SQL}`,
    [spaceId, bindingId, JSON.stringify(cancellation)],
  );
  requireAffectedRows(result, "the cancelled Event's source");
}

const cancellationRow = z.object({
  event_id: z.uuid(),
  calendar_item_id: z.uuid(),
  ended_at: z.date(),
  cancellation: eventCancellation,
});

export interface CancelledSource {
  eventId: string;
  calendarItemId: string;
  endedAt: Date;
  cancellation: EventCancellation;
}

/**
 * The space Events without a source of truth whose latest one was a calendar of the user's and was ended by a
 * cancellation: those among `eventIds` and those whose cancelling copy had one of `uids`.
 */
export async function listEventCancellations(
  client: PoolClient,
  spaceId: string,
  userId: string,
  { eventIds, uids }: { eventIds: readonly string[]; uids: readonly string[] },
): Promise<CancelledSource[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_id, calendar_item_id, ended_at, cancellation FROM (
       SELECT DISTINCT ON (b.event_id) b.event_id, b.user_id, b.calendar_item_id, b.state, b.ended_at, b.cancellation
         FROM space_event_bindings b
        WHERE b.tenant_id = $1 AND b.role IN ${SOURCE_ROLES_SQL}
          AND b.event_id IN (SELECT c.event_id FROM space_event_bindings c
                              WHERE c.tenant_id = $1 AND c.user_id = $2 AND c.cancellation IS NOT NULL
                                AND (c.event_id = ANY($3::uuid[]) OR c.cancellation->>'icalUid' = ANY($4::text[])))
        ORDER BY b.event_id, (b.state = 'active') DESC, b.ended_at DESC, b.id) latest
      WHERE user_id = $2 AND cancellation IS NOT NULL
      ORDER BY event_id`,
    [spaceId, userId, eventIds, uids],
  );
  return rows.map((raw) => {
    const row = cancellationRow.parse(raw);
    return {
      eventId: row.event_id,
      calendarItemId: row.calendar_item_id,
      endedAt: row.ended_at,
      cancellation: row.cancellation,
    };
  });
}

export interface NewSpaceEventBinding {
  spaceId: string;
  eventId: string;
  userId: string;
  role: BindingRole;
  calendarItemId: string;
  writable: boolean;
  privateDetails: boolean;
  merged: boolean;
}

/**
 * Inserts an active binding, or answers the member's active binding of the same Event and calendar when there is one,
 * which is what a retried attach or a sync's pairing relies on; `inserted` tells the two apart.
 */
export async function insertActiveSpaceEventBinding(
  client: PoolClient,
  input: NewSpaceEventBinding,
): Promise<SpaceEventBinding & { inserted: boolean }> {
  const values = [
    input.spaceId,
    input.eventId,
    input.userId,
    input.role,
    input.calendarItemId,
    input.writable,
    input.privateDetails,
    input.merged,
  ];
  const inserted = await client.query<Record<string, unknown>>(
    `INSERT INTO space_event_bindings (tenant_id, event_id, user_id, role, calendar_item_id, writable, private_details, merged,
                                       state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')
     ON CONFLICT (tenant_id, event_id, user_id, calendar_item_id) WHERE state = 'active' DO NOTHING
     RETURNING ${BINDING_COLUMNS}`,
    values,
  );
  if (inserted.rows[0] !== undefined) {
    const binding = bindingOf(bindingRow.parse(inserted.rows[0]));
    return { ...binding, inserted: true };
  }
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND calendar_item_id = $4 AND state = 'active'`,
    [input.spaceId, input.eventId, input.userId, input.calendarItemId],
  );
  if (rows[0] === undefined) throw new Error("The member's active binding disappeared during its insert");
  return { ...bindingOf(bindingRow.parse(rows[0])), inserted: false };
}

/**
 * Gives the member's binding `bindingId`, which another copy keeps, the role of that copy, unless it is the Event's source
 * by now or ended. Answers the binding as stored.
 */
export async function setFollowerRole(
  client: PoolClient,
  spaceId: string,
  bindingId: string,
  role: Exclude<BindingRole, "sourceOfTruth" | "mirror">,
): Promise<SpaceEventBinding> {
  const { rows } = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings SET role = $3
      WHERE tenant_id = $1 AND id = $2 AND state = 'active' AND role NOT IN ${SOURCE_ROLES_SQL}
      RETURNING ${BINDING_COLUMNS}`,
    [spaceId, bindingId, role],
  );
  const stored =
    rows[0] === undefined
      ? await getSpaceEventBindingById(client, spaceId, bindingId)
      : bindingOf(bindingRow.parse(rows[0]));
  if (stored === null) throw new Error("The binding that another copy keeps disappeared");
  return stored;
}

/** Which of a space's active bindings end; the statements below take the conditions from constants only. */
type Ending =
  | { kind: "memberSource"; userId: string }
  | { kind: "member"; userId: string }
  | { kind: "keys"; userId: string; keys: readonly { eventId: string; calendarItemId: string }[] };

/** The condition on `b` (an active binding of the space, `$1`) that selects the ending bindings, and its parameters from `$2`. */
function endingCondition(ending: Ending): { condition: string; sourceOnly: boolean; params: unknown[] } {
  switch (ending.kind) {
    case "memberSource":
      return { condition: "b.user_id = $2", sourceOnly: true, params: [ending.userId] };
    case "member":
      return { condition: "b.user_id = $2", sourceOnly: false, params: [ending.userId] };
    case "keys":
      return {
        condition:
          "b.user_id = $2 AND (b.event_id, b.calendar_item_id) IN (SELECT k.event_id, k.calendar_item_id FROM unnest($3::uuid[], $4::uuid[]) AS k(event_id, calendar_item_id))",
        sourceOnly: false,
        params: [ending.userId, ending.keys.map((key) => key.eventId), ending.keys.map((key) => key.calendarItemId)],
      };
  }
}

/**
 * Holds the rows of the Events' sources (`sourceOfTruth` and `mirror`), ended ones included, until the transaction ends. Whatever ends a binding by
 * `endBindingsWithHandover`, whatever promotes a successor and the settled trash of the Event take these first, so for
 * one Event the second of them reads what the first committed. With `share` the caller only needs the Event's source to
 * stay as it is, and does not wait for another such caller.
 */
export async function lockSourceRows(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[],
  mode: "update" | "share" = "update",
): Promise<void> {
  await client.query(
    `SELECT id FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = ANY($2::uuid[]) AND role IN ${SOURCE_ROLES_SQL}
      ORDER BY event_id, created_at, id
        ${mode === "share" ? "FOR SHARE" : "FOR UPDATE"}`,
    [spaceId, eventIds],
  );
}

/**
 * Gives the active binding the choice its member's repeated attach made whether the description and link stay out of
 * the space. The caller holds the binding `FOR UPDATE`.
 */
export async function setBindingPrivateDetails(
  client: PoolClient,
  spaceId: string,
  bindingId: string,
  privateDetails: boolean,
): Promise<void> {
  const result = await client.query(
    `UPDATE space_event_bindings SET private_details = $3 WHERE tenant_id = $1 AND id = $2 AND state = 'active'`,
    [spaceId, bindingId, privateDetails],
  );
  requireAffectedRows(result, "space event binding");
}

/** Whether the binding `o` with its member's membership `m` may become its Event's source of truth. */
const QUALIFIES_AS_SOURCE = `o.state = 'active' AND o.role = 'observer' AND o.writable
          AND m.state = 'active' AND m.role IN ('owner', 'editor')`;

/** The locked facts `f` of the Event of the binding `o`, `NULL` columns for an open Event. */
const FACTS_JOIN = `LEFT JOIN event_calendar_facts f ON f.tenant_id = o.tenant_id AND f.event_id = o.event_id AND f.lock IS NOT NULL`;

/**
 * Whether the member of `o` may change the calendar fields of the Event whose facts are `f` through their copy, as
 * `boundEventWriteGuard.ts` reads it: any open Event; a locked one only with a copy of the Event itself, which
 * unless the lock is a read-only calendar lies in the organizer's own calendar.
 */
const MAY_CHANGE_THROUGH = `(f.lock IS NULL OR ${lockedCopySql("o")})`;

/** A space Event's source-less or mirrored state, as `listEventsWithSuccessor` judges it. */
const NEEDS_SUCCESSOR = (event: string): string => `NOT EXISTS (SELECT 1 FROM space_event_bindings a
                         WHERE a.tenant_id = $1 AND a.event_id = ${event}
                           AND a.role = 'sourceOfTruth' AND a.state = 'active')`;

/**
 * The bindings that may take an Event over, the best first: a writable observer that may change it, as its
 * `sourceOfTruth`; for a locked Event else any other observer and then an attendee, as its `mirror`. A `mirror` gives
 * way only to the first kind. `candidates` has `id`, `event_id` and `is_source_of_truth`.
 */
const CANDIDATES = `SELECT o.id, o.event_id, (${QUALIFIES_AS_SOURCE} AND ${MAY_CHANGE_THROUGH}) AS is_source_of_truth,
        o.role AS role, o.created_at
   FROM space_event_bindings o
   JOIN tenant_memberships m ON m.tenant_id = o.tenant_id AND m.user_id = o.user_id
   ${FACTS_JOIN}
  WHERE o.tenant_id = $1 AND o.event_id = ANY($2::uuid[]) AND o.state = 'active' AND o.role IN ('observer', 'attendee')
    AND m.state = 'active'
    AND (${QUALIFIES_AS_SOURCE} AND ${MAY_CHANGE_THROUGH}
         OR f.lock IS NOT NULL AND NOT EXISTS (SELECT 1 FROM space_event_bindings x
                                                WHERE x.tenant_id = o.tenant_id AND x.event_id = o.event_id
                                                  AND x.state = 'active' AND x.role = 'mirror'))
    AND ${NEEDS_SUCCESSOR("o.event_id")}
    AND EXISTS (SELECT 1 FROM space_event_bindings e
                 WHERE e.tenant_id = $1 AND e.event_id = o.event_id AND e.role IN ${SOURCE_ROLES_SQL}
                   AND (e.state = 'ended' OR e.role = 'mirror'))`;

/** The Events among `eventIds` that lost their source, or have a `mirror`, and have a successor. */
export async function listEventsWithSuccessor(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[],
): Promise<Set<string>> {
  assertSpaceScope(spaceId);
  const { rows } = await client.query<Record<string, unknown>>(`SELECT DISTINCT c.event_id FROM (${CANDIDATES}) c`, [
    spaceId,
    eventIds,
  ]);
  return new Set(rows.map((row) => eventIdRow.parse(row).event_id));
}

/**
 * Gives the Event the best of its `CANDIDATES`; nothing when it never had a source, has a `sourceOfTruth`, or has no
 * candidate. A `mirror` it has becomes an observer first. A successor of the same member as the latest ended source
 * that is not `merged` takes over its `private_details`. Any other gets them true: only the member who shared an Event
 * chose to share their details, and they chose it for that event, not for one merged into it. The caller holds
 * `lockSourceRows`.
 */
async function promoteSuccessor(client: PoolClient, spaceId: string, eventId: string): Promise<void> {
  assertSpaceScope(spaceId);
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT c.id, c.is_source_of_truth FROM (${CANDIDATES}) c
      ORDER BY NOT c.is_source_of_truth, c.role <> 'observer', c.created_at, c.id
      LIMIT 1`,
    [spaceId, [eventId]],
  );
  if (rows[0] === undefined) return;
  const successor = z.object({ id: z.uuid(), is_source_of_truth: z.boolean() }).parse(rows[0]);
  // The former source: the latest ended one, or the mirror that now gives way.
  const former = await client.query<Record<string, unknown>>(
    `SELECT user_id, private_details FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND role IN ${SOURCE_ROLES_SQL} AND (state = 'ended' OR role = 'mirror')
      ORDER BY (state = 'active') DESC, ended_at DESC, id
      LIMIT 1`,
    [spaceId, eventId],
  );
  await client.query(
    `UPDATE space_event_bindings b SET role = 'observer'
      WHERE b.tenant_id = $1 AND b.event_id = $2 AND b.state = 'active' AND b.role = 'mirror'`,
    [spaceId, eventId],
  );
  const ended = z.object({ user_id: z.uuid().nullable(), private_details: z.boolean() }).parse(former.rows[0]);
  const result = await client.query(
    `UPDATE space_event_bindings
        SET role = $3, private_details = merged OR user_id IS DISTINCT FROM $4::uuid OR $5::boolean
      WHERE tenant_id = $1 AND id = $2 AND state = 'active'`,
    [
      spaceId,
      successor.id,
      successor.is_source_of_truth ? "sourceOfTruth" : "mirror",
      ended.user_id,
      ended.private_details,
    ],
  );
  requireAffectedRows(result, "the successor of the source");
}

/**
 * The late takeover: gives an Event that lost its source of truth the successor that qualifies by now
 * (`promoteSuccessor`). The caller has checked, in this transaction, that the Event has not ended.
 */
export async function takeOverEndedSource(client: PoolClient, spaceId: string, eventId: string): Promise<void> {
  await lockSourceRows(client, spaceId, [eventId]);
  await promoteSuccessor(client, spaceId, eventId);
}

/**
 * The member of the `sourceOfTruth` binding `source` deleted its copy of the Event and may hold another: ends `source`
 * and makes the member's oldest active, writable `observer` binding of the Event its `sourceOfTruth`, with
 * `private_details` true when it is `merged`, else those of `source`. Answers it as stored, or `null`, with nothing
 * changed, when the member holds none. The caller holds `lockSourceRows` and read `source` as active under it.
 */
export async function moveSourceToOwnCopy(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  source: SpaceEventBinding,
): Promise<SpaceEventBinding | null> {
  assertSpaceScope(spaceId);
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND state = 'active' AND role = 'observer' AND writable
        AND EXISTS (SELECT 1 FROM space_event_bindings o ${FACTS_JOIN}
                     WHERE o.tenant_id = $1 AND o.id = space_event_bindings.id AND ${MAY_CHANGE_THROUGH})
      ORDER BY created_at, id
        FOR UPDATE`,
    [spaceId, eventId, source.userId],
  );
  if (rows[0] === undefined) return null;
  const successor = bindingOf(bindingRow.parse(rows[0]));
  const privateDetails = successor.merged || source.privateDetails;
  // An Event has at most one active source, so the old one ends first.
  requireAffectedRows({ rowCount: await endSpaceEventBindingsById(client, spaceId, [source.id]) }, "ended source");
  const promoted = await client.query(
    `UPDATE space_event_bindings SET role = 'sourceOfTruth', private_details = $3 WHERE tenant_id = $1 AND id = $2`,
    [spaceId, successor.id, privateDetails],
  );
  requireAffectedRows(promoted, "the member's own successor");
  return { ...successor, role: "sourceOfTruth", privateDetails };
}

/**
 * Ends the Event's active `sourceOfTruth` binding `bindingId` and lets its successor take over (`promoteSuccessor`). The
 * caller holds `lockSourceRows` and read the binding as the active source under it.
 */
export async function endEventSource(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  bindingId: string,
): Promise<void> {
  requireAffectedRows({ rowCount: await endSpaceEventBindingsById(client, spaceId, [bindingId]) }, "ended source");
  await promoteSuccessor(client, spaceId, eventId);
}

/**
 * Ends the active bindings that `ending` selects. Where that ends an Event's source binding, a job of the space is
 * queued that chooses the successor in the space's scope (`takeOverSpaceEventSource`); the caller may be in another.
 * First the `sourceOfTruth` rows are held of every Event with an active binding of the member (or of the
 * keys), whatever its role, so also where an ending of sources only ends nothing: a takeover may be making such an
 * observer the source, and is waited for, so the source it made is ended here. Returns how many bindings ended. Call
 * it inside the transaction of the change that causes the ending.
 */
async function endBindingsWithHandover(client: PoolClient, spaceId: string, ending: Ending): Promise<number> {
  const { condition, sourceOnly, params } = endingCondition(ending);
  const touched = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT b.event_id FROM space_event_bindings b
      WHERE b.tenant_id = $1 AND b.state = 'active' AND ${condition}`,
    [spaceId, ...params],
  );
  await lockSourceRows(
    client,
    spaceId,
    touched.rows.map((row) => eventIdRow.parse(row).event_id),
  );
  const ended = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings b SET state = 'ended', ended_at = now()
      WHERE b.tenant_id = $1 AND b.state = 'active' AND ${condition}${sourceOnly ? ` AND b.role IN ${SOURCE_ROLES_SQL}` : ""}
      RETURNING b.event_id, b.role`,
    [spaceId, ...params],
  );
  const lostSource = ended.rows
    .filter((row) => row.role === "sourceOfTruth" || row.role === "mirror")
    .map((row) => eventIdRow.parse(row).event_id)
    .sort();
  for (const eventId of lostSource) await enqueuePairingOfSpace(client, spaceId, { eventId });
  return ended.rowCount ?? 0;
}

/**
 * Ends the member's active source bindings (`sourceOfTruth`, `mirror`), each to be handed over; zero rows is
 * valid, the member may have attached nothing. Returns how many ended.
 */
export function endMemberSourceBindings(client: PoolClient, spaceId: string, userId: string): Promise<number> {
  return endBindingsWithHandover(client, spaceId, { kind: "memberSource", userId });
}

/**
 * Ends every active binding of the member in the space, each source to be handed over; zero
 * rows is valid, the member may hold none. Returns how many ended.
 */
export function endMemberSpaceEventBindings(client: PoolClient, spaceId: string, userId: string): Promise<number> {
  return endBindingsWithHandover(client, spaceId, { kind: "member", userId });
}

/**
 * Ends the user's active bindings, each source to be handed over, and leaves all their bindings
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
        SET user_id = NULL, state = 'ended', ended_at = COALESCE(ended_at, now()), cancellation = NULL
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

/**
 * Holds every active binding of a space Event `FOR UPDATE` until the transaction ends and answers their ids. The Event's
 * `sourceOfTruth` rows come first, as an ending with its handover takes them, then the rest in id order.
 */
export async function lockActiveEventBindings(client: PoolClient, spaceId: string, eventId: string): Promise<string[]> {
  await lockSourceRows(client, spaceId, [eventId]);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND state = 'active'
      ORDER BY id
        FOR UPDATE`,
    [spaceId, eventId],
  );
  return rows.map((row) => row.id);
}

/**
 * Makes the member's observer `bindingId` the Event's `sourceOfTruth` for a change of theirs, so that it goes out
 * through their own calendar; the former source, a `mirror` too, becomes an observer. The caller holds
 * `lockSourceRows`.
 */
export async function handOverToWriter(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  bindingId: string,
): Promise<void> {
  // An Event has at most one active source, so the old one gives way first.
  await client.query(
    `UPDATE space_event_bindings b SET role = 'observer'
      WHERE b.tenant_id = $1 AND b.event_id = $2 AND b.state = 'active' AND b.role IN ${SOURCE_ROLES_SQL}
        AND b.id <> $3`,
    [spaceId, eventId, bindingId],
  );
  const result = await client.query(
    `UPDATE space_event_bindings SET role = 'sourceOfTruth'
      WHERE tenant_id = $1 AND id = $2 AND state = 'active'`,
    [spaceId, bindingId],
  );
  requireAffectedRows(result, "the writer's source");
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

/** Ends every active binding of a space that is ending, with no successor, and returns them. */
export async function endBindingsOfSpace(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[] | null,
): Promise<(SpaceEventBinding & { eventId: string })[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND state = 'active' AND ($2::uuid[] IS NULL OR event_id = ANY($2))
      RETURNING event_id, ${BINDING_COLUMNS}`,
    [spaceId, eventIds],
  );
  return rows.map((row) => ({ ...bindingOf(bindingRow.parse(row)), eventId: eventIdRow.parse(row).event_id }));
}

/**
 * Ends the member's active bindings of `keys`: the account the Event was bound to is gone or no longer lists its
 * calendar. A key of another member, or already ended, changes nothing; a source binding is to be handed over. The spaces are taken in id order. Returns how many ended.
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

/** How many Events of the space are edited through the member's own connected calendar. */
export async function countMemberSourceOfTruthEvents(
  client: Pool | PoolClient,
  spaceId: string,
  userId: string,
): Promise<number> {
  const { rows } = await client.query<{ events: string }>(
    `SELECT count(*) AS events FROM space_event_bindings
      WHERE tenant_id = $1 AND user_id = $2 AND state = 'active' AND role = 'sourceOfTruth'`,
    [spaceId, userId],
  );
  return Number(rows[0]?.events ?? 0);
}

/** The addresses the space holds of the calendar of a member's copy; none when it holds none. */
export async function getCalendarAddresses(
  client: PoolClient,
  userId: string,
  calendarItemId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ addresses: string[] }>(
    `SELECT addresses FROM member_calendar_addresses
      WHERE tenant_id = app_tenant_default() AND user_id = $1 AND calendar_item_id = $2`,
    [userId, calendarItemId],
  );
  return rows[0]?.addresses ?? [];
}
