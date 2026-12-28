// The push of one day of a bound series that the member's calendar has no exception for (`boundEventPushJob.ts` pushes
// every Event it has a state of). A change that makes the day differ from its series is written as a new exception, a
// trashed day as an exception date of the series, and a day the series has lost meanwhile is told as lost. Each writes the
// provider first and then the two tenants in transactions of their own, in an order a repeat after a stop can carry on
// from: a new exception's state is stored before its item is marked, so that the repeat finds the state; a cancelled day
// is on the space series before it is in the snapshot, so that no push of the series takes it for a day given back.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { inPersonalTenantOf, inPersonalTenantScopeOf } from "../../tenancy/userTenants.js";
import type { ItemRow } from "../../types.js";
import {
  exceptionDatesWithStart,
  hasLiveOccurrenceAt,
  isRegularStartOf,
  namesStart,
  occurrenceDayOf,
  regularStartOf,
} from "../cancelledOccurrences.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { isDayGone } from "../occurrenceReset.js";
import {
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  type LocalStart,
} from "../syncedEventFields.js";
import {
  CalendarSyncEventConflictError,
  CalendarSyncWriteUnsupportedError,
  type PutRemoteEventInput,
  type PutRemoteEventResult,
  type RemoteEventFields,
} from "./adapter.js";
import { mergeKeptDay, replacedSinceBrought, type RestoredDay, valuesOf } from "./boundEventDay.js";
import {
  forgetKeptDay,
  getKeptDay,
  storeRestoredDay,
  type KeptDay,
  type KeptDayKey,
} from "./boundEventKeptDayStore.js";
import {
  boundDayFields,
  boundStartOf,
  notifyOverwritten,
  notifyReplaced,
  tellCancelledChange,
  type StoredRead,
} from "./boundEventOverwritten.js";
import {
  adapterFor,
  calendarOf,
  holdFoundDeletion,
  isStoredVersion,
  retryPush,
  sentSnapshot,
  settle,
  sourceBindingOf,
  storeInMemberTenant,
  storeVersion,
  type PushContext,
} from "./boundEventPushContext.js";
import { recordBoundEventPushRefusal, recordBoundEventPushRuleWait } from "./boundEventPushStore.js";
import { applyBoundChangeInSpace, writeAsSource } from "./boundEventSync.js";
import { storedReadOf, syncTagOf } from "./boundEventSyncRecord.js";
import { enqueueCalendarAccountSync } from "./calendarAccountSyncEnqueue.js";
import {
  getBoundEventRemoteStateOfSpaceEvent,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  listBoundExceptionsOfDay,
  newSyncNonce,
  type BoundRemoteEvent,
  type CalendarSyncIds,
} from "./calendarSyncStore.js";
import { lostEventFields } from "./eventMerge.js";
import { MAX_EVENT_PUSH_ATTEMPTS, type CalendarEventPushResult } from "./eventPushJob.js";
import {
  isRestoredDayCode,
  SERIES_CHANGED_PUSH_CODE,
  SERIES_HIDDEN_PUSH_CODE,
  SERIES_READ_PUSH_CODE,
} from "./eventPushStore.js";
import { endpointOf, readPushedEvent, refOf, refuseHiddenWrite, type Endpoint } from "./eventPushEndpoint.js";
import {
  baseFieldsOf,
  hasUnseenDetails,
  localEventFields,
  participantsOf,
  snapshotFields,
  snapshotOf,
} from "./remoteEventPatch.js";

interface DayCalendar {
  endpoint: Endpoint;
  ids: CalendarSyncIds;
}

interface DayTarget extends DayCalendar {
  /** The calendar's state of the series. */
  series: BoundRemoteEvent;
}

export type DayPlan =
  /** The series lost the day, or the item is cancelled, so the change that waits is lost. */
  | ({ kind: "loseDay" } & DayCalendar)
  /**
   * A pass has still to give the provider's exception of the day its item, or to settle what the member changed there.
   * `replaces`: the exception stands for the restored day, so what a trash kept of it goes.
   */
  | ({ kind: "awaitException"; replaces?: KeptDayKey } & DayCalendar)
  /** The provider hides the rule of the series, so what the calendar has of the day is not known. */
  | ({ kind: "awaitRule" } & DayTarget)
  /** Another space Event holds the provider's exception of the day, which the write would replace. */
  | ({ kind: "dayConflict"; replaces?: KeptDayKey } & DayTarget)
  | ({ kind: "createDay"; fields: RemoteEventFields; start: LocalStart; restored: Restored | null } & DayTarget)
  /** `fields` are the series' with the day excluded, `null` when the calendar has it so already. */
  | ({ kind: "cancelDay"; start: LocalStart; isRegular: boolean; fields: RemoteEventFields | null } & DayTarget);

type NoDayPlan = { kind: "nothing" } | { kind: "failed"; code: string };

/** The restore of a day whose trash kept the member's version. */
interface Restored {
  row: KeptDay;
  /** The item as the provider would have it. */
  held: RemoteEventFields;
  /** The item as the provider would have it, without the merge. */
  sent: RemoteEventFields;
  merge: RestoredDay;
}

/** What the provider needs of an occurrence item that has no state in the member's calendar. In the member's tenant. */
export async function planDayPush(
  client: PoolClient,
  context: PushContext,
  ids: CalendarSyncIds,
): Promise<DayPlan | NoDayPlan> {
  const { target, spaceId, lastErrorCode } = context;
  const { item, series, calendarItemId } = target;
  if (series === null || series.deletedAt !== null) return { kind: "nothing" };
  const state = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, series.id, calendarItemId);
  const start = state === null ? null : boundStartOf(item.properties, state, series.properties);
  const endpoint = await endpointOf(client, ids, calendarItemId);
  if (state === null || start === null || endpoint === null) return { kind: "nothing" };
  if (context.restored !== null) {
    // The space's list has a regular entry at the time the space series starts.
    const isRegular = isRegularStartOf({ ...baseFieldsOf(snapshotFields(state.baseSnapshot)) }, start);
    context.restored.start = isRegular ? regularStartOf(series.properties, dayOfStart(start)) : start;
  }
  const day: DayTarget = { endpoint, ids, series: state };
  const calendar = await getItemById(client, ids.calendarsDatabaseId, calendarItemId);
  const isReadOnly = calendar?.properties.readOnly === true;

  if (item.deletedAt !== null) {
    const base = baseFieldsOf(snapshotFields(state.baseSnapshot));
    const cancelled = dayOfStart(start);
    if (hasUnseenDetails(state) && base.recurrenceRule === null) {
      return isReadOnly ? { kind: "failed", code: "calendarNotWritable" } : { ...day, kind: "awaitRule" };
    }
    const isRegular = isRegularStartOf({ ...base }, start);
    if (namesStart(base.exceptionDates ?? [], start)) {
      return { ...day, kind: "cancelDay", start, isRegular, fields: null };
    }
    // The rule says nothing of an extra date.
    if (isRegular && (await isDayGone(client, { ...base }, cancelled))) return { kind: "nothing" };
    if (isReadOnly) return { kind: "failed", code: "calendarNotWritable" };
    const held = await heldException(client, day, spaceId, cancelled);
    if (held !== null) return held;
    const exceptionDates = exceptionDatesWithStart({ ...base }, start);
    return { ...day, kind: "cancelDay", start, isRegular, fields: { ...base, exceptionDates } };
  }

  const isRestore = isRestoredDayCode(lastErrorCode);
  if (!isRestore && (await isLost(client, item, series))) return { ...day, kind: "loseDay" };
  const key = { spaceTenantId: spaceId, spaceEventId: series.id, day: dayOfStart(start) };
  const row = isRestore ? await getKeptDay(client, key) : null;
  const sides = boundDayFields(target, state, row?.kept ?? null);

  if (sides === null) return { kind: "failed", code: "invalidEvent" };
  if (!isRestore) {
    if (lostEventFields(sides.unchanged, sides.fields).length === 0) return { kind: "nothing" };
    // The item was a provider's exception: that of this calendar, whose state a pass has still to store, or, when a pass
    // brought none, that of a calendar that was the source before.
    const wasHeld = typeof item.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] !== "string";
    if (wasHeld && !hadPass(context)) return { ...day, kind: "awaitException" };
  }
  if (isReadOnly) return { kind: "failed", code: "calendarNotWritable" };
  const held = await heldException(client, day, spaceId, key.day);
  if (held !== null) {
    const isReplacing = row !== null && (held.kind === "awaitException" || held.kind === "dayConflict");
    return isReplacing ? { ...held, replaces: key } : held;
  }
  if (row === null) return { ...day, kind: "createDay", fields: sides.fields, start, restored: null };
  const shown = localEventFields(item.properties, target.spaceZone, true);
  if (shown === null) return { kind: "failed", code: "invalidEvent" };
  const merge = mergeKeptDay(row, { held: shown, sent: sides.fields }, target.privateDetails);
  const restored = { row, held: shown, sent: sides.fields, merge };
  return { ...day, kind: "createDay", fields: merge.fields, start, restored };
}

/** Whether a sync pass of the source was applied since the push of this change last waited for one. */
function hadPass({ lastErrorCode }: PushContext): boolean {
  return lastErrorCode === SERIES_READ_PUSH_CODE;
}

/** Whether the item was cancelled by a provider's deletion, or its day is none of the space series any more. */
async function isLost(client: PoolClient, { properties }: ItemRow, series: ItemRow): Promise<boolean> {
  if (properties[EVENT_CANCELLED_PROPERTY_KEY] === true) return true;
  const day = occurrenceDayOf(properties);
  return day !== null && (await isDayGone(client, series.properties, day));
}

/** What to do instead of writing a day the calendar has an exception of, which is not the item's; `null` without one. */
async function heldException(
  client: PoolClient,
  target: DayTarget,
  spaceId: string,
  day: string,
): Promise<DayPlan | null> {
  const { calendarItemId, remoteId } = target.series;
  const held = await listBoundExceptionsOfDay(client, calendarItemId, remoteId, day);
  if (held.length === 0) return null;
  // A state that names the member's own tenant is of an exception a pass has read and not brought to the space yet.
  const isStored = held.some((row) => row.spaceTenantId === spaceId);
  return { ...target, kind: isStored ? "dayConflict" : "awaitException" };
}

/** Carries out the plan with no transaction open, from the space's scope. */
export async function pushDay(context: PushContext, plan: DayPlan): Promise<CalendarEventPushResult> {
  if ((plan.kind === "awaitException" || plan.kind === "dayConflict") && plan.replaces !== undefined) {
    const { replaces } = plan;
    await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
      storeInMemberTenant(context, plan, (client) => forgetKeptDay(client, replaces)),
    );
  }
  switch (plan.kind) {
    case "loseDay":
      return loseDay(context, plan);
    case "awaitException":
    case "awaitRule":
      return waitForSeries(context, plan);
    case "dayConflict":
      return settle(context, "conflict", "remoteConflict", { kind: "conflict" });
    case "createDay":
      return createDay(context, plan);
    case "cancelDay":
      return cancelDay(context, plan);
  }
}

/** Tells the lost change; the pass that took the day off the series cancelled the item. */
async function loseDay(context: PushContext, plan: DayCalendar): Promise<CalendarEventPushResult> {
  const { record } = context.target;
  const read: StoredRead = (state, event) =>
    storedReadOf(new Map(record?.tag === syncTagOf(state) ? [[state.nonce, record]] : []))(state, event);
  const calendar = calendarOf(plan.ids, plan.endpoint, context.spaceId);
  const overwritten = await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, (client) => tellCancelledChange(client, calendar, context.target, read)),
  );
  return settle(context, "sent", null, overwritten.length > 0 ? { kind: "merged", overwritten } : { kind: "nothing" });
}

/**
 * The provider refused the write of the day, for its series changed there, a pass has the day's exception in hand, or one
 * has still to see the details of the series. The attempt is counted, unless it is another look for a pass that has not
 * come, and the change waits for the account's next applied sync pass, which it queues. After `MAX_EVENT_PUSH_ATTEMPTS`
 * on the same version of the series the push is a `conflict` (`restartBoundSeriesDayAttempts` starts the count again).
 * A wait for a rule that the provider hides is no attempt, and only the first one queues a pass: any later pass looks
 * again.
 */
async function waitForSeries(
  context: PushContext,
  { endpoint, kind }: DayCalendar & Pick<DayPlan, "kind">,
): Promise<CalendarEventPushResult> {
  const { pool, eventItemId, revision, target } = context;
  if (kind === "awaitRule") {
    const waits = await withTransaction(pool, (client) => recordBoundEventPushRuleWait(client, eventItemId, revision));
    if (!waits) return { kind: "superseded" };
    if (context.lastErrorCode === SERIES_HIDDEN_PUSH_CODE) return { kind: "waiting", code: SERIES_HIDDEN_PUSH_CODE };
  } else if (kind !== "awaitException" || context.lastErrorCode !== SERIES_CHANGED_PUSH_CODE) {
    const attempts = await withTransaction(pool, (client) =>
      recordBoundEventPushRefusal(client, eventItemId, revision),
    );
    if (attempts === null) return { kind: "superseded" };
    if (attempts >= MAX_EVENT_PUSH_ATTEMPTS) {
      return settle(context, "conflict", "remoteConflict", { kind: "conflict" });
    }
  }
  await inPersonalTenantOf(pool, target.userId, (client) =>
    enqueueCalendarAccountSync(client, endpoint.account.accountItemId),
  );
  return { kind: "waiting", code: kind === "awaitRule" ? SERIES_HIDDEN_PUSH_CODE : SERIES_CHANGED_PUSH_CODE };
}

/** Writes the provider in the member's scope; what it has instead when that is another version of the series, or none. */
function putUnlessChanged(
  context: PushContext,
  { endpoint, series }: DayTarget,
  input: PutRemoteEventInput,
): Promise<PutRemoteEventResult | "changed" | "seriesGone"> {
  return inPersonalTenantScopeOf(context.pool, context.target.userId, async () => {
    const adapter = await adapterFor(context, endpoint);
    // Without a stored ETag the write is not conditional, and with one it may replace details that nobody has seen, so
    // the provider's version is read first.
    if (series.etag === null || hasUnseenDetails(series)) {
      const remote = await readPushedEvent(adapter, endpoint.remote, series, context);
      if (remote === null) return "seriesGone";
      if (!isStoredVersion(remote, series)) return "changed";
      // Only the excluded day of a series whose rule is known names nothing that is hidden.
      if (remote.detailsHidden === true && input.ref === null) refuseHiddenWrite();
    }
    try {
      return await adapter.putEvent(endpoint.remote, input, context.signal);
    } catch (error) {
      if (!(error instanceof CalendarSyncEventConflictError)) throw error;
      return "changed";
    }
  });
}

async function createDay(
  context: PushContext,
  plan: Extract<DayPlan, { kind: "createDay" }>,
): Promise<CalendarEventPushResult> {
  const { spaceId, eventItemId, target } = context;
  const { series, start, restored, endpoint } = plan;
  let fields = plan.fields;
  if (restored !== null) {
    const outcome = await restoreInSpace(context, plan, restored);
    if ("ended" in outcome) return outcome.ended;
    fields = outcome.fields;
  }
  const kept = { spaceTenantId: spaceId, spaceEventId: target.masterId, day: dayOfStart(start) };
  // Another account would send the guests of the former one's organizer.
  const component = restored?.row.accountItemId === endpoint.account.accountItemId ? restored.row.component : null;
  let ref;
  try {
    ref = await putUnlessChanged(context, plan, {
      ref: null,
      seriesRef: refOf(series),
      base: baseFieldsOf(snapshotFields(series.baseSnapshot)),
      fields,
      icalUid: null,
      createKey: eventItemId,
      component,
    });
  } catch (error) {
    // The provider may have lost the day since the last pass, which only the next one tells. A day it had excluded
    // already when the restore was made comes back by no pass.
    const isNews = !hadPass(context) && !isRestoredDayCode(context.lastErrorCode);
    if (!(error instanceof CalendarSyncWriteUnsupportedError) || !isNews) throw error;
    ref = "changed" as const;
  }
  if (ref === "seriesGone") return holdFoundDeletion(context, plan, series);
  if (ref === "changed") return waitForSeries(context, plan);
  const written = ref;
  const { calendarItemId, remoteId: seriesRemoteId } = series;
  const isHeld = await inPersonalTenantScopeOf(context.pool, target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      // Without the series' state the binding ended, and the exception is the personal sync's. A state of the exception
      // is one a pass stored since, which leaves the change to its own push.
      const stored = await listBoundEventRemoteStates(client, [calendarItemId], [seriesRemoteId, written.remoteId]);
      const own = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, eventItemId, calendarItemId);
      // The day has an exception again, so what a trash kept of it is of no use from here on.
      if (own !== null) {
        await forgetKeptDay(client, kept);
        return true;
      }
      if (stored.length !== 1 || stored[0]?.remoteId !== seriesRemoteId) return false;
      const { icalUid } = written;
      await insertBoundEventRemoteState(client, {
        calendarItemId,
        remoteId: written.remoteId,
        href: written.href,
        etag: written.etag,
        baseSnapshot: sentSnapshot(context, { fields, seriesRemoteId, organizer: null, attendees: [], icalUid }),
        spaceTenantId: spaceId,
        spaceEventId: eventItemId,
        nonce: newSyncNonce(),
      });
      await forgetKeptDay(client, kept);
      return true;
    }),
  );
  if (!isHeld) return retryPush(context);
  await markSentDay(context, start);
  return settle(context, "sent", null, { kind: "sent", operation: "update" });
}

/**
 * Writes what the restore takes from the kept version into the item of the space, as the calendar sync, and then stores
 * in the member's tenant that the item has it, before the provider is asked: from then on what the space holds is what
 * goes out, and the notice of a value one of the two lost is written with it. Answers how the push ended, or the fields it
 * goes on with.
 */
async function restoreInSpace(
  context: PushContext,
  plan: Extract<DayPlan, { kind: "createDay" }>,
  { row, held, sent, merge }: Restored,
): Promise<{ ended: CalendarEventPushResult } | { fields: RemoteEventFields }> {
  const { spaceId, eventItemId } = context;
  const { series, start, endpoint } = plan;
  const { remoteId, href, calendarItemId } = series;
  // The space takes the version as that of an exception, which has no state yet: the row has the nonce of one.
  const version = { remoteId: `${remoteId}#${start}`, href, etag: null, seriesRemoteId: remoteId };
  const participants = { organizer: null, attendees: [] };
  const state: BoundRemoteEvent = {
    calendarItemId,
    ...version,
    baseSnapshot: snapshotOf({ ...version, ...participants, fields: sent }),
    spaceTenantId: spaceId,
    spaceEventId: eventItemId,
    nonce: row.nonce,
  };
  const change = {
    kind: "update",
    live: { row: state, binding: sourceBindingOf(context) },
    event: { ...version, ...participants, fields: merge.fields },
  } as const;
  let applied;
  try {
    applied = await applyBoundChangeInSpace(context.pool, change, {
      mergeOfRevision: context.revision,
      replaces: valuesOf(held, merge.replaced),
      takesWaiting: merge.notTaken.length > 0,
    });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    const ended = await settle(context, "failed", "invalidEvent", { kind: "failed", code: "invalidEvent" });
    return { ended };
  }
  if (applied.kind === "ended") return { ended: await settle(context, "sent", null, { kind: "nothing" }) };
  if (applied.kind === "pendingPush") return { ended: { kind: "superseded" } };
  const resumed = applied.kind === "applied" ? applied.resumed : undefined;
  // What a run before this one brought and the space holds otherwise by now was chosen since, and stays.
  const { privateDetails } = context.target;
  const since =
    resumed === undefined
      ? new Set<never>()
      : replacedSinceBrought(
          snapshotFields(resumed.change.live.row.baseSnapshot),
          { merged: merge.fields, held },
          privateDetails,
        );
  const final = since.size === 0 ? merge : mergeKeptDay(row, { held, sent }, privateDetails, since);
  const isKept = final.notTaken.length > 0 || resumed?.isNoticeDue === true;
  // A value that a stopped run replaced and the space has chosen since is told by the notice of the kept value alone.
  const chosenSince = new Set(valuesOf(held, final.notTaken).map((value) => JSON.stringify(value)));
  const replaced = (applied.kind === "applied" ? (applied.replaced ?? []) : []).flatMap((notice) => {
    const values = notice.values.filter((value) => !chosenSince.has(JSON.stringify(value)));
    return values.length === 0 ? [] : [{ ...notice, values }];
  });
  await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      const { spaceTenantId, spaceEventId, day } = row;
      const stored = { spaceTenantId, spaceEventId, day, ...final.stored, nonce: newSyncNonce() };
      if (!(await storeRestoredDay(client, stored))) return;
      const calendar = calendarOf(plan.ids, endpoint, spaceId);
      const { name } = final.fields;
      await notifyReplaced(client, calendar, replaced);
      if (isKept) await notifyOverwritten(client, calendar, eventItemId, name, `restored:${randomUUID()}`);
    }),
  );
  return { fields: final.fields };
}

/**
 * Makes the item one the provider holds, as the provider's own exception makes it: it names its original start and no day
 * of its own, and a restored one is no longer cancelled. Written as the calendar sync, also when a newer change waits.
 */
export async function markSentDay(context: PushContext, start: LocalStart): Promise<void> {
  const isRestore = isRestoredDayCode(context.lastErrorCode);
  const patch = {
    [EVENT_RECURRENCE_ID_PROPERTY_KEY]: start,
    [EVENT_OCCURRENCE_DATE_PROPERTY_KEY]: null,
    ...(isRestore ? { [EVENT_CANCELLED_PROPERTY_KEY]: null } : {}),
  };
  const { masterId } = context.target;
  await writeAsSource(context.pool, sourceBindingOf(context), context.eventItemId, () => patch, {
    // In the same transaction, so that the day is never live and on the list.
    ...(isRestore && masterId !== context.eventItemId
      ? { leavesList: { seriesId: masterId, start: context.restored?.start ?? start } }
      : {}),
  });
}

/**
 * Adds the day to the series' exception dates at the provider, next to what the calendar has of the series: a change of
 * the series that waits has its own push. The space series gets it next to the days it holds by then. The day had no
 * exception, so what an earlier trash kept of it is forgotten; with nothing to write it stays, for the trash that kept it
 * may have stopped before this run.
 */
async function cancelDay(
  context: PushContext,
  plan: Extract<DayPlan, { kind: "cancelDay" }>,
): Promise<CalendarEventPushResult> {
  const { series, start, fields } = plan;
  const day = dayOfStart(start);
  const base = baseFieldsOf(snapshotFields(series.baseSnapshot));
  const ref = fields === null ? null : await putUnlessChanged(context, plan, { ref: refOf(series), fields, base });
  if (ref === "seriesGone") return holdFoundDeletion(context, plan, series);
  if (ref === "changed") return waitForSeries(context, plan);
  await writeAsSource(
    context.pool,
    sourceBindingOf(context),
    context.target.masterId,
    async (properties, client, databaseId) => {
      // The space's series may start at another time than the calendar's: its regular entry is at its own.
      const listed = plan.isRegular ? regularStartOf(properties, day) : start;
      return (await hasLiveOccurrenceAt(client, databaseId, context.target.masterId, properties, listed))
        ? {}
        : { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDatesWithStart(properties, listed) };
    },
  );
  if (fields === null || ref === null) {
    return settle(context, "sent", null, { kind: "sent", operation: "delete" });
  }
  await inPersonalTenantScopeOf(context.pool, context.target.userId, () =>
    storeInMemberTenant(context, plan, async (client) => {
      const { spaceId: spaceTenantId, target } = context;
      await forgetKeptDay(client, { spaceTenantId, spaceEventId: target.masterId, day });
      // Another version is a later one, for the write was accepted on this one. A push of the series that merged has
      // stored its content with the former ETag.
      const [current] = await listBoundEventRemoteStates(client, [series.calendarItemId], [series.remoteId]);
      if (current?.etag !== series.etag || !isDeepStrictEqual(current.baseSnapshot, series.baseSnapshot)) return;
      const version = {
        calendarItemId: series.calendarItemId,
        remoteId: ref.remoteId,
        href: ref.href ?? series.href,
        etag: ref.etag,
        baseSnapshot: snapshotOf({ fields, seriesRemoteId: null, ...participantsOf(series.baseSnapshot) }),
      };
      await storeVersion(client, series, version, { keepsNonce: true });
    }),
  );
  return settle(
    context,
    "sent",
    null,
    { kind: "sent", operation: "delete" },
    { storedSeriesId: context.target.masterId },
  );
}
