// `bound_event_push_state`: per space Event bound to a member's account calendar Event, the change the member's
// provider still needs, as `calendar_event_push_state` is for an Event of the personal tenant. This module is its only
// writer. The lease and the revision work as they do there: one push job runs for an Event at a time, and its result
// settles only the revision it was made for.
import type { Queryable } from "../../db/pool.js";

export type BoundEventPushOperation = "update" | "delete";

/**
 * Records a change for the member's provider: a new row, or the next revision of an existing one, `pending` with no
 * attempts. `sourceBindingId` is the Event's `sourceOfTruth` binding the write is admitted under, `null` for a trash
 * that no source admits; it replaces the binding of an earlier change. Runs in the Event write's transaction. Returns
 * the new revision.
 */
export async function recordBoundEventPushIntent(
  client: Queryable,
  eventItemId: string,
  operation: BoundEventPushOperation,
  sourceBindingId: string | null,
): Promise<number> {
  const { rows } = await client.query<{ desired_revision: string }>(
    `INSERT INTO bound_event_push_state (event_item_id, operation, source_binding_id) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET
       operation = EXCLUDED.operation, source_binding_id = EXCLUDED.source_binding_id,
       desired_revision = bound_event_push_state.desired_revision + 1,
       status = 'pending', attempts = 0, last_error_code = NULL, updated_at = now()
     RETURNING desired_revision`,
    [eventItemId, operation, sourceBindingId],
  );
  const revision = rows[0]?.desired_revision;
  if (revision === undefined) throw new Error("The bound event push upsert returned no row");
  return Number(revision);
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
