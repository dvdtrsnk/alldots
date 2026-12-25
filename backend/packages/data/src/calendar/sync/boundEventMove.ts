// What a move of a bound event between the source member's own calendars brings along. The deletion of the source's copy
// makes the member's other copy the Event's source of truth (`applyMasterDeletion`), and in the same transaction of the
// space this module does what a push that meets a provider's change does: what the member changed on the way is written to
// the space, a change made here that waits for its push goes to the new calendar, and where both changed one field the
// provider's value wins. The three sides are the Event, the new copy, and what the new copy was paired with
// (`boundEventCopy.ts`). Without a record of the pairing, or once the old copy had another version than then, the two
// copies lived side by side: the space keeps its values, and only the waiting changes move on.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { withSavepoint } from "../../db/pool.js";
import { ValidationError } from "../../errors.js";
import { getSystemTimezone } from "../../systemSettings.js";
import { getItemById } from "../../chokePoint/itemsStore.js";
import { inPersonalTenantOf } from "../../tenancy/userTenants.js";
import type { ItemRow } from "../../types.js";
import { logger } from "../logger.js";
import { changesDays, hasOccurrenceAt } from "../occurrenceReset.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY, startsAt } from "../syncedEventFields.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { copyIn, exceptionsByDay, fieldsOf, pairedCopyOf, versionOfCopy, type EventCopy } from "./boundEventCopy.js";
import {
  boundEventFields,
  overwrittenVersionOf,
  type OverwrittenChange,
  type PushedSpaceEvent,
} from "./boundEventOverwritten.js";
import {
  deleteBoundEventPush,
  listWaitingBoundEventPushes,
  recordBoundEventPushIntent,
  type WaitingBoundEventPush,
} from "./boundEventPushStore.js";
import {
  applyBoundChangeInSpace,
  cancelGoneDays,
  cancelItem,
  CLEARED_BY_EXCEPTION_KEYS,
  dropHeld,
  exceptionPatch,
  hasOnlySeriesContent,
  inSeriesZone,
  lockLiveItem,
  seriesFieldsOn,
  setBackToSeries,
  spacePatch,
  writeBoundItem,
  type BoundBinding,
  type BoundChange,
  type BoundChangeOptions,
  type BoundSpaceOutcome,
  type CopyMove,
} from "./boundEventSync.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { refusedField } from "./calendarSyncPass.js";
import { leaveVersionToMerge, listBoundEventRemoteStates, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { changedEventFields, mergeBoundEventFields } from "./eventMerge.js";
import {
  baseFieldsOf,
  comparedFields,
  DETAIL_FIELD_KEYS,
  hasUnseenDetails,
  localEventFields,
  SCHEDULE_GROUP_KEYS,
  withKnownFields,
  withoutDerivedEnd,
} from "./remoteEventPatch.js";

/** What is left to tell in the member's tenant after a move, once the space's transaction is committed. */
interface MovedChanges {
  lost: PushedSpaceEvent[];
  overwritten: OverwrittenChange[];
}

/** A version of the new copy that is left to a merge: as it was read, and the snapshot that is stored for that. */
interface LeftVersion {
  read: BoundRemoteEvent;
  mergeBase: Record<string, unknown>;
}
type LeftVersions = ReadonlyMap<string, LeftVersion>;

/** An Event rule refused what these versions of the new copy bring, so the move was rolled back. */
class RefusedVersionsError extends Error {
  constructor(readonly versions: readonly LeftVersion[]) {
    super("An Event rule refused what a move between a member's calendars changed");
  }
}

interface Move extends MovedChanges {
  /** The versions of the new copy with values an Event rule refused, which are not left to a merge yet. */
  refused: LeftVersion[];
  /** Those that are, by remote id: the move writes nothing of them. */
  left: LeftVersions;
  client: PoolClient;
  events: CopyMove["events"];
  /** The new source as the sync writes for it. */
  binding: BoundBinding;
  successor: CopyMove["successor"];
  spaceZone: string;
  /** The changes that waited for their push to the old copy's calendar, by Event. */
  waiting: ReadonlyMap<string, WaitingBoundEventPush>;
}

/**
 * `applyBoundChangeInSpace` for a change that may move the Event's source to the member's other copy, which then brings
 * what changed meanwhile. The versions of that copy with values an Event rule refuses are left to a merge in the
 * member's tenant first, each in a transaction of its own, and the move is made again without them: once the source has
 * moved, no push sends the space's values over them, wherever the run stops. Call it with no transaction open.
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
        carryMove: (client, move) => carryOverMove(pool, client, move, left),
      });
    } catch (error) {
      if (!(error instanceof RefusedVersionsError)) throw error;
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
 * of their own tenant that waits for no lock. Nothing is carried when the Event is in the trash, whose waiting push ends
 * its bindings, or when the new copy has neither the UID of the Event nor that of the deleted copy, for that is another
 * event.
 */
async function carryOverMove(
  pool: Pool,
  client: PoolClient,
  { events, binding, source, successor }: CopyMove,
  leftVersions: LeftVersions,
): Promise<MovedChanges> {
  const { spaceId, masterEventId: eventId, userId } = binding;
  const move: Move = {
    client,
    events,
    binding: { ...binding, bindingId: successor.id, privateDetails: successor.privateDetails },
    successor,
    spaceZone: await getSystemTimezone(client),
    waiting: new Map(),
    lost: [],
    overwritten: [],
    refused: [],
    left: new Map(),
  };
  const { lost, overwritten, refused } = move;
  const moved = { lost, overwritten };
  const master = await lockLiveItem(client, events, eventId);
  if (master === null) return moved;
  const calendars = [source.calendarItemId, successor.calendarItemId];
  const stored = await inPersonalTenantOf(pool, userId, (member) => listBoundEventRemoteStates(member, calendars));
  const left = stillLeft(stored, leftVersions, successor.calendarItemId);
  move.left = left;
  const states = stored.map((state) =>
    state.calendarItemId === successor.calendarItemId ? (left.get(state.remoteId)?.read ?? state) : state,
  );
  const former = copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId });
  const next = copyIn(states, { calendarItemId: successor.calendarItemId, spaceId, eventId });
  const nextUid = next?.master.baseSnapshot.icalUid;
  const isSame = nextUid === master.properties.icalUid || nextUid === former?.master.baseSnapshot.icalUid;
  if (next === null || typeof nextUid !== "string" || !isSame) return moved;
  move.waiting = await passOnWaitingChanges(move, source.id);
  const pairedCopy = pairedCopyOf(next.master);
  const paired = pairedCopy?.source;
  if (former === null || pairedCopy === null || paired == null) return moved;
  if (paired.calendarItemId !== source.calendarItemId || paired.version !== versionOfCopy(former)) {
    return moved;
  }
  await carryMaster(move, master, { former, next }, pairedCopy.base);
  await carryExceptions(move, master, { former, next, window: paired.window });
  if (refused.length > 0) throw new RefusedVersionsError(refused);
  return moved;
}

/** Those of `left` that no newer version of the event has replaced in the calendar. */
function stillLeft(states: readonly BoundRemoteEvent[], left: LeftVersions, calendarItemId: string): LeftVersions {
  const kept = new Map<string, LeftVersion>();
  for (const state of states) {
    const version = state.calendarItemId === calendarItemId ? left.get(state.remoteId) : undefined;
    if (version === undefined || state.etag !== null) continue;
    if (isDeepStrictEqual(state.baseSnapshot, version.mergeBase)) kept.set(state.remoteId, version);
  }
  return kept;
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
    await recordBoundEventPushIntent(client, eventItemId, push.operation, successor.id);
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
    spaceZone,
    restoresDay: push?.restoresDay ?? false,
  };
}

async function carryMaster(
  move: Move,
  master: ItemRow,
  { former, next }: { former: EventCopy; next: EventCopy },
  fields: RemoteEventFields,
): Promise<void> {
  const { client, events, binding, spaceZone } = move;
  await carryFields(move, master, next.master, { fields, unseen: unseenOf(former.master) });
  const written = await getItemById(client, events.id, master.id);
  const before = localEventFields(master.properties, spaceZone, false);
  const after = written === null ? null : localEventFields(written.properties, spaceZone, false);
  if (before === null || after === null || !changesDays(after, { ...before })) return;
  const keptDays = new Set(exceptionsByDay(next.exceptions).keys());
  await cancelGoneDays(client, events.id, binding, { source: move.successor, keptDays });
}

/**
 * The exceptions of both copies, by the day they stand for. One of the new copy that has no item in the space yet is left
 * to the sync, which creates it as the source's. `seriesBefore` is the space's series without what the move brought.
 */
async function carryExceptions(
  move: Move,
  seriesBefore: ItemRow,
  { former, next, window }: { former: EventCopy; next: EventCopy; window: { start: string; end: string } },
): Promise<void> {
  const { client, events, binding } = move;
  const formerDays = exceptionsByDay(former.exceptions);
  const nextDays = exceptionsByDay(next.exceptions);
  for (const [day, state] of nextDays) {
    if (state.spaceTenantId !== binding.spaceId) continue;
    const item = await lockLiveItem(client, events, state.spaceEventId);
    const series = await getItemById(client, events.id, binding.masterEventId);
    if (item === null || series === null) continue;
    const formerState = formerDays.get(day);
    const fields = pairedCopyOf(state)?.base ?? (formerState === undefined ? null : fieldsOf(formerState));
    // Nor does the space hold the item as an exception while it names no start.
    const isNew = formerState === undefined && item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY] == null;
    // What nobody had seen of the series was not seen of a day that followed it either.
    const unseen = unseenOf(formerState ?? former.master);
    if (fields === null || isNew) {
      await takeNewException(move, item, series, { state, day, base: fields === null ? null : { fields, unseen } });
      continue;
    }
    const compared = formerState === undefined ? withSharedDetails(fields, seriesBefore) : fields;
    await carryFields(move, item, state, { fields: compared, unseen });
  }
  const series = providedOf(next.master, fieldsOf(former.master));
  for (const [day, state] of formerDays) {
    const { date } = fieldsOf(state);
    const isRead = [day, date].every((each) => each >= window.start && each <= window.end);
    if (nextDays.has(day) || !isRead || state.spaceTenantId !== binding.spaceId) continue;
    await dropException(move, state, day, series);
  }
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
  const textOf = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
  return { ...base, description: textOf(properties.description), url: textOf(properties.url) };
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
 * nothing waiting such a field keeps the space's value. `stored` is the state as it was read, when `state` has other
 * fields than it.
 */
async function carryFields(
  move: Move,
  item: ItemRow,
  state: BoundRemoteEvent,
  paired: PairedBase,
  { marks = {}, stored = state }: { marks?: Record<string, unknown>; stored?: BoundRemoteEvent } = {},
): Promise<void> {
  // Another provider may name the end of an event the first one has without, and give a timed one no zone of its own.
  const known = withoutDerivedEnd(paired.fields, fieldsOf(state));
  const provided = withoutDerivedEnd(providedOf(state, known), known);
  const version = { fields: provided, detailsHidden: hiddenIn(state) };
  const base = paired.unseen === null ? known : firstSeenBase(known, paired.unseen, version, item.properties);
  if (provided.timeFrom !== null && provided.timeZone === null) provided.timeZone = base.timeZone;
  const push = move.waiting.get(item.id);
  const row = { ...state, baseSnapshot: { ...state.baseSnapshot, fields: base } };
  const local = boundEventFields(await pushedEvent(move, item, push), row);
  if (local === null) return;
  const merge = push === undefined ? null : mergeBoundEventFields({ ...base }, local, provided);
  const carried = merge === null ? withoutChangedHere(provided, base, local) : provided;
  const taken = { ...version, fields: carried };
  const patch = { ...spacePatch({ row, binding: move.binding }, taken, item.properties), ...marks };
  if (!(await writeUnlessRefused(move, item, patch, stored, base))) return;
  if (merge !== null && merge.overwritten.length > 0) {
    move.overwritten.push({
      calendarItemId: state.calendarItemId,
      eventItemId: item.id,
      name: merge.fields.name,
      version: overwrittenVersionOf(state),
    });
  }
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
      carried.exceptionDates = startsAt(carried.exceptionDates, timeFrom);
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
 * the source's: with its content, or, while a change of the day waits, merged with that against `recorded`, else against
 * what the series gives.
 */
async function takeNewException(
  move: Move,
  item: ItemRow,
  series: ItemRow,
  { state, day, base: recorded }: { state: BoundRemoteEvent; day: string; base: PairedBase | null },
): Promise<void> {
  const { privateDetails } = move.binding;
  const fields = inSeriesZone(fieldsOf(state), series.properties);
  const base =
    recorded === null
      ? seriesFieldsOn(day, series.properties, fields, { privateDetails, floating: false })
      : inSeriesZone(recorded.fields, series.properties);
  if (!move.waiting.has(item.id) || hasOnlySeriesContent(item.properties, series.properties, privateDetails)) {
    const patch = exceptionPatch({ fields, detailsHidden: hiddenIn(state) }, item.properties, privateDetails);
    await writeUnlessRefused(move, item, patch, state, base);
    return;
  }
  const marks: Record<string, unknown> = { [EVENT_RECURRENCE_ID_PROPERTY_KEY]: fields.recurrenceId };
  for (const key of CLEARED_BY_EXCEPTION_KEYS) marks[key] = null;
  dropHeld(marks, item.properties);
  const paired = { fields: base, unseen: recorded?.unseen ?? null };
  const zoned = { ...state, baseSnapshot: { ...state.baseSnapshot, fields } };
  await carryFields(move, item, zoned, paired, { marks, stored: state });
}

/**
 * The member set the day of an exception back or took it off with the move: its item goes back to the series, or is
 * `cancelled` when the new copy's series or the space's does not have the day. A change of it that waits is lost.
 */
async function dropException(
  move: Move,
  state: BoundRemoteEvent,
  day: string,
  provided: RemoteEventFields,
): Promise<void> {
  const { client, events, binding } = move;
  const start = fieldsOf(state).recurrenceId;
  const item = await lockLiveItem(client, events, state.spaceEventId);
  const series = await getItemById(client, events.id, binding.masterEventId);
  if (start === null || item === null || series === null) return;
  // A pass has set it back already.
  if (item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY] == null) return;
  const push = move.waiting.get(item.id);
  if (push !== undefined) move.lost.push(await pushedEvent(move, item, push));
  if (
    (await hasOccurrenceAt(client, { ...provided }, start)) &&
    (await hasOccurrenceAt(client, series.properties, start))
  ) {
    await setBackToSeries(client, item, series, day, binding);
    return;
  }
  await cancelItem(client, events.id, item.id, binding.userId);
  await deleteBoundEventPush(client, item.id);
}

/**
 * Writes what the move brings to one item. `false` when it is left to the merge of the item's next push, compared with
 * `base`, as an Event rule refuses it: the item keeps its values. `state` is the version as it was read, which
 * `leaveVersionToMerge` has to find again.
 */
async function writeUnlessRefused(
  { client, events, binding, refused, left }: Move,
  item: ItemRow,
  patch: Record<string, unknown>,
  state: BoundRemoteEvent,
  base: RemoteEventFields,
): Promise<boolean> {
  if (left.has(state.remoteId)) return false;
  try {
    await withSavepoint(client, () => writeBoundItem(client, events.id, item.id, patch, binding.userId));
    return true;
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    logger.warn(
      { spaceId: binding.spaceId, spaceEventId: item.id, field: refusedField(error) },
      "Calendar sync skipped what a move between a member's calendars changed: an Event rule refused it",
    );
    refused.push({ read: state, mergeBase: { ...state.baseSnapshot, fields: { ...base } } });
    return false;
  }
}
