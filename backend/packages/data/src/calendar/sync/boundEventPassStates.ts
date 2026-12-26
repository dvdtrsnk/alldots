// What a sync pass reads and stores of the states of bound remote events in the member's tenant around the changes it
// applies to the spaces (`boundEventPass.ts`).
import type { Pool, PoolClient } from "pg";
import { lockItemForShare } from "../../chokePoint/itemsStore.js";
import { runAfterCommit, withTransaction } from "../../db/pool.js";
import { CALENDAR_LOCKS, type EventCalendarFacts } from "../eventCalendarFactsStore.js";
import { getSourceOfTruthBinding, type SpaceEventBinding } from "../calendarBindingStore.js";
import { dayOfStart } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  copyIn,
  exceptionsByDay,
  ownSeriesDay,
  pairedCopyOf,
  pairedWithException,
  seriesOf,
  storedEvent,
  withPairedCopy,
  type EventCopy,
} from "./boundEventCopy.js";
import {
  type DayBase,
  dayBaseOf,
  fieldsOfDayBase,
  withBrought,
  withCompletedDetails,
  withDayBase,
} from "./boundEventDay.js";
import {
  deletedVersionOf,
  notifyOverwritten,
  notifyReplaced,
  overwrittenVersionOf,
  type ReplacedNotice,
} from "./boundEventOverwritten.js";
import type { SpaceEventMatch } from "./boundEventPairing.js";
import { lastFieldsOf } from "./boundEventPatch.js";
import { newState, ownTenantId } from "./boundEventReplacement.js";
import {
  type BoundChange,
  type BoundSpaceOutcome,
  type LiveBoundEvent,
  baseOfUnjoined,
  seriesRemoteIdOf,
} from "./boundEventSync.js";
import {
  type BoundOperation,
  type CalendarSyncApplyInput,
  type PassEnd,
  type PassTarget,
  type PreparedPass,
  enterClaimedStep,
  withoutSeries,
} from "./calendarSyncPass.js";
import { readCopyFacts } from "./syncedInvitations.js";
import {
  type BoundRemoteEvent,
  type CalendarSyncIds,
  clearCalendarCursor,
  completeBoundEventSnapshot,
  deleteBoundEventRemoteStatesOfSeries,
  forgetBoundDayBases,
  insertBoundEventRemoteState,
  listBoundEventRemoteStates,
  renewSyncNonces,
  deleteBoundEventRemoteStates,
  getBoundEventRemoteStateOfSpaceEvent,
  newSyncNonce,
} from "./calendarSyncStore.js";
import { endGoneMarks } from "./heldDeletionStore.js";
import {
  hasUnseenDetails,
  heldBackSnapshot,
  isUnoffered,
  mergeBaseSnapshot,
  providedVersion,
  snapshotOf,
  unofferedSnapshot,
  validProvidedVersion,
  withSeriesDetails,
  withStoredDetails,
} from "./remoteEventPatch.js";

/** One bound remote event of one space Event, as the pass knows it. */
export function boundStateKey(
  row: Pick<BoundRemoteEvent, "calendarItemId" | "remoteId" | "spaceTenantId" | "spaceEventId">,
) {
  return [row.calendarItemId, row.remoteId, row.spaceTenantId, row.spaceEventId].join("\n");
}

export const seriesKey = (calendarItemId: string, remoteId: string): string => `${calendarItemId}\n${remoteId}`;

/** The remote id of the series an exception belongs to, or of the event itself. */
export const seriesOfState = (state: BoundRemoteEvent): string => seriesRemoteIdOf(state) ?? state.remoteId;

/** Whether the pass deletes the remote event of the state, which it may not have applied yet. */
export function isDeletedIn({ boundOperations }: PreparedPass, state: BoundRemoteEvent): boolean {
  return boundOperations.some(
    ({ change: { kind, live } }) =>
      kind === "cancel" && live.row.calendarItemId === state.calendarItemId && live.row.remoteId === state.remoteId,
  );
}

/** Whether `event` is another version of a series than the stored one, which the writes of its days are refused for. */
export function isNewSeriesVersion(row: BoundRemoteEvent, event: RemoteEvent): boolean {
  return seriesRemoteIdOf(row) === null && event.fields.recurrenceRule !== null && row.etag !== event.etag;
}

/** What is stored of an exception that a push merges with the change that waits, by the provider's version it reads. */
export function leftToMerge(event: RemoteEvent, mergeBase: RemoteEventFields) {
  return { etag: null, baseSnapshot: mergeBaseSnapshot(event, mergeBase) };
}

/**
 * The member's copy of the Event that is its source of truth, in another calendar than that of the new `binding`, as the
 * pass leaves it. `openNonces` are of the states that the space has another version of, which this pass does not store.
 */
export async function ownSourceCopy(
  client: PoolClient,
  pass: PreparedPass,
  { spaceId, eventId }: SpaceEventMatch,
  { userId, calendarItemId }: SpaceEventBinding,
  openRecords: PreparedPass["openRecords"],
): Promise<{
  source: SpaceEventBinding;
  copy: EventCopy;
  exceptions: Map<string, BoundRemoteEvent>;
  openNonces: string[];
} | null> {
  const source = await getSourceOfTruthBinding(client, spaceId, eventId);
  if (source === null || source.userId !== userId || source.calendarItemId === calendarItemId) return null;
  const states = await listBoundEventRemoteStates(client, [source.calendarItemId]);
  const stored = copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId });
  if (stored === null) return null;
  const copy = copyAfterPass(stored, pass);
  const left = stored.exceptions.filter((state) => isUnoffered(state) && !isDeletedIn(pass, state));
  const nonces = new Set([copy.master, ...copy.exceptions, ...left].map(({ nonce }) => nonce));
  const openNonces = [...nonces].filter((nonce) => openRecords.has(nonce));
  return { source, copy, exceptions: exceptionsByDay(copy.exceptions), openNonces };
}

/**
 * The copy as this pass leaves it: it has fetched what it applies to the copy later. A change the pass then does not
 * apply leaves the copy at another version than the one named here, so that the two count as living side by side.
 */
function copyAfterPass({ master, exceptions }: EventCopy, { boundOperations }: PreparedPass): EventCopy {
  // One that no pass has offered to the space yet is none, as for the move that compares the copies.
  const offered = exceptions.filter((state) => !isUnoffered(state));
  const after = new Map([master, ...offered].map((state) => [state.remoteId, state]));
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

/** Tells what the open record of a run that stopped says is due of the state `row`, which goes. */
export async function tellOpenRecord(
  client: PoolClient,
  { accountItemId, ids }: CalendarSyncApplyInput,
  openRecords: PreparedPass["openRecords"],
  row: BoundRemoteEvent,
  spaceId: string,
): Promise<void> {
  const record = openRecords.get(row.nonce);
  if (record === undefined) return;
  const calendar = { calendarItemId: row.calendarItemId, spaceId, accountItemId, ids };
  const { name } = lastFieldsOf(row);
  const { eventItemId, replaced } = record;
  if (replaced !== null) await notifyReplaced(client, calendar, [{ eventItemId, name, values: replaced }]);
  if (!record.isNoticeDue) return;
  const version = record.isGone ? deletedVersionOf(row) : overwrittenVersionOf(row);
  await notifyOverwritten(client, calendar, eventItemId, name, version);
}

/**
 * Stores a state for each exception that the pass reads for the first time, in one transaction of the member before any of
 * them is offered to the space: what the space records of an exception needs the nonce of its state. It names the
 * member's own tenant, held back when the copy follows the Event, and has a mark (`unofferedSnapshot`), by which a pass
 * that finds it after a stop offers it as a new one again.
 */
export async function storeNewExceptions(
  pool: Pool,
  input: CalendarSyncApplyInput,
  passId: string,
  pass: PreparedPass,
): Promise<PassEnd | null> {
  const isNew = ({ change }: BoundOperation) => change.kind === "create" && change.former === undefined;
  const calendars = new Set(pass.boundOperations.filter(isNew).map(({ target }) => target.calendarItemId));
  if (calendars.size === 0) return null;
  return withTransaction(pool, async (client): Promise<PassEnd | null> => {
    const entered = await enterClaimedStep(client, input, passId);
    if ("kind" in entered) return entered;
    const calendarItemIds = [...calendars].sort();
    for (const calendarItemId of calendarItemIds) {
      await lockItemForShare(client, input.ids.calendarsDatabaseId, calendarItemId);
    }
    const known = new Set(
      (await listBoundEventRemoteStates(client, calendarItemIds)).map((row) =>
        seriesKey(row.calendarItemId, row.remoteId),
      ),
    );
    const stored: { operation: BoundOperation; former: BoundRemoteEvent }[] = [];
    for (const operation of pass.boundOperations) {
      const { change } = operation;
      if (change.kind !== "create" || change.former !== undefined) continue;
      const { event, live } = change;
      const { calendarItemId } = live.row;
      // A push created the exception since the pass was prepared.
      if (known.has(seriesKey(calendarItemId, event.remoteId))) continue;
      const base = baseOfUnjoined(change, ownSeriesDay(pass, live.row, event));
      const former = newState(calendarItemId, event, ownTenantId(), live.binding.masterEventId);
      const snapshot = unofferedSnapshot(withDayBase(former.baseSnapshot, base));
      former.baseSnapshot = live.binding.role === "sourceOfTruth" ? snapshot : heldBackSnapshot(snapshot);
      await insertBoundEventRemoteState(client, former);
      stored.push({ operation, former });
    }
    runAfterCommit(client, () => {
      for (const { operation, former } of stored) {
        if (operation.change.kind !== "create") continue;
        operation.change = { ...operation.change, former };
        pass.knownBoundStates.add(boundStateKey(former));
      }
    });
    return null;
  });
}

/**
 * The snapshot of a new exception of the series `row`, a copy that follows the Event. The space has all of one that
 * became an item of its own (`isBrought`); any other is compared with the exception the source's copy has that day.
 */
export async function followingExceptionSnapshot(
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
 * The base of the day of an exception that got its first state with an item, or still has none: `null` once the source's
 * is applied, which settles the day. A sync that made the new item of the exception brought what that has of it.
 */
export function unsettledBaseOf(
  change: Extract<BoundChange, { kind: "create" }>,
  { follows, namedBeside }: Extract<BoundSpaceOutcome, { kind: "applied" }>,
  { ownDay, isNamed }: { ownDay: RemoteEventFields | null; isNamed: boolean },
): DayBase | null {
  if (isNamed && follows === undefined) return null;
  const base = baseOfUnjoined(change, ownDay);
  if (!isNamed) return base;
  const named = { ...base, namedBeside: namedBeside ?? "series" };
  return follows === "brought" ? withBrought(named, fieldsOfDayBase(named), change.event.fields) : named;
}

/**
 * Deletes the states of an event that its provider no longer has, a series' with its exceptions'. When that
 * moved the Event's source to the member's other copy (`movedTo`), what nobody has seen of that one is from now on that
 * of the deleted copy, so that no push and no later version takes it for a change. An exception of a day that copy had
 * none of gets its series' details, which are not its own. Of the days of the two copies that the move compared
 * (`comparedDays`), it brought what the member changed and left the rest on purpose, so these are settled and keep no
 * base. The states whose version the space recorded (`recordedIds`) hold it from here on; answers their new nonces by
 * remote id.
 */
export async function deleteReplacedCopy(
  client: PoolClient,
  { calendarItemId, remoteId, spaceTenantId: spaceId, spaceEventId: eventId }: BoundRemoteEvent,
  { movedTo, comparedDays, recordedIds }: { movedTo?: string; comparedDays?: string[]; recordedIds?: string[] },
): Promise<Map<string, string>> {
  let renewed = new Map<string, string>();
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
    if (comparedDays !== undefined) await forgetBoundDayBases(client, movedTo, comparedDays);
    if (recordedIds !== undefined) renewed = await renewSyncNonces(client, movedTo, recordedIds);
  }
  await deleteBoundEventRemoteStatesOfSeries(client, calendarItemId, remoteId);
  return renewed;
}

/** Gives the changes the pass has still to apply the new nonces of the calendar's states, which are the same but for that. */
export function refreshNonces(pass: PreparedPass, calendarItemId: string, nonces: ReadonlyMap<string, string>): void {
  const refreshed = <T extends BoundRemoteEvent | undefined>(state: T): T => {
    const nonce = state?.calendarItemId === calendarItemId ? nonces.get(state.remoteId) : undefined;
    return state === undefined || nonce === undefined ? state : { ...state, nonce };
  };
  for (const operation of pass.boundOperations) {
    const { change } = operation;
    const live = { ...change.live, row: refreshed(change.live.row) };
    operation.change =
      change.kind === "create" ? { ...change, live, former: refreshed(change.former) } : { ...change, live };
  }
}

/**
 * Stores a version whose details nobody has seen as `complete` makes it; one stored since stays as it is. Of one that
 * waits for its merge both the merge base and the version the provider sent are completed, and of a day no pass has
 * settled its base too, each with its own fields. A version an Event rule refused stays marked as that.
 */
async function completeState(
  client: PoolClient,
  state: BoundRemoteEvent,
  complete: (event: RemoteEvent) => RemoteEvent,
): Promise<void> {
  if (!hasUnseenDetails(state)) return;
  const sent = providedVersion(state);
  const isRefused = sent !== null && validProvidedVersion(state) === null;
  const base = dayBaseOf(state);
  for (const event of storedEvent(state)) {
    const completed = snapshotOf(complete(event));
    const withFields = (fields: RemoteEventFields) => complete({ ...event, fields }).fields;
    await completeBoundEventSnapshot(client, state, {
      ...completed,
      ...(sent === null
        ? {}
        : { provided: { ...sent, fields: withFields(sent.fields), ...(isRefused ? { isRefused } : {}) } }),
      ...(base === null ? {} : { dayBase: withCompletedDetails(base, withFields) }),
    });
  }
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
export async function takeUpBoundStates(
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
 * What the member's copy says of the meeting with `event` as its version of `row` or of a new exception of it, `null` for
 * the exception `row` that the calendar has no more: of a series,
 * who the master says, locked by the master or by any day the calendar has of its own. `null` when the calendar is of no
 * account or has no master.
 */
export async function readSeriesCopyFacts(
  client: PoolClient,
  ids: CalendarSyncIds,
  row: BoundRemoteEvent,
  event: RemoteEvent | null,
  isDeleted: (state: BoundRemoteEvent) => boolean = () => false,
): Promise<EventCalendarFacts | null> {
  const masterRemoteId = seriesRemoteIdOf(row) ?? row.remoteId;
  const replaced = event?.remoteId ?? row.remoteId;
  const others = (await listBoundEventRemoteStates(client, [row.calendarItemId])).filter(
    (state) =>
      // A new exception comes with the state of its series.
      state.remoteId !== replaced &&
      !isDeleted(state) &&
      (state.remoteId === masterRemoteId || seriesRemoteIdOf(state) === masterRemoteId),
  );
  const master = others.find((state) => state.remoteId === masterRemoteId);
  if (master === undefined && event?.remoteId !== masterRemoteId) return null;
  const days = others.filter((state) => state !== master).flatMap(storedEvent);
  const given = event === null ? [] : [event];
  const meetings = master === undefined ? [...given, ...days] : [...storedEvent(master), ...given, ...days];
  const copies: EventCalendarFacts[] = [];
  for (const meeting of meetings) {
    const copy = await readCopyFacts(client, ids, row.calendarItemId, meeting);
    if (copy === null) return null;
    copies.push(copy);
  }
  const [own] = copies;
  if (own === undefined) return null;
  const lock = CALENDAR_LOCKS.find((candidate) => copies.some((copy) => copy.lock === candidate)) ?? null;
  return { ...own, lock };
}

/** Tells the member the value of theirs that a run which stopped took, and could not tell, once the space has it. */
export async function tellResumed(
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
export function resumedNotice({ resumed, spaceEventId }: Extract<BoundSpaceOutcome, { kind: "applied" }>) {
  if (resumed === undefined) return null;
  return { isNoticeDue: resumed.isNoticeDue, spaceEventId: spaceEventId ?? resumed.change.live.row.spaceEventId };
}

/** Stores the state in the place of another one the calendar has of the same item of the space. */
export async function insertInPlace(client: PoolClient, state: BoundRemoteEvent): Promise<void> {
  const { calendarItemId, spaceTenantId, spaceEventId } = state;
  const former = await getBoundEventRemoteStateOfSpaceEvent(client, spaceTenantId, spaceEventId, calendarItemId);
  if (former !== null) await deleteBoundEventRemoteStates(client, calendarItemId, [former.remoteId]);
  await insertBoundEventRemoteState(client, state);
}

/**
 * Stores the state of an exception as the run that stopped would have, joined to the item that this made or found, so that
 * the push that waits there merges the provider's next version against it. It has no ETag: that push reads the provider.
 */
export async function joinStopped(
  client: PoolClient,
  input: CalendarSyncApplyInput,
  change: BoundChange,
  state: BoundRemoteEvent,
  { isNoticeDue, replaced }: { isNoticeDue: boolean; replaced: readonly ReplacedNotice[] },
): Promise<void> {
  const { calendarItemId, remoteId, spaceEventId } = state;
  await lockItemForShare(client, input.ids.calendarsDatabaseId, calendarItemId);
  const [current] = await listBoundEventRemoteStates(client, [calendarItemId], [remoteId]);
  if (current?.nonce !== state.nonce) return;
  await tellResumed(client, input, change, { isNoticeDue, spaceEventId });
  const calendar = {
    calendarItemId,
    spaceId: change.live.binding.spaceId,
    accountItemId: input.accountItemId,
    ids: input.ids,
  };
  await notifyReplaced(client, calendar, replaced);
  await deleteBoundEventRemoteStates(client, calendarItemId, [remoteId]);
  await insertInPlace(client, { ...state, etag: null, nonce: newSyncNonce() });
}
