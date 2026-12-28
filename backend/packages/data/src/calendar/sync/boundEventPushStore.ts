// `bound_event_push_state`: per space Event bound to a member's account calendar Event, the change the member's
// provider still needs, as `calendar_event_push_state` is for an Event of the personal tenant. This module is its only
// writer. The lease and the revision work as they do there: one push job runs for an Event at a time, and its result
// settles only the revision it was made for. The row of an occurrence item names in `person_fields` the fields whose value
// a person wrote last, without the values; one that has nothing else has the status `none`.
import { z } from "zod";
import type { Queryable } from "../../db/pool.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { DAY_FIELDS, type DayField } from "./boundEventDayFields.js";
import {
  ACCOUNT_PUSH_ERROR_CODES,
  isRestoredDayCode,
  REFUSED_DAY_PUSH_CODES,
  RESTORED_DAY_PUSH_CODE,
  RESTORED_DAY_PUSH_CODES,
  RESTORED_DAY_REFUSED_PUSH_CODE,
  SERIES_CHANGED_PUSH_CODE,
  SERIES_HIDDEN_PUSH_CODE,
  SERIES_READ_PUSH_CODE,
  SERIES_WAITING_PUSH_CODES,
} from "./eventPushStore.js";

const BOUND_EVENT_PUSH_OPERATIONS = ["update", "delete"] as const;
export type BoundEventPushOperation = (typeof BOUND_EVENT_PUSH_OPERATIONS)[number];

/** The code of a pending push that waits for the personal tenant of the source's member to be active again. */
export const MEMBER_SUSPENDED_PUSH_CODE = "memberSuspended";

/**
 * The code of a pending push whose source's copy has its deletion held: it waits for the sync of the member's accounts,
 * which may bring an event that replaced it or another copy the member moved it to.
 */
export const REMOTE_GONE_PUSH_CODE = "remoteEventGone";

/** The code of a pending change that is lost because the provider's deletion cancelled its Event: the push tells it. */
const EVENT_CANCELLED_PUSH_CODE = "eventCancelled";

/** `EVENT_CANCELLED_PUSH_CODE` for the restore of a day of a series, which is lost also when the day differs in nothing. */
const RESTORED_DAY_CANCELLED_PUSH_CODE = "restoredDayCancelled";

const CANCELLED_PUSH_CODES: readonly string[] = [EVENT_CANCELLED_PUSH_CODE, RESTORED_DAY_CANCELLED_PUSH_CODE];

/** Whether the code a pending push carries says that its change is lost with its cancelled Event. */
export function isCancelledPushCode(code: string | null): boolean {
  return code !== null && CANCELLED_PUSH_CODES.includes(code);
}

/** Whether the change of a pending push is the restore of a day of a series, also one lost with its series. */
export function restoresDay(code: string | null): boolean {
  return isRestoredDayCode(code) || code === RESTORED_DAY_CANCELLED_PUSH_CODE;
}

/** The codes of waiting pushes that the member's next applied sync pass queues again. */
const RESUMED_PUSH_CODES = [
  ...ACCOUNT_PUSH_ERROR_CODES,
  ...SERIES_WAITING_PUSH_CODES,
  MEMBER_SUSPENDED_PUSH_CODE,
  REMOTE_GONE_PUSH_CODE,
] as const;

/**
 * Records a change for the member's provider: a new row, or the next revision of an existing one, `pending` with no
 * attempts. `sourceBindingId` is the Event's `sourceOfTruth` binding the write is admitted under, `null` for a trash
 * that no source admits; it replaces the binding of an earlier change. Runs in the transaction of the Event's write, or
 * in that of a sync which leaves a waiting change to its push. That one sets `keepAttempts`: what waits is the same
 * change, so the failed attempts of a push that still waits count on, however many passes meet it; a move to another
 * calendar of the member begins them again. `restoresDay`: the
 * write restored an occurrence of a series from the trash; while it waits, the push of a later change of that day is one
 * of the restore too, and a push that waits for its series keeps waiting for it, for another binding's calendar from the
 * start. `detailFields`: the private details the write changed on a locked Event; they add to those of an earlier
 * change through the same binding that is not `sent`. A restore whose push ended `failed` or `conflict` is one again.
 * Returns the new revision.
 */
export async function recordBoundEventPushIntent(
  client: Queryable,
  eventItemId: string,
  operation: BoundEventPushOperation,
  sourceBindingId: string | null,
  {
    keepAttempts = false,
    restoresDay = false,
    detailFields = [],
  }: { keepAttempts?: boolean; restoresDay?: boolean; detailFields?: readonly string[] } = {},
): Promise<number> {
  const { rows } = await client.query<{ desired_revision: string }>(
    `INSERT INTO bound_event_push_state (event_item_id, operation, source_binding_id, last_error_code, detail_fields)
     VALUES ($1, $2, $3, CASE WHEN $5 THEN $6 END, $11::text[])
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET
       operation = EXCLUDED.operation, source_binding_id = EXCLUDED.source_binding_id,
       desired_revision = bound_event_push_state.desired_revision + 1,
       attempts = CASE WHEN $4 AND bound_event_push_state.status = 'pending'
                       THEN bound_event_push_state.attempts ELSE 0 END,
       restore_ended = bound_event_push_state.restore_ended AND EXCLUDED.operation = 'update',
       last_error_code = CASE
         WHEN $5 THEN $6
         WHEN bound_event_push_state.restore_ended AND bound_event_push_state.status <> 'pending'
              AND EXCLUDED.operation = 'update' AND bound_event_push_state.last_error_code = $10
              AND bound_event_push_state.source_binding_id IS NOT DISTINCT FROM EXCLUDED.source_binding_id THEN $10
         WHEN bound_event_push_state.restore_ended AND bound_event_push_state.status <> 'pending'
              AND EXCLUDED.operation = 'update' THEN $6
         WHEN bound_event_push_state.status = 'pending' AND bound_event_push_state.last_error_code = ANY($8::text[])
              AND bound_event_push_state.source_binding_id IS DISTINCT FROM EXCLUDED.source_binding_id THEN $9
         WHEN bound_event_push_state.status = 'pending'
              AND ($4 OR bound_event_push_state.last_error_code = ANY($7::text[]))
           THEN bound_event_push_state.last_error_code END,
       updated_at = CASE
         WHEN bound_event_push_state.status = 'pending' AND bound_event_push_state.last_error_code = $9
              AND bound_event_push_state.source_binding_id IS NOT DISTINCT FROM EXCLUDED.source_binding_id
           THEN bound_event_push_state.updated_at ELSE now() END,
       detail_fields = CASE
         WHEN bound_event_push_state.status <> 'sent'
              AND bound_event_push_state.source_binding_id IS NOT DISTINCT FROM EXCLUDED.source_binding_id
           THEN ARRAY(SELECT DISTINCT unnest(bound_event_push_state.detail_fields || EXCLUDED.detail_fields))
         ELSE EXCLUDED.detail_fields END,
       status = 'pending'
     RETURNING desired_revision`,
    [
      eventItemId,
      operation,
      sourceBindingId,
      keepAttempts,
      restoresDay,
      RESTORED_DAY_PUSH_CODE,
      SERIES_WAITING_PUSH_CODES,
      [SERIES_READ_PUSH_CODE, SERIES_HIDDEN_PUSH_CODE],
      SERIES_CHANGED_PUSH_CODE,
      RESTORED_DAY_REFUSED_PUSH_CODE,
      detailFields,
    ],
  );
  const revision = rows[0]?.desired_revision;
  if (revision === undefined) throw new Error("The bound event push upsert returned no row");
  return Number(revision);
}

/** Records the push an Event brings into a space after it had ended as a conflict or a failure. */
export async function insertSettledBoundEventPush(
  client: Queryable,
  eventItemId: string,
  sourceBindingId: string,
  push: { status: "conflict" | "failed"; errorCode: string | null },
): Promise<void> {
  await client.query(
    `INSERT INTO bound_event_push_state (event_item_id, operation, source_binding_id, status, last_error_code)
     VALUES ($1, 'update', $2, $3, $4)`,
    [eventItemId, sourceBindingId, push.status, push.errorCode],
  );
}

export interface TakenBoundEventPush {
  eventItemId: string;
  operation: BoundEventPushOperation;
  status: string;
  lastErrorCode: string | null;
  /** A push job holds its lease: what it sends may still reach the provider. */
  leased: boolean;
}

/** Deletes and returns every push state of the space in scope. */
export async function takeBoundEventPushes(
  client: Queryable,
  eventIds: readonly string[] | null,
): Promise<TakenBoundEventPush[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM bound_event_push_state
      WHERE $1::uuid[] IS NULL OR event_item_id = ANY($1)
     RETURNING event_item_id, operation, status, last_error_code,
       coalesce(lease_until > now(), false) AS leased`,
    [eventIds],
  );
  return rows.map((raw) => {
    const row = eventItemIdRow
      .extend({
        operation: z.enum(BOUND_EVENT_PUSH_OPERATIONS),
        status: z.string(),
        last_error_code: z.string().nullable(),
        leased: z.boolean(),
      })
      .parse(raw);
    return {
      eventItemId: row.event_item_id,
      operation: row.operation,
      status: row.status,
      lastErrorCode: row.last_error_code,
      leased: row.leased,
    };
  });
}

/** A change of the Event that waits for its push. */
export interface PendingBoundEventPush {
  operation: BoundEventPushOperation;
  /** The binding the change was made under. */
  sourceBindingId: string | null;
  desiredRevision: number;
  /** Whether it is the restore of a day of a series, which the series may leave out. */
  restoresDay: boolean;
}

const eventItemIdRow = z.object({ event_item_id: z.uuid() });

/**
 * The events of `eventItemIds` whose restore made under `sourceBindingId` waits for its push, or ended `failed` or
 * `conflict` on it.
 */
export async function listUnsettledRestores(
  client: Queryable,
  eventItemIds: readonly string[],
  sourceBindingId: string,
): Promise<string[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_item_id FROM bound_event_push_state
      WHERE event_item_id = ANY($1::uuid[]) AND source_binding_id = $2
        AND ((status = 'pending' AND last_error_code = ANY($3::text[]))
             OR (status IN ('failed', 'conflict') AND last_error_code = $4))`,
    [eventItemIds, sourceBindingId, RESTORED_DAY_PUSH_CODES, RESTORED_DAY_REFUSED_PUSH_CODE],
  );
  return rows.map((row) => eventItemIdRow.parse(row).event_item_id);
}

const cancelledPushRow = eventItemIdRow.extend({
  last_error_code: z.string(),
  calendar_item_id: z.uuid(),
  private_details: z.boolean(),
  detail_fields: z.array(z.string()),
});

const pendingPushRow = z.object({
  operation: z.enum(BOUND_EVENT_PUSH_OPERATIONS),
  source_binding_id: z.uuid().nullable(),
  desired_revision: z.coerce.number().int(),
  last_error_code: z.string().nullable(),
});

/**
 * `null` when nothing waits. A write of the Event records its change while it holds the Event's row, so read this with
 * that row locked.
 */
export async function getPendingBoundEventPush(
  client: Queryable,
  eventItemId: string,
): Promise<PendingBoundEventPush | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT operation, source_binding_id, desired_revision, last_error_code FROM bound_event_push_state
      WHERE event_item_id = $1 AND status = 'pending'`,
    [eventItemId],
  );
  if (rows[0] === undefined) return null;
  const row = pendingPushRow.parse(rows[0]);
  return {
    operation: row.operation,
    sourceBindingId: row.source_binding_id,
    desiredRevision: row.desired_revision,
    restoresDay: isRestoredDayCode(row.last_error_code),
  };
}

/** A change that waits for its push, or an `update` whose push ended without reaching the calendar. */
export interface UnsentBoundEventPush extends PendingBoundEventPush {
  /** Whether its push ended `failed` or `conflict`. */
  isEnded: boolean;
}

const unsentPushRow = pendingPushRow.extend({ status: z.string(), restore_ended: z.boolean() });

/** The `WHERE` condition of the changes `getUnsentBoundEventPush` answers, of the push state named `p`. */
const UNSENT_PUSH = "(p.status = 'pending' OR p.operation = 'update' AND p.status IN ('failed', 'conflict'))";

/** `getPendingBoundEventPush` with the change whose push ended; read it with the Event's row locked. */
export async function getUnsentBoundEventPush(
  client: Queryable,
  eventItemId: string,
): Promise<UnsentBoundEventPush | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.operation, p.source_binding_id, p.desired_revision, p.last_error_code, p.status, p.restore_ended
       FROM bound_event_push_state p
      WHERE p.event_item_id = $1 AND ${UNSENT_PUSH}`,
    [eventItemId],
  );
  if (rows[0] === undefined) return null;
  const row = unsentPushRow.parse(rows[0]);
  return {
    operation: row.operation,
    sourceBindingId: row.source_binding_id,
    desiredRevision: row.desired_revision,
    restoresDay: row.restore_ended || isRestoredDayCode(row.last_error_code),
    isEnded: row.status !== "pending",
  };
}

/** One of the changes of an Event and its occurrence items that wait for their push. */
export interface WaitingBoundEventPush {
  eventItemId: string;
  operation: BoundEventPushOperation;
  /** Whether it is the restore of a day of a series. */
  restoresDay: boolean;
  /** Whether the change is lost with its cancelled Event and only waits to be told. */
  isCancelled: boolean;
}

const waitingPushRow = eventItemIdRow.extend({
  operation: z.enum(BOUND_EVENT_PUSH_OPERATIONS),
  last_error_code: z.string().nullable(),
  restore_ended: z.boolean(),
});

export async function hasPendingBoundEventPush(client: Queryable, masterEventId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE (i.id::text = $1 OR i.properties->>$2 = $1) AND p.status = 'pending'
      LIMIT 1`,
    [masterEventId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.length > 0;
}

/**
 * The changes of the series master or single Event `masterEventId` and of its occurrence items, live and trashed, made
 * under the binding, that wait for their push or whose `update` ended without reaching the calendar, in id order. Read
 * them with the master's row locked, which a write of an occurrence item takes too.
 */
export async function listWaitingBoundEventPushes(
  client: Queryable,
  masterEventId: string,
  sourceBindingId: string,
): Promise<WaitingBoundEventPush[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.event_item_id, p.operation, p.last_error_code, p.restore_ended
       FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE (i.id::text = $1 OR i.properties->>$3 = $1) AND p.source_binding_id = $2 AND ${UNSENT_PUSH}
      ORDER BY p.event_item_id`,
    [masterEventId, sourceBindingId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((raw) => {
    const row = waitingPushRow.parse(raw);
    return {
      eventItemId: row.event_item_id,
      operation: row.operation,
      restoresDay: row.restore_ended || restoresDay(row.last_error_code),
      isCancelled: isCancelledPushCode(row.last_error_code),
    };
  });
}

/** A trashed occurrence item whose trash waits for its push to the calendar of the binding. */
export interface WaitingDayTrash {
  eventItemId: string;
  sourceBindingId: string | null;
}

const waitingTrashRow = eventItemIdRow.extend({ source_binding_id: z.uuid().nullable(), day: z.string() });

/** The waiting trashes of the occurrence items of a series, by the day each stands for. */
export async function listWaitingDayTrashes(
  client: Queryable,
  masterEventId: string,
): Promise<Map<string, WaitingDayTrash>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.event_item_id, p.source_binding_id,
            COALESCE(i.properties->>'occurrenceDate', left(i.properties->>'recurrenceId', 10)) AS day
       FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE i.properties->>$2 = $1 AND i.deleted_at IS NOT NULL AND p.operation = 'delete' AND p.status = 'pending'
        AND COALESCE(i.properties->>'occurrenceDate', i.properties->>'recurrenceId') IS NOT NULL
      ORDER BY p.event_item_id`,
    [masterEventId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return new Map(
    rows.map((raw) => {
      const row = waitingTrashRow.parse(raw);
      return [row.day, { eventItemId: row.event_item_id, sourceBindingId: row.source_binding_id }];
    }),
  );
}

/**
 * The Events among `eventItemIds` whose trash waits for its push, which ends their bindings once it is settled. For one
 * Event, read it with the Event's bindings held, as the settling push holds them.
 */
export async function listEventsWithPendingTrash(
  client: Queryable,
  eventItemIds: readonly string[],
): Promise<Set<string>> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT event_item_id FROM bound_event_push_state
      WHERE event_item_id = ANY($1::uuid[]) AND operation = 'delete' AND status = 'pending'`,
    [eventItemIds],
  );
  return new Set(rows.map((row) => eventItemIdRow.parse(row).event_item_id));
}

/** Whether the Event's last change, made under the binding, was settled as sent. Read it with the Event's row locked. */
export async function isBoundEventPushSent(
  client: Queryable,
  eventItemId: string,
  sourceBindingId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ event_item_id: string }>(
    `SELECT event_item_id FROM bound_event_push_state
      WHERE event_item_id = $1 AND source_binding_id = $2 AND status = 'sent'`,
    [eventItemId, sourceBindingId],
  );
  return rows.length > 0;
}

/**
 * The Events of the space in scope whose pending push waits for its member's account (`RESUMED_PUSH_CODES`) and is the
 * member's to resume, in id order: the Event, or the series of an occurrence item, has its active
 * `sourceOfTruth` binding in one of the member's `calendarItemIds`. The waiting trash of an Event that has lost its
 * source is every bound member's to resume: its push reaches no provider any more, but it ends the bindings that keep
 * the meeting out of their own calendars. Of the Events whose source's copy is one of `held`, only the trash of the
 * whole Event is resumed.
 */
export async function listAccountWaitingBoundEventPushes(
  client: Queryable,
  spaceId: string,
  userId: string,
  calendarItemIds: readonly string[],
  held: readonly { eventId: string; calendarItemId: string }[],
): Promise<string[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.event_item_id
       FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE p.status = 'pending' AND p.last_error_code = ANY($4::text[])
        AND EXISTS (SELECT 1 FROM space_event_bindings b
                     WHERE b.tenant_id = $1 AND b.event_id::text = COALESCE(i.properties->>$5, i.id::text)
                       AND b.user_id = $2 AND b.calendar_item_id = ANY($3::uuid[]) AND b.state = 'active'
                       AND (NOT EXISTS (SELECT 1 FROM unnest($6::uuid[], $7::uuid[]) AS h(event_id, calendar_item_id)
                                         WHERE h.event_id = b.event_id AND h.calendar_item_id = b.calendar_item_id)
                            OR p.operation = 'delete' AND i.id = b.event_id)
                       AND (b.role = 'sourceOfTruth'
                            OR p.operation = 'delete'
                               AND NOT EXISTS (SELECT 1 FROM space_event_bindings s
                                                WHERE s.tenant_id = b.tenant_id AND s.event_id = b.event_id
                                                  AND s.state = 'active' AND s.role = 'sourceOfTruth')))
      ORDER BY p.event_item_id`,
    [
      spaceId,
      userId,
      calendarItemIds,
      RESUMED_PUSH_CODES,
      EVENT_SERIES_ID_PROPERTY_KEY,
      held.map(({ eventId }) => eventId),
      held.map(({ calendarItemId }) => calendarItemId),
    ],
  );
  return rows.map((raw) => eventItemIdRow.parse(raw).event_item_id);
}

/**
 * Notes on those of the waiting pushes that wait for their series that a sync pass of its source was applied; returns
 * how many do. The pass read the calendars from `readSince` on, so a push that has waited for less waits for the next.
 * So does a day whose series has a change that waits: the pass left the provider's series to the push of that change.
 */
export async function markSeriesRead(
  client: Queryable,
  eventItemIds: readonly string[],
  readSince: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_push_state p SET last_error_code = $2, updated_at = now()
      WHERE p.event_item_id = ANY($1::uuid[]) AND p.status = 'pending' AND p.last_error_code = $3
        AND p.updated_at < $4::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM items i
            JOIN bound_event_push_state s ON s.tenant_id = i.tenant_id AND s.event_item_id::text = i.properties->>$5
           WHERE i.tenant_id = p.tenant_id AND i.id = p.event_item_id AND s.status = 'pending')`,
    [eventItemIds, SERIES_READ_PUSH_CODE, SERIES_CHANGED_PUSH_CODE, readSince, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return result.rowCount ?? 0;
}

/**
 * Forgets what the provider still needed of the Event; returns the changes forgotten, none when it had no change yet. The
 * fields a person wrote last stay known. A push that runs now settles nothing: its revision and its lease are gone.
 */
export async function deleteBoundEventPush(client: Queryable, eventItemId: string): Promise<number> {
  const deleted = await client.query(
    "DELETE FROM bound_event_push_state WHERE event_item_id = $1 AND person_fields = '{}'",
    [eventItemId],
  );
  const kept = await client.query(
    `UPDATE bound_event_push_state
        SET status = 'none', restore_ended = false, operation = 'update', source_binding_id = NULL, detail_fields = '{}', desired_revision = desired_revision + 1,
            attempts = 0, last_error_code = NULL, lease_id = NULL, lease_until = NULL, updated_at = now()
      WHERE event_item_id = $1 AND status <> 'none'`,
    [eventItemId],
  );
  return (deleted.rowCount ?? 0) + (kept.rowCount ?? 0);
}

const personFieldsRow = z.object({ person_fields: z.array(z.enum(DAY_FIELDS)) });

const detailFieldsRow = z.object({ detail_fields: z.array(z.string()) });

/** The private details the recorded change of the item names. */
export async function listDetailFields(client: Queryable, eventItemId: string): Promise<Set<string>> {
  const { rows } = await client.query("SELECT detail_fields FROM bound_event_push_state WHERE event_item_id = $1", [
    eventItemId,
  ]);
  return new Set(rows.flatMap((row) => detailFieldsRow.parse(row).detail_fields));
}

/**
 * The fields of an occurrence item whose value a person wrote last. A write of the item records them while it holds the
 * item's row, so read this with that row locked.
 */
export async function listPersonFields(client: Queryable, eventItemId: string): Promise<Set<DayField>> {
  const { rows } = await client.query<Record<string, unknown>>(
    "SELECT person_fields FROM bound_event_push_state WHERE event_item_id = $1",
    [eventItemId],
  );
  return new Set(rows.flatMap((row) => personFieldsRow.parse(row).person_fields));
}

/** Records that a person wrote the fields of the occurrence item. Runs in the transaction of the write. */
export async function addPersonFields(
  client: Queryable,
  eventItemId: string,
  fields: readonly DayField[],
): Promise<void> {
  await client.query(
    `INSERT INTO bound_event_push_state (event_item_id, operation, status, person_fields)
     VALUES ($1, 'update', 'none', $2::text[])
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET person_fields =
       ARRAY(SELECT unnest(bound_event_push_state.person_fields || EXCLUDED.person_fields) AS field
              GROUP BY field ORDER BY field)`,
    [eventItemId, fields],
  );
}

/** Records that the fields of the occurrence item have no longer what a person wrote. Runs in the write's transaction. */
export async function removePersonFields(
  client: Queryable,
  eventItemId: string,
  fields: readonly DayField[],
): Promise<void> {
  await client.query(
    "DELETE FROM bound_event_push_state WHERE event_item_id = $1 AND status = 'none' AND person_fields <@ $2::text[]",
    [eventItemId, fields],
  );
  await client.query(
    `UPDATE bound_event_push_state
        SET person_fields = ARRAY(SELECT field FROM unnest(person_fields) AS field WHERE field <> ALL($2::text[]))
      WHERE event_item_id = $1 AND person_fields && $2::text[]`,
    [eventItemId, fields],
  );
}

export type BoundEventPushClaim =
  /** `sourceBindingId` is the binding the claimed revision was recorded under. */
  | {
      kind: "claimed";
      desiredRevision: number;
      sourceBindingId: string | null;
      lastErrorCode: string | null;
    }
  /** Another push job of the Event holds the lease until `until`. */
  | { kind: "leased"; until: Date }
  /** No pending push. */
  | { kind: "none" };

/** Takes the lease of the Event's pending push for `leaseMs`; a lease past its end (its job died) is taken over. */
export async function claimBoundEventPush(
  client: Queryable,
  eventItemId: string,
  leaseId: string,
  leaseMs: number,
): Promise<BoundEventPushClaim> {
  const claimed = await client.query<{
    desired_revision: string;
    source_binding_id: string | null;
    last_error_code: string | null;
  }>(
    `UPDATE bound_event_push_state
        SET lease_id = $2, lease_until = now() + $3 * interval '1 millisecond'
      WHERE event_item_id = $1 AND status = 'pending' AND (lease_until IS NULL OR lease_until <= now())
      RETURNING desired_revision, source_binding_id, last_error_code`,
    [eventItemId, leaseId, leaseMs],
  );
  const row = claimed.rows[0];
  if ((claimed.rowCount ?? 0) > 0 && row !== undefined) {
    return {
      kind: "claimed",
      desiredRevision: Number(row.desired_revision),
      sourceBindingId: row.source_binding_id,
      lastErrorCode: row.last_error_code,
    };
  }
  const { rows } = await client.query<{ lease_until: Date | null }>(
    "SELECT lease_until FROM bound_event_push_state WHERE event_item_id = $1 AND status = 'pending'",
    [eventItemId],
  );
  const until = rows[0]?.lease_until;
  return until === undefined || until === null ? { kind: "none" } : { kind: "leased", until };
}

/**
 * Ends the lease `leaseId` holds; `true` when a newer change than `desiredRevision` is pending, whose push then runs.
 * A lease another job took over is left to it.
 */
export async function releaseBoundEventPush(
  client: Queryable,
  eventItemId: string,
  leaseId: string,
  desiredRevision: number,
): Promise<boolean> {
  const released = await client.query<{ newer: boolean }>(
    `UPDATE bound_event_push_state SET lease_id = NULL, lease_until = NULL
      WHERE event_item_id = $1 AND lease_id = $2
      RETURNING status = 'pending' AND desired_revision <> $3 AS newer`,
    [eventItemId, leaseId, desiredRevision],
  );
  return (released.rowCount ?? 0) > 0 && released.rows[0]?.newer === true;
}

export interface BoundEventPushOutcome {
  status: "sent" | "conflict" | "failed";
  errorCode: string | null;
}

/**
 * Ends the push of `desiredRevision`; `false` (nothing written) when a newer change was recorded meanwhile. A restore that
 * ends `failed` or `conflict` keeps the code `restoredDayRefused` instead of the failure's, so that a pass of its source
 * does not put the day back on the series' list.
 */
export async function recordBoundEventPushOutcome(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  outcome: BoundEventPushOutcome,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_push_state
        SET status = $3, updated_at = now(),
            last_error_code = CASE WHEN $3 <> 'sent' AND last_error_code = ANY($5::text[]) THEN $6 ELSE $4 END,
            restore_ended = $3 <> 'sent' AND (restore_ended OR COALESCE(last_error_code = ANY($5::text[]), false))
      WHERE event_item_id = $1 AND desired_revision = $2`,
    [
      eventItemId,
      desiredRevision,
      outcome.status,
      outcome.errorCode,
      RESTORED_DAY_PUSH_CODES,
      RESTORED_DAY_REFUSED_PUSH_CODE,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Counts a failed attempt of `desiredRevision`, which stays `pending`; returns the attempts so far, or `null` when a
 * newer change was recorded meanwhile. The push of a day that waits for its series keeps the code that says so.
 */
export async function recordBoundEventPushAttemptFailure(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  errorCode: string,
): Promise<number | null> {
  const result = await client.query<{ attempts: number }>(
    `UPDATE bound_event_push_state
        SET attempts = attempts + 1, updated_at = CASE WHEN last_error_code = $5 THEN updated_at ELSE now() END,
            last_error_code = CASE WHEN last_error_code = ANY($4::text[]) THEN last_error_code ELSE $3 END
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'
      RETURNING attempts`,
    [eventItemId, desiredRevision, errorCode, SERIES_WAITING_PUSH_CODES, SERIES_CHANGED_PUSH_CODE],
  );
  return (result.rowCount ?? 0) === 0 ? null : (result.rows[0]?.attempts ?? null);
}

/**
 * Counts an attempt of `desiredRevision`, a write of one day of a series that the provider refused because the series
 * changed there. It stays `pending` with a code that says so; returns the attempts since the first refusal, or `null`
 * when a newer change was recorded meanwhile.
 */
export async function recordBoundEventPushRefusal(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
): Promise<number | null> {
  const result = await client.query<{ attempts: number }>(
    `UPDATE bound_event_push_state
        SET attempts = CASE WHEN last_error_code = ANY($3::text[]) THEN attempts + 1 ELSE 1 END,
            updated_at = CASE WHEN last_error_code = $6 THEN updated_at ELSE now() END,
            last_error_code = CASE WHEN last_error_code = ANY($4::text[]) THEN $5 ELSE $6 END
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'
      RETURNING attempts`,
    [
      eventItemId,
      desiredRevision,
      REFUSED_DAY_PUSH_CODES,
      RESTORED_DAY_PUSH_CODES,
      RESTORED_DAY_REFUSED_PUSH_CODE,
      SERIES_CHANGED_PUSH_CODE,
    ],
  );
  return (result.rowCount ?? 0) === 0 ? null : (result.rows[0]?.attempts ?? null);
}

/** Starts the count of the refused writes of the days of `seriesEventId` again, for a newer version of it is known. */
export async function restartBoundSeriesDayAttempts(client: Queryable, seriesEventId: string): Promise<void> {
  await client.query(
    `UPDATE bound_event_push_state p SET attempts = 0
       FROM items i
      WHERE i.tenant_id = p.tenant_id AND i.id = p.event_item_id AND i.properties->>$2 = $1
        AND p.status = 'pending' AND p.last_error_code = ANY($3::text[])`,
    [seriesEventId, EVENT_SERIES_ID_PROPERTY_KEY, REFUSED_DAY_PUSH_CODES],
  );
}

/**
 * Leaves `desiredRevision` `pending` until the member's next applied sync pass, with no attempt counted; `false`
 * (nothing written) when a newer change was recorded meanwhile. The push of a day that waits for its series keeps the
 * code that says so, which the pass resumes too.
 */
export async function recordBoundEventPushWait(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  code: typeof MEMBER_SUSPENDED_PUSH_CODE | typeof REMOTE_GONE_PUSH_CODE,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_push_state
        SET last_error_code = CASE WHEN last_error_code = ANY($4::text[]) THEN last_error_code ELSE $3 END,
            updated_at = CASE WHEN last_error_code = $5 THEN updated_at ELSE now() END
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'`,
    [eventItemId, desiredRevision, code, SERIES_WAITING_PUSH_CODES, SERIES_CHANGED_PUSH_CODE],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Leaves `desiredRevision`, the push of one day, waiting for the hidden rule of its series with no attempt counted;
 * `false` (nothing written) when a newer change was recorded meanwhile.
 */
export async function recordBoundEventPushRuleWait(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_push_state SET last_error_code = $3, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'`,
    [eventItemId, desiredRevision, SERIES_HIDDEN_PUSH_CODE],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Leaves the Event's change, made under the binding, that waits for its push or whose `update` ended without reaching the
 * calendar, to the push that tells that it is lost, as a new revision, so that a push that runs now does not end it.
 * `null` without such a change. The caller holds the Event's row.
 */
export async function recordBoundEventPushCancelled(
  client: Queryable,
  eventItemId: string,
  sourceBindingId: string,
): Promise<{ restoresDay: boolean; detailFields: ReadonlySet<string> } | null> {
  const { rows, rowCount } = await client.query<{ last_error_code: string; detail_fields: string[] }>(
    `UPDATE bound_event_push_state p
        SET desired_revision = desired_revision + 1, updated_at = now(), status = 'pending', restore_ended = false,
            attempts = CASE WHEN status = 'pending' THEN attempts ELSE 0 END,
            last_error_code = CASE WHEN restore_ended OR last_error_code = ANY($4::text[]) THEN $5 ELSE $3 END
      WHERE event_item_id = $1 AND source_binding_id = $2 AND operation = 'update' AND ${UNSENT_PUSH}
      RETURNING last_error_code, detail_fields`,
    [
      eventItemId,
      sourceBindingId,
      EVENT_CANCELLED_PUSH_CODE,
      [...RESTORED_DAY_PUSH_CODES, RESTORED_DAY_CANCELLED_PUSH_CODE],
      RESTORED_DAY_CANCELLED_PUSH_CODE,
    ],
  );
  const row = rows[0];
  return rowCount === 0 || row === undefined
    ? null
    : { restoresDay: restoresDay(row.last_error_code), detailFields: new Set(row.detail_fields) };
}

/**
 * The Events among `eventItemIds`, and the occurrence items of the series among them, whose lost change, made under a
 * binding of the member, waits to be told, each with the calendar it was for.
 */
export async function listCancelledBoundEventPushes(
  client: Queryable,
  userId: string,
  eventItemIds: readonly string[],
): Promise<
  {
    eventItemId: string;
    calendarItemId: string;
    privateDetails: boolean;
    detailFields: ReadonlySet<string>;
    restoresDay: boolean;
  }[]
> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.event_item_id, p.last_error_code, p.detail_fields, b.calendar_item_id, b.private_details
       FROM bound_event_push_state p
       JOIN space_event_bindings b ON b.tenant_id = p.tenant_id AND b.id = p.source_binding_id
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE (p.event_item_id = ANY($1::uuid[]) OR i.properties->>$4 = ANY($1::text[]))
        AND p.status = 'pending' AND p.last_error_code = ANY($2::text[]) AND b.user_id = $3
      ORDER BY p.event_item_id`,
    [eventItemIds, CANCELLED_PUSH_CODES, userId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((raw) => {
    const row = cancelledPushRow.parse(raw);
    return {
      eventItemId: row.event_item_id,
      calendarItemId: row.calendar_item_id,
      privateDetails: row.private_details,
      detailFields: new Set(row.detail_fields),
      restoresDay: restoresDay(row.last_error_code),
    };
  });
}
