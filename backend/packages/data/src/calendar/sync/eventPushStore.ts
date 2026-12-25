// The calendar sync's side table `calendar_event_push_state`: one row per Event with a local change for its provider.
// This module is its only writer.
import { z } from "zod";
import { requireSingleRow, type Queryable } from "../../db/pool.js";
import { CALENDARS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import type { CalendarSyncIds } from "./calendarSyncStore.js";

export const CALENDAR_EVENT_PUSH_OPERATIONS = ["create", "update", "delete", "move"] as const;
export type CalendarEventPushOperation = (typeof CALENDAR_EVENT_PUSH_OPERATIONS)[number];
export const CALENDAR_EVENT_PUSH_STATUSES = ["pending", "sent", "conflict", "failed"] as const;
export type CalendarEventPushStatus = (typeof CALENDAR_EVENT_PUSH_STATUSES)[number];

const pushStateRow = z.object({
  operation: z.enum(CALENDAR_EVENT_PUSH_OPERATIONS),
  desired_revision: z.coerce.number().int(),
  status: z.enum(CALENDAR_EVENT_PUSH_STATUSES),
  attempts: z.number().int(),
  last_error_code: z.string().nullable(),
});

export interface CalendarEventPushState {
  operation: CalendarEventPushOperation;
  desiredRevision: number;
  status: CalendarEventPushStatus;
  attempts: number;
  lastErrorCode: string | null;
}

/**
 * The code of a pending push of one day of a series (a new exception or an exception date) that the provider refused
 * because the series changed there: it waits for the account's next applied pass, which brings that version here.
 */
export const SERIES_CHANGED_PUSH_CODE = "seriesChanged";

/**
 * `SERIES_CHANGED_PUSH_CODE` once a sync pass of the calendar was applied that began to read it after the push began to
 * wait, and stored the series: what the provider has of the day is here. `updated_at` is when a push with `SERIES_CHANGED_PUSH_CODE` began to.
 */
export const SERIES_READ_PUSH_CODE = "seriesRead";

/**
 * The code of the pending push that takes a day off a series whose rule the provider hides: it waits for a pass that sees
 * the rule. Its first wait sets it, whatever an earlier change of the day left.
 */
export const SERIES_HIDDEN_PUSH_CODE = "seriesHidden";

/**
 * The code of the pending restore of a day of a series: the series there may leave the day out, by a cancellation sent
 * from here or by the provider's own, which is no reason to give up the push.
 */
export const RESTORED_DAY_PUSH_CODE = "restoredDay";

/** `SERIES_CHANGED_PUSH_CODE` for the restore of a day. */
export const RESTORED_DAY_REFUSED_PUSH_CODE = "restoredDayRefused";

export const RESTORED_DAY_PUSH_CODES: readonly string[] = [RESTORED_DAY_PUSH_CODE, RESTORED_DAY_REFUSED_PUSH_CODE];

/** Whether the code a pending push carries says that it restores a day of a series. */
export function isRestoredDayCode(code: string | null): boolean {
  return code !== null && RESTORED_DAY_PUSH_CODES.includes(code);
}

/** The codes of a push of one day that the provider refused, whose attempts count for one version of the series. */
export const REFUSED_DAY_PUSH_CODES = [
  SERIES_CHANGED_PUSH_CODE,
  SERIES_READ_PUSH_CODE,
  RESTORED_DAY_REFUSED_PUSH_CODE,
] as const;

/** What a pending push of one day keeps as its code through failed attempts and further changes of the day. */
export const SERIES_WAITING_PUSH_CODES = [
  ...REFUSED_DAY_PUSH_CODES,
  RESTORED_DAY_PUSH_CODE,
  SERIES_HIDDEN_PUSH_CODE,
] as const;

/** Whether a change of the day, no restore, waits or waited for a pass that brings its series. */
export function waitedForSeries(code: string | null): boolean {
  return code === SERIES_CHANGED_PUSH_CODE || code === SERIES_READ_PUSH_CODE || code === SERIES_HIDDEN_PUSH_CODE;
}

/** Whether the provider refused an earlier write of the day because its series changed there. */
export function wasRefused(code: string | null): boolean {
  return waitedForSeries(code) || code === RESTORED_DAY_REFUSED_PUSH_CODE;
}

/**
 * Records a local change for the provider: a new row, or the next revision of an existing one, `pending` with no
 * attempts. Runs in the Event write's transaction, which holds the Event's row lock. `dayAct`: the write restored an
 * occurrence of a series from the trash, or cancelled one. The cancellation of a restore that still waits is a push of
 * a day the series may lack, as a refused one is. Returns the new revision.
 */
export async function recordEventPushIntent(
  client: Queryable,
  eventItemId: string,
  operation: CalendarEventPushOperation,
  dayAct: "restored" | "cancelled" | null = null,
): Promise<number> {
  const { rows } = await client.query<{ desired_revision: string }>(
    `INSERT INTO calendar_event_push_state (event_item_id, operation, last_error_code)
     VALUES ($1, $2, CASE WHEN $3 = 'restored' THEN $4 END)
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET
       operation = EXCLUDED.operation, desired_revision = calendar_event_push_state.desired_revision + 1,
       last_error_code = CASE
         WHEN $3 = 'restored' THEN $4
         WHEN $3 = 'cancelled' AND calendar_event_push_state.status = 'pending'
              AND calendar_event_push_state.last_error_code = ANY($6::text[]) THEN $7
         WHEN calendar_event_push_state.status = 'pending' AND calendar_event_push_state.last_error_code = ANY($5::text[])
           THEN calendar_event_push_state.last_error_code END,
       updated_at = CASE
         WHEN calendar_event_push_state.status = 'pending' AND calendar_event_push_state.last_error_code = $7
           THEN calendar_event_push_state.updated_at ELSE now() END,
       status = 'pending', attempts = 0
     RETURNING desired_revision`,
    [
      eventItemId,
      operation,
      dayAct,
      RESTORED_DAY_PUSH_CODE,
      SERIES_WAITING_PUSH_CODES,
      RESTORED_DAY_PUSH_CODES,
      SERIES_CHANGED_PUSH_CODE,
    ],
  );
  const revision = rows[0]?.desired_revision;
  if (revision === undefined) throw new Error("The calendar event push upsert returned no row");
  return Number(revision);
}

export async function getEventPushState(
  client: Queryable,
  eventItemId: string,
): Promise<CalendarEventPushState | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT operation, desired_revision, status, attempts, last_error_code
       FROM calendar_event_push_state WHERE event_item_id = $1`,
    [eventItemId],
  );
  if (rows[0] === undefined) return null;
  const row = pushStateRow.parse(rows[0]);
  return {
    operation: row.operation,
    desiredRevision: row.desired_revision,
    status: row.status,
    attempts: row.attempts,
    lastErrorCode: row.last_error_code,
  };
}

/**
 * Whether the provider misses a change of the series master or single Event or of an occurrence of the series, a
 * trashed one (a cancelled day) included: its push waits, or ended as a conflict or a failure.
 */
export async function hasUnsentSeriesPush(client: Queryable, masterId: string): Promise<boolean> {
  const { rows } = await client.query<{ unsent: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM calendar_event_push_state p
         JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
        WHERE p.status <> 'sent' AND (i.id = $1::uuid OR i.properties->>$2 = $1::text)
     ) AS unsent`,
    [masterId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return requireSingleRow(rows, "unsent push lookup").unsent;
}

/** Forgets what the provider still needed of the Event; returns the rows deleted, none when it had no change yet. */
export async function deleteEventPushState(client: Queryable, eventItemId: string): Promise<number> {
  const result = await client.query("DELETE FROM calendar_event_push_state WHERE event_item_id = $1", [eventItemId]);
  return result.rowCount ?? 0;
}

export interface TakenEventPush extends CalendarEventPushState {
  eventItemId: string;
  /** A push job holds its lease: what it sends may still reach the provider. */
  leased: boolean;
}

/** Deletes and returns the push states of the Events. */
export async function takeEventPushStates(
  client: Queryable,
  eventItemIds: readonly string[],
): Promise<TakenEventPush[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM calendar_event_push_state WHERE event_item_id = ANY($1::uuid[])
     RETURNING event_item_id, operation, desired_revision, status, attempts, last_error_code,
       coalesce(lease_until > now(), false) AS leased`,
    [eventItemIds],
  );
  return rows.map((raw) => {
    const row = pushStateRow.extend({ event_item_id: z.uuid(), leased: z.boolean() }).parse(raw);
    return {
      eventItemId: row.event_item_id,
      operation: row.operation,
      desiredRevision: row.desired_revision,
      status: row.status,
      attempts: row.attempts,
      lastErrorCode: row.last_error_code,
      leased: row.leased,
    };
  });
}

/** Records the push an Event brings along in the state it was in, for one that had ended as a conflict or a failure. */
export async function insertSettledEventPush(
  client: Queryable,
  eventItemId: string,
  push: { operation: CalendarEventPushOperation; status: "conflict" | "failed"; errorCode: string | null },
): Promise<void> {
  await client.query(
    `INSERT INTO calendar_event_push_state (event_item_id, operation, status, last_error_code)
     VALUES ($1, $2, $3, $4)`,
    [eventItemId, push.operation, push.status, push.errorCode],
  );
}

export type EventPushClaim =
  /** `lastErrorCode` is what earlier runs left on the claimed revision. */
  | { kind: "claimed"; desiredRevision: number; lastErrorCode: string | null }
  /** Another push job of the Event holds the lease until `until`. */
  | { kind: "leased"; until: Date }
  /** No pending push. */
  | { kind: "none" };

/**
 * Takes the lease of the Event's pending push for `leaseMs`, so that one push job runs for the Event at a time; a lease
 * past its end (its job died) is taken over.
 */
export async function claimEventPush(
  client: Queryable,
  eventItemId: string,
  leaseId: string,
  leaseMs: number,
): Promise<EventPushClaim> {
  const claimed = await client.query<{ desired_revision: string; last_error_code: string | null }>(
    `UPDATE calendar_event_push_state
        SET lease_id = $2, lease_until = now() + $3 * interval '1 millisecond'
      WHERE event_item_id = $1 AND status = 'pending' AND (lease_until IS NULL OR lease_until <= now())
      RETURNING desired_revision, last_error_code`,
    [eventItemId, leaseId, leaseMs],
  );
  const row = claimed.rows[0];
  if ((claimed.rowCount ?? 0) > 0 && row !== undefined) {
    return { kind: "claimed", desiredRevision: Number(row.desired_revision), lastErrorCode: row.last_error_code };
  }
  const { rows } = await client.query<{ lease_until: Date | null }>(
    "SELECT lease_until FROM calendar_event_push_state WHERE event_item_id = $1 AND status = 'pending'",
    [eventItemId],
  );
  const until = rows[0]?.lease_until;
  return until === undefined || until === null ? { kind: "none" } : { kind: "leased", until };
}

/**
 * Ends the lease `leaseId` holds; `true` when a newer change than `desiredRevision` is pending, whose push then runs.
 * A lease another job took over is left to it.
 */
export async function releaseEventPush(
  client: Queryable,
  eventItemId: string,
  leaseId: string,
  desiredRevision: number,
): Promise<boolean> {
  const released = await client.query<{ newer: boolean }>(
    `UPDATE calendar_event_push_state SET lease_id = NULL, lease_until = NULL
      WHERE event_item_id = $1 AND lease_id = $2
      RETURNING status = 'pending' AND desired_revision <> $3 AS newer`,
    [eventItemId, leaseId, desiredRevision],
  );
  return (released.rowCount ?? 0) > 0 && released.rows[0]?.newer === true;
}

/**
 * Ends the push of `desiredRevision`; `false` (nothing written) when a newer change was recorded meanwhile, whose own
 * push is queued.
 */
export async function recordEventPushOutcome(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  outcome: { status: Exclude<CalendarEventPushStatus, "pending">; errorCode: string | null },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE calendar_event_push_state SET status = $3, last_error_code = $4, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2`,
    [eventItemId, desiredRevision, outcome.status, outcome.errorCode],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Counts a failed attempt of `desiredRevision`, which stays `pending`; returns the attempts so far, or `null` when a
 * newer change was recorded meanwhile. A push that waits for its series keeps the code that says so.
 */
export async function recordEventPushAttemptFailure(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  errorCode: string,
): Promise<number | null> {
  const result = await client.query<{ attempts: number }>(
    `UPDATE calendar_event_push_state
        SET attempts = attempts + 1, updated_at = CASE WHEN last_error_code = $5 THEN updated_at ELSE now() END,
            last_error_code = CASE WHEN last_error_code = ANY($4::text[]) THEN last_error_code ELSE $3 END
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'
      RETURNING attempts`,
    [eventItemId, desiredRevision, errorCode, SERIES_WAITING_PUSH_CODES, SERIES_CHANGED_PUSH_CODE],
  );
  return (result.rowCount ?? 0) === 0 ? null : (result.rows[0]?.attempts ?? null);
}

/**
 * Counts an attempt of `desiredRevision`, a write of one day of a series that the provider refused, which stays
 * `pending` with a code that says so; returns the attempts since the first refusal, or `null` when a newer change was
 * recorded meanwhile.
 */
export async function recordEventPushRefusal(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
): Promise<number | null> {
  const result = await client.query<{ attempts: number }>(
    `UPDATE calendar_event_push_state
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

/**
 * Leaves `desiredRevision`, the push of one day, waiting for the hidden rule of its series with no attempt counted;
 * `false` (nothing written) when a newer change was recorded meanwhile.
 */
export async function recordEventPushRuleWait(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE calendar_event_push_state SET last_error_code = $3, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'`,
    [eventItemId, desiredRevision, SERIES_HIDDEN_PUSH_CODE],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Starts the count of the refused writes of the series' days again, for a newer version of the series is stored. */
export async function restartSeriesDayAttempts(client: Queryable, seriesItemId: string): Promise<void> {
  await client.query(
    `UPDATE calendar_event_push_state p SET attempts = 0
       FROM items i
      WHERE i.tenant_id = p.tenant_id AND i.id = p.event_item_id AND i.properties->>$2 = $1
        AND p.status = 'pending' AND p.last_error_code = ANY($3::text[])`,
    [seriesItemId, EVENT_SERIES_ID_PROPERTY_KEY, REFUSED_DAY_PUSH_CODES],
  );
}

/**
 * Notes on those of the waiting pushes that wait for their series that a sync pass of its calendar was applied; returns
 * how many do. The pass read the calendars from `readSince` on, so a push that has waited for less waits for the next.
 * So does a day whose series has a change that waits: the pass left the provider's series to the push of that change.
 */
export async function markPersonalSeriesRead(
  client: Queryable,
  eventItemIds: readonly string[],
  readSince: string,
): Promise<number> {
  const result = await client.query(
    `UPDATE calendar_event_push_state p SET last_error_code = $2, updated_at = now()
      WHERE p.event_item_id = ANY($1::uuid[]) AND p.status = 'pending' AND p.last_error_code = $3
        AND p.updated_at < $4::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM items i
            JOIN calendar_event_push_state s ON s.tenant_id = i.tenant_id AND s.event_item_id::text = i.properties->>$5
           WHERE i.tenant_id = p.tenant_id AND i.id = p.event_item_id AND s.status = 'pending')`,
    [eventItemIds, SERIES_READ_PUSH_CODE, SERIES_CHANGED_PUSH_CODE, readSince, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return result.rowCount ?? 0;
}

/** Whether a live Event here holds the provider's exception for `day` of the series `seriesRemoteId`. */
export async function hasExceptionOfDay(
  client: Queryable,
  calendarItemId: string,
  seriesRemoteId: string,
  day: string,
): Promise<boolean> {
  const { rows } = await client.query<{ event_item_id: string }>(
    `SELECT e.event_item_id FROM event_remote_state e
       JOIN items i ON i.tenant_id = e.tenant_id AND i.id = e.event_item_id
      WHERE e.calendar_item_id = $1 AND e.base_snapshot->>'seriesRemoteId' = $2
        AND left(e.base_snapshot->'fields'->>'recurrenceId', 10) = $3 AND i.deleted_at IS NULL
      LIMIT 1`,
    [calendarItemId, seriesRemoteId, day],
  );
  return rows.length > 0;
}

/** The codes of push failures only a new sign-in or grant ends; a sync pass that reaches the provider re-queues them. */
export const ACCOUNT_PUSH_ERROR_CODES = ["reauthorizationRequired", "consentRequired"] as const;

/** The codes of waiting pushes that an applied pass of the account queues again. */
const RESUMED_PUSH_CODES = [...ACCOUNT_PUSH_ERROR_CODES, ...SERIES_WAITING_PUSH_CODES] as const;

/**
 * Pending pushes of Events synced from, or now placed in, the given calendars that wait for the account or for the
 * series they are a day of (`RESUMED_PUSH_CODES`), in id order.
 */
export async function listAccountWaitingEventPushes(
  client: Queryable,
  ids: CalendarSyncIds,
  calendarItemIds: readonly string[],
): Promise<string[]> {
  if (calendarItemIds.length === 0) return [];
  const { rows } = await client.query<{ event_item_id: string }>(
    `SELECT p.event_item_id FROM calendar_event_push_state p
      WHERE p.status = 'pending' AND p.last_error_code = ANY($3::text[])
        AND (EXISTS (SELECT 1 FROM event_remote_state e
                      WHERE e.tenant_id = p.tenant_id AND e.event_item_id = p.event_item_id
                        AND e.calendar_item_id = ANY($2::uuid[]))
             OR EXISTS (SELECT 1 FROM item_relations r
                         WHERE r.relation_definition_id = $1
                           AND ((r.item_a = p.event_item_id AND r.item_b = ANY($2::uuid[]))
                                OR (r.item_b = p.event_item_id AND r.item_a = ANY($2::uuid[])))))
      ORDER BY p.event_item_id`,
    [ids.calendarEventsRelationDefinitionId, calendarItemIds, RESUMED_PUSH_CODES],
  );
  return rows.map((row) => row.event_item_id);
}

export interface EventPushContext {
  /** The Event's live account calendar, `null` without one. */
  calendar: { calendarItemId: string; readOnly: boolean; tracked: boolean } | null;
  /** The calendar of the Event's remote state, `null` when the provider does not have it as far as the sync knows. */
  remoteCalendarItemId: string | null;
  hasPushState: boolean;
}

/** One round trip for the write hooks of every Event write, account calendar or not. */
export async function readEventPushContext(client: Queryable, eventItemId: string): Promise<EventPushContext> {
  const { rows } = await client.query<{
    calendar_id: string | null;
    read_only: boolean | null;
    tracked: boolean | null;
    remote_calendar_id: string | null;
    has_push_state: boolean;
  }>(
    `WITH definition AS (
       SELECT (p.config->>'relationDefinitionId')::uuid AS id
         FROM properties p JOIN databases d ON d.id = p.database_id AND d.tenant_id = p.tenant_id
        WHERE d.system AND d.owner_module_id = $2 AND p.key = 'events'
     ), calendar AS (
       SELECT c.id, c.properties->'readOnly' = 'true'::jsonb AS read_only,
              EXISTS (SELECT 1 FROM calendar_remote_state s
                       WHERE s.tenant_id = c.tenant_id AND s.calendar_item_id = c.id) AS tracked
         FROM item_relations r
         JOIN definition ON definition.id = r.relation_definition_id
         JOIN items c ON c.id = CASE WHEN r.item_a = $1 THEN r.item_b ELSE r.item_a END
        WHERE (r.item_a = $1 OR r.item_b = $1) AND c.deleted_at IS NULL AND c.properties->>'kind' = 'account'
        ORDER BY c.id LIMIT 1
     )
     SELECT calendar.id AS calendar_id, calendar.read_only, calendar.tracked,
            (SELECT e.calendar_item_id FROM event_remote_state e WHERE e.event_item_id = $1) AS remote_calendar_id,
            EXISTS (SELECT 1 FROM calendar_event_push_state p WHERE p.event_item_id = $1) AS has_push_state
       FROM (SELECT 1) one LEFT JOIN calendar ON true`,
    [eventItemId, CALENDARS_MODULE_ID],
  );
  const row = rows[0];
  if (row === undefined) throw new Error("The Event push context query returned no row");
  return {
    calendar:
      row.calendar_id === null
        ? null
        : { calendarItemId: row.calendar_id, readOnly: row.read_only === true, tracked: row.tracked === true },
    remoteCalendarItemId: row.remote_calendar_id,
    hasPushState: row.has_push_state,
  };
}
