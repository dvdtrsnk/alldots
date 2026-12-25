// The calendar sync of an Event bound to a space (`calendarBinding.ts`, `boundEventPairing.ts`): which of a member's
// bound remote states still have an active binding, what a provider's change, new exception or deletion does to the
// space Event as the binding's member, and how a lost account or calendar ends its bindings. A binding applies content
// only as the `sourceOfTruth` of an owner or editor, or as their `observer` in a calendar that accepts writes when the
// copy has the space Event's own UID. A read-only copy may be the space's own feed, which is late and in UTC, and a
// merged copy with another UID is another event. Every other binding, an `attendee` one and a viewer's included, stores
// its state and writes nothing. A provider's change never writes over a member's change that waits for its push to the
// Event's source of truth: the push brings both sides together. The space side runs in the space's scope, one
// transaction per change; the member's tenant side (the stored snapshot) is the apply's own transaction.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { runItemUpdatePreLockHooks } from "../../chokePoint/hooks.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { createItemReportingReplay, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../../chokePoint/relationsStore.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { getTenantUserId } from "../../auth/usersStore.js";
import { retryingTransientConflicts, withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../../systemSettings.js";
import type { DatabaseRow, ItemRow } from "../../types.js";
import { getActiveSpaceMembership, getCalendarWriteThrough } from "../../tenancy/membershipsStore.js";
import { copyItemMemberValues, lockMembersWithValues } from "../../personalValues/memberPropertyValuesStore.js";
import {
  endAllEventBindings,
  endMemberBindings,
  endSpaceEventBindingsById,
  getSourceOfTruthBinding,
  getSpaceEventBindingById,
  listActiveMemberBindings,
  lockActiveEventBindings,
  lockSourceRows,
  memberBindingKey,
  moveSourceToOwnCopy,
  type BindingRole,
  type MemberBindingKey,
  type SpaceEventBinding,
} from "../calendarBindingStore.js";
import { copiedEndDate } from "../duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "../eventRecurrenceRule.js";
import { changesDays, hasOccurrenceAt, isDayGone, isPastEvent, resetPatch } from "../occurrenceReset.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import { TIMELINE_VISIBILITY_KEY } from "../timelineVisibilityKeys.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import {
  deleteBoundEventPush,
  getPendingBoundEventPush,
  isBoundEventPushSent,
  recordBoundEventPushCancelled,
  recordBoundEventPushIntent,
  restartBoundSeriesDayAttempts,
  type PendingBoundEventPush,
} from "./boundEventPushStore.js";
import type { OverwrittenChange, PushedSpaceEvent } from "./boundEventOverwritten.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { findOccurrenceItemId, trashedOccurrenceIds } from "./boundEventOccurrences.js";
import { withMergedExceptionDates } from "./eventMerge.js";
import { deleteBoundEventRemoteStatesOfCalendars, type BoundRemoteEvent } from "./calendarSyncStore.js";
import {
  DETAIL_FIELD_KEYS,
  awaitsMerge,
  boundProviderChanges,
  comparedFields,
  createProperties,
  dayBaseOf,
  filledText,
  inSeriesZone,
  isHeldBack,
  REMOTE_EVENT_FIELD_KEYS,
  seriesFieldsOn,
  snapshotFields,
} from "./remoteEventPatch.js";

/** What the sync of a bound Event needs of its binding: the space, the member, its role and what the member shares. */
export interface BoundBinding {
  bindingId: string;
  role: BindingRole;
  spaceId: string;
  userId: string;
  privateDetails: boolean;
  /** The space Event the binding is of: the series master, which is the Event itself for a single one. */
  masterEventId: string;
  /** The UID of the member's copy, the series master's for an exception; an `observer` without one writes nothing. */
  masterUid?: string | null;
}

/** A bound remote state whose binding is active and the member's own. */
export interface LiveBoundEvent {
  row: BoundRemoteEvent;
  binding: BoundBinding;
}

/** The remote id of the series a bound exception belongs to; `null` for a series master or a single Event. */
export function seriesRemoteIdOf(row: Pick<BoundRemoteEvent, "baseSnapshot">): string | null {
  const value = row.baseSnapshot.seriesRemoteId;
  return typeof value === "string" ? value : null;
}

/** The original start of a bound exception in its series' zone; `null` for a series master or a single Event. */
function recurrenceIdOf(row: Pick<BoundRemoteEvent, "baseSnapshot">): string | null {
  return filledText(snapshotFields(row.baseSnapshot).recurrenceId);
}

/**
 * Splits the bound remote states of a member's calendars by their binding: `live` ones have an active binding of the
 * tenant's user for their space Event and their calendar, `ended` ones have none, or are an exception whose series has
 * no state. The user is the tenant's, so a state naming a space or an Event that is not theirs is never live.
 */
export async function classifyBoundEvents(
  client: PoolClient,
  rows: readonly BoundRemoteEvent[],
): Promise<{ live: LiveBoundEvent[]; ended: BoundRemoteEvent[] }> {
  if (rows.length === 0) return { live: [], ended: [] };
  const userId = await getTenantUserId(client);
  const masterOf = (row: BoundRemoteEvent): BoundRemoteEvent | null => {
    const seriesRemoteId = seriesRemoteIdOf(row);
    if (seriesRemoteId === null) return row;
    return (
      rows.find((other) => other.calendarItemId === row.calendarItemId && other.remoteId === seriesRemoteId) ?? null
    );
  };
  const keyOf = (row: BoundRemoteEvent, master: BoundRemoteEvent): MemberBindingKey => ({
    spaceId: master.spaceTenantId,
    eventId: master.spaceEventId,
    calendarItemId: row.calendarItemId,
  });
  const keys: MemberBindingKey[] = [];
  for (const row of rows) {
    const master = masterOf(row);
    if (master !== null) keys.push(keyOf(row, master));
  }
  const bindings =
    userId === null ? new Map<string, SpaceEventBinding>() : await listActiveMemberBindings(client, userId, keys);
  const live: LiveBoundEvent[] = [];
  const ended: BoundRemoteEvent[] = [];
  for (const row of rows) {
    const master = masterOf(row);
    const binding = master === null ? undefined : bindings.get(memberBindingKey(keyOf(row, master)));
    if (
      master === null ||
      binding === undefined ||
      binding.userId === null ||
      master.spaceTenantId !== row.spaceTenantId
    ) {
      ended.push(row);
      continue;
    }
    live.push({
      row,
      binding: {
        bindingId: binding.id,
        role: binding.role,
        spaceId: master.spaceTenantId,
        userId: binding.userId,
        privateDetails: binding.privateDetails,
        masterEventId: master.spaceEventId,
        masterUid: filledText(master.baseSnapshot.icalUid),
      },
    });
  }
  return { live, ended };
}

/**
 * The account or the calendar the Events were bound through is gone: ends the member's active bindings of `rows` and
 * deletes the rows. The space Events stay as they are.
 */
export async function endBoundEventBindings(client: PoolClient, rows: readonly BoundRemoteEvent[]): Promise<void> {
  if (rows.length === 0) return;
  const userId = await getTenantUserId(client);
  if (userId !== null) {
    await endMemberBindings(
      client,
      userId,
      rows
        .filter((row) => seriesRemoteIdOf(row) === null)
        .map((row) => ({ spaceId: row.spaceTenantId, eventId: row.spaceEventId, calendarItemId: row.calendarItemId })),
    );
  }
  await deleteBoundEventRemoteStatesOfCalendars(client, [...new Set(rows.map((row) => row.calendarItemId))]);
}

/** What a provider's answer does to a bound Event; `live` is the state of the remote event the change is about. */
export type BoundChange =
  /**
   * `isPairedSeries`, of an exception: the state of its series has the record of the member's other copy it was paired
   * beside (`pairedCopy`). That of the exception has it only for a day which that copy had too.
   */
  | { kind: "update"; live: LiveBoundEvent; event: RemoteEvent; isPairedSeries?: boolean }
  /**
   * An exception of a bound series that no state joins to an item of the space; `live` is the series master's.
   * `isHeld`: it is the version of a state that is held back (`isHeldBack`), and no new one of the provider's.
   */
  | { kind: "create"; live: LiveBoundEvent; event: RemoteEvent; isHeld?: boolean }
  /**
   * A deletion. `isReset`: the remote event was an exception of a series that has the occurrence itself again at the
   * provider.
   */
  | { kind: "cancel"; live: LiveBoundEvent; isReset: boolean };

/**
 * The cancellations of a calendar's `deletions` among its live bound events. An exception whose series is deleted too
 * has none: the series' own one decides what becomes of the exceptions, and deletes their states. `resets` are the
 * deleted exceptions whose occurrence the provider's series has again.
 */
export function boundCancellations(
  rows: readonly BoundRemoteEvent[],
  liveById: ReadonlyMap<string, LiveBoundEvent>,
  deletions: readonly string[],
  resets: ReadonlySet<string>,
): BoundChange[] {
  const deleted = new Set(deletions);
  const byId = new Map(rows.map((row) => [row.remoteId, row]));
  return deletions.flatMap((remoteId): BoundChange[] => {
    const row = byId.get(remoteId);
    if (row === undefined) return [];
    const seriesRemoteId = seriesRemoteIdOf(row);
    if (seriesRemoteId !== null && deleted.has(seriesRemoteId)) return [];
    // An exception whose creation in the space was not stored with its state is known by its live series alone.
    const binding = (liveById.get(remoteId) ?? liveById.get(seriesRemoteId ?? remoteId))?.binding;
    if (binding === undefined) return [];
    const live = { row, binding };
    return [{ kind: "cancel", live, isReset: resets.has(remoteId) }];
  });
}

/**
 * `ended`: the binding is not active any more, or its member is no member of the space, so nothing was written.
 * `pendingPush`: a member's change of the Event waits for its push to the calendar the provider's change came from, so
 * nothing was written; the stored state must stay, for the push to meet the provider's version and merge.
 * `storedAnew`: a push stored a version of its own since the change was read, which may be the newer one, so nothing was
 * written.
 * `applied`: the provider's answer may be stored; `spaceEventId` is the space Event the state of an exception names,
 * `null` when it names the member's own tenant: the series is gone from the space or, with `heldBack`, the exception is
 * held back. With `resumePush` the exception met an occurrence
 * that has a push waiting: `resumeExceptionPush` follows once the exception's state is stored. `mergeBase` is what the
 * occurrence was before the member's change that push carries; the state is stored with it instead of the exception's
 * fields and without an ETag, so that the push reads the exception and merges it with the change. `reset`: the
 * exception's item is a plain occurrence of the series again, by this change with no push state (`done`), or since an
 * `earlier` one, with what a member changed after that. `lost` are the cancelled Events whose change was waiting for its
 * push: the caller tells the member before it deletes their states, and the push queued for each does when it does not
 * get there. After a move to the member's other copy they are the Events that lost their change with it, and
 * `overwritten` those that got that copy's value instead of theirs, which the caller tells too; `movedTo` is the
 * calendar of that copy. `follows` is set for a change of a copy that is not the Event's source: whether it was
 * `brought` into the space or only `stored`; `isSecondCopy` when that copy was paired beside the member's own source.
 * With `isDayNamed` the item has only its series' content, so the state is stored with the base of the day
 * (`withDayBase`). `comparedDays`: a move compared the days of the two copies, so no state keeps such a mark.
 */
export type BoundSpaceOutcome =
  | { kind: "ended" }
  | { kind: "pendingPush" }
  | { kind: "storedAnew" }
  | {
      kind: "applied";
      spaceEventId: string | null;
      heldBack?: true;
      resumePush?: true;
      mergeBase?: RemoteEventFields;
      reset?: "done" | "earlier";
      lost?: PushedSpaceEvent[];
      overwritten?: OverwrittenChange[];
      movedTo?: string;
      follows?: "brought" | "stored";
      isSecondCopy?: boolean;
      isDayNamed?: true;
      comparedDays?: true;
    };

/** The exception is held back (`heldBackSnapshot`). */
const HELD_BACK = { kind: "applied", spaceEventId: null, heldBack: true } as const satisfies BoundSpaceOutcome;

const BOUND_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

/** What the source's exception clears on an item it takes: the item's own day and an earlier cancellation. */
export const CLEARED_BY_EXCEPTION_KEYS = [EVENT_CANCELLED_PROPERTY_KEY, EVENT_OCCURRENCE_DATE_PROPERTY_KEY] as const;

/** Every key a sync's write of a stored Event may name, for the hooks that lock by the keys of a patch. */
const ANY_CONTENT_PATCH: Readonly<Record<string, unknown>> = Object.fromEntries(
  [
    ...REMOTE_EVENT_FIELD_KEYS,
    ...CLEARED_BY_EXCEPTION_KEYS,
    EVENT_RECURRENCE_PROPERTY_KEY,
    EVENT_RECURRENCE_END_PROPERTY_KEY,
  ].map((key) => [key, null]),
);

/** The member's own values, which are personal in a space, and what a private binding never writes there. */
const PERSONAL_FIELD_KEYS = ["alertMinutes"] as const;
const PRIVATE_DETAIL_KEYS = ["description", "url"] as const;

function dropUnshared(properties: Record<string, unknown>, privateDetails: boolean): void {
  for (const key of PERSONAL_FIELD_KEYS) delete properties[key];
  if (privateDetails) for (const key of PRIVATE_DETAIL_KEYS) delete properties[key];
}

/**
 * What to write to the space Event for the version `event` of `row`: what the provider changed, its schedule whole and
 * its `exceptionDates` merged with the Event's, that the Event does not hold already.
 */
export function spacePatch(
  { row, binding }: LiveBoundEvent,
  event: Pick<RemoteEvent, "fields" | "detailsHidden">,
  current: Record<string, unknown>,
): Record<string, unknown> {
  const { fields } = event;
  const isObserver = binding.role !== "sourceOfTruth";
  const base = comparedFields(row.baseSnapshot, event, current, isObserver);
  const isException = seriesRemoteIdOf(row) !== null;
  const provided = boundProviderChanges(fields, base, isException);
  const patch = isException ? provided : withMergedExceptionDates(provided, current, { base, fields, isObserver });
  dropUnshared(patch, binding.privateDetails);
  if (Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) {
    Object.assign(patch, clearsRecurrenceReplacedByProviderRule(current));
  }
  dropHeld(patch, current);
  return patch;
}

export function dropHeld(patch: Record<string, unknown>, current: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (isDeepStrictEqual(current[key] ?? null, patch[key])) delete patch[key];
  }
}

/**
 * What makes `current`, the item the space holds for the day, the source's exception with `fields`. An exception whose
 * details nobody has seen leaves the item its own.
 */
export function exceptionPatch(
  { fields, detailsHidden }: Pick<RemoteEvent, "fields" | "detailsHidden">,
  current: Record<string, unknown>,
  privateDetails: boolean,
): Record<string, unknown> {
  const patch = boundProviderChanges(fields, current, true);
  if (detailsHidden === true) for (const key of DETAIL_FIELD_KEYS) delete patch[key];
  dropUnshared(patch, privateDetails);
  for (const key of CLEARED_BY_EXCEPTION_KEYS) patch[key] = null;
  dropHeld(patch, current);
  return patch;
}

async function liveItem(client: PoolClient, eventsDatabaseId: string, itemId: string): Promise<ItemRow | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  return item === null || item.deletedAt !== null ? null : item;
}

/**
 * The live Event as it is while the caller's transaction holds its row; `null` when it is gone or trashed. The locks an
 * update of it takes before the row come first, so the write that may follow keeps their order.
 */
export async function lockLiveItem(client: PoolClient, events: DatabaseRow, itemId: string): Promise<ItemRow | null> {
  await runItemUpdatePreLockHooks(EVENTS_MODULE_ID, { client, database: events, itemId, patch: ANY_CONTENT_PATCH });
  const item = await lockItemById(client, events.id, itemId);
  return item === null || item.deletedAt !== null ? null : item;
}

/**
 * The change of the Event that waits for its push to `source`, the Event's active source of truth; the caller holds the
 * Event's row. A change made under an earlier source reaches no calendar any more, so it keeps nothing out.
 */
export async function pendingPushTo(
  client: PoolClient,
  source: SpaceEventBinding | null,
  itemId: string,
): Promise<PendingBoundEventPush | null> {
  const pending = source === null ? null : await getPendingBoundEventPush(client, itemId);
  return pending?.sourceBindingId === source?.id ? pending : null;
}

async function seriesItemIds(client: PoolClient, eventsDatabaseId: string, masterId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$3 = $2
      ORDER BY id`,
    [eventsDatabaseId, masterId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((row) => row.id);
}

/** Whether the space gave up the day of the series, which has no live item: the series leaves it out, or it is trashed. */
async function isDayGivenUp(client: PoolClient, series: ItemRow, day: string): Promise<boolean> {
  if (await isDayGone(client, series.properties, day)) return true;
  return (await trashedOccurrenceIds(client, series.databaseId, series.id, { day, byStart: true })).length > 0;
}

/**
 * The trashed item the provider's new exception belongs to, while its cancellation waits for the push to `source`, which
 * then deletes the exception. In the source's calendar it is the one whose content the exception is: an earlier push
 * wrote it and stopped before it stored the state. It is the day's, whatever the content (`anyContent`), for a copy
 * beside the member's own source, since the day the member has in both calendars goes from both, and for an exception
 * that was held back, which the space never had.
 */
async function trashedItemOf(
  client: PoolClient,
  eventsDatabaseId: string,
  { masterEventId, privateDetails }: BoundBinding,
  exception: { fields: RemoteEventFields; recurrenceId: string; detailsHidden?: true | undefined },
  { source, anyContent }: { source: SpaceEventBinding | null; anyContent: boolean },
): Promise<string | null> {
  const named = { day: dayOfStart(exception.recurrenceId), byStart: anyContent };
  for (const id of await trashedOccurrenceIds(client, eventsDatabaseId, masterEventId, named)) {
    const item = await lockItemById(client, eventsDatabaseId, id);
    const pending = item?.deletedAt == null ? null : await getPendingBoundEventPush(client, id);
    if (item === null || pending?.operation !== "delete" || pending.sourceBindingId !== source?.id) continue;
    if (anyContent) return id;
    const patch = exceptionPatch(exception, item.properties, privateDetails);
    const { recurrenceId: _start, occurrenceDate: _day, ...differs } = patch;
    if (Object.keys(differs).length === 0) return id;
  }
  return null;
}

/** The content of an occurrence item that its push sends or, for `cancelled`, that a provider's exception clears. */
const OCCURRENCE_CONTENT_KEYS = [
  "name",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "timeZone",
  "place",
  "description",
  "url",
  EVENT_CANCELLED_PROPERTY_KEY,
] as const;

/**
 * Whether an occurrence item no provider holds has only what its series gives that day. Such an item follows a change
 * of the series, which records a push for it too, but holds no member's change that push would have to carry.
 */
export function hasOnlySeriesContent(
  occurrence: Record<string, unknown>,
  series: Record<string, unknown>,
  privateDetails: boolean,
): boolean {
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (typeof day !== "string") return false;
  const given: Record<string, unknown> = { ...series, date: day, endDate: copiedEndDate(series, day, undefined) };
  const own: Record<string, unknown> = {};
  for (const key of OCCURRENCE_CONTENT_KEYS) own[key] = occurrence[key] ?? null;
  dropUnshared(own, privateDetails);
  dropHeld(own, given);
  return Object.keys(own).length === 0;
}

/**
 * What the write of an exception does for its binding: whether it may write, and the Event's active source of truth.
 * `isSecondCopy`: the copy was paired beside the one in another calendar of the member that is the source.
 */
interface ExceptionWriter {
  mayWrite: boolean;
  isSource: boolean;
  isSecondCopy: boolean;
  source: SpaceEventBinding | null;
}

/**
 * Whether the item, which has no remote state, may still hold a member's change that no push merged with the provider's
 * exception: a pass marked it as the exception and ended before it stored the state, and the push of the change, which
 * found no remote event, settled as sent. A cancelled one had a state, which the provider's deletion took.
 */
async function isLeftUnmerged(
  client: PoolClient,
  binding: BoundBinding,
  { id, properties }: ItemRow,
): Promise<boolean> {
  return isProviderException(properties) && (await isBoundEventPushSent(client, id, binding.bindingId));
}

/**
 * Makes `itemId`, the occurrence item the space holds for the day of a new exception, the exception of the source's
 * provider. Any other binding leaves the item as it is, and its exception is held back while the item has only what the
 * series gives the day. That of a second copy that may write names the item instead, for a move of the source compares the
 * days of the two copies by their items, and is marked as a day the space does not have (`isDayNamed`).
 * The source's exception that was held back (`isHeld`) leaves an item with content of its own as it is when no change of
 * it waits. While a member's change of the item waits for its push, the item keeps its content, for the push to merge
 * with the exception, and gets only what marks it as one the provider holds. So does an item an earlier pass marked
 * without storing the exception's state (`isLeftUnmerged`). A push that waits although the item only follows its series
 * is queued again, for one that runs now may have read the item before.
 */
async function takeException(
  client: PoolClient,
  events: DatabaseRow,
  binding: BoundBinding,
  { fields: provided, detailsHidden }: RemoteEvent,
  { itemId, recurrenceId, isHeld }: { itemId: string; recurrenceId: string; isHeld: boolean },
  series: Record<string, unknown>,
  { mayWrite, isSource, isSecondCopy, source }: ExceptionWriter,
): Promise<BoundSpaceOutcome> {
  const fields = inSeriesZone(provided, series);
  const applied = { kind: "applied", spaceEventId: itemId } as const;
  const item = mayWrite ? await lockLiveItem(client, events, itemId) : await liveItem(client, events.id, itemId);
  if (item === null) return applied;
  const followsSeries = hasOnlySeriesContent(item.properties, series, binding.privateDetails);
  const pending = mayWrite ? await pendingPushTo(client, source, item.id) : null;
  if (!isSource) {
    if (pending !== null) await enqueueCalendarBoundEventPush(client, item.id);
    if (!followsSeries) return applied;
    return mayWrite && isSecondCopy ? { ...applied, isDayNamed: true } : HELD_BACK;
  }
  const waits = pending !== null || (await isLeftUnmerged(client, binding, item));
  if (isHeld && !waits && !followsSeries) return applied;
  if (!waits || followsSeries) {
    const patch = exceptionPatch({ fields, detailsHidden }, item.properties, binding.privateDetails);
    await writeBoundItem(client, events.id, item.id, patch, binding.userId);
    return waits ? { ...applied, resumePush: true } : applied;
  }
  const marks: Record<string, unknown> = {
    [EVENT_RECURRENCE_ID_PROPERTY_KEY]: recurrenceId,
    [EVENT_OCCURRENCE_DATE_PROPERTY_KEY]: null,
  };
  dropHeld(marks, item.properties);
  await writeBoundItem(client, events.id, item.id, marks, binding.userId);
  return { ...applied, resumePush: true, mergeBase: seriesBaseOf({ fields, provided, recurrenceId }, series, binding) };
}

/** What the series gives the day of an exception, whose fields are `fields` in the zone of the series. */
function seriesBaseOf(
  exception: { fields: RemoteEventFields; provided: RemoteEventFields; recurrenceId: string },
  series: Record<string, unknown>,
  { privateDetails }: BoundBinding,
): RemoteEventFields {
  const { fields, provided, recurrenceId } = exception;
  const floating = provided.timeFrom !== null && provided.timeZone === null;
  return seriesFieldsOn(dayOfStart(recurrenceId), series, fields, { privateDetails, floating });
}

/**
 * The occurrence item of a bound series for a new exception of the provider: the one the space holds for the day
 * (`takeException`); else, for the source or a second copy, the trashed one whose trash waits for its push
 * (`trashedItemOf`); else, when the binding may write, a new one. The exception is held back when the binding may not
 * write, and stays so when the space gave its day up or has the series in the trash. A new item keeps the provider's UID
 * and sequence, has the series' description and link when the binding keeps its own out, all of the series' details when
 * the provider hides those of the exception, and gets every member's own values of the series, except
 * `timelineVisibility`, which a read takes from the series. The series row is locked first, so two members' syncs that
 * meet the same exception, or a sync and a member who opens the occurrence, make one item.
 */
async function createException(
  client: PoolClient,
  events: DatabaseRow,
  change: Extract<BoundChange, { kind: "create" }>,
  writer: ExceptionWriter,
): Promise<BoundSpaceOutcome> {
  const { row, binding } = change.live;
  const eventsDatabaseId = events.id;
  const master = await lockItemById(client, eventsDatabaseId, binding.masterEventId);
  const { event, isHeld = false } = change;
  if (master === null || master.deletedAt !== null) {
    return isHeld ? HELD_BACK : { kind: "applied", spaceEventId: null };
  }
  const fields = inSeriesZone(event.fields, master.properties);
  const recurrenceId = fields.recurrenceId;
  if (recurrenceId !== null) {
    const itemId = await findOccurrenceItemId(client, eventsDatabaseId, master.id, recurrenceId);
    if (itemId !== null) {
      const day = { itemId, recurrenceId, isHeld };
      return takeException(client, events, binding, event, day, master.properties, writer);
    }
    const { source, isSecondCopy } = writer;
    const trashedId =
      writer.isSource || isSecondCopy
        ? await trashedItemOf(
            client,
            eventsDatabaseId,
            binding,
            { fields, recurrenceId, detailsHidden: event.detailsHidden },
            { source, anyContent: isSecondCopy || isHeld },
          )
        : null;
    if (trashedId !== null) {
      const applied = { kind: "applied", spaceEventId: trashedId } as const;
      if (!writer.isSource) return applied;
      if (!isHeld) return { ...applied, resumePush: true };
      // The space never had this version, so the push of an item restored before its trash was sent merges it.
      const mergeBase = seriesBaseOf({ fields, provided: event.fields, recurrenceId }, master.properties, binding);
      return { ...applied, resumePush: true, mergeBase };
    }
  }
  if (!writer.mayWrite) return HELD_BACK;
  if (isHeld && recurrenceId !== null && (await isDayGivenUp(client, master, dayOfStart(recurrenceId)))) {
    return HELD_BACK;
  }
  const properties = createProperties(fields, binding.masterEventId);
  dropUnshared(properties, binding.privateDetails);
  const ofSeries = event.detailsHidden === true ? DETAIL_FIELD_KEYS : binding.privateDetails ? PRIVATE_DETAIL_KEYS : [];
  for (const key of ofSeries) {
    const shared = filledText(master.properties[key]);
    if (shared === null) delete properties[key];
    else properties[key] = shared;
  }
  const icalUid = filledText(event.icalUid) ?? filledText(master.properties.icalUid);
  if (icalUid !== null) properties.icalUid = icalUid;
  properties.icalSequence =
    typeof event.sequence === "number" && Number.isSafeInteger(event.sequence) && event.sequence >= 0
      ? event.sequence
      : 0;
  const { item, created } = await createItemReportingReplay(
    client,
    {
      databaseId: eventsDatabaseId,
      properties,
      idempotencyKey: `calendarBoundSync:${row.calendarItemId}:${event.remoteId}`,
    },
    {
      writer: CALENDAR_SYNC_WRITER,
      allowedSystemKeys: [...BOUND_SYSTEM_KEYS, "icalUid", "icalSequence"],
      actingUserId: binding.userId,
    },
  );
  if (created) {
    await copyItemMemberValues(client, {
      fromItemId: master.id,
      toItemId: item.id,
      exceptKeys: [TIMELINE_VISIBILITY_KEY],
    });
  }
  const project = await getPropertyByKey(client, eventsDatabaseId, "project");
  const definition = project ? await getRelationDefinitionByPropertyId(client, project.id) : null;
  if (project && definition) {
    for (const edge of await listRelationsForItems(client, definition.id, [binding.masterEventId])) {
      await createRelationIfAbsentWithClient(
        client,
        {
          relationPropertyId: project.id,
          callerItemId: item.id,
          targetItemId: edge.itemA === binding.masterEventId ? edge.itemB : edge.itemA,
        },
        undefined,
        CALENDAR_SYNC_WRITER,
        binding.userId,
      );
    }
  }
  return { kind: "applied", spaceEventId: item.id, ...(writer.isSource ? {} : { follows: "brought" }) };
}

/**
 * Marks the live Event `cancelled` as the calendar sync acting for the member and answers it as it is with its row held,
 * `null` when it is gone or trashed. A cancelled one stays as it is.
 */
export async function cancelItem(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  actingUserId: string,
): Promise<ItemRow | null> {
  const item = await liveItem(client, eventsDatabaseId, itemId);
  if (item === null) return null;
  if (item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) return lockItemById(client, eventsDatabaseId, itemId);
  return updateItemWithClient(
    client,
    { databaseId: eventsDatabaseId, itemId, propertiesPatch: { [EVENT_CANCELLED_PROPERTY_KEY]: true } },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_CANCELLED_PROPERTY_KEY], actingUserId },
  );
}

/**
 * The provider deleted the series master or single Event of a `sourceOfTruth` binding: marks the space Event and the
 * occurrence items of the series `cancelled` and ends every binding of the Event. The Events stay. Answers those with a
 * change that waited for its push to the source, which is lost: the push is queued to tell it, also that of the push that
 * brings the deletion.
 */
async function cancelEvent(
  client: PoolClient,
  eventsDatabaseId: string,
  { row, binding }: LiveBoundEvent,
  source: SpaceEventBinding,
): Promise<PushedSpaceEvent[]> {
  const spaceZone = await getSystemTimezone(client);
  const lost: PushedSpaceEvent[] = [];
  const cancel = async (itemId: string, series: ItemRow | null): Promise<void> => {
    const item = await cancelItem(client, eventsDatabaseId, itemId, binding.userId);
    if (item === null) return;
    const change = await recordBoundEventPushCancelled(client, itemId, source.id);
    if (change === null) return;
    await enqueueCalendarBoundEventPush(client, itemId);
    lost.push({ item, series, privateDetails: source.privateDetails, spaceZone, ...change });
  };
  // The occurrence items are listed with the series row held, which the creation of one takes.
  await cancel(row.spaceEventId, null);
  const series = await getItemById(client, eventsDatabaseId, row.spaceEventId);
  for (const itemId of await seriesItemIds(client, eventsDatabaseId, row.spaceEventId)) await cancel(itemId, series);
  await endAllEventBindings(client, binding.spaceId, binding.masterEventId);
  return lost;
}

/**
 * The provider set the exception back to its series: while the space series has the occurrence too, its item becomes a
 * plain occurrence again and what the provider still needed of it is forgotten. `null`, with nothing written, when the
 * series does not have it. An item that is a plain occurrence already stays as it is, so a repeat leaves what a member
 * changed since; one with a member's change that waits is left to its push, which tells the member that it is lost.
 */
async function resetException(
  client: PoolClient,
  events: DatabaseRow,
  { live }: Extract<BoundChange, { kind: "cancel" }>,
  source: SpaceEventBinding,
  { mergeOfRevision }: BoundChangeOptions,
): Promise<BoundSpaceOutcome | null> {
  const { row, binding } = live;
  const start = recurrenceIdOf(row);
  // The locks an update of the item takes before its row are the series' row too.
  const item = await lockLiveItem(client, events, row.spaceEventId);
  const series = await liveItem(client, events.id, binding.masterEventId);
  if (start === null || item === null || series === null) return null;
  if (!(await hasOccurrenceAt(client, series.properties, start))) return null;
  const applied = { kind: "applied", spaceEventId: item.id } as const;
  if (filledText(item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY]) === null) return { ...applied, reset: "earlier" };
  if (await leavesToPush(client, source, item.id, { isSource: true, mergeOfRevision })) return { kind: "pendingPush" };
  await setBackToSeries(client, item, series, dayOfStart(start), { ...binding, privateDetails: source.privateDetails });
  return { ...applied, reset: "done" };
}

/** Makes the exception's item the plain occurrence of the series on `day` and forgets what the provider needed of it. */
export async function setBackToSeries(
  client: PoolClient,
  item: ItemRow,
  series: ItemRow,
  day: string,
  { userId, privateDetails }: Pick<BoundBinding, "userId" | "privateDetails">,
): Promise<void> {
  const kept = [...PERSONAL_FIELD_KEYS, "travelMinutes", ...(privateDetails ? PRIVATE_DETAIL_KEYS : [])];
  const patch = resetPatch(item.properties, series.properties, day, kept);
  // A pass that cancelled the day and ended before it deleted the state: the provider's series has the day by now.
  if (item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) patch[EVENT_CANCELLED_PROPERTY_KEY] = null;
  await writeBoundItem(client, item.databaseId, item.id, patch, userId);
  await deleteBoundEventPush(client, item.id);
}

/** Writes `patch` as the calendar sync acting for the member; an empty one writes nothing. */
export async function writeBoundItem(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  propertiesPatch: Record<string, unknown>,
  actingUserId: string,
): Promise<void> {
  if (Object.keys(propertiesPatch).length === 0) return;
  await updateItemWithClient(
    client,
    { databaseId: eventsDatabaseId, itemId, propertiesPatch },
    {
      writer: CALENDAR_SYNC_WRITER,
      allowedSystemKeys: [...BOUND_SYSTEM_KEYS, ...CLEARED_BY_EXCEPTION_KEYS],
      actingUserId,
    },
  );
}

/**
 * The provider deleted the member's copy of a series master or single Event. Seen through the `sourceOfTruth` it cancels
 * the Event, unless the member holds another writable copy of it: they moved it between their own calendars, that
 * copy's binding becomes the source, and `carryMove` brings what the member changed on the way. Another member's copy
 * never takes over here, as that would hide a cancellation. Seen through any other binding, only that binding ends.
 *
 * The caller holds the memberships and the Event's `sourceOfTruth` rows (`lockEventSource`). For a cancellation the
 * other active bindings come next, before any item: a member's sync holds its binding while it waits for the item.
 */
async function applyMasterDeletion(
  client: PoolClient,
  events: DatabaseRow,
  { live }: Extract<BoundChange, { kind: "cancel" }>,
  { carryMove }: BoundChangeOptions,
): Promise<BoundSpaceOutcome> {
  const { binding, row } = live;
  const { spaceId, masterEventId } = binding;
  const current = await getSpaceEventBindingById(client, spaceId, binding.bindingId);
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  if (current.role !== "sourceOfTruth") {
    await endSpaceEventBindingsById(client, spaceId, [current.id]);
    return { kind: "applied", spaceEventId: row.spaceEventId };
  }
  const successor = await moveSourceToOwnCopy(client, spaceId, masterEventId, current);
  if (successor === null) {
    await lockActiveEventBindings(client, spaceId, masterEventId);
    const lost = await cancelEvent(client, events.id, live, current);
    return { kind: "applied", spaceEventId: row.spaceEventId, lost };
  }
  const moved = await carryMove?.(client, { events, binding, source: current, successor });
  return { kind: "applied", spaceEventId: row.spaceEventId, movedTo: successor.calendarItemId, ...moved };
}

/** The Event's source of truth went to another member between its read and its lock; the transaction starts over. */
class EventSourceMovedError extends Error {}

/**
 * Holds what a sync's write of an Event relies on besides the member's own membership, which the caller holds, and
 * binding, and answers the Event's active source of truth and whether it lets the member change the Event: a source of
 * another member's calendar only while that member's switch is on. It holds the membership of the source's member, then
 * the Event's `sourceOfTruth` rows, ended ones included. An ending holds the same two when it waits for its successor,
 * which may be the member's own binding, so that binding is locked only after them.
 */
async function lockEventSource(
  client: PoolClient,
  { spaceId, masterEventId, userId }: BoundBinding,
  mode: "share" | "update",
): Promise<{ source: SpaceEventBinding | null; admitsMember: boolean }> {
  const read = await getSourceOfTruthBinding(client, spaceId, masterEventId);
  const otherUserId = read?.userId === userId ? null : (read?.userId ?? null);
  const admitsMember =
    otherUserId === null || (await getCalendarWriteThrough(client, spaceId, otherUserId, { lock: "share" }));
  await lockSourceRows(client, spaceId, [masterEventId], mode);
  const source = await getSourceOfTruthBinding(client, spaceId, masterEventId);
  if (source !== null && source.userId !== read?.userId) throw new EventSourceMovedError();
  return { source, admitsMember: source === null || admitsMember };
}

/** Whether the copy an `observer` binding follows is the space Event itself: it has the UID of the Event's master. */
async function isSameEvent(client: PoolClient, eventsDatabaseId: string, binding: BoundBinding): Promise<boolean> {
  if (binding.masterUid == null) return false;
  const master = await getItemById(client, eventsDatabaseId, binding.masterEventId);
  return master?.properties.icalUid === binding.masterUid;
}

/** The snapshot of an exception whose series another one replaced in its binding, for `isLeftBehind`. */
export function leftBehindSnapshot(row: BoundRemoteEvent, seriesRemoteId: string): Record<string, unknown> {
  return { ...row.baseSnapshot, seriesRemoteId, leftBehind: true };
}

/**
 * Whether the provider deleted the exception with its former series. Its state is kept under the series that replaced
 * that one until a pass or a push applied the deletion, which no later fetch need tell again.
 */
export function isLeftBehind(row: BoundRemoteEvent): boolean {
  return row.baseSnapshot.leftBehind === true;
}

/**
 * Whether the provider's change is left to the push of a member's change that waits, which this queues again; the
 * caller holds the Event's row. A push that brings the version it merged (`mergeOfRevision`) is held up only by a
 * change made since it read the Event, whose own push merges it.
 */
async function leavesToPush(
  client: PoolClient,
  source: SpaceEventBinding | null,
  itemId: string,
  { isSource, mergeOfRevision }: { isSource: boolean; mergeOfRevision: number | undefined },
): Promise<boolean> {
  const pending = await pendingPushTo(client, source, itemId);
  if (pending === null || pending.desiredRevision === mergeOfRevision) return false;
  if (mergeOfRevision !== undefined) return true;
  // As a new revision, so that a push that is settling now does not end the wait for this change. Every pass comes
  // here until it settles, so its failed attempts count on.
  if (isSource) {
    await recordBoundEventPushIntent(client, itemId, pending.operation, pending.sourceBindingId, {
      keepAttempts: true,
    });
  }
  await enqueueCalendarBoundEventPush(client, itemId);
  return true;
}

async function writeInSpace(
  client: PoolClient,
  change: BoundChange,
  options: BoundChangeOptions,
): Promise<BoundSpaceOutcome> {
  const { binding, row } = change.live;
  const membership = await getActiveSpaceMembership(client, binding.spaceId, binding.userId, { lock: "share" });
  if (membership === null) return { kind: "ended" };
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("The space has no Events database");
  if (change.kind === "create") await lockMembersWithValues(client, binding.masterEventId);
  const lockMode = change.kind === "cancel" ? "update" : "share";
  const { source, admitsMember } = await lockEventSource(client, binding, lockMode);
  if (change.kind === "cancel" && seriesRemoteIdOf(row) === null) {
    return applyMasterDeletion(client, events, change, options);
  }
  const current = await getSpaceEventBindingById(client, binding.spaceId, binding.bindingId, { lock: "share" });
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  const isSource = current.role === "sourceOfTruth";
  // The setting of the binding as it is held here: it changes when the source moves to the member's other copy.
  const live = { row, binding: { ...binding, privateDetails: current.privateDetails } };
  if (isSource && change.kind !== "create" && options.settleNamedDay !== undefined) {
    const base = dayBaseOf(row);
    if (base !== null)
      return options.settleNamedDay(client, { events, change: { ...change, live }, base, source: current });
  }
  const applied: BoundSpaceOutcome = {
    kind: "applied",
    spaceEventId: row.spaceEventId,
    ...(isSource ? {} : { follows: "stored" }),
  };
  if (change.kind === "cancel") {
    const spaceEventId = isSource ? await deletedExceptionItemId(client, events.id, change.live) : null;
    if (spaceEventId === null) return applied;
    const deletion = { ...change, live: { ...change.live, row: { ...row, spaceEventId } } };
    const reset = change.isReset ? await resetException(client, events, deletion, current, options) : null;
    if (reset !== null) return reset;
    if ((await lockLiveItem(client, events, spaceEventId)) === null) return applied;
    const { mergeOfRevision } = options;
    if (await leavesToPush(client, current, spaceEventId, { isSource, mergeOfRevision }))
      return { kind: "pendingPush" };
    await cancelItem(client, events.id, spaceEventId, binding.userId);
    return applied;
  }
  const mayWrite =
    membership.role !== "viewer" &&
    (isSource ||
      (admitsMember &&
        current.role === "observer" &&
        current.writable &&
        (await isSameEvent(client, events.id, binding))));
  if (change.kind === "create") {
    // The record of the pairing stays in the state after this copy became the source or another member's did.
    const isSecondCopy = !isSource && row.baseSnapshot.pairedCopy !== undefined && source?.userId === binding.userId;
    const writer = { mayWrite, isSource, isSecondCopy, source };
    const outcome = await createException(client, events, { ...change, live }, writer);
    return isSource || outcome.kind !== "applied" ? outcome : { follows: "stored", isSecondCopy, ...outcome };
  }
  const item = mayWrite ? await lockLiveItem(client, events, row.spaceEventId) : null;
  if (item === null) {
    // The push of the trash, or of a restore before it, still needs what the state is to be merged with.
    if (isSource && awaitsMerge(row) && (await pendingPushTo(client, source, row.spaceEventId)) !== null) {
      return { kind: "pendingPush" };
    }
    const isException = !isSource && seriesRemoteIdOf(row) !== null;
    return isException &&
      (await isDayWithoutItem(client, events.id, live, { source, isPairedSeries: change.isPairedSeries }))
      ? { ...HELD_BACK, follows: "stored" }
      : applied;
  }
  if (await leavesToPush(client, source, item.id, { isSource, mergeOfRevision: options.mergeOfRevision })) {
    return isSource || options.mergeOfRevision !== undefined ? { kind: "pendingPush" } : applied;
  }
  // A push stores its version before it settles, so with none pending here every version a settled one stored is seen.
  if (isSource && options.isStoredAnew !== undefined && (await options.isStoredAnew())) return { kind: "storedAnew" };
  // The push can have settled before the state was there, and the pass that stored it can have ended before
  // `resumeExceptionPush`.
  if (isSource && awaitsMerge(row) && (await isBoundEventPushSent(client, item.id, binding.bindingId))) {
    await recordBoundEventPushIntent(client, item.id, "update", binding.bindingId);
    await enqueueCalendarBoundEventPush(client, item.id);
    return { kind: "pendingPush" };
  }
  const isException = seriesRemoteIdOf(row) !== null;
  // The push of a restore, or of a change that met the member's new exception, brings a cancelled day back merged.
  const isMerged = options.mergeOfRevision !== undefined && item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  const patch =
    isSource && isException && !isMerged && isGivenUp(item.properties)
      ? await retakePatch(client, events.id, { ...change, live }, item.properties)
      : spacePatch(live, change.event, item.properties);
  if (isException && isMerged) patch[EVENT_CANCELLED_PROPERTY_KEY] = null;
  await writeBoundItem(client, events.id, item.id, patch, binding.userId);
  if (!isException && changesDays(change.event.fields, snapshotFields(row.baseSnapshot))) {
    // An observer's exception does not take the item over.
    const keptDays = isSource ? options.exceptionDays : undefined;
    await cancelGoneDays(client, events.id, live.binding, { source, keptDays });
  }
  return isSource ? applied : { ...applied, follows: "brought" };
}

/**
 * Whether the space has nothing of its own for the day of an exception that a following copy changed again: the item its
 * state names has only what the series gives the day, or is live no more, as with its series in the trash. While the
 * trash of it waits for its push, a second copy's state goes on naming it, for the day goes from both calendars.
 */
async function isDayWithoutItem(
  client: PoolClient,
  eventsDatabaseId: string,
  { row, binding }: LiveBoundEvent,
  { source, isPairedSeries = false }: { source: SpaceEventBinding | null; isPairedSeries?: boolean | undefined },
): Promise<boolean> {
  const series = await liveItem(client, eventsDatabaseId, binding.masterEventId);
  const item = await liveItem(client, eventsDatabaseId, row.spaceEventId);
  if (series !== null && item !== null) {
    return hasOnlySeriesContent(item.properties, series.properties, binding.privateDetails);
  }
  if (!isPairedSeries || source?.userId !== binding.userId) return true;
  return (await pendingPushTo(client, source, row.spaceEventId))?.operation !== "delete";
}

/**
 * The provider changed the days of the series, which the caller holds and has written: marks each live occurrence item
 * no provider holds `cancelled` when its day is none of the series any more, except a past one, which took place.
 * A change of it that waited for its push is lost, and that push tells it. A waiting restore, whose day the series may lack, goes on. `keptDays` are the days
 * whose item the provider's own exceptions take next.
 */
export async function cancelGoneDays(
  client: PoolClient,
  eventsDatabaseId: string,
  { masterEventId, userId }: BoundBinding,
  { source, keptDays }: { source: SpaceEventBinding | null; keptDays: ReadonlySet<string> | undefined },
): Promise<void> {
  const series = await liveItem(client, eventsDatabaseId, masterEventId);
  if (series === null) return;
  const spaceZone = await getSystemTimezone(client);
  for (const itemId of await seriesItemIds(client, eventsDatabaseId, masterEventId)) {
    const item = await lockItemById(client, eventsDatabaseId, itemId);
    const day = item?.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
    if (item === null || typeof day !== "string" || item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) continue;
    if (keptDays?.has(day) || isPastEvent(item.properties, spaceZone)) continue;
    if (!(await isDayGone(client, series.properties, day))) continue;
    const pending = await pendingPushTo(client, source, itemId);
    if (pending?.restoresDay) continue;
    await cancelItem(client, eventsDatabaseId, itemId, userId);
    if (source === null || (await recordBoundEventPushCancelled(client, itemId, source.id)) === null) continue;
    await enqueueCalendarBoundEventPush(client, itemId);
  }
}

/** Whether a pass made the item of an exception a cancelled one, or a plain occurrence of its series. */
function isGivenUp(properties: Record<string, unknown>): boolean {
  return (
    properties[EVENT_CANCELLED_PROPERTY_KEY] === true ||
    filledText(properties[EVENT_RECURRENCE_ID_PROPERTY_KEY]) === null
  );
}

/**
 * What makes the item the source's exception again after a pass cancelled it or set it back to its series and ended
 * before it deleted the exception's state.
 */
async function retakePatch(
  client: PoolClient,
  eventsDatabaseId: string,
  { live, event }: Extract<BoundChange, { kind: "update" }>,
  current: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const series = await liveItem(client, eventsDatabaseId, live.binding.masterEventId);
  const fields = inSeriesZone(event.fields, series?.properties ?? {});
  return exceptionPatch({ ...event, fields }, current, live.binding.privateDetails);
}

/**
 * The item of a deleted exception. A state that names the series' own item is of an exception whose pass ended before
 * it stored the state: its item is the one the space holds as the provider's for the day, `null` when it has none. No
 * item is of one that is held back: the space may have the day from another calendar.
 */
async function deletedExceptionItemId(
  client: PoolClient,
  eventsDatabaseId: string,
  { row, binding }: LiveBoundEvent,
): Promise<string | null> {
  if (row.spaceEventId !== binding.masterEventId) return row.spaceEventId;
  if (isHeldBack(row)) return null;
  const start = recurrenceIdOf(row);
  const itemId =
    start === null ? null : await findOccurrenceItemId(client, eventsDatabaseId, binding.masterEventId, start);
  const item = itemId === null ? null : await liveItem(client, eventsDatabaseId, itemId);
  return item !== null && isProviderException(item.properties) ? item.id : null;
}

/** Whether the item is an exception of the source's provider: it names a start, no day of its own, and is live. */
function isProviderException(properties: Record<string, unknown>): boolean {
  return !isGivenUp(properties) && filledText(properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY]) === null;
}

/**
 * Runs `work` in one transaction of the space as the binding's member, again from the start when the Event's source
 * moved under it or a deadlock ended it; `null` when the user is no active member. The role that opens the scope is read
 * first, and the scope refuses to open when the membership ended since.
 */
async function inSpaceOfBinding<T>(
  pool: Pool,
  binding: BoundBinding,
  work: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const readMembership = () =>
    runDetachedAsSystem("calendar-bound-sync", () => getActiveSpaceMembership(pool, binding.spaceId, binding.userId));
  for (;;) {
    const membership = await readMembership();
    if (membership === null) return null;
    try {
      return await runDetachedAsSystem("calendar-bound-sync", () =>
        runInSpace(binding.spaceId, { userId: binding.userId, role: membership.role }, () =>
          retryingTransientConflicts(() => withTransaction(pool, work)),
        ),
      );
    } catch (error) {
      if (error instanceof EventSourceMovedError) continue;
      if (error instanceof NotFoundError && (await readMembership()) === null) return null;
      throw error;
    }
  }
}

type AppliedChange = Extract<BoundSpaceOutcome, { kind: "applied" }>;

/** A move of the Event's source from one of the member's calendars to another. */
export interface CopyMove {
  events: DatabaseRow;
  /** The sync's view of `source`, as it was. */
  binding: BoundBinding;
  /** The binding that ended, as it was read. */
  source: SpaceEventBinding;
  successor: SpaceEventBinding;
}

/** A day of the source's copy that the space does not have as the member does, and what the provider has of it now. */
export interface NamedDay {
  events: DatabaseRow;
  change: Exclude<BoundChange, { kind: "create" }>;
  base: RemoteEventFields;
  source: SpaceEventBinding;
}

export interface BoundChangeOptions {
  /**
   * The provider's version the push of this revision merged: it is written although that change is still pending,
   * unless a newer one is.
   */
  mergeOfRevision?: number;
  /**
   * Whether a push stored another version of the event since the change was read. Asked while the space transaction holds
   * the Event's row with no change of it pending; it must read in a transaction of its own that waits for no lock.
   */
  isStoredAnew?: () => Promise<boolean>;
  /**
   * Runs in the space's transaction after a deletion made the member's other copy the Event's source, before any item is
   * locked: writes what the member changed with the move and leaves the waiting changes to that copy's calendar.
   */
  carryMove?: (
    client: PoolClient,
    move: CopyMove,
  ) => Promise<Pick<AppliedChange, "lost" | "overwritten" | "comparedDays">>;
  /**
   * Runs instead of the change when it is of a day marked with its base (`withDayBase`) and the copy is the Event's source
   * by now, under the locks of the change and before any item is locked.
   */
  settleNamedDay?: (client: PoolClient, day: NamedDay) => Promise<BoundSpaceOutcome>;
  /** For a series: the days the same pass brings a new exception of the provider for, or that one has still to settle. */
  exceptionDays?: ReadonlySet<string>;
}

/**
 * Applies one change to the space Event as the binding's member and the calendar sync, in one transaction of the
 * space. It holds, in this order: the member's membership, for a new exception also the memberships of the members with
 * values of the series, and that of the Event's source, `FOR SHARE`, so a membership change waits for the write or finds
 * nothing to write; the Event's `sourceOfTruth` rows, `FOR SHARE` or for a deletion
 * `FOR UPDATE`; the member's own binding; then the items. The write re-reads the membership and the binding under these
 * locks. A value the Event rules refuse is a `ValidationError` that writes nothing. Call it with no transaction open.
 */
export async function applyBoundChangeInSpace(
  pool: Pool,
  change: BoundChange,
  options: BoundChangeOptions = {},
): Promise<BoundSpaceOutcome> {
  const outcome = await inSpaceOfBinding(pool, change.live.binding, (client) => writeInSpace(client, change, options));
  return outcome ?? { kind: "ended" };
}

/**
 * Queues the waiting change or cancellation of an occurrence item again, as a new revision, once the member's tenant
 * holds the state of the provider's exception for it: a push that ran before found no remote event to send it to. Nothing
 * when the binding is no longer the Event's source or the item is gone.
 */
export async function resumeExceptionPush(pool: Pool, binding: BoundBinding, spaceEventId: string): Promise<void> {
  await underSource(pool, binding, async (client, events) => {
    const item = await lockItemById(client, events.id, spaceEventId);
    if (item === null) return;
    const operation = item.deletedAt === null ? "update" : "delete";
    await recordBoundEventPushIntent(client, spaceEventId, operation, binding.bindingId);
    await enqueueCalendarBoundEventPush(client, spaceEventId);
  });
}

/**
 * Writes what `patchOf` makes of the live Event's properties onto it, as the calendar sync acting for the binding's
 * member. Nothing when the binding is no longer the Event's source or the item is gone.
 */
export async function writeAsSource(
  pool: Pool,
  binding: BoundBinding,
  spaceEventId: string,
  patchOf: (current: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await underSource(pool, binding, async (client, events) => {
    const item = await lockLiveItem(client, events, spaceEventId);
    if (item === null) return;
    const patch = patchOf(item.properties);
    dropHeld(patch, item.properties);
    await writeBoundItem(client, item.databaseId, item.id, patch, binding.userId);
  });
}

/**
 * Starts the refused writes of the series' days again, for the provider's version of the series that is about to be
 * stored: before that, so that a pass that ends in between does it again.
 */
export async function restartDayAttempts(pool: Pool, binding: BoundBinding): Promise<void> {
  await inSpaceOfBinding(pool, binding, (client) => restartBoundSeriesDayAttempts(client, binding.masterEventId));
}

/** `work` under the locks a sync's write takes before the items, while the binding is the Event's source. */
async function underSource(
  pool: Pool,
  binding: BoundBinding,
  work: (client: PoolClient, events: DatabaseRow) => Promise<void>,
): Promise<void> {
  await inSpaceOfBinding(pool, binding, async (client) => {
    const membership = await getActiveSpaceMembership(client, binding.spaceId, binding.userId, { lock: "share" });
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (membership === null || events === null) return;
    const { source } = await lockEventSource(client, binding, "share");
    if (source?.id === binding.bindingId) await work(client, events);
  });
}
