// What a move of a bound event between the source member's own calendars brings along. The deletion of the source's copy
// makes the member's other copy the Event's source of truth (`applyMasterDeletion`), and in the same transaction of the
// space this module does what a push that meets a provider's change does: what the member changed on the way is written to
// the space, a change made here that waits for its push goes to the new calendar, and where both changed one field the
// provider's value wins. The three sides are the Event, the new copy, and what the new copy was paired with
// (`boundEventCopy.ts`). Without a record of the pairing, or once the old copy had another version than then, the two
// copies lived side by side: the space keeps its values, and only the waiting changes move on.
//
// A day the member changed in the copy while it followed is not lost with that, nor when the copy becomes the source in
// any other way than a move: its state holds what the member started from (`boundEventDay.ts`), and the first pass that
// finds the copy to be the source settles it (`settleNamedDay`).
import { listDaysElsewhere } from "../eventDaysElsewhereStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { cancelGoneDays } from "./boundEventCancellation.js";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { withSavepoint } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { inPersonalTenantOf } from "../../tenancy/userTenants.js";
import type { ItemRow } from "../../types.js";
import { logger } from "../logger.js";
import { occurrenceDayOf } from "../cancelledOccurrences.js";
import type { SpaceEventBinding } from "../calendarBindingStore.js";
import { changesDays, hasOccurrenceAt } from "../occurrenceReset.js";
import {
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  exclusionsAt,
} from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  copyIn,
  exceptionsByDay,
  fieldsOf,
  pairedCopyOf,
  settledFieldsOf,
  versionOfCopy,
  type EventCopy,
} from "./boundEventCopy.js";
import {
  dayBaseOf,
  givenBackFields,
  inOwnZone,
  isSame,
  mergeBaseOfDay,
  newDayBase,
  NOTHING_CHOSEN,
  ownSeriesFieldsOn,
  takenFields,
  withBroughtOf,
  withDayBase,
  withGiven,
  type DayBase,
  type ReplacedValue,
} from "./boundEventDay.js";
import type { DayField } from "./boundEventDayFields.js";
import {
  boundEventFields,
  isLossTold,
  overwrittenVersionOf,
  type OverwrittenChange,
  type PushedSpaceEvent,
  replacedIn,
  type ReplacedNotice,
} from "./boundEventOverwritten.js";
import {
  deleteBoundEventPush,
  listPersonFields,
  listWaitingBoundEventPushes,
  recordBoundEventPushCancelled,
  recordBoundEventPushIntent,
  type UnsentBoundEventPush,
  type WaitingBoundEventPush,
  listDetailFields,
} from "./boundEventPushStore.js";
import {
  exceptionMarks,
  exceptionPatch,
  hasOnlySeriesContent,
  isNewVersion,
  lastFieldsOf,
  setBackPatch,
} from "./boundEventPatch.js";
import { dayWithChoices } from "./boundEventLeft.js";
import {
  applyBoundChangeInSpace,
  cancelItem,
  setBackToSeries,
  spacePatch,
  writeBoundItem,
  type BoundBinding,
  type BoundChange,
  type BoundChangeOptions,
  type BoundSpaceOutcome,
  type CopyMove,
  type NamedDay,
} from "./boundEventSync.js";
import { lockLiveItem, pendingPushTo, withoutReturnedDays } from "./boundEventDayItems.js";
import {
  fingerprintOf,
  resumedState,
  syncTagOf,
  withFieldsOf,
  type RecordScope,
  type SyncRecord,
} from "./boundEventSyncRecord.js";
import { recordScopeOf } from "./boundEventSyncResume.js";
import { listSyncRecordsByTag, writeSyncRecord } from "./boundEventSyncRecordStore.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { refusedField } from "./calendarSyncPass.js";
import { leaveVersionToMerge, listBoundEventRemoteStates, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { changedEventFields, keepsOtherValue, mergeBoundEventFields } from "./eventMerge.js";
import {
  awaitsMerge,
  baseFieldsOf,
  comparedFields,
  DETAIL_FIELD_KEYS,
  filledText,
  hasUnseenDetails,
  isUnoffered,
  localEventFields,
  providedVersion,
  SCHEDULE_GROUP_KEYS,
  withKnownFields,
  withoutDerivedEnd,
  itemWhenLeftOf,
} from "./remoteEventPatch.js";

/** What is left to tell in the member's tenant after a move, once the space's transaction is committed. */
interface MovedChanges {
  lost: PushedSpaceEvent[];
  overwritten: OverwrittenChange[];
  replaced: ReplacedNotice[];
}

/** A version of the new copy that is left to a merge: as it was read, and the snapshot that is stored for that. */
interface LeftVersion {
  read: BoundRemoteEvent;
  mergeBase: Record<string, unknown>;
}
type LeftVersions = ReadonlyMap<string, LeftVersion>;

/**
 * The move cannot write what these versions of the new copy bring, as an Event rule refuses it or the Event is in the
 * trash, so it was rolled back.
 */
class UnwrittenVersionsError extends Error {
  constructor(readonly versions: readonly LeftVersion[]) {
    super("What a move between a member's calendars changed is left to a merge");
  }
}

/**
 * The new copy has something that its own sync has not finished, which this move would have to compare: the deletion is
 * held until that did (`holdDeletion`).
 */
class UnfinishedCopyError extends Error {
  constructor() {
    super("The copy that is to be the source has a change its sync did not finish");
  }
}

interface Move extends MovedChanges {
  /** The versions of the new copy that this run could not write, which are not left to a merge yet. */
  unwritten: LeftVersion[];
  /** Those that are, by remote id: the move writes nothing of them. */
  left: LeftVersions;
  /** By remote id, the states of the new copy as they are stored. */
  stored: ReadonlyMap<string, BoundRemoteEvent>;
  client: PoolClient;
  events: CopyMove["events"];
  /** The new source as the sync writes for it. */
  binding: BoundBinding;
  successor: CopyMove["successor"];
  /** The binding of the old copy, which the move ended. */
  formerBindingId: string;
  spaceZone: string;
  /** What exceptions of the new copy are compared with, by remote id, where a run of the old copy had stopped. */
  resumedDays: ReadonlyMap<string, RemoteEventFields>;
  /** The changes that waited for their push to the old copy's calendar, by Event. */
  waiting: ReadonlyMap<string, WaitingBoundEventPush>;
}

/**
 * `applyBoundChangeInSpace` for a change that may move the Event's source to the member's other copy, which then brings
 * what changed meanwhile. The versions of that copy with values an Event rule refuses, and all it changed of an Event in
 * the trash, are left to a merge in the member's tenant first, each in a transaction of its own, and the move is made
 * again without them: once the source has moved, no push sends the space's values over them, wherever the run stops. While
 * that copy has a change its own sync did not finish, the deletion is held, but not once every account was read since
 * (`decideDeletion`). Call it with no transaction open.
 */
export async function applyBoundChangeWithMove(
  pool: Pool,
  change: BoundChange,
  options: Omit<BoundChangeOptions, "carryMove"> = {},
): Promise<BoundSpaceOutcome> {
  const left = new Map<string, LeftVersion>();
  for (;;) {
    try {
      return await applyBoundChangeInSpace(pool, change, {
        ...options,
        carryMove: (client, move) => carryOverMove(pool, client, move, { left, ...options }),
        settleNamedDay: (client, day) => settleNamedDay(client, day, options.isStoredAnew),
      });
    } catch (error) {
      if (error instanceof UnfinishedCopyError) return { kind: "held" };
      if (!(error instanceof UnwrittenVersionsError)) throw error;
      for (const version of error.versions) {
        const { read, mergeBase } = version;
        await inPersonalTenantOf(pool, change.live.binding.userId, (member) =>
          leaveVersionToMerge(member, read, mergeBase),
        );
        left.set(read.remoteId, version);
      }
    }
  }
}

/**
 * Carries over what a move of the source brings. The caller holds the bindings of both copies, so no sync of the new one
 * stores a change it applied as an observer's meanwhile. The member's states of the two copies are read in a transaction
 * of their own tenant that waits for no lock. Nothing is written into an Event in the trash, whose waiting push ends its
 * bindings: what the new copy changed is left to a merge, which the push of a restore makes. Nothing is carried either
 * when the new copy has neither the UID of the Event nor that of the deleted copy, for that is another event.
 */
async function carryOverMove(
  pool: Pool,
  client: PoolClient,
  { events, binding, source, successor }: CopyMove,
  { left: leftVersions, decideDeletion }: Pick<BoundChangeOptions, "decideDeletion"> & { left: LeftVersions },
): Promise<MovedChanges & { comparedDays?: string[]; recordedIds?: string[] }> {
  const { spaceId, masterEventId: eventId, userId } = binding;
  const move: Move = {
    client,
    events,
    binding: { ...binding, bindingId: successor.id, privateDetails: successor.privateDetails },
    successor,
    formerBindingId: source.id,
    spaceZone: await getSystemTimezone(client),
    resumedDays: new Map(),
    waiting: new Map(),
    lost: [],
    overwritten: [],
    replaced: [],
    unwritten: [],
    left: new Map(),
    stored: new Map(),
  };
  const { lost, overwritten, replaced, unwritten } = move;
  const moved = { lost, overwritten, replaced };
  const live = await lockLiveItem(client, events, eventId);
  const master = live ?? (await getItemById(client, events.id, eventId));
  if (master === null) return moved;
  const calendars = [source.calendarItemId, successor.calendarItemId];
  const read = await inPersonalTenantOf(pool, userId, (member) => listBoundEventRemoteStates(member, calendars));
  // What a run that stopped had brought into the space, by the nonces of the states that do not name it.
  const open = await openRecordsOf(client, userId, read);
  // One that the pass has not offered yet is none: it is offered after the move, as a new exception.
  const stored = read.filter((state) => !isUnoffered(state) || open.has(state.nonce));
  for (const state of stored.filter((each) => each.calendarItemId === successor.calendarItemId)) {
    const record = open.get(state.nonce);
    if (record?.replaced == null) continue;
    replaced.push({ eventItemId: record.eventItemId, name: lastFieldsOf(state).name, values: record.replaced });
  }
  const left = stillLeft(stored, leftVersions, successor.calendarItemId);
  move.left = left;
  const states = stored.map((state) =>
    state.calendarItemId === successor.calendarItemId ? (left.get(state.remoteId)?.read ?? readAgain(state)) : state,
  );
  move.stored = new Map(
    stored.filter((state) => state.calendarItemId === successor.calendarItemId).map((state) => [state.remoteId, state]),
  );
  // The pairing knew the old copy by its states, without what they do not name.
  const offered = states.filter((state) => !isUnoffered(state));
  const former = copyIn(offered, { calendarItemId: source.calendarItemId, spaceId, eventId });
  const next = copyIn(states, { calendarItemId: successor.calendarItemId, spaceId, eventId });
  const nextUid = next?.master.baseSnapshot.icalUid;
  const isSameEvent = nextUid === master.properties.icalUid || nextUid === former?.master.baseSnapshot.icalUid;
  if (next === null || typeof nextUid !== "string" || !isSameEvent) return moved;
  if (live !== null) move.waiting = await passOnWaitingChanges(move, source.id);
  const pairedCopy = pairedCopyOf(next.master);
  const paired = pairedCopy?.source;
  const scope = await recordScopeOf(client, events.id, binding);
  const unseen = former === null ? null : unseenOf(former.master);
  const tellKept = async () =>
    live === null ? moved : { ...moved, ...(await tellKeptValues(move, live, next.master, { open, scope, unseen })) };
  if (former === null || pairedCopy === null || paired == null) return tellKept();
  const known = copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId }) ?? former;
  if (paired.calendarItemId !== source.calendarItemId) return tellKept();
  if (!isPairedVersion(paired.version, former, { known, open, scope, spaceId })) return tellKept();
  if ([next.master, ...next.exceptions].some((state) => isUnoffered(state) || open.has(state.nonce))) {
    if (((await decideDeletion?.(null)) ?? "hold") === "hold") throw new UnfinishedCopyError();
    // Its next pass goes on from its records, and settles its days as the source's.
    return tellKept();
  }
  const resumed = await resumeCopies(move, { former: known, next }, pairedCopy.base, { binding, open, scope });
  move.resumedDays = resumed.days;
  const compare = { former: resumed.former, next };
  if (live === null) {
    leaveTrashedCopy(move, compare, resumed.base, master.properties);
    if (unwritten.length > 0) throw new UnwrittenVersionsError(unwritten);
    return moved;
  }
  await carryMaster(move, master, compare, resumed.base);
  const compared = await carryExceptions(move, master, { ...compare, known, window: paired.window }, open);
  if (unwritten.length > 0) throw new UnwrittenVersionsError(unwritten);
  const recordedIds = await recordCopy(move, [next.master, ...compared]);
  return { ...moved, comparedDays: compared.map(({ remoteId }) => remoteId), recordedIds };
}

/**
 * Tells the member what the space keeps when nothing of the new copy's series or single Event is compared: a value they
 * changed there since the pairing, which the next push writes over. A record of the version says so for a run that stops
 * before the member's tenant told it; one that is open already gets that, and the pass that finishes it tells. Nothing of
 * a version that is left to a merge, where the member's value stands.
 */
async function tellKeptValues(
  move: Move,
  item: ItemRow,
  stored: BoundRemoteEvent,
  { open, scope, unseen }: Omit<OpenRecords, "spaceId"> & { unseen: RemoteEventFields | null },
): Promise<{ recordedIds?: string[] }> {
  const { client, binding, left, overwritten } = move;
  if (left.has(stored.remoteId) || awaitsMerge(stored)) return {};
  const record = open.get(stored.nonce);
  const { spaceId, privateDetails } = binding;
  const resume = { version: null, item, scope, spaceId, ownDay: null, series: null };
  const state = record === undefined ? stored : resumedState(record, stored, resume).state;
  // Where the pairing kept nothing, all that the copy has otherwise than the space counts as changed.
  const inSpace = async () => boundEventFields(await pushedEvent(move, item, move.waiting.get(item.id)), state);
  const fields = pairedCopyOf(state)?.base ?? (await inSpace());
  if (fields === null) return {};
  const { base, provided, local } = await comparedCopy(move, item, state, { fields, unseen });
  if (local === null || !keepsOtherValue(provided, { taken: base, local, privateDetails })) return {};
  if (record !== undefined) {
    await writeSyncRecord(client, { ...record, isNoticeDue: true });
    return {};
  }
  overwritten.push(overwrittenIn(state, item, provided.name));
  return { recordedIds: await recordCopy(move, [state]) };
}

function overwrittenIn(state: BoundRemoteEvent, item: ItemRow, name: string | null): OverwrittenChange {
  const { calendarItemId } = state;
  return { calendarItemId, eventItemId: item.id, name, version: overwrittenVersionOf(state) };
}

/** By their nonces, the records of the `states` whose version in the space is another than theirs. */
async function openRecordsOf(
  client: PoolClient,
  userId: string,
  states: readonly BoundRemoteEvent[],
): Promise<Map<string, SyncRecord>> {
  const byTag = new Map(states.map((state) => [syncTagOf(state), state.nonce]));
  const records = await listSyncRecordsByTag(client, userId, [...byTag.keys()]);
  return new Map(records.flatMap((record) => [[byTag.get(record.tag) ?? "", record] as const]));
}

/** The open records among which a move looks up those of its two copies. */
interface OpenRecords {
  open: ReadonlyMap<string, SyncRecord>;
  scope: RecordScope;
  spaceId: string;
}

/**
 * Whether the old copy has the version it was paired with. The pairing named the states whose version in the space was
 * another one already (`versionOfCopy`); a run that stopped after it changed the copy as one that ends does, unless the
 * version it dealt with is the stored one. `known` is the copy with the exceptions that no pass had stored yet.
 */
function isPairedVersion(
  version: string,
  former: EventCopy,
  { known, open, scope, spaceId }: OpenRecords & { known: EventCopy },
): boolean {
  const left = [known.master, ...known.exceptions].filter((state) => open.has(state.nonce));
  const nonces = left.map(({ nonce }) => nonce);
  if (nonces.length > 0 && version === versionOfCopy(former, nonces)) return true;
  if (version !== versionOfCopy(former, [])) return false;
  return left.every((state) => {
    const record = open.get(state.nonce);
    if (record === undefined || record.isGone || isUnoffered(state)) return false;
    const stored = { fields: fieldsOf(state), detailsHidden: hiddenIn(state) };
    const read = { version: stored, item: null, scope, spaceId, ownDay: null, series: known.master };
    return resumedState(record, state, read).isSame;
  });
}

/**
 * The old copy as the runs that stopped (`open`) would have stored it, for the comparison: a value that such a run brought
 * into the space is none of the space's own. `base` is that of the pairing for the two series, which knew the old copy as
 * it was stored, and so did those of the exceptions (`days`).
 */
async function resumeCopies(
  { client, events }: Move,
  { former, next }: { former: EventCopy; next: EventCopy },
  base: RemoteEventFields,
  { binding, open, scope }: Omit<OpenRecords, "spaceId"> & { binding: BoundBinding },
): Promise<{ former: EventCopy; base: RemoteEventFields; days: Map<string, RemoteEventFields> }> {
  const { master } = former;
  const { spaceId } = binding;
  /** `beside` is the new copy's version, whose values are tried first. */
  const resume = async (state: BoundRemoteEvent, beside: BoundRemoteEvent | undefined): Promise<BoundRemoteEvent> => {
    const record = open.get(state.nonce);
    if (record === undefined) return state;
    const version = beside === undefined ? null : { fields: fieldsOf(beside) };
    const item = await getItemById(client, events.id, record.eventItemId);
    return resumedState(record, state, { version, item, scope, spaceId, ownDay: null, series: master }).state;
  };
  const days = new Map<string, RemoteEventFields>();
  const exceptions: BoundRemoteEvent[] = [];
  const nextDays = exceptionsByDay(next.exceptions);
  for (const state of former.exceptions) {
    if (open.get(state.nonce)?.isGone === true) continue;
    const { recurrenceId } = fieldsOf(state);
    const beside = recurrenceId === null ? undefined : nextDays.get(dayOfStart(recurrenceId));
    const resumed = await resume(state, beside);
    exceptions.push(resumed);
    if (resumed === state || beside === undefined) continue;
    const to = settledFieldsOf(resumed);
    const paired = pairedCopyOf(beside)?.base;
    days.set(beside.remoteId, paired === undefined ? to : withFieldsOf(paired, { from: settledFieldsOf(state), to }));
  }
  const resumed = await resume(master, next.master);
  const known = withFieldsOf(base, { from: fieldsOf(master), to: fieldsOf(resumed) });
  return { former: { master, exceptions }, base: resumed === master ? base : known, days };
}

/**
 * Records the versions of the new copy that the move dealt with, for a run that stops before the member's tenant ends the
 * bases of their days and tells what the member lost: none that is left to a merge. Answers their remote ids.
 */
async function recordCopy(
  { client, events, binding, successor, overwritten, left, replaced }: Move,
  states: readonly BoundRemoteEvent[],
): Promise<string[]> {
  const scope = await recordScopeOf(client, events.id, binding);
  const recorded: string[] = [];
  for (const state of states) {
    if (left.has(state.remoteId) || awaitsMerge(state)) continue;
    const version = { fields: fieldsOf(state), detailsHidden: hiddenIn(state) };
    await writeSyncRecord(client, {
      eventItemId: state.spaceEventId,
      bindingId: successor.id,
      tag: syncTagOf(state),
      fingerprint: fingerprintOf(state, version, scope),
      isGone: false,
      wasSource: true,
      isNoticeDue: overwritten.some(({ eventItemId }) => eventItemId === state.spaceEventId),
      replaced: replacedOfItem({ replaced }, state.spaceEventId),
    });
    recorded.push(state.remoteId);
  }
  return recorded;
}

/**
 * What the new copy changed of an Event in the trash, for a merge or, of a day, for the pass that settles it. A day that
 * is not compared here keeps its own base, and one that is gets what it is compared with as another value of that.
 */
function leaveTrashedCopy(
  move: Move,
  { former, next }: { former: EventCopy; next: EventCopy },
  paired: RemoteEventFields,
  held: Readonly<Record<string, unknown>>,
): void {
  const isChanged = (state: BoundRemoteEvent, base: RemoteEventFields): boolean => {
    const known = withoutDerivedEnd(base, fieldsOf(state));
    return changedEventFields(known, withoutDerivedEnd(providedOf(state, known), known)).length > 0;
  };
  const { unwritten, left } = move;
  const { master, exceptions } = next;
  // Also an unchanged one: the pass has a newer version of it still to apply.
  if (!left.has(master.remoteId)) {
    const unseen = unseenOf(former.master);
    const version = { fields: providedOf(master, paired), detailsHidden: hiddenIn(master) };
    const base = unseen === null ? paired : firstSeenBase(paired, unseen, version, held);
    unwritten.push(leftVersion(master, base));
  }
  const formerDays = exceptionsByDay(former.exceptions);
  for (const [day, state] of exceptionsByDay(exceptions)) {
    const fields = pairedFieldsOf(move, state, formerDays.get(day));
    const base = dayBaseOf(state);
    if (fields === null || base === null || left.has(state.remoteId) || !isChanged(state, fields)) continue;
    const mergeBase = withDayBase(state.baseSnapshot, pairedBase(base, fields));
    if (!isDeepStrictEqual(mergeBase, state.baseSnapshot)) unwritten.push({ read: state, mergeBase });
  }
}

/** The base of a day that has the one with the fields `paired` in the old copy, which the space has. */
function pairedBase({ given, brought, namedBeside }: DayBase, paired: RemoteEventFields): DayBase {
  const widened = newDayBase([given[0] ?? paired, paired]).given;
  return { given: widened, brought, namedBeside: namedBeside === null ? null : "series" };
}

/**
 * A day in the trash is not compared, and keeps its base for the pass or push that settles it. While its trash waits, the
 * version is left to the merge that the push of a restore makes; the push of the trash needs none.
 */
async function leaveTrashedDay(
  { client, events, binding, waiting, unwritten, left }: Move,
  state: BoundRemoteEvent,
  paired: RemoteEventFields | null,
  series: ItemRow,
): Promise<void> {
  const known = dayBaseOf(state);
  if (known === null || !waiting.has(state.spaceEventId) || left.has(state.remoteId) || awaitsMerge(state)) return;
  const base = paired === null ? known : pairedBase(known, paired);
  const { fields, etag } = providedVersion(state) ?? { fields: fieldsOf(state), etag: state.etag };
  const { privateDetails } = binding;
  const day = await dayWithChoices(client, events.id, state.spaceEventId, { series, privateDetails });
  const compared = mergeBaseOfDay({ fields, detailsHidden: hiddenIn(state) }, base, state, day);
  const snapshot = { ...state.baseSnapshot, fields: compared, awaitsMerge: true, provided: { fields, etag } };
  unwritten.push({ read: state, mergeBase: withDayBase(snapshot, base) });
}

/**
 * `state` left to a merge against `base`: the version it holds is stored beside that, as nothing of it is applied, and
 * marked when an Event rule refused it (`isRefused`).
 */
function leftVersion(state: BoundRemoteEvent, base: RemoteEventFields, isRefused = false): LeftVersion {
  const { dayBase: _settled, ...snapshot } = state.baseSnapshot;
  const sent = providedVersion(state) ?? { fields: fieldsOf(state), etag: state.etag };
  const provided = { ...sent, ...(isRefused ? { isRefused } : {}) };
  return { read: state, mergeBase: { ...snapshot, fields: { ...base }, provided } };
}

/**
 * Those of `left` that no newer version of the event has replaced in the calendar, and those a run that stopped before it
 * repeated the move had left.
 */
function stillLeft(states: readonly BoundRemoteEvent[], left: LeftVersions, calendarItemId: string): LeftVersions {
  const kept = new Map<string, LeftVersion>();
  for (const state of states) {
    if (state.calendarItemId !== calendarItemId || state.etag !== null) continue;
    const version = left.get(state.remoteId);
    if (version !== undefined && isDeepStrictEqual(state.baseSnapshot, version.mergeBase)) {
      kept.set(state.remoteId, version);
      continue;
    }
    const sent = awaitsMerge(state) ? null : providedVersion(state);
    if (sent === null) continue;
    const { provided: _sent, ...snapshot } = state.baseSnapshot;
    const read = { ...state, etag: sent.etag, baseSnapshot: { ...snapshot, fields: sent.fields } };
    kept.set(state.remoteId, { read, mergeBase: state.baseSnapshot });
  }
  return kept;
}

/**
 * `state` as the version it holds where that was left while its copy followed, which no push merges: as good as not
 * stored yet for the move. Any other state as it is.
 */
function readAgain(state: BoundRemoteEvent): BoundRemoteEvent {
  const sent = itemWhenLeftOf(state) === null ? null : providedVersion(state);
  if (sent === null) return state;
  const {
    provided: _sent,
    awaitsMerge: _merge,
    itemWhenLeft: _item,
    waited: _waited,
    ...snapshot
  } = state.baseSnapshot;
  return { ...state, etag: sent.etag, baseSnapshot: { ...snapshot, fields: sent.fields } };
}

/**
 * Leaves the changes that wait for their push to the old copy's calendar, of the Event and of every day of it, trashed
 * days included, to pushes for the new one. One that is lost already is left to be told in the old copy's calendar.
 */
async function passOnWaitingChanges(move: Move, formerBindingId: string): Promise<Map<string, WaitingBoundEventPush>> {
  const { client, binding, successor } = move;
  const waiting = new Map<string, WaitingBoundEventPush>();
  for (const push of await listWaitingBoundEventPushes(client, binding.masterEventId, formerBindingId)) {
    const { eventItemId } = push;
    if (push.isCancelled) {
      const item = await getItemById(client, move.events.id, eventItemId);
      if (item !== null) move.lost.push(await pushedEvent(move, item, push));
      continue;
    }
    waiting.set(eventItemId, push);
    // Read before the record, which starts the fields anew for another binding.
    const detailFields = [...(await listDetailFields(client, eventItemId))];
    await recordBoundEventPushIntent(client, eventItemId, push.operation, successor.id, { detailFields });
    await enqueueCalendarBoundEventPush(client, eventItemId);
  }
  return waiting;
}

/** The Event as its waiting change is to reach the member's calendar. */
async function pushedEvent(
  { client, events, binding, spaceZone }: Move,
  item: ItemRow,
  push: WaitingBoundEventPush | undefined,
): Promise<PushedSpaceEvent> {
  const isMaster = item.id === binding.masterEventId;
  return {
    item,
    series: isMaster ? null : await getItemById(client, events.id, binding.masterEventId),
    privateDetails: binding.privateDetails,
    detailFields: await listDetailFields(client, item.id),
    spaceZone,
    restoresDay: push?.restoresDay ?? false,
    daysElsewhere: await listDaysElsewhere(client, binding.masterEventId),
  };
}

async function carryMaster(
  move: Move,
  master: ItemRow,
  { former, next }: { former: EventCopy; next: EventCopy },
  fields: RemoteEventFields,
): Promise<void> {
  const { client, events, binding, spaceZone } = move;
  const keptDays = new Set(exceptionsByDay(next.exceptions).keys());
  const paired = { fields, unseen: unseenOf(former.master) };
  await carryFields(move, master, next.master, paired, { exceptionDays: keptDays });
  const written = await getItemById(client, events.id, master.id);
  const before = localEventFields(master.properties, spaceZone, false);
  const after = written === null ? null : localEventFields(written.properties, spaceZone, false);
  if (before === null || after === null || !changesDays(after, { ...before })) return;
  await cancelGoneDays(client, events.id, binding, { source: move.successor, keptDays });
}

/**
 * The exceptions of both copies, by the day they stand for. One of the new copy that has no item in the space yet is left
 * to the sync, which creates it as the source's. `seriesBefore` is the space's series without what the move brought, and
 * `open` has the records of the old copy, which `known` is as it was stored. Answers the new copy's exceptions whose day it compared.
 */
async function carryExceptions(
  move: Move,
  seriesBefore: ItemRow,
  {
    former,
    next,
    known,
    window,
  }: { former: EventCopy; next: EventCopy; known: EventCopy; window: { start: string; end: string } },
  open: ReadonlyMap<string, SyncRecord>,
): Promise<BoundRemoteEvent[]> {
  const { client, events, binding } = move;
  const compared: BoundRemoteEvent[] = [];
  const ownSeries = providedOf(next.master, fieldsOf(former.master));
  const formerDays = exceptionsByDay(former.exceptions);
  const nextDays = exceptionsByDay(next.exceptions);
  for (const [day, state] of nextDays) {
    if (state.spaceTenantId !== binding.spaceId) continue;
    const item = await lockLiveItem(client, events, state.spaceEventId);
    const series = await getItemById(client, events.id, binding.masterEventId);
    if (item === null || series === null) {
      if (series !== null) await leaveTrashedDay(move, state, pairedFieldsOf(move, state, formerDays.get(day)), series);
      continue;
    }
    compared.push(state);
    const formerState = formerDays.get(day);
    const fields = pairedFieldsOf(move, state, formerState);
    // Nor does the space hold the item as an exception while it names no start.
    const isNew = formerState === undefined && item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY] == null;
    // What nobody had seen of the series was not seen of a day that followed it either.
    const unseen = unseenOf(formerState ?? former.master);
    if (fields === null || isNew) {
      await takeNewException(move, item, series, state, ownSeries);
      continue;
    }
    const known = formerState === undefined ? withSharedDetails(fields, seriesBefore) : fields;
    await carryFields(move, item, state, { fields: known, unseen }, { series, former: formerState });
  }
  const storedDays = exceptionsByDay(known.exceptions);
  for (const [day, state] of formerDays) {
    // The date that a run brought which stopped may not be known.
    const { date } = fieldsOf(storedDays.get(day) ?? state);
    const isRead = [day, date].every((each) => each >= window.start && each <= window.end);
    if (nextDays.has(day) || !isRead || state.spaceTenantId !== binding.spaceId) continue;
    await dropException(move, state, day, ownSeries, open.get(state.nonce));
  }
  return compared;
}

/** What an exception of the new copy is compared with: the day in the old one as it was at the pairing, `null` without it. */
function pairedFieldsOf(
  { resumedDays }: Move,
  state: BoundRemoteEvent,
  former: BoundRemoteEvent | undefined,
): RemoteEventFields | null {
  return (
    resumedDays.get(state.remoteId) ??
    pairedCopyOf(state)?.base ??
    (former === undefined ? null : settledFieldsOf(former))
  );
}

/** The fields of the new copy's version, those nobody has seen of it as in `base`: they are no change of the member's. */
function providedOf(state: BoundRemoteEvent, base: RemoteEventFields): RemoteEventFields {
  const fields = fieldsOf(state);
  return hiddenIn(state) ? withKnownFields(fields, base) : fields;
}

function hiddenIn({ baseSnapshot }: BoundRemoteEvent): true | undefined {
  return hasUnseenDetails({ baseSnapshot }) ? true : undefined;
}

/** An observer's exception brought neither its description nor its link: its item was made with those of the series. */
function withSharedDetails(base: RemoteEventFields, { properties }: ItemRow): RemoteEventFields {
  return { ...base, description: filledText(properties.description), url: filledText(properties.url) };
}

/** What the new copy's version of an item is compared with. */
interface PairedBase {
  fields: RemoteEventFields;
  /** The stored version in the old copy when nobody had seen its details, else `null`. */
  unseen: RemoteEventFields | null;
}

function unseenOf(state: BoundRemoteEvent): RemoteEventFields | null {
  return hasUnseenDetails(state) ? fieldsOf(state) : null;
}

/**
 * `known` with what nobody had seen in the old copy compared as when it is first seen (`comparedFields`). A value that a
 * sync of the new copy has brought into the space since the pairing has been seen.
 */
function firstSeenBase(
  known: RemoteEventFields,
  unseen: RemoteEventFields,
  version: Pick<RemoteEvent, "fields" | "detailsHidden">,
  held: Readonly<Record<string, unknown>>,
): RemoteEventFields {
  const base = baseFieldsOf(comparedFields({ fields: known, detailsHidden: true }, version, held, false));
  for (const key of [...DETAIL_FIELD_KEYS, "recurrenceRule"] as const) {
    if (known[key] !== unseen[key]) base[key] = known[key];
  }
  return base;
}

/**
 * Brings the member's changes of one item, those by which the provider's version in the new copy differs from `paired`,
 * into the space. While a change of the item waits, the two are merged as a push merges them: that push sends the item as
 * the space has it, so every field the space has another value of than `base` waits with it, also one a sync wrote. With
 * nothing waiting such a field keeps the space's value, but one of a day of `series` that has what this gives it.
 * `stored` is the state as it was read, when `state` has other fields than it, and `former` that of the day in the old
 * copy, which is compared as in a pass that settles it when none has.
 */
async function carryFields(
  move: Move,
  item: ItemRow,
  state: BoundRemoteEvent,
  paired: PairedBase,
  {
    marks = {},
    stored = state,
    series = null,
    former,
    exceptionDays,
  }: {
    exceptionDays?: ReadonlySet<string>;
    marks?: Record<string, unknown>;
    stored?: BoundRemoteEvent;
    series?: ItemRow | null;
    former?: BoundRemoteEvent | undefined;
  } = {},
): Promise<void> {
  const { base, provided, local, row } = await comparedCopy(move, item, state, paired);
  if (local === null) return;
  const version = { fields: provided, detailsHidden: hiddenIn(state) };
  const merge = move.waiting.has(item.id) ? mergeBoundEventFields({ ...base }, local, provided) : null;
  let patch: Record<string, unknown>;
  let isTold = merge !== null && merge.overwritten.length > 0;
  if (merge === null && series !== null) {
    const { privateDetails } = move.binding;
    const formerBase = former === undefined ? null : dayBaseOf(former);
    const written = await listPersonFields(move.client, item.id);
    const isSettled = former !== undefined && formerBase === null;
    // Of a day the source settled only what is not in the version compared with, as when the push of the change failed.
    const isChosen = (field: DayField) => !isSettled || !isSame(field, item.properties, base);
    const chosen = new Set([...written].filter(isChosen));
    const comparison =
      former === undefined || formerBase === null
        ? ({ kind: "unsettled", base: newDayBase([base], "series"), row: state, chosen } as const)
        : ({ kind: "unsettled", base: withBroughtOf(formerBase, dayBaseOf(state)), row: former, chosen } as const);
    const shown = { item: item.properties, series: series.properties, privateDetails };
    const taken = takenFields(version, comparison, shown);
    patch = exceptionPatch(version, item.properties, { privateDetails, taken, isNew: false });
  } else {
    const carried = merge === null ? withoutChangedHere(provided, base, local) : provided;
    const { privateDetails } = move.binding;
    // A series or a single Event: no pass settles it, so the next push writes over what the member changed there.
    isTold ||= merge === null && keepsOtherValue(provided, { taken: carried, local, privateDetails });
    patch = spacePatch({ row, binding: move.binding }, { ...version, fields: carried }, item.properties);
    if (item.id === move.binding.masterEventId) {
      const given = { sourceBindingId: move.successor.id, exceptionDays };
      patch = await withoutReturnedDays(move.client, move.events.id, item, patch, given);
    }
  }
  Object.assign(patch, marks);
  const taken = await writeUnlessRefused(move, item, patch, stored, base);
  if (taken === null) return;
  // The notice of the values the write replaced tells of them; the other one is for what the space keeps.
  if (isTold && (merge === null || taken.length === 0))
    move.overwritten.push(overwrittenIn(state, item, merge === null ? provided.name : merge.fields.name));
}

/**
 * The version `state` of the new copy (`provided`) and the item of the space (`local`, `null` for one no provider can
 * have) with what they are compared with (`base`), which `row` has in the place of the stored version.
 */
async function comparedCopy(move: Move, item: ItemRow, state: BoundRemoteEvent, paired: PairedBase) {
  // Another provider may name the end of an event the first one has without, and give a timed one no zone of its own.
  const known = withoutDerivedEnd(paired.fields, fieldsOf(state));
  const provided = withoutDerivedEnd(providedOf(state, known), known);
  const version = { fields: provided, detailsHidden: hiddenIn(state) };
  const base = paired.unseen === null ? known : firstSeenBase(known, paired.unseen, version, item.properties);
  if (provided.timeFrom !== null && provided.timeZone === null) provided.timeZone = base.timeZone;
  const row = { ...state, baseSnapshot: { ...state.baseSnapshot, fields: base } };
  const local = boundEventFields(await pushedEvent(move, item, move.waiting.get(item.id)), row);
  return { base, provided, local, row };
}

/** `provided` with the value of `base` in every field that the space has another value of. */
function withoutChangedHere(
  provided: RemoteEventFields,
  base: RemoteEventFields,
  local: RemoteEventFields,
): RemoteEventFields {
  const carried = { ...provided };
  const changedHere = new Set(changedEventFields(base, local));
  // A push gives a timed Event without a zone the space's, which is no other value.
  const isZoneChanged = base.timeZone !== null && changedHere.has("timeZone");
  if (isZoneChanged || SCHEDULE_GROUP_KEYS.some((key) => changedHere.has(key))) {
    const { date, endDate, timeFrom, timeTo, timeZone } = base;
    Object.assign(carried, { date, endDate, timeFrom, timeTo, timeZone });
    if (provided.timeFrom !== timeFrom && carried.exceptionDates !== null) {
      carried.exceptionDates = exclusionsAt(carried.exceptionDates, provided.timeFrom, timeFrom, provided.timeZone);
    }
  }
  if (changedHere.has("recurrenceRule") && provided.recurrenceRule !== base.recurrenceRule) {
    // The days another rule leaves out are none of the space's.
    carried.recurrenceRule = base.recurrenceRule;
    carried.exceptionDates = base.exceptionDates;
  }
  if (changedHere.has("name")) carried.name = base.name;
  if (changedHere.has("place")) carried.place = base.place;
  if (changedHere.has("description")) carried.description = base.description;
  if (changedHere.has("url")) carried.url = base.url;
  return carried;
}

/**
 * Makes `item`, the occurrence item the space holds for the day, the exception only the new copy has, as a pass makes it
 * the source's: with what the member changed from their own series, `ownSeries`, or, while a change of the day waits,
 * merged with that.
 */
async function takeNewException(
  move: Move,
  item: ItemRow,
  series: ItemRow,
  state: BoundRemoteEvent,
  ownSeries: RemoteEventFields,
): Promise<void> {
  const { privateDetails } = move.binding;
  const { recurrenceId } = fieldsOf(state);
  const ownDay = recurrenceId === null ? null : ownSeriesFieldsOn(ownSeries, recurrenceId);
  const known = dayBaseOf(state);
  const base = known === null ? newDayBase([ownDay ?? ownSeries]) : withGiven(known, ownDay);
  const fields = inOwnZone(fieldsOf(state), base, series.properties);
  const version = { fields, detailsHidden: hiddenIn(state) };
  const shown = { item: item.properties, series: series.properties, privateDetails };
  const chosen = known === null ? NOTHING_CHOSEN : await listPersonFields(move.client, item.id);
  const mergeBase = mergeBaseOfDay(version, base, state, { ...shown, chosen });
  const isFollowing = chosen.size === 0 && hasOnlySeriesContent(item.properties, series.properties, privateDetails);
  if (!move.waiting.has(item.id) || isFollowing) {
    const comparison =
      known === null ? ({ kind: "new", base } as const) : ({ kind: "unsettled", base, row: state, chosen } as const);
    const taken = takenFields(version, comparison, shown);
    const patch = exceptionPatch(version, item.properties, { privateDetails, taken, isNew: known === null });
    await writeUnlessRefused(move, item, patch, state, mergeBase);
    return;
  }
  const marks = exceptionMarks(recurrenceId, item.properties);
  const zoned = { ...state, baseSnapshot: { ...state.baseSnapshot, fields } };
  await carryFields(move, item, zoned, { fields: mergeBase, unseen: null }, { marks, stored: state });
}

/**
 * The member set the day of an exception back or took it off with the move: its item gives back what it has of it
 * (`givenBackFields`), or is `cancelled` when the new copy's series or the space's does not have the day. A change of it
 * that waits is lost, and the item goes back to the series whole. The record says so on the binding that ended, whose
 * state goes with it; `record` is an open one of an earlier run, which can owe a notification too.
 */
async function dropException(
  move: Move,
  state: BoundRemoteEvent,
  day: string,
  provided: RemoteEventFields,
  record: SyncRecord | undefined,
): Promise<void> {
  const { client, events, binding } = move;
  const start = fieldsOf(state).recurrenceId;
  const item = await lockLiveItem(client, events, state.spaceEventId);
  const series = await getItemById(client, events.id, binding.masterEventId);
  if (start === null || item === null || series === null) return;
  const base = dayBaseOf(state);
  const isMarked = item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY] != null;
  // A pass has set it back already, or the item never took anything of it.
  if (!isMarked && base === null) return;
  const push = move.waiting.get(item.id);
  const hasDay =
    (await hasOccurrenceAt(client, { ...provided }, start)) &&
    (await hasOccurrenceAt(client, series.properties, start));
  const { privateDetails } = binding;
  const shown = { item: item.properties, series: series.properties, privateDetails };
  const unsettled = base === null ? null : { base, chosen: await listPersonFields(client, item.id) };
  const givenBack = givenBackFields(lastFieldsOf(state), unsettled, shown);
  if (hasDay && push !== undefined && !isMarked) {
    // The change is of a plain day of the series, whose push goes on.
    const patch = setBackPatch({ item, series, day, givenBack }, privateDetails);
    await writeBoundItem(client, events.id, item.id, patch, binding.userId);
    return;
  }
  const lost = push === undefined ? null : await pushedEvent(move, item, push);
  if (lost !== null) move.lost.push(lost);
  await writeSyncRecord(client, {
    eventItemId: item.id,
    bindingId: move.formerBindingId,
    tag: syncTagOf(state),
    fingerprint: {},
    isGone: true,
    wasSource: true,
    isNoticeDue: record?.isNoticeDue === true || (lost !== null && isLossTold(lost, state)),
    replaced: record?.replaced ?? null,
  });
  if (hasDay) {
    await setBackToSeries(client, { item, series, day, givenBack: push === undefined ? givenBack : null }, binding);
    return;
  }
  await cancelItem(client, events.id, item.id, binding.userId);
  await deleteBoundEventPush(client, item.id);
}

/** What the move replaced in the item and has to tell, `null` for nothing. */
function replacedOfItem({ replaced }: Pick<Move, "replaced">, eventItemId: string): ReplacedValue[] | null {
  const values = replaced.filter((notice) => notice.eventItemId === eventItemId).flatMap((notice) => notice.values);
  return values.length === 0 ? null : values;
}

/**
 * Writes what the move brings to one item and answers what that replaced in it. `null` when it is left to the merge of the item's next push, compared with
 * `base`, as an Event rule refuses it: the item keeps its values. `state` is the version as it was read, which
 * `leaveVersionToMerge` has to find again.
 */
async function writeUnlessRefused(
  move: Move,
  item: ItemRow,
  patch: Record<string, unknown>,
  state: BoundRemoteEvent,
  base: RemoteEventFields,
): Promise<ReplacedNotice[] | null> {
  const { client, events, binding, unwritten, left, stored } = move;
  if (left.has(state.remoteId)) return null;
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  const series = typeof seriesId === "string" ? await getItemById(client, events.id, seriesId) : null;
  const brought = dayBaseOf(state)?.brought ?? null;
  const { replaced = [] } = await replacedIn(client, {
    item,
    patch,
    series: series?.properties ?? null,
    madeOn: base,
    brought,
  });
  try {
    await withSavepoint(client, () => writeBoundItem(client, events.id, item.id, patch, binding.userId));
    move.replaced.push(...replaced);
    return replaced;
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    logger.warn(
      { spaceId: binding.spaceId, spaceEventId: item.id, field: refusedField(error) },
      "Calendar sync skipped what a move between a member's calendars changed: an Event rule refused it",
    );
    unwritten.push({ ...leftVersion(state, base, true), read: stored.get(state.remoteId) ?? state });
    return null;
  }
}

/**
 * Settles a day that the member changed in the copy while it only followed the Event, now that the copy is the source.
 * What the provider has of it is compared with the day's base, what the member started from:
 *
 * - With no change of the item waiting for its push, or only one the series made, a field the member changed goes into the
 *   item while the space has not changed it (`takenFields`). The item becomes the provider's exception when it takes one,
 *   or when the provider sent a new version.
 * - A change that waits is left to its push, which merges it with the exception against the base.
 * - An exception the member set back leaves the item, but for what a sync brought there of it (`setBackNamedDay`). With a
 *   day they took off the item is cancelled (`cancelNamedDay`).
 * - A cancelled item stays cancelled, and a change of it that waited is lost, but for a restore, which is merged. A new
 *   version of the provider brings it back.
 * - The space gave up a day that has no live item: the exception is held back, unless the trash waits, whose push deletes
 *   it.
 *
 * The state stored afterwards has no base, so a day that the space sets back later is not taken again.
 */
async function settleNamedDay(
  client: PoolClient,
  day: NamedDay,
  isStoredAnew: BoundChangeOptions["isStoredAnew"],
): Promise<BoundSpaceOutcome> {
  const { events, change, source } = day;
  const { row, binding } = change.live;
  const { privateDetails, userId } = binding;
  const applied = { kind: "applied", spaceEventId: row.spaceEventId } as const;
  const item = await lockLiveItem(client, events, row.spaceEventId);
  const series = await getItemById(client, events.id, binding.masterEventId);
  const pending = await pendingPushTo(client, source, row.spaceEventId);
  // A change of the item that waits goes on; one whose push ended is asked again, and reads first.
  const readsFirst = pending?.isEnded === true ? ({ readsFirst: true } as const) : {};
  const resumed = pending === null ? {} : ({ resumePush: true, ...readsFirst } as const);
  if (change.kind === "cancel") {
    if (item === null || series === null) return applied;
    if (!change.isReset) return cancelNamedDay(client, day, { item, series, pending });
    await setBackNamedDay(client, day, item, series);
    return { ...applied, ...resumed };
  }
  const isGivenUp = item === null && pending?.operation !== "delete";
  if (series === null || series.deletedAt !== null || isGivenUp) {
    return { kind: "applied", spaceEventId: null, heldBack: true };
  }
  if (isStoredAnew !== undefined && (await isStoredAnew())) return { kind: "storedAnew" };
  const { event } = change;
  const shown = await dayWithChoices(client, events.id, row.spaceEventId, { series, privateDetails });
  const mergeBase = mergeBaseOfDay(event, day.base, row, shown);
  const merged = { ...applied, resumePush: true, mergeBase, ...readsFirst } as const;
  if (item === null || shown === null) return merged;
  const { chosen } = shown;
  const isNew = isNewVersion(event, row);
  const isCancelled = item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  const isFollowing = chosen.size === 0 && hasOnlySeriesContent(item.properties, series.properties, privateDetails);
  if (isCancelled && !isNew && pending?.restoresDay !== true) {
    await endWaitingChange(client, item, { series, source, privateDetails });
    return applied;
  }
  if (pending !== null && (isCancelled || !isFollowing)) {
    const marks = exceptionMarks(event.fields.recurrenceId, item.properties);
    await writeBoundItem(client, events.id, item.id, marks, userId);
    return merged;
  }
  const taken = takenFields(event, { kind: "unsettled", base: day.base, row, chosen }, shown);
  const fields = inOwnZone(event.fields, day.base, series.properties);
  const patch = exceptionPatch({ ...event, fields }, item.properties, { privateDetails, taken, isNew });
  const madeOn = providedVersion(row)?.fields ?? lastFieldsOf(row);
  const brought = day.base.brought;
  const told = await replacedIn(client, { item, patch, series: series.properties, madeOn, brought });
  await writeBoundItem(client, events.id, item.id, patch, userId);
  return { ...applied, ...told, ...resumed };
}

/** Whether a cancelled occurrence item has, but for being cancelled, only what its series gives the day. */
export function followsSeriesCancelled(item: ItemRow, series: ItemRow, privateDetails: boolean): boolean {
  const held = { ...item.properties, [EVENT_CANCELLED_PROPERTY_KEY]: null };
  return hasOnlySeriesContent(held, series.properties, privateDetails);
}

/**
 * The member set the day back to its series. What the item has from the exception, brought by a sync while the copy
 * followed or written by a pass that stopped, goes back to what the space's series gives the day (`givenBackFields`);
 * everything else stays, and a change of the item that waits goes on.
 */
async function setBackNamedDay(
  client: PoolClient,
  { events, change, base }: NamedDay,
  item: ItemRow,
  series: ItemRow,
): Promise<void> {
  const { row, binding } = change.live;
  const day = occurrenceDayOf(item.properties);
  if (day === null || item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) return;
  const { privateDetails, userId } = binding;
  const shown = { item: item.properties, series: series.properties, privateDetails };
  const chosen = await listPersonFields(client, item.id);
  const givenBack = givenBackFields(lastFieldsOf(row), { base, chosen }, shown);
  await writeBoundItem(
    client,
    events.id,
    item.id,
    setBackPatch({ item, series, day, givenBack }, privateDetails),
    userId,
  );
}

/**
 * The member took the day off, so it goes from the space too and a change of it that waited is lost. A restore that waits
 * brings the day back instead, as one of any day the series lacks.
 */
async function cancelNamedDay(
  client: PoolClient,
  { events, change, source }: NamedDay,
  { item, series, pending }: { item: ItemRow; series: ItemRow; pending: UnsentBoundEventPush | null },
): Promise<BoundSpaceOutcome> {
  const { row, binding } = change.live;
  const applied = { kind: "applied", spaceEventId: row.spaceEventId } as const;
  if (pending?.restoresDay === true) {
    return { ...applied, resumePush: true, ...(pending.isEnded ? { readsFirst: true as const } : {}) };
  }
  await cancelItem(client, events.id, row.spaceEventId, binding.userId);
  await endWaitingChange(client, item, { series, source, privateDetails: binding.privateDetails });
  return applied;
}

/**
 * Leaves a change of the item that waits, now that its day is cancelled, to its push, which tells the member that it is
 * lost. One that only the series made is none that anybody loses, and is not sent.
 */
async function endWaitingChange(
  client: PoolClient,
  item: ItemRow,
  { series, source, privateDetails }: { series: ItemRow; source: SpaceEventBinding; privateDetails: boolean },
): Promise<void> {
  if (followsSeriesCancelled(item, series, privateDetails)) {
    await deleteBoundEventPush(client, item.id);
  } else if ((await recordBoundEventPushCancelled(client, item.id, source.id)) !== null) {
    await enqueueCalendarBoundEventPush(client, item.id);
  }
}
