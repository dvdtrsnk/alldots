// One calendar sync pass of an internet account: read the account and its tracked calendars, decrypt the credential,
// fetch through the adapter of its sync mode with no transaction open, then apply in bounded transactions.
import { randomInt, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { getDecryptedCredential } from "../../credentials/externalCredentialsStore.js";
import { getMailServerSettings, recordResolvedCalDavUrl } from "../../mail/mailServerSettingsStore.js";
import { requireSingleRow, withSavepoint, withTransaction } from "../../db/pool.js";
import { isLockNotAvailable } from "../../db/tenantAdvisoryGuard.js";
import { NotFoundError, ConflictError } from "../../errors.js";
import type { CustomRouteResult, RouteParams } from "../../customRoute.js";
import type { SyncMode } from "../../mail/mailAccountSyncStateStore.js";
import { areCalendarsEnabled } from "../../mail/mailboxServiceHooks.js";
import { MailReauthorizationRequiredError } from "../../mail/providerTypes.js";
import { raiseProblem } from "../../semp/sempProblemsStore.js";
import { calendarProblemKey } from "../../semp/sourceProblemKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { forEachActiveTenant } from "../../tenancy/forEachActiveTenant.js";
import { assertValidTimezone } from "../../timezone.js";
import { logger } from "../logger.js";
import { parseRecurrenceRule, recurrenceDatesInZone } from "../recurrenceExpansion.js";
import { dayOfStart } from "../syncedEventFields.js";
import {
  CalendarSyncConsentRequiredError,
  CalendarSyncProviderError,
  CalendarSyncReauthorizationRequiredError,
  remoteAddressKey,
  type CalendarChanges,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type CalendarSyncWindow,
  type RemoteCalendar,
  type RemoteEvent,
  type RemoteEventFields,
  type RemoteEventRef,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import {
  findSpaceEventsByUid,
  matchFor,
  pairableEvents,
  replacedMaster,
  spaceEventKey,
  uidOf,
} from "./boundEventPairing.js";
import { readOpenSyncRecords } from "./boundEventOpenRecords.js";
import { isLeftBehind, seriesRemoteIdOf } from "./boundEventSync.js";
import { CalendarAccountSyncBusyError, lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import { parseCalendarChanges, parseRemoteCalendars, parseRemoteEvent } from "./calendarSyncSchemas.js";
import { applyCalendarSync, trackedCalendarsSnapshot, type CalendarSyncApplyResult } from "./calendarSyncApply.js";
import { syncWindow, withoutSeries, type FetchedCalendar, type OpenSyncRecord } from "./calendarSyncPass.js";
import { readCalendarSyncMode, recordPassRead } from "./heldDeletions.js";
import { listHeldDeletions } from "./heldDeletionStore.js";
import { accountOwnAddresses, invitationOf } from "./syncedInvitations.js";
import { mergedEtagOf, snapshotFields, withStoredDetails } from "./remoteEventPatch.js";
import {
  getCalendarSyncPassClaim,
  listBoundEventRemoteStates,
  listCalendarAccountsDueForSync,
  listEventRemoteRefs,
  listEventRemoteStates,
  listEventRemoteStatesByRemoteIds,
  listSyncedAccountCalendars,
  recordCalendarSyncFailure,
  readDatabaseTime,
  recordManualCalendarSyncRequest,
  resolveCalendarSyncIds,
  type BoundRemoteEvent,
  type CalendarSyncFailureStatus,
  type CalendarSyncIds,
  type ManualCalendarSyncSchedule,
} from "./calendarSyncStore.js";

export { enqueueCalendarAccountSync, calendarAccountSyncJobKey } from "./calendarAccountSyncEnqueue.js";

/** The deadline of every adapter call of one pass together. */
const CALENDAR_SYNC_PASS_TIMEOUT_MS = 5 * 60_000;
/** How long each apply step and the failure record wait for the account's guard before the pass is skipped. */
const CALENDAR_SYNC_GUARD_WAIT_MS = 5_000;
/** A pass that ended `ok` this long ago is due again; the sweep runs every five minutes. */
const CALENDAR_SYNC_DUE_AFTER_SECONDS = 4 * 60;
/**
 * The stored Events of one calendar a pass reads one by one: those a full fetch did not list, and as many again whose
 * deletion is held.
 */
const MAX_UNLISTED_EVENT_READS = 100;
/** Manual sync requests of one account closer together than this queue one pass. */
export const MANUAL_CALENDAR_SYNC_DEBOUNCE_SECONDS = 15;

const payloadSchema = z.strictObject({ accountItemId: z.uuid() });

export interface FailureRecord {
  status: CalendarSyncFailureStatus;
  code: string;
}

/** The stored status and code of a failed pass; the code is a fixed identifier, never provider text. */
export function failureRecordOf(error: unknown, signal: AbortSignal): FailureRecord {
  if (error instanceof CalendarSyncReauthorizationRequiredError || error instanceof MailReauthorizationRequiredError) {
    return { status: "needsReauthorization", code: "reauthorizationRequired" };
  }
  if (error instanceof CalendarSyncConsentRequiredError) return { status: "needsConsent", code: "consentRequired" };
  if (error instanceof CalendarSyncProviderError) return { status: "error", code: error.code };
  if (signal.aborted) return { status: "error", code: "timeout" };
  return { status: "error", code: "unexpected" };
}

export interface CalendarAccountSyncOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's per-attempt job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  passTimeoutMs?: number;
  /** Event operations per apply batch. */
  batchEvents?: number;
  /** Called after each committed apply batch; tests end a pass between batches through it. */
  afterBatch?: (batch: number) => Promise<void> | void;
}

/**
 * `null` when the pass did nothing more: the account is gone, trashed or has Calendars off, its grant lacks calendar
 * access, or another apply step held the account's guard. Otherwise the apply's result, whose `added`, `changed` and
 * `cancelled` lists are where notifications of synced Events hook in.
 *
 * A failure is recorded under the account's guard in its own transaction (status, failure streak, the account's
 * Semp problem `calendarSyncError`). A failed fetch leaves the calendars and Events as they were; a failure between
 * apply batches keeps the committed batches, the old cursors and the pass's claim, so the next pass compares with no
 * stored ETag and applies the rest. A provider or unexpected failure is rethrown so the queue retries it; a refused
 * credential or a missing grant is not, since only the user can change it.
 */
export async function handleCalendarAccountSyncTask(
  pool: Pool,
  payload: unknown,
  options: CalendarAccountSyncOptions = {},
): Promise<CalendarSyncApplyResult | null> {
  const { accountItemId } = payloadSchema.parse(payload);
  const adapters = options.adapters ?? CALENDAR_SYNC_ADAPTERS;
  const prologue = await withTransaction(pool, async (client) => {
    const ids = await resolveCalendarSyncIds(client);
    if (ids === null) return null;
    const account = await readCalendarSyncAccount(client, ids, accountItemId);
    if (account === null) return null;
    const tracked = await listSyncedAccountCalendars(client, ids, accountItemId);
    const readSince = await readDatabaseTime(client);
    const known = await listEventRemoteRefs(
      client,
      tracked.map((calendar) => calendar.calendarItemId),
    );
    return {
      readSince,
      ids,
      account,
      syncMode: account.syncMode,
      tracked,
      known,
      // Read after the refs: a pass that stored one of them claimed the account before it did.
      isLastPassUnfinished: (await getCalendarSyncPassClaim(client, accountItemId)) !== null,
      window: syncWindow(account.tenantTimeZone, new Date()),
    };
  });
  if (prologue === null) {
    logger.info({ accountItemId }, "Calendar sync skipped: the account has Calendars off, is gone or lacks consent");
    return null;
  }

  const signal = AbortSignal.timeout(options.passTimeoutMs ?? CALENDAR_SYNC_PASS_TIMEOUT_MS);
  try {
    const adapter = await openCalendarSyncAdapter(pool, prologue.account, adapters);
    const cursors = new Map(prologue.tracked.map((calendar) => [calendar.remoteId, calendar]));
    const fetched: FetchedCalendar[] = [];
    const calendars = parseRemoteCalendars(await adapter.listCalendars(signal));
    const delegatedServerUrl = adapter.delegatedServerUrl?.() ?? null;
    if (delegatedServerUrl !== null) {
      // Stored before the Events, whose addresses are on that server: every later pass and push starts there.
      await withTransaction(pool, (client) => recordResolvedCalDavUrl(client, accountItemId, delegatedServerUrl));
    }
    const openRecords = await readOpenSyncRecords(
      pool,
      prologue.tracked.map((calendar) => calendar.calendarItemId),
    );
    for (const calendar of calendars) {
      const stored = cursors.get(calendar.remoteId);
      const cursor = stored ? { syncToken: stored.syncToken, ctag: stored.ctag } : null;
      const known = stored ? (prologue.known.get(stored.calendarItemId) ?? []) : [];
      // A pass stores a CalDAV series with the ETag of its whole resource before the changed days, so after one that did
      // not store everything an ETag does not say that the days were read.
      const compared = prologue.isLastPassUnfinished ? known.map((ref) => ({ ...ref, etag: null })) : known;
      const read = parseCalendarChanges(
        await adapter.fetchChanges(calendar, cursor, { window: prologue.window, signal, known: compared }),
      );
      const answer = prologue.isLastPassUnfinished ? withoutStoredVersions(read, known) : read;
      if (stored === undefined) {
        fetched.push({ calendar, changes: answer, refetch: false });
        continue;
      }
      const changes = await withLeftBehindDeletions(pool, stored.calendarItemId, answer);
      const fetch: CalendarFetch = {
        pool,
        adapter,
        accountItemId,
        ids: prologue.ids,
        calendarItemId: stored.calendarItemId,
        calendar,
        changes,
        known,
        window: prologue.window,
        tenantTimeZone: prologue.account.tenantTimeZone,
        signal,
      };
      const held = await resolveHeldDeletions(fetch, prologue.readSince);
      const resolved = held.changes.full
        ? await resolveUnlistedEvents({ ...fetch, changes: held.changes }, held.seriesIds)
        : { calendar, changes: held.changes, refetch: false };
      const taken = await withOpenEvents({ ...fetch, changes: resolved.changes }, openRecords, held.seriesIds);
      fetched.push({
        ...resolved,
        changes: taken,
        exceptionSeries: await readExceptionSeries(fetch, taken),
        knownIds: new Set(known.map((ref) => ref.remoteId)),
      });
    }
    const result = await applyCalendarSync(pool, {
      accountItemId,
      ids: prologue.ids,
      tracked: trackedCalendarsSnapshot(prologue.tracked),
      readSince: prologue.readSince,
      fetched,
      openRecords,
      guardWaitMs: CALENDAR_SYNC_GUARD_WAIT_MS,
      ...(options.batchEvents === undefined ? {} : { batchEvents: options.batchEvents }),
      ...(options.afterBatch === undefined ? {} : { afterBatch: options.afterBatch }),
    });
    logger.info(
      {
        accountItemId,
        outcome: result.kind,
        ...(result.kind === "applied"
          ? {
              added: result.added.length,
              changed: result.changed.length,
              cancelled: result.cancelled.length,
              skippedEvents: result.skippedEvents,
            }
          : {}),
      },
      "Calendar sync pass finished",
    );
    return result;
  } catch (error) {
    // The running apply, a switch or a removal decides the account's state; this pass has nothing to record.
    if (error instanceof CalendarAccountSyncBusyError) {
      logger.info({ accountItemId }, "Calendar sync skipped: another pass or a switch holds the account");
      return null;
    }
    const failure = failureRecordOf(error, signal);
    // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
    logger.error(
      {
        accountItemId,
        syncMode: prologue.syncMode,
        errorName: error instanceof Error ? error.name : typeof error,
        ...failure,
      },
      "Calendar sync failed",
    );
    try {
      await recordCalendarAccountFailure(pool, accountItemId, failure, options.jobId ?? randomUUID(), {
        readSince: prologue.readSince,
      });
    } catch (recordError) {
      // The pass's own failure is what the caller must see.
      logger.error(
        { accountItemId, errorName: recordError instanceof Error ? recordError.name : typeof recordError },
        "Calendar sync could not record its failure",
      );
    }
    if (failure.status === "error") throw error;
    return null;
  }
}

interface CalendarFetch {
  pool: Pool;
  adapter: CalendarSyncAdapter;
  accountItemId: string;
  ids: CalendarSyncIds;
  calendarItemId: string;
  calendar: RemoteCalendar;
  changes: CalendarChanges;
  /** The calendar's stored Events the fetch was made against: one stored since, by a push, is not asked for. */
  known: readonly RemoteEventRef[];
  window: CalendarSyncWindow;
  tenantTimeZone: string;
  signal: AbortSignal;
}

/**
 * What a server compared by ETags answered to refs without them, without the versions that are stored already: one could
 * undo here what was changed and sent since it was read.
 */
function withoutStoredVersions(changes: CalendarChanges, known: readonly RemoteEventRef[]): CalendarChanges {
  if (changes.full || changes.nextSyncState.syncToken !== null) return changes;
  const stored = new Map(known.map((ref) => [ref.remoteId, ref]));
  const addressOf = (href: string | null) => (href === null ? null : remoteAddressKey(href));
  const isStored = ({ remoteId, href, etag }: RemoteEvent) => {
    const ref = stored.get(remoteId);
    return ref !== undefined && etag !== null && ref.etag === etag && addressOf(ref.href) === addressOf(href);
  };
  return { ...changes, upserts: changes.upserts.filter((event) => !isStored(event)) };
}

/** The changes with the deletions an earlier pass left to be applied (`isLeftBehind`), which the provider told once. */
async function withLeftBehindDeletions(
  pool: Pool,
  calendarItemId: string,
  changes: CalendarChanges,
): Promise<CalendarChanges> {
  const states = await withTransaction(pool, (client) => listBoundEventRemoteStates(client, [calendarItemId]));
  const left = states.filter(isLeftBehind).map((state) => state.remoteId);
  return left.length === 0 ? changes : { ...changes, deletions: [...new Set([...changes.deletions, ...left])] };
}

/**
 * Takes up the deletions of the calendar that are held, which the provider told once: asks it for each event that the
 * fetch neither lists nor deletes, with no transaction open. One it has joins the `upserts`, one it has no more the
 * `deletions`. One that was not read stays held: it was marked after the pass began, so that what the pass read may be
 * older, its read failed, or there are more than `MAX_UNLISTED_EVENT_READS`. The changes then leave out what the fetch
 * told of it and its exceptions. Failures are those of `resolveUnlistedEvents`. `seriesIds` are the remote ids of all of
 * them, whatever became of each.
 */
async function resolveHeldDeletions(
  { pool, adapter, accountItemId, calendarItemId, calendar, changes, window, signal }: CalendarFetch,
  readSince: string,
): Promise<{ changes: CalendarChanges; seriesIds: ReadonlySet<string> }> {
  const { marked, states } = await withTransaction(pool, async (client) => ({
    marked: await listHeldDeletions(client, calendarItemId, readSince),
    states: await listBoundEventRemoteStates(client, [calendarItemId]),
  }));
  const seriesIds = new Set(marked.map(({ remoteId }) => remoteId));
  if (marked.length === 0) return { changes, seriesIds };
  const listed = new Set(changes.upserts.map((event) => event.remoteId));
  const deleted = new Set(changes.deletions);
  const held = new Set<string>();
  const answered: RemoteEvent[] = [];
  const gone: string[] = [];
  let reads = 0;
  for (const { remoteId, isOlder } of marked) {
    const state = states.find((row) => row.remoteId === remoteId);
    if (state === undefined) continue;
    const { href, etag } = state;
    if (listed.has(remoteId) || deleted.has(remoteId)) continue;
    if (!isOlder || reads === MAX_UNLISTED_EVENT_READS) {
      held.add(remoteId);
      continue;
    }
    reads += 1;
    try {
      const remote = await adapter.getEvent(calendar, { remoteId, href, etag }, { window, signal });
      if (remote === null) gone.push(remoteId);
      else {
        const answer = parseRemoteEvent(remote);
        answered.push({ ...answer, etag: mergedEtagOf(answer, state, answer.etag) });
      }
    } catch (error) {
      const { status, code } = failureRecordOf(error, signal);
      if (status !== "error" || code === "rateLimited" || signal.aborted) throw error;
      held.add(remoteId);
      logger.warn(
        { accountItemId, calendarItemId, eventItemId: state.spaceEventId, code },
        "Calendar sync could not read an Event whose deletion is held and leaves it as it is",
      );
    }
  }
  if (gone.length > 0) await requireListedCalendar(adapter, calendar, signal);
  const taken = {
    ...changes,
    upserts: [...changes.upserts, ...answered],
    deletions: [...changes.deletions, ...gone],
  };
  return { changes: withoutSeries(taken, held, states), seriesIds };
}

/**
 * The changes with the provider's version of each event whose version in the space no state names (`openRecords`) and that
 * the fetch does not tell of, read with no transaction open: that is what such a version is compared with. An exception
 * that is gone is a deletion only while its series is there, else the series is one. An event that was not read is left
 * for the next pass: its read failed, or there are more than `MAX_UNLISTED_EVENT_READS`. Failures are those of
 * `resolveUnlistedEvents`. The events of `heldSeriesIds` are left out (`resolveHeldDeletions`).
 */
async function withOpenEvents(
  { pool, adapter, accountItemId, calendarItemId, calendar, changes, window, signal }: CalendarFetch,
  openRecords: ReadonlyMap<string, OpenSyncRecord>,
  heldSeriesIds: ReadonlySet<string>,
): Promise<CalendarChanges> {
  if (openRecords.size === 0) return changes;
  const states = await withTransaction(pool, (client) => listBoundEventRemoteStates(client, [calendarItemId]));
  const answered = new Map<string, RemoteEvent>();
  const listed = new Set(changes.upserts.map((event) => event.remoteId));
  const deleted = new Set(changes.deletions.filter((remoteId) => !listed.has(remoteId)));
  const gone = new Set<string>();
  const unread = new Set<string>();
  let reads = 0;
  const read = async (state: BoundRemoteEvent): Promise<void> => {
    const { remoteId, href, etag } = state;
    if ([listed, deleted, answered, gone, unread].some((known) => known.has(remoteId))) return;
    if (reads === MAX_UNLISTED_EVENT_READS) {
      unread.add(remoteId);
      return;
    }
    reads += 1;
    try {
      const remote = await adapter.getEvent(calendar, { remoteId, href, etag }, { window, signal });
      if (remote === null) {
        gone.add(remoteId);
        return;
      }
      const answer = parseRemoteEvent(remote);
      answered.set(remoteId, { ...answer, etag: mergedEtagOf(answer, state, answer.etag) });
    } catch (error) {
      const { status, code } = failureRecordOf(error, signal);
      if (status !== "error" || code === "rateLimited" || signal.aborted) throw error;
      unread.add(remoteId);
      logger.warn(
        { accountItemId, calendarItemId, eventItemId: state.spaceEventId, code },
        "Calendar sync could not read an Event that a stopped pass had applied and leaves it as it is",
      );
    }
  };
  for (const state of states) {
    const seriesRemoteId = seriesRemoteIdOf(state);
    if (openRecords.get(state.nonce)?.isLive !== true || heldSeriesIds.has(seriesRemoteId ?? state.remoteId)) continue;
    if (seriesRemoteId !== null && deleted.has(seriesRemoteId)) continue;
    await read(state);
    if (seriesRemoteId === null || !gone.has(state.remoteId)) continue;
    const series = states.find((row) => row.remoteId === seriesRemoteId);
    if (series !== undefined) await read(series);
    if (!listed.has(seriesRemoteId) && !answered.has(seriesRemoteId)) gone.delete(state.remoteId);
  }
  if (gone.size > 0) await requireListedCalendar(adapter, calendar, signal);
  return {
    ...changes,
    upserts: [...changes.upserts, ...answered.values()],
    deletions: [...changes.deletions, ...gone],
  };
}

/** A stored Event the fetch did not list; `eventItemId` is the personal Event or the space Event it applies to. */
interface UnlistedEvent {
  ref: RemoteEventRef;
  /** The remote id of its series, for an exception. */
  seriesRemoteId: string | null;
  eventItemId: string;
}

/**
 * Asks the provider for the stored Events of the window that a full fetch did not list, at most
 * `MAX_UNLISTED_EVENT_READS` picked at random, with no transaction open. An Event the provider answers joins the
 * fetch's `upserts`, with its former ETag when the answer leaves out overrides (`mergedEtagOf`), one it no longer has its
 * `deletions`; one it failed to answer stays as it is. A refused sign-in or grant, a rate limit and the pass's deadline
 * are thrown, and so is a calendar the account lost since it was listed, whose every Event a provider answers as gone.
 *
 * An exception is read after its unlisted series and is left when that read failed: it is answered as gone also when its
 * series moved to another calendar of the member, which cancels none of its exceptions.
 *
 * `refetch` has the next pass fetch the calendar in full again: when Events were left and one of those read was gone,
 * since more of them may be, and when the provider was unavailable for a read, since no later change names that Event.
 * A read that failed for another reason, such as an Event the adapter cannot read, is repeated only after the next full
 * fetch: it would fail again in every pass.
 *
 * The events of `heldSeriesIds` are left out (`resolveHeldDeletions`).
 */
async function resolveUnlistedEvents(
  fetch: CalendarFetch,
  heldSeriesIds: ReadonlySet<string>,
): Promise<FetchedCalendar> {
  const { adapter, accountItemId, calendarItemId, calendar, changes, window, signal } = fetch;
  const unlisted = (await listUnlistedEvents(fetch)).filter(
    ({ ref, seriesRemoteId }) => !heldSeriesIds.has(seriesRemoteId ?? ref.remoteId),
  );
  const picked: UnlistedEvent[] = [];
  while (picked.length < MAX_UNLISTED_EVENT_READS && unlisted.length > 0) {
    const index = randomInt(unlisted.length);
    const seriesRemoteId = unlisted[index]?.seriesRemoteId ?? null;
    const seriesIndex = unlisted.findIndex((event) => event.ref.remoteId === seriesRemoteId);
    picked.push(...unlisted.splice(seriesIndex === -1 ? index : seriesIndex, 1));
  }
  const failed = new Set<string>();
  const answered: RemoteEvent[] = [];
  const deletions: string[] = [];
  let someLeft = unlisted.length > 0;
  let providerFailed = false;
  for (const event of picked) {
    if (event.seriesRemoteId !== null && failed.has(event.seriesRemoteId)) {
      someLeft = true;
      continue;
    }
    try {
      const remote = await adapter.getEvent(calendar, event.ref, { window, signal });
      if (remote === null) deletions.push(event.ref.remoteId);
      else {
        const answer = parseRemoteEvent(remote);
        answered.push({ ...answer, etag: mergedEtagOf(answer, event.ref, answer.etag) });
      }
    } catch (error) {
      const { status, code } = failureRecordOf(error, signal);
      if (status !== "error" || code === "rateLimited" || signal.aborted) throw error;
      failed.add(event.ref.remoteId);
      if (code === "providerUnavailable" || code === "timeout") providerFailed = true;
      logger.warn(
        { accountItemId, calendarItemId, eventItemId: event.eventItemId, code },
        "Calendar sync could not read an Event a full fetch did not list and leaves it as it is",
      );
    }
  }
  if (deletions.length > 0) await requireListedCalendar(adapter, calendar, signal);
  return {
    calendar,
    changes: {
      ...changes,
      upserts: [...changes.upserts, ...answered],
      deletions: [...changes.deletions, ...deletions],
    },
    refetch: providerFailed || (someLeft && deletions.length > 0),
  };
}

/**
 * `FetchedCalendar.exceptionSeries`: a fetch need not list the series of a deleted exception, and tells of a listed one
 * only which days of the window it leaves out. So for an exception of an unlisted series, or one with a day outside the
 * window (`exceptionDaysOf`), the provider is asked for the series around its days, once a series. The exceptions of a
 * bound series whose binding a new one takes over (`replacedMaster`) are asked for in the new one.
 * A failure is thrown, as the deletion would not be told again, except for a series that cannot be read.
 */
async function readExceptionSeries(
  { pool, adapter, accountItemId, ids, calendarItemId, calendar, known, window, signal }: CalendarFetch,
  { upserts, deletions }: CalendarChanges,
): Promise<Map<string, RemoteEventFields | null>> {
  const found = new Map<string, RemoteEventFields | null>();
  const listed = new Set(upserts.map((event) => event.remoteId));
  const deleted = new Set(deletions.filter((remoteId) => !listed.has(remoteId)));
  if (deleted.size === 0) return found;
  const { personal, bound, userId, ownAddresses } = await withTransaction(pool, async (client) => {
    const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
    return {
      personal: await listEventRemoteStates(client, calendarItemId),
      bound: await listBoundEventRemoteStates(client, [calendarItemId]),
      userId: await getTenantUserId(client),
      ownAddresses: new Set(await accountOwnAddresses(client, accountItemId, account?.properties ?? {})),
    };
  });
  const stored = new Map<string, StoredSeries>([...personal, ...bound].map((state) => [state.remoteId, state]));
  const masters = new Map(bound.filter((row) => seriesRemoteIdOf(row) === null).map((row) => [row.remoteId, row]));
  const deletedMasters = [...deleted].flatMap((remoteId) => masters.get(remoteId) ?? []);
  const seriesIds = new Set(bound.map(seriesRemoteIdOf));
  const replacing = new Map<string, string>();
  if (userId !== null && deletedMasters.some((row) => seriesIds.has(row.remoteId))) {
    const added = pairableEvents(null, upserts, new Set(known.map((ref) => ref.remoteId)));
    const uids = new Set(added.flatMap(({ event }) => uidOf(event) ?? []));
    const matches = await findSpaceEventsByUid(
      pool,
      userId,
      [...uids].map((uid) => ({ uid, recurrenceIds: [] })),
      deletedMasters.map((row) => ({ calendarItemId, spaceId: row.spaceTenantId, eventId: row.spaceEventId })),
    );
    const given = new Set<string>();
    for (const { event } of added) {
      const uid = uidOf(event);
      const isWritable = !calendar.readOnly && invitationOf(event, ownAddresses) === null;
      const match = matchFor(matches.get(uid ?? ""), { calendarItemId, isWritable }, given);
      if (match !== undefined && isWritable) given.add(spaceEventKey(match));
      const replaced = replacedMaster(
        deletedMasters.filter((row) => !replacing.has(row.remoteId)),
        uid,
        match,
      );
      if (replaced === undefined) continue;
      replacing.set(replaced.remoteId, event.remoteId);
      const { remoteId, href, etag } = event;
      stored.set(remoteId, { remoteId, href, etag, baseSnapshot: replaced.baseSnapshot });
    }
  }
  const exceptionsOf = new Map<string, { remoteId: string; days: string[] }[]>();
  for (const { remoteId, baseSnapshot } of [...personal, ...bound]) {
    const formerId = seriesRemoteIdOf({ baseSnapshot });
    const days = exceptionDaysOf(snapshotFields(baseSnapshot));
    if (formerId === null || days.length === 0) continue;
    const seriesRemoteId = replacing.get(formerId) ?? formerId;
    if (deleted.has(seriesRemoteId) || (seriesRemoteId === formerId && !deleted.has(remoteId))) continue;
    if (listed.has(seriesRemoteId) && days.every((day) => day >= window.start && day <= window.end)) continue;
    exceptionsOf.set(seriesRemoteId, [...(exceptionsOf.get(seriesRemoteId) ?? []), { remoteId, days }]);
  }
  for (const [seriesRemoteId, exceptions] of exceptionsOf) {
    const series = stored.get(seriesRemoteId);
    if (series === undefined) continue;
    const read = await readSeriesOnDays(
      adapter,
      { calendarItemId, account: { accountItemId }, remote: calendar },
      series,
      exceptions.flatMap(({ days }) => days),
      signal,
    );
    for (const { remoteId } of exceptions) found.set(remoteId, typeof read === "string" ? null : read);
  }
  return found;
}

/**
 * The days a read of its series has to cover to tell what became of an exception with these fields: its original one,
 * and the one it was moved to, by which Google filters a cancelled instance. None for an Event that is no exception.
 */
export function exceptionDaysOf({ recurrenceId, date }: Record<string, unknown>): string[] {
  if (typeof recurrenceId !== "string") return [];
  return [dayOfStart(recurrenceId), ...(typeof date === "string" ? [date] : [])];
}

/**
 * The series as the provider has it, its `exceptionDates` those from the first to the last of `days`; `gone` when the
 * provider has none, `unreadable` when the adapter cannot read the one it has. What it hides is that of the stored
 * version.
 */
export async function readSeriesOnDays(
  adapter: CalendarSyncAdapter,
  { calendarItemId, account, remote }: SeriesCalendar,
  { remoteId, href, etag, baseSnapshot }: StoredSeries,
  days: readonly string[],
  signal: AbortSignal,
): Promise<RemoteEventFields | "gone" | "unreadable"> {
  const sorted = [...days].sort();
  const [start = ""] = sorted;
  try {
    const ref = { remoteId, href, etag };
    const series = await adapter.getEvent(remote, ref, { window: { start, end: sorted.at(-1) ?? start }, signal });
    return series === null ? "gone" : withStoredDetails(parseRemoteEvent(series), baseSnapshot).fields;
  } catch (error) {
    const { status, code } = failureRecordOf(error, signal);
    if (status !== "error" || code !== "invalidResponse") throw error;
    const { accountItemId } = account;
    logger.warn({ accountItemId, calendarItemId, code }, "Calendar sync could not read the series of an exception");
    return "unreadable";
  }
}

/** A series to read, with the version of it the sync stored last. */
interface StoredSeries extends RemoteEventRef {
  baseSnapshot: Record<string, unknown>;
}

/** The calendar `readSeriesOnDays` reads a series in. */
interface SeriesCalendar {
  calendarItemId: string;
  account: { accountItemId: string };
  remote: RemoteCalendar;
}

/**
 * Throws the provider error `providerUnavailable` when the account does not list the calendar now. A provider answers a
 * calendar the account lost as if each of its Events were gone, so a missing Event is a deletion only after this.
 */
export async function requireListedCalendar(
  adapter: CalendarSyncAdapter,
  calendar: RemoteCalendar,
  signal: AbortSignal,
): Promise<void> {
  const listed = parseRemoteCalendars(await adapter.listCalendars(signal));
  if (!listed.some(({ remoteId }) => remoteId === calendar.remoteId)) {
    throw new CalendarSyncProviderError("providerUnavailable", "The account no longer lists the calendar");
  }
}

/** The Events of `known` still stored that lie in the window and that the fetch did not list. */
async function listUnlistedEvents(fetch: CalendarFetch): Promise<UnlistedEvent[]> {
  const { pool, calendarItemId, changes, known, window, tenantTimeZone } = fetch;
  const listed = new Set(changes.upserts.map((event) => event.remoteId));
  const remoteIds = known.map((ref) => ref.remoteId).filter((remoteId) => !listed.has(remoteId));
  if (remoteIds.length === 0) return [];
  const { personal, bound } = await withTransaction(pool, async (client) => ({
    personal: await listEventRemoteStatesByRemoteIds(client, calendarItemId, remoteIds),
    bound: await listBoundEventRemoteStates(client, [calendarItemId], remoteIds),
  }));
  return [
    ...[...personal.values()].map((state) => ({ state, eventItemId: state.eventItemId })),
    ...bound.map((state) => ({ state, eventItemId: state.spaceEventId })),
  ]
    .filter(({ state }) => withinWindow(state.baseSnapshot, window, tenantTimeZone))
    .map(({ state, eventItemId }) => ({
      ref: { remoteId: state.remoteId, href: state.href, etag: state.etag },
      seriesRemoteId: seriesRemoteIdOf(state),
      eventItemId,
    }));
}

/**
 * Whether a full fetch of `window` should have listed the stored Event: a series when its rule has a day there (or is
 * outside the subset the expansion reads), any other Event when its days overlap the window.
 */
function withinWindow(
  baseSnapshot: Record<string, unknown>,
  window: CalendarSyncWindow,
  tenantTimeZone: string,
): boolean {
  const { date, endDate, timeFrom, timeZone, recurrenceRule } = snapshotFields(baseSnapshot);
  if (typeof date !== "string") return true;
  if (typeof recurrenceRule === "string") {
    const rule = parseRecurrenceRule(recurrenceRule);
    if (rule === null) return true;
    const allDay = typeof timeFrom !== "string";
    const zone = typeof timeZone === "string" ? timeZone : tenantTimeZone;
    const start = { date, time: allDay ? "00:00" : timeFrom };
    return recurrenceDatesInZone(rule, start, allDay, zone, { from: window.start, to: window.end }).length > 0;
  }
  return date <= window.end && (typeof endDate === "string" ? endDate : date) >= window.start;
}

/** What opening an account's calendar adapter needs, read in a tenant transaction. */
export interface CalendarSyncAccountContext {
  accountItemId: string;
  provider: string | null;
  syncMode: SyncMode;
  primaryAddress: string | null;
  serverSettings: { username: string; caldavUrl: string | null } | null;
  tenantTimeZone: string;
}

/** `null` when the account is gone, trashed, has Calendars off, or its OAuth grant lacks the calendar scope. */
export async function readCalendarSyncAccount(
  client: PoolClient,
  ids: CalendarSyncIds,
  accountItemId: string,
): Promise<CalendarSyncAccountContext | null> {
  const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return null;
  const provider = typeof account.properties.provider === "string" ? account.properties.provider : null;
  const syncMode = await readCalendarSyncMode(client, accountItemId, provider);
  if (syncMode === null) return null;
  const zone = await getSystemTimezone(client);
  assertValidTimezone(zone);
  const addresses = typeof account.properties.addresses === "string" ? account.properties.addresses : "";
  const serverSettings = await getMailServerSettings(client, accountItemId);
  return {
    accountItemId,
    provider,
    syncMode,
    primaryAddress:
      addresses
        .split(/[\n,\r]+/)
        .map((value) => value.trim())
        .find(Boolean) ?? null,
    serverSettings: serverSettings && { username: serverSettings.username, caldavUrl: serverSettings.caldavUrl },
    tenantTimeZone: zone,
  };
}

/**
 * Decrypts the account's credential (`calendar_sync` in `credential_access_log`) and builds the adapter of its sync
 * mode; call it with no transaction open. No stored credential is `CalendarSyncReauthorizationRequiredError`.
 */
export async function openCalendarSyncAdapter(
  pool: Pool,
  account: CalendarSyncAccountContext,
  adapters: CalendarSyncAdapterRegistry,
): Promise<CalendarSyncAdapter> {
  const factory = adapters[account.syncMode];
  if (factory === undefined) throw new Error(`No calendar adapter configured for sync mode ${account.syncMode}`);
  // Uses `pool`: the access-log insert commits on its own, so a decrypt failure stays logged.
  const credential = await getDecryptedCredential(pool, {
    itemId: account.accountItemId,
    actorType: "sync_worker",
    purpose: "calendar_sync",
  });
  if (credential === null) throw new CalendarSyncReauthorizationRequiredError("The account has no stored credential");
  return factory({ ...account, credential });
}

/**
 * Under the account's guard, so it cannot recreate the state of an account whose Calendars were switched off or
 * which was removed meanwhile: then nothing is written. A held guard skips the record. `readSince` is set for a pass
 * that failed, and from when on it read the calendars.
 */
export async function recordCalendarAccountFailure(
  pool: Pool,
  accountItemId: string,
  failure: FailureRecord,
  occurrenceKey: string,
  { readSince }: { readSince?: string } = {},
): Promise<void> {
  await withTransaction(pool, async (client) => {
    try {
      await lockCalendarAccountSync(client, accountItemId, { maxWaitMs: CALENDAR_SYNC_GUARD_WAIT_MS });
    } catch (error) {
      if (error instanceof CalendarAccountSyncBusyError) return;
      throw error;
    }
    const ids = await resolveCalendarSyncIds(client);
    if (ids === null) return;
    const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
    if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return;
    const failingSince = await recordCalendarSyncFailure(client, accountItemId, failure.status, failure.code);
    if (readSince !== undefined) await recordPassRead(client, ids, accountItemId, readSince);
    const userId = await getTenantUserId(client);
    if (!userId) return;
    await raiseProblem(client, {
      userId,
      category: "mail",
      kind: "calendarSyncError",
      severity: failure.status === "error" ? "warning" : "critical",
      sourceTable: "calendar_account_sync_state",
      sourceId: accountItemId,
      dedupeKey: calendarProblemKey(accountItemId),
      since: failingSince,
      occurrenceKey,
    });
  });
}

/** Enqueues a pass for every due account of every active personal tenant, each tenant in its own scope. */
export async function handleCalendarAccountSyncSweepTask(pool: Pool): Promise<void> {
  await forEachActiveTenant(
    pool,
    async () => {
      const due = await withTransaction(pool, (client) =>
        listCalendarAccountsDueForSync(client, CALENDAR_SYNC_DUE_AFTER_SECONDS),
      );
      for (const accountItemId of due) await enqueueCalendarAccountSync(pool, accountItemId);
    },
    { personalOnly: true },
  );
}

const accountIdSchema = z.uuid();
const accountRowSchema = z.object({ properties: z.record(z.string(), z.unknown()) });

/** How long the manual request waits for the account row or its state row before it queues without recording. */
const MANUAL_SYNC_LOCK_WAIT_MS = 50;

/** Unknown, foreign and trashed ids are the same 404; Calendars off is 409 `calendars_disabled`. */
async function readEnabledAccount(
  client: PoolClient,
  ids: CalendarSyncIds,
  accountItemId: string,
  lock: "FOR SHARE" | "",
) {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT properties FROM items WHERE database_id = $1 AND id = $2 AND deleted_at IS NULL ${lock}`,
    [ids.mailboxesDatabaseId, accountItemId],
  );
  if (rows[0] === undefined) throw new NotFoundError("Account not found");
  if (!areCalendarsEnabled(accountRowSchema.parse(rows[0]).properties)) {
    throw new ConflictError(
      "Calendars are switched off for this account",
      { accountId: accountItemId },
      "calendars_disabled",
    );
  }
}

/**
 * `POST /api/accounts/:id/calendars/sync`: queues a pass and answers 202 with when it runs. A request within the
 * debounce window of the last one is coalesced into one pass at the window's end (`recordManualCalendarSyncRequest`),
 * never dropped. The account row is read `FOR SHARE`, so a Calendars switch commits before or after the request,
 * never between its check and its record. Neither that lock nor the state row's waits longer than
 * `MANUAL_SYNC_LOCK_WAIT_MS`: while a pass step, a switch or another writer holds one, the request checks the account
 * without the lock and queues the pass now without recording itself (the job key keeps one waiting job). Unknown,
 * malformed, foreign and trashed ids answer the same 404; Calendars off answers 409 `calendars_disabled`.
 */
export function createCalendarAccountSyncRouteHandler(pool: Pool) {
  return async (ctx: RouteParams): Promise<CustomRouteResult<{ id: string; queued: true; runAt: string }>> => {
    const parsed = accountIdSchema.safeParse(ctx.params.id);
    if (!parsed.success) throw new NotFoundError("Account not found");
    const accountItemId = parsed.data;
    const runAt = await withTransaction(pool, async (client) => {
      const ids = await resolveCalendarSyncIds(client);
      if (ids === null) throw new NotFoundError("Account not found");
      let schedule: ManualCalendarSyncSchedule;
      try {
        schedule = await withSavepoint(client, async () => {
          const { rows } = await client.query<{ previous: string }>(
            "SELECT current_setting('lock_timeout') AS previous",
          );
          await client.query("SELECT set_config('lock_timeout', $1, true)", [`${MANUAL_SYNC_LOCK_WAIT_MS}ms`]);
          await readEnabledAccount(client, ids, accountItemId, "FOR SHARE");
          const result = await recordManualCalendarSyncRequest(
            client,
            accountItemId,
            MANUAL_CALENDAR_SYNC_DEBOUNCE_SECONDS,
          );
          await client.query("SELECT set_config('lock_timeout', $1, true)", [
            requireSingleRow(rows, "lock_timeout").previous,
          ]);
          return result;
        });
      } catch (error) {
        if (!isLockNotAvailable(error)) throw error;
        await readEnabledAccount(client, ids, accountItemId, "");
        const { rows } = await client.query<{ now: Date }>("SELECT now() AS now");
        schedule = { runAt: requireSingleRow(rows, "now").now, deferred: false };
      }
      await enqueueCalendarAccountSync(client, accountItemId, schedule.deferred ? schedule.runAt : undefined);
      return schedule.runAt;
    });
    return { status: 202, body: { id: accountItemId, queued: true, runAt: runAt.toISOString() } };
  };
}
