// The part of a sync pass that concerns space Events bound to the account's calendars, or that may become bound: the
// pairing of a member's copies of space Events, the changes of bound events applied to the space and stored in the
// member's tenant, the series a binding that ended gives back to the personal sync, and the pushes that waited for the
// account. The space side of one change is `boundEventSync.ts`.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { currentTenantScope, errorName, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemForShare } from "../../chokePoint/itemsStore.js";
import { runAfterCommit, withTransaction } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { getActiveSpaceMembership, listActiveSpaceMemberships } from "../../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../../tenancy/userTenants.js";
import { boundMasterIdOf } from "../boundEventWriteGuard.js";
import {
  getSourceOfTruthBinding,
  getSpaceEventBindingById,
  insertActiveSpaceEventBinding,
  setFollowerRole,
  type NewSpaceEventBinding,
  type SpaceEventBinding,
} from "../calendarBindingStore.js";
import { logger } from "../logger.js";
import { hasOccurrenceAt } from "../occurrenceReset.js";
import { dayOfStart } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  findSpaceEventsByUid,
  matchFor,
  replacedMaster,
  spaceEventKey,
  uidOf,
  type PairableEvent,
  type SpaceEventMatch,
  type UidLookup,
} from "./boundEventPairing.js";
import {
  copyIn,
  exceptionsByDay,
  fieldsOf,
  followingSnapshot,
  isToSettle,
  newExceptionDays,
  ownSeriesDay,
  pairedBeside,
  pairedCopyOf,
  pairedWithException,
  replacedDayBase,
  restoredEvent,
  seriesOf,
  storedEvent,
  takenOver,
  unsettledDaysOf,
  withoutPairedCopy,
  withPairedCopy,
  type EventCopy,
} from "./boundEventCopy.js";
import { applyBoundChangeWithMove } from "./boundEventMove.js";
import { returnCancelledEvent } from "./boundEventReturn.js";
import { tellCancelledChange, settleDeletedChanges, type PushedSpaceEvent } from "./boundEventOverwritten.js";
import {
  listAccountWaitingBoundEventPushes,
  listCancelledBoundEventPushes,
  markSeriesRead,
} from "./boundEventPushStore.js";
import {
  leftBehindSnapshot,
  restartDayAttempts,
  resumeExceptionPush,
  seriesRemoteIdOf,
  type BoundBinding,
  type BoundChange,
  type BoundSpaceOutcome,
  type LiveBoundEvent,
} from "./boundEventSync.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { decideDeletion, holdDeletion } from "./heldDeletions.js";
import { listEventsWithHeldDeletion, type SpaceEventCopy } from "./heldDeletionStore.js";
import {
  enterClaimedStep,
  inClaimedStep,
  refusedField,
  syncWindow,
  type BoundOperation,
  type CalendarSyncApplyInput,
  type PassEnd,
  type PassTarget,
  type PreparedPass,
} from "./calendarSyncPass.js";
import {
  completeBoundEventSnapshot,
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  forgetBoundDayBases,
  getBoundEventRemoteStateOfSpaceEvent,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  moveBoundEventRemoteState,
  updateBoundEventRemoteState,
  type BoundRemoteEvent,
} from "./calendarSyncStore.js";
import {
  baseFieldsOf,
  boundMergeBaseSnapshot,
  dayBaseOf,
  hasUnseenDetails,
  heldBackSnapshot,
  isHeldBack,
  providedVersion,
  snapshotFields,
  snapshotOf,
  withDayBase,
  withSeriesDetails,
  withStoredDetails,
} from "./remoteEventPatch.js";
import { invitationOf } from "./syncedInvitations.js";

/** One bound remote event of one space Event, as the pass knows it. */
export function boundStateKey(
  row: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "spaceTenantId" | "spaceEventId">,
) {
  return [row.calendarItemId, row.remoteId, row.spaceTenantId, row.spaceEventId].join("\n");
}

const seriesKey = (calendarItemId: string, remoteId: string): string => `${calendarItemId}\n${remoteId}`;

/**
 * After an applied pass: the provider answered the account's fetches, so the changes of space Events that wait for its
 * sign-in or grant, for the member's tenant to be active, or for a held deletion of the source's copy to be decided, can
 * go on, except those whose copy still has its deletion held. Queues their pushes, in one transaction of each space the
 * member belongs to. A push that waits in
 * the queue is one job with it; one that runs holds the lease, which the new job waits for. The pass has written its
 * changes already, so a space that fails is logged and left to the next pass, which finds its pushes still waiting.
 */
export async function resumeWaitingBoundPushes(
  pool: Pool,
  { memberUserId, targets }: PreparedPass,
  readSince: string,
): Promise<void> {
  if (memberUserId === null) return;
  const calendarItemIds = targets.map((target) => target.calendarItemId);
  const held = await withTransaction(pool, (client) => listEventsWithHeldDeletion(client));
  await runDetachedAsSystem("calendar-bound-push-resume", async () => {
    for (const { tenantId: spaceId } of await listActiveSpaceMemberships(pool, memberUserId)) {
      try {
        await runInTenant(spaceId, () =>
          withTransaction(pool, async (client) => {
            if ((await getActiveSpaceMembership(client, spaceId, memberUserId)) === null) return;
            const waiting = await listAccountWaitingBoundEventPushes(
              client,
              spaceId,
              memberUserId,
              calendarItemIds,
              held.filter((copy) => copy.spaceId === spaceId),
            );
            await markSeriesRead(client, waiting, readSince);
            for (const eventItemId of waiting) await enqueueCalendarBoundEventPush(client, eventItemId);
          }),
        );
      } catch (error) {
        logger.error(
          { spaceId, errorName: errorName(error) },
          "Calendar sync could not resume a space's waiting pushes",
        );
      }
    }
  });
}

interface CancelledChange {
  calendarItemId: string;
  event: PushedSpaceEvent;
}

/** The lost changes of the space's Events among `eventItemIds` that wait to be told; none once the member left. */
async function readCancelledChanges(
  pool: Pool,
  spaceId: string,
  memberUserId: string,
  eventItemIds: readonly string[],
): Promise<CancelledChange[]> {
  return runDetachedAsSystem("calendar-bound-sync", () =>
    runInTenant(spaceId, () =>
      withTransaction(pool, async (client) => {
        if ((await getActiveSpaceMembership(client, spaceId, memberUserId)) === null) return [];
        const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
        const cancelled = await listCancelledBoundEventPushes(client, memberUserId, eventItemIds);
        if (events === null || cancelled.length === 0) return [];
        const spaceZone = await getSystemTimezone(client);
        const changes: CancelledChange[] = [];
        for (const { eventItemId, calendarItemId, privateDetails, restoresDay } of cancelled) {
          const item = await getItemById(client, events.id, eventItemId);
          if (item === null) continue;
          const masterId = boundMasterIdOf(item);
          const series = masterId === item.id ? null : await getItemById(client, events.id, masterId);
          changes.push({ calendarItemId, event: { item, series, privateDetails, spaceZone, restoresDay } });
        }
        return changes;
      }),
    ),
  );
}

/**
 * Tells the changes of `rows` that were lost when their Events were cancelled and that nothing told: the pass that
 * cancelled them ended before it did, or a push is about to. The pass deletes these states, without which the push
 * that waits to tell a change no longer knows it.
 */
export async function tellLeftCancellations(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  { memberUserId }: PreparedPass,
  rows: readonly BoundRemoteEvent[],
): Promise<PassEnd | null> {
  const own = ownTenantId();
  const changes: (CancelledChange & { spaceId: string })[] = [];
  for (const spaceId of new Set(rows.map((row) => row.spaceTenantId))) {
    // The state of an exception not stored with its item yet names the member's own tenant.
    if (memberUserId === null || spaceId === own) continue;
    const eventIds = rows.filter((row) => row.spaceTenantId === spaceId).map((row) => row.spaceEventId);
    const cancelled = await readCancelledChanges(pool, spaceId, memberUserId, eventIds);
    changes.push(...cancelled.map((change) => ({ spaceId, ...change })));
  }
  if (changes.length === 0) return null;
  return withTransaction(pool, async (client): Promise<PassEnd | null> => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    const { accountItemId, ids } = input;
    for (const { event, ...calendar } of changes) {
      await tellCancelledChange(client, { ...calendar, accountItemId, ids }, event);
    }
    return null;
  });
}

/**
 * Pairs the pass's remote events that are copies of a space Event of the member's: the UID is looked up in the member's
 * spaces with no transaction open, then each match is written in one transaction of the member's tenant, which reads
 * the membership `FOR SHARE` and writes nothing for one that is no longer active. A paired event has a binding of the
 * member for the calendar (`attendee` when the account is an attendee of an event someone else organizes, `observer`
 * otherwise) and its remote state, and is no personal Event. An event with the UID of the member's own copy that is an
 * Event's source of truth is a copy of that Event too; a binding made for it is `merged` when the Event has another UID.
 * An Event that the deletion of the member's copy cancelled comes back first (`returnCancelledEvent`).
 * The states the event and its overrides still have from a binding that ended are replaced; that of an override names the
 * member's own tenant, held back, until the change that applies it, so a pass that ends before it leaves the exception to
 * the next one. Beside the member's own source it is not held back, and names an item at once when the source's copy, of
 * a day the space has as that does, or a trash that waits tells which.
 *
 * A binding has one remote master. An event whose UID the pass's deletion of a bound event frees takes over that one's
 * binding (`replaceMaster`), and the new copy of the member's source gets that of a deleted copy with another UID as if
 * the binding were new, or, when that one became the source since the lookup, as a new version of the copy that was the
 * source then. One that has the UID of a copy in its own calendar whose deletion stays held is left to the next pass, for
 * which the calendar's cursor stays. Any other event of a binding that has a master already stays a personal Event.
 */
export async function pairRemoteEvents(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
): Promise<PassEnd | null> {
  const { pairing } = pass;
  if (pairing === null) return null;
  const lookups = new Map<string, Set<string>>();
  for (const { event, overrides } of pass.pairable) {
    const uid = uidOf(event);
    if (uid === null) continue;
    const recurrenceIds = lookups.get(uid) ?? new Set<string>();
    for (const override of overrides) {
      if (override.fields.recurrenceId !== null) recurrenceIds.add(override.fields.recurrenceId);
    }
    lookups.set(uid, recurrenceIds);
  }
  const requested: UidLookup[] = [...lookups].map(([uid, recurrenceIds]) => ({
    uid,
    recurrenceIds: [...recurrenceIds],
  }));
  const matches = await findSpaceEventsByUid(pool, pairing.userId, requested, deletedCopies(pass));
  const paired = new Set<RemoteEvent>();
  const given = new Set<string>();
  for (const candidate of pass.pairable) {
    const { calendar, calendarItemId } = candidate.target;
    const isWritable = !calendar.readOnly && invitationOf(candidate.event, pairing.ownAddresses) === null;
    const found = matches.get(uidOf(candidate.event) ?? "") ?? [];
    let match = matchFor(found, { calendarItemId, isWritable }, given);
    if (match?.returning != null && !(await returnCancelledEvent(pool, pairing.userId, match, candidate))) {
      const others = found.filter(({ returning }) => returning === null);
      match = matchFor(others, { calendarItemId, isWritable }, given);
    }
    const deleted = deletedMasterFor(pass, candidate, match);
    // Its base is the source's copy, not the deleted one, which is another event.
    const isBesideSource = match?.sourceCopy != null && deleted?.row.baseSnapshot.icalUid !== uidOf(candidate.event);
    const replaced =
      deleted === null || isBesideSource ? null : await replaceMaster(pool, input, passId, candidate, deleted);
    if (deleted !== null && replaced !== null) {
      if ("kind" in replaced) return replaced;
      dropChangesOf(pass, deleted.row);
      pass.boundOperations.push(...replaced.changes.map((change) => ({ target: candidate.target, change })));
      for (const row of replaced.stored) pass.knownBoundStates.add(boundStateKey(row));
      for (const event of [candidate.event, ...candidate.overrides]) paired.add(event);
      if (match !== undefined && isWritable) given.add(spaceEventKey(match));
      continue;
    }
    if (match === undefined) continue;
    const isLost = match.lostFrom === calendarItemId && !given.has(spaceEventKey(match));
    if (isWritable && deleted === null && isLost) {
      // The deletion of the copy it replaces stays held in this pass. The one that reads it needs the new copy, which the
      // provider lists again for the same cursor.
      for (const event of [candidate.event, ...candidate.overrides]) paired.add(event);
      pass.heldCalendars.add(calendarItemId);
      continue;
    }
    const overrides = candidate.overrides.map((override) => withSeriesDetails(override, snapshotOf(candidate.event)));
    const freed = isBesideSource ? deleted : null;
    const outcome = await pairOne(pool, input, passId, { ...pairing, pass }, { ...candidate, overrides }, match, freed);
    if ("kind" in outcome) return outcome;
    if (outcome.paired === null) continue;
    if (isWritable) given.add(spaceEventKey(match));
    if (freed !== null) dropChangesOf(pass, freed.row);
    for (const row of outcome.stored) pass.knownBoundStates.add(boundStateKey(row));
    pass.pairedBindingIds.add(outcome.paired.binding.bindingId);
    pass.boundOperations.push(...outcome.changes.map((change) => ({ target: candidate.target, change })));
    paired.add(candidate.event);
    for (const override of candidate.overrides) paired.add(override);
    for (const override of overrides) {
      const state = outcome.stored.find((row) => row.remoteId === override.remoteId);
      if (state === undefined || state.spaceTenantId === match.spaceId) continue;
      pass.boundOperations.push({
        target: candidate.target,
        change: { kind: "create", live: outcome.paired, event: override, isHeld: isHeldBack(state) },
      });
    }
  }
  pass.operations = pass.operations.filter((operation) => operation.kind !== "upsert" || !paired.has(operation.event));
  pass.boundOperations.sort((a, b) => boundOrder(a.change) - boundOrder(b.change));
  return null;
}

/** Another event took the place of the bound `master`, so the pass applies no change of it or its exceptions. */
function dropChangesOf(pass: PreparedPass, { calendarItemId, remoteId }: BoundRemoteEvent): void {
  pass.boundOperations = pass.boundOperations.filter(
    ({ target, change }) => target.calendarItemId !== calendarItemId || seriesOf(change) !== remoteId,
  );
}

/** The bound masters and single Events this pass deletes. */
const deletedMasters = ({ boundOperations }: PreparedPass): LiveBoundEvent[] =>
  boundOperations.flatMap(({ change }) =>
    change.kind === "cancel" && seriesRemoteIdOf(change.live.row) === null ? [change.live] : [],
  );

const deletedCopies = (pass: PreparedPass): SpaceEventCopy[] =>
  deletedMasters(pass).map(({ row: { calendarItemId, spaceTenantId: spaceId, spaceEventId: eventId } }) => ({
    calendarItemId,
    spaceId,
    eventId,
  }));

/** The bound master or single Event this pass deletes in the candidate's calendar whose place the candidate takes. */
function deletedMasterFor(
  pass: PreparedPass,
  { target, event }: PairableEvent<PassTarget>,
  match: SpaceEventMatch | undefined,
): LiveBoundEvent | null {
  // In the order of the provider's deletions, as `readExceptionSeries` finds the series an exception is read in.
  const deleted = deletedMasters(pass).filter(({ row }) => row.calendarItemId === target.calendarItemId);
  const replaced = replacedMaster(
    deleted.map(({ row }) => row),
    uidOf(event),
    match,
  );
  return deleted.find(({ row }) => row === replaced) ?? null;
}

/** The state of `remote` as the provider holds it, for `spaceEventId` of `spaceTenantId`. */
function newState(
  calendarItemId: string,
  remote: RemoteEvent,
  spaceTenantId: string,
  spaceEventId: string,
): BoundRemoteEvent {
  return {
    calendarItemId,
    remoteId: remote.remoteId,
    href: remote.href,
    etag: remote.etag,
    baseSnapshot: snapshotOf(remote),
    spaceTenantId,
    spaceEventId,
  };
}

/** The member's own tenant, in whose scope the bound states are written. */
export function ownTenantId(): string {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("Bound states are written in the scope of a tenant");
  return scope.tenantId;
}

/**
 * Gives the binding of `deleted`, whose remote event the provider deleted in this pass, the new remote event: its state
 * replaces the old one, and so do its overrides' states those of the exceptions of the same days. Returns what the pass
 * then applies instead of the deletion: the event and each such override as a change of the deleted one, every other
 * override as a new exception, and an exception the new series has none for as deleted. What the provider hides of them
 * is that of the versions they replace. `null` when the state is gone.
 */
async function replaceMaster(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  { target, event: answer, overrides }: PairableEvent<PassTarget>,
  { row: { remoteId }, binding: deletedBinding }: LiveBoundEvent,
): Promise<PassEnd | { stored: BoundRemoteEvent[]; changes: BoundChange[] } | null> {
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    const { calendarItemId } = target;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, calendarItemId);
    const states = await listBoundEventRemoteStates(client, [calendarItemId]);
    const deleted = states.find((row) => row.remoteId === remoteId);
    if (deleted === undefined) return null;
    const event = withStoredDetails(answer, deleted.baseSnapshot);
    const binding = { ...deletedBinding, masterUid: uidOf(event) };
    const master = { row: takenOver(deleted, event), binding };
    const stored = [master.row];
    const changes: BoundChange[] = [{ kind: "update", live: master, event }];
    const byDay = new Map<string, RemoteEvent>();
    for (const override of overrides) {
      if (override.fields.recurrenceId !== null) byDay.set(dayOfStart(override.fields.recurrenceId), override);
    }
    for (const row of states.filter((state) => seriesRemoteIdOf(state) === remoteId)) {
      const start = snapshotFields(row.baseSnapshot).recurrenceId;
      const override = typeof start === "string" ? byDay.get(dayOfStart(start)) : undefined;
      // A state that names another tenant was not stored with its item, which the override's creation looks for.
      if (override !== undefined && row.spaceTenantId !== deleted.spaceTenantId) continue;
      if (typeof start === "string" && override !== undefined) {
        byDay.delete(dayOfStart(start));
        const exception = withStoredDetails(override, row.baseSnapshot);
        const live = { row: takenOver(row, exception), binding };
        stored.push(live.row);
        const isPairedSeries = pairedCopyOf(deleted) !== null;
        changes.push({ kind: "update", live, event: exception, isPairedSeries });
        continue;
      }
      const left = { ...row, baseSnapshot: leftBehindSnapshot(row, event.remoteId) };
      // Without a read of its own, every day of the exception lies in the window, whose excluded days `event` names.
      const read = target.exceptionSeries?.get(row.remoteId);
      const series = read === undefined ? event.fields : read;
      const isReset =
        typeof start === "string" && series !== null && (await hasOccurrenceAt(client, { ...series }, start));
      stored.push(left);
      changes.push({ kind: "cancel", live: { row: left, binding }, isReset });
    }
    for (const override of [...byDay.values()].map((each) => withSeriesDetails(each, snapshotOf(event)))) {
      changes.push({ kind: "create", live: master, event: override });
      stored.push(newState(calendarItemId, override, ownTenantId(), deleted.spaceEventId));
    }
    await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
    for (const row of stored) await insertBoundEventRemoteState(client, row);
    return { stored, changes };
  });
}

/**
 * Inserts the member's binding of the Event and calendar, or holds the active one there is until the transaction ends, as
 * it is by then: a pass of another account can make it the Event's source of truth, or end it, until it is held.
 */
async function insertOrHoldBinding(
  client: PoolClient,
  input: NewSpaceEventBinding,
): Promise<SpaceEventBinding & { inserted: boolean }> {
  for (;;) {
    const own = await insertActiveSpaceEventBinding(client, input);
    if (own.inserted) return own;
    const held = await getSpaceEventBindingById(client, input.spaceId, own.id, { lock: "share" });
    if (held?.state === "active") return { ...held, inserted: false };
  }
}

/**
 * `paired` is `null` when the event stays personal: the membership ended, or the binding has another remote master than
 * `freed`, which the pass deletes. The event then keeps the binding of `freed` with the role a new one would have, and the
 * states of `freed` and its exceptions go. The states of a master that a binding which ended left behind name the
 * member's own tenant from then on, so that no pass takes them for this binding's.
 *
 * `changes` are for a binding of `freed` that a pass of another account made the Event's source of truth since the lookup:
 * the event is then a new version of `sourceCopy` (`sinceSourceCopy`).
 */
async function pairOne(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  { pass, ...pairing }: { ownAddresses: ReadonlySet<string>; userId: string; pass: PreparedPass },
  { target, event, overrides }: PairableEvent<PassTarget>,
  match: SpaceEventMatch,
  freed: LiveBoundEvent | null,
): Promise<
  PassEnd | { paired: LiveBoundEvent; stored: BoundRemoteEvent[]; changes: BoundChange[] } | { paired: null }
> {
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
    const { userId } = pairing;
    if ((await getActiveSpaceMembership(client, match.spaceId, userId, { lock: "share" })) === null) {
      return { paired: null };
    }
    const role = invitationOf(event, pairing.ownAddresses) === null ? "observer" : "attendee";
    const own = await insertOrHoldBinding(client, {
      spaceId: match.spaceId,
      eventId: match.eventId,
      userId,
      role,
      calendarItemId: target.calendarItemId,
      writable: !target.calendar.readOnly,
      privateDetails: true,
      merged: match.merged,
    });
    const states = await listBoundEventRemoteStates(client, [target.calendarItemId]);
    const others = states.filter(
      (row) =>
        row.spaceTenantId === match.spaceId &&
        row.spaceEventId === match.eventId &&
        row.remoteId !== event.remoteId &&
        row.remoteId !== freed?.row.remoteId &&
        seriesRemoteIdOf(row) === null,
    );
    if (!own.inserted && others.length > 0) return { paired: null };
    // An attendee's binding never becomes the source of truth, so the role is that of the copy that keeps the binding.
    const binding =
      freed === null || own.role === role ? own : await setFollowerRole(client, match.spaceId, own.id, role);
    const beside = binding.role === "observer" ? await ownSourceCopy(client, pass, match, binding) : null;
    const ownTenant = ownTenantId();
    const leftIds = new Set(others.map((row) => row.remoteId));
    const left = states
      .filter((row) => leftIds.has(row.remoteId) || leftIds.has(seriesRemoteIdOf(row) ?? ""))
      .map((row) => ({ ...row, spaceTenantId: ownTenant }));
    const master = newState(target.calendarItemId, event, match.spaceId, match.eventId);
    if (beside !== null) {
      const window = syncWindow(await getSystemTimezone(client), new Date());
      master.baseSnapshot = withPairedCopy(master.baseSnapshot, pairedBeside(beside.copy, window));
    }
    const stored = [...left, master];
    for (const override of overrides) {
      const { recurrenceId } = override.fields;
      if (recurrenceId === null) continue;
      const former = beside?.exceptions.get(dayOfStart(recurrenceId));
      const trashed = match.trashedDays.get(dayOfStart(recurrenceId));
      // The space does not have what that copy has of a day no pass has settled, so the change that applies this one looks.
      const isNamed = former?.spaceTenantId === match.spaceId && dayBaseOf(former) === null;
      const occurrenceId =
        (isNamed ? former.spaceEventId : undefined) ??
        // The day the member has in both calendars goes from both: the push of its trash follows the source.
        (beside !== null && trashed?.sourceBindingId === beside.source.id ? trashed.eventItemId : undefined);
      const state =
        occurrenceId === undefined
          ? newState(target.calendarItemId, override, ownTenant, match.eventId)
          : newState(target.calendarItemId, override, match.spaceId, occurrenceId);
      // Held from the start: the copy can become the source before this pass applies it, or before the next one does.
      if (beside === null) state.baseSnapshot = heldBackSnapshot(state.baseSnapshot);
      if (former !== undefined) {
        state.baseSnapshot = withPairedCopy(state.baseSnapshot, pairedWithException(former));
      }
      stored.push(state);
    }
    for (const remoteId of [event.remoteId, ...(freed === null ? [] : [freed.row.remoteId])]) {
      await deleteBoundEventRemoteStatesOfSeries(client, target.calendarItemId, remoteId);
    }
    const bound: BoundBinding = {
      bindingId: binding.id,
      role: binding.role,
      spaceId: match.spaceId,
      userId,
      privateDetails: binding.privateDetails,
      masterEventId: match.eventId,
      masterUid: uidOf(event),
    };
    const { sourceCopy, trashedDays } = match;
    const since =
      freed !== null && sourceCopy !== null && binding.role === "sourceOfTruth"
        ? await sinceSourceCopy(client, { target, event, overrides }, { sourceCopy, trashedDays, binding: bound })
        : null;
    const result = since === null ? stored : [...left, ...since.stored];
    for (const row of result) await insertBoundEventRemoteState(client, row);
    const row = result.find(({ remoteId }) => remoteId === event.remoteId) ?? master;
    return { stored: result, paired: { row, binding: bound }, changes: since?.changes ?? [] };
  });
}

/**
 * The states of the new event and its overrides, and what the pass applies to the space of them, when the event is a new
 * version of `sourceCopy`, which was the source of `binding`'s Event before that binding: the differences from that copy
 * are what the member changed. An override of a day that copy had joined to an item is a change of that item, and the item
 * of a day of the window that the event has no exception of any more goes back to the series, or is `cancelled` when the
 * event leaves the day out, unless its trash waits. Any other override is a new exception of the source, which the pass
 * applies as it does any other; one of a day whose trash waits is held back, and one that copy held back stays so.
 */
async function sinceSourceCopy(
  client: PoolClient,
  { target: { calendarItemId }, event, overrides }: PairableEvent<PassTarget>,
  {
    sourceCopy: { master, exceptions },
    trashedDays,
    binding,
  }: Pick<SpaceEventMatch, "trashedDays"> & { sourceCopy: EventCopy; binding: BoundBinding },
): Promise<{ stored: BoundRemoteEvent[]; changes: BoundChange[] }> {
  const { spaceId, masterEventId } = binding;
  const stored: BoundRemoteEvent[] = [];
  const changes: BoundChange[] = [];
  const update = (version: RemoteEvent, former: BoundRemoteEvent): RemoteEvent => {
    const known = withStoredDetails(version, former.baseSnapshot);
    const row = takenOver({ ...former, calendarItemId }, known);
    stored.push(row);
    changes.push({ kind: "update", live: { row, binding }, event: known });
    return known;
  };
  const { fields: series } = update(event, master);
  const days = exceptionsByDay(exceptions);
  for (const override of overrides) {
    const { recurrenceId } = override.fields;
    if (recurrenceId === null) continue;
    const day = dayOfStart(recurrenceId);
    const former = days.get(day);
    days.delete(day);
    if (former?.spaceTenantId === spaceId) {
      update(override, former);
      continue;
    }
    const state = newState(calendarItemId, override, ownTenantId(), masterEventId);
    // Held back, the exception goes with the trash, or is merged when the day was restored meanwhile.
    const isHeld = trashedDays.has(day) || (former !== undefined && isHeldBack(former));
    stored.push(isHeld ? { ...state, baseSnapshot: heldBackSnapshot(state.baseSnapshot) } : state);
  }
  const window = syncWindow(await getSystemTimezone(client), new Date());
  for (const [day, former] of days) {
    const { recurrenceId, date } = fieldsOf(former);
    const isRead = [day, date].every((each) => each >= window.start && each <= window.end);
    if (recurrenceId === null || !isRead || trashedDays.has(day) || former.spaceTenantId !== spaceId) continue;
    const baseSnapshot = leftBehindSnapshot(former, event.remoteId);
    // The address and the version of the former copy are those of another calendar.
    const row = { ...former, calendarItemId, href: event.href, etag: null, baseSnapshot };
    stored.push(row);
    const isReset = await hasOccurrenceAt(client, { ...series }, recurrenceId);
    changes.push({ kind: "cancel", live: { row, binding }, isReset });
  }
  return { stored, changes };
}

/**
 * The member's copy of the Event that is its source of truth, in another calendar than that of the new `binding`, as the
 * pass leaves it.
 */
async function ownSourceCopy(
  client: PoolClient,
  pass: PreparedPass,
  { spaceId, eventId }: SpaceEventMatch,
  { userId, calendarItemId }: SpaceEventBinding,
): Promise<{ source: SpaceEventBinding; copy: EventCopy; exceptions: Map<string, BoundRemoteEvent> } | null> {
  const source = await getSourceOfTruthBinding(client, spaceId, eventId);
  if (source === null || source.userId !== userId || source.calendarItemId === calendarItemId) return null;
  const states = await listBoundEventRemoteStates(client, [source.calendarItemId]);
  const stored = copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId });
  if (stored === null) return null;
  const copy = copyAfterPass(stored, pass);
  return { source, copy, exceptions: exceptionsByDay(copy.exceptions) };
}

/**
 * The copy as this pass leaves it: it has fetched what it applies to the copy later. A change the pass then does not
 * apply leaves the copy at another version than the one named here, so that the two count as living side by side.
 */
function copyAfterPass({ master, exceptions }: EventCopy, { boundOperations }: PreparedPass): EventCopy {
  const after = new Map([master, ...exceptions].map((state) => [state.remoteId, state]));
  for (const { target, change } of boundOperations) {
    if (target.calendarItemId !== master.calendarItemId || seriesOf(change) !== master.remoteId) continue;
    const { row } = change.live;
    if (change.kind === "cancel") {
      // The deletion of the whole copy moves the source, which then compares the two.
      if (row.remoteId !== master.remoteId) after.delete(row.remoteId);
    } else {
      // The state of an exception that no item of the space is joined to names the member's own tenant.
      const spaceTenantId = change.kind === "create" ? ownTenantId() : row.spaceTenantId;
      const { event } = change;
      after.set(event.remoteId, newState(row.calendarItemId, event, spaceTenantId, row.spaceEventId));
    }
  }
  const { remoteId } = master;
  return {
    master: after.get(remoteId) ?? master,
    exceptions: [...after.values()].filter((state) => state.remoteId !== remoteId),
  };
}

/**
 * Exceptions are cancelled before their series. They are set back, created and changed after it, one that is set back
 * before a new one of its day. A copy that only follows the Event loses and gets its exceptions before any series is
 * cancelled: that of the member's source may make this copy the source, which then has the days the member moved.
 */
export function boundOrder(change: BoundChange): number {
  const { row, binding } = change.live;
  const exception = seriesRemoteIdOf(row) !== null;
  const isSource = binding.role === "sourceOfTruth";
  if (change.kind === "cancel") return exception ? (change.isReset && isSource ? 4 : 0) : 2;
  if (change.kind === "create" && !isSource && pairedCopyOf(row) !== null) return 1;
  return exception || change.kind === "create" ? 5 : 3;
}

/** Makes the remote event a personal Event in a later batch of this pass, unless one handles it already. */
function applyAsPersonal(pass: PreparedPass, target: PassTarget, event: RemoteEvent): void {
  const handled = pass.operations.some(
    (operation) =>
      operation.kind === "upsert" &&
      operation.target.calendarItemId === target.calendarItemId &&
      operation.event.remoteId === event.remoteId,
  );
  if (!handled) pass.operations.push({ kind: "upsert", target, event });
}

/**
 * The binding of a series or single Event was found ended by one of its changes: its remote event, every exception
 * with a state and every exception this pass brings become personal Events in the batches that follow, the master
 * first. Each is applied from the provider's answer, with the stored details when it hides them, else from its stored
 * snapshot. With no state left a push may have deleted the event since the fetch, so the next pass reads the calendar's
 * changes again.
 */
async function releaseSeries(
  client: PoolClient,
  pass: PreparedPass,
  target: PassTarget,
  seriesRemoteId: string,
): Promise<void> {
  const { calendarItemId } = target;
  pass.releasedSeries.add(seriesKey(calendarItemId, seriesRemoteId));
  const answers = new Map(target.changes.upserts.map((event) => [event.remoteId, event]));
  const states = await listBoundEventRemoteStates(client, [calendarItemId]);
  const master = states.filter((row) => row.remoteId === seriesRemoteId);
  const exceptions = states.filter((row) => seriesRemoteIdOf(row) === seriesRemoteId);
  if (master.length + exceptions.length === 0) {
    pass.heldCalendars.add(calendarItemId);
    return;
  }
  for (const row of [...master, ...exceptions]) {
    const answer = answers.get(row.remoteId);
    const events = answer === undefined ? restoredEvent(row) : [withStoredDetails(answer, row.baseSnapshot)];
    for (const event of events) applyAsPersonal(pass, target, event);
  }
  for (const { target: other, change } of pass.boundOperations) {
    if (change.kind === "cancel" || other.calendarItemId !== calendarItemId) continue;
    if (seriesOf(change) === seriesRemoteId) applyAsPersonal(pass, target, change.event);
  }
}

/**
 * What the space made of the change; `null` when an Event rule refused a value of it, which skips that change alone.
 * Its stored state stays, so a later full fetch, or the provider's next change of the event, offers the value again.
 */
async function applyUnlessRefused(
  pool: Pool,
  { ids }: CalendarSyncApplyInput,
  pass: PreparedPass,
  change: BoundChange,
): Promise<BoundSpaceOutcome | null> {
  const { row, binding } = change.live;
  const exceptionDays = newExceptionDays(pass, row);
  if (change.kind === "update" && seriesRemoteIdOf(row) === null) {
    // Another pass can have made the copy the source since this one was prepared, so its role is not asked here.
    const states = await inPersonalTenantOf(pool, binding.userId, (client) =>
      listBoundEventRemoteStates(client, [row.calendarItemId]),
    );
    for (const day of unsettledDaysOf(row, states)) exceptionDays.add(day);
  }
  try {
    return await applyBoundChangeWithMove(pool, change, {
      isStoredAnew: () => inPersonalTenantOf(pool, binding.userId, (client) => isStoredAnew(client, change.live)),
      decideDeletion: (eventUid) =>
        inPersonalTenantOf(pool, binding.userId, (client) => decideDeletion(client, ids, pass, row, eventUid)),
      exceptionDays,
    });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    const { calendarItemId, spaceTenantId, spaceEventId } = change.live.row;
    logger.warn(
      { calendarItemId, spaceId: spaceTenantId, spaceEventId, field: refusedField(error) },
      "Calendar sync skipped a change of a bound Event an Event rule refused",
    );
    pass.refusedBoundChanges += 1;
    return null;
  }
}

/** Whether the change's remote state was stored anew since the pass was prepared; one that is gone was not. */
async function isStoredAnew(client: PoolClient, { row }: LiveBoundEvent): Promise<boolean> {
  const [current] = await listBoundEventRemoteStates(client, [row.calendarItemId], [row.remoteId]);
  return current !== undefined && !isDeepStrictEqual(current, row);
}

/** Whether `event` is another version of a series than the stored one, which the writes of its days are refused for. */
function isNewSeriesVersion(row: BoundRemoteEvent, event: RemoteEvent): boolean {
  return seriesRemoteIdOf(row) === null && event.fields.recurrenceRule !== null && row.etag !== event.etag;
}

/**
 * The snapshot of a new exception of the series `row`, a copy that follows the Event. The space has all of one that
 * became an item of its own (`isBrought`); any other is compared with the exception the source's copy has that day.
 */
async function followingExceptionSnapshot(
  client: PoolClient,
  { row, binding }: LiveBoundEvent,
  event: RemoteEvent,
  isBrought: boolean,
): Promise<Record<string, unknown>> {
  const snapshot = snapshotOf(event);
  const source = pairedCopyOf(row)?.source;
  const { recurrenceId } = event.fields;
  if (source == null || recurrenceId === null) return snapshot;
  if (isBrought) return withPairedCopy(snapshot, { base: event.fields, source: null });
  // The pairing may have stored the exception with its record before it had an item.
  const [stored] = await listBoundEventRemoteStates(client, [row.calendarItemId], [event.remoteId]);
  const paired = stored === undefined ? null : pairedCopyOf(stored);
  if (paired !== null) return withPairedCopy(snapshot, paired);
  const { spaceId, masterEventId: eventId } = binding;
  const { calendarItemId } = source;
  const copy = copyIn(await listBoundEventRemoteStates(client, [calendarItemId]), { calendarItemId, spaceId, eventId });
  const former = exceptionsByDay(copy?.exceptions ?? []).get(dayOfStart(recurrenceId));
  return former === undefined ? snapshot : withPairedCopy(snapshot, pairedWithException(former));
}

/**
 * Deletes the states of an event that its provider no longer has, a series' with its exceptions'. When that
 * moved the Event's source to the member's other copy (`movedTo`), what nobody has seen of that one is from now on that
 * of the deleted copy, so that no push and no later version takes it for a change. An exception of a day that copy had
 * none of gets its series' details, which are not its own. Where the move compared the days of the two copies
 * (`comparedDays`), it brought what the member changed and left the rest on purpose, so no day stays marked as one that
 * the space does not have.
 */
async function deleteReplacedCopy(
  client: PoolClient,
  { calendarItemId, remoteId, spaceTenantId: spaceId, spaceEventId: eventId }: BoundRemoteEvent,
  { movedTo, comparedDays }: { movedTo?: string; comparedDays?: true },
): Promise<void> {
  if (movedTo !== undefined) {
    const states = await listBoundEventRemoteStates(client, [calendarItemId, movedTo]);
    const former = copyIn(states, { calendarItemId, spaceId, eventId });
    const next = copyIn(states, { calendarItemId: movedTo, spaceId, eventId });
    // One with another UID is another event.
    const isSame = former?.master.baseSnapshot.icalUid === next?.master.baseSnapshot.icalUid;
    if (former !== null && next !== null && isSame) {
      const formerDays = exceptionsByDay(former.exceptions);
      const nextDays = exceptionsByDay(next.exceptions);
      const series = former.master.baseSnapshot;
      await completeState(client, next.master, (event) => withStoredDetails(event, series));
      for (const [day, state] of nextDays) {
        const replaced = formerDays.get(day)?.baseSnapshot;
        await completeState(client, state, (event) =>
          replaced === undefined ? withSeriesDetails(event, series) : withStoredDetails(event, replaced),
        );
      }
    }
    if (next !== null && comparedDays === true) {
      const remoteIds = next.exceptions.map((state) => state.remoteId);
      await forgetBoundDayBases(client, movedTo, remoteIds);
    }
  }
  await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
}

/**
 * Stores a version whose details nobody has seen as `complete` makes it; one stored since stays as it is. Of one that
 * waits for its merge both the merge base and the version the provider sent are completed, and of a day the space does not
 * have its base too, each with its own fields.
 */
async function completeState(
  client: PoolClient,
  state: BoundRemoteEvent,
  complete: (event: RemoteEvent) => RemoteEvent,
): Promise<void> {
  if (!hasUnseenDetails(state)) return;
  const sent = providedVersion(state);
  const base = dayBaseOf(state);
  for (const event of storedEvent(state)) {
    const completed = snapshotOf(complete(event));
    const withFields = (fields: RemoteEventFields) => complete({ ...event, fields }).fields;
    await completeBoundEventSnapshot(client, state, {
      ...completed,
      ...(sent === null ? {} : { provided: { ...sent, fields: withFields(sent.fields) } }),
      ...(base === null ? {} : { dayBase: withFields(base) }),
    });
  }
}

/**
 * Whether the binding, which followed the Event when the space took or left the change, is its source by now. The move
 * read what the copy had before the change, so the next pass has to apply it. Holds the binding until the caller's
 * transaction ends: a move that comes later waits and reads what that stored.
 */
async function becameSource(client: PoolClient, { spaceId, bindingId }: BoundBinding): Promise<boolean> {
  const current = await getSpaceEventBindingById(client, spaceId, bindingId, { lock: "share" });
  return current?.role === "sourceOfTruth" && current.state === "active";
}

/** What is stored of an exception that a push merges with the change that waits, by the provider's version it reads. */
function leftToMerge(event: RemoteEvent, mergeBase: RemoteEventFields) {
  return { etag: null, baseSnapshot: boundMergeBaseSnapshot(event, mergeBase) };
}

/**
 * One change of a bound space Event: the space transaction first, then, in the member's tenant under the account's
 * guard, the provider's answer stored with the remote state. A pass repeated after a failure in between writes the same
 * values to the space Event once, because the space step writes only what differs. When the binding ended since the
 * pass was prepared, a deletion deletes the state, a series' with its exceptions', and any other change releases the
 * whole series to the personal sync, or leaves it to the next pass when this one made the binding. The deletion of a
 * source's copy may only be held (`holdDeletion`). A change that met a member's own waiting one stores nothing but the
 * address the event moved to: the push of that one merges both. Neither does one whose state a push stored anew since
 * the pass was prepared, which may be the newer version. In both cases the calendar's cursor stays and the next pass
 * meets what the provider holds then. So it does when the state is gone, which a push may have deleted with the event,
 * and when the copy followed the Event in the space transaction and is the source by the second one. A new
 * exception is stored for the next pass then, marked as held back unless it is a second copy's, since a provider that
 * compares versions does not list it again; any other change stores nothing. A day that the space does not have as the
 * member does (`withDayBase`) is settled when the copy is the source, also when the provider sent no other version.
 */
export async function applyBoundOperation(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
  { target, change }: BoundOperation,
): Promise<PassEnd | null> {
  const { row } = change.live;
  if (pass.releasedSeries.has(seriesKey(target.calendarItemId, seriesOf(change)))) return null;
  // An exception taken over and not applied yet has no ETag: its item may hold what a pass made of a former deletion.
  const isTakenOver = seriesRemoteIdOf(row) !== null && row.etag === null;
  const sameSnapshot =
    change.kind === "update" &&
    !isTakenOver &&
    !isToSettle(change.live) &&
    isDeepStrictEqual(withoutPairedCopy(row.baseSnapshot), snapshotOf(change.event));
  const isStored = sameSnapshot && row.href === change.event.href && row.etag === change.event.etag;
  if (isStored) return null;
  const outcome: BoundSpaceOutcome | null = sameSnapshot
    ? { kind: "applied", spaceEventId: row.spaceEventId, follows: "stored" }
    : await applyUnlessRefused(pool, input, pass, change);
  const mergeBase = outcome?.kind === "applied" ? outcome.mergeBase : undefined;
  const isLeft = outcome?.kind === "pendingPush" || outcome?.kind === "storedAnew";
  if (isLeft || mergeBase !== undefined) pass.heldCalendars.add(target.calendarItemId);
  if ((isLeft || outcome === null) && change.kind === "update" && row.href !== change.event.href) {
    const { href } = change.event;
    // The change is not stored, but a push finds the event only at its new address.
    return inClaimedStep(pool, input, passId, async (client) => {
      const moved = await moveBoundEventRemoteState(client, row, href);
      if (moved === 0) pass.heldCalendars.add(target.calendarItemId);
    });
  }
  if (outcome === null || isLeft) return null;
  if (outcome.kind === "held") return inClaimedStep(pool, input, passId, (client) => holdDeletion(client, row));
  if (outcome.kind === "ended" && pass.pairedBindingIds.has(change.live.binding.bindingId)) {
    // The Event ended while this pass bound the copy. The next one looks the copy up again, which may bring it back.
    pass.releasedSeries.add(seriesKey(target.calendarItemId, seriesOf(change)));
    return null;
  }
  if (outcome.kind === "ended") {
    const series = await withTransaction(pool, (client) => listBoundEventRemoteStates(client, [target.calendarItemId]));
    const rows = series.filter((state) => (seriesRemoteIdOf(state) ?? state.remoteId) === seriesOf(change));
    const untold = await tellLeftCancellations(pool, input, passId, pass, rows);
    if (untold !== null) return untold;
  }
  if (outcome.kind === "applied" && change.kind === "update" && isNewSeriesVersion(row, change.event)) {
    if (outcome.follows === undefined) {
      const before = baseFieldsOf(snapshotFields(row.baseSnapshot));
      pass.appliedSeries.push({ calendarItemId: target.calendarItemId, before, event: change.event });
    }
    await restartDayAttempts(pool, change.live.binding);
  }
  const passEnd = await withTransaction(pool, async (client): Promise<PassEnd | null> => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
    const { calendarItemId } = target;
    const follows = outcome.kind === "applied" ? outcome.follows : undefined;
    const isLate = follows !== undefined && !sameSnapshot && (await becameSource(client, change.live.binding));
    if (isLate) pass.heldCalendars.add(calendarItemId);
    if (isLate && change.kind !== "create") return null;
    if (change.kind === "cancel") {
      const { accountItemId, ids } = input;
      const calendar = { ids, calendarItemId, accountItemId, spaceId: change.live.binding.spaceId };
      if (outcome.kind === "applied") await settleDeletedChanges(client, calendar, outcome);
      await deleteReplacedCopy(client, row, outcome.kind === "applied" ? outcome : {});
      return null;
    }
    if (outcome.kind === "ended") {
      await releaseSeries(client, pass, target, seriesOf(change));
      return null;
    }
    const { event } = change;
    const answer = { calendarItemId, remoteId: event.remoteId, href: event.href, etag: event.etag };
    if (change.kind === "update") {
      if (await isStoredAnew(client, change.live)) {
        pass.heldCalendars.add(calendarItemId);
        return null;
      }
    }
    const isHeld = outcome.heldBack === true;
    if (change.kind === "update" && !isHeld) {
      const baseSnapshot =
        follows === undefined ? snapshotOf(event) : await followingSnapshot(client, row, event, follows === "brought");
      const stored = await updateBoundEventRemoteState(client, {
        ...answer,
        ...(mergeBase === undefined ? { baseSnapshot } : leftToMerge(event, mergeBase)),
      });
      if (stored === 0) pass.heldCalendars.add(calendarItemId);
    } else if (outcome.spaceEventId === null || isLate) {
      if (
        change.kind === "update" &&
        (await deleteBoundEventRemoteStates(client, calendarItemId, [row.remoteId])) === 0
      ) {
        pass.heldCalendars.add(calendarItemId);
        return null;
      }
      const snapshot =
        follows === undefined || isLate
          ? snapshotOf(event)
          : change.kind === "update"
            ? await followingSnapshot(client, row, event, false)
            : await followingExceptionSnapshot(client, change.live, event, false);
      // The move that made a second copy the source did not carry the day, so the next pass applies it as the source's.
      const isMarked = isLate ? outcome.isSecondCopy !== true : isHeld;
      const state = {
        ...answer,
        baseSnapshot: isMarked ? heldBackSnapshot(snapshot) : snapshot,
        spaceTenantId: ownTenantId(),
        spaceEventId: change.live.binding.masterEventId,
      };
      await insertBoundEventRemoteState(client, state);
      pass.knownBoundStates.add(boundStateKey(state));
    } else {
      const snapshot =
        follows === undefined
          ? snapshotOf(event)
          : await followingExceptionSnapshot(client, change.live, event, follows === "brought");
      const replaced = follows === undefined ? null : replacedDayBase(pass, calendarItemId, outcome.spaceEventId);
      const dayBase = replaced ?? (outcome.isDayNamed === true ? ownSeriesDay(pass, row, event) : null);
      const baseSnapshot = dayBase === null ? snapshot : withDayBase(snapshot, dayBase);
      const state = {
        ...answer,
        ...(mergeBase === undefined ? { baseSnapshot } : leftToMerge(event, mergeBase)),
        spaceTenantId: change.live.binding.spaceId,
        spaceEventId: outcome.spaceEventId,
      };
      const { spaceTenantId, spaceEventId } = state;
      const former = await getBoundEventRemoteStateOfSpaceEvent(client, spaceTenantId, spaceEventId, calendarItemId);
      if (former !== null) await deleteBoundEventRemoteStates(client, calendarItemId, [former.remoteId]);
      await insertBoundEventRemoteState(client, state);
      pass.knownBoundStates.add(boundStateKey(state));
    }
    return null;
  });
  if (passEnd !== null) return passEnd;
  if (outcome.kind === "applied" && outcome.resumePush === true && outcome.spaceEventId !== null) {
    await resumeExceptionPush(pool, change.live.binding, outcome.spaceEventId);
  }
  return null;
}

/**
 * Deletes the calendar's bound states of `remoteIds`, whose events the batch settles as personal ones whatever becomes
 * of each. A state one of them gets later is new to the pass, also of the same space Event.
 */
export async function deleteSettledBoundStates(
  client: PoolClient,
  pass: PreparedPass,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<void> {
  const settled = await listBoundEventRemoteStates(client, [calendarItemId], remoteIds);
  runAfterCommit(client, () => {
    for (const row of settled) pass.knownBoundStates.delete(boundStateKey(row));
  });
  await deleteBoundEventRemoteStates(client, calendarItemId, remoteIds);
}

/**
 * Whether one of the calendar's bound states of `remoteIds` is newer than the pass: neither read when it was prepared
 * nor stored by it. A state moves from the personal ones in one transaction, so a caller that read those first sees
 * the event in one of the two, and one that also holds the events' series rows sees every move of them. Bound states the pass knows are of bindings that ended, or of the series of an exception
 * that stayed personal.
 */
export async function boundSincePrepared(
  client: PoolClient,
  pass: PreparedPass,
  calendarItemId: string,
  remoteIds: readonly string[],
): Promise<boolean> {
  const bound = await listBoundEventRemoteStates(client, [calendarItemId], remoteIds);
  return bound.some((row) => !pass.knownBoundStates.has(boundStateKey(row)));
}
