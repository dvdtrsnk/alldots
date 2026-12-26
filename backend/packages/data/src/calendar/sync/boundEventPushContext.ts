// What the steps of one push of a space Event's change share (`boundEventPushJob.ts`, `boundEventDayPush.ts`): the claimed
// change, the adapters it opened, the store of a result in the member's tenant and the end of the push in the space.
import type { Pool, PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { runItemUpdatePreLockHooks } from "../../chokePoint/hooks.js";
import { getItemById, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { endSpaceEventBindingsById, lockActiveEventBindings } from "../calendarBindingStore.js";
import { exceptionDatesWithout, listedStartOf, writeExceptionDates } from "../cancelledOccurrences.js";
import { logger } from "../logger.js";
import { EVENT_EXCEPTION_DATES_PROPERTY_KEY, type LocalStart } from "../syncedEventFields.js";
import type { CalendarSyncAdapter, CalendarSyncAdapterRegistry, CalendarSyncWindow, RemoteEvent } from "./adapter.js";
import type { OverwritingCalendar, PushedSpaceEvent } from "./boundEventOverwritten.js";
import {
  recordBoundEventPushOutcome,
  recordBoundEventPushWait,
  REMOTE_GONE_PUSH_CODE,
  restartBoundSeriesDayAttempts,
  type BoundEventPushOutcome,
} from "./boundEventPushStore.js";
import { withoutPairedCopy } from "./boundEventCopy.js";
import { seriesRemoteIdOf, type BoundBinding } from "./boundEventSync.js";
import type { SyncRecord } from "./boundEventSyncRecord.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { openCalendarSyncAdapter } from "./calendarAccountSyncJob.js";
import {
  listBoundEventRemoteStates,
  updateBoundEventRemoteState,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import type { CalendarEventPushResult } from "./eventPushJob.js";
import type { Endpoint } from "./eventPushEndpoint.js";
import { isRestoredDayCode } from "./eventPushStore.js";
import { holdDeletion } from "./heldDeletions.js";
import { hasUnseenDetails, snapshotOf, withSentRestore } from "./remoteEventPatch.js";

/** How long storing a result waits for the account's guard (a running sync pass) before the attempt is retried. */
const BOUND_PUSH_GUARD_WAIT_MS = 30_000;

/** Where the claimed change goes: the Event and the source of truth binding it was recorded under. */
export interface BoundPushTarget extends PushedSpaceEvent {
  userId: string;
  masterId: string;
  bindingId: string;
  calendarItemId: string;
  /** Whether the binding is the Event's active source: a change of any other reaches no provider. */
  isSource: boolean;
  /** What the space last recorded of the Event for the binding, before the member's tenant was read. */
  record: SyncRecord | null;
}

/** The revision the job claimed. */
export interface ClaimedPush {
  pool: Pool;
  spaceId: string;
  eventItemId: string;
  revision: number;
  /** The code an earlier run, the change itself or the Event's cancellation left on the claimed revision. */
  lastErrorCode: string | null;
  /** The database of the Event when the prologue read a series master or single Event in the trash, `null` otherwise. */
  trashedInDatabaseId: string | null;
  /**
   * The occurrence item this push restores, `null` for any other push. `start`: the start it stands for in the calendar,
   * set once the push knows it.
   */
  restored: { databaseId: string; seriesId: string; itemId: string; start: LocalStart | null } | null;
}

export interface PushContext extends ClaimedPush {
  target: BoundPushTarget;
  window: CalendarSyncWindow;
  signal: AbortSignal;
  adapters: CalendarSyncAdapterRegistry;
  opened: Map<string, CalendarSyncAdapter>;
}

export function calendarOf(ids: CalendarSyncIds, endpoint: Endpoint, spaceId: string): OverwritingCalendar {
  return { ids, calendarItemId: endpoint.calendarItemId, accountItemId: endpoint.account.accountItemId, spaceId };
}

/** The source of truth binding the change goes through, as the sync of a bound Event takes it. */
export function sourceBindingOf({ spaceId, target }: PushContext): BoundBinding {
  return {
    spaceId,
    userId: target.userId,
    privateDetails: target.privateDetails,
    masterEventId: target.masterId,
    bindingId: target.bindingId,
    role: "sourceOfTruth",
  };
}

export async function adapterFor(context: PushContext, endpoint: Endpoint): Promise<CalendarSyncAdapter> {
  const key = endpoint.account.accountItemId;
  const opened = context.opened.get(key);
  if (opened) return opened;
  const adapter = await openCalendarSyncAdapter(context.pool, endpoint.account, context.adapters);
  context.opened.set(key, adapter);
  return adapter;
}

/**
 * Stores a result in the member's tenant under the account's guard and the calendar's share lock, the order a sync
 * pass takes them in. `write` returns the rows it changed, which is none when the binding ended meanwhile and the
 * sync deleted the state.
 */
export async function storeInMemberTenant<T>(
  context: PushContext,
  plan: { endpoint: Endpoint; ids: CalendarSyncIds },
  write: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(context.pool, async (client) => {
    await lockCalendarAccountSync(client, plan.endpoint.account.accountItemId, { maxWaitMs: BOUND_PUSH_GUARD_WAIT_MS });
    await lockItemForShare(client, plan.ids.calendarsDatabaseId, plan.endpoint.calendarItemId);
    return write(client);
  });
}

/**
 * Stores the version of `state` the provider holds. Nothing is stored for an exception a pass left behind under another
 * series since the push read it (`isLeftBehind`): the provider deleted it after that version. `keepsNonce` as in
 * `updateBoundEventRemoteState`.
 */
export async function storeVersion(
  client: PoolClient,
  state: BoundRemoteEvent,
  version: Parameters<typeof updateBoundEventRemoteState>[1],
  { keepsNonce = false }: { keepsNonce?: boolean } = {},
): Promise<void> {
  const [current] = await listBoundEventRemoteStates(client, [state.calendarItemId], [state.remoteId]);
  if (current === undefined || seriesRemoteIdOf(current) !== seriesRemoteIdOf(state)) return;
  await updateBoundEventRemoteState(client, version, { keepsNonce });
}

/** The snapshot of `event`, the version this push sent. */
export function sentSnapshot({ lastErrorCode }: PushContext, event: Parameters<typeof snapshotOf>[0]) {
  const snapshot = snapshotOf(event);
  return isRestoredDayCode(lastErrorCode) ? withSentRestore(snapshot) : snapshot;
}

/**
 * Whether the provider still holds the version the member's tenant stored; without an ETag its content tells. One whose
 * details are seen for the first time is another version, also with the stored ETag.
 */
export function isStoredVersion(remote: RemoteEvent, state: BoundRemoteEvent): boolean {
  if (hasUnseenDetails(state) && remote.detailsHidden !== true) return false;
  return remote.etag === null
    ? isDeepStrictEqual(snapshotOf(remote), withoutPairedCopy(state.baseSnapshot))
    : remote.etag === state.etag;
}

/** The change waits until a pass decided the held deletion of the source's copy, with no attempt counted. */
export async function waitForDeletion(context: PushContext): Promise<CalendarEventPushResult> {
  const { pool, eventItemId, revision } = context;
  const waits = await withTransaction(pool, (client) =>
    recordBoundEventPushWait(client, eventItemId, revision, REMOTE_GONE_PUSH_CODE),
  );
  return waits ? { kind: "waiting", code: REMOTE_GONE_PUSH_CODE } : { kind: "superseded" };
}

/**
 * The push found the source's copy of the Event deleted, `copy` being its series or single event: holds the deletion and
 * waits for the pass that decides it. The wait is recorded first: a run that stops before the mark leaves the push to the
 * account's next pass, after which it finds the copy deleted again.
 */
export async function holdFoundDeletion(
  context: PushContext,
  plan: { endpoint: Endpoint; ids: CalendarSyncIds },
  copy: BoundRemoteEvent,
): Promise<CalendarEventPushResult> {
  const result = await waitForDeletion(context);
  if (result.kind === "superseded") return result;
  const isHeld = await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, (client) => holdDeletion(client, copy)),
  );
  // Another event took the place of the deleted one meanwhile, or the binding ended.
  return isHeld ? result : retryPush(context);
}

/** The change waits on and is queued again, for what the member's tenant and the space hold by now. */
export async function retryPush({ pool, eventItemId }: PushContext): Promise<CalendarEventPushResult> {
  await withTransaction(pool, (client) => enqueueCalendarBoundEventPush(client, eventItemId));
  return { kind: "superseded" };
}

/**
 * Records the claimed revision's outcome; `false` when a newer change was recorded meanwhile, whose push settles then.
 * With the settled trash of a series master or single Event, every active binding of it ends, whoever's: the space no
 * longer shows the meeting, so each member's next pass makes their copy a personal Event again. The bindings are
 * locked before the Event, the order a member's sync takes them in, and an Event restored meanwhile keeps them.
 */
export async function settleRevision(
  client: PoolClient,
  claimed: ClaimedPush,
  outcome: BoundEventPushOutcome,
): Promise<boolean> {
  const { spaceId, eventItemId, revision, trashedInDatabaseId, restored } = claimed;
  if (restored !== null) return settleRestore(client, claimed, restored, outcome);
  if (trashedInDatabaseId === null) {
    return recordBoundEventPushOutcome(client, eventItemId, revision, outcome);
  }
  const bindingIds = await lockActiveEventBindings(client, spaceId, eventItemId);
  await lockItemForShare(client, trashedInDatabaseId, eventItemId);
  const item = await getItemById(client, trashedInDatabaseId, eventItemId);
  const current = await recordBoundEventPushOutcome(client, eventItemId, revision, outcome);
  if (current && item?.deletedAt != null) await endSpaceEventBindingsById(client, spaceId, bindingIds);
  return current;
}

/**
 * The end of the push of a restore: the entry of the start the item stands for leaves the series' list, also when the day
 * was not written. The series is locked first, as a write of it takes its row before the push's.
 */
async function settleRestore(
  client: PoolClient,
  { eventItemId, revision }: ClaimedPush,
  { databaseId, seriesId, itemId, start }: NonNullable<ClaimedPush["restored"]>,
  outcome: BoundEventPushOutcome,
): Promise<boolean> {
  const database = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (database === null) return recordBoundEventPushOutcome(client, eventItemId, revision, outcome);
  await runItemUpdatePreLockHooks(EVENTS_MODULE_ID, {
    client,
    database,
    itemId: seriesId,
    patch: { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: null },
  });
  const series = await lockItemById(client, databaseId, seriesId);
  const current = await recordBoundEventPushOutcome(client, eventItemId, revision, outcome);
  const item = await getItemById(client, databaseId, itemId);
  if (!current || series === null || series.deletedAt !== null || item === null || item.deletedAt !== null) {
    return current;
  }
  const left = start ?? listedStartOf(item.properties, series.properties);
  if (left !== null) await writeExceptionDates(client, series, exceptionDatesWithout(series.properties, left));
  return current;
}

/**
 * Ends the push. `storedSeriesId` is the space series whose version at the provider the push stored: the days of it that
 * were refused for the former one start their attempts again.
 */
export async function settle(
  claimed: ClaimedPush,
  status: BoundEventPushOutcome["status"],
  errorCode: string | null,
  result: CalendarEventPushResult,
  { storedSeriesId = null }: { storedSeriesId?: string | null } = {},
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId } = claimed;
  const current = await withTransaction(pool, async (client) => {
    if (storedSeriesId !== null) await restartBoundSeriesDayAttempts(client, storedSeriesId);
    return settleRevision(client, claimed, { status, errorCode });
  });
  if (status === "failed") {
    logger.warn({ eventItemId, code: errorCode }, "Calendar bound event push failed");
  }
  return current ? result : { kind: "superseded" };
}
