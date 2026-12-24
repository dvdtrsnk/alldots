// What a move of a bound event between the source member's own calendars brings along. The deletion of the source's copy
// makes the member's other copy the Event's source of truth (`applyMasterDeletion`), and in the same transaction of the
// space this module does what a push that meets a provider's change does: what the member changed on the way is written to
// the space, a change made here that waits for its push goes to the new calendar, and where both changed one field the
// provider's value wins. The three sides are the Event, the new copy, and what the new copy was paired with
// (`boundEventCopy.ts`). Without a record of the pairing, or once the old copy had another version than then, the two
// copies lived side by side: the space keeps its values, and only the waiting changes move on.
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
import type { RemoteEventFields } from "./adapter.js";
import { copyIn, exceptionDayOf, fieldsOf, pairedCopyOf, versionOfCopy, type EventCopy } from "./boundEventCopy.js";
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
  type CopyMove,
} from "./boundEventSync.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { refusedField } from "./calendarSyncPass.js";
import { listBoundEventRemoteStates, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { changedEventFields, mergeBoundEventFields } from "./eventMerge.js";
import { localEventFields, SCHEDULE_GROUP_KEYS } from "./remoteEventPatch.js";

/** What the member is told of a move, once the space's transaction is committed. */
interface MovedChanges {
  lost: PushedSpaceEvent[];
  overwritten: OverwrittenChange[];
}

interface Move extends MovedChanges {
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
 * Carries over what a move of the source brings. The caller holds the bindings of both copies, so no sync of the new one
 * stores a change it applied as an observer's meanwhile. The member's states of the two copies are read in a transaction
 * of their own tenant that waits for no lock. Nothing is carried when the Event is in the trash, whose waiting push ends
 * its bindings, or when the new copy has another UID, for that is another event.
 */
export async function carryOverMove(
  pool: Pool,
  client: PoolClient,
  { events, binding, source, successor }: CopyMove,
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
  };
  const { lost, overwritten } = move;
  const master = await lockLiveItem(client, events, eventId);
  if (master === null) return { lost, overwritten };
  const { former, next } = await inPersonalTenantOf(pool, userId, async (member) => {
    const calendars = [source.calendarItemId, successor.calendarItemId];
    const states = await listBoundEventRemoteStates(member, calendars);
    return {
      former: copyIn(states, { calendarItemId: source.calendarItemId, spaceId, eventId }),
      next: copyIn(states, { calendarItemId: successor.calendarItemId, spaceId, eventId }),
    };
  });
  const { icalUid } = master.properties;
  if (next === null || typeof icalUid !== "string" || next.master.baseSnapshot.icalUid !== icalUid) {
    return { lost, overwritten };
  }
  move.waiting = await passOnWaitingChanges(move, source.id);
  const paired = pairedCopyOf(next.master)?.source ?? null;
  if (former === null || paired === null) return { lost, overwritten };
  if (paired.calendarItemId !== source.calendarItemId || paired.version !== versionOfCopy(former)) {
    return { lost, overwritten };
  }
  await carryMaster(move, master, former, next);
  await carryExceptions(move, former, next, paired.window);
  return { lost, overwritten };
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

async function carryMaster(move: Move, master: ItemRow, former: EventCopy, next: EventCopy): Promise<void> {
  const { client, events, binding, spaceZone } = move;
  await carryFields(move, master, next.master, pairedCopyOf(next.master)?.base ?? fieldsOf(former.master));
  const written = await getItemById(client, events.id, master.id);
  const before = localEventFields(master.properties, spaceZone, false);
  const after = written === null ? null : localEventFields(written.properties, spaceZone, false);
  if (before === null || after === null || !changesDays(after, { ...before })) return;
  const keptDays = new Set(daysOf(next.exceptions).keys());
  await cancelGoneDays(client, events.id, binding, { source: move.successor, keptDays });
}

function daysOf(exceptions: readonly BoundRemoteEvent[]): Map<string, BoundRemoteEvent> {
  const days = new Map<string, BoundRemoteEvent>();
  for (const state of exceptions) {
    const day = exceptionDayOf(state);
    if (day !== null) days.set(day, state);
  }
  return days;
}

/**
 * The exceptions of both copies, by the day they stand for. One of the new copy that has no item in the space yet is left
 * to the sync, which creates it as the source's.
 */
async function carryExceptions(
  move: Move,
  former: EventCopy,
  next: EventCopy,
  window: { start: string; end: string },
): Promise<void> {
  const { client, events, binding } = move;
  const formerDays = daysOf(former.exceptions);
  const nextDays = daysOf(next.exceptions);
  for (const [day, state] of nextDays) {
    if (state.spaceTenantId !== binding.spaceId) continue;
    const item = await lockLiveItem(client, events, state.spaceEventId);
    const series = await getItemById(client, events.id, binding.masterEventId);
    if (item === null || series === null) continue;
    const formerState = formerDays.get(day);
    const base = pairedCopyOf(state)?.base ?? (formerState === undefined ? null : fieldsOf(formerState));
    if (base === null) await takeNewException(move, item, series, { state, day });
    else await carryFields(move, item, state, formerState === undefined ? withSharedDetails(base, series) : base);
  }
  for (const [day, state] of formerDays) {
    const { date } = fieldsOf(state);
    const isRead = [day, date].every((each) => each >= window.start && each <= window.end);
    if (nextDays.has(day) || !isRead || state.spaceTenantId !== binding.spaceId) continue;
    await dropException(move, state, day, fieldsOf(next.master));
  }
}

/** An observer's exception brought neither its description nor its link: its item has those of the series. */
function withSharedDetails(base: RemoteEventFields, { properties }: ItemRow): RemoteEventFields {
  const textOf = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
  return { ...base, description: textOf(properties.description), url: textOf(properties.url) };
}

/**
 * Brings the member's changes of one item, those by which the provider's version in the new copy differs from `base`,
 * into the space. While a change of the item waits, the two are merged as a push merges them. Otherwise a field the space
 * has another value of than `base` keeps it: that value came by another way than a change that waits for its push.
 */
async function carryFields(
  move: Move,
  item: ItemRow,
  state: BoundRemoteEvent,
  base: RemoteEventFields,
  marks: Record<string, unknown> = {},
): Promise<void> {
  const provided = fieldsOf(state);
  // Another provider may give a timed event no zone of its own.
  if (provided.timeZone === null) provided.timeZone = base.timeZone;
  const push = move.waiting.get(item.id);
  const row = { ...state, baseSnapshot: { ...state.baseSnapshot, fields: base } };
  const local = boundEventFields(await pushedEvent(move, item, push), row);
  if (local === null) return;
  const merge = push === undefined ? null : mergeBoundEventFields({ ...base }, local, provided);
  const carried = merge === null ? withoutChangedHere(provided, base, local) : provided;
  const patch = { ...spacePatch({ row, binding: move.binding }, carried, item.properties), ...marks };
  if (!(await writeUnlessRefused(move, item, patch))) return;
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
 * the source's: with its content, or, while a change of the day waits, merged with that against what the series gives.
 */
async function takeNewException(
  move: Move,
  item: ItemRow,
  series: ItemRow,
  { state, day }: { state: BoundRemoteEvent; day: string },
): Promise<void> {
  const { privateDetails } = move.binding;
  const fields = inSeriesZone(fieldsOf(state), series.properties);
  if (!move.waiting.has(item.id) || hasOnlySeriesContent(item.properties, series.properties, privateDetails)) {
    await writeUnlessRefused(move, item, exceptionPatch(fields, item.properties, privateDetails));
    return;
  }
  const marks: Record<string, unknown> = { [EVENT_RECURRENCE_ID_PROPERTY_KEY]: fields.recurrenceId };
  for (const key of CLEARED_BY_EXCEPTION_KEYS) marks[key] = null;
  dropHeld(marks, item.properties);
  const base = seriesFieldsOn(day, series.properties, fields, { privateDetails, floating: false });
  await carryFields(move, item, { ...state, baseSnapshot: { ...state.baseSnapshot, fields } }, base, marks);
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
 * Writes what the move brings to one item. `false` when an Event rule refuses it: the item keeps its values and its
 * waiting change, which would overwrite the provider's version, is dropped, while the move goes on.
 */
async function writeUnlessRefused(
  { client, events, binding }: Move,
  item: ItemRow,
  patch: Record<string, unknown>,
): Promise<boolean> {
  try {
    await withSavepoint(client, () => writeBoundItem(client, events.id, item.id, patch, binding.userId));
    return true;
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    logger.warn(
      { spaceId: binding.spaceId, spaceEventId: item.id, field: refusedField(error) },
      "Calendar sync skipped what a move between a member's calendars changed: an Event rule refused it",
    );
    await deleteBoundEventPush(client, item.id);
    return false;
  }
}
