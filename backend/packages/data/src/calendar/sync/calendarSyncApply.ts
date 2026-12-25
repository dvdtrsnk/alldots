// Applies what an adapter fetched for one internet account in bounded transactions: account calendars created,
// updated or untracked, Events created, updated or trashed by their remote id, then the cursors stored, the account's
// sync state set to `ok` and the provider's changes notified. Every item write goes through the choke point as
// `CALENDAR_SYNC_WRITER`.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { getItemById, lockItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { itemDeleteWithClient } from "../../chokePoint/itemTrash.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { retryingTransientConflicts, withSavepoint, withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { areCalendarsEnabled } from "../../mail/mailboxServiceHooks.js";
import { createActionQueueAffinity } from "../../scheduler/actions.js";
import { enqueueCalendarPushChannels } from "./calendarPushChannelsEnqueue.js";
import { resolveProblem } from "../../semp/sempProblemsStore.js";
import { calendarProblemKey } from "../../semp/sourceProblemKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { assertValidTimezone } from "../../timezone.js";
import { CALENDAR_MODULE_ID } from "../calendarModuleId.js";
import { createEventInCalendar } from "../defaultCalendarCreateHook.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { logger } from "../logger.js";
import { changesDays, hasOccurrenceAt } from "../occurrenceReset.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  dayOfStart,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import { accountOwnAddresses, reconcileSyncedInvitations, type RestatedEvent } from "./syncedInvitations.js";
import { getTenantUserId } from "../../auth/usersStore.js";
import { takeOverAwaitingSources } from "../calendarSourceTakeover.js";
import { setMemberBindingsWritable } from "../calendarBindingStore.js";
import { isToSettle, pairedCopyOf, restoredEvent } from "./boundEventCopy.js";
import { isOlderSequence, pairableEvents, type PairableEvent } from "./boundEventPairing.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  boundCancellations,
  classifyBoundEvents,
  endBoundEventBindings,
  seriesRemoteIdOf,
  type BoundChange,
} from "./boundEventSync.js";
import { lockCalendarAccountSync } from "./calendarAccountSyncGuard.js";
import { withMergedExceptionDates } from "./eventMerge.js";
import { recordPassRead } from "./heldDeletions.js";
import { endGoneMarks } from "./heldDeletionStore.js";
import {
  NOTIFIED_EVENT_FIELD_KEYS,
  notifyCalendarChanges,
  type CalendarChangeNotice,
  type NotifiedCalendar,
} from "./calendarChangeNotifications.js";
import {
  enqueueCalendarAccountCleanup,
  enqueueCalendarEventPush,
  enqueueCalendarMergeProposals,
} from "./calendarAccountSyncEnqueue.js";
import { takeOverNewIds } from "./boundEventReplacement.js";
import {
  applyBoundOperation,
  boundOrder,
  boundSincePrepared,
  boundStateKey,
  deleteSettledBoundStates,
  pairRemoteEvents,
  resumeWaitingBoundPushes,
  tellLeftCancellations,
  unjoinedStateOf,
} from "./boundEventPass.js";
import {
  enterClaimedStep,
  refusedField,
  withoutSeries,
  type BoundOperation,
  type CalendarSyncApplyInput,
  type EventOperation,
  type PassEnd,
  type PassTarget,
  type PreparedPass,
  type TrackedCalendarsSnapshot,
} from "./calendarSyncPass.js";
import { seriesDayFields } from "./eventOverwritten.js";
import { resetPersonalOccurrence } from "./personalOccurrenceReset.js";
import { trashGoneDays } from "./personalSeriesDays.js";
import {
  createProperties,
  mergeBaseSnapshot,
  providerChanges,
  snapshotFields,
  snapshotOf,
  textOf,
  withSeriesDetails,
  withStoredDetails,
  DETAIL_FIELD_KEYS,
} from "./remoteEventPatch.js";
import {
  claimCalendarSyncPass,
  clearCalendarCursor,
  deleteCalendarRemoteStates,
  deleteEventRemoteStates,
  getCalendarAccountSyncState,
  getEventRemoteState,
  listBoundEventRemoteStates,
  listEventRemoteStates,
  listEventRemoteStatesByRemoteIds,
  listSyncedAccountCalendars,
  moveBoundEventRemoteState,
  recordCalendarSyncSuccess,
  upsertCalendarRemoteState,
  upsertEventRemoteState,
  type CalendarSyncIds,
  type StoredAccountCalendar,
  type BoundRemoteEvent,
  type StoredRemoteEvent,
} from "./calendarSyncStore.js";
import { tellSplitSeries } from "./seriesSplit.js";
import { getEventPushState, listAccountWaitingEventPushes, markPersonalSeriesRead } from "./eventPushStore.js";

export function trackedCalendarsSnapshot(calendars: readonly StoredAccountCalendar[]): TrackedCalendarsSnapshot {
  return calendars.map(({ calendarItemId, remoteId, syncToken, ctag }) => ({
    calendarItemId,
    remoteId,
    syncToken,
    ctag,
  }));
}

export interface SyncedEventChange {
  eventItemId: string;
  calendarItemId: string;
  remoteId: string;
}

/**
 * The outcome of an apply. `applied` lists the Events the pass created (`added`), changed (`changed`) and trashed
 * because the provider deleted them (`cancelled`); `initialSync` is `true` for the account's first completed pass,
 * whose Events are not news. `skipped`: the account is gone or has Calendars off. `superseded`: another pass or a
 * switch changed the tracked calendars since the fetch, a newer pass claimed the account, or an event of the pass was
 * bound to a space Event meanwhile, and the rest of this pass's fetch is discarded.
 */
export type CalendarSyncApplyResult =
  | {
      kind: "applied";
      initialSync: boolean;
      added: SyncedEventChange[];
      changed: SyncedEventChange[];
      cancelled: SyncedEventChange[];
      /** Changes not applied: refused by an Event rule, an override of an unknown series, or an Event trashed here. */
      skippedEvents: number;
    }
  | { kind: "skipped" }
  | { kind: "superseded" };

const REMOTE_CALENDAR_KEYS = ["remoteName", "remoteColor", "readOnly"] as const;
const SYNC_EVENT_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

function sameTracked(stored: readonly StoredAccountCalendar[], tracked: TrackedCalendarsSnapshot): boolean {
  return isDeepStrictEqual(trackedCalendarsSnapshot(stored), tracked);
}

function textProperty(properties: Record<string, unknown>, key: string): string | null {
  const value = properties[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The Event operations a pass applies in one batch transaction at most, which bounds how long a batch holds the
 * account's guard, its calendars' share locks and a pooled connection: an Event created through the choke point costs
 * about 30 ms on a developer machine, several times that on a small host.
 */
export const CALENDAR_SYNC_BATCH_EVENTS = 25;

interface BatchOutcome {
  added: SyncedEventChange[];
  changed: SyncedEventChange[];
  cancelled: SyncedEventChange[];
  notices: CalendarChangeNotice[];
  /** Events whose invitation was notified, which get no added or changed notice of their own. */
  invited: Set<string>;
  skippedEvents: number;
  created: Array<{ calendarItemId: string; remoteId: string; eventItemId: string }>;
}

/**
 * Applies what the adapters fetched in bounded transactions, each under the account's calendar sync guard (at most
 * `guardWaitMs`, else `CalendarAccountSyncBusyError`), so a Calendars switch or removal of the account, its cleanup,
 * an Event push and another pass's steps wait at most one step. Call it with no transaction open.
 *
 * The prepare step re-reads the account and its tracked calendars, writes the calendars, computes the deletions and
 * claims the account for this pass (`apply_pass_id`). Each batch and the final step first check that the account is
 * still live with Calendars on (else `skipped`) and still claimed by this pass (else `superseded`: a newer pass
 * claimed it and applies its own fetch). Committed batches stay when a pass ends early; the cursors are stored only by
 * the final step, so the next pass fetches the same changes again and re-applies them by remote id and snapshot.
 *
 * Calendars: a new remote calendar becomes an account calendar with its `account` edge and a remote state without
 * cursor, so a pass that ends early leaves it tracked; a known one gets changed remote fields; one no longer listed
 * loses its remote state, the bindings of its Events attached to a space end and the cleanup is queued. The Events
 * the provider no longer has are the fetch's `deletions`; what a full fetch did not list is no deletion here.
 *
 * A remote event bound to a space Event (`bound_event_remote_state`) never becomes a personal Event: the prepare step
 * sets its changes, new exceptions and deletions apart (`boundEventSync.ts`), and each is applied to the space Event
 * and then stored in the member's tenant, in two transactions, before the Event batches. A change an Event rule
 * refuses is skipped with its stored state unchanged. The remote event of a state whose binding ended is applied as one
 * the pass does not know, from the provider's answer or else the stored snapshot; the batch that handles it deletes the
 * state, so a pass that ends before leaves it to the next one. A binding found ended by a change releases its whole
 * series that way (`releaseSeries`).
 *
 * A batch that creates personal Events queues `calendarMergeProposals` for them in its transaction; that job proposes
 * their merges with lookalike space Events (`eventMergeProposals.ts`). Before the batches, a space Event without a
 * source of truth that a writable observer binding of the member waits on gets its successor
 * (`calendarSourceTakeover.ts`).
 *
 * A batch takes the share locks of its calendars before any Event row, the order Event writes take them in, re-reads
 * the remote state of its Events and locks their series' rows. When an attach or a pairing bound one of them, or the
 * series of one, to a space Event since the pass was prepared, the batch writes nothing and the pass is `superseded`:
 * the next pass applies the same change to the space Event. An Event whose snapshot equals the fetched one writes
 * nothing; one whose address alone changed updates only its remote state. Each Event is written in a savepoint: an
 * Event rule refusing a value (`ValidationError`) skips that Event, which keeps no remote state and is offered again by
 * a later full fetch. An Event with a pending push is left to its push, which is re-queued; when it is a series, its
 * calendar keeps the cursor, for a push that merges may keep the former ETag (`mergedEtagOf`), which only another read
 * of the resource replaces. After its Event writes, the Events that invite the account (`syncedInvitations.ts`) get or
 * update their Invitations row, and an Event the provider deleted cancels its invitation.
 *
 * The final step stores the cursors, except of a calendar whose changes the next pass has to see again (it keeps the
 * old cursor, or has none when it is to be fetched in full: `refetch`), re-queues the pushes of personal Events
 * that waited for the account to work again or for a series, writes the change notifications collected over the
 * batches, records `ok` and from when on the pass read the calendars (`recordPassRead`), and resolves the account's
 * problem. Except in the account's initial sync, the Events added,
 * cancelled, or changed in title, time or place in a calendar that was tracked before this pass and has `notify` on are
 * notified; a change that leaves those fields as the Event already had them locally (the echo of a local edit) is not
 * news, and an Event whose invitation was notified gets no notice of its own. Whatever `notify` says, the member is told
 * of a series of theirs that was split at the provider (`seriesSplit.ts`). A pass that ends early writes none of
 * these notices; an invitation's own notification commits with its batch. Once the final step committed, the pushes of
 * bound space Events that waited for
 * this pass are queued (`resumeWaitingBoundPushes`), except those whose copy has its deletion held.
 */
export async function applyCalendarSync(pool: Pool, input: CalendarSyncApplyInput): Promise<CalendarSyncApplyResult> {
  const passId = randomUUID();
  const prepared = await withTransaction(pool, (client) => preparePass(client, input, passId));
  if ("kind" in prepared) return prepared;
  const untold = await tellLeftCancellations(pool, input, passId, prepared, prepared.endedBoundStates);
  if (untold !== null) return untold;
  const unpaired = await pairRemoteEvents(pool, input, passId, prepared);
  if (unpaired !== null) return unpaired;
  for (const operation of prepared.boundOperations) {
    const passEnd = await applyBoundOperation(pool, input, passId, prepared, operation);
    if (passEnd !== null) return passEnd;
  }
  // After the pairing and the calendars' `writable` flags committed, and after the bound changes, so a copy deleted
  // in this pass does not take over first. It runs on every pass, so a takeover a failed pass missed is made then.
  await takeOverAwaitingSources(pool, prepared.memberUserId, { calendars: prepared.targets });
  const collected: BatchOutcome = {
    added: [],
    changed: [],
    cancelled: [],
    notices: [],
    invited: new Set(),
    skippedEvents: prepared.refusedBoundChanges,
    created: [],
  };
  const batchEvents = input.batchEvents ?? CALENDAR_SYNC_BATCH_EVENTS;
  for (let start = 0, batch = 1; start < prepared.operations.length; start += batchEvents, batch += 1) {
    const operations = prepared.operations.slice(start, start + batchEvents);
    const outcome = await retryingTransientConflicts(() =>
      withTransaction(pool, (client) => applyBatch(client, input, passId, prepared, operations)),
    );
    if ("kind" in outcome) return outcome;
    collected.added.push(...outcome.added);
    collected.changed.push(...outcome.changed);
    collected.cancelled.push(...outcome.cancelled);
    collected.notices.push(...outcome.notices);
    for (const eventItemId of outcome.invited) collected.invited.add(eventItemId);
    collected.skippedEvents += outcome.skippedEvents;
    for (const { calendarItemId, remoteId, eventItemId } of outcome.created) {
      prepared.itemIds.get(calendarItemId)?.set(remoteId, eventItemId);
    }
    await input.afterBatch?.(batch);
  }
  const result = await withTransaction(pool, (client) => finishPass(client, input, passId, prepared, collected));
  if (result.kind === "applied") await resumeWaitingBoundPushes(pool, prepared, input.readSince);
  return result;
}

async function preparePass(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
): Promise<PreparedPass | PassEnd> {
  const { accountItemId, ids } = input;
  await lockCalendarAccountSync(client, accountItemId, { maxWaitMs: input.guardWaitMs });
  const account = await getItemById(client, ids.mailboxesDatabaseId, accountItemId);
  if (!account || account.deletedAt || !areCalendarsEnabled(account.properties)) return { kind: "skipped" };
  const stored = await listSyncedAccountCalendars(client, ids, accountItemId);
  if (!sameTracked(stored, input.tracked)) return { kind: "superseded" };
  const state = await getCalendarAccountSyncState(client, accountItemId, { forUpdate: true });
  const initialSync = state?.initialSyncCompletedAt == null;

  const storedByRemoteId = new Map(stored.map((calendar) => [calendar.remoteId, calendar]));
  const queueAffinity = createActionQueueAffinity();
  const targets: PassTarget[] = [];
  const notifiedCalendars: NotifiedCalendar[] = [];
  const accountName = textProperty(account.properties, "name") ?? "";
  const memberUserId = await getTenantUserId(client);
  for (const fetched of input.fetched) {
    const { calendar } = fetched;
    const existing = storedByRemoteId.get(calendar.remoteId);
    const remote = { remoteName: calendar.name, remoteColor: calendar.color, readOnly: calendar.readOnly };
    if (existing) {
      const patch = Object.fromEntries(
        REMOTE_CALENDAR_KEYS.filter((key) => !isDeepStrictEqual(existing.properties[key] ?? null, remote[key])).map(
          (key) => [key, remote[key]],
        ),
      );
      if (Object.keys(patch).length > 0) {
        await updateItemWithClient(
          client,
          { databaseId: ids.calendarsDatabaseId, itemId: existing.calendarItemId, propertiesPatch: patch },
          {
            writer: CALENDAR_SYNC_WRITER,
            allowedSystemKeys: REMOTE_CALENDAR_KEYS,
            systemOwnerProcess: CALENDAR_MODULE_ID,
            queueAffinity,
          },
        );
      }
      if (memberUserId !== null) {
        await setMemberBindingsWritable(client, memberUserId, existing.calendarItemId, !calendar.readOnly);
      }
      const notify = !initialSync && existing.properties.notify === true;
      if (notify) {
        notifiedCalendars.push({
          calendarItemId: existing.calendarItemId,
          name: textProperty(existing.properties, "name") ?? calendar.name ?? accountName,
        });
      }
      targets.push({ ...fetched, calendarItemId: existing.calendarItemId, notify });
      continue;
    }
    const created = await createItemWithClient(
      client,
      {
        databaseId: ids.calendarsDatabaseId,
        properties: {
          kind: "account",
          name: null,
          color: null,
          notify: true,
          hidden: false,
          isDefault: false,
          ...remote,
        },
      },
      {
        writer: CALENDAR_SYNC_WRITER,
        allowedSystemKeys: ["kind", ...REMOTE_CALENDAR_KEYS],
        systemOwnerProcess: CALENDAR_MODULE_ID,
        queueAffinity,
      },
    );
    await createRelationWithClient(
      client,
      { relationPropertyId: ids.accountPropertyId, callerItemId: created.id, targetItemId: accountItemId },
      { ownerProcess: CALENDAR_MODULE_ID },
      CALENDAR_SYNC_WRITER,
    );
    // Tracked from now on, with no cursor until the pass completes, so a pass that ends early creates no second one.
    await upsertCalendarRemoteState(client, {
      calendarItemId: created.id,
      remoteId: calendar.remoteId,
      remoteUrl: calendar.url,
      syncToken: null,
      ctag: null,
    });
    // A calendar new to this pass is in its own first sync: its Events are not news.
    targets.push({ ...fetched, calendarItemId: created.id, notify: false });
  }
  const listed = new Set(input.fetched.map(({ calendar }) => calendar.remoteId));
  const vanished = stored
    .filter((calendar) => !listed.has(calendar.remoteId))
    .map((calendar) => calendar.calendarItemId);
  if (vanished.length > 0) {
    await endBoundEventBindings(client, await listBoundEventRemoteStates(client, vanished));
    await deleteCalendarRemoteStates(client, vanished);
    await enqueueCalendarAccountCleanup(client, accountItemId);
  }

  const operations: EventOperation[] = [];
  const boundOperations: BoundOperation[] = [];
  const pairable: PairableEvent<PassTarget>[] = [];
  const itemIds = new Map<string, Map<string, string>>();
  const knownBoundStates = new Set<string>();
  const heldCalendars = new Set<string>();
  const endedBoundStates: BoundRemoteEvent[] = [];
  for (const target of targets) {
    const storedEvents = await listEventRemoteStates(client, target.calendarItemId);
    const storedIds = new Set(storedEvents.map((event) => event.remoteId));
    const taken = await takeUpBoundStates(client, input, target, storedIds);
    const { heldIds } = taken;
    if (taken.isListedLeft) heldCalendars.add(target.calendarItemId);
    const { rows: boundRows, replacedIds } = await takeOverNewIds(client, target, taken.boundRows);
    for (const row of boundRows) knownBoundStates.add(boundStateKey(row));
    // A binding that ended elsewhere (the member left, was removed or became a viewer) leaves the remote event to the
    // personal sync, which treats it as one it does not know, or as deleted when the provider has it no more. Its
    // state stays until the batch that handles it, and until the event is read again while its deletion is held. One
    // that names this tenant, of an exception whose series is live, is offered to the space again as a bound change.
    const { live, ended } = await classifyBoundEvents(client, boundRows);
    endedBoundStates.push(...ended);
    const boundById = new Map(boundRows.map((row) => [row.remoteId, row]));
    const fetchedUpserts = target.changes.upserts.map((event) =>
      withStoredDetails(event, boundById.get(event.remoteId)?.baseSnapshot),
    );
    const fetched = new Set(fetchedUpserts.map((event) => event.remoteId));
    const deletedSeries = new Set(target.changes.deletions);
    const endedDays = ended.filter((row) => deletedSeries.has(seriesRemoteIdOf(row) ?? "")).map((row) => row.remoteId);
    const deleted = new Set(
      [...target.changes.deletions, ...endedDays].filter(
        (remoteId) => !fetched.has(remoteId) && !replacedIds.has(remoteId),
      ),
    );
    const deletions = [...deleted];
    // A day that the space does not have as the member does is settled by the first pass that finds the copy to be the
    // source, in the stored version when the provider sent none, or an older one.
    const unsettled = live.filter(isToSettle).map(({ row }) => row);
    const upserts = [
      ...fetchedUpserts,
      ...[...ended, ...unsettled].flatMap((row) =>
        fetched.has(row.remoteId) || deleted.has(row.remoteId) || heldIds.has(row.remoteId) ? [] : restoredEvent(row),
      ),
    ];
    const liveById = new Map(live.map((entry) => [entry.row.remoteId, entry]));
    const personalUpserts: RemoteEvent[] = [];
    const changes: BoundChange[] = [];
    for (const event of upserts) {
      const own = liveById.get(event.remoteId);
      const series = event.seriesRemoteId === null ? undefined : liveById.get(event.seriesRemoteId);
      // The series is cancelled in this pass, with its exceptions.
      if (series !== undefined && deleted.has(series.row.remoteId)) continue;
      const isPairedSeries = series !== undefined && pairedCopyOf(series.row) !== null;
      if (own !== undefined) {
        const isOlder = isOlderSequence(event, own.row.baseSnapshot);
        if (isOlder && own.row.href !== event.href) {
          // The content stays, but a push finds the event only at its new address.
          await moveBoundEventRemoteState(client, own.row, event.href);
          own.row.href = event.href;
        }
        const versions = !isOlder ? [event] : isToSettle(own) ? restoredEvent(own.row) : [];
        for (const version of versions) changes.push({ kind: "update", live: own, event: version, isPairedSeries });
      } else if (series !== undefined && seriesRemoteIdOf(series.row) === null && !storedIds.has(event.remoteId)) {
        const master = fetchedUpserts.find(({ remoteId }) => remoteId === series.row.remoteId);
        const version = master === undefined ? series.row.baseSnapshot : snapshotOf(master);
        const exception = withSeriesDetails(event, version);
        const former = unjoinedStateOf(boundById.get(event.remoteId), series.row);
        changes.push({ kind: "create", live: series, event: exception, former });
      } else {
        personalUpserts.push(event);
      }
    }
    const resets = await listResetExceptions(client, target, [...storedEvents, ...boundRows], deleted);
    const cancellations = boundCancellations(boundRows, liveById, deletions, resets);
    changes.push(...cancellations);
    boundOperations.push(...changes.map((change) => ({ target, change })));
    pairable.push(...pairableEvents(target, personalUpserts, storedIds));
    const cancelled = new Set(cancellations.map((change) => change.live.row.remoteId));
    const personalDeletions = deletions.filter((remoteId) => !liveById.has(remoteId) && !cancelled.has(remoteId));
    const deletionOf = (remoteId: string): EventOperation => ({
      kind: "delete",
      target,
      remoteId,
      isReset: resets.has(remoteId),
    });
    // An override of a series this pass deletes is skipped.
    itemIds.set(
      target.calendarItemId,
      new Map(
        storedEvents
          .filter((event) => !deleted.has(event.remoteId))
          .map((event) => [event.remoteId, event.eventItemId]),
      ),
    );
    operations.push(...personalDeletions.filter((remoteId) => !resets.has(remoteId)).map(deletionOf));
    for (const event of personalUpserts) {
      if (event.seriesRemoteId === null) operations.push({ kind: "upsert", target, event });
    }
    // An exception is set back to the series as this pass leaves it, and before a new exception of its day.
    operations.push(...personalDeletions.filter((remoteId) => resets.has(remoteId)).map(deletionOf));
    for (const event of personalUpserts) {
      if (event.seriesRemoteId !== null) operations.push({ kind: "upsert", target, event });
    }
  }
  boundOperations.sort((a, b) => boundOrder(a.change) - boundOrder(b.change));
  await claimCalendarSyncPass(client, accountItemId, passId);
  const userId = pairable.length === 0 ? null : memberUserId;
  const pairing =
    userId === null
      ? null
      : { userId, ownAddresses: new Set(await accountOwnAddresses(client, accountItemId, account.properties)) };
  return {
    initialSync,
    targets,
    notifiedCalendars,
    operations,
    itemIds,
    boundOperations,
    knownBoundStates,
    endedBoundStates,
    releasedSeries: new Set(),
    pairedBindingIds: new Set(),
    heldCalendars,
    refusedBoundChanges: 0,
    appliedSeries: [],
    pairable,
    pairing,
    memberUserId,
  };
}

/**
 * The calendar's bound states, once the held deletions among them met what the pass read, and the remote ids of those
 * that stay held, exceptions included, of which `target` then has no change. The mark of an event the pass read after it
 * ends, and the calendar is fetched in full again: what the provider told of it meanwhile was left out. The cursor goes
 * with the mark, so that a pass that ends early leaves the same to the next one. An event that a mark was set on since
 * the fetch, or that the fetch did not ask for, stays held unless the provider deleted it. When it was listed
 * (`isListedLeft`), the next pass has to be told of it again: only the listing tells an address it moved to.
 *
 * An event that was stored when the pass fetched the calendar and that no state holds any more was deleted by a push
 * since: the pass leaves it out and the calendar is fetched in full again.
 */
async function takeUpBoundStates(
  client: PoolClient,
  { readSince }: CalendarSyncApplyInput,
  target: PassTarget,
  personalIds: ReadonlySet<string>,
): Promise<{ boundRows: BoundRemoteEvent[]; heldIds: ReadonlySet<string>; isListedLeft: boolean }> {
  const { calendarItemId } = target;
  const rows = await listBoundEventRemoteStates(client, [calendarItemId]);
  const boundIds = new Set(rows.map((row) => row.remoteId));
  const isSentAway = (remoteId: string) =>
    target.knownIds?.has(remoteId) === true && !personalIds.has(remoteId) && !boundIds.has(remoteId);
  const { upserts } = target.changes;
  const left = upserts.filter(
    ({ remoteId, seriesRemoteId }) => !isSentAway(remoteId) && (seriesRemoteId === null || !isSentAway(seriesRemoteId)),
  );
  if (left.length < upserts.length) {
    target.changes = { ...target.changes, upserts: left };
    target.refetch = true;
  }
  const marked = rows.filter((row) => row.goneSince !== undefined).map((row) => row.remoteId);
  const listed = new Set(left.map((event) => event.remoteId));
  const back = await endGoneMarks(
    client,
    calendarItemId,
    marked.filter((remoteId) => listed.has(remoteId)),
    readSince,
  );
  if (back.length > 0) {
    target.refetch = true;
    await clearCalendarCursor(client, calendarItemId);
  }
  const deleted = new Set(target.changes.deletions.filter((remoteId) => !listed.has(remoteId)));
  const held = new Set(marked.filter((remoteId) => !back.includes(remoteId) && !deleted.has(remoteId)));
  const isListedLeft = [...held].some((remoteId) => listed.has(remoteId));
  target.changes = withoutSeries(target.changes, held, rows);
  const boundRows = back.length === 0 ? rows : await listBoundEventRemoteStates(client, [calendarItemId]);
  const heldIds = new Set(
    rows.filter((row) => held.has(seriesRemoteIdOf(row) ?? row.remoteId)).map((row) => row.remoteId),
  );
  return { boundRows, heldIds, isListedLeft };
}

/**
 * The `deleted` exceptions among `states` whose series, as the provider has it, still has the occurrence: the provider
 * set them back to the series instead of cancelling their day.
 */
async function listResetExceptions(
  client: PoolClient,
  target: PassTarget,
  states: readonly Pick<StoredRemoteEvent, "remoteId" | "baseSnapshot">[],
  deleted: ReadonlySet<string>,
): Promise<Set<string>> {
  const resets = new Set<string>();
  for (const { remoteId, baseSnapshot } of states) {
    const seriesRemoteId = textProperty(baseSnapshot, "seriesRemoteId");
    const start = textProperty(snapshotFields(baseSnapshot), EVENT_RECURRENCE_ID_PROPERTY_KEY);
    if (!deleted.has(remoteId) || seriesRemoteId === null || start === null || deleted.has(seriesRemoteId)) continue;
    const read = target.exceptionSeries?.get(remoteId);
    const listed = target.changes.upserts.find((event) => event.remoteId === seriesRemoteId);
    const stored = states.find((state) => state.remoteId === seriesRemoteId)?.baseSnapshot;
    const series = read !== undefined || listed === undefined ? read : withStoredDetails(listed, stored).fields;
    if (series && (await hasOccurrenceAt(client, { ...series }, start))) resets.add(remoteId);
  }
  return resets;
}

/** The items, in id order, of the series and single Events among `states` and of the series of the exceptions there. */
async function seriesItemIdsOf(
  client: PoolClient,
  calendarItemId: string,
  states: ReadonlyMap<string, StoredRemoteEvent>,
): Promise<string[]> {
  const seriesOf = ({ baseSnapshot }: StoredRemoteEvent) => textProperty(baseSnapshot, "seriesRemoteId");
  const named = [...states.values()].flatMap((state) => seriesOf(state) ?? []).filter((id) => !states.has(id));
  const others = await listEventRemoteStatesByRemoteIds(client, calendarItemId, [...new Set(named)]);
  return [...states.values(), ...others.values()]
    .filter((state) => seriesOf(state) === null)
    .map((state) => state.eventItemId)
    .sort();
}

async function applyBatch(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  operations: readonly EventOperation[],
): Promise<BatchOutcome | PassEnd> {
  const { accountItemId, ids } = input;
  const entered = await enterClaimedStep(client, input, passId);
  if ("kind" in entered) return entered;
  const remoteIdsByCalendar = new Map<string, string[]>();
  const seriesIdsByCalendar = new Map<string, string[]>();
  for (const operation of operations) {
    if (operation.kind === "upsert" && operation.event.seriesRemoteId !== null) {
      const seriesIds = seriesIdsByCalendar.get(operation.target.calendarItemId) ?? [];
      seriesIds.push(operation.event.seriesRemoteId);
      seriesIdsByCalendar.set(operation.target.calendarItemId, seriesIds);
    }
    const remoteId = operation.kind === "delete" ? operation.remoteId : operation.event.remoteId;
    const remoteIds = remoteIdsByCalendar.get(operation.target.calendarItemId) ?? [];
    remoteIds.push(remoteId);
    remoteIdsByCalendar.set(operation.target.calendarItemId, remoteIds);
  }
  const statesByCalendar = new Map<string, Map<string, StoredRemoteEvent>>();
  for (const [calendarItemId, remoteIds] of remoteIdsByCalendar) {
    // Lock order: the calendar before its Events' rows, as an Event write takes them.
    await lockItemForShare(client, ids.calendarsDatabaseId, calendarItemId);
    const named = [...remoteIds, ...(seriesIdsByCalendar.get(calendarItemId) ?? [])];
    const states = await listEventRemoteStatesByRemoteIds(client, calendarItemId, named);
    statesByCalendar.set(calendarItemId, states);
    // An attach or a pairing holds these rows while it moves a series with its exceptions, so it is over by the check
    // below, or it waits for the batch and finds the exceptions the batch creates. All of them lock a series before its
    // exceptions. A pairing of copies in several calendars can still deadlock with a batch of these calendars, which
    // locks one calendar's Events after the other's, and a batch that loses is run again.
    for (const seriesItemId of await seriesItemIdsOf(client, calendarItemId, states)) {
      await lockItemById(client, ids.eventsDatabaseId, seriesItemId);
    }
    if (await boundSincePrepared(client, pass, calendarItemId, named)) return { kind: "superseded" };
  }
  for (const [calendarItemId, remoteIds] of remoteIdsByCalendar) {
    await deleteSettledBoundStates(client, pass, calendarItemId, remoteIds);
  }

  const outcome: BatchOutcome = {
    added: [],
    changed: [],
    cancelled: [],
    notices: [],
    invited: new Set(),
    skippedEvents: 0,
    created: [],
  };
  const createdHere = new Map<string, string>();
  const queueAffinity = createActionQueueAffinity();
  const released: string[] = [];
  const pushesToRequeue = new Set<string>();
  /** The Events this batch wrote or whose snapshot changed, which may stand for an invitation. */
  const restated: RestatedEvent[] = [];
  for (const operation of operations) {
    const { calendarItemId, notify } = operation.target;
    if (operation.kind === "delete") {
      const event = statesByCalendar.get(calendarItemId)?.get(operation.remoteId);
      if (!event) continue;
      if (await hasPendingPush(client, ids, event.eventItemId)) {
        pushesToRequeue.add(event.eventItemId);
        if (isSeries(snapshotFields(event.baseSnapshot))) pass.heldCalendars.add(calendarItemId);
        continue;
      }
      if (operation.isReset && !event.deleted) {
        const reset = await resetPersonalOccurrence(client, ids.eventsDatabaseId, event.eventItemId, queueAffinity);
        if (reset !== null) {
          outcome.changed.push({ eventItemId: event.eventItemId, calendarItemId, remoteId: operation.remoteId });
          if (notify && reset.news) {
            outcome.notices.push({
              kind: "changed",
              eventItemId: event.eventItemId,
              calendarItemId,
              snapshot: { ...event.baseSnapshot, fields: reset.fields },
              etag: event.etag === null ? null : `reset:${event.etag}`,
            });
          }
          continue;
        }
      }
      if (!event.deleted) {
        await itemDeleteWithClient(client, ids.eventsDatabaseId, event.eventItemId, {
          queueAffinity,
          writer: CALENDAR_SYNC_WRITER,
        });
        outcome.cancelled.push({ eventItemId: event.eventItemId, calendarItemId, remoteId: operation.remoteId });
        if (notify) {
          outcome.notices.push({
            kind: "cancelled",
            eventItemId: event.eventItemId,
            calendarItemId,
            snapshot: event.baseSnapshot,
            etag: event.etag,
          });
        }
      }
      released.push(event.eventItemId);
      continue;
    }
    const series = operation.event.seriesRemoteId;
    const existing = statesByCalendar.get(calendarItemId)?.get(operation.event.remoteId);
    const seriesItemId =
      series === null
        ? null
        : (createdHere.get(`${calendarItemId}\n${series}`) ?? pass.itemIds.get(calendarItemId)?.get(series));
    const event = await withKnownDetails(client, operation.event, existing, seriesItemId);
    const outcomeOfEvent = await applyEvent(client, {
      ids,
      accountItemId,
      exceptionDays: () => exceptionDaysOfSeries(pass, calendarItemId, event.remoteId),
      calendarItemId,
      event,
      existing,
      seriesItemId,
      queueAffinity,
      notify,
    });
    if (outcomeOfEvent.kind === "pendingPush") {
      pushesToRequeue.add(outcomeOfEvent.eventItemId);
      if (isSeries(event.fields) || (existing !== undefined && isSeries(snapshotFields(existing.baseSnapshot)))) {
        pass.heldCalendars.add(calendarItemId);
      }
      continue;
    }
    if (outcomeOfEvent.kind === "skipped") {
      outcome.skippedEvents += 1;
      continue;
    }
    if (outcomeOfEvent.kind !== "unchanged" || outcomeOfEvent.restated) {
      restated.push({ eventItemId: outcomeOfEvent.eventItemId, calendarItemId, event });
    }
    const change = { eventItemId: outcomeOfEvent.eventItemId, calendarItemId, remoteId: event.remoteId };
    if (outcomeOfEvent.kind === "created") {
      outcome.added.push(change);
      createdHere.set(`${calendarItemId}\n${event.remoteId}`, outcomeOfEvent.eventItemId);
      outcome.created.push(change);
    }
    if (outcomeOfEvent.kind === "updated") outcome.changed.push(change);
    if (notify && (outcomeOfEvent.kind === "created" || (outcomeOfEvent.kind === "updated" && outcomeOfEvent.news))) {
      outcome.notices.push({
        kind: outcomeOfEvent.kind === "created" ? "added" : "changed",
        eventItemId: outcomeOfEvent.eventItemId,
        calendarItemId,
        snapshot: snapshotOf(event),
        // Such an answer has its former ETag, under which an earlier change may have been told: its content names it.
        etag: event.hasUnreadOverrides === true ? null : event.etag,
      });
    }
  }
  await deleteEventRemoteStates(client, released);
  for (const eventItemId of [...pushesToRequeue].sort()) await enqueueCalendarEventPush(client, eventItemId);
  // Queued with the Events: a later pass sees them unchanged, so only the queue's retry can make up a failure.
  await enqueueCalendarMergeProposals(client, outcome.created);
  outcome.invited = await reconcileSyncedInvitations(client, {
    accountItemId,
    ownAddresses: await accountOwnAddresses(client, accountItemId, entered.account.properties),
    initialSync: pass.initialSync,
    events: restated,
    cancelledEventItemIds: outcome.cancelled.map((change) => change.eventItemId),
  });
  return outcome;
}

async function finishPass(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  collected: BatchOutcome,
): Promise<CalendarSyncApplyResult> {
  const { accountItemId, ids } = input;
  const entered = await enterClaimedStep(client, input, passId);
  if ("kind" in entered) return entered;
  for (const { calendar, changes, refetch, calendarItemId } of pass.targets) {
    // A calendar fetched in full again sees its held changes again too.
    if (pass.heldCalendars.has(calendarItemId) && !refetch) continue;
    await upsertCalendarRemoteState(client, {
      calendarItemId,
      remoteId: calendar.remoteId,
      remoteUrl: calendar.url,
      syncToken: refetch ? null : changes.nextSyncState.syncToken,
      ctag: refetch ? null : (changes.nextSyncState.ctag ?? calendar.ctag),
    });
  }
  const waiting = await listAccountWaitingEventPushes(
    client,
    ids,
    pass.targets.map((target) => target.calendarItemId),
  );
  await markPersonalSeriesRead(client, waiting, input.readSince);
  for (const eventItemId of waiting) await enqueueCalendarEventPush(client, eventItemId);
  await notifyCalendarChanges(client, {
    accountItemId,
    calendars: pass.notifiedCalendars,
    ownAddresses: await accountOwnAddresses(client, accountItemId, entered.account.properties),
    notices: collected.notices.filter(
      (notice) => notice.kind === "cancelled" || !collected.invited.has(notice.eventItemId),
    ),
  });
  await tellSplitSeries(client, { ids, accountItemId }, pass, collected.added);
  await recordCalendarSyncSuccess(client, accountItemId);
  await recordPassRead(client, ids, accountItemId, input.readSince);
  await resolveProblem(client, { dedupeKey: calendarProblemKey(accountItemId), resolutionKind: "recovered" });
  // The account's calendars are known from its first completed pass on, so its push channels need not wait for the
  // hourly maintenance sweep.
  if (pass.initialSync) await enqueueCalendarPushChannels(client, accountItemId);
  return {
    kind: "applied",
    initialSync: pass.initialSync,
    added: collected.added,
    changed: collected.changed,
    cancelled: collected.cancelled,
    skippedEvents: collected.skippedEvents,
  };
}

function isSeries({ recurrenceRule }: Partial<Record<keyof RemoteEventFields, unknown>>): boolean {
  return textOf(recurrenceRule) !== null;
}

type EventOutcome =
  | { kind: "created"; eventItemId: string }
  /** `restated`: the provider's snapshot changed (participants, an answer) without a field to write. */
  | { kind: "unchanged"; eventItemId: string; restated: boolean }
  /** A local change of the Event waits for its push, which merges the provider's change in. */
  | { kind: "pendingPush"; eventItemId: string }
  /** `news`: the provider changed a notified field to a value the Event did not already have. */
  | { kind: "updated"; eventItemId: string; news: boolean }
  | { kind: "skipped" };

/** The days of a series the pass brings an exception for, whose items those take over (`adoptLocalOccurrence`). */
function exceptionDaysOfSeries(pass: PreparedPass, calendarItemId: string, seriesRemoteId: string): Set<string> {
  const days = new Set<string>();
  for (const operation of pass.operations) {
    if (operation.kind !== "upsert" || operation.target.calendarItemId !== calendarItemId) continue;
    const { recurrenceId } = operation.event.fields;
    if (operation.event.seriesRemoteId === seriesRemoteId && recurrenceId !== null) days.add(dayOfStart(recurrenceId));
  }
  return days;
}

/** The event with what the provider hides of it as the sync stored it last, a new exception with that of its series. */
async function withKnownDetails(
  client: PoolClient,
  event: RemoteEvent,
  existing: StoredRemoteEvent | undefined,
  seriesItemId: string | null | undefined,
): Promise<RemoteEvent> {
  if (event.detailsHidden !== true) return event;
  if (existing !== undefined || seriesItemId == null) return withStoredDetails(event, existing?.baseSnapshot);
  return withSeriesDetails(event, (await getEventRemoteState(client, seriesItemId))?.baseSnapshot);
}

/** What a new exception is made with: when its details are hidden, those its series has here. */
async function newExceptionFields(
  client: PoolClient,
  { eventsDatabaseId }: CalendarSyncIds,
  { fields, detailsHidden }: RemoteEvent,
  seriesItemId: string,
): Promise<RemoteEventFields> {
  const series = detailsHidden === true ? await getItemById(client, eventsDatabaseId, seriesItemId) : null;
  if (series === null) return fields;
  const { name, place, description, url } = series.properties;
  return { ...fields, name: textOf(name), place: textOf(place), description: textOf(description), url: textOf(url) };
}

async function applyEvent(
  client: PoolClient,
  input: {
    ids: CalendarSyncIds;
    accountItemId: string;
    /** For a series: the days the pass brings an exception of the provider for. */
    exceptionDays: () => ReadonlySet<string>;
    calendarItemId: string;
    event: RemoteEvent;
    existing: StoredRemoteEvent | undefined;
    /** `null` for a master; `undefined` for an override whose series is not stored. */
    seriesItemId: string | null | undefined;
    queueAffinity: ReturnType<typeof createActionQueueAffinity>;
    /** Whether a change of this Event may be notified, which needs the Event's values before the write. */
    notify: boolean;
  },
): Promise<EventOutcome> {
  const { ids, calendarItemId, event, existing, seriesItemId, queueAffinity, notify } = input;
  const log = { calendarItemId, eventItemId: existing?.eventItemId };
  if (seriesItemId === undefined) {
    logger.warn(log, "Calendar sync skipped an override whose series is not stored");
    return { kind: "skipped" };
  }
  // A synced Event the user trashed here stays in the trash; pushing that to the provider is the write-back's.
  if (existing?.deleted === true) return { kind: "skipped" };
  const snapshot = snapshotOf(event);
  const remoteState = {
    calendarItemId,
    remoteId: event.remoteId,
    href: event.href,
    etag: event.etag,
    baseSnapshot: snapshot,
  };
  if (existing && isDeepStrictEqual(existing.baseSnapshot, snapshot)) {
    if (existing.href !== event.href || existing.etag !== event.etag) {
      await upsertEventRemoteState(client, { ...remoteState, eventItemId: existing.eventItemId });
    }
    return { kind: "unchanged", eventItemId: existing.eventItemId, restated: false };
  }
  if (existing && (await hasPendingPush(client, ids, existing.eventItemId))) {
    return { kind: "pendingPush", eventItemId: existing.eventItemId };
  }
  const options = { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: SYNC_EVENT_SYSTEM_KEYS, queueAffinity };
  try {
    return await withSavepoint(client, async (): Promise<EventOutcome> => {
      if (existing) {
        const base = snapshotFields(existing.baseSnapshot);
        const changes = providerChanges(event.fields, base, seriesItemId !== null);
        const before =
          Object.keys(changes).length > 0
            ? await getItemById(client, ids.eventsDatabaseId, existing.eventItemId)
            : null;
        const patch =
          before === null || seriesItemId !== null
            ? changes
            : withMergedExceptionDates(changes, before.properties, { base, fields: event.fields, isObserver: false });
        const notified = notify ? NOTIFIED_EVENT_FIELD_KEYS.filter((key) => Object.hasOwn(patch, key)) : [];
        const news = notified.some((key) => !isDeepStrictEqual(before?.properties[key] ?? null, patch[key]));
        if (Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) {
          Object.assign(patch, clearsRecurrenceReplacedByProviderRule(before?.properties));
        }
        if (Object.keys(patch).length > 0) {
          await updateItemWithClient(
            client,
            { databaseId: ids.eventsDatabaseId, itemId: existing.eventItemId, propertiesPatch: patch },
            options,
          );
        }
        await upsertEventRemoteState(client, { ...remoteState, eventItemId: existing.eventItemId });
        if (seriesItemId === null && changesDays(event.fields, base)) {
          const { accountItemId } = input;
          const series = { ids, accountItemId, calendarItemId, eventItemId: existing.eventItemId, version: event.etag };
          await trashGoneDays(client, series, queueAffinity, input.exceptionDays());
        }
        return Object.keys(patch).length > 0
          ? { kind: "updated", eventItemId: existing.eventItemId, news }
          : { kind: "unchanged", eventItemId: existing.eventItemId, restated: true };
      }
      if (seriesItemId !== null) {
        const adopted = await adoptLocalOccurrence(client, { ids, seriesItemId, event, remoteState, options, notify });
        if (adopted !== null) return adopted;
      }
      const fields = seriesItemId === null ? event.fields : await newExceptionFields(client, ids, event, seriesItemId);
      const created = await createEventInCalendar(
        client,
        { properties: createProperties(fields, seriesItemId) },
        calendarItemId,
        options,
      );
      await upsertEventRemoteState(client, { ...remoteState, eventItemId: created.id });
      return { kind: "created", eventItemId: created.id };
    });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    logger.warn({ ...log, field: refusedField(error) }, "Calendar sync skipped an Event an Event rule refused");
    return { kind: "skipped" };
  }
}

/**
 * A provider override of an occurrence that has an item here the provider never had (made for the occurrence's page
 * and sent nowhere while it equals its series) becomes that item's, instead of a second item of the same day: the
 * provider's fields are written onto it, without hidden details, and its remote state stored. An item whose push is
 * pending keeps its fields for the push, which reads the override and merges it with what the item changed of its
 * series' content: that is stored as the snapshot, without an ETag (`awaitsMerge`). `null` when there is no such item.
 */
async function adoptLocalOccurrence(
  client: PoolClient,
  input: {
    ids: CalendarSyncIds;
    seriesItemId: string;
    event: RemoteEvent;
    remoteState: Omit<Parameters<typeof upsertEventRemoteState>[1], "eventItemId">;
    options: Parameters<typeof updateItemWithClient>[2];
    notify: boolean;
  },
): Promise<EventOutcome | null> {
  const { ids, seriesItemId, event, remoteState, options, notify } = input;
  const recurrenceId = event.fields.recurrenceId;
  if (typeof recurrenceId !== "string") return null;
  const { rows } = await client.query<{ id: string }>(
    `SELECT i.id FROM items i
      WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>'${EVENT_SERIES_ID_PROPERTY_KEY}' = $2
        AND (i.properties->>'occurrenceDate' = $3 OR left(i.properties->>'recurrenceId', 10) = $3)
        AND NOT EXISTS (SELECT 1 FROM event_remote_state s WHERE s.event_item_id = i.id)
      ORDER BY i.id
      LIMIT 1`,
    [ids.eventsDatabaseId, seriesItemId, recurrenceId.slice(0, 10)],
  );
  const local = rows[0];
  if (local === undefined) return null;
  if (await hasPendingPush(client, ids, local.id)) {
    const series = await getItemById(client, ids.eventsDatabaseId, seriesItemId);
    const tenantZone = await getSystemTimezone(client);
    assertValidTimezone(tenantZone);
    const mergeBase =
      series === null ? null : seriesDayFields(series, dayOfStart(recurrenceId), tenantZone, event.fields);
    await upsertEventRemoteState(client, {
      ...remoteState,
      ...(mergeBase === null ? {} : { etag: null, baseSnapshot: mergeBaseSnapshot(event, mergeBase) }),
      eventItemId: local.id,
    });
    return { kind: "pendingPush", eventItemId: local.id };
  }
  const before = await getItemById(client, ids.eventsDatabaseId, local.id);
  if (before === null) return null;
  const patch = providerChanges(event.fields, before.properties, true);
  if (event.detailsHidden === true) for (const key of DETAIL_FIELD_KEYS) delete patch[key];
  const news =
    notify &&
    NOTIFIED_EVENT_FIELD_KEYS.some(
      (key) => Object.hasOwn(patch, key) && !isDeepStrictEqual(before.properties[key] ?? null, patch[key]),
    );
  if (Object.keys(patch).length > 0) {
    await updateItemWithClient(
      client,
      { databaseId: ids.eventsDatabaseId, itemId: local.id, propertiesPatch: patch },
      options,
    );
  }
  await upsertEventRemoteState(client, { ...remoteState, eventItemId: local.id });
  return Object.keys(patch).length > 0
    ? { kind: "updated", eventItemId: local.id, news }
    : { kind: "unchanged", eventItemId: local.id, restated: true };
}

/**
 * Read under the Event's row lock, which every writer of its push state holds, so a local change recorded after this
 * check waits for the pass to commit and is pushed against what it wrote.
 */
async function hasPendingPush(client: PoolClient, ids: CalendarSyncIds, eventItemId: string): Promise<boolean> {
  await lockItemById(client, ids.eventsDatabaseId, eventItemId);
  return (await getEventPushState(client, eventItemId))?.status === "pending";
}
