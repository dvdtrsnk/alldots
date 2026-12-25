// The calendar sync's side tables: `calendar_account_sync_state` (per account), `calendar_remote_state` (per account
// calendar) and `event_remote_state` (per synced Event). This module writes them, moves an Event's remote state into
// `bound_event_remote_state`, and reads that one, writes the provider's answers there and deletes from it. The marks of
// held deletions there, and the times from which passes read an account, are written by `heldDeletionStore.ts`.
import { randomBytes } from "node:crypto";
import { baseSnapshotSchema } from "./calendarSyncSchemas.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId } from "../../chokePoint/relationsStore.js";
import { requireAffectedRows, requireSingleRow, type Queryable } from "../../db/pool.js";
import { CALENDARS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { MAILBOXES_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { RemoteEventFields, RemoteEventRef } from "./adapter.js";
import { restartSeriesDayAttempts } from "./eventPushStore.js";

export const CALENDAR_SYNC_STATUSES = ["ok", "error", "never", "needsReauthorization", "needsConsent"] as const;
export type CalendarSyncStatus = (typeof CALENDAR_SYNC_STATUSES)[number];
export type CalendarSyncFailureStatus = Exclude<CalendarSyncStatus, "ok" | "never">;

const accountStateRow = z.object({
  status: z.enum(CALENDAR_SYNC_STATUSES),
  last_successful_sync_at: z.date().nullable(),
  failing_since: z.date().nullable(),
  last_error_code: z.string().nullable(),
  initial_sync_completed_at: z.date().nullable(),
});

export interface CalendarAccountSyncState {
  status: CalendarSyncStatus;
  lastSuccessfulSyncAt: Date | null;
  failingSince: Date | null;
  lastErrorCode: string | null;
  initialSyncCompletedAt: Date | null;
}

function mapAccountState(raw: unknown): CalendarAccountSyncState {
  const row = accountStateRow.parse(raw);
  return {
    status: row.status,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
    failingSince: row.failing_since,
    lastErrorCode: row.last_error_code,
    initialSyncCompletedAt: row.initial_sync_completed_at,
  };
}

const ACCOUNT_STATE_COLUMNS =
  "status, last_successful_sync_at, failing_since, last_error_code, initial_sync_completed_at";

/** Locked `FOR UPDATE` when `forUpdate`; `null` when the account has no row (never synced, or Calendars off). */
export async function getCalendarAccountSyncState(
  client: Queryable,
  accountItemId: string,
  options: { forUpdate?: boolean } = {},
): Promise<CalendarAccountSyncState | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${ACCOUNT_STATE_COLUMNS} FROM calendar_account_sync_state WHERE account_item_id = $1
     ${options.forUpdate === true ? "FOR UPDATE" : ""}`,
    [accountItemId],
  );
  return rows[0] === undefined ? null : mapAccountState(rows[0]);
}

/** Clears the failure record and the pass's claim; the first success also marks the initial sync complete. */
export async function recordCalendarSyncSuccess(client: Queryable, accountItemId: string): Promise<void> {
  await client.query(
    `INSERT INTO calendar_account_sync_state (account_item_id, status, last_successful_sync_at, initial_sync_completed_at)
     VALUES ($1, 'ok', now(), now())
     ON CONFLICT (tenant_id, account_item_id) DO UPDATE SET
       status = 'ok', last_successful_sync_at = now(), failing_since = NULL, last_error_code = NULL,
       initial_sync_completed_at = COALESCE(calendar_account_sync_state.initial_sync_completed_at, now()),
       apply_pass_id = NULL`,
    [accountItemId],
  );
}

/** Makes `passId` the pass whose batches apply to the account; a row is created when the account has none. */
export async function claimCalendarSyncPass(client: Queryable, accountItemId: string, passId: string): Promise<void> {
  await client.query(
    `INSERT INTO calendar_account_sync_state (account_item_id, apply_pass_id) VALUES ($1, $2)
     ON CONFLICT (tenant_id, account_item_id) DO UPDATE SET apply_pass_id = EXCLUDED.apply_pass_id`,
    [accountItemId, passId],
  );
}

/** The pass that claimed the account last; `null` without a claim or without a row. */
export async function getCalendarSyncPassClaim(client: Queryable, accountItemId: string): Promise<string | null> {
  const { rows } = await client.query<{ apply_pass_id: string | null }>(
    "SELECT apply_pass_id FROM calendar_account_sync_state WHERE account_item_id = $1",
    [accountItemId],
  );
  return rows[0]?.apply_pass_id ?? null;
}

/** Returns the start of the failure streak. */
export async function recordCalendarSyncFailure(
  client: Queryable,
  accountItemId: string,
  status: CalendarSyncFailureStatus,
  errorCode: string,
): Promise<Date> {
  const { rows } = await client.query<{ failing_since: Date }>(
    `INSERT INTO calendar_account_sync_state (account_item_id, status, failing_since, last_error_code)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id, account_item_id) DO UPDATE SET
       status = EXCLUDED.status, last_error_code = EXCLUDED.last_error_code,
       failing_since = COALESCE(calendar_account_sync_state.failing_since, now())
     RETURNING failing_since`,
    [accountItemId, status, errorCode],
  );
  const failingSince = rows[0]?.failing_since;
  if (failingSince === undefined) throw new Error("The calendar sync failure upsert returned no row");
  return failingSince;
}

/**
 * After the account's credential or grant was replaced: a `needsReauthorization` or `needsConsent` status becomes
 * `never` (no pass with the new credential yet), which the due sweep picks up again, and its failure record is
 * cleared. Any other status, or no row, is left as it is.
 */
export async function clearCalendarSyncCredentialRefusal(client: Queryable, accountItemId: string): Promise<void> {
  await client.query(
    `UPDATE calendar_account_sync_state SET status = 'never', failing_since = NULL, last_error_code = NULL
      WHERE account_item_id = $1 AND status IN ('needsReauthorization', 'needsConsent')`,
    [accountItemId],
  );
}

/** Zero rows is a legitimate outcome: an account that never synced has none. */
export async function deleteCalendarAccountSyncState(client: Queryable, accountItemId: string): Promise<number> {
  const result = await client.query("DELETE FROM calendar_account_sync_state WHERE account_item_id = $1", [
    accountItemId,
  ]);
  return result.rowCount ?? 0;
}

const manualSyncScheduleRow = z.object({ run_at: z.date(), deferred: z.boolean() });

/** When the pass a manual sync request asks for runs; `deferred` when that is later than now. */
export interface ManualCalendarSyncSchedule {
  runAt: Date;
  deferred: boolean;
}

/**
 * Records a manual sync request in `manual_sync_requested_at`, the run time of the latest requested pass, so that
 * at most one pass runs per `debounceSeconds`: with none in the last `debounceSeconds` the pass runs now; inside the
 * window of one that started it runs when that window ends; while one is still ahead, that one also serves this
 * request. One upsert decides, so concurrent requests serialize on the state row.
 */
export async function recordManualCalendarSyncRequest(
  client: Queryable,
  accountItemId: string,
  debounceSeconds: number,
): Promise<ManualCalendarSyncSchedule> {
  const { rows } = await client.query<Record<string, unknown>>(
    `INSERT INTO calendar_account_sync_state AS s (account_item_id, manual_sync_requested_at) VALUES ($1, now())
     ON CONFLICT (tenant_id, account_item_id) DO UPDATE SET manual_sync_requested_at = CASE
         WHEN s.manual_sync_requested_at IS NULL
           OR s.manual_sync_requested_at <= now() - make_interval(secs => $2) THEN now()
         WHEN s.manual_sync_requested_at > now() THEN s.manual_sync_requested_at
         ELSE s.manual_sync_requested_at + make_interval(secs => $2)
       END
     RETURNING manual_sync_requested_at AS run_at, manual_sync_requested_at > now() AS deferred`,
    [accountItemId, debounceSeconds],
  );
  const row = manualSyncScheduleRow.parse(requireSingleRow(rows, "calendar_account_sync_state"));
  return { runAt: row.run_at, deferred: row.deferred };
}

/**
 * Live Mailboxes items with Calendars on that have no state row, are `never` or `error`, or are `ok` and last synced
 * at least `minAgeSeconds` ago. A `needsReauthorization` or `needsConsent` account is left out: only a new sign-in
 * changes its outcome, and that clears the status and queues its pass itself.
 */
export async function listCalendarAccountsDueForSync(client: Queryable, minAgeSeconds: number): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id
       FROM items i
       JOIN databases d ON d.id = i.database_id AND d.tenant_id = i.tenant_id
       LEFT JOIN calendar_account_sync_state s ON s.tenant_id = i.tenant_id AND s.account_item_id = i.id
      WHERE i.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = $1 AND i.deleted_at IS NULL
        AND i.properties->'calendarsEnabled' = 'true'::jsonb
        AND (s.account_item_id IS NULL OR s.status IN ('never', 'error')
             OR (s.status = 'ok' AND s.last_successful_sync_at <= now() - make_interval(secs => $2)))
      ORDER BY i.id`,
    [MAILBOXES_MODULE_ID, minAgeSeconds],
  );
  return rows.map((row) => row.id);
}

export interface CalendarSyncIds {
  mailboxesDatabaseId: string;
  calendarsDatabaseId: string;
  eventsDatabaseId: string;
  /** `Calendars.account`. */
  accountPropertyId: string;
  accountRelationDefinitionId: string;
  calendarEventsRelationDefinitionId: string;
}

/** `null` for a tenant without the Mailboxes, Calendars or Events database. */
export async function resolveCalendarSyncIds(client: PoolClient): Promise<CalendarSyncIds | null> {
  const [mailboxes, calendars, events] = await Promise.all([
    getDatabaseByModuleId(client, MAILBOXES_MODULE_ID),
    getDatabaseByModuleId(client, CALENDARS_MODULE_ID),
    getDatabaseByModuleId(client, EVENTS_MODULE_ID),
  ]);
  if (!mailboxes || !calendars || !events) return null;
  const [accountProperty, eventsProperty] = await Promise.all([
    getPropertyByKey(client, calendars.id, "account"),
    getPropertyByKey(client, calendars.id, "events"),
  ]);
  if (!accountProperty || !eventsProperty) throw new Error("The Calendars 'account' or 'events' relation is missing");
  const [accountRelation, eventsRelation] = await Promise.all([
    getRelationDefinitionByPropertyId(client, accountProperty.id),
    getRelationDefinitionByPropertyId(client, eventsProperty.id),
  ]);
  if (!accountRelation || !eventsRelation) throw new Error("The Calendars 'account' or 'events' relation is missing");
  return {
    mailboxesDatabaseId: mailboxes.id,
    calendarsDatabaseId: calendars.id,
    eventsDatabaseId: events.id,
    accountPropertyId: accountProperty.id,
    accountRelationDefinitionId: accountRelation.id,
    calendarEventsRelationDefinitionId: eventsRelation.id,
  };
}

const calendarRemoteRow = z.object({
  calendar_item_id: z.uuid(),
  remote_id: z.string(),
  remote_url: z.string().nullable(),
  sync_token: z.string().nullable(),
  ctag: z.string().nullable(),
  properties: z.record(z.string(), z.unknown()),
});

export interface StoredAccountCalendar {
  calendarItemId: string;
  remoteId: string;
  remoteUrl: string | null;
  syncToken: string | null;
  ctag: string | null;
  properties: Record<string, unknown>;
}

/** The live calendars of the account that the sync tracks (those with a `calendar_remote_state` row), by id. */
export async function listSyncedAccountCalendars(
  client: Queryable,
  ids: CalendarSyncIds,
  accountItemId: string,
): Promise<StoredAccountCalendar[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT s.calendar_item_id, s.remote_id, s.remote_url, s.sync_token, s.ctag, c.properties
       FROM item_relations r
       JOIN items c ON c.id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END
       JOIN calendar_remote_state s ON s.tenant_id = c.tenant_id AND s.calendar_item_id = c.id
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
        AND c.database_id = $3 AND c.deleted_at IS NULL
      ORDER BY c.id`,
    [ids.accountRelationDefinitionId, accountItemId, ids.calendarsDatabaseId],
  );
  return rows.map((raw) => {
    const row = calendarRemoteRow.parse(raw);
    return {
      calendarItemId: row.calendar_item_id,
      remoteId: row.remote_id,
      remoteUrl: row.remote_url,
      syncToken: row.sync_token,
      ctag: row.ctag,
      properties: row.properties,
    };
  });
}

/** The account's calendars, live or trashed, that the sync no longer tracks; the cleanup removes them. */
export async function listUntrackedAccountCalendarIds(
  client: Queryable,
  ids: CalendarSyncIds,
  accountItemId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT c.id
       FROM item_relations r
       JOIN items c ON c.id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2) AND c.database_id = $3
        AND NOT EXISTS (SELECT 1 FROM calendar_remote_state s
                         WHERE s.tenant_id = c.tenant_id AND s.calendar_item_id = c.id)
        AND (c.deleted_at IS NULL
             OR EXISTS (SELECT 1 FROM event_remote_state e WHERE e.tenant_id = c.tenant_id AND e.calendar_item_id = c.id))
      ORDER BY c.id`,
    [ids.accountRelationDefinitionId, accountItemId, ids.calendarsDatabaseId],
  );
  return rows.map((row) => row.id);
}

export async function upsertCalendarRemoteState(
  client: Queryable,
  input: {
    calendarItemId: string;
    remoteId: string;
    remoteUrl: string | null;
    syncToken: string | null;
    ctag: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO calendar_remote_state (calendar_item_id, remote_id, remote_url, sync_token, ctag, last_synced_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (tenant_id, calendar_item_id) DO UPDATE SET
       remote_id = EXCLUDED.remote_id, remote_url = EXCLUDED.remote_url, sync_token = EXCLUDED.sync_token,
       ctag = EXCLUDED.ctag, last_synced_at = now(), last_error_code = NULL`,
    [input.calendarItemId, input.remoteId, input.remoteUrl, input.syncToken, input.ctag],
  );
}

/** Leaves the calendar without a cursor, so that the next pass fetches it in full. */
export async function clearCalendarCursor(client: Queryable, calendarItemId: string): Promise<void> {
  const cleared = await client.query(
    "UPDATE calendar_remote_state SET sync_token = NULL, ctag = NULL WHERE calendar_item_id = $1",
    [calendarItemId],
  );
  requireAffectedRows(cleared, "calendar_remote_state cursor");
}

/** Ends the tracking of the given calendars; their Events' rows stay for the cleanup. Returns the rows deleted. */
export async function deleteCalendarRemoteStates(
  client: Queryable,
  calendarItemIds: readonly string[],
): Promise<number> {
  if (calendarItemIds.length === 0) return 0;
  const result = await client.query("DELETE FROM calendar_remote_state WHERE calendar_item_id = ANY($1::uuid[])", [
    calendarItemIds,
  ]);
  return result.rowCount ?? 0;
}

/** Ends the tracking of every calendar of the account. Returns the rows deleted. */
export async function deleteAccountCalendarRemoteStates(
  client: Queryable,
  ids: CalendarSyncIds,
  accountItemId: string,
): Promise<number> {
  const result = await client.query(
    `DELETE FROM calendar_remote_state s
      USING item_relations r
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
        AND s.calendar_item_id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END`,
    [ids.accountRelationDefinitionId, accountItemId],
  );
  return result.rowCount ?? 0;
}

const eventRemoteRow = z.object({
  event_item_id: z.uuid(),
  remote_id: z.string(),
  remote_href: z.string().nullable(),
  etag: z.string().nullable(),
  base_snapshot: z.record(z.string(), z.unknown()),
  deleted: z.boolean(),
});

export interface StoredRemoteEvent {
  eventItemId: string;
  remoteId: string;
  href: string | null;
  etag: string | null;
  baseSnapshot: Record<string, unknown>;
  /** The Event item is in the trash. */
  deleted: boolean;
}

export async function listEventRemoteStates(client: Queryable, calendarItemId: string): Promise<StoredRemoteEvent[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT e.event_item_id, e.remote_id, e.remote_href, e.etag, e.base_snapshot, (i.deleted_at IS NOT NULL) AS deleted
       FROM event_remote_state e JOIN items i ON i.tenant_id = e.tenant_id AND i.id = e.event_item_id
      WHERE e.calendar_item_id = $1
      ORDER BY e.remote_id`,
    [calendarItemId],
  );
  return rows.map((raw) => {
    const row = eventRemoteRow.parse(raw);
    return {
      eventItemId: row.event_item_id,
      remoteId: row.remote_id,
      href: row.remote_href,
      etag: row.etag,
      baseSnapshot: row.base_snapshot,
      deleted: row.deleted,
    };
  });
}

const eventRemoteRefRow = z.object({
  calendar_item_id: z.uuid(),
  remote_id: z.string(),
  remote_href: z.string().nullable(),
  etag: z.string().nullable(),
});

/**
 * The provider address and ETag of every synced Event of `calendarItemIds`, by calendar, those bound to a space
 * included, so that a provider that compares its resources against them sees a bound resource as known.
 */
export async function listEventRemoteRefs(
  client: Queryable,
  calendarItemIds: readonly string[],
): Promise<Map<string, RemoteEventRef[]>> {
  const refs = new Map<string, RemoteEventRef[]>(calendarItemIds.map((id) => [id, []]));
  if (calendarItemIds.length === 0) return refs;
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT calendar_item_id, remote_id, remote_href, etag
       FROM event_remote_state
      WHERE calendar_item_id = ANY($1::uuid[])
     UNION ALL
     SELECT calendar_item_id, remote_id, remote_href, etag
       FROM bound_event_remote_state
      WHERE calendar_item_id = ANY($1::uuid[])`,
    [calendarItemIds],
  );
  for (const raw of rows) {
    const row = eventRemoteRefRow.parse(raw);
    refs.get(row.calendar_item_id)?.push({ remoteId: row.remote_id, href: row.remote_href, etag: row.etag });
  }
  return refs;
}

/** The calendar's remote state rows of `remoteIds`, by remote id. */
export async function listEventRemoteStatesByRemoteIds(
  client: Queryable,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<Map<string, StoredRemoteEvent>> {
  if (remoteIds.length === 0) return new Map();
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT e.event_item_id, e.remote_id, e.remote_href, e.etag, e.base_snapshot, (i.deleted_at IS NOT NULL) AS deleted
       FROM event_remote_state e JOIN items i ON i.tenant_id = e.tenant_id AND i.id = e.event_item_id
      WHERE e.calendar_item_id = $1 AND e.remote_id = ANY($2::text[])`,
    [calendarItemId, remoteIds],
  );
  return new Map(
    rows.map((raw) => {
      const row = eventRemoteRow.parse(raw);
      return [
        row.remote_id,
        {
          eventItemId: row.event_item_id,
          remoteId: row.remote_id,
          href: row.remote_href,
          etag: row.etag,
          baseSnapshot: row.base_snapshot,
          deleted: row.deleted,
        },
      ];
    }),
  );
}

/**
 * Stores what the provider holds of an Event. Another ETag of a series starts the count of the refused writes of its
 * days again: the next one is built from that version.
 */
export async function upsertEventRemoteState(
  client: Queryable,
  input: {
    eventItemId: string;
    calendarItemId: string;
    remoteId: string;
    href: string | null;
    etag: string | null;
    baseSnapshot: Record<string, unknown>;
  },
): Promise<void> {
  const { rows } = await client.query<{ newer: boolean }>(
    `WITH former AS (SELECT etag FROM event_remote_state WHERE event_item_id = $1)
     INSERT INTO event_remote_state (event_item_id, calendar_item_id, remote_id, remote_href, etag, base_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (tenant_id, event_item_id) DO UPDATE SET
       calendar_item_id = EXCLUDED.calendar_item_id, remote_id = EXCLUDED.remote_id,
       remote_href = EXCLUDED.remote_href, etag = EXCLUDED.etag, base_snapshot = EXCLUDED.base_snapshot
     RETURNING EXISTS (SELECT 1 FROM former WHERE former.etag IS DISTINCT FROM $5) AS newer`,
    [
      input.eventItemId,
      input.calendarItemId,
      input.remoteId,
      input.href,
      input.etag,
      JSON.stringify(input.baseSnapshot),
    ],
  );
  if (rows[0]?.newer === true) await restartSeriesDayAttempts(client, input.eventItemId);
}

/** Returns the rows deleted. */
export async function deleteEventRemoteStates(client: Queryable, eventItemIds: readonly string[]): Promise<number> {
  if (eventItemIds.length === 0) return 0;
  const result = await client.query("DELETE FROM event_remote_state WHERE event_item_id = ANY($1::uuid[])", [
    eventItemIds,
  ]);
  return result.rowCount ?? 0;
}

/** What the source's member has for themselves on one day of a bound series. */
export type KeptDay = Pick<RemoteEventFields, "description" | "url" | "alertMinutes">;

/** An Event of an account calendar that was attached to a space, as the member's tenant holds its remote state. */
export interface BoundRemoteEvent {
  calendarItemId: string;
  remoteId: string;
  href: string | null;
  etag: string | null;
  baseSnapshot: Record<string, unknown>;
  spaceTenantId: string;
  /** The space Event the remote event applies to: the series master, or the occurrence item of an exception. */
  spaceEventId: string;
  /** The key of what the space has recorded of the version (`boundEventSyncRecord.ts`), in base64. */
  nonce: string;
  /**
   * On the state of a series master or single Event: since when the provider has the remote event no more, while the
   * deletion is held (`markBoundEventGone`), in the database's own notation.
   */
  goneSince?: string;
  /**
   * On the state of a series, by the original day: what an exception that a trash in the space deleted at the provider
   * had there. Set only while a day is kept.
   */
  keptDays?: Readonly<Record<string, KeptDay>>;
}

const keptDaySchema = z.object({
  description: z.string().nullable(),
  url: z.string().nullable(),
  alertMinutes: z.number().nullable(),
}) satisfies z.ZodType<KeptDay>;

const boundRemoteRow = z.object({
  calendar_item_id: z.uuid(),
  remote_id: z.string(),
  remote_href: z.string().nullable(),
  etag: z.string().nullable(),
  base_snapshot: z.record(z.string(), z.unknown()),
  space_tenant_id: z.uuid(),
  space_event_id: z.uuid(),
  kept_days: z.record(z.string(), keptDaySchema),
  sync_nonce: z.instanceof(Buffer),
});

const BOUND_REMOTE_COLUMNS =
  "calendar_item_id, remote_id, remote_href, etag, base_snapshot, space_tenant_id, space_event_id, kept_days, sync_nonce";

/** A key for a state that no record of the space fits. */
export function newSyncNonce(): string {
  return randomBytes(32).toString("base64");
}

function boundRemoteOf(raw: Record<string, unknown>): BoundRemoteEvent {
  const row = boundRemoteRow.parse(raw);
  const { goneSince, ...baseSnapshot } = row.base_snapshot;
  return {
    calendarItemId: row.calendar_item_id,
    remoteId: row.remote_id,
    href: row.remote_href,
    etag: row.etag,
    baseSnapshot,
    spaceTenantId: row.space_tenant_id,
    spaceEventId: row.space_event_id,
    nonce: row.sync_nonce.toString("base64"),
    ...(typeof goneSince === "string" ? { goneSince } : {}),
    ...(Object.keys(row.kept_days).length === 0 ? {} : { keptDays: row.kept_days }),
  };
}

/** The bound remote states of the calendars, or those of `remoteIds` among them, in calendar and remote id order. */
export async function listBoundEventRemoteStates(
  client: Queryable,
  calendarItemIds: readonly string[],
  remoteIds: readonly string[] | null = null,
): Promise<BoundRemoteEvent[]> {
  if (calendarItemIds.length === 0) return [];
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BOUND_REMOTE_COLUMNS} FROM bound_event_remote_state
      WHERE calendar_item_id = ANY($1::uuid[]) AND ($2::text[] IS NULL OR remote_id = ANY($2::text[]))
      ORDER BY calendar_item_id, remote_id`,
    [calendarItemIds, remoteIds],
  );
  return rows.map(boundRemoteOf);
}

/**
 * The bound remote states of series masters and single Events, in every calendar of the tenant, whose provider UID is one
 * of `icalUids`, and those of their exceptions, which can have UIDs of their own, in calendar and remote id order.
 */
export async function listBoundEventRemoteStatesByIcalUids(
  client: Queryable,
  icalUids: readonly string[],
): Promise<BoundRemoteEvent[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BOUND_REMOTE_COLUMNS} FROM bound_event_remote_state
      WHERE (calendar_item_id, COALESCE(base_snapshot->>'seriesRemoteId', remote_id)) IN (
        SELECT calendar_item_id, remote_id FROM bound_event_remote_state
         WHERE base_snapshot->>'icalUid' = ANY($1::text[]) AND base_snapshot->>'seriesRemoteId' IS NULL)
      ORDER BY calendar_item_id, remote_id`,
    [icalUids],
  );
  return rows.map(boundRemoteOf);
}

/**
 * The bound remote state of a space Event in the member's calendar; `null` when it holds none (an occurrence the
 * provider has no override for).
 */
export async function getBoundEventRemoteStateOfSpaceEvent(
  client: Queryable,
  spaceTenantId: string,
  spaceEventId: string,
  calendarItemId: string,
): Promise<BoundRemoteEvent | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BOUND_REMOTE_COLUMNS} FROM bound_event_remote_state
      WHERE space_tenant_id = $1 AND space_event_id = $2 AND calendar_item_id = $3`,
    [spaceTenantId, spaceEventId, calendarItemId],
  );
  return rows[0] === undefined ? null : boundRemoteOf(rows[0]);
}

/** The bound remote states of the calendar's exceptions of the series `seriesRemoteId` for `day`. */
export async function listBoundExceptionsOfDay(
  client: Queryable,
  calendarItemId: string,
  seriesRemoteId: string,
  day: string,
): Promise<BoundRemoteEvent[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT ${BOUND_REMOTE_COLUMNS} FROM bound_event_remote_state
      WHERE calendar_item_id = $1 AND base_snapshot->>'seriesRemoteId' = $2
        AND left(base_snapshot->'fields'->>'recurrenceId', 10) = $3
      ORDER BY remote_id`,
    [calendarItemId, seriesRemoteId, day],
  );
  return rows.map(boundRemoteOf);
}

/** The bound remote states of the account's calendars, whether the calendars are live or trashed. */
export async function listBoundEventRemoteStatesOfAccount(
  client: Queryable,
  ids: CalendarSyncIds,
  accountItemId: string,
): Promise<BoundRemoteEvent[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END AS id
       FROM item_relations r
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)`,
    [ids.accountRelationDefinitionId, accountItemId],
  );
  return listBoundEventRemoteStates(
    client,
    rows.map((row) => row.id),
  );
}

/**
 * Settles days of the calendar: removes their base (`withDayBase`) from the states, whatever else they hold.
 * Returns the rows changed, none when no state holds one by now.
 */
export async function forgetBoundDayBases(
  client: Queryable,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET base_snapshot = base_snapshot - 'dayBase'
      WHERE calendar_item_id = $1 AND remote_id = ANY($2::text[]) AND base_snapshot ? 'dayBase'`,
    [calendarItemId, remoteIds],
  );
  return result.rowCount ?? 0;
}

/** The mark of a held deletion a state has, for a snapshot that is stored over it: only a pass ends the mark. */
const KEPT_MARK = `CASE WHEN base_snapshot ? 'goneSince'
                 THEN jsonb_build_object('goneSince', base_snapshot->'goneSince') ELSE '{}'::jsonb END`;

/**
 * Stores the provider's answer of a bound remote event; returns the rows changed, none when the state is gone. The nonce
 * is a new one, which ends what the space recorded of the version, unless `keepsNonce`: for a write that follows none in
 * the space.
 */
export async function updateBoundEventRemoteState(
  client: Queryable,
  input: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "href" | "etag" | "baseSnapshot">,
  { keepsNonce }: { keepsNonce: boolean },
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state
        SET remote_href = $3, etag = $4, base_snapshot = $5::jsonb || ${KEPT_MARK},
            sync_nonce = COALESCE(decode($6, 'base64'), sync_nonce)
      WHERE calendar_item_id = $1 AND remote_id = $2`,
    [
      input.calendarItemId,
      input.remoteId,
      input.href,
      input.etag,
      JSON.stringify(input.baseSnapshot),
      keepsNonce ? null : newSyncNonce(),
    ],
  );
  return result.rowCount ?? 0;
}

/**
 * Stores the address a bound remote event moved to, on a state that still has the one that was `read`. Returns the rows
 * changed, none when the state is gone or has another address by now.
 */
export async function moveBoundEventRemoteState(
  client: Queryable,
  read: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "href">,
  href: string | null,
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET remote_href = $4
      WHERE calendar_item_id = $1 AND remote_id = $2 AND remote_href IS NOT DISTINCT FROM $3`,
    [read.calendarItemId, read.remoteId, read.href, href],
  );
  return result.rowCount ?? 0;
}

/**
 * Ends what the space recorded of the calendar's states of `remoteIds`, which hold it by now. Returns the new nonce of
 * each by its remote id.
 */
export async function renewSyncNonces(
  client: Queryable,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<Map<string, string>> {
  const nonces = new Map(remoteIds.map((remoteId) => [remoteId, newSyncNonce()]));
  const { rows } = await client.query<{ remote_id: string }>(
    `UPDATE bound_event_remote_state s SET sync_nonce = decode(renewed.nonce, 'base64')
       FROM unnest($2::text[], $3::text[]) AS renewed(remote_id, nonce)
      WHERE s.calendar_item_id = $1 AND s.remote_id = renewed.remote_id
      RETURNING s.remote_id`,
    [calendarItemId, [...nonces.keys()], [...nonces.values()]],
  );
  const stored = new Set(rows.map((row) => row.remote_id));
  return new Map([...nonces].filter(([remoteId]) => stored.has(remoteId)));
}

/**
 * Adds `version` to the snapshot of a state that still holds the one that was `read`, and ends its `detailsHidden`
 * unless `version` names it. One that holds another version by now stays as it is: that version is judged by its own
 * mark, so no caller has to act on it. Returns the rows changed.
 */
export async function completeBoundEventSnapshot(
  client: Queryable,
  read: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "baseSnapshot">,
  version: Record<string, unknown>,
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET base_snapshot = (base_snapshot - 'detailsHidden') || $4::jsonb
      WHERE calendar_item_id = $1 AND remote_id = $2
        AND base_snapshot - 'goneSince' = $3::jsonb`,
    [read.calendarItemId, read.remoteId, JSON.stringify(read.baseSnapshot), JSON.stringify(version)],
  );
  return result.rowCount ?? 0;
}

/**
 * Leaves a version whose changes the space does not take to the next push, which reads the provider first when the state
 * names no ETag, and merges it against `mergeBase`. A state that holds another version than the one `read` by now, or is
 * gone, stays as it is; returns the rows changed. The ETag alone does not tell two versions apart: a merged push of a
 * series may have kept it.
 */
export async function leaveVersionToMerge(
  client: Queryable,
  read: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "etag" | "baseSnapshot">,
  mergeBase: Record<string, unknown>,
): Promise<number> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET etag = NULL, base_snapshot = $5::jsonb || ${KEPT_MARK}
      WHERE calendar_item_id = $1 AND remote_id = $2 AND etag IS NOT DISTINCT FROM $3
        AND base_snapshot - 'goneSince' = $4::jsonb`,
    [read.calendarItemId, read.remoteId, read.etag, JSON.stringify(read.baseSnapshot), JSON.stringify(mergeBase)],
  );
  return result.rowCount ?? 0;
}

/** The database's time, exact to the microsecond, for a comparison with what other transactions stored. */
export async function readDatabaseTime(client: Queryable): Promise<string> {
  const { rows } = await client.query<{ now: string }>("SELECT now()::text AS now");
  return requireSingleRow(rows, "now").now;
}

/**
 * Keeps what the member has for themselves on `day` with the state of its series, over what is kept of the day already
 * unless `onlyIfMissing`; `false` when the series has no state, which keeps nothing.
 */
export async function keepBoundSeriesDay(
  client: Queryable,
  series: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId">,
  day: string,
  { description, url, alertMinutes }: KeptDay,
  { onlyIfMissing }: { onlyIfMissing: boolean },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_remote_state
        SET kept_days = CASE WHEN $5 THEN jsonb_build_object($3::text, $4::jsonb) || kept_days
                             ELSE kept_days || jsonb_build_object($3::text, $4::jsonb) END
      WHERE calendar_item_id = $1 AND remote_id = $2`,
    [series.calendarItemId, series.remoteId, day, JSON.stringify({ description, url, alertMinutes }), onlyIfMissing],
  );
  return result.rowCount === 1;
}

/** Ends what `keepBoundSeriesDay` kept of the day; `false` when nothing was. */
export async function forgetBoundSeriesDay(
  client: Queryable,
  series: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId">,
  day: string,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE bound_event_remote_state SET kept_days = kept_days - $3::text
      WHERE calendar_item_id = $1 AND remote_id = $2 AND kept_days ? $3::text`,
    [series.calendarItemId, series.remoteId, day],
  );
  return result.rowCount === 1;
}

/**
 * Binds a remote event to a space Event; a state it has already, of that Event or another, is replaced, with its mark
 * of a held deletion. The days kept
 * with a state of the same Event stay as they are stored; those of another Event's state go with it.
 */
export async function insertBoundEventRemoteState(client: Queryable, input: BoundRemoteEvent): Promise<void> {
  await client.query(
    `INSERT INTO bound_event_remote_state AS s
       (calendar_item_id, remote_id, remote_href, etag, base_snapshot, space_tenant_id, space_event_id, kept_days,
        sync_nonce)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, decode($9, 'base64'))
     ON CONFLICT (tenant_id, calendar_item_id, remote_id) DO UPDATE SET
       kept_days = CASE WHEN s.space_tenant_id = EXCLUDED.space_tenant_id AND s.space_event_id = EXCLUDED.space_event_id
                        THEN s.kept_days ELSE EXCLUDED.kept_days END,
       remote_href = EXCLUDED.remote_href, etag = EXCLUDED.etag, base_snapshot = EXCLUDED.base_snapshot,
       space_tenant_id = EXCLUDED.space_tenant_id, space_event_id = EXCLUDED.space_event_id,
       sync_nonce = EXCLUDED.sync_nonce`,
    [
      input.calendarItemId,
      input.remoteId,
      input.href,
      input.etag,
      JSON.stringify({
        ...input.baseSnapshot,
        ...(input.goneSince === undefined ? {} : { goneSince: input.goneSince }),
      }),
      input.spaceTenantId,
      input.spaceEventId,
      JSON.stringify(input.keptDays ?? {}),
      input.nonce,
    ],
  );
}

/** Returns the rows deleted. */
export async function deleteBoundEventRemoteStates(
  client: Queryable,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<number> {
  if (remoteIds.length === 0) return 0;
  const result = await client.query(
    "DELETE FROM bound_event_remote_state WHERE calendar_item_id = $1 AND remote_id = ANY($2::text[])",
    [calendarItemId, remoteIds],
  );
  return result.rowCount ?? 0;
}

/** The state of a bound remote event and, for a series, those of its exceptions; returns the rows deleted. */
export async function deleteBoundEventRemoteStatesOfSeries(
  client: Queryable,
  calendarItemId: string,
  remoteId: string,
): Promise<number> {
  const result = await client.query(
    `DELETE FROM bound_event_remote_state
      WHERE calendar_item_id = $1 AND (remote_id = $2 OR base_snapshot->>'seriesRemoteId' = $2)`,
    [calendarItemId, remoteId],
  );
  return result.rowCount ?? 0;
}

/** Returns the rows deleted. */
export async function deleteBoundEventRemoteStatesOfCalendars(
  client: Queryable,
  calendarItemIds: readonly string[],
): Promise<number> {
  if (calendarItemIds.length === 0) return 0;
  const result = await client.query("DELETE FROM bound_event_remote_state WHERE calendar_item_id = ANY($1::uuid[])", [
    calendarItemIds,
  ]);
  return result.rowCount ?? 0;
}

export interface EventRemoteStateBinding {
  eventItemId: string;
  /** The space Event the remote event applies to from now on. */
  spaceEventId: string;
}

/**
 * Moves the remote state of each Event into `bound_event_remote_state`, pointing at its space Event, and returns how
 * many rows moved; a state that is gone moves nothing. An exception of a moved series that is still bound from the
 * series' earlier time in a space, because the pass that makes it a personal Event has not reached it, names this
 * tenant instead of a space from then on: the next pass takes it for a new exception of the series, never for one of
 * the Event it followed before.
 */
export async function bindEventRemoteStates(
  client: Queryable,
  spaceTenantId: string,
  bindings: readonly EventRemoteStateBinding[],
): Promise<number> {
  if (bindings.length === 0) return 0;
  const result = await client.query(
    `WITH moved AS (
       DELETE FROM event_remote_state e
        USING unnest($1::uuid[], $2::uuid[], $4::text[]) AS b(event_item_id, space_event_id, nonce)
        WHERE e.event_item_id = b.event_item_id
       RETURNING e.calendar_item_id, e.remote_id, e.remote_href, e.etag, e.base_snapshot, b.space_event_id, b.nonce
     ), left_behind AS (
       UPDATE bound_event_remote_state s SET space_tenant_id = s.tenant_id
         FROM moved
        WHERE s.calendar_item_id = moved.calendar_item_id AND s.base_snapshot->>'seriesRemoteId' = moved.remote_id
     )
     INSERT INTO bound_event_remote_state
       (calendar_item_id, remote_id, remote_href, etag, base_snapshot, space_tenant_id, space_event_id, sync_nonce)
     SELECT calendar_item_id, remote_id, remote_href, etag, base_snapshot, $3::uuid, space_event_id,
            decode(nonce, 'base64')
       FROM moved`,
    [
      bindings.map((b) => b.eventItemId),
      bindings.map((b) => b.spaceEventId),
      spaceTenantId,
      bindings.map(() => newSyncNonce()),
    ],
  );
  return result.rowCount ?? 0;
}

/** Deletes and returns the member's states that point at the space, which is ending. */
export async function takeBoundStatesOfSpace(client: Queryable, spaceTenantId: string): Promise<BoundRemoteEvent[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `DELETE FROM bound_event_remote_state WHERE space_tenant_id = $1 RETURNING ${BOUND_REMOTE_COLUMNS}`,
    [spaceTenantId],
  );
  return rows.map(boundRemoteOf);
}

/**
 * The reverse of `bindEventRemoteStates`: the personal Event `eventItemId` follows the remote event again, without the
 * marks its binding put on the snapshot. `false` when the Event or the remote event has a personal state already.
 */
export async function insertReturnedEventRemoteState(
  client: Queryable,
  eventItemId: string,
  state: BoundRemoteEvent,
): Promise<boolean> {
  const snapshot = Object.fromEntries(
    Object.entries(state.baseSnapshot).filter(([key]) => Object.hasOwn(baseSnapshotSchema.shape, key)),
  );
  const result = await client.query(
    `INSERT INTO event_remote_state (event_item_id, calendar_item_id, remote_id, remote_href, etag, base_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT DO NOTHING`,
    [eventItemId, state.calendarItemId, state.remoteId, state.href, state.etag, JSON.stringify(snapshot)],
  );
  return result.rowCount === 1;
}

/** Makes the next pass read the calendar in full, when the calendar is still tracked. */
export async function clearCursorOfTrackedCalendar(client: Queryable, calendarItemId: string): Promise<void> {
  await client.query("UPDATE calendar_remote_state SET sync_token = NULL, ctag = NULL WHERE calendar_item_id = $1", [
    calendarItemId,
  ]);
}

/** Returns the rows deleted. */
export async function deleteEventRemoteStatesOfCalendar(client: Queryable, calendarItemId: string): Promise<number> {
  const result = await client.query("DELETE FROM event_remote_state WHERE calendar_item_id = $1", [calendarItemId]);
  return result.rowCount ?? 0;
}

/** Live Events on the calendar's `events` edges, in id order, at most `limit`. */
export async function listLiveCalendarEventIds(
  client: Queryable,
  ids: CalendarSyncIds,
  calendarItemId: string,
  limit: number,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id
       FROM item_relations r
       JOIN items i ON i.id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
        AND i.database_id = $3 AND i.deleted_at IS NULL
      ORDER BY i.id LIMIT $4`,
    [ids.calendarEventsRelationDefinitionId, calendarItemId, ids.eventsDatabaseId, limit],
  );
  return rows.map((row) => row.id);
}

/** `null` when the Event's remote state row is gone. */
export async function getEventRemoteState(
  client: Queryable,
  eventItemId: string,
): Promise<(StoredRemoteEvent & { calendarItemId: string }) | null> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT e.event_item_id, e.calendar_item_id, e.remote_id, e.remote_href, e.etag, e.base_snapshot,
            (i.deleted_at IS NOT NULL) AS deleted
       FROM event_remote_state e JOIN items i ON i.tenant_id = e.tenant_id AND i.id = e.event_item_id
      WHERE e.event_item_id = $1`,
    [eventItemId],
  );
  if (rows[0] === undefined) return null;
  const row = eventRemoteRow.extend({ calendar_item_id: z.uuid() }).parse(rows[0]);
  return {
    eventItemId: row.event_item_id,
    calendarItemId: row.calendar_item_id,
    remoteId: row.remote_id,
    href: row.remote_href,
    etag: row.etag,
    baseSnapshot: row.base_snapshot,
    deleted: row.deleted,
  };
}

/**
 * The remote states of live series masters and single Events (an exception's state is not one) whose provider UID is
 * `icalUid`, in calendar and Event order.
 */
export async function listEventRemoteStatesByIcalUid(
  client: Queryable,
  icalUid: string,
): Promise<(StoredRemoteEvent & { calendarItemId: string })[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT e.event_item_id, e.calendar_item_id, e.remote_id, e.remote_href, e.etag, e.base_snapshot,
            false AS deleted
       FROM event_remote_state e JOIN items i ON i.tenant_id = e.tenant_id AND i.id = e.event_item_id
      WHERE e.base_snapshot->>'icalUid' = $1 AND e.base_snapshot->>'seriesRemoteId' IS NULL AND i.deleted_at IS NULL
      ORDER BY e.calendar_item_id, e.event_item_id`,
    [icalUid],
  );
  return rows.map((raw) => {
    const row = eventRemoteRow.extend({ calendar_item_id: z.uuid() }).parse(raw);
    return {
      eventItemId: row.event_item_id,
      calendarItemId: row.calendar_item_id,
      remoteId: row.remote_id,
      href: row.remote_href,
      etag: row.etag,
      baseSnapshot: row.base_snapshot,
      deleted: row.deleted,
    };
  });
}

/** The Event that holds `remoteId` in the calendar, if any. */
export async function findEventByRemoteId(
  client: Queryable,
  calendarItemId: string,
  remoteId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ event_item_id: string }>(
    "SELECT event_item_id FROM event_remote_state WHERE calendar_item_id = $1 AND remote_id = $2",
    [calendarItemId, remoteId],
  );
  return rows[0]?.event_item_id ?? null;
}

/** `null` for a calendar the sync does not track. */
export async function getCalendarRemoteState(
  client: Queryable,
  calendarItemId: string,
): Promise<{ remoteId: string; remoteUrl: string | null } | null> {
  const { rows } = await client.query<{ remote_id: string; remote_url: string | null }>(
    "SELECT remote_id, remote_url FROM calendar_remote_state WHERE calendar_item_id = $1",
    [calendarItemId],
  );
  const row = rows[0];
  return row === undefined ? null : { remoteId: row.remote_id, remoteUrl: row.remote_url };
}

/** The account (Mailboxes item) of an account calendar, through its `account` edge. */
export async function getAccountOfCalendar(
  client: Queryable,
  ids: CalendarSyncIds,
  calendarItemId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END AS id
       FROM item_relations r
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
      ORDER BY 1 LIMIT 1`,
    [ids.accountRelationDefinitionId, calendarItemId],
  );
  return rows[0]?.id ?? null;
}

/** An Event's live account calendar, its `readOnly` flag and whether the sync tracks it; `null` for any other. */
export async function getEventAccountCalendar(
  client: Queryable,
  ids: CalendarSyncIds,
  eventItemId: string,
): Promise<{ calendarItemId: string; readOnly: boolean; tracked: boolean } | null> {
  const { rows } = await client.query<{ id: string; read_only: boolean; tracked: boolean }>(
    `SELECT c.id, c.properties->'readOnly' = 'true'::jsonb AS read_only, s.calendar_item_id IS NOT NULL AS tracked
       FROM item_relations r
       JOIN items c ON c.id = CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END
       LEFT JOIN calendar_remote_state s ON s.tenant_id = c.tenant_id AND s.calendar_item_id = c.id
      WHERE r.relation_definition_id = $1 AND (r.item_a = $2 OR r.item_b = $2)
        AND c.database_id = $3 AND c.deleted_at IS NULL AND c.properties->>'kind' = 'account'
      ORDER BY c.id LIMIT 1`,
    [ids.calendarEventsRelationDefinitionId, eventItemId, ids.calendarsDatabaseId],
  );
  const row = rows[0];
  return row === undefined ? null : { calendarItemId: row.id, readOnly: row.read_only, tracked: row.tracked };
}
