// The push of a space Event's change to the account calendar it is bound to (task `calendarBoundEventPush`). The job is
// queued in the space and starts there: a short transaction takes the lease and reads the Event and its source of truth
// binding. A change recorded under another binding than that one reaches no provider: the member it was made under no
// longer holds the source, and the one who does never made it. The provider is reached in the binding member's personal
// tenant, the only tenant whose scope can open the account's credential: a transaction there plans the push from the
// member's `bound_event_remote_state`, the adapter calls run with no transaction open, and the provider's answer is
// stored in a transaction of its own under the account's guard. The outcome is recorded in the space in a last
// transaction. A retry after a failure between the scopes finds the stored snapshot equal to the Event's fields and
// writes the provider nothing more, so a revision of an Event with a stored state reaches the provider at most once. It
// then reads the provider's version, as a sync pass that met the waiting change left the provider's own change to this
// push.
//
// What is sent is the Event's content as the member's calendar holds it: the member's personal values never are
// (`alertMinutes` stays as the snapshot has it), and with private details neither are the description and the link. A
// conditional write the provider refuses, or a newer version found with nothing to write, merges field by field with
// the schedule as one (`mergeBoundEventFields`); the merged fields are applied to the space Event as the calendar sync
// (`applyBoundChangeInSpace`) and the member is notified in their personal tenant of what was lost. A merge the Event
// rules refuse ends the push as `failed` with nothing written. Trashing the bound Event deletes the remote event; when
// that push is settled, whatever its outcome, every binding of the Event ends with it. The trash of an exception first
// keeps its description, link and alert with the state of the series, for the new exception that a restore of the day
// makes: it takes the alert from there, and with private details the other two. Nothing is written from them to the
// space. An occurrence item the provider
// holds no override for has no remote state: `boundEventDayPush.ts` compares it with its series and writes the day.
import { listDaysElsewhere } from "../eventDaysElsewhereStore.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, errorName } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { hasActivePersonalTenant, inPersonalTenantOf, inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import type { ItemRow } from "../../types.js";
import { getSourceOfTruthBinding, getSpaceEventBindingById } from "../calendarBindingStore.js";
import { boundMasterIdOf } from "../boundEventWriteGuard.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_CANCELLED_PROPERTY_KEY, EVENT_EXCEPTION_DATES_PROPERTY_KEY } from "../syncedEventFields.js";
import { logger } from "../logger.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type PutRemoteEventResult,
  type RemoteEvent,
  type RemoteEventFields,
  type RemoteEventRef,
} from "./adapter.js";
import { exceptionDaysOf, fieldsOf } from "./boundEventCopy.js";
import {
  asMergeBase,
  dayBaseOf,
  ownSeriesFieldsOn,
  replacedValues,
  valuesOf,
  type ReplacedValue,
} from "./boundEventDay.js";
import { forgetKeptDay, keepBoundDay, type KeptDayKey } from "./boundEventKeptDayStore.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import { comparedBaseOf, lastFieldsOf } from "./boundEventPatch.js";
import { readSeriesCopyFacts } from "./boundEventPassStates.js";
import { applyBoundChangeInSpace, seriesRemoteIdOf, type BoundSpaceOutcome } from "./boundEventSync.js";
import { followsSeriesCancelled } from "./boundEventMove.js";
import { readOpenSyncRecords } from "./boundEventOpenRecords.js";
import { resumedState, storedReadOf, syncTagOf, type SyncRecord } from "./boundEventSyncRecord.js";
import { getSyncRecord } from "./boundEventSyncRecordStore.js";
import {
  boundDayOf,
  boundEventFields,
  deletedVersionOf,
  notifyOverwritten,
  notifyReplaced,
  overwrittenVersionOf,
  tellCancelledChange,
} from "./boundEventOverwritten.js";
import { markSentDay, planDayPush, pushDay, type DayPlan } from "./boundEventDayPush.js";
import {
  adapterFor,
  calendarOf,
  holdFoundDeletion,
  isStoredVersion,
  retryPush,
  sentSnapshot,
  settle,
  settleRevision,
  sourceBindingOf,
  storeInMemberTenant,
  storeVersion,
  waitForDeletion,
  type BoundPushTarget,
  type ClaimedPush,
  type PushContext,
} from "./boundEventPushContext.js";
import {
  claimBoundEventPush,
  isCancelledPushCode,
  MEMBER_SUSPENDED_PUSH_CODE,
  recordBoundEventPushAttemptFailure,
  recordBoundEventPushWait,
  releaseBoundEventPush,
  listDetailFields,
  restoresDay,
} from "./boundEventPushStore.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { failureRecordOf, recordCalendarAccountFailure } from "./calendarAccountSyncJob.js";
import { syncWindow } from "./calendarSyncPass.js";
import {
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  getBoundEventRemoteStateOfSpaceEvent,
  listBoundEventRemoteStates,
  newSyncNonce,
  resolveCalendarSyncIds,
  type BoundRemoteEvent,
  type CalendarSyncIds,
  noteRefusedVersion,
} from "./calendarSyncStore.js";
import { changedEventFields, lostEventFields, mergeBoundEventFields, type EventMerge } from "./eventMerge.js";
import { MAX_EVENT_PUSH_ATTEMPTS, type CalendarEventPushResult } from "./eventPushJob.js";
import {
  endpointOf,
  exceptionFateOf,
  readPushedEvent,
  refOf,
  refuseHiddenWrite,
  type Endpoint,
} from "./eventPushEndpoint.js";
import { isRestoredDayCode } from "./eventPushStore.js";
import {
  awaitsMerge,
  baseFieldsOf,
  comparedFields,
  hasUnseenDetails,
  isSentRestore,
  localEventFields,
  mergedEtagOf,
  participantsOf,
  snapshotFields,
  snapshotOf,
} from "./remoteEventPatch.js";

/** The deadline of every adapter call of one push together. */
const BOUND_PUSH_TIMEOUT_MS = 2 * 60_000;
/** How much longer than its adapter deadline a push job holds the Event's lease. */
const BOUND_PUSH_LEASE_MARGIN_MS = 8 * 60_000;

const payloadSchema = z.strictObject({ eventItemId: z.uuid() });

export interface CalendarBoundEventPushOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's per-attempt job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  timeoutMs?: number;
}

type Plan =
  | { kind: "failed"; code: string }
  | { kind: "nothing" }
  /** The deletion of the source's copy is held. */
  | { kind: "held" }
  | DayPlan
  | { kind: "delete"; endpoint: Endpoint; state: BoundRemoteEvent; ids: CalendarSyncIds }
  | {
      kind: "update";
      endpoint: Endpoint;
      state: BoundRemoteEvent;
      ids: CalendarSyncIds;
      fields: RemoteEventFields;
      /** What the space has of the event by a run that stopped before `state` named it. */
      open: SyncRecord | null;
      /** The calendar takes no write: the push reads and merges, and ends when it has something to send. */
      isReadOnly: boolean;
    }
  /** The space lost the exception of `state` by a run that stopped, and has a change of the day since. */
  | { kind: "goneDay"; endpoint: Endpoint; state: BoundRemoteEvent; ids: CalendarSyncIds };

type Executable = Extract<Plan, { kind: "delete" | "update" | "goneDay" }>;

/** What the member's tenant did; `merge` and `remoteGone` wait for the space Event to take the provider's answer. */
type MemberResult =
  | { kind: "nothing" }
  | { kind: "held" }
  | DayPlan
  | { kind: "failed"; code: string }
  /** `recurrenceId`: the original start of the exception the provider holds, `null` for any other event. */
  | { kind: "sent"; recurrenceId: string | null }
  | { kind: "deleted" }
  | { kind: "conflict" }
  | {
      kind: "merge";
      plan: Extract<Executable, { kind: "update" }>;
      remote: RemoteEvent;
      merge: EventMerge;
      /** The values of the item that the merge takes, which the member is told. */
      replaced: ReplacedValue[];
    }
  /** The exception is gone and its series is not; the space takes its deletion. */
  | { kind: "remoteGone"; plan: Extract<Executable, { kind: "update" }>; isReset: boolean }
  /** The remote event is gone and the binding has another one with its UID by now, or the state of it is gone too. */
  | { kind: "replaced" }
  /** The series or single event `copy` is gone, which the sync has to decide on. */
  | { kind: "copyGone"; plan: Extract<Executable, { kind: "update" }>; copy: BoundRemoteEvent };

function isSeriesItem(item: ItemRow): boolean {
  return item.properties[EVENT_SERIES_ID_PROPERTY_KEY] === undefined;
}

/**
 * Runs in the space's scope, as a queue job of the space. A provider or unexpected failure is counted and rethrown so
 * the queue retries it, until `MAX_EVENT_PUSH_ATTEMPTS` make it `failed`; a write the provider cannot represent and a
 * merge the Event rules refuse are `failed` at once; a refused credential or grant also records the account's status
 * and Semp problem and waits. While the member's personal tenant is not active the push waits too, with nothing sent
 * and nothing recorded for the account.
 */
export async function handleCalendarBoundEventPushTask(
  pool: Pool,
  payload: unknown,
  options: CalendarBoundEventPushOptions = {},
): Promise<CalendarEventPushResult> {
  const { eventItemId } = payloadSchema.parse(payload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("The bound event push runs in the scope of a space");
  const spaceId = scope.tenantId;
  const timeoutMs = options.timeoutMs ?? BOUND_PUSH_TIMEOUT_MS;
  const leaseId = randomUUID();
  const prologue = await withTransaction(pool, async (client) => {
    const claim = await claimBoundEventPush(client, eventItemId, leaseId, timeoutMs + BOUND_PUSH_LEASE_MARGIN_MS);
    if (claim.kind !== "claimed") {
      // The running job queues this one again when it ends; the lease's end bounds the wait should it die.
      if (claim.kind === "leased") await enqueueCalendarBoundEventPush(client, eventItemId, claim.until);
      return claim;
    }
    const item = await readEvent(client, eventItemId);
    const target =
      item === null || claim.sourceBindingId === null
        ? null
        : await readTarget(client, spaceId, item, claim.sourceBindingId, claim.lastErrorCode);
    return { ...claim, item, target };
  });
  if (prologue.kind === "none") return { kind: "nothing" };
  if (prologue.kind === "leased") return { kind: "deferred" };
  const { item, target } = prologue;
  const claimed: ClaimedPush = {
    pool,
    spaceId,
    eventItemId,
    revision: prologue.desiredRevision,
    lastErrorCode: prologue.lastErrorCode,
    trashedInDatabaseId: item !== null && item.deletedAt !== null && isSeriesItem(item) ? item.databaseId : null,
    restored: item !== null && isRestoredDayCode(prologue.lastErrorCode) ? restoredDayOf(item) : null,
  };
  try {
    return await runPush(claimed, target, timeoutMs, options);
  } finally {
    await releasePush(pool, eventItemId, leaseId, prologue.desiredRevision);
  }
}

/** The occurrence item a push restores; `null` for one that is in the trash again. */
function restoredDayOf(item: ItemRow): ClaimedPush["restored"] {
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string" || item.deletedAt !== null) return null;
  return { databaseId: item.databaseId, seriesId, itemId: item.id, start: null };
}

async function readEvent(client: PoolClient, eventItemId: string): Promise<ItemRow | null> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  return events === null ? null : getItemById(client, events.id, eventItemId);
}

/** `null` when the binding the change was recorded under has no member any more. */
async function readTarget(
  client: PoolClient,
  spaceId: string,
  item: ItemRow,
  sourceBindingId: string,
  lastErrorCode: string | null,
): Promise<BoundPushTarget | null> {
  const masterId = boundMasterIdOf(item);
  const binding = await getSpaceEventBindingById(client, spaceId, sourceBindingId);
  if (binding === null || binding.userId === null) return null;
  const source = await getSourceOfTruthBinding(client, spaceId, masterId);
  return {
    item,
    series: isSeriesItem(item) ? null : await getItemById(client, item.databaseId, masterId),
    userId: binding.userId,
    privateDetails: binding.privateDetails,
    detailFields: await listDetailFields(client, item.id),
    masterId,
    bindingId: binding.id,
    calendarItemId: binding.calendarItemId,
    spaceZone: await getSystemTimezone(client),
    isSource: source?.id === binding.id,
    restoresDay: restoresDay(lastErrorCode),
    daysElsewhere: await listDaysElsewhere(client, masterId),
    record: await getSyncRecord(client, item.id, binding.id),
  };
}

async function runPush(
  claimed: ClaimedPush,
  target: BoundPushTarget | null,
  timeoutMs: number,
  options: CalendarBoundEventPushOptions,
): Promise<CalendarEventPushResult> {
  const { eventItemId } = claimed;
  if (target === null || !target.isSource) {
    logger.info({ eventItemId }, "Calendar bound event push dropped: its binding is not the Event's source of truth");
    if (target !== null && isCancelledPushCode(claimed.lastErrorCode)) await tellCancelled(claimed, target);
    return settle(claimed, "sent", null, { kind: "nothing" });
  }
  if (!(await hasActivePersonalTenant(claimed.pool, target.userId))) {
    logger.info({ eventItemId }, "Calendar bound event push waits: the tenant of its source's member is not active");
    const current = await withTransaction(claimed.pool, (client) =>
      recordBoundEventPushWait(client, eventItemId, claimed.revision, MEMBER_SUSPENDED_PUSH_CODE),
    );
    return current ? { kind: "waiting", code: MEMBER_SUSPENDED_PUSH_CODE } : { kind: "superseded" };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const context: PushContext = {
    ...claimed,
    target,
    window: syncWindow("UTC", new Date()),
    signal,
    adapters: options.adapters ?? CALENDAR_SYNC_ADAPTERS,
    opened: new Map(),
  };
  let accountItemId: string | null = null;
  try {
    const result = await executeInMemberTenant(context, (plan) => {
      if ("endpoint" in plan) accountItemId = plan.endpoint.account.accountItemId;
    });
    logger.info({ eventItemId, outcome: result.kind }, "Calendar bound event push finished");
    return result;
  } catch (error) {
    return await recordPushFailure(context, accountItemId, error, options.jobId ?? randomUUID());
  }
}

/**
 * The change is lost because the provider's deletion cancelled its Event. Whoever cancelled it tells so in the
 * transaction that deletes the calendar's state of the Event; while the state is there, that did not happen. The
 * notification names the Event, so a member who left the space gets none.
 */
async function tellCancelled({ pool, spaceId }: ClaimedPush, target: BoundPushTarget): Promise<void> {
  if ((await withTransaction(pool, (c) => getActiveSpaceMembership(c, spaceId, target.userId))) === null) return;
  await inPersonalTenantScopeOf(pool, target.userId, async () => {
    // Read before, in the space's tenant: the binding has ended, and no run writes a record of one that has.
    const open = await readOpenSyncRecords(pool, [target.calendarItemId]);
    await withTransaction(pool, async (client) => {
      const ids = await resolveCalendarSyncIds(client);
      const endpoint = ids === null ? null : await endpointOf(client, ids, target.calendarItemId);
      if (ids !== null && endpoint !== null) {
        await tellCancelledChange(client, calendarOf(ids, endpoint, spaceId), target, storedReadOf(open));
      }
    });
  });
}

/** Ends the job's lease and queues the push of a change recorded while it ran. A failure here never replaces the outcome. */
async function releasePush(pool: Pool, eventItemId: string, leaseId: string, revision: number): Promise<void> {
  try {
    await withTransaction(pool, async (client) => {
      if (await releaseBoundEventPush(client, eventItemId, leaseId, revision)) {
        await enqueueCalendarBoundEventPush(client, eventItemId);
      }
    });
  } catch (error) {
    logger.error({ eventItemId, errorName: errorName(error) }, "Calendar bound event push could not end its lease");
  }
}

/** The push's failure is what the queue must see, also when its status cannot be written. */
async function recordPushFailure(
  context: PushContext,
  accountItemId: string | null,
  error: unknown,
  jobId: string,
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId, revision } = context;
  const recording = async <T>(write: (client: PoolClient) => Promise<T>): Promise<T> => {
    try {
      return await withTransaction(pool, write);
    } catch (recordError) {
      logger.error(
        { eventItemId, errorName: errorName(recordError) },
        "Calendar bound event push could not record its failure",
      );
      throw error;
    }
  };
  if (error instanceof CalendarSyncWriteUnsupportedError) {
    await recording((client) => settleRevision(client, context, { status: "failed", errorCode: "unsupported" }));
    logger.warn({ eventItemId, errorName: errorName(error), code: "unsupported" }, "Calendar bound event push failed");
    return { kind: "failed", code: "unsupported" };
  }
  const failure = failureRecordOf(error, context.signal);
  // Provider errors can carry request details: only ids, the error's name and the fixed code are logged.
  logger.error(
    { eventItemId, errorName: errorName(error), code: failure.code },
    "Calendar bound event push attempt failed",
  );
  const attempts = await recording((client) =>
    recordBoundEventPushAttemptFailure(client, eventItemId, revision, failure.code),
  );
  if (attempts === null) return { kind: "superseded" };
  if (failure.status !== "error") {
    if (accountItemId !== null) {
      try {
        await inPersonalTenantScopeOf(pool, context.target.userId, () =>
          recordCalendarAccountFailure(pool, accountItemId, failure, jobId),
        );
      } catch (recordError) {
        logger.error(
          { accountItemId, errorName: errorName(recordError) },
          "Calendar bound event push could not record the account's failure",
        );
      }
    }
    return { kind: "waiting", code: failure.code };
  }
  if (attempts >= MAX_EVENT_PUSH_ATTEMPTS) {
    await recording((client) => settleRevision(client, context, { status: "failed", errorCode: failure.code }));
    return { kind: "failed", code: failure.code };
  }
  throw error;
}

// ---------------------------------------------------------------------------------------------------------------
// The member's tenant, then the space

/**
 * Plans and sends in the member's scope, then lets the space settle what it needs to: the provider's answer to a
 * conflict, and the push's outcome with the end of a trashed Event's bindings.
 */
async function executeInMemberTenant(
  context: PushContext,
  onPlan: (plan: Plan) => void,
): Promise<CalendarEventPushResult> {
  const { pool, target } = context;
  const plan = await inPersonalTenantScopeOf(pool, target.userId, () =>
    withTransaction(pool, (client) => planPush(client, context)),
  );
  onPlan(plan);
  if (plan.kind === "update" && (await lacksExcludedDay(context, plan))) return retryPush(context);
  const first =
    plan.kind === "update" || plan.kind === "delete" || plan.kind === "goneDay"
      ? await inPersonalTenantScopeOf(pool, target.userId, () => sendPlan(context, plan))
      : plan;
  switch (first.kind) {
    case "nothing":
      return settle(context, "sent", null, { kind: "nothing" });
    case "held":
      return waitForDeletion(context);
    case "failed":
      return settle(context, "failed", first.code, first);
    case "conflict":
      return settle(context, "conflict", "remoteConflict", { kind: "conflict" });
    case "sent":
      await markHeldDay(context, first.recurrenceId);
      if (plan.kind === "update") await forgetRestoredDay(context, plan);
      return settle(context, "sent", null, { kind: "sent", operation: "update" }, storedSeriesOf(context));
    case "deleted":
      return settle(context, "sent", null, { kind: "sent", operation: "delete" });
    case "remoteGone":
      return takeRemoteDeletion(context, first);
    case "replaced":
      return retryPush(context);
    case "copyGone":
      return holdFoundDeletion(context, first.plan, first.copy);
    case "merge":
      return takeRemoteVersion(context, first);
    default:
      return pushDay(context, first);
  }
}

/**
 * Whether the series was written since it was read and its `exceptionDates` are another list by now, as a push of one of
 * its days leaves it: that push writes the space first, so a day the space excludes or gives back is no longer changing.
 */
async function lacksExcludedDay(
  { pool, target: { item } }: PushContext,
  { state }: Extract<Plan, { kind: "update" }>,
): Promise<boolean> {
  if (seriesRemoteIdOf(state) !== null) return false;
  const current = await withTransaction(pool, (client) => getItemById(client, item.databaseId, item.id));
  if (current === null || current.version === item.version) return false;
  const list = (properties: Record<string, unknown>) => properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY] ?? null;
  return !isDeepStrictEqual(list(current.properties), list(item.properties));
}

/** For `settle`: the space series when it is what this push stored a version of. */
function storedSeriesOf({ target }: PushContext): { storedSeriesId: string | null } {
  return { storedSeriesId: isSeriesItem(target.item) ? target.masterId : null };
}

/**
 * The provider holds the exception of this push. An item that still has a day of its own was sent by a run that ended
 * before it marked it (`markSentDay`); every restore is marked, which takes its day off the series' list too.
 */
async function markHeldDay(context: PushContext, recurrenceId: string | null): Promise<void> {
  const { properties } = context.target.item;
  const isUnmarked = properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] != null || isRestoredDayCode(context.lastErrorCode);
  if (recurrenceId === null || !isUnmarked) return;
  await markSentDay(context, recurrenceId);
}

/**
 * The restore ends on what the provider has of the day, its exception or the series' own occurrence, so what a trash
 * kept of it is of no use from here on. A push that has a state to settle does this before, so that its repeat after a
 * stop does it too.
 */
async function forgetRestoredDay(context: PushContext, plan: Extract<Executable, { kind: "update" }>): Promise<void> {
  const key = keptDayKeyOf(context);
  if (!isRestoredDayCode(context.lastErrorCode) || key === null) return;
  await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, (client) => forgetKeptDay(client, key)),
  );
}

/** The kept day of an occurrence item of a series; `null` when the item names no day. */
function keptDayKeyOf({ spaceId, target }: PushContext): KeptDayKey | null {
  const day = boundDayOf(target.item.properties);
  return day === null ? null : { spaceTenantId: spaceId, spaceEventId: target.masterId, day };
}

async function planPush(client: PoolClient, context: PushContext): Promise<Plan> {
  const { target, spaceId, eventItemId } = context;
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return { kind: "nothing" };
  // The trash of the whole Event is sent also then: it deletes what may still be there, and ends the bindings.
  const isWholeTrash = target.item.id === target.masterId && target.item.deletedAt !== null;
  if (!isWholeTrash && !isCancelledPushCode(context.lastErrorCode)) {
    const { masterId, calendarItemId } = target;
    const copy = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, masterId, calendarItemId);
    if (copy?.goneSince !== undefined) return { kind: "held" };
  }
  const state = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, eventItemId, target.calendarItemId);
  if (state === null)
    return target.item.id === target.masterId ? { kind: "nothing" } : planDayPush(client, context, ids);
  const endpoint = await endpointOf(client, ids, state.calendarItemId);
  if (endpoint === null) return { kind: "nothing" };
  if (context.restored !== null && seriesRemoteIdOf(state) !== null) {
    context.restored.start = fieldsOf(state).recurrenceId;
  }
  if (target.item.deletedAt === null && seriesRemoteIdOf(state) !== null) {
    if (isCancelledPushCode(context.lastErrorCode)) return { kind: "loseDay", endpoint, ids };
    // The day is cancelled in the space, so no change of it but its restore goes over what the member has of it. An
    // exception that waits for a merge came after the day was cancelled, and the merge brings the day back.
    const isCancelled = target.item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true && !target.restoresDay;
    if (isCancelled && !awaitsMerge(state)) {
      const { item, series, privateDetails } = target;
      const isOfSeries = series !== null && followsSeriesCancelled(item, series, privateDetails);
      return isOfSeries ? { kind: "nothing" } : { kind: "loseDay", endpoint, ids };
    }
  }
  const open = openRecordOf(target, state);
  if (open?.isGone === true) return { kind: "goneDay", endpoint, state, ids };
  // The space does not have the day as the member does, which the next pass settles: a write now would replace it unseen.
  // One that a move left to a merge is read first, and one that a stopped run settled is settled.
  if (dayBaseOf(state) !== null && !awaitsMerge(state) && open?.wasSource !== true) {
    return { kind: "awaitException", endpoint, ids };
  }
  if (target.item.deletedAt !== null) return { kind: "delete", endpoint, state, ids };
  const calendar = await getItemById(client, ids.calendarsDatabaseId, state.calendarItemId);
  // Without a stored ETag the provider is read first, and only a write then ends the push.
  const isReadOnly = calendar?.properties.readOnly === true;
  if (isReadOnly && state.etag !== null) return { kind: "failed", code: "calendarNotWritable" };
  const compared = open === null ? await comparedState(client, context, state) : state;
  const fields = boundEventFields(target, compared);
  return fields === null
    ? { kind: "failed", code: "invalidEvent" }
    : { kind: "update", endpoint, state: compared, ids, fields, open, isReadOnly };
}

/** What the space has of the Event that `state` does not name, by a run that stopped before it stored that. */
function openRecordOf({ record }: BoundPushTarget, state: BoundRemoteEvent): SyncRecord | null {
  return record !== null && record.tag === syncTagOf(state) ? record : null;
}

/**
 * The state the Event is compared with: `state`, or for a cancelled day that is restored while the calendar has an
 * exception of it, what the calendar's own series gives the day. That exception was never written into the space, so the
 * push reads it and merges the two. One that an earlier run of the restore sent is the space's own, and is compared as
 * any other version a push stored.
 */
async function comparedState(
  client: PoolClient,
  { target: { item, series, restoresDay: isRestore }, spaceId }: PushContext,
  state: BoundRemoteEvent,
): Promise<BoundRemoteEvent> {
  const { recurrenceId } = fieldsOf(state);
  const isCancelled = item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  if (!isRestore || !isCancelled || awaitsMerge(state) || isSentRestore(state)) return state;
  if (series === null || recurrenceId === null) return state;
  const master = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, series.id, state.calendarItemId);
  if (master === null) return state;
  const base = asMergeBase(ownSeriesFieldsOn(fieldsOf(master), recurrenceId), fieldsOf(state));
  return { ...state, etag: null, baseSnapshot: { ...state.baseSnapshot, fields: base } };
}

async function sendPlan(context: PushContext, plan: Executable): Promise<MemberResult> {
  if (plan.kind === "goneDay") return endGoneDay(context, plan);
  return plan.kind === "delete" ? deleteRemote(context, plan) : updateRemote(context, plan);
}

/**
 * The state of an exception that the space lost already goes when the provider has none either, and the change starts over
 * as one of a day without an exception. One the provider has again is a new one, which a pass brings, but goes with a day
 * in the trash.
 */
async function endGoneDay(context: PushContext, plan: Extract<Executable, { kind: "goneDay" }>): Promise<MemberResult> {
  const { state, endpoint, ids } = plan;
  const remote = await readRemoteVersion(context, plan, await adapterFor(context, endpoint));
  if (remote !== null && context.target.item.deletedAt !== null)
    return deleteRemote(context, { ...plan, kind: "delete" });
  if (remote !== null) return { kind: "awaitException", endpoint, ids };
  await storeInMemberTenant(context, plan, async (client) => {
    const { calendarItemId, remoteId } = state;
    // A pass can have stored a version of an exception that came back since the provider was read.
    const [current] = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
    if (current?.nonce !== state.nonce) return;
    await tellOpenRecord(client, context, plan);
    await deleteBoundEventRemoteStates(client, calendarItemId, [remoteId]);
  });
  return { kind: "replaced" };
}

/** Tells the value that a run took and stopped before it told it, before the state it is known by goes. */
async function tellOpenRecord(
  client: PoolClient,
  { target, spaceId, eventItemId }: PushContext,
  { state, endpoint, ids }: Pick<Extract<Executable, { kind: "goneDay" }>, "state" | "endpoint" | "ids">,
): Promise<void> {
  const open = openRecordOf(target, state);
  if (open === undefined || open === null) return;
  const calendar = calendarOf(ids, endpoint, spaceId);
  const { name } = lastFieldsOf(state);
  if (open.replaced !== null) await notifyReplaced(client, calendar, [{ eventItemId, name, values: open.replaced }]);
  if (!open.isNoticeDue) return;
  const version = open.isGone ? deletedVersionOf(state) : overwrittenVersionOf(state);
  await notifyOverwritten(client, calendar, eventItemId, name, version);
}

async function deleteRemote(
  context: PushContext,
  plan: Extract<Executable, { kind: "delete" }>,
): Promise<MemberResult> {
  const { state } = plan;
  const isException = seriesRemoteIdOf(state) !== null;
  const isDeleted = isException ? await deleteException(context, plan) : await deleteWhole(context, plan);
  if (!isDeleted) return { kind: "conflict" };
  const current = await storeInMemberTenant(context, plan, async (client) => {
    await tellOpenRecord(client, context, plan);
    if (isException) {
      await deleteBoundEventRemoteStates(client, state.calendarItemId, [state.remoteId]);
    } else {
      await deleteBoundEventRemoteStatesOfSeries(client, state.calendarItemId, state.remoteId);
    }
    return getBoundEventRemoteStateOfSpaceEvent(client, context.spaceId, context.eventItemId, state.calendarItemId);
  });
  // A sync pass gave the Event the remote event that replaced the deleted one meanwhile, which has to go as well.
  return current === null ? { kind: "deleted" } : { kind: "replaced" };
}

/** Deletes a series or single Event at the provider; `false` when it changed there twice meanwhile. */
async function deleteWhole(
  context: PushContext,
  { endpoint, state }: Extract<Executable, { kind: "delete" }>,
): Promise<boolean> {
  const adapter = await adapterFor(context, endpoint);
  if (await deleteUnlessChanged(context, endpoint, adapter, refOf(state))) return true;
  // Changed at the provider since: a trash here still means the Event goes, at its current version.
  const current = await adapter.getEvent(endpoint.remote, refOf(state), {
    window: context.window,
    signal: context.signal,
  });
  return current === null || (await deleteUnlessChanged(context, endpoint, adapter, current));
}

/**
 * Deletes an exception at the provider, at the version whose own values were kept (`keepDay`) in a transaction that
 * ended before; `false` when it changed there twice meanwhile. One the provider has no more counts as deleted, also when
 * the series has its day again: the provider could refuse a deletion at the stored ETag. Without a stored ETag it cannot,
 * so the deletion is sent all the same and takes the day off; a repeated one changes nothing.
 */
async function deleteException(context: PushContext, plan: Extract<Executable, { kind: "delete" }>): Promise<boolean> {
  const { endpoint, state } = plan;
  const adapter = await adapterFor(context, endpoint);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = await adapter.getEvent(endpoint.remote, refOf(state), {
      window: context.window,
      signal: context.signal,
    });
    await keepDay(context, plan, current);
    if (current === null && state.etag !== null) return true;
    if (await deleteUnlessChanged(context, endpoint, adapter, current ?? refOf(state))) return true;
  }
  return false;
}

/** `false` when the provider has another version than `ref` names. */
async function deleteUnlessChanged(
  { signal }: PushContext,
  { remote }: Endpoint,
  adapter: CalendarSyncAdapter,
  ref: RemoteEventRef,
): Promise<boolean> {
  try {
    await adapter.deleteEvent(remote, ref, signal);
    return true;
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    return false;
  }
}

/**
 * Keeps the member's version of the day before the trash deletes it, for the restore: `current`, the provider's, or
 * without one the stored version, unless the day is kept already, by an earlier run that read a newer one. Nothing of an
 * exception whose details nobody has seen, or that hides them.
 */
async function keepDay(
  context: PushContext,
  plan: Extract<Executable, { kind: "delete" }>,
  current: RemoteEvent | null,
): Promise<void> {
  const { state, endpoint } = plan;
  const key = keptDayKeyOf(context);
  if (key === null || hasUnseenDetails(state) || current?.detailsHidden === true) return;
  const kept = current?.fields ?? lastFieldsOf(state);
  const base = comparedBaseOf(state, kept);
  const { item, spaceZone } = context.target;
  const row = {
    ...key,
    accountItemId: endpoint.account.accountItemId,
    kept,
    base,
    trashed: localEventFields(item.properties, spaceZone, true) ?? base,
    component: current?.component ?? null,
    nonce: newSyncNonce(),
  };
  await storeInMemberTenant(context, plan, (client) => keepBoundDay(client, row, { onlyIfMissing: current === null }));
}

async function updateRemote(
  context: PushContext,
  plan: Extract<Executable, { kind: "update" }>,
): Promise<MemberResult> {
  const { endpoint, state, fields } = plan;
  const adapter = await adapterFor(context, endpoint);
  if (plan.open !== null) {
    const remote = await readRemoteVersion(context, plan, adapter);
    if (remote === null) return remoteGoneOf(context, plan, adapter);
    const resumed = resumedPlan(context, plan, plan.open, remote);
    return resumed === null
      ? { kind: "failed", code: "invalidEvent" }
      : mergeOf({ ...plan, fields: resumed.fields }, remote, resumed.state);
  }
  const base = baseFieldsOf(snapshotFields(state.baseSnapshot));
  const nothingToSend = changedEventFields(base, fields).length === 0;
  // Without a stored ETag the write is not conditional, and with one it may replace details that nobody has seen, so the
  // provider's version is read first.
  if (nothingToSend || state.etag === null || hasUnseenDetails(state)) {
    const remote = await readRemoteVersion(context, plan, adapter);
    if (remote === null) return remoteGoneOf(context, plan, adapter);
    if (!isStoredVersion(remote, state)) return mergeOf(plan, remote);
    if (nothingToSend) return { kind: "sent", recurrenceId: base.recurrenceId };
    if (remote.detailsHidden === true) refuseHiddenWrite();
  }
  if (plan.isReadOnly) return { kind: "failed", code: "calendarNotWritable" };
  let ref;
  try {
    ref = await adapter.putEvent(endpoint.remote, { ref: refOf(state), fields, base }, context.signal);
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    const remote = await readRemoteVersion(context, plan, adapter);
    return remote === null ? remoteGoneOf(context, plan, adapter) : mergeOf(plan, remote);
  }
  await storeInMemberTenant(context, plan, (client) =>
    storeVersion(client, state, {
      calendarItemId: state.calendarItemId,
      remoteId: ref.remoteId,
      href: ref.href ?? state.href,
      etag: ref.etag,
      baseSnapshot: sentSnapshot(context, {
        fields,
        seriesRemoteId: seriesRemoteIdOf(state),
        ...participantsOf(state.baseSnapshot),
      }),
    }),
  );
  return { kind: "sent", recurrenceId: fields.recurrenceId };
}

/**
 * The state as the run that wrote the open record would have stored it, by the version the provider has now (`null`
 * without one), and the Event's fields next to it: what the push of a change merges against.
 */
function resumedPlan(
  { target, spaceId }: PushContext,
  { state }: Pick<Extract<Executable, { kind: "update" }>, "state">,
  open: SyncRecord,
  version: RemoteEvent | null,
): { state: BoundRemoteEvent; fields: RemoteEventFields } | null {
  const { item, series, spaceZone, privateDetails, daysElsewhere } = target;
  const scope = { series: (series ?? item).properties, spaceZone, privateDetails, daysElsewhere };
  const resumed = resumedState(open, state, { version, item, scope, spaceId, ownDay: null, series: null });
  const fields = boundEventFields(target, resumed.state);
  return fields === null ? null : { state: resumed.state, fields };
}

function readRemoteVersion(
  context: PushContext,
  { endpoint, state }: Pick<Executable, "endpoint" | "state">,
  adapter: CalendarSyncAdapter,
): Promise<RemoteEvent | null> {
  return readPushedEvent(adapter, endpoint.remote, state, context);
}

/**
 * What the deletion of the remote event means. The push decides it for an exception of a series the provider still has:
 * the occurrence comes back as its series has it, or its day is cancelled. Any other deletion may be a move, so the pass
 * decides it: that of a series or single event, also when an exception is found gone with its series. When a pass gave
 * the binding the event that replaced it,
 * or deleted its state, the push starts over with what is there by now. So does the restore of a day whose cancellation
 * was sent by a push that ended before it deleted the state: without the state it is sent as a new exception. The same
 * holds for the restore of a day that was cancelled in the space when the exception went back to its series.
 */
async function remoteGoneOf(
  context: PushContext,
  plan: Extract<Executable, { kind: "update" }>,
  adapter: CalendarSyncAdapter,
): Promise<MemberResult> {
  const { calendarItemId, remoteId, baseSnapshot } = plan.state;
  const { current, series } = await withTransaction(context.pool, async (client) => {
    const { spaceId, eventItemId } = context;
    const state = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, eventItemId, calendarItemId);
    // A pass that gave the binding another series meanwhile left the exception to this push, under that series.
    const seriesRemoteId = seriesRemoteIdOf(state ?? plan.state);
    const states =
      seriesRemoteId === null ? [] : await listBoundEventRemoteStates(client, [calendarItemId], [seriesRemoteId]);
    return { current: state, series: states[0] };
  });
  if (current !== null && current.remoteId !== remoteId) return { kind: "replaced" };
  const fate =
    seriesRemoteIdOf(plan.state) === null
      ? "seriesGone"
      : await exceptionFateOf(context, adapter, plan.endpoint, { baseSnapshot }, series);
  // A cancelled item is no occurrence that the series could have back: the space's series may lack the day.
  const isCancelled = context.target.item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  const isSentAnew = fate === "cancelled" || (fate === "reset" && isCancelled);
  if (isSentAnew && series !== undefined && isRestoredDayCode(context.lastErrorCode)) {
    await storeInMemberTenant(context, plan, async (client) => {
      await tellOpenRecord(client, context, plan);
      await deleteBoundEventRemoteStates(client, calendarItemId, [remoteId]);
    });
    return { kind: "replaced" };
  }
  if (fate !== "seriesGone") return { kind: "remoteGone", plan, isReset: fate === "reset" };
  return current === null ? { kind: "replaced" } : { kind: "copyGone", plan, copy: series ?? current };
}

/** The provider's version merged against that of `state`; the provider wins what changed on both sides. */
function mergeOf(
  plan: Extract<Executable, { kind: "update" }>,
  remote: RemoteEvent,
  state: BoundRemoteEvent = plan.state,
): MemberResult {
  const base = comparedFields(state.baseSnapshot, remote, { ...plan.fields }, false);
  const merge = mergeBoundEventFields(base, plan.fields, remote.fields);
  const taken = { before: plan.fields, after: merge.fields, madeOn: baseFieldsOf(base) };
  const replaced = merge.overwritten.length === 0 ? [] : replacedValues(taken);
  return { kind: "merge", plan, remote, merge, replaced };
}

/**
 * The provider deleted an exception of the series while a change of its day was waiting: the deletion wins, as the
 * calendar sync applies it. The member is told when that lost their change. One set back to its series keeps a change the
 * member made since the push read it for that change's own push.
 */
async function takeRemoteDeletion(
  context: PushContext,
  { plan, isReset }: Extract<MemberResult, { kind: "remoteGone" }>,
): Promise<CalendarEventPushResult> {
  const { state } = plan;
  const known = (plan.open === null ? null : resumedPlan(context, plan, plan.open, null)) ?? plan;
  const overwritten = lostEventFields(baseFieldsOf(snapshotFields(known.state.baseSnapshot)), known.fields);
  const applied = await applyBoundChangeInSpace(
    context.pool,
    { kind: "cancel", live: { row: state, binding: sourceBindingOf(context) }, isReset },
    { mergeOfRevision: context.revision, takesWaiting: overwritten.length > 0 },
  );
  if (applied.kind === "ended") return settle(context, "sent", null, { kind: "nothing" });
  if (applied.kind === "pendingPush") return { kind: "superseded" };
  const { reset, resumed } = applied.kind === "applied" ? applied : {};
  const calendar = calendarOf(plan.ids, plan.endpoint, context.spaceId);
  await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      await deleteBoundEventRemoteStates(client, state.calendarItemId, [state.remoteId]);
      await notifyReplaced(client, calendar, applied.kind === "applied" ? (applied.replaced ?? []) : []);
      if ((overwritten.length > 0 && reset !== "earlier") || resumed?.isNoticeDue === true) {
        const values = isReset ? valuesOf(plan.fields, overwritten) : [];
        const version = deletedVersionOf(state);
        await notifyOverwritten(client, calendar, context.eventItemId, plan.fields.name, version, values);
      }
    }),
  );
  // The occurrence set back to its series has no push state to settle.
  if (reset === "done") {
    await forgetRestoredDay(context, plan);
    return { kind: "merged", overwritten };
  }
  if (reset === "earlier") return settle(context, "sent", null, { kind: "nothing" });
  return settle(context, "sent", null, { kind: "merged", overwritten });
}

/**
 * Stores the version `remote` that a merge read, or with `ref` and `fields` the one it wrote; the ETag by
 * `mergedEtagOf`. The caller holds the guard.
 */
async function storeMerged(
  client: PoolClient,
  state: BoundRemoteEvent,
  remote: RemoteEvent,
  { ref, fields }: { ref: PutRemoteEventResult; fields: RemoteEventFields },
): Promise<void> {
  const { calendarItemId, remoteId } = state;
  const [current = state] = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
  await storeVersion(client, state, {
    calendarItemId,
    remoteId: ref.remoteId,
    href: ref.href ?? remote.href,
    etag: mergedEtagOf(remote, current, ref.etag),
    baseSnapshot: snapshotOf({ ...remote, fields }),
  });
}

/**
 * Applies the provider's changes to the space Event, then stores the provider's version as the base and sends what the
 * merge keeps of the local change. A conflict on that second write leaves the push `conflict`. When the member changed
 * the Event again since the push read it, nothing is written: the push of that change merges.
 */
async function takeRemoteVersion(
  context: PushContext,
  result: Extract<MemberResult, { kind: "merge" }>,
): Promise<CalendarEventPushResult> {
  const { plan, remote, merge, replaced } = result;
  const { state, endpoint } = plan;
  // A rule the provider changed takes no day away that the calendar has an exception of.
  // The merge stores the provider's version, which no pass reads again, so it restates the facts too.
  const { exceptionDays, calendarFacts } = await inPersonalTenantOf(
    context.pool,
    context.target.userId,
    async (client) => ({
      exceptionDays: exceptionDaysOf(state, await listBoundEventRemoteStates(client, [state.calendarItemId])),
      calendarFacts: await readSeriesCopyFacts(client, plan.ids, state, remote),
    }),
  );
  let applied: BoundSpaceOutcome;
  try {
    applied = await applyBoundChangeInSpace(
      context.pool,
      { kind: "update", live: { row: state, binding: sourceBindingOf(context) }, event: remote },
      {
        mergeOfRevision: context.revision,
        exceptionDays,
        calendarFacts,
        replaces: replaced,
        takesWaiting: merge.overwritten.length > 0 && replaced.length === 0,
      },
    );
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
      storeInMemberTenant(context, plan, (client) => noteRefusedVersion(client, state, snapshotOf(remote))),
    );
    return settle(context, "failed", "invalidEvent", { kind: "failed", code: "invalidEvent" });
  }
  if (applied.kind === "ended") return settle(context, "sent", null, { kind: "nothing" });
  if (applied.kind === "pendingPush") return { kind: "superseded" };
  const isNoticeDue = applied.kind === "applied" && applied.resumed?.isNoticeDue === true;
  // With what an earlier run replaced and could not tell.
  const carried = applied.kind === "applied" ? (applied.replaced ?? []).flatMap((notice) => notice.values) : [];
  const values = carried.length === 0 ? replaced : carried;
  const needsPush = changedEventFields(remote.fields, merge.fields).length > 0;
  const outcome = await inPersonalTenantScopeOf(context.pool, context.target.userId, async () => {
    await storeInMemberTenant(context, plan, async (client) => {
      await storeMerged(client, state, remote, { ref: remote, fields: remote.fields });
      const calendar = calendarOf(plan.ids, endpoint, context.spaceId);
      if (merge.overwritten.length > 0 || isNoticeDue || values.length > 0) {
        // Without an ETag the version has no name of its own.
        const version = remote.etag === null ? `overwritten:${randomUUID()}` : overwrittenVersionOf(remote);
        await notifyOverwritten(client, calendar, context.eventItemId, merge.fields.name, version, values);
      }
    });
    if (!needsPush) return "sent" as const;
    if (plan.isReadOnly) return "readOnly" as const;
    if (remote.detailsHidden === true) refuseHiddenWrite();
    const adapter = await adapterFor(context, endpoint);
    let ref;
    try {
      ref = await adapter.putEvent(
        endpoint.remote,
        {
          ref: refOf({ ...state, remoteId: remote.remoteId, href: remote.href, etag: remote.etag }),
          fields: merge.fields,
          base: remote.fields,
        },
        context.signal,
      );
    } catch (error) {
      if (!(error instanceof CalendarSyncEventConflictError)) throw error;
      return "conflict" as const;
    }
    await storeInMemberTenant(context, plan, (client) =>
      storeMerged(client, state, remote, { ref, fields: merge.fields }),
    );
    return "sent" as const;
  });
  await markHeldDay(context, remote.fields.recurrenceId);
  if (outcome === "sent") await forgetRestoredDay(context, plan);
  const stored = storedSeriesOf(context);
  if (outcome === "readOnly") {
    const code = "calendarNotWritable";
    return settle(context, "failed", code, { kind: "failed", code }, stored);
  }
  return outcome === "conflict"
    ? settle(context, "conflict", "remoteConflict", { kind: "conflict" }, stored)
    : settle(context, "sent", null, { kind: "merged", overwritten: merge.overwritten }, stored);
}
