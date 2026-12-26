// What the held deletions of a member's copies store (`heldDeletions.ts`): the mark `goneSince` in the snapshot of a
// `bound_event_remote_state` row, and per account, in `calendar_account_sync_state`, the time from which the last pass
// that ended or failed read its calendars. This module is the only one that sets or ends a mark while the state stays.
import { requireSingleRow, type Queryable } from "../../db/pool.js";
import { MAILBOXES_MODULE_ID } from "../../seed/emailModuleKeys.js";

/**
 * Marks the state of a series master or single Event whose remote event the provider has no more with the time, which
 * holds the deletion until a pass decides it; that of an earlier mark stays. The mark ends with the state, with
 * another event that takes the state over, or when a pass finds the event there (`endGoneMarks`). Returns the rows
 * marked.
 */
export async function markBoundEventGone(client: Queryable, calendarItemId: string, remoteId: string): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET base_snapshot = base_snapshot || jsonb_build_object('goneSince', now())
      WHERE calendar_item_id = $1 AND remote_id = $2 AND NOT base_snapshot ? 'goneSince'`,
    [calendarItemId, remoteId],
  );
  return result.rowCount ?? 0;
}

/**
 * Ends the marks of the calendar's remote events `remoteIds` that are older than `readSince`, from when on a pass read
 * the calendar and found them there. Returns the remote ids whose mark ended.
 */
export async function endGoneMarks(
  client: Queryable,
  calendarItemId: string,
  remoteIds: readonly string[],
  readSince: string,
): Promise<string[]> {
  if (remoteIds.length === 0) return [];
  const { rows } = await client.query<{ remote_id: string }>(
    `UPDATE bound_event_remote_state SET base_snapshot = base_snapshot - 'goneSince'
      WHERE calendar_item_id = $1 AND remote_id = ANY($2::text[])
        AND (base_snapshot->>'goneSince')::timestamptz < $3::timestamptz
      RETURNING remote_id`,
    [calendarItemId, remoteIds, readSince],
  );
  return rows.map((row) => row.remote_id);
}

/**
 * The remote ids of the calendar's events whose deletion is held, each with whether it was marked before `readSince`:
 * only what the provider answers from then on tells whether the event is there again. Their order is random, so that a
 * pass that reads some of them comes to each in the end, whichever cannot be read.
 */
export async function listHeldDeletions(
  client: Queryable,
  calendarItemId: string,
  readSince: string,
): Promise<{ remoteId: string; isOlder: boolean }[]> {
  const { rows } = await client.query<{ remote_id: string; is_older: boolean }>(
    `SELECT remote_id, (base_snapshot->>'goneSince')::timestamptz < $2::timestamptz AS is_older
       FROM bound_event_remote_state
      WHERE calendar_item_id = $1 AND base_snapshot ? 'goneSince'
      ORDER BY random()`,
    [calendarItemId, readSince],
  );
  return rows.map((row) => ({ remoteId: row.remote_id, isOlder: row.is_older }));
}

/** The copy of a space Event, a series master or a single one, in a calendar of the tenant's user. */
export interface SpaceEventCopy {
  spaceId: string;
  eventId: string;
  calendarItemId: string;
}

/** The copies of the tenant's user whose deletion is held. */
export async function listEventsWithHeldDeletion(client: Queryable): Promise<SpaceEventCopy[]> {
  const { rows } = await client.query<{ space_tenant_id: string; space_event_id: string; calendar_item_id: string }>(
    `SELECT space_tenant_id, space_event_id, calendar_item_id FROM bound_event_remote_state
      WHERE base_snapshot ? 'goneSince'
      ORDER BY calendar_item_id, remote_id`,
  );
  return rows.map((row) => ({
    spaceId: row.space_tenant_id,
    eventId: row.space_event_id,
    calendarItemId: row.calendar_item_id,
  }));
}

/** The calendars with a state whose deletion is held since after `from`, any time for `null`, and before `to`. */
export async function listCalendarsWithDeletionHeldBetween(
  client: Queryable,
  from: string | null,
  to: string,
): Promise<string[]> {
  const { rows } = await client.query<{ calendar_item_id: string }>(
    `SELECT DISTINCT calendar_item_id FROM bound_event_remote_state
      WHERE base_snapshot ? 'goneSince' AND (base_snapshot->>'goneSince')::timestamptz < $2::timestamptz
        AND ($1::timestamptz IS NULL OR (base_snapshot->>'goneSince')::timestamptz >= $1::timestamptz)
      ORDER BY calendar_item_id`,
    [from, to],
  );
  return rows.map((row) => row.calendar_item_id);
}

/**
 * Stores that a pass which read the account's calendars from `readSince` on ended or failed. Answers the time the pass
 * before it read from, `null` when none was stored, and leaves a later one as it is. The account has a state row.
 */
export async function recordCalendarPassRead(
  client: Queryable,
  accountItemId: string,
  readSince: string,
): Promise<string | null> {
  const { rows } = await client.query<{ former: string | null }>(
    `UPDATE calendar_account_sync_state s
        SET last_pass_read_since = GREATEST(s.last_pass_read_since, $2::timestamptz)
       FROM (SELECT tenant_id, account_item_id, last_pass_read_since FROM calendar_account_sync_state
              WHERE account_item_id = $1 FOR UPDATE) f
      WHERE s.tenant_id = f.tenant_id AND s.account_item_id = f.account_item_id
      RETURNING f.last_pass_read_since::text AS former`,
    [accountItemId, readSince],
  );
  return requireSingleRow(rows, "calendar_account_sync_state").former;
}

export interface ReadableCalendarAccount {
  accountItemId: string;
  provider: string | null;
  /** Whether a pass that ended or failed read the account from after `since` on. */
  wasReadSince: boolean;
}

/**
 * Live Mailboxes items with Calendars on that wait for no new sign-in or grant, by id, and whether each was read since
 * `since` (never with `null`).
 */
export async function listReadableCalendarAccounts(
  client: Queryable,
  since: string | null,
): Promise<ReadableCalendarAccount[]> {
  const { rows } = await client.query<{ id: string; provider: string | null; was_read: boolean }>(
    `SELECT i.id, i.properties->>'provider' AS provider,
            COALESCE(s.last_pass_read_since > $2::timestamptz, false) AS was_read
       FROM items i
       JOIN databases d ON d.id = i.database_id AND d.tenant_id = i.tenant_id
       LEFT JOIN calendar_account_sync_state s ON s.tenant_id = i.tenant_id AND s.account_item_id = i.id
      WHERE i.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = $1 AND i.deleted_at IS NULL
        AND i.properties->'calendarsEnabled' = 'true'::jsonb
        AND COALESCE(s.status, 'never') NOT IN ('needsReauthorization', 'needsConsent')
      ORDER BY i.id`,
    [MAILBOXES_MODULE_ID, since],
  );
  return rows.map((row) => ({ accountItemId: row.id, provider: row.provider, wasReadSince: row.was_read }));
}
