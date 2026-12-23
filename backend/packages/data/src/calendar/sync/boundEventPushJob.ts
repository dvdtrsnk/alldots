// The push of a space Event's change to the account calendar it is bound to (task `calendarBoundEventPush`). The job is
// queued in the space and starts there: a short transaction takes the lease and reads the Event and its source of truth
// binding. A change recorded under another binding than that one reaches no provider: the member it was made under no
// longer holds the source, and the one who does never made it. The provider is reached in the binding member's personal
// tenant, the only tenant whose scope can open the account's credential: a transaction there plans the push from the
// member's `bound_event_remote_state`, the adapter calls run with no transaction open, and the provider's answer is
// stored in a transaction of its own under the account's guard. The outcome is recorded in the space in a last
// transaction. A retry after a failure between the scopes finds the stored snapshot equal to the Event's fields and
// writes the provider nothing more, so a revision reaches the provider at most once. It then reads the provider's
// version, as a sync pass that met the waiting change left the provider's own change to this push.
//
// What is sent is the Event's content as the member's calendar holds it: the member's personal values never are
// (`alertMinutes` stays as the snapshot has it), and with private details neither are the description and the link. A
// conditional write the provider refuses, or a newer version found with nothing to write, merges field by field with
// the schedule as one (`mergeBoundEventFields`); the merged fields are applied to the space Event as the calendar sync
// (`applyBoundChangeInSpace`) and the member is notified in their personal tenant of what was lost. A merge the Event
// rules refuse ends the push as `failed` with nothing written. Trashing the bound Event deletes the remote event; when
// that push is settled, whatever its outcome, every binding of the Event ends with it. An occurrence item the provider
// holds no override for has no remote state, so its change stays in the space.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope, errorName } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { hasActivePersonalTenant, inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import type { ItemRow } from "../../types.js";
import {
  endSpaceEventBindingsById,
  getSourceOfTruthBinding,
  getSpaceEventBindingById,
  lockActiveEventBindings,
} from "../calendarBindingStore.js";
import { boundMasterIdOf } from "../boundEventWriteGuard.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { logger } from "../logger.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncWriteUnsupportedError,
  type CalendarSyncAdapter,
  type CalendarSyncAdapterRegistry,
  type CalendarSyncWindow,
  type RemoteEvent,
  type RemoteEventFields,
} from "./adapter.js";
import { CALENDAR_SYNC_ADAPTERS } from "./adapters/index.js";
import {
  applyBoundChangeInSpace,
  seriesRemoteIdOf,
  type BoundSpaceOutcome,
  type LiveBoundEvent,
} from "./boundEventSync.js";
import {
  boundEventFields,
  deletedVersionOf,
  notifyOverwritten,
  tellCancelledChange,
  type OverwritingCalendar,
  type PushedSpaceEvent,
} from "./boundEventOverwritten.js";
import {
  claimBoundEventPush,
  EVENT_CANCELLED_PUSH_CODE,
  MEMBER_SUSPENDED_PUSH_CODE,
  recordBoundEventPushAttemptFailure,
  recordBoundEventPushOutcome,
  recordBoundEventPushWait,
  releaseBoundEventPush,
  REMOTE_GONE_PUSH_CODE,
  type BoundEventPushOutcome,
} from "./boundEventPushStore.js";
import { enqueueCalendarAccountSync, enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import {
  failureRecordOf,
  openCalendarSyncAdapter,
  recordCalendarAccountFailure,
  syncWindow,
} from "./calendarAccountSyncJob.js";
import {
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  getBoundEventRemoteStateOfSpaceEvent,
  listBoundEventRemoteStates,
  markBoundEventGone,
  resolveCalendarSyncIds,
  updateBoundEventRemoteState,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import {
  changedEventFields,
  lostEventFields,
  mergeBoundEventFields,
  type EventMerge,
  type RemoteEventFieldKey,
} from "./eventMerge.js";
import { MAX_EVENT_PUSH_ATTEMPTS, type CalendarEventPushResult } from "./eventPushJob.js";
import {
  endpointOf,
  exceptionFateOf,
  participantsOf,
  readPushedEvent,
  refOf,
  type Endpoint,
} from "./eventPushEndpoint.js";
import { baseFieldsOf, snapshotFields, snapshotOf } from "./remoteEventPatch.js";

/** The deadline of every adapter call of one push together. */
const BOUND_PUSH_TIMEOUT_MS = 2 * 60_000;
/** How long storing a result waits for the account's guard (a running sync pass) before the attempt is retried. */
const BOUND_PUSH_GUARD_WAIT_MS = 30_000;
/** How much longer than its adapter deadline a push job holds the Event's lease. */
const BOUND_PUSH_LEASE_MARGIN_MS = 8 * 60_000;

const payloadSchema = z.strictObject({ eventItemId: z.uuid() });

export interface CalendarBoundEventPushOptions {
  adapters?: CalendarSyncAdapterRegistry;
  /** graphile-worker's per-attempt job id, so a redelivered failure adds no Semp problem occurrence. */
  jobId?: string;
  timeoutMs?: number;
}

/** Where the claimed change goes: the Event and the source of truth binding it was recorded under. */
interface BoundPushTarget extends PushedSpaceEvent {
  userId: string;
  masterId: string;
  bindingId: string;
  calendarItemId: string;
  /** Whether the binding is the Event's active source: a change of any other reaches no provider. */
  isSource: boolean;
}

type Plan =
  | { kind: "failed"; code: string }
  | { kind: "nothing" }
  | { kind: "delete"; endpoint: Endpoint; state: BoundRemoteEvent; ids: CalendarSyncIds }
  | {
      kind: "update";
      endpoint: Endpoint;
      state: BoundRemoteEvent;
      ids: CalendarSyncIds;
      fields: RemoteEventFields;
    };

type Executable = Exclude<Plan, { kind: "failed" | "nothing" }>;

/** What the member's tenant did; `merge` and `remoteGone` wait for the space Event to take the provider's answer. */
type MemberResult =
  | { kind: "nothing" }
  | { kind: "failed"; code: string }
  | { kind: "sent" }
  | { kind: "deleted" }
  | { kind: "conflict" }
  | { kind: "merge"; plan: Extract<Executable, { kind: "update" }>; remote: RemoteEvent; merge: EventMerge }
  /** `deleted` is the remote event whose deletion the space takes: the plan's, or its series when that is gone too. */
  | {
      kind: "remoteGone";
      plan: Extract<Executable, { kind: "update" }>;
      deleted: BoundRemoteEvent;
      isReset: boolean;
    }
  /** The remote event is gone and the binding has another one with its UID by now, or the state of it is gone too. */
  | { kind: "replaced" }
  /** The remote event is gone, which no sync has seen yet: it may have been replaced or moved. */
  | { kind: "awaitsSync"; plan: Extract<Executable, { kind: "update" }> };

/** The revision the job claimed. */
interface ClaimedPush {
  pool: Pool;
  spaceId: string;
  eventItemId: string;
  revision: number;
  /** The code an earlier run or the Event's cancellation left on the claimed revision. */
  lastErrorCode: string | null;
  /** The database of the Event when the prologue read a series master or single Event in the trash, `null` otherwise. */
  trashedInDatabaseId: string | null;
}

interface PushContext extends ClaimedPush {
  target: BoundPushTarget;
  window: CalendarSyncWindow;
  signal: AbortSignal;
  adapters: CalendarSyncAdapterRegistry;
  opened: Map<string, CalendarSyncAdapter>;
}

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
        : await readTarget(client, spaceId, item, claim.sourceBindingId);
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
  };
  try {
    return await runPush(claimed, target, timeoutMs, options);
  } finally {
    await releasePush(pool, eventItemId, leaseId, prologue.desiredRevision);
  }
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
): Promise<BoundPushTarget | null> {
  const masterId = boundMasterIdOf(item);
  const binding = await getSpaceEventBindingById(client, spaceId, sourceBindingId);
  if (binding === null || binding.userId === null) return null;
  const source = await getSourceOfTruthBinding(client, spaceId, masterId);
  return {
    item,
    userId: binding.userId,
    privateDetails: binding.privateDetails,
    masterId,
    bindingId: binding.id,
    calendarItemId: binding.calendarItemId,
    spaceZone: await getSystemTimezone(client),
    isSource: source?.id === binding.id,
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
    if (target !== null && claimed.lastErrorCode === EVENT_CANCELLED_PUSH_CODE) await tellCancelled(claimed, target);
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
      if (plan.kind === "update" || plan.kind === "delete") accountItemId = plan.endpoint.account.accountItemId;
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
  await inPersonalTenantScopeOf(pool, target.userId, () =>
    withTransaction(pool, async (client) => {
      const ids = await resolveCalendarSyncIds(client);
      const endpoint = ids === null ? null : await endpointOf(client, ids, target.calendarItemId);
      if (ids !== null && endpoint !== null) {
        await tellCancelledChange(client, calendarOf(ids, endpoint, spaceId), target);
      }
    }),
  );
}

function calendarOf(ids: CalendarSyncIds, endpoint: Endpoint, spaceId: string): OverwritingCalendar {
  return { ids, calendarItemId: endpoint.calendarItemId, accountItemId: endpoint.account.accountItemId, spaceId };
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
  const first = await inPersonalTenantScopeOf(pool, target.userId, async () => {
    const plan = await withTransaction(pool, (client) => planPush(client, context));
    onPlan(plan);
    return plan.kind === "update" || plan.kind === "delete" ? sendPlan(context, plan) : plan;
  });
  switch (first.kind) {
    case "nothing":
      return settle(context, "sent", null, { kind: "nothing" });
    case "failed":
      return settle(context, "failed", first.code, first);
    case "conflict":
      return settle(context, "conflict", "remoteConflict", { kind: "conflict" });
    case "sent":
      return settle(context, "sent", null, { kind: "sent", operation: "update" });
    case "deleted":
      return settle(context, "sent", null, { kind: "sent", operation: "delete" });
    case "remoteGone":
      return takeRemoteDeletion(context, first);
    case "replaced":
      return retryReplaced(context);
    case "awaitsSync":
      return waitForSync(context, first.plan);
    case "merge":
      return takeRemoteVersion(context, first);
  }
}

/**
 * Records the claimed revision's outcome; `false` when a newer change was recorded meanwhile, whose push settles then.
 * With the settled trash of a series master or single Event, every active binding of it ends, whoever's: the space no
 * longer shows the meeting, so each member's next pass makes their copy a personal Event again. The bindings are
 * locked before the Event, the order a member's sync takes them in, and an Event restored meanwhile keeps them.
 */
async function settleRevision(
  client: PoolClient,
  claimed: ClaimedPush,
  outcome: BoundEventPushOutcome,
): Promise<boolean> {
  const { spaceId, eventItemId, revision, trashedInDatabaseId } = claimed;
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

async function settle(
  claimed: ClaimedPush,
  status: BoundEventPushOutcome["status"],
  errorCode: string | null,
  result: CalendarEventPushResult,
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId } = claimed;
  const current = await withTransaction(pool, (client) => settleRevision(client, claimed, { status, errorCode }));
  if (status === "failed") {
    logger.warn({ eventItemId, code: errorCode }, "Calendar bound event push failed");
  }
  return current ? result : { kind: "superseded" };
}

async function planPush(client: PoolClient, context: PushContext): Promise<Plan> {
  const { target, spaceId, eventItemId } = context;
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) return { kind: "nothing" };
  const state = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, eventItemId, target.calendarItemId);
  if (state === null) return { kind: "nothing" };
  const endpoint = await endpointOf(client, ids, state.calendarItemId);
  if (endpoint === null) return { kind: "nothing" };
  if (target.item.deletedAt !== null) return { kind: "delete", endpoint, state, ids };
  const calendar = await getItemById(client, ids.calendarsDatabaseId, state.calendarItemId);
  if (calendar?.properties.readOnly === true) return { kind: "failed", code: "calendarNotWritable" };
  const fields = boundEventFields(target, state);
  return fields === null ? { kind: "failed", code: "invalidEvent" } : { kind: "update", endpoint, state, ids, fields };
}

async function adapterFor(context: PushContext, endpoint: Endpoint): Promise<CalendarSyncAdapter> {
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
async function storeInMemberTenant<T>(
  context: PushContext,
  plan: Executable,
  write: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withTransaction(context.pool, async (client) => {
    await lockCalendarAccountSync(client, plan.endpoint.account.accountItemId, { maxWaitMs: BOUND_PUSH_GUARD_WAIT_MS });
    await lockItemForShare(client, plan.ids.calendarsDatabaseId, plan.endpoint.calendarItemId);
    return write(client);
  });
}

async function sendPlan(context: PushContext, plan: Executable): Promise<MemberResult> {
  return plan.kind === "delete" ? deleteRemote(context, plan) : updateRemote(context, plan);
}

async function deleteRemote(
  context: PushContext,
  plan: Extract<Executable, { kind: "delete" }>,
): Promise<MemberResult> {
  const { endpoint, state } = plan;
  const adapter = await adapterFor(context, endpoint);
  try {
    await adapter.deleteEvent(endpoint.remote, refOf(state), context.signal);
  } catch (error) {
    if (!(error instanceof CalendarSyncEventConflictError)) throw error;
    // Changed at the provider since: a trash here still means the Event goes, at its current version.
    const current = await adapter.getEvent(endpoint.remote, refOf(state), {
      window: context.window,
      signal: context.signal,
    });
    if (current !== null) {
      try {
        await adapter.deleteEvent(endpoint.remote, current, context.signal);
      } catch (retryError) {
        if (!(retryError instanceof CalendarSyncEventConflictError)) throw retryError;
        return { kind: "conflict" };
      }
    }
  }
  const current = await storeInMemberTenant(context, plan, async (client) => {
    if (seriesRemoteIdOf(state) === null) {
      await deleteBoundEventRemoteStatesOfSeries(client, state.calendarItemId, state.remoteId);
    } else {
      await deleteBoundEventRemoteStates(client, state.calendarItemId, [state.remoteId]);
    }
    return getBoundEventRemoteStateOfSpaceEvent(client, context.spaceId, context.eventItemId, state.calendarItemId);
  });
  // A sync pass gave the Event the remote event that replaced the deleted one meanwhile, which has to go as well.
  return current === null ? { kind: "deleted" } : { kind: "replaced" };
}

/**
 * Stores the version of `state` the provider holds. Nothing is stored for an exception a pass left behind under another
 * series since the push read it (`isLeftBehind`): the provider deleted it after that version.
 */
async function storeVersion(
  client: PoolClient,
  state: BoundRemoteEvent,
  version: Parameters<typeof updateBoundEventRemoteState>[1],
): Promise<void> {
  const [current] = await listBoundEventRemoteStates(client, [state.calendarItemId], [state.remoteId]);
  if (current === undefined || seriesRemoteIdOf(current) !== seriesRemoteIdOf(state)) return;
  await updateBoundEventRemoteState(client, version);
}

async function updateRemote(
  context: PushContext,
  plan: Extract<Executable, { kind: "update" }>,
): Promise<MemberResult> {
  const { endpoint, state, fields } = plan;
  const adapter = await adapterFor(context, endpoint);
  const base = baseFieldsOf(snapshotFields(state.baseSnapshot));
  const nothingToSend = changedEventFields(base, fields).length === 0;
  // Without a stored ETag the write is not conditional, so the provider's version is read first.
  if (nothingToSend || state.etag === null) {
    const remote = await readRemoteVersion(context, plan, adapter);
    if (remote === null) return remoteGoneOf(context, plan, adapter);
    if (!isStoredVersion(remote, state)) return mergeOf(plan, remote);
    if (nothingToSend) {
      // One that a push found deleted is back: storing it ends the mark.
      if (state.gone !== undefined)
        await storeInMemberTenant(context, plan, (client) => storeVersion(client, state, state));
      return { kind: "sent" };
    }
  }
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
      baseSnapshot: snapshotOf({
        fields,
        seriesRemoteId: seriesRemoteIdOf(state),
        ...participantsOf(state.baseSnapshot),
      }),
    }),
  );
  return { kind: "sent" };
}

function readRemoteVersion(
  context: PushContext,
  { endpoint, state }: Extract<Executable, { kind: "update" }>,
  adapter: CalendarSyncAdapter,
): Promise<RemoteEvent | null> {
  return readPushedEvent(adapter, endpoint.remote, refOf(state), context);
}

/** Whether the provider still holds the version the member's tenant stored; without an ETag its content tells. */
function isStoredVersion(remote: RemoteEvent, state: BoundRemoteEvent): boolean {
  return remote.etag === null ? isDeepStrictEqual(snapshotOf(remote), state.baseSnapshot) : remote.etag === state.etag;
}

/**
 * What the deletion of the remote event means. The push decides it for an exception of a series the provider still has:
 * the occurrence comes back as its series has it, or its day is cancelled. Any other deletion may be a move: it is taken
 * only when a sync pass read the calendar after a push met it and left the binding with this remote event. That of an
 * exception whose series is gone too is taken as the series'. When a pass gave the binding the event that replaced it,
 * or deleted its state, the push starts over with what is there by now.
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
  if (fate !== "seriesGone") return { kind: "remoteGone", plan, deleted: plan.state, isReset: fate === "reset" };
  if (current === null) return { kind: "replaced" };
  if (current.gone !== "confirmed") return { kind: "awaitsSync", plan };
  return { kind: "remoteGone", plan, deleted: series ?? plan.state, isReset: false };
}

/** The provider's version merged against the base; the provider wins what changed on both sides. */
function mergeOf(plan: Extract<Executable, { kind: "update" }>, remote: RemoteEvent): MemberResult {
  const merge = mergeBoundEventFields(snapshotFields(plan.state.baseSnapshot), plan.fields, remote.fields);
  return { kind: "merge", plan, remote, merge };
}

function liveOf(context: PushContext, state: BoundRemoteEvent): LiveBoundEvent {
  const { spaceId, target } = context;
  return {
    row: state,
    binding: {
      spaceId,
      userId: target.userId,
      privateDetails: target.privateDetails,
      masterEventId: target.masterId,
      bindingId: target.bindingId,
      role: "sourceOfTruth",
    },
  };
}

/** The change waits on and is queued again, for the remote event the binding has now. */
async function retryReplaced({ pool, eventItemId }: PushContext): Promise<CalendarEventPushResult> {
  await withTransaction(pool, (client) => enqueueCalendarBoundEventPush(client, eventItemId));
  return { kind: "superseded" };
}

/**
 * Leaves the change waiting for the account's next applied sync pass, which it queues, and marks the remote event, so
 * that the push after that pass may take its deletion (`confirmBoundEventsGone`). The wait is recorded first: a pass that
 * ends before the mark queues the push again, which then marks it.
 */
async function waitForSync(
  context: PushContext,
  plan: Extract<Executable, { kind: "update" }>,
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId, revision } = context;
  const waits = await withTransaction(pool, (client) =>
    recordBoundEventPushWait(client, eventItemId, revision, REMOTE_GONE_PUSH_CODE),
  );
  if (!waits) return { kind: "superseded" };
  await inPersonalTenantScopeOf(pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      await markBoundEventGone(client, plan.state.calendarItemId, plan.state.remoteId);
      await enqueueCalendarAccountSync(client, plan.endpoint.account.accountItemId);
    }),
  );
  return { kind: "waiting", code: REMOTE_GONE_PUSH_CODE };
}

/**
 * The provider deleted the Event while a change was waiting: its deletion wins, as the calendar sync applies it. The
 * member is told when that lost their change. An exception set back to its series keeps a change the member made since
 * the push read it for that change's own push. The changes a cancelled series or single Event loses, this push's own
 * included, were left to their queued pushes with the cancellation (`recordBoundEventPushCancelled`): those tell them
 * when this one does not get there, and settle them. A change of an Event whose source moved to the member's other copy
 * is dropped.
 */
async function takeRemoteDeletion(
  context: PushContext,
  { plan, deleted, isReset }: Extract<MemberResult, { kind: "remoteGone" }>,
): Promise<CalendarEventPushResult> {
  const { state } = plan;
  const overwritten = lostEventFields(baseFieldsOf(snapshotFields(state.baseSnapshot)), plan.fields);
  const applied = await applyBoundChangeInSpace(
    context.pool,
    { kind: "cancel", live: liveOf(context, deleted), isReset },
    { mergeOfRevision: context.revision },
  );
  if (applied.kind === "ended") return settle(context, "sent", null, { kind: "nothing" });
  if (applied.kind === "pendingPush") return { kind: "superseded" };
  const reset = applied.kind === "applied" ? applied.reset : undefined;
  const lost = applied.kind === "applied" ? (applied.lost ?? []) : [];
  const isWhole = seriesRemoteIdOf(deleted) === null;
  const calendar = calendarOf(plan.ids, plan.endpoint, context.spaceId);
  await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      for (const event of lost) await tellCancelledChange(client, calendar, event);
      await deleteBoundEventRemoteStatesOfSeries(client, deleted.calendarItemId, deleted.remoteId);
      if (!isWhole && overwritten.length > 0 && reset !== "earlier") {
        await notifyOverwritten(client, calendar, context.eventItemId, plan.fields.name, deletedVersionOf(state));
      }
    }),
  );
  // The occurrence set back to its series has no push state to settle.
  if (reset === "done") return { kind: "merged", overwritten };
  if (lost.some(({ item }) => item.id === context.eventItemId)) return { kind: "merged", overwritten };
  if (reset === "earlier" || isWhole) return settle(context, "sent", null, { kind: "nothing" });
  return settle(context, "sent", null, { kind: "merged", overwritten });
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
  const { plan, remote, merge } = result;
  const { state, endpoint } = plan;
  let applied: BoundSpaceOutcome;
  try {
    applied = await applyBoundChangeInSpace(
      context.pool,
      { kind: "update", live: liveOf(context, state), event: remote },
      { mergeOfRevision: context.revision },
    );
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    return settle(context, "failed", "invalidEvent", { kind: "failed", code: "invalidEvent" });
  }
  if (applied.kind === "ended") return settle(context, "sent", null, { kind: "nothing" });
  if (applied.kind === "pendingPush") return { kind: "superseded" };
  const needsPush = changedEventFields(remote.fields, merge.fields).length > 0;
  const outcome = await inPersonalTenantScopeOf(context.pool, context.target.userId, async () => {
    await storeInMemberTenant(context, plan, async (client) => {
      await storeVersion(client, state, {
        calendarItemId: state.calendarItemId,
        remoteId: remote.remoteId,
        href: remote.href,
        etag: remote.etag,
        baseSnapshot: snapshotOf(remote),
      });
      if (merge.overwritten.length > 0) {
        const calendar = calendarOf(plan.ids, endpoint, context.spaceId);
        const version = `overwritten:${remote.etag ?? ""}`;
        await notifyOverwritten(client, calendar, context.eventItemId, merge.fields.name, version);
      }
    });
    if (!needsPush) return "sent" as const;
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
      storeVersion(client, state, {
        calendarItemId: state.calendarItemId,
        remoteId: ref.remoteId,
        href: ref.href ?? remote.href,
        etag: ref.etag,
        baseSnapshot: snapshotOf({ ...remote, fields: merge.fields }),
      }),
    );
    return "sent" as const;
  });
  return outcome === "conflict"
    ? settle(context, "conflict", "remoteConflict", { kind: "conflict" })
    : settle(context, "sent", null, { kind: "merged", overwritten: merge.overwritten satisfies RemoteEventFieldKey[] });
}
