// `bound_event_push_state`: per space Event bound to a member's account calendar Event, the change the member's
// provider still needs, as `calendar_event_push_state` is for an Event of the personal tenant. This module is its only
// writer. The lease and the revision work as they do there: one push job runs for an Event at a time, and its result
// settles only the revision it was made for.
import { z } from "zod";
import type { Queryable } from "../../db/pool.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { ACCOUNT_PUSH_ERROR_CODES } from "./calendarSyncStore.js";

const BOUND_EVENT_PUSH_OPERATIONS = ["update", "delete"] as const;
export type BoundEventPushOperation = (typeof BOUND_EVENT_PUSH_OPERATIONS)[number];

/** The code of a pending push that waits for the personal tenant of the source's member to be active again. */
export const MEMBER_SUSPENDED_PUSH_CODE = "memberSuspended";

/** The codes of waiting pushes that the member's next applied sync pass queues again. */
const RESUMED_PUSH_CODES = [...ACCOUNT_PUSH_ERROR_CODES, MEMBER_SUSPENDED_PUSH_CODE] as const;

/**
 * Records a change for the member's provider: a new row, or the next revision of an existing one, `pending` with no
 * attempts. `sourceBindingId` is the Event's `sourceOfTruth` binding the write is admitted under, `null` for a trash
 * that no source admits; it replaces the binding of an earlier change. Runs in the transaction of the Event's write, or
 * in that of a sync which leaves a waiting change to its push. That one sets `keepAttempts`: what waits is the same
 * change, so the failed attempts of a push that still waits count on, however many passes meet it. Returns the new
 * revision.
 */
export async function recordBoundEventPushIntent(
  client: Queryable,
  eventItemId: string,
  operation: BoundEventPushOperation,
  sourceBindingId: string | null,
  { keepAttempts = false }: { keepAttempts?: boolean } = {},
): Promise<number> {
  const { rows } = await client.query<{ desired_revision: string }>(
    `INSERT INTO bound_event_push_state (event_item_id, operation, source_binding_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET
       operation = EXCLUDED.operation, source_binding_id = EXCLUDED.source_binding_id,
       desired_revision = bound_event_push_state.desired_revision + 1,
       attempts = CASE WHEN $4 AND bound_event_push_state.status = 'pending'
                       THEN bound_event_push_state.attempts ELSE 0 END,
       last_error_code = CASE WHEN $4 AND bound_event_push_state.status = 'pending'
                              THEN bound_event_push_state.last_error_code END,
       status = 'pending', updated_at = now()
     RETURNING desired_revision`,
    [eventItemId, operation, sourceBindingId, keepAttempts],
  );
  const revision = rows[0]?.desired_revision;
  if (revision === undefined) throw new Error("The bound event push upsert returned no row");
  return Number(revision);
}

/** A change of the Event that waits for its push. */
export interface PendingBoundEventPush {
  operation: BoundEventPushOperation;
  /** The binding the change was made under. */
  sourceBindingId: string | null;
  desiredRevision: number;
}

const eventItemIdRow = z.object({ event_item_id: z.uuid() });

const pendingPushRow = z.object({
  operation: z.enum(BOUND_EVENT_PUSH_OPERATIONS),
  source_binding_id: z.uuid().nullable(),
  desired_revision: z.coerce.number().int(),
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
    `SELECT operation, source_binding_id, desired_revision FROM bound_event_push_state
      WHERE event_item_id = $1 AND status = 'pending'`,
    [eventItemId],
  );
  if (rows[0] === undefined) return null;
  const row = pendingPushRow.parse(rows[0]);
  return {
    operation: row.operation,
    sourceBindingId: row.source_binding_id,
    desiredRevision: row.desired_revision,
  };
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
 * the meeting out of their own calendars.
 */
export async function listAccountWaitingBoundEventPushes(
  client: Queryable,
  spaceId: string,
  userId: string,
  calendarItemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT p.event_item_id
       FROM bound_event_push_state p
       JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.event_item_id
      WHERE p.status = 'pending' AND p.last_error_code = ANY($4::text[])
        AND EXISTS (SELECT 1 FROM space_event_bindings b
                     WHERE b.tenant_id = $1 AND b.event_id::text = COALESCE(i.properties->>$5, i.id::text)
                       AND b.user_id = $2 AND b.calendar_item_id = ANY($3::uuid[]) AND b.state = 'active'
                       AND (b.role = 'sourceOfTruth'
                            OR p.operation = 'delete'
                               AND NOT EXISTS (SELECT 1 FROM space_event_bindings s
                                                WHERE s.tenant_id = b.tenant_id AND s.event_id = b.event_id
                                                  AND s.state = 'active' AND s.role = 'sourceOfTruth')))
      ORDER BY p.event_item_id`,
    [spaceId, userId, calendarItemIds, RESUMED_PUSH_CODES, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((raw) => eventItemIdRow.parse(raw).event_item_id);
}

/** Forgets what the provider still needed of the Event; returns the rows deleted, none when it had no change yet. */
export async function deleteBoundEventPush(client: Queryable, eventItemId: string): Promise<number> {
  const result = await client.query("DELETE FROM bound_event_push_state WHERE event_item_id = $1", [eventItemId]);
  return result.rowCount ?? 0;
}

export type BoundEventPushClaim =
  /** `sourceBindingId` is the binding the claimed revision was recorded under. */
  | { kind: "claimed"; desiredRevision: number; sourceBindingId: string | null }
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
  const claimed = await client.query<{ desired_revision: string; source_binding_id: string | null }>(
    `UPDATE bound_event_push_state
        SET lease_id = $2, lease_until = now() + $3 * interval '1 millisecond'
      WHERE event_item_id = $1 AND status = 'pending' AND (lease_until IS NULL OR lease_until <= now())
      RETURNING desired_revision, source_binding_id`,
    [eventItemId, leaseId, leaseMs],
  );
  const row = claimed.rows[0];
  if ((claimed.rowCount ?? 0) > 0 && row !== undefined) {
    return {
      kind: "claimed",
      desiredRevision: Number(row.desired_revision),
      sourceBindingId: row.source_binding_id,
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

/** Ends the push of `desiredRevision`; `false` (nothing written) when a newer change was recorded meanwhile. */
export async function recordBoundEventPushOutcome(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  outcome: BoundEventPushOutcome,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_push_state SET status = $3, last_error_code = $4, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2`,
    [eventItemId, desiredRevision, outcome.status, outcome.errorCode],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Counts a failed attempt of `desiredRevision`, which stays `pending`; returns the attempts so far, or `null` when a
 * newer change was recorded meanwhile.
 */
export async function recordBoundEventPushAttemptFailure(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
  errorCode: string,
): Promise<number | null> {
  const result = await client.query<{ attempts: number }>(
    `UPDATE bound_event_push_state SET attempts = attempts + 1, last_error_code = $3, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'
      RETURNING attempts`,
    [eventItemId, desiredRevision, errorCode],
  );
  return (result.rowCount ?? 0) === 0 ? null : (result.rows[0]?.attempts ?? null);
}

/**
 * Leaves `desiredRevision` `pending` until the member's next applied sync pass, with no attempt counted; `false`
 * (nothing written) when a newer change was recorded meanwhile.
 */
export async function recordBoundEventPushSuspended(
  client: Queryable,
  eventItemId: string,
  desiredRevision: number,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_push_state SET last_error_code = $3, updated_at = now()
      WHERE event_item_id = $1 AND desired_revision = $2 AND status = 'pending'`,
    [eventItemId, desiredRevision, MEMBER_SUSPENDED_PUSH_CODE],
  );
  return (result.rowCount ?? 0) > 0;
}
