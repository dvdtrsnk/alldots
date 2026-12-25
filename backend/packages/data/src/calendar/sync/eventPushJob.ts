// The push of one account calendar Event's local change to its provider (task `calendarEventPush`). A short read
// transaction decides what the provider needs; the adapter calls run with no transaction open; each result is stored
// in its own transaction under the account's calendar sync guard, so a sync pass never applies in between. One push
// job runs for an Event at a time: the prologue takes the lease in `calendar_event_push_state`, and a job that finds
// it taken is queued again for after it.
//
// A conditional write the provider refuses means the Event changed there too: the provider's version is read and
// merged with the local one field by field against the base the last sync or push stored (the provider wins a field
// changed on both sides), the merge is applied here as the calendar sync, and the result is pushed once more.
import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getItemById, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { assertValidTimezone } from "../../timezone.js";
import type { ItemRow } from "../../types.js";
import { endMemberBindings } from "../calendarBindingStore.js";
import { exceptionDatesWith, isRegularStartOf, occurrenceDayOf, originalStartOf } from "../cancelledOccurrences.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { readSyncedEventSeries } from "../eventSeries.js";
import { logger } from "../logger.js";
import { changesDays, hasOccurrenceAt } from "../occurrenceReset.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  dayOfStart,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import {
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
} from "../syncedEventKeys.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type CalendarSyncWindow,
  type PutRemoteEventResult,
  type RemoteEventFields,
  type RemoteEventRef,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import {
  enqueueCalendarAccountSync,
  enqueueCalendarCopyLookup,
  enqueueCalendarEventPush,
} from "./calendarAccountSyncEnqueue.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import { failureRecordOf, openCalendarSyncAdapter, recordCalendarAccountFailure } from "./calendarAccountSyncJob.js";
import { syncWindow } from "./calendarSyncPass.js";
import { lostOccurrenceFields, notifyOverwritten } from "./eventOverwritten.js";
import { resetPersonalOccurrence } from "./personalOccurrenceReset.js";
import { trashGoneDays } from "./personalSeriesDays.js";
import {
  awaitsMerge,
  baseFieldsOf,
  hasUnseenDetails,
  localEventFields,
  mergedEtagOf,
  participantsOf,
  snapshotFields,
  snapshotOf,
  textOf,
} from "./remoteEventPatch.js";
import {
  deleteEventRemoteStates,
  findEventByRemoteId,
  getEventAccountCalendar,
  getEventRemoteState,
  listEventRemoteStatesByRemoteIds,
  resolveCalendarSyncIds,
  upsertEventRemoteState,
  type CalendarSyncIds,
  type StoredRemoteEvent as StoredRemoteEventRow,
  clearCalendarCursor,
  deleteBoundEventRemoteStatesOfSeries,
  listBoundEventRemoteStates,
  releaseCalendarSyncPass,
} from "./calendarSyncStore.js";
import {
  claimEventPush,
  getEventPushState,
  hasExceptionOfDay,
  isRestoredDayCode,
  recordEventPushAttemptFailure,
  recordEventPushOutcome,
  recordEventPushRefusal,
  recordEventPushRuleWait,
  releaseEventPush,
  RESTORED_DAY_REFUSED_PUSH_CODE,
  SERIES_CHANGED_PUSH_CODE,
  SERIES_HIDDEN_PUSH_CODE,
  SERIES_READ_PUSH_CODE,
  waitedForSeries,
  wasRefused,
  type CalendarEventPushOperation,
  type EventPushClaim,
} from "./eventPushStore.js";
import {
  endpointOf,
  exceptionFateOf,
  isSeenAnew,
  readPushedEvent,
  refOf,
  refuseHiddenWrite,
  type Endpoint,
} from "./eventPushEndpoint.js";
import {
  changedEventFields,
  mergeEventFields,
  withMergedExceptionDates,
  type RemoteEventFieldKey,
} from "./eventMerge.js";
import { errorName } from "@alldots/shared";

/** An Event's remote state with the calendar it is in at the provider. */
type StoredRemoteEvent = StoredRemoteEventRow & { calendarItemId: string };

/** Attempts of one change before its push is `failed`; the queue's own limit is higher, so this one decides. */
export const MAX_EVENT_PUSH_ATTEMPTS = 5;
/** The deadline of every adapter call of one push together. */
const EVENT_PUSH_TIMEOUT_MS = 2 * 60_000;
/**
 * How long storing a result waits for the account's guard (a running sync pass) before the attempt is retried; long,
 * since a retried push repeats a write the provider already took.
 */
const EVENT_PUSH_GUARD_WAIT_MS = 30_000;
/**
 * How much longer than its adapter deadline a push job holds the Event's lease: its result stores, each waiting at
 * most `EVENT_PUSH_GUARD_WAIT_MS` for the guard, fit in it many times over.
 */
const EVENT_PUSH_LEASE_MARGIN_MS = 8 * 60_000;

const payloadSchema = z.strictObject({ eventItemId: z.uuid() });
const SYNC_EVENT_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

export type CalendarEventPushResult =
  /** No pending push, or nothing the provider needs. */
  | { kind: "nothing" }
  | { kind: "sent"; operation: CalendarEventPushOperation }
  /** A provider change met the local one; `overwritten` lists the local values the provider's replaced. */
  | { kind: "merged"; overwritten: RemoteEventFieldKey[] }
  /** The provider refused the merged version as well. */
  | { kind: "conflict" }
  | { kind: "failed"; code: string }
  /**
   * The account needs a new sign-in or grant, or the provider has a version the next sync pass brings; the push stays
   * pending until a pass was applied.
   */
  | { kind: "waiting"; code: string }
  /** A newer local change was recorded meanwhile; its own push carries on. */
  | { kind: "superseded" }
  /** Another push job of the Event is running; this one runs again after it. */
  | { kind: "deferred" };

export interface CalendarEventPushOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's per-attempt job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  timeoutMs?: number;
}

type Plan =
  | { kind: "nothing" }
  /** The Event no longer exists. */
  | { kind: "gone" }
  | { kind: "failed"; code: string }
  /** Another Event here holds the provider's exception for the cancelled day, which the cancellation would delete. */
  | { kind: "conflict" }
  | { kind: "delete"; endpoint: Endpoint; stored: StoredRemoteEvent }
  | { kind: "create"; endpoint: Endpoint; fields: RemoteEventFields; icalUid: string | null; series: Series | null }
  | { kind: "update"; endpoint: Endpoint; stored: StoredRemoteEvent; fields: RemoteEventFields }
  | {
      kind: "move";
      from: Endpoint;
      to: Endpoint;
      stored: StoredRemoteEvent;
      fields: RemoteEventFields;
      icalUid: string | null;
    }
  | { kind: "cancelOccurrence"; endpoint: Endpoint; series: Series; day: string; fields: RemoteEventFields }
  /**
   * The provider took the day of a changed occurrence off the series, or the series away, while the change waited:
   * `overwritten` are the fields it changed, `version` that of the series here. `restored`: the change is the restore
   * of the day, which is lost also when it changed no field.
   */
  | {
      kind: "lostDay";
      endpoint: Endpoint;
      name: string | null;
      overwritten: RemoteEventFieldKey[];
      restored: boolean;
      version: string | null;
    };

/** The series of an override, as the sync stored it. */
interface Series {
  eventItemId: string;
  stored: StoredRemoteEvent;
}

interface PushContext {
  pool: Pool;
  ids: CalendarSyncIds;
  eventItemId: string;
  revision: number;
  /** What earlier runs left on the push. */
  lastErrorCode: string | null;
  window: CalendarSyncWindow;
  signal: AbortSignal;
  adapters: CalendarSyncAdapterRegistry;
  opened: Map<string, CalendarSyncAdapter>;
}

/**
 * A failure recorded as the push's status: a provider or unexpected failure is counted and rethrown so the queue
 * retries it, until `MAX_EVENT_PUSH_ATTEMPTS` make it `failed`; a write the provider cannot represent is `failed` at
 * once; a refused credential or grant also records the account's calendar status and Semp problem and waits.
 */
export async function handleCalendarEventPushTask(
  pool: Pool,
  payload: unknown,
  options: CalendarEventPushOptions = {},
): Promise<CalendarEventPushResult> {
  const { eventItemId } = payloadSchema.parse(payload);
  const timeoutMs = options.timeoutMs ?? EVENT_PUSH_TIMEOUT_MS;
  const leaseId = randomUUID();
  const prologue = await withTransaction(pool, async (client) => {
    const ids = await resolveCalendarSyncIds(client);
    if (ids === null) return { kind: "none" } as const;
    const claim = await claimEventPush(client, eventItemId, leaseId, timeoutMs + EVENT_PUSH_LEASE_MARGIN_MS);
    if (claim.kind === "none") return claim;
    if (claim.kind === "leased") {
      // The running job queues this one again when it ends; the lease's end bounds the wait should it die.
      await enqueueCalendarEventPush(client, eventItemId, claim.until);
      return claim;
    }
    const item = await getItemById(client, ids.eventsDatabaseId, eventItemId);
    const tenantZone = await getSystemTimezone(client);
    assertValidTimezone(tenantZone);
    const plan: Plan = item === null ? { kind: "gone" } : await planPush(client, ids, item, tenantZone, claim);
    const { desiredRevision: revision, lastErrorCode } = claim;
    return { kind: "claimed", ids, revision, lastErrorCode, tenantZone, plan } as const;
  });
  if (prologue.kind === "none") return { kind: "nothing" };
  if (prologue.kind === "leased") return { kind: "deferred" };
  try {
    return await runPush(pool, eventItemId, prologue, timeoutMs, options);
  } finally {
    await releasePush(pool, eventItemId, leaseId, prologue.revision);
  }
}

async function runPush(
  pool: Pool,
  eventItemId: string,
  prologue: {
    ids: CalendarSyncIds;
    revision: number;
    lastErrorCode: string | null;
    tenantZone: string;
    plan: Plan;
  },
  timeoutMs: number,
  options: CalendarEventPushOptions,
): Promise<CalendarEventPushResult> {
  const { plan } = prologue;
  if (plan.kind === "gone") return { kind: "nothing" };
  if (plan.kind === "nothing") {
    await withTransaction(pool, (client) => settleAsSent(client, prologue.ids, eventItemId, prologue.revision));
    return plan;
  }
  if (plan.kind === "failed") {
    await withTransaction(pool, (client) =>
      recordEventPushOutcome(client, eventItemId, prologue.revision, { status: "failed", errorCode: plan.code }),
    );
    logger.warn({ eventItemId, code: plan.code }, "Calendar event push failed");
    return plan;
  }

  if (plan.kind === "conflict") {
    await withTransaction(pool, (client) => recordConflict(client, eventItemId, prologue.revision));
    return plan;
  }

  const signal = AbortSignal.timeout(timeoutMs);
  const context: PushContext = {
    pool,
    ids: prologue.ids,
    eventItemId,
    revision: prologue.revision,
    lastErrorCode: prologue.lastErrorCode,
    window: syncWindow(prologue.tenantZone, new Date()),
    signal,
    adapters: options.adapters ?? CALENDAR_SYNC_ADAPTERS,
    opened: new Map(),
  };
  const accountItemId = plan.kind === "move" ? plan.from.account.accountItemId : plan.endpoint.account.accountItemId;
  try {
    const result = await executePlan(context, plan);
    logger.info({ eventItemId, outcome: result.kind }, "Calendar event push finished");
    return result;
  } catch (error) {
    return await recordPushFailure(context, accountItemId, error, options.jobId ?? randomUUID());
  }
}

function recordConflict(client: PoolClient, eventItemId: string, revision: number): Promise<boolean> {
  return recordEventPushOutcome(client, eventItemId, revision, { status: "conflict", errorCode: "remoteConflict" });
}

/**
 * Ends the push of `revision` as sent, unless a newer change was recorded. The copy may have stayed personal only for
 * this push, so the UID of its series or single Event is looked up again.
 */
async function settleAsSent(
  client: PoolClient,
  ids: CalendarSyncIds,
  eventItemId: string,
  revision: number,
): Promise<void> {
  if (!(await recordEventPushOutcome(client, eventItemId, revision, { status: "sent", errorCode: null }))) return;
  const item = await getItemById(client, ids.eventsDatabaseId, eventItemId);
  const seriesId = textOf(item?.properties[EVENT_SERIES_ID_PROPERTY_KEY]);
  await enqueueCalendarCopyLookup(client, seriesId ?? eventItemId);
}

/**
 * Ends the job's lease and queues the push of a change recorded while it ran, which waited for the lease. A failure
 * here never replaces the push's own outcome: the lease then ends on its own and the waiting job runs at that time.
 */
async function releasePush(pool: Pool, eventItemId: string, leaseId: string, revision: number): Promise<void> {
  try {
    await withTransaction(pool, async (client) => {
      if (await releaseEventPush(client, eventItemId, leaseId, revision)) {
        await enqueueCalendarEventPush(client, eventItemId);
      }
    });
  } catch (error) {
    logger.error(
      { eventItemId, errorName: error instanceof Error ? error.name : typeof error },
      "Calendar event push could not end its lease",
    );
  }
}

async function recordPushFailure(
  context: PushContext,
  accountItemId: string,
  error: unknown,
  jobId: string,
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId, revision } = context;
  /** The push's failure is what the queue must see, also when its status cannot be written. */
  const recording = async <T>(write: (client: PoolClient) => Promise<T>): Promise<T> => {
    try {
      return await withTransaction(pool, write);
    } catch (recordError) {
      logger.error(
        { eventItemId, errorName: recordError instanceof Error ? recordError.name : typeof recordError },
        "Calendar event push could not record its failure",
      );
      throw error;
    }
  };
  if (error instanceof CalendarSyncWriteUnsupportedError) {
    await recording((client) =>
      recordEventPushOutcome(client, eventItemId, revision, { status: "failed", errorCode: "unsupported" }),
    );
    logger.warn({ eventItemId, errorName: errorName(error), code: "unsupported" }, "Calendar event push failed");
    return { kind: "failed", code: "unsupported" };
  }
  const failure = failureRecordOf(error, context.signal);
  // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
  logger.error(
    { eventItemId, accountItemId, errorName: errorName(error), code: failure.code },
    "Calendar event push attempt failed",
  );
  const attempts = await recording((client) =>
    recordEventPushAttemptFailure(client, eventItemId, revision, failure.code),
  );
  if (attempts === null) return { kind: "superseded" };
  if (failure.status !== "error") {
    try {
      await recordCalendarAccountFailure(pool, accountItemId, failure, jobId);
    } catch (recordError) {
      // The push's own outcome is recorded; the account's status is the next pass's to set.
      logger.error(
        { accountItemId, errorName: recordError instanceof Error ? recordError.name : typeof recordError },
        "Calendar event push could not record the account's failure",
      );
    }
    return { kind: "waiting", code: failure.code };
  }
  if (attempts >= MAX_EVENT_PUSH_ATTEMPTS) {
    await recording((client) =>
      recordEventPushOutcome(client, eventItemId, revision, { status: "failed", errorCode: failure.code }),
    );
    return { kind: "failed", code: failure.code };
  }
  throw error;
}

// ---------------------------------------------------------------------------------------------------------------
// What the provider needs

/**
 * `lastErrorCode`: what earlier runs left on the push. The day of a series it was refused for is looked for in the
 * series before it is sent again (`isDayGone`).
 */
async function planPush(
  client: PoolClient,
  ids: CalendarSyncIds,
  item: ItemRow,
  tenantZone: string,
  { lastErrorCode }: Extract<EventPushClaim, { kind: "claimed" }>,
): Promise<Plan> {
  const stored = await getEventRemoteState(client, item.id);
  const target = await getEventAccountCalendar(client, ids, item.id);
  const targetEndpoint =
    target !== null && !target.readOnly && target.tracked ? await endpointOf(client, ids, target.calendarItemId) : null;
  const seriesId = textOf(item.properties[EVENT_SERIES_ID_PROPERTY_KEY]);

  // Still in the calendar the provider has it in, which is read-only or untracked now: there is nothing to send.
  if (
    item.deletedAt === null &&
    target !== null &&
    targetEndpoint === null &&
    stored?.calendarItemId === target.calendarItemId
  ) {
    return { kind: "failed", code: "calendarNotWritable" };
  }
  if (item.deletedAt !== null || targetEndpoint === null) {
    if (stored !== null) {
      const endpoint = await endpointOf(client, ids, stored.calendarItemId);
      if (endpoint === null) return { kind: "nothing" };
      // An Event that lives on in another calendar would lose the details that nobody has seen.
      if (item.deletedAt === null && hasUnseenDetails(stored)) return { kind: "failed", code: "unsupported" };
      return { kind: "delete", endpoint, stored };
    }
    // A cancelled occurrence of a synced series that the provider never had as an override.
    if (item.deletedAt === null || seriesId === null) return { kind: "nothing" };
    const day = occurrenceDayOf(item.properties);
    const series = await seriesOf(client, ids, seriesId);
    if (day === null || series === null || series.item.deletedAt !== null) return { kind: "nothing" };
    if (await isDayGone(client, item, series.item, lastErrorCode)) return { kind: "nothing" };
    const { calendarItemId, remoteId } = series.series.stored;
    if (await hasExceptionOfDay(client, calendarItemId, remoteId, day)) return { kind: "conflict" };
    const endpoint = await endpointOf(client, ids, calendarItemId);
    const fields = localEventFields(series.item.properties, tenantZone, false);
    if (endpoint === null || fields === null) return { kind: "nothing" };
    const exceptionDates = exceptionDatesWith(series.item.properties, [day]);
    return { kind: "cancelOccurrence", endpoint, series: series.series, day, fields: { ...fields, exceptionDates } };
  }

  const fields = localEventFields(item.properties, tenantZone, seriesId !== null);
  if (fields === null) return { kind: "failed", code: "invalidEvent" };
  if (stored === null) {
    if (seriesId === null) {
      return {
        kind: "create",
        endpoint: targetEndpoint,
        fields,
        icalUid: textOf(item.properties.icalUid),
        series: null,
      };
    }
    const series = await seriesOf(client, ids, seriesId);
    const seriesGone = series === null || series.item.deletedAt !== null;
    if (seriesGone ? wasRefused(lastErrorCode) : await isDayGone(client, item, series.item, lastErrorCode)) {
      const former = series?.item ?? (await getItemById(client, ids.eventsDatabaseId, seriesId));
      const version = series?.series.stored.etag ?? null;
      return {
        kind: "lostDay",
        endpoint: targetEndpoint,
        name: fields.name,
        overwritten: lostOccurrenceFields(fields, former, tenantZone, item),
        restored: lastErrorCode === RESTORED_DAY_REFUSED_PUSH_CODE,
        version,
      };
    }
    const recurrenceId = series === null ? null : originalStartOf(item.properties, series.item.properties);
    if (series === null || recurrenceId === null) return { kind: "failed", code: "seriesNotSynced" };
    if (series.series.stored.calendarItemId !== targetEndpoint.calendarItemId)
      return { kind: "failed", code: "moveUnsupported" };
    // The write would replace the provider's exception, which came here while the occurrence was in the trash.
    const { calendarItemId, remoteId } = series.series.stored;
    if (await hasExceptionOfDay(client, calendarItemId, remoteId, recurrenceId.slice(0, 10)))
      return { kind: "conflict" };
    return {
      kind: "create",
      endpoint: targetEndpoint,
      fields: { ...fields, recurrenceId },
      icalUid: null,
      series: series.series,
    };
  }
  // An occurrence item that names only its day has its original start in what the provider was sent.
  if (seriesId !== null && fields.recurrenceId === null) {
    fields.recurrenceId = textOf(snapshotFields(stored.baseSnapshot).recurrenceId);
  }
  if (stored.calendarItemId === targetEndpoint.calendarItemId) {
    return { kind: "update", endpoint: targetEndpoint, stored, fields };
  }
  // A series moves with its overrides at the provider, which the Events here do not follow.
  if (seriesId !== null || fields.recurrenceRule !== null) return { kind: "failed", code: "moveUnsupported" };
  const from = await endpointOf(client, ids, stored.calendarItemId);
  if (from === null) {
    return { kind: "create", endpoint: targetEndpoint, fields, icalUid: textOf(item.properties.icalUid), series: null };
  }
  const sameAccount = from.account.accountItemId === targetEndpoint.account.accountItemId;
  return {
    kind: "move",
    from,
    to: targetEndpoint,
    stored,
    fields,
    // The same account keeps the Event's identity there (a CalDAV UID is its remote id).
    icalUid: sameAccount ? stored.remoteId : textOf(item.properties.icalUid),
  };
}

/**
 * Whether the series lost the day of the occurrence while its push waited for the series. Not for a restore, which
 * brings back a day the series leaves out. A rule that cannot be read loses no day.
 */
async function isDayGone(
  client: PoolClient,
  occurrence: ItemRow,
  series: ItemRow,
  lastErrorCode: string | null,
): Promise<boolean> {
  if (!waitedForSeries(lastErrorCode)) return false;
  const start = originalStartOf(occurrence.properties, series.properties);
  if (start === null || readSyncedEventSeries(series.properties)?.rule === null) return false;
  return !(await hasOccurrenceAt(client, series.properties, start));
}

async function seriesOf(
  client: PoolClient,
  ids: CalendarSyncIds,
  seriesId: string,
): Promise<{ series: Series; item: ItemRow } | null> {
  const stored = await getEventRemoteState(client, seriesId);
  const item = await getItemById(client, ids.eventsDatabaseId, seriesId);
  if (stored === null || item === null) return null;
  return { series: { eventItemId: seriesId, stored }, item };
}

// ---------------------------------------------------------------------------------------------------------------
// Doing it

async function adapterFor(context: PushContext, endpoint: Endpoint): Promise<CalendarSyncAdapter> {
  const key = endpoint.account.accountItemId;
  const opened = context.opened.get(key);
  if (opened) return opened;
  const adapter = await openCalendarSyncAdapter(context.pool, endpoint.account, context.adapters);
  context.opened.set(key, adapter);
  return adapter;
}

async function executePlan(
  context: PushContext,
  plan: Exclude<Plan, { kind: "nothing" | "gone" | "failed" | "conflict" }>,
): Promise<CalendarEventPushResult> {
  switch (plan.kind) {
    case "delete":
      return deleteRemote(context, plan.endpoint, plan.stored, "delete");
    case "create":
      return createRemote(context, plan.endpoint, plan.fields, plan.icalUid, plan.series, "create");
    case "update":
      return updateRemote(context, plan.endpoint, plan.stored, plan.fields, "update");
    case "cancelOccurrence":
      return cancelOccurrence(context, plan);
    case "move":
      return moveRemote(context, plan);
    case "lostDay":
      return loseDay(context, plan);
  }
}

/**
 * Stores a result under the account's guard and the Event's locks (its account calendar `FOR SHARE`, then its row),
 * the order a sync pass takes them in. `write` runs whether or not a newer change was recorded meanwhile, since the
 * provider has what was sent either way; the push's status is set only while its revision is current.
 */
async function storeResult(
  context: PushContext,
  accountItemId: string,
  write: (client: PoolClient, current: boolean) => Promise<"sent" | "conflict" | null>,
): Promise<boolean> {
  const { ids, eventItemId, revision } = context;
  return withTransaction(context.pool, async (client) => {
    await lockCalendarAccountSync(client, accountItemId, { maxWaitMs: EVENT_PUSH_GUARD_WAIT_MS });
    const calendar = await getEventAccountCalendar(client, ids, eventItemId);
    if (calendar !== null) await lockItemForShare(client, ids.calendarsDatabaseId, calendar.calendarItemId);
    await lockItemById(client, ids.eventsDatabaseId, eventItemId);
    const current = (await getEventPushState(client, eventItemId))?.desiredRevision === revision;
    const status = await write(client, current);
    if (current && status === "conflict") await recordConflict(client, eventItemId, revision);
    if (current && status === "sent") await settleAsSent(client, ids, eventItemId, revision);
    return current;
  });
}

function seriesRemoteIdOf(stored: StoredRemoteEvent): string | null {
  const value = stored.baseSnapshot.seriesRemoteId;
  return typeof value === "string" ? value : null;
}

async function deleteRemote(
  context: PushContext,
  endpoint: Endpoint,
  stored: StoredRemoteEvent,
  operation: CalendarEventPushOperation,
  finish = true,
): Promise<CalendarEventPushResult> {
  const adapter = await adapterFor(context, endpoint);
  try {
    await adapter.deleteEvent(endpoint.remote, refOf(stored), context.signal);
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    // Changed at the provider since: a trash here still means the Event goes, at its current version.
    const current = await adapter.getEvent(endpoint.remote, refOf(stored), {
      window: context.window,
      signal: context.signal,
    });
    if (current !== null) {
      try {
        await adapter.deleteEvent(endpoint.remote, current, context.signal);
      } catch (retryError) {
        if (!(retryError instanceof CalendarSyncEventConflictError)) throw retryError;
        await storeResult(context, endpoint.account.accountItemId, async () => "conflict");
        return { kind: "conflict" };
      }
    }
  }
  await storeResult(context, endpoint.account.accountItemId, async (client) => {
    await deleteEventRemoteStates(client, [context.eventItemId]);
    return finish ? "sent" : null;
  });
  return { kind: "sent", operation };
}

/**
 * The provider hides the rule of the series, which the write of a day it leaves out would take away. The change waits
 * for a pass that sees it, with no attempt counted, and only the first wait queues one: any later pass looks again.
 */
async function waitForRule(context: PushContext, endpoint: Endpoint): Promise<CalendarEventPushResult> {
  const { eventItemId, revision, lastErrorCode } = context;
  return withTransaction(context.pool, async (client): Promise<CalendarEventPushResult> => {
    if (!(await recordEventPushRuleWait(client, eventItemId, revision))) return { kind: "superseded" };
    if (lastErrorCode !== SERIES_HIDDEN_PUSH_CODE) {
      await enqueueCalendarAccountSync(client, endpoint.account.accountItemId);
    }
    return { kind: "waiting", code: SERIES_HIDDEN_PUSH_CODE };
  });
}

/**
 * The provider refused the write of one day of a series, for the series changed there, or a pass has still to see the
 * details of the series. The attempt is counted, and the change waits for the account's next applied sync pass, which it
 * queues: that one stores the series the next write is built from. The version met here is not stored, so the pass still
 * finds the provider's change. After `MAX_EVENT_PUSH_ATTEMPTS` on the same version the push is a `conflict`
 * (`upsertEventRemoteState` starts the count again).
 */
async function waitForSeries(context: PushContext, endpoint: Endpoint): Promise<CalendarEventPushResult> {
  const { eventItemId, revision } = context;
  return withTransaction(context.pool, async (client): Promise<CalendarEventPushResult> => {
    const attempts = await recordEventPushRefusal(client, eventItemId, revision);
    if (attempts === null) return { kind: "superseded" };
    if (attempts >= MAX_EVENT_PUSH_ATTEMPTS) {
      await recordConflict(client, eventItemId, revision);
      return { kind: "conflict" };
    }
    await enqueueCalendarAccountSync(client, endpoint.account.accountItemId);
    return { kind: "waiting", code: SERIES_CHANGED_PUSH_CODE };
  });
}

/** Ends the push of a change whose day the provider took away with nothing sent, and tells what it lost. */
async function loseDay(
  context: PushContext,
  { endpoint, name, overwritten, restored, version }: Extract<Plan, { kind: "lostDay" }>,
): Promise<CalendarEventPushResult> {
  const current = await storeResult(context, endpoint.account.accountItemId, async (client, isCurrent) => {
    if (!isCurrent) return null;
    if (restored || overwritten.length > 0) {
      await notifyOverwritten(client, pushedTo(context, endpoint), name, `deleted:${version ?? ""}`);
    }
    return "sent";
  });
  return current ? { kind: "merged", overwritten } : { kind: "superseded" };
}

/**
 * Stores what a push wrote as the state of its personal Event, which alone owns the remote event from then on: a
 * personal Event the sync made for it (a pass that read the provider between the write and this store) is removed, and
 * a binding such a pass made of it ends. `false`, with nothing written, when a personal Event with a change of its own
 * holds it.
 */
async function storeOwnedEvent(
  client: PoolClient,
  context: PushContext,
  accountItemId: string,
  state: Parameters<typeof upsertEventRemoteState>[1],
): Promise<boolean> {
  const duplicate = await findEventByRemoteId(client, state.calendarItemId, state.remoteId);
  if (duplicate !== null && duplicate !== context.eventItemId) {
    await lockItemById(client, context.ids.eventsDatabaseId, duplicate);
    if ((await getEventPushState(client, duplicate)) !== null) return false;
    await deleteEventRemoteStates(client, [duplicate]);
    await itemDeleteWithClient(client, context.ids.eventsDatabaseId, duplicate, {
      queueAffinity: createActionQueueAffinity(),
      writer: CALENDAR_SYNC_WRITER,
    });
  }
  await endBindingOfOwnEvent(client, accountItemId, state.calendarItemId, state.remoteId);
  await upsertEventRemoteState(client, state);
  return true;
}

/**
 * Ends the member's binding of the remote event and removes its bound states and those of its exceptions. When an
 * exception's went, the next pass has to read it again: the calendar loses its cursor, a running pass its claim.
 */
async function endBindingOfOwnEvent(
  client: PoolClient,
  accountItemId: string,
  calendarItemId: string,
  remoteId: string,
): Promise<void> {
  const bound = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
  const userId = await getTenantUserId(client);
  if (userId !== null && bound.length > 0) {
    await endMemberBindings(
      client,
      userId,
      bound.map((row) => ({ spaceId: row.spaceTenantId, eventId: row.spaceEventId, calendarItemId })),
    );
  }
  const removed = await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
  if (removed === bound.length) return;
  await clearCalendarCursor(client, calendarItemId);
  await releaseCalendarSyncPass(client, accountItemId);
  await enqueueCalendarAccountSync(client, accountItemId);
}

async function createRemote(
  context: PushContext,
  endpoint: Endpoint,
  fields: RemoteEventFields,
  icalUid: string | null,
  series: Series | null,
  operation: CalendarEventPushOperation,
): Promise<CalendarEventPushResult> {
  const adapter = await adapterFor(context, endpoint);
  if (series !== null && hasUnseenDetails(series.stored)) {
    if (await isSeenAnew(adapter, endpoint.remote, series.stored, context)) return waitForSeries(context, endpoint);
    refuseHiddenWrite();
  }
  const content = { ref: null, fields, icalUid, createKey: context.eventItemId };
  let ref: PutRemoteEventResult;
  try {
    ref = await adapter.putEvent(
      endpoint.remote,
      series === null
        ? content
        : {
            ...content,
            seriesRef: refOf(series.stored),
            base: baseFieldsOf(snapshotFields(series.stored.baseSnapshot)),
          },
      context.signal,
    );
  } catch (error) {
    // The provider may have lost the day since the last pass, which only the next one tells. A day it had excluded
    // already when the restore was made comes back by no pass.
    const isNews = context.lastErrorCode !== SERIES_READ_PUSH_CODE && !isRestoredDayCode(context.lastErrorCode);
    const isUnread = error instanceof CalendarSyncWriteUnsupportedError && isNews;
    if (series !== null && (isUnread || error instanceof CalendarSyncEventConflictError)) {
      return waitForSeries(context, endpoint);
    }
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    await storeResult(context, endpoint.account.accountItemId, async () => "conflict");
    return { kind: "conflict" };
  }
  const seriesRemoteId = series === null ? null : series.stored.remoteId;
  let taken = false;
  await storeResult(context, endpoint.account.accountItemId, async (client) => {
    taken = !(await storeOwnedEvent(client, context, endpoint.account.accountItemId, {
      eventItemId: context.eventItemId,
      calendarItemId: endpoint.calendarItemId,
      remoteId: ref.remoteId,
      href: ref.href,
      etag: ref.etag,
      // The UID the provider holds: what a copy of the Event in another account is found by.
      baseSnapshot: snapshotOf({ fields, seriesRemoteId, organizer: null, attendees: [], icalUid: ref.icalUid }),
    }));
    if (taken) return "conflict";
    if (series !== null && isRestoredDayCode(context.lastErrorCode)) {
      await keepRestoredDay(client, context, series, fields.recurrenceId);
    }
    return "sent";
  });
  if (taken) {
    logger.warn({ eventItemId: context.eventItemId }, "Calendar event push met a provider Event another Event holds");
    return { kind: "conflict" };
  }
  return { kind: "sent", operation };
}

/**
 * Stores, on a restored exception that came as the provider's own and so has no `occurrenceDate`, the day whose regular
 * occurrence it stands for: what an attach of the series takes off its list by. The start it names tells that only until
 * the series gets another start time.
 */
async function keepRestoredDay(
  client: PoolClient,
  { ids, eventItemId }: PushContext,
  series: Series,
  recurrenceId: string | null,
): Promise<void> {
  const item = await getItemById(client, ids.eventsDatabaseId, eventItemId);
  const master = await getItemById(client, ids.eventsDatabaseId, series.eventItemId);
  if (item === null || item.deletedAt !== null || master === null || recurrenceId === null) return;
  if (item.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] != null) return;
  if (!isRegularStartOf(master.properties, recurrenceId)) return;
  await updateItemWithClient(
    client,
    {
      databaseId: ids.eventsDatabaseId,
      itemId: eventItemId,
      propertiesPatch: { [EVENT_OCCURRENCE_DATE_PROPERTY_KEY]: dayOfStart(recurrenceId) },
    },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_OCCURRENCE_DATE_PROPERTY_KEY] },
  );
}

async function updateRemote(
  context: PushContext,
  endpoint: Endpoint,
  stored: StoredRemoteEvent,
  fields: RemoteEventFields,
  operation: CalendarEventPushOperation,
): Promise<CalendarEventPushResult> {
  const adapter = await adapterFor(context, endpoint);
  if (awaitsMerge(stored)) return mergeWithRemote(context, endpoint, stored, fields);
  const base = baseFieldsOf(snapshotFields(stored.baseSnapshot));
  if (changedEventFields(base, fields).length === 0) {
    await storeResult(context, endpoint.account.accountItemId, async () => "sent");
    return { kind: "sent", operation };
  }
  // The write may replace details that nobody has seen, also with the stored ETag.
  if (hasUnseenDetails(stored)) return mergeWithRemote(context, endpoint, stored, fields);
  let ref: RemoteEventRef;
  try {
    ref = await adapter.putEvent(endpoint.remote, { ref: refOf(stored), fields, base }, context.signal);
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    return mergeWithRemote(context, endpoint, stored, fields);
  }
  await storeResult(context, endpoint.account.accountItemId, async (client) => {
    await storePushed(client, context, endpoint, stored, ref, fields);
    return "sent";
  });
  return { kind: "sent", operation };
}

/** The pushed fields become the base: what the provider holds now, so the next fetch of it is not a change. */
async function storePushed(
  client: PoolClient,
  context: PushContext,
  endpoint: Endpoint,
  stored: StoredRemoteEvent,
  ref: RemoteEventRef,
  fields: RemoteEventFields,
): Promise<void> {
  await upsertEventRemoteState(client, {
    eventItemId: context.eventItemId,
    calendarItemId: endpoint.calendarItemId,
    remoteId: ref.remoteId,
    href: ref.href ?? stored.href,
    etag: ref.etag,
    baseSnapshot: snapshotOf({
      fields,
      seriesRemoteId: seriesRemoteIdOf(stored),
      ...participantsOf(stored.baseSnapshot),
    }),
  });
}

async function mergeWithRemote(
  context: PushContext,
  endpoint: Endpoint,
  stored: StoredRemoteEvent,
  local: RemoteEventFields,
): Promise<CalendarEventPushResult> {
  const adapter = await adapterFor(context, endpoint);
  const remote = await readPushedEvent(adapter, endpoint.remote, stored, context);
  const base = snapshotFields(stored.baseSnapshot);
  const accountItemId = endpoint.account.accountItemId;

  if (remote === null) {
    // Deleted at the provider, which wins over the local change: the Event goes here too, or an exception set back to
    // its series takes the series' content.
    const lost = changedEventFields(baseFieldsOf(base), local);
    const seriesRemoteId = seriesRemoteIdOf(stored);
    const series =
      seriesRemoteId === null
        ? undefined
        : await withTransaction(context.pool, async (client) =>
            (await listEventRemoteStatesByRemoteIds(client, endpoint.calendarItemId, [seriesRemoteId])).get(
              seriesRemoteId,
            ),
          );
    const isReset = (await exceptionFateOf(context, adapter, endpoint, stored, series)) === "reset";
    const current = await storeResult(context, accountItemId, async (client, isCurrent) => {
      if (!isCurrent) return null;
      const queueAffinity = createActionQueueAffinity();
      const { eventsDatabaseId } = context.ids;
      const reset = isReset
        ? await resetPersonalOccurrence(client, eventsDatabaseId, context.eventItemId, queueAffinity)
        : null;
      if (reset === null) {
        await itemDeleteWithClient(client, eventsDatabaseId, context.eventItemId, {
          queueAffinity,
          writer: CALENDAR_SYNC_WRITER,
        });
        await deleteEventRemoteStates(client, [context.eventItemId]);
      }
      if (lost.length > 0)
        await notifyOverwritten(client, pushedTo(context, endpoint), local.name, `deleted:${stored.etag}`);
      return reset === null ? "sent" : null;
    });
    return current ? { kind: "merged", overwritten: lost } : { kind: "superseded" };
  }

  /** Stores the version the merge read, or the one it wrote; the ETag by `mergedEtagOf`. The caller holds the guard. */
  const storeMerged = async (client: PoolClient, ref: RemoteEventRef, fields: RemoteEventFields): Promise<void> => {
    const former = (await getEventRemoteState(client, context.eventItemId)) ?? stored;
    await upsertEventRemoteState(client, {
      eventItemId: context.eventItemId,
      calendarItemId: endpoint.calendarItemId,
      remoteId: ref.remoteId,
      href: ref.href ?? remote.href,
      etag: mergedEtagOf(remote, former, ref.etag),
      baseSnapshot: snapshotOf({ ...remote, fields }),
    });
  };
  const merge = mergeEventFields(base, local, remote.fields);
  const needsPush = changedEventFields(remote.fields, merge.fields).length > 0;
  const current = await storeResult(context, accountItemId, async (client, isCurrent) => {
    // A newer local change is merged by its own push, with the values it wrote.
    if (!isCurrent) return null;
    await applyLocally(client, context, { local, base, remote: remote.fields, merged: merge.fields });
    await storeMerged(client, remote, remote.fields);
    if (seriesRemoteIdOf(stored) === null && changesDays(remote.fields, base)) {
      const series = { ...pushedTo(context, endpoint), version: remote.etag };
      await trashGoneDays(client, series, createActionQueueAffinity());
    }
    if (merge.overwritten.length > 0) {
      const version = remote.etag ?? createHash("sha256").update(JSON.stringify(remote.fields)).digest("hex");
      await notifyOverwritten(client, pushedTo(context, endpoint), merge.fields.name, `overwritten:${version}`);
    }
    return needsPush ? null : "sent";
  });
  if (!current) return { kind: "superseded" };
  if (needsPush) {
    if (remote.detailsHidden === true) refuseHiddenWrite();
    const remoteStored: StoredRemoteEvent = {
      ...stored,
      remoteId: remote.remoteId,
      href: remote.href,
      etag: remote.etag,
    };
    let ref: RemoteEventRef;
    try {
      ref = await adapter.putEvent(
        endpoint.remote,
        { ref: refOf(remoteStored), fields: merge.fields, base: remote.fields },
        context.signal,
      );
    } catch (error) {
      if (!(error instanceof CalendarSyncEventConflictError)) throw error;
      await storeResult(context, accountItemId, async () => "conflict");
      return { kind: "conflict" };
    }
    await storeResult(context, accountItemId, async (client) => {
      await storeMerged(client, ref, merge.fields);
      return "sent";
    });
  }
  return { kind: "merged", overwritten: merge.overwritten };
}

/**
 * Writes the merge onto the Event as the calendar sync, which records no push. Only fields whose merged value
 * differs from the local one are written; a provider rule replacing a local `recurrence` clears it. The purge of a
 * cancelled occurrence gives the series its day without a push, so the `exceptionDates` are merged with the ones the
 * Event holds now. The caller holds the Event's row.
 */
async function applyLocally(
  client: PoolClient,
  context: PushContext,
  sides: {
    local: RemoteEventFields;
    base: Record<string, unknown>;
    remote: RemoteEventFields;
    merged: RemoteEventFields;
  },
): Promise<void> {
  const { local, base, remote, merged } = sides;
  const changes: Record<string, unknown> = {};
  for (const key of changedEventFields(local, merged)) {
    if (key === EVENT_RECURRENCE_ID_PROPERTY_KEY && local.recurrenceId === null) continue;
    changes[key] = merged[key];
  }
  const item = await getItemById(client, context.ids.eventsDatabaseId, context.eventItemId);
  const patch = withMergedExceptionDates(changes, item?.properties ?? {}, { base, fields: remote, isObserver: false });
  if (Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) {
    Object.assign(patch, clearsRecurrenceReplacedByProviderRule(item?.properties));
  }
  if (Object.hasOwn(patch, EVENT_TIME_ZONE_PROPERTY_KEY) && patch[EVENT_TIME_ZONE_PROPERTY_KEY] === null) {
    // The local side was sent in the tenant's zone only because it had none; null keeps it so.
    delete patch[EVENT_TIME_ZONE_PROPERTY_KEY];
  }
  if (Object.keys(patch).length === 0) return;
  await updateItemWithClient(
    client,
    { databaseId: context.ids.eventsDatabaseId, itemId: context.eventItemId, propertiesPatch: patch },
    {
      writer: CALENDAR_SYNC_WRITER,
      allowedSystemKeys: SYNC_EVENT_SYSTEM_KEYS,
      queueAffinity: createActionQueueAffinity(),
    },
  );
}

/** The Event of the push in the calendar at `endpoint`, for `notifyOverwritten`. */
function pushedTo({ ids, eventItemId }: PushContext, { calendarItemId, account }: Endpoint) {
  return { ids, eventItemId, calendarItemId, accountItemId: account.accountItemId };
}

/**
 * Adds the cancelled occurrence to its series' exception dates at the provider, and here as the calendar sync, so
 * the next push of the series keeps it: at the start the series has by then and next to the days it was given meanwhile.
 */
async function cancelOccurrence(
  context: PushContext,
  { endpoint, series, day, fields: local }: Extract<Plan, { kind: "cancelOccurrence" }>,
): Promise<CalendarEventPushResult> {
  const adapter = await adapterFor(context, endpoint);
  const base = baseFieldsOf(snapshotFields(series.stored.baseSnapshot));
  if (hasUnseenDetails(series.stored) && base.recurrenceRule === null) return waitForRule(context, endpoint);
  if (await isSeenAnew(adapter, endpoint.remote, series.stored, context)) return waitForSeries(context, endpoint);
  // A change of the series here would replace details that nobody has seen.
  const fields = hasUnseenDetails(series.stored)
    ? { ...base, exceptionDates: exceptionDatesWith({ ...base }, [day]) }
    : local;
  let ref: RemoteEventRef;
  try {
    ref = await adapter.putEvent(endpoint.remote, { ref: refOf(series.stored), fields, base }, context.signal);
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    return waitForSeries(context, endpoint);
  }
  await storeResult(context, endpoint.account.accountItemId, async (client) => {
    const row = await lockItemById(client, context.ids.eventsDatabaseId, series.eventItemId);
    if (row === null) throw new NotFoundError("Not found");
    await updateItemWithClient(
      client,
      {
        databaseId: context.ids.eventsDatabaseId,
        itemId: series.eventItemId,
        propertiesPatch: { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDatesWith(row.properties, [day]) },
      },
      {
        writer: CALENDAR_SYNC_WRITER,
        allowedSystemKeys: SYNC_EVENT_SYSTEM_KEYS,
        queueAffinity: createActionQueueAffinity(),
      },
    );
    await upsertEventRemoteState(client, {
      eventItemId: series.eventItemId,
      calendarItemId: endpoint.calendarItemId,
      remoteId: ref.remoteId,
      href: ref.href ?? series.stored.href,
      etag: ref.etag,
      baseSnapshot: snapshotOf({ fields, seriesRemoteId: null, ...participantsOf(series.stored.baseSnapshot) }),
    });
    return "sent";
  });
  return { kind: "sent", operation: "delete" };
}

/**
 * The provider's own move where the adapter has one (Google), then the Event's changes; otherwise a delete in the old
 * calendar and a create in the new one, each stored as it succeeds so a retry carries on from there. An event whose
 * details nobody has seen stays where it is without the provider's own move.
 */
async function moveRemote(
  context: PushContext,
  plan: Extract<Plan, { kind: "move" }>,
): Promise<CalendarEventPushResult> {
  const { from, to, stored, fields } = plan;
  const sameAccount = from.account.accountItemId === to.account.accountItemId;
  const adapter = await adapterFor(context, from);
  if (sameAccount && adapter.moveEvent) {
    const moved = await adapter.moveEvent(from.remote, to.remote, refOf(stored), context.signal);
    const movedStored: StoredRemoteEvent = { ...stored, remoteId: moved.remoteId, href: moved.href, etag: moved.etag };
    let taken = false;
    await storeResult(context, from.account.accountItemId, async (client) => {
      taken = !(await storeOwnedEvent(client, context, to.account.accountItemId, {
        eventItemId: context.eventItemId,
        calendarItemId: to.calendarItemId,
        remoteId: moved.remoteId,
        href: moved.href,
        etag: moved.etag,
        baseSnapshot: stored.baseSnapshot,
      }));
      return taken ? "conflict" : null;
    });
    if (taken) return { kind: "conflict" };
    return updateRemote(context, to, movedStored, fields, "move");
  }
  // The new event would have none of the details that nobody has seen, and a series no rule.
  if (hasUnseenDetails(stored)) throw new CalendarSyncWriteUnsupportedError("The event has details nobody has seen");
  const deleted = await deleteRemote(context, from, stored, "move", false);
  if (deleted.kind !== "sent") return deleted;
  return createRemote(context, to, fields, plan.icalUid, null, "move");
}
