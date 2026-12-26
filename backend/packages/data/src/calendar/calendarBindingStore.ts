// `space_event_bindings`: which member's calendar copy follows which space Event, and as what. A global table of ids,
// roles, flags and states; this module is its only writer. The provider identity of the bound Event is in the member's
// `bound_event_remote_state` (`sync/calendarSyncStore.ts`).
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { requireAffectedRows } from "../db/pool.js";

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
      WHERE tenant_id = $1 AND role = 'sourceOfTruth'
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
 * one ended or the Event was never attached. Their `sourceOfTruth` rows are first held `FOR SHARE`, so an ending that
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
      WHERE s.role = 'sourceOfTruth' AND (s.tenant_id, s.event_id) IN (${FOLLOWED_EVENTS})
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
    `SELECT event_id, bool_or(role = 'sourceOfTruth') AS is_source FROM space_event_bindings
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
      WHERE tenant_id = $1 AND id = $2 AND state = 'ended' AND role = 'sourceOfTruth'`,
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
        WHERE b.tenant_id = $1 AND b.role = 'sourceOfTruth'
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
    `INSERT INTO space_event_bindings (tenant_id, event_id, user_id, role, calendar_item_id, writable, private_details, merged, state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')
     ON CONFLICT (tenant_id, event_id, user_id, calendar_item_id) WHERE state = 'active' DO NOTHING
     RETURNING ${BINDING_COLUMNS}`,
    values,
  );
  if (inserted.rows[0] !== undefined) return { ...bindingOf(bindingRow.parse(inserted.rows[0])), inserted: true };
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
 * of truth by now or ended. Answers the binding as stored.
 */
export async function setFollowerRole(
  client: PoolClient,
  spaceId: string,
  bindingId: string,
  role: Exclude<BindingRole, "sourceOfTruth">,
): Promise<SpaceEventBinding> {
  const { rows } = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings SET role = $3
      WHERE tenant_id = $1 AND id = $2 AND state = 'active' AND role <> 'sourceOfTruth'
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

/**
 * Holds the Events' `sourceOfTruth` rows, ended ones included, until the transaction ends. Whatever ends a binding by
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
      WHERE tenant_id = $1 AND event_id = ANY($2::uuid[]) AND role = 'sourceOfTruth'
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

/** The Events among `eventIds` that lost their source and have a successor, which `takeOverEndedSource` would promote. */
export async function listEventsWithSuccessor(
  client: PoolClient,
  spaceId: string,
  eventIds: readonly string[],
): Promise<Set<string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT o.event_id FROM space_event_bindings o
       JOIN tenant_memberships m ON m.tenant_id = o.tenant_id AND m.user_id = o.user_id
      WHERE o.tenant_id = $1 AND o.event_id = ANY($2::uuid[]) AND ${QUALIFIES_AS_SOURCE}
        AND EXISTS (SELECT 1 FROM space_event_bindings e
                     WHERE e.tenant_id = $1 AND e.event_id = o.event_id
                       AND e.role = 'sourceOfTruth' AND e.state = 'ended')
        AND NOT EXISTS (SELECT 1 FROM space_event_bindings a
                         WHERE a.tenant_id = $1 AND a.event_id = o.event_id
                           AND a.role = 'sourceOfTruth' AND a.state = 'active')`,
    [spaceId, eventIds],
  );
  return new Set(rows.map((row) => eventIdRow.parse(row).event_id));
}

/**
 * Makes the Event's oldest active `observer` binding that is writable and whose member holds an active `owner` or
 * `editor` membership its `sourceOfTruth`; nothing when the Event has no ended `sourceOfTruth` binding, has an active
 * one, or has no such observer. A successor of the same member as the latest ended one that is not `merged` takes over
 * its `private_details`. Any other gets them true: only the member who shared an Event chose to share their details, and
 * they chose it for that event, not for one merged into it. The caller holds `lockSourceRows`.
 */
async function promoteSuccessor(client: PoolClient, spaceId: string, eventId: string): Promise<void> {
  await client.query(
    `WITH ended AS (
       SELECT user_id, private_details FROM space_event_bindings
        WHERE tenant_id = $1 AND event_id = $2 AND role = 'sourceOfTruth' AND state = 'ended'
        ORDER BY ended_at DESC, id
        LIMIT 1
     ), successor AS (
       SELECT o.id FROM space_event_bindings o
         JOIN tenant_memberships m ON m.tenant_id = o.tenant_id AND m.user_id = o.user_id
        WHERE o.tenant_id = $1 AND o.event_id = $2 AND ${QUALIFIES_AS_SOURCE}
          AND NOT EXISTS (SELECT 1 FROM space_event_bindings a
                           WHERE a.tenant_id = $1 AND a.event_id = $2
                             AND a.state = 'active' AND a.role = 'sourceOfTruth')
        ORDER BY o.created_at, o.id
        LIMIT 1
          FOR UPDATE OF o
     )
     UPDATE space_event_bindings s
        SET role = 'sourceOfTruth',
            private_details = s.merged OR s.user_id IS DISTINCT FROM ended.user_id OR ended.private_details
       FROM successor, ended
      WHERE s.id = successor.id`,
    [spaceId, eventId],
  );
}

/**
 * The late takeover: gives an Event that lost its source of truth the successor that qualifies by now
 * (`promoteSuccessor`). The caller has checked, in this transaction, that the Event is live and not cancelled.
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
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BINDING_COLUMNS} FROM space_event_bindings
      WHERE tenant_id = $1 AND event_id = $2 AND user_id = $3 AND state = 'active' AND role = 'observer' AND writable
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
 * Ends the active bindings that `ending` selects. Where that ends an Event's `sourceOfTruth` binding, the Event's
 * successor takes over (`promoteSuccessor`); an `attendee` binding never does, and with no successor the Event keeps
 * no source. First the `sourceOfTruth` rows are held of every Event with an active binding of the member (or of the
 * keys), whatever its role, so also where an ending of sources only ends nothing: a takeover may be making such an
 * observer the source, and is waited for, so the source it made is ended here. Returns how many bindings ended. Call
 * it inside the transaction of the change that causes the ending.
 */
async function endBindingsWithHandover(client: PoolClient, spaceId: string, ending: Ending): Promise<number> {
  const { condition, sourceOfTruthOnly, params } = endingCondition(ending);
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
      WHERE b.tenant_id = $1 AND b.state = 'active' AND ${condition}${sourceOfTruthOnly ? " AND b.role = 'sourceOfTruth'" : ""}
      RETURNING b.event_id, b.role`,
    [spaceId, ...params],
  );
  const lostSource = ended.rows
    .filter((row) => row.role === "sourceOfTruth")
    .map((row) => eventIdRow.parse(row).event_id)
    .sort();
  for (const eventId of lostSource) await promoteSuccessor(client, spaceId, eventId);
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
): Promise<(SpaceEventBinding & { eventId: string })[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `UPDATE space_event_bindings SET state = 'ended', ended_at = now()
      WHERE tenant_id = $1 AND state = 'active'
      RETURNING event_id, ${BINDING_COLUMNS}`,
    [spaceId],
  );
  return rows.map((row) => ({ ...bindingOf(bindingRow.parse(row)), eventId: eventIdRow.parse(row).event_id }));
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
