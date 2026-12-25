// The part of a sync pass that concerns space Events bound to the account's calendars, or that may become bound: the
// pairing of a member's copies of space Events, the changes of bound events applied to the space and stored in the
// member's tenant, the series a binding that ended gives back to the personal sync, and the pushes that waited for the
// account. The space side of one change is `boundEventSync.ts`.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { errorName, runDetachedAsSystem, runInTenant } from "@alldots/shared";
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
  exceptionDaysOf,
  exceptionsByDay,
  fieldsOf,
  followingSnapshot,
  isToSettle,
  newExceptionDays,
  ownSeriesDay,
  pairedBeside,
  pairedCopyOf,
  pairedWithException,
  restoredEvent,
  seriesOf,
  takenOver,
  withoutPairedCopy,
  withPairedCopy,
  type EventCopy,
} from "./boundEventCopy.js";
import { dayBaseOf, newDayBase, withDayBase, withGiven } from "./boundEventDay.js";
import { applyBoundChangeWithMove } from "./boundEventMove.js";
import { returnCancelledEvent } from "./boundEventReturn.js";
import {
  deletedVersionOf,
  notifyOverwritten,
  overwrittenVersionOf,
  settleDeletedChanges,
  tellCancelledChange,
  type PushedSpaceEvent,
} from "./boundEventOverwritten.js";
import {
  listAccountWaitingBoundEventPushes,
  listCancelledBoundEventPushes,
  markSeriesRead,
} from "./boundEventPushStore.js";
import type { ItemRow } from "../../types.js";
import { besideOf, lastFieldsOf } from "./boundEventPatch.js";
import { boundDayOf, seriesFieldsOnDay } from "./boundEventOverwritten.js";
import {
  leftBehindSnapshot,
  restartDayAttempts,
  resumeExceptionPush,
  seriesRemoteIdOf,
  stateOf,
  type BoundBinding,
  type BoundChange,
  type BoundSpaceOutcome,
  type LiveBoundEvent,
} from "./boundEventSync.js";
import { isUnoffered } from "./remoteEventPatch.js";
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
  deleteBoundEventRemoteStates,
  deleteBoundEventRemoteStatesOfSeries,
  getBoundEventRemoteStateOfSpaceEvent,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  forgetBoundEventEtag,
  moveBoundEventRemoteState,
  newSyncNonce,
  updateBoundEventRemoteState,
  type BoundRemoteEvent,
} from "./calendarSyncStore.js";
import {
  baseFieldsOf,
  snapshotFields,
  heldBackSnapshot,
  isHeldBack,
  leftVersionState,
  snapshotOf,
  withSeriesDetails,
  withStoredDetails,
} from "./remoteEventPatch.js";
import { invitationOf } from "./syncedInvitations.js";
import {
  boundStateKey,
  deleteReplacedCopy,
  followingExceptionSnapshot,
  refreshNonces,
  seriesKey,
  seriesOfState,
  tellOpenRecord,
  unsettledBaseOf,
  isDeletedIn,
  isNewSeriesVersion,
  leftToMerge,
  ownSourceCopy,
} from "./boundEventPassStates.js";
import { readOwnSourceRecords, spaceOfState } from "./boundEventOpenRecords.js";
import { storedReadOf } from "./boundEventSyncRecord.js";
import { newState, newUnjoinedState, ownDayOf, ownTenantId, replaceMaster } from "./boundEventReplacement.js";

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
 * that waits to tell a change no longer knows it. Tells too what the records of a run that stopped say of them, as those
 * of the binding that a move ended.
 */
export async function tellLeftCancellations(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  { memberUserId, openRecords }: PreparedPass,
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
  const due = rows.flatMap((row) => {
    const spaceId = openRecords.get(row.nonce)?.isNoticeDue === true ? spaceOfState(row, rows) : null;
    return spaceId === null ? [] : [{ row, spaceId }];
  });
  if (changes.length === 0 && due.length === 0) return null;
  return withTransaction(pool, async (client): Promise<PassEnd | null> => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    const { accountItemId, ids } = input;
    for (const { row, spaceId } of due) await tellOpenRecord(client, input, openRecords, row, spaceId);
    for (const { event, ...calendar } of changes) {
      await tellCancelledChange(client, { ...calendar, accountItemId, ids }, event, storedReadOf(openRecords));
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
        change: { kind: "create", live: outcome.paired, event: override, former: state },
      });
    }
  }
  pass.operations = pass.operations.filter((operation) => operation.kind !== "upsert" || !paired.has(operation.event));
  sortBoundOperations(pass);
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
  const { userId } = pairing;
  // The records are the space's, which the member's transaction cannot read. One written after this names a version the
  // pairing does not know, so a later move compares nothing, keeps the space's values and tells the member.
  const openRecords = await readOwnSourceRecords(pool, match, userId);
  return withTransaction(pool, async (client) => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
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
    const beside = binding.role === "observer" ? await ownSourceCopy(client, pass, match, binding, openRecords) : null;
    const ownTenant = ownTenantId();
    const leftIds = new Set(others.map((row) => row.remoteId));
    const left = states
      .filter((row) => leftIds.has(row.remoteId) || leftIds.has(seriesRemoteIdOf(row) ?? ""))
      .map((row) => ({ ...row, spaceTenantId: ownTenant }));
    const master = newState(target.calendarItemId, event, match.spaceId, match.eventId);
    if (beside !== null) {
      const window = syncWindow(await getSystemTimezone(client), new Date());
      master.baseSnapshot = withPairedCopy(master.baseSnapshot, pairedBeside(beside.copy, beside.openNonces, window));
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
      const state = newUnjoinedState(target.calendarItemId, override, [event.fields], match.eventId);
      if (occurrenceId !== undefined && beside !== null) {
        Object.assign(state, { spaceTenantId: match.spaceId, spaceEventId: occurrenceId });
        const namedBeside = former === undefined ? "series" : besideOfException(beside, former);
        const base = newDayBase([ownDayOf(event.fields, override)], namedBeside);
        state.baseSnapshot = withDayBase(state.baseSnapshot, base);
      }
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
 * What the item of the day has that the source's copy has as the exception `former`: only its series' content when that
 * exception has no more, as one that names an alert alone.
 */
function besideOfException(
  { source, copy }: { source: SpaceEventBinding; copy: EventCopy },
  former: BoundRemoteEvent,
): "series" | "content" {
  return besideOf({
    item: { ...fieldsOf(former) },
    series: { ...fieldsOf(copy.master) },
    privateDetails: source.privateDetails,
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
    const row = takenOver({ ...former, calendarItemId, nonce: newSyncNonce() }, known);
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
    // A version the space never had of the day is the next one of it, with the base and the marks.
    const state =
      former === undefined
        ? newUnjoinedState(calendarItemId, override, [fieldsOf(master), series], masterEventId)
        : {
            ...takenOver({ ...former, calendarItemId }, withStoredDetails(override, former.baseSnapshot)),
            nonce: newSyncNonce(),
            spaceTenantId: ownTenantId(),
            spaceEventId: masterEventId,
          };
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
    const row = { ...former, calendarItemId, href: event.href, etag: null, baseSnapshot, nonce: newSyncNonce() };
    stored.push(row);
    const isReset = await hasOccurrenceAt(client, { ...series }, recurrenceId);
    changes.push({ kind: "cancel", live: { row, binding }, isReset });
  }
  return { stored, changes };
}

/** The state of an exception of the bound `series` when it names no item of the space, `undefined` for any other. */
export function unjoinedStateOf(
  row: BoundRemoteEvent | undefined,
  series: BoundRemoteEvent,
): BoundRemoteEvent | undefined {
  const isOfSeries = row?.spaceEventId === series.spaceEventId && row.spaceTenantId !== series.spaceTenantId;
  return isOfSeries ? row : undefined;
}

/**
 * Exceptions are cancelled before their series. They are set back, created and changed after it, one that is set back
 * before a new one of its day. A copy that only follows the Event loses and gets its exceptions before any series is
 * cancelled: that of the member's source may make this copy the source, which then has the days the member moved. So does
 * a change of it that a stopped run had brought into the space already (`isOpen`).
 */
function boundOrder(change: BoundChange, isOpen: boolean): number {
  const { row, binding } = change.live;
  const exception = seriesRemoteIdOf(row) !== null;
  const isSource = binding.role === "sourceOfTruth";
  if (change.kind === "cancel") return exception ? (change.isReset && isSource ? 4 : 0) : 2;
  if (!isSource && (isOpen || (change.kind === "create" && pairedCopyOf(row) !== null))) return 1;
  return exception || change.kind === "create" ? 5 : 3;
}

/** Whether the space has a version of the change's event that its state does not name, as the pass read it at the start. */
function isOpen({ openRecords }: Pick<PreparedPass, "openRecords">, change: BoundChange): boolean {
  const nonce = stateOf(change)?.nonce;
  return nonce !== undefined && openRecords.has(nonce);
}

/** Puts the changes in the order in which the pass applies them. */
export function sortBoundOperations(pass: Pick<PreparedPass, "boundOperations" | "openRecords">): void {
  const orderOf = ({ change }: BoundOperation) => boundOrder(change, isOpen(pass, change));
  pass.boundOperations.sort((a, b) => orderOf(a) - orderOf(b));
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
/**
 * The stored version of the source's copy of the item, read in the tenant of the source's member: that of its own state,
 * or for a day without one what the stored series gives the day. `null` when that member has none.
 */
async function readSourceVersion(
  pool: Pool,
  { spaceId, masterEventId }: Pick<BoundBinding, "spaceId" | "masterEventId">,
  { userId, calendarItemId }: SpaceEventBinding,
  item: ItemRow,
): Promise<RemoteEventFields | null> {
  if (userId === null || calendarItemId === null) return null;
  return inPersonalTenantOf(pool, userId, async (client) => {
    const own = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, item.id, calendarItemId);
    if (own !== null) return lastFieldsOf(own);
    const day = item.id === masterEventId ? null : boundDayOf(item.properties);
    if (day === null) return null;
    const series = await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, masterEventId, calendarItemId);
    return series === null ? null : seriesFieldsOnDay(lastFieldsOf(series), day);
  });
}

async function applyUnlessRefused(
  pool: Pool,
  { ids }: CalendarSyncApplyInput,
  pass: PreparedPass,
  change: BoundChange,
  own: OwnDay,
): Promise<BoundSpaceOutcome | null> {
  const { row, binding } = change.live;
  const exceptionDays = newExceptionDays(pass, row);
  if (change.kind === "update" && seriesRemoteIdOf(row) === null) {
    // Another pass can have made the copy the source since this one was prepared, so its role is not asked here.
    const states = await inPersonalTenantOf(pool, binding.userId, (client) =>
      listBoundEventRemoteStates(client, [row.calendarItemId]),
    );
    const kept = states.filter((state) => !isDeletedIn(pass, state));
    for (const day of exceptionDaysOf(row, kept)) exceptionDays.add(day);
  }
  try {
    return await applyBoundChangeWithMove(pool, change, {
      isStoredAnew: () => inPersonalTenantOf(pool, binding.userId, (client) => isStoredAnew(client, change.live)),
      sourceVersionOf: (source, item) => readSourceVersion(pool, binding, source, item),
      decideDeletion: (eventUid) =>
        inPersonalTenantOf(pool, binding.userId, (client) => decideDeletion(client, ids, pass, row, eventUid)),
      exceptionDays,
      ...own,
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

/** What the member's series of an exception gives the day of that as the pass leaves the series, and its state. */
interface OwnDay {
  ownDay: RemoteEventFields | null;
  ownSeries: BoundRemoteEvent | null;
}

async function readOwnDay(pool: Pool, pass: PreparedPass, change: BoundChange): Promise<OwnDay> {
  const { row, binding } = change.live;
  if (change.kind === "create") return { ownDay: ownSeriesDay(pass, row, change.event), ownSeries: row };
  const seriesRemoteId = seriesRemoteIdOf(row);
  if (change.kind === "cancel" || seriesRemoteId === null) return { ownDay: null, ownSeries: null };
  const [series] = await inPersonalTenantOf(pool, binding.userId, (client) =>
    listBoundEventRemoteStates(client, [row.calendarItemId], [seriesRemoteId]),
  );
  if (series === undefined) return { ownDay: null, ownSeries: null };
  return { ownDay: ownSeriesDay(pass, series, change.event), ownSeries: series };
}

/** Whether the change's remote state was stored anew since the pass was prepared; one that is gone was not. */
async function isStoredAnew(client: PoolClient, { row }: LiveBoundEvent): Promise<boolean> {
  const [current] = await listBoundEventRemoteStates(client, [row.calendarItemId], [row.remoteId]);
  return current !== undefined && !isDeepStrictEqual(current, row);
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

/** Tells the member the value of theirs that a run which stopped took, and could not tell, once the space has it. */
async function tellResumed(
  client: PoolClient,
  { accountItemId, ids }: CalendarSyncApplyInput,
  change: BoundChange,
  notice: { isNoticeDue: boolean; spaceEventId: string } | null,
): Promise<void> {
  if (notice?.isNoticeDue !== true) return;
  const { row, binding } = change.live;
  const [name, version] =
    change.kind === "cancel"
      ? [lastFieldsOf(row).name, deletedVersionOf(row)]
      : [change.event.fields.name, overwrittenVersionOf(change.event)];
  const calendar = { calendarItemId: row.calendarItemId, spaceId: binding.spaceId, accountItemId, ids };
  await notifyOverwritten(client, calendar, notice.spaceEventId, name, version);
}

/** What `tellResumed` has to tell of an applied change. */
function resumedNotice({ resumed, spaceEventId }: Extract<BoundSpaceOutcome, { kind: "applied" }>) {
  if (resumed === undefined) return null;
  return { isNoticeDue: resumed.isNoticeDue, spaceEventId: spaceEventId ?? resumed.change.live.row.spaceEventId };
}

/** Stores the state in the place of another one the calendar has of the same item of the space. */
async function insertInPlace(client: PoolClient, state: BoundRemoteEvent): Promise<void> {
  const { calendarItemId, spaceTenantId, spaceEventId } = state;
  const former = await getBoundEventRemoteStateOfSpaceEvent(client, spaceTenantId, spaceEventId, calendarItemId);
  if (former !== null) await deleteBoundEventRemoteStates(client, calendarItemId, [former.remoteId]);
  await insertBoundEventRemoteState(client, state);
}

/**
 * Stores the state of an exception as the run that stopped would have, joined to the item that this made or found, so that
 * the push that waits there merges the provider's next version against it. It has no ETag: that push reads the provider.
 */
async function joinStopped(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  change: BoundChange,
  state: BoundRemoteEvent,
  isNoticeDue: boolean,
): Promise<void> {
  const { calendarItemId, remoteId, spaceEventId } = state;
  await lockItemForShare(client, input.ids.calendarsDatabaseId, calendarItemId);
  const [current] = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
  if (current?.nonce !== state.nonce) return;
  await tellResumed(client, input, change, { isNoticeDue, spaceEventId });
  await deleteBoundEventRemoteStates(client, calendarItemId, [remoteId]);
  await insertInPlace(client, { ...state, etag: null, nonce: newSyncNonce() });
}

/**
 * One change of a bound space Event: the space transaction first, then, in the member's tenant under the account's
 * guard, the provider's answer stored with the remote state. A pass repeated after a failure in between tells by the
 * record that the space's transaction left what that wrote, and goes on from there (`resumed`). When the binding ended
 * since the pass was prepared, a deletion deletes the state, a series' with its exceptions', and any other change releases
 * the whole series to the personal sync, or leaves it to the next pass when this one made the binding. The deletion of a
 * source's copy may only be held (`holdDeletion`). A change that met a member's own waiting one stores nothing but the
 * address the event moved to, and of a new exception the item an earlier run made of it (`joinStopped`): the push of
 * that one merges both. Neither does one whose state a push stored anew since
 * the pass was prepared, which may be the newer version. In both cases the calendar's cursor stays and the next pass
 * meets what the provider holds then. So it does when the state is gone, which a push may have deleted with the event,
 * and when the copy followed the Event in the space transaction and is the source by the second one. A new
 * exception is stored for the next pass then, since a provider that compares versions does not list it again; any other
 * change stores nothing. It names its item, or is held back, as the space's transaction found it. Beside an item with
 * content of its own it is not applied yet, or held back for any but a second copy. A day that no pass has settled
 * (`withDayBase`) is settled when the copy is the source, also when the provider sent no other version.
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
    !isOpen(pass, change) &&
    !isToSettle(change.live) &&
    isDeepStrictEqual(withoutPairedCopy(row.baseSnapshot), snapshotOf(change.event));
  const isStored = sameSnapshot && row.href === change.event.href && row.etag === change.event.etag;
  if (isStored) return null;
  const own = sameSnapshot ? { ownDay: null, ownSeries: null } : await readOwnDay(pool, pass, change);
  const { ownDay, ownSeries } = own;
  const outcome: BoundSpaceOutcome | null = sameSnapshot
    ? { kind: "applied", spaceEventId: row.spaceEventId, follows: "stored" }
    : await applyUnlessRefused(pool, input, pass, change, own);
  const mergeBase = outcome?.kind === "applied" ? outcome.mergeBase : undefined;
  const isLeft = outcome?.kind === "pendingPush" || outcome?.kind === "storedAnew";
  if (isLeft || mergeBase !== undefined) pass.heldCalendars.add(target.calendarItemId);
  const readsFirst = outcome?.kind === "pendingPush" && outcome.readsFirst === true;
  if ((isLeft || outcome === null) && change.kind === "update" && row.href !== change.event.href) {
    const { href } = change.event;
    // The change is not stored, but a push finds the event only at its new address.
    return inClaimedStep(pool, input, passId, async (client) => {
      if (readsFirst) await forgetBoundEventEtag(client, row);
      const moved = await moveBoundEventRemoteState(client, row, href);
      if (moved === 0) pass.heldCalendars.add(target.calendarItemId);
    });
  }
  if (outcome?.kind === "pendingPush" && outcome.stopped !== undefined) {
    const { state, isNoticeDue } = outcome.stopped;
    return inClaimedStep(pool, input, passId, (client) => joinStopped(client, input, change, state, isNoticeDue));
  }
  if (outcome === null && change.kind === "create" && change.former !== undefined) {
    const { former } = change;
    if (isOpen(pass, change) || !isUnoffered(former)) return null;
    // The space has nothing of the exception, which counts as not read until the provider lists it again.
    return inClaimedStep(pool, input, passId, (client) =>
      deleteBoundEventRemoteStates(client, former.calendarItemId, [former.remoteId]),
    );
  }
  if (readsFirst) return inClaimedStep(pool, input, passId, (client) => forgetBoundEventEtag(client, row));
  if (outcome === null || isLeft) return null;
  if (outcome.kind === "held") return inClaimedStep(pool, input, passId, (client) => holdDeletion(client, row));
  if (outcome.kind === "ended" && pass.pairedBindingIds.has(change.live.binding.bindingId)) {
    // The Event ended while this pass bound the copy. The next one looks the copy up again, which may bring it back.
    pass.releasedSeries.add(seriesKey(target.calendarItemId, seriesOf(change)));
    return null;
  }
  if (outcome.kind === "ended") {
    const series = await withTransaction(pool, (client) => listBoundEventRemoteStates(client, [target.calendarItemId]));
    const rows = series.filter((state) => seriesOfState(state) === seriesOf(change));
    const untold = await tellLeftCancellations(pool, input, passId, pass, rows);
    if (untold !== null) return untold;
  }
  const isNewSeries = change.kind === "update" && isNewSeriesVersion(row, change.event);
  if (outcome.kind === "applied" && outcome.left === undefined && isNewSeries) {
    if (outcome.follows === undefined) {
      const before = baseFieldsOf(snapshotFields(row.baseSnapshot));
      pass.appliedSeries.push({ calendarItemId: target.calendarItemId, before, event: change.event });
    }
    await restartDayAttempts(pool, change.live.binding);
  }
  // What the change is after an earlier run that stopped: of a new exception that run made an item of, a change of that.
  const resumed = (outcome.kind === "applied" ? outcome.resumed?.change : undefined) ?? change;
  const passEnd = await withTransaction(pool, async (client): Promise<PassEnd | null> => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    await lockItemForShare(client, input.ids.calendarsDatabaseId, target.calendarItemId);
    const { calendarItemId } = target;
    const { binding } = change.live;
    const follows = outcome.kind === "applied" ? outcome.follows : undefined;
    const isLate = follows !== undefined && !sameSnapshot && (await becameSource(client, binding));
    if (isLate) pass.heldCalendars.add(calendarItemId);
    if (isLate && resumed.kind !== "create") return null;
    if (change.kind === "cancel" || resumed.kind === "cancel") {
      const { accountItemId, ids } = input;
      const calendar = { ids, calendarItemId, accountItemId, spaceId: binding.spaceId };
      if (outcome.kind === "applied") {
        await settleDeletedChanges(client, calendar, outcome, storedReadOf(pass.openRecords));
        await tellResumed(client, input, change, resumedNotice(outcome));
      }
      if (outcome.kind === "applied" && seriesRemoteIdOf(row) === null) {
        const states = await listBoundEventRemoteStates(client, [calendarItemId]);
        const gone = states.filter((state) => seriesOfState(state) === row.remoteId);
        for (const state of gone) await tellOpenRecord(client, input, pass.openRecords, state, binding.spaceId);
      }
      const { movedTo, ...replaced } = outcome.kind === "applied" ? outcome : { movedTo: undefined };
      const nonces = await deleteReplacedCopy(client, row, movedTo === undefined ? {} : { movedTo, ...replaced });
      if (movedTo !== undefined) runAfterCommit(client, () => refreshNonces(pass, movedTo, nonces));
      return null;
    }
    if (outcome.kind === "ended") {
      await releaseSeries(client, pass, target, seriesOf(change));
      return null;
    }
    const { event } = change;
    const answer = { calendarItemId, remoteId: event.remoteId, href: event.href, etag: event.etag };
    if (change.kind === "update" && (await isStoredAnew(client, change.live))) {
      pass.heldCalendars.add(calendarItemId);
      return null;
    }
    await tellResumed(client, input, change, resumedNotice(outcome));
    const { left } = outcome;
    if (outcome.keptInSpace === true && outcome.spaceEventId !== null) {
      const { accountItemId, ids } = input;
      const calendar = { ids, calendarItemId, accountItemId, spaceId: binding.spaceId };
      const version = overwrittenVersionOf(event);
      await notifyOverwritten(client, calendar, outcome.spaceEventId, event.fields.name, version);
    }
    const isHeld = outcome.heldBack === true;
    const isBrought = follows === "brought";
    const insert = async (state: BoundRemoteEvent): Promise<void> => {
      await (state.spaceTenantId === binding.spaceId ? insertInPlace : insertBoundEventRemoteState)(client, state);
      pass.knownBoundStates.add(boundStateKey(state));
    };
    if (resumed.kind === "update" && !isHeld) {
      const known = resumed.live.row;
      const version = { isBrought, isSameVersion: sameSnapshot, current: ownDay, series: ownSeries };
      const baseSnapshot = follows === undefined ? snapshotOf(event) : followingSnapshot(known, event, version);
      const stored = {
        ...answer,
        ...(left !== undefined
          ? leftVersionState(event, left, known.baseSnapshot)
          : mergeBase === undefined
            ? { baseSnapshot }
            : leftToMerge(event, mergeBase)),
      };
      const { spaceTenantId, spaceEventId } = known;
      const former = stateOf(change);
      // A version that is offered again and left again changes nothing.
      const isAsStored = left !== undefined && known.etag === null && known.href === event.href;
      if (isAsStored && isDeepStrictEqual(known.baseSnapshot, stored.baseSnapshot)) return null;
      if (former?.spaceTenantId !== spaceTenantId || former.spaceEventId !== spaceEventId) {
        await insert({ ...stored, spaceTenantId, spaceEventId, nonce: newSyncNonce() });
      } else if ((await updateBoundEventRemoteState(client, stored, { keepsNonce: sameSnapshot })) === 0) {
        pass.heldCalendars.add(calendarItemId);
      }
      return null;
    }
    if (resumed.kind === "update") {
      if ((await deleteBoundEventRemoteStates(client, calendarItemId, [event.remoteId])) === 0) {
        pass.heldCalendars.add(calendarItemId);
        return null;
      }
      const known = resumed.live.row;
      const base = dayBaseOf(known);
      // A day the space gave up is still not settled, and keeps its base.
      const settling = base === null ? snapshotOf(event) : withDayBase(snapshotOf(event), withGiven(base, ownDay));
      const version = { isBrought: false, isSameVersion: false, current: ownDay, series: null };
      const snapshot = follows === undefined ? settling : followingSnapshot(known, event, version);
      await insert({
        ...answer,
        baseSnapshot: heldBackSnapshot(snapshot),
        spaceTenantId: ownTenantId(),
        spaceEventId: binding.masterEventId,
        nonce: newSyncNonce(),
      });
      return null;
    }
    const { namedBeside } = outcome;
    // The copy became the source since the space's transaction, which left the content of the item to that of the source:
    // the next pass applies the exception as a new one of it.
    const isUnapplied = isLate && namedBeside === "content";
    const isNamed = outcome.spaceEventId !== null && !isUnapplied;
    const snapshot =
      follows === undefined || isLate
        ? snapshotOf(event)
        : await followingExceptionSnapshot(client, resumed.live, event, isBrought);
    const base = unsettledBaseOf(resumed, outcome, { ownDay, isNamed });
    const marked = base === null ? snapshot : withDayBase(snapshot, base);
    const unapplied = left === undefined ? null : leftVersionState(event, left);
    const isMarkedHeld = isHeld || (isUnapplied && outcome.isSecondCopy !== true);
    await insert({
      ...answer,
      ...(unapplied ??
        (mergeBase === undefined
          ? { baseSnapshot: isMarkedHeld ? heldBackSnapshot(marked) : marked }
          : leftToMerge(event, mergeBase))),
      ...(isNamed && outcome.spaceEventId !== null
        ? { spaceTenantId: binding.spaceId, spaceEventId: outcome.spaceEventId }
        : { spaceTenantId: ownTenantId(), spaceEventId: binding.masterEventId }),
      nonce: newSyncNonce(),
    });
    return null;
  });
  if (passEnd !== null) return passEnd;
  if (outcome.kind === "applied" && outcome.resumePush === true && outcome.spaceEventId !== null) {
    if (outcome.readsFirst === true) {
      const etag = change.kind === "cancel" ? row.etag : change.event.etag;
      const stored = { calendarItemId: target.calendarItemId, remoteId: row.remoteId, etag };
      const untold = await inClaimedStep(pool, input, passId, (client) => forgetBoundEventEtag(client, stored));
      if (untold !== null) return untold;
    }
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
