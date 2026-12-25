import { isDeepStrictEqual } from "node:util";
// The calendar sync of an Event bound to a space (`calendarBinding.ts`, `boundEventPairing.ts`): which of a member's
// bound remote states still have an active binding, what a provider's change, new exception or deletion does to the
// space Event as the binding's member, and how a lost account or calendar ends its bindings. A binding applies content
// only as the `sourceOfTruth` of an owner or editor, or as their `observer` in a calendar that accepts writes when the
// copy has the space Event's own UID. A read-only copy may be the space's own feed, which is late and in UTC, and a
// merged copy with another UID is another event. Every other binding, an `attendee` one and a viewer's included, stores
// its state and writes nothing. A provider's change never writes over a member's change that waits for its push to the
// Event's source of truth: the push brings both sides together. The space side runs in the space's scope, one
// transaction per change; the member's tenant side (the stored snapshot) is the apply's own transaction.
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
import { changedEventFields } from "./eventMerge.js";
import {
  endMemberBindings,
  getSourceOfTruthBinding,
  getSpaceEventBindingById,
  listActiveMemberBindings,
  lockSourceRows,
  memberBindingKey,
  type BindingRole,
  type MemberBindingKey,
  type SpaceEventBinding,
} from "../calendarBindingStore.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "../eventRecurrenceRule.js";
import { changesDays, hasOccurrenceAt, isDayGone, isPastEvent } from "../occurrenceReset.js";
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
  getUnsentBoundEventPush,
  type UnsentBoundEventPush,
  isBoundEventPushSent,
  listPersonFields,
  recordBoundEventPushCancelled,
  recordBoundEventPushIntent,
  restartBoundSeriesDayAttempts,
} from "./boundEventPushStore.js";
import {
  dayBaseOf,
  givenBackFields,
  inOwnZone,
  mergeBaseOfDay,
  newDayBase,
  NOTHING_CHOSEN,
  ownSeriesFieldsOn,
  takenFields,
  withGiven,
  withoutChosenSince,
  waitedFields,
  type ChosenFields,
  type DayBase,
  type DayComparison,
  type DayInSpace,
} from "./boundEventDay.js";
import type { OverwrittenChange, PushedSpaceEvent } from "./boundEventOverwritten.js";
import { enqueueCalendarBoundEventPush } from "./calendarAccountSyncEnqueue.js";
import { applyMasterDeletion } from "./boundEventCancellation.js";
import type { DeletionDecision } from "./heldDeletions.js";
import { recordChange, repeatedOutcome, resumeChange, type BoundWriter } from "./boundEventSyncResume.js";
import { withoutPairedCopy } from "./boundEventCopy.js";
import { findOccurrenceItemId, trashedOccurrenceIds } from "./boundEventOccurrences.js";
import { withMergedExceptionDates } from "./eventMerge.js";
import { deleteBoundEventRemoteStatesOfCalendars, type BoundRemoteEvent } from "./calendarSyncStore.js";
import {
  awaitsMerge,
  boundProviderChanges,
  comparedFields,
  baseFieldsOf,
  createProperties,
  filledText,
  inSeriesZone,
  isHeldBack,
  isUnoffered,
  itemWhenLeftOf,
  waitedOf,
  localEventFields,
  type LeftVersion,
  REMOTE_EVENT_FIELD_KEYS,
  snapshotFields,
  snapshotOf,
} from "./remoteEventPatch.js";
import {
  besideOf,
  CLEARED_BY_EXCEPTION_KEYS,
  comparedBaseOf,
  contentOfNewItem,
  dropHeld,
  dropUnshared,
  exceptionContentPatch,
  exceptionMarks,
  exceptionPatch,
  hasOnlySeriesContent,
  isNewVersion,
  setBackPatch,
  lastFieldsOf,
  type SetBackDay,
} from "./boundEventPatch.js";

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
   * beside (`pairedCopy`). That of the exception has it only for a day which that copy had too. `isStoredVersion`: the
   * event is offered from its state, not as the provider has it now.
   */
  | { kind: "update"; live: LiveBoundEvent; event: RemoteEvent; isPairedSeries?: boolean; isStoredVersion?: true }
  /**
   * An exception of a bound series that no state joins to an item of the space; `live` is the series master's.
   * `former` is the state it has already, which names the member's own tenant: held back (`isHeldBack`) or not applied
   * yet. A pass stores one before it applies the exception (`storeNewExceptions`).
   */
  | {
      kind: "create";
      live: LiveBoundEvent;
      event: RemoteEvent;
      former?: BoundRemoteEvent | undefined;
      isStoredVersion?: true;
    }
  /**
   * A deletion. `isReset`: the remote event was an exception of a series that has the occurrence itself again at the
   * provider.
   */
  | { kind: "cancel"; live: LiveBoundEvent; isReset: boolean };

/** The state of the remote event the change is about; `undefined` for an exception that has none yet. */
export function stateOf(change: BoundChange): BoundRemoteEvent | undefined {
  return change.kind === "create" ? change.former : change.live.row;
}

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
    // An exception whose creation in the space was not stored in its state is known by its live series alone.
    const binding = (liveById.get(remoteId) ?? liveById.get(seriesRemoteId ?? remoteId))?.binding;
    if (binding === undefined) return [];
    const live = { row, binding };
    return [{ kind: "cancel", live, isReset: resets.has(remoteId) }];
  });
}

/**
 * `ended`: the binding is not active any more, or its member is no member of the space, so nothing was written.
 * `held`: the source's copy of a series master or single Event is gone and it is not known yet whether the member
 * cancelled the event (`decideDeletion`), so nothing was written.
 * `pendingPush`: a member's change of the Event waits for its push to the calendar the provider's change came from, so
 * nothing was written; the stored state must stay, for the push to meet the provider's version and merge. With `stopped`
 * an earlier run made an item of the new exception, which `state` names: that takes the place of the stored one.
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
 * `overwritten` those that got that copy's value instead of theirs or kept one that the member had changed there, which
 * the caller tells too; `movedTo` is the calendar of that copy. `follows` is set for a change of a copy that is not the Event's source: whether it was
 * `brought` into the space or only `stored`; `isSecondCopy` when that copy was paired beside the member's own source.
 * `namedBeside` says, of an exception whose state comes to name an item, whether that has only its series' content or
 * content of its own (`DayBase`). `comparedDays` are the exceptions of the member's other copy, by remote id, whose days a
 * move compared, so that their states keep no base (`withDayBase`), and `recordedIds` the events of that copy of which it
 * wrote a record (`SyncRecord`), whose states get another nonce. `resumed` is set when an earlier run had written the
 * space and stopped: the change with the state as that run would have stored it, and whether the member is still to be
 * told of a value it took.
 */
export type BoundSpaceOutcome =
  | { kind: "ended" }
  | { kind: "held" }
  /** `readsFirst`: that push had ended, so it reads the provider before it writes. */
  | { kind: "pendingPush"; readsFirst?: true; stopped?: { state: BoundRemoteEvent; isNoticeDue: boolean } }
  | { kind: "storedAnew" }
  | {
      kind: "applied";
      spaceEventId: string | null;
      heldBack?: true;
      resumePush?: true;
      /** The push that `resumePush` queues had ended, so it reads the provider before it writes. */
      readsFirst?: true;
      mergeBase?: RemoteEventFields;
      /** The space cannot take the version now: the state keeps it beside its merge base. */
      left?: LeftVersion;
      /** A version that was left changes a value the space chose since, which stays. */
      keptInSpace?: true;
      reset?: "done" | "earlier";
      lost?: PushedSpaceEvent[];
      overwritten?: OverwrittenChange[];
      movedTo?: string;
      follows?: "brought" | "stored";
      isSecondCopy?: boolean;
      namedBeside?: "series" | "content";
      comparedDays?: string[];
      recordedIds?: string[];
      resumed?: { change: BoundChange; isNoticeDue: boolean };
    };

/** The base of the day of an exception that no state joins to an item; `ownDay` is as in `BoundChangeOptions`. */
export function baseOfUnjoined(
  { live, event, former }: Extract<BoundChange, { kind: "create" }>,
  ownDay: RemoteEventFields | null,
): DayBase {
  const { recurrenceId } = event.fields;
  const known = former === undefined ? null : dayBaseOf(former);
  if (known !== null) return withGiven(known, ownDay);
  const stored = baseFieldsOf(snapshotFields(live.row.baseSnapshot));
  const given = recurrenceId === null ? stored : ownSeriesFieldsOn(stored, recurrenceId);
  return withGiven(newDayBase([given]), ownDay);
}

/** The exception is held back (`heldBackSnapshot`). */
const HELD_BACK = { kind: "applied", spaceEventId: null, heldBack: true } as const satisfies BoundSpaceOutcome;

const BOUND_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

/** Every key a sync's write of a stored Event may name, for the hooks that lock by the keys of a patch. */
const ANY_CONTENT_PATCH: Readonly<Record<string, unknown>> = Object.fromEntries(
  [
    ...REMOTE_EVENT_FIELD_KEYS,
    ...CLEARED_BY_EXCEPTION_KEYS,
    EVENT_RECURRENCE_PROPERTY_KEY,
    EVENT_RECURRENCE_END_PROPERTY_KEY,
  ].map((key) => [key, null]),
);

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
 * The change of the Event that waits for its push to `source`, the Event's active source of truth, or an `update` of it
 * whose push ended without reaching the calendar (`isEnded`); the caller holds the Event's row. A change made under an
 * earlier source reaches no calendar any more, so it keeps nothing out.
 */
export async function pendingPushTo(
  client: PoolClient,
  source: SpaceEventBinding | null,
  itemId: string,
): Promise<UnsentBoundEventPush | null> {
  const pending = source === null ? null : await getUnsentBoundEventPush(client, itemId);
  return pending?.sourceBindingId === source?.id ? pending : null;
}

export async function seriesItemIds(client: PoolClient, eventsDatabaseId: string, masterId: string): Promise<string[]> {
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
 * The item of a day, live or in the trash, as a version of the member's is compared with it: with its series and what a
 * person wrote last. `null` when there is no item.
 */
export async function dayWithChoices(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  { series, privateDetails }: { series: ItemRow; privateDetails: boolean },
): Promise<(DayInSpace & { chosen: ChosenFields }) | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  if (item === null) return null;
  const chosen = await listPersonFields(client, itemId);
  return { item: item.properties, series: series.properties, privateDetails, chosen };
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
    if (Object.keys(exceptionContentPatch(exception, item.properties, privateDetails)).length === 0) return id;
  }
  return null;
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
  wakesNoPush: boolean;
  sourceVersionOf: SourceVersionRead | undefined;
}

/** An exception of a series that no state joins to an item yet, as the source's calendar or a follower's has it. */
interface UnjoinedException {
  event: RemoteEvent;
  recurrenceId: string;
  base: DayBase;
  /** The state that holds the exception back, `null` for one that was not applied yet. */
  held: BoundRemoteEvent | null;
}

/** What `takenFields` compares the exception with. */
function comparisonOf({ base, held }: UnjoinedException, chosen: ChosenFields): DayComparison {
  return held === null ? { kind: "new", base } : { kind: "unsettled", base, row: held, chosen };
}

/**
 * Makes `itemId`, the occurrence item the space holds for the day of an exception that no state joins to it, the
 * exception of the source's provider: it takes the fields of it that `takenFields` names. Any other binding leaves the
 * item as it is, and its exception is held back while the item has only what the series gives the day. That of a second
 * copy that may write names the item instead, for a move of the source compares the days of the two copies by their items.
 *
 * While a member's change of the item waits for its push, the item keeps its content, for the push to merge with the
 * exception, and gets only what marks it as one the provider holds. A push that waits although the item only follows its series is queued
 * again, for one that runs now may have read the item before.
 */
async function takeException(
  client: PoolClient,
  events: DatabaseRow,
  binding: BoundBinding,
  itemId: string,
  exception: UnjoinedException,
  series: Record<string, unknown>,
  { mayWrite, isSource, isSecondCopy, source, wakesNoPush, sourceVersionOf }: ExceptionWriter,
): Promise<BoundSpaceOutcome> {
  const { event, recurrenceId, base, held } = exception;
  const { privateDetails } = binding;
  const applied = { kind: "applied", spaceEventId: itemId } as const;
  const item = mayWrite ? await lockLiveItem(client, events, itemId) : await liveItem(client, events.id, itemId);
  if (item === null) return applied;
  const followsSeries = hasOnlySeriesContent(item.properties, series, privateDetails);
  const unsent = mayWrite ? await pendingPushTo(client, source, item.id) : null;
  const pending = unsent !== null && keepsOut(unsent, { isSource, wakesNoPush }) ? unsent : null;
  const readsFirst = pending?.isEnded === true ? { readsFirst: true as const } : {};
  if (!isSource) {
    if (pending !== null) {
      await enqueueCalendarBoundEventPush(client, item.id);
      const chosen = held === null ? NOTHING_CHOSEN : await listPersonFields(client, item.id);
      const day = { item: item.properties, series, privateDetails, chosen };
      const itemWhenLeft = localEventFields(item.properties, await getSystemTimezone(client), true);
      const merged = { base: mergeBaseOfDay(event, base, held, day), itemWhenLeft };
      const left = await whileWaiting(merged, { item, source, privateDetails, sourceVersionOf });
      if (bringsSomething(event.fields, left)) return { ...applied, left };
    }
    if (followsSeries && !(mayWrite && isSecondCopy)) return HELD_BACK;
    return { ...applied, namedBeside: besideOf({ item: item.properties, series, privateDetails }) };
  }
  const chosen = held === null ? NOTHING_CHOSEN : await listPersonFields(client, item.id);
  if (pending !== null && !(followsSeries && chosen.size === 0)) {
    await writeBoundItem(client, events.id, item.id, exceptionMarks(recurrenceId, item.properties), binding.userId);
    const mergeBase = mergeBaseOfDay(event, base, held, { item: item.properties, series, privateDetails, chosen });
    return { ...applied, resumePush: true, mergeBase, ...readsFirst };
  }
  const day = { item: item.properties, series, privateDetails };
  const taken = takenFields(event, comparisonOf(exception, chosen), day);
  const fields = inOwnZone(event.fields, base, series);
  const isNew = held === null || isNewVersion(event, held);
  const patch = exceptionPatch({ ...event, fields }, item.properties, { privateDetails, taken, isNew });
  await writeBoundItem(client, events.id, item.id, patch, binding.userId);
  return pending === null ? applied : { ...applied, resumePush: true, ...readsFirst };
}

/**
 * The occurrence item of a bound series for a new exception of the provider: the one the space holds for the day
 * (`takeException`); else, for the source or a second copy, the trashed one whose trash waits for its push
 * (`trashedItemOf`); else, when the binding may write, a new one. The exception is held back when the binding may not
 * write, and stays so in the same version when the space gave its day up, and when it has the series in the trash. A new
 * item has what the member changed from their own series and the rest from the series of the space, keeps the provider's
 * UID and sequence, and gets every member's own values of the series, except
 * `timelineVisibility`, which a read takes from the series. The series row is locked first, so two members' syncs that
 * meet the same exception, or a sync and a member who opens the occurrence, make one item.
 */
async function createException(
  client: PoolClient,
  events: DatabaseRow,
  change: Extract<BoundChange, { kind: "create" }>,
  writer: ExceptionWriter,
  ownDay: RemoteEventFields | null,
): Promise<BoundSpaceOutcome> {
  const { row, binding } = change.live;
  const eventsDatabaseId = events.id;
  const master = await lockItemById(client, eventsDatabaseId, binding.masterEventId);
  const { event, former } = change;
  // A copy that follows reads one that a stopped run had not offered yet for the first time again.
  const isFirstRead = former !== undefined && isUnoffered(former) && !writer.isSource;
  const held = former !== undefined && isHeldBack(former) && !isFirstRead ? former : null;
  const isHeld = held !== null;
  if (master === null || master.deletedAt !== null) {
    return isHeld ? HELD_BACK : { kind: "applied", spaceEventId: null };
  }
  const base = baseOfUnjoined(change, ownDay);
  const fields = inOwnZone(event.fields, base, master.properties);
  const recurrenceId = fields.recurrenceId;
  if (recurrenceId !== null) {
    const itemId = await findOccurrenceItemId(client, eventsDatabaseId, master.id, recurrenceId);
    if (itemId !== null) {
      const exception = { event, recurrenceId, base, held };
      return takeException(client, events, binding, itemId, exception, master.properties, writer);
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
      if (!writer.isSource) {
        return { ...applied, namedBeside: "series" };
      }
      if (!isHeld) return { ...applied, resumePush: true };
      // The space never had this version, so the push of an item restored before its trash was sent merges it.
      const day = await dayWithChoices(client, eventsDatabaseId, trashedId, {
        series: master,
        privateDetails: binding.privateDetails,
      });
      return { ...applied, resumePush: true, mergeBase: mergeBaseOfDay(event, base, held, day) };
    }
  }
  if (!writer.mayWrite) return HELD_BACK;
  const isSameHeld = held !== null && !isNewVersion(event, held);
  if (isSameHeld && recurrenceId !== null && (await isDayGivenUp(client, master, dayOfStart(recurrenceId)))) {
    return HELD_BACK;
  }
  const properties = createProperties(contentOfNewItem(event, { fields, base }, master.properties, binding), master.id);
  dropUnshared(properties, false);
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
 * `null` when it is gone or trashed. A cancelled one stays as it is, and is not `newly` cancelled.
 */
export async function cancelItem(
  client: PoolClient,
  eventsDatabaseId: string,
  itemId: string,
  actingUserId: string,
): Promise<{ item: ItemRow; newly: boolean } | null> {
  const read = await liveItem(client, eventsDatabaseId, itemId);
  if (read === null) return null;
  if (read.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) {
    const item = await lockItemById(client, eventsDatabaseId, itemId);
    return item === null ? null : { item, newly: false };
  }
  const item = await updateItemWithClient(
    client,
    { databaseId: eventsDatabaseId, itemId, propertiesPatch: { [EVENT_CANCELLED_PROPERTY_KEY]: true } },
    { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_CANCELLED_PROPERTY_KEY], actingUserId },
  );
  return { item, newly: true };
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
  const waits = await leavesToPush(client, source, item.id, { isSource: true, wakesNoPush: false, mergeOfRevision });
  if (waits !== null) return waits;
  const { privateDetails } = source;
  const shown = { item: item.properties, series: series.properties, privateDetails };
  // The push of a waiting change takes the whole day back, and tells what is lost.
  const givenBack = mergeOfRevision === undefined ? givenBackFields(lastFieldsOf(row), null, shown) : null;
  await setBackToSeries(client, { item, series, day: dayOfStart(start), givenBack }, { ...binding, privateDetails });
  return { ...applied, reset: "done" };
}

/** Makes the exception's item an occurrence of its series again and forgets what the provider needed of it. */
export async function setBackToSeries(
  client: PoolClient,
  { item, series, day, givenBack }: SetBackDay,
  { userId, privateDetails }: Pick<BoundBinding, "userId" | "privateDetails">,
): Promise<void> {
  const patch = setBackPatch({ item, series, day, givenBack }, privateDetails);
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
 * Whether the member's change keeps the provider's out: one that waits does, one whose push ended only for the source
 * and only while the version has something the push has not met.
 */
function keepsOut(
  { isEnded }: UnsentBoundEventPush,
  { isSource, wakesNoPush }: { isSource: boolean; wakesNoPush: boolean },
): boolean {
  return !isEnded || (isSource && !wakesNoPush);
}

/**
 * The outcome that leaves the provider's change to the push of a member's change, which this queues again, or `null`
 * when none keeps it out; the caller holds the Event's row. A push that brings the version it merged (`mergeOfRevision`)
 * is held up only by a change made since it read the Event, whose own push merges it.
 */
async function leavesToPush(
  client: PoolClient,
  source: SpaceEventBinding | null,
  itemId: string,
  {
    isSource,
    wakesNoPush,
    mergeOfRevision,
  }: { isSource: boolean; wakesNoPush: boolean; mergeOfRevision: number | undefined },
): Promise<Extract<BoundSpaceOutcome, { kind: "pendingPush" }> | null> {
  const pending = await pendingPushTo(client, source, itemId);
  if (pending === null || pending.desiredRevision === mergeOfRevision) return null;
  if (!keepsOut(pending, { isSource, wakesNoPush })) return null;
  if (mergeOfRevision !== undefined) return { kind: "pendingPush" };
  // As a new revision, so that a push that is settling now does not end the wait for this change. Every pass comes
  // here until it settles, so its failed attempts count on.
  if (isSource) {
    await recordBoundEventPushIntent(client, itemId, pending.operation, pending.sourceBindingId, {
      keepAttempts: true,
    });
  }
  await enqueueCalendarBoundEventPush(client, itemId);
  return pending.isEnded ? { kind: "pendingPush", readsFirst: true } : { kind: "pendingPush" };
}

/**
 * Whether the version has nothing the member's side has not met: its content is that of the version the state holds, or
 * of the one a push found an Event rule refuses.
 */
function isAlreadyMet(change: BoundChange): boolean {
  if (change.kind !== "update") return false;
  const content = snapshotOf(change.event);
  const { baseSnapshot } = change.live.row;
  return (
    isDeepStrictEqual(content, withoutPairedCopy(baseSnapshot)) || isDeepStrictEqual(content, baseSnapshot.refused)
  );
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
  const mayWrite =
    membership.role !== "viewer" &&
    (isSource ||
      (admitsMember &&
        current.role === "observer" &&
        current.writable &&
        (await isSameEvent(client, events.id, binding))));
  // The setting of the binding as it is held here: it changes when the source moves to the member's other copy.
  const live = { row, binding: { ...binding, privateDetails: current.privateDetails } };
  const writer: BoundWriter = { events, source, current, isSource, mayWrite, wakesNoPush: isAlreadyMet(change) };
  const found = { ...change, live };
  const resumed = mayWrite ? await resumeChange(client, found, writer, options) : null;
  if (resumed !== null && change.kind !== "cancel" && change.isStoredVersion === true) return { kind: "storedAnew" };
  if (resumed?.isSame === true) return repeatedOutcome(client, found, resumed, writer);
  const next = resumed?.change ?? found;
  const outcome = await applyChange(client, next, writer, options);
  const recorded = { ...options, state: stateOf(change), open: resumed?.record ?? null };
  await recordChange(client, next, outcome, writer, recorded);
  // The push has to find the state of the item, which only an earlier run joined the exception to.
  const isUnjoined = stateOf(found)?.spaceTenantId !== binding.spaceId;
  if (resumed !== null && outcome.kind === "pendingPush" && isUnjoined && next.kind !== "create") {
    return { ...outcome, stopped: { state: next.live.row, isNoticeDue: resumed.record.isNoticeDue } };
  }
  if (resumed === null || outcome.kind !== "applied") return outcome;
  return { ...outcome, resumed: { change: next, isNoticeDue: resumed.record.isNoticeDue } };
}

/** One change of an exception, or of a new version of a master, under the locks of `writeInSpace`. */
async function applyChange(
  client: PoolClient,
  change: BoundChange,
  { events, source, current, isSource, mayWrite, wakesNoPush }: BoundWriter,
  options: BoundChangeOptions,
): Promise<BoundSpaceOutcome> {
  const { live } = change;
  const { row, binding } = live;
  // A push merges against what the state holds, or takes the whole day back, as of any day.
  const isPush = options.mergeOfRevision !== undefined;
  if (isSource && change.kind !== "create" && options.settleNamedDay !== undefined && !isPush) {
    const known = row.spaceTenantId === binding.spaceId ? dayBaseOf(row) : null;
    const base = known === null ? null : withGiven(known, options.ownDay ?? null);
    if (base !== null) return options.settleNamedDay(client, { events, change, base, source: current });
  }
  const applied: BoundSpaceOutcome = {
    kind: "applied",
    spaceEventId: row.spaceEventId,
    ...(isSource ? {} : { follows: "stored" }),
  };
  if (change.kind === "cancel") {
    // No item is of an exception that no state joins to one: the space may have the day from another calendar.
    if (!isSource || row.spaceEventId === binding.masterEventId) return applied;
    const reset = change.isReset ? await resetException(client, events, change, current, options) : null;
    if (reset !== null) return reset;
    if ((await lockLiveItem(client, events, row.spaceEventId)) === null) return applied;
    const { mergeOfRevision } = options;
    const push = { isSource, wakesNoPush: false, mergeOfRevision };
    const waits = await leavesToPush(client, current, row.spaceEventId, push);
    if (waits !== null) return waits;
    await cancelItem(client, events.id, row.spaceEventId, binding.userId);
    return applied;
  }
  if (change.kind === "create") {
    // The record of the pairing stays in the state after this copy became the source or another member's did.
    const isSecondCopy = !isSource && row.baseSnapshot.pairedCopy !== undefined && source?.userId === binding.userId;
    const writer = { mayWrite, isSource, isSecondCopy, source, wakesNoPush, sourceVersionOf: options.sourceVersionOf };
    const outcome = await createException(client, events, change, writer, options.ownDay ?? null);
    return isSource || outcome.kind !== "applied" ? outcome : { follows: "stored", isSecondCopy, ...outcome };
  }
  const item = mayWrite ? await lockLiveItem(client, events, row.spaceEventId) : null;
  const isException = seriesRemoteIdOf(row) !== null;
  if (item === null) {
    // A push writes nothing into a trashed item: what was made of it since, as its trash, has a push of its own.
    const { mergeOfRevision } = options;
    if (isPush) {
      const push = { isSource, wakesNoPush, mergeOfRevision };
      const waits = await leavesToPush(client, source, row.spaceEventId, push);
      if (waits !== null) return waits;
    }
    // The space takes nothing of a trashed item: its version is left until the item is back.
    const isOfSeries = isException && row.spaceEventId === binding.masterEventId;
    const trashed = mayWrite && !isPush && !isOfSeries ? await getItemById(client, events.id, row.spaceEventId) : null;
    if (trashed !== null && trashed.deletedAt !== null) {
      return { ...applied, left: await leftOf(client, change, trashed, isSource) };
    }
    return !isSource &&
      isException &&
      (await isDayWithoutItem(client, events.id, live, { source, isPairedSeries: change.isPairedSeries }))
      ? { ...HELD_BACK, follows: "stored" }
      : applied;
  }
  const push = { isSource, wakesNoPush, mergeOfRevision: options.mergeOfRevision };
  const waits = await leavesToPush(client, source, item.id, push);
  if (waits !== null) {
    if (isSource || isPush) return waits;
    const found = await leftOf(client, change, item, false);
    // Only the first leaving notes what waited.
    const known = itemWhenLeftOf(row);
    const { sourceVersionOf } = options;
    const left =
      known !== null
        ? found
        : await whileWaiting(found, { item, source, privateDetails: binding.privateDetails, sourceVersionOf });
    // A version with nothing left to bring or to tell is stored as known.
    return bringsSomething(change.event.fields, left) ? { ...applied, left } : applied;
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
  // The push of a restore, or of a change that met the member's new exception, brings a cancelled day back merged.
  const isMerged = options.mergeOfRevision !== undefined && item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  const itemWhenLeft = isPush ? null : itemWhenLeftOf(row);
  const now =
    itemWhenLeft === null ? null : localEventFields(item.properties, await getSystemTimezone(client), isException);
  const waited = waitedOf(row);
  const free =
    itemWhenLeft === null || now === null
      ? null
      : withoutChosenSince(change.event.fields, {
          base: baseFieldsOf(snapshotFields(row.baseSnapshot)),
          itemWhenLeft,
          now,
          waited,
        });
  const patch =
    isSource && isException && !isPush && free === null
      ? await settledPatch(client, events.id, change, item.properties)
      : spacePatch(live, free === null ? change.event : { ...change.event, fields: free.fields }, item.properties);
  if (isException && isMerged) patch[EVENT_CANCELLED_PROPERTY_KEY] = null;
  await writeBoundItem(client, events.id, item.id, patch, binding.userId);
  if (!isException && changesDays(change.event.fields, snapshotFields(row.baseSnapshot))) {
    // An observer's exception does not take the item over.
    const keptDays = isSource ? options.exceptionDays : undefined;
    await cancelGoneDays(client, events.id, live.binding, { source, keptDays });
  }
  const written: BoundSpaceOutcome = isSource ? applied : { ...applied, follows: "brought" };
  return free?.isKept === true ? { ...written, keptInSpace: true } : written;
}

function waitedMark(row: BoundRemoteEvent): Pick<LeftVersion, "waited"> {
  const waited = waitedOf(row);
  return waited === null ? {} : { waited };
}

/** `left`, a version left because a change of the item waits, with what that change had changed. */
async function whileWaiting(
  left: LeftVersion,
  {
    item,
    source,
    privateDetails,
    sourceVersionOf,
  }: {
    item: ItemRow;
    source: SpaceEventBinding | null;
    privateDetails: boolean;
    sourceVersionOf: SourceVersionRead | undefined;
  },
): Promise<LeftVersion> {
  const { base, itemWhenLeft } = left;
  if (itemWhenLeft === null || source === null) return left;
  const stored = (await sourceVersionOf?.(source, item)) ?? null;
  const isPrivate = privateDetails || source.privateDetails;
  return { ...left, waited: waitedFields({ item: itemWhenLeft, source: stored, base, privateDetails: isPrivate }) };
}

/** Whether the version has something to write once the item is free, or something to tell its member. */
function bringsSomething(version: RemoteEventFields, { base, itemWhenLeft, waited }: LeftVersion): boolean {
  if (itemWhenLeft === null || waited === undefined) return true;
  const { fields, isKept } = withoutChosenSince(version, { base, itemWhenLeft, now: itemWhenLeft, waited });
  // A value the item has already is none to bring, as one of a detail first seen is.
  const toWrite = new Set(changedEventFields(itemWhenLeft, fields));
  return isKept || changedEventFields(base, fields).some((key) => toWrite.has(key));
}

/** What is left of the change of `item`, live or trashed, which the space cannot take now. */
async function leftOf(
  client: PoolClient,
  { live: { row }, event }: Exclude<BoundChange, { kind: "cancel" }>,
  item: ItemRow,
  isSource: boolean,
): Promise<LeftVersion> {
  const base = comparedBaseOf(row, event.fields);
  const known = itemWhenLeftOf(row);
  if (known !== null || isSource) return { base, itemWhenLeft: known, ...waitedMark(row) };
  const isException = seriesRemoteIdOf(row) !== null;
  return { base, itemWhenLeft: localEventFields(item.properties, await getSystemTimezone(client), isException) };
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
 * the provider has an exception of, whether its item took anything of it or not.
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
    if (pending?.restoresDay && !pending.isEnded) continue;
    await cancelItem(client, eventsDatabaseId, itemId, userId);
    if (source === null || (await recordBoundEventPushCancelled(client, itemId, source.id)) === null) continue;
    await enqueueCalendarBoundEventPush(client, itemId);
  }
}

/**
 * What the item takes from the next version of the source's exception that a pass has settled before. Any other version
 * makes the item the live exception again.
 */
async function settledPatch(
  client: PoolClient,
  eventsDatabaseId: string,
  { live, event }: Extract<BoundChange, { kind: "update" }>,
  current: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { row, binding } = live;
  const { privateDetails } = binding;
  const series = (await liveItem(client, eventsDatabaseId, binding.masterEventId))?.properties ?? {};
  const stored = comparedFields(row.baseSnapshot, event, current, false);
  const comparison = { kind: "settled", stored } as const;
  const taken = takenFields(event, comparison, { item: current, series, privateDetails });
  const fields = inSeriesZone(event.fields, series);
  return exceptionPatch({ ...event, fields }, current, { privateDetails, taken, isNew: true });
}

/**
 * Runs `work` in one transaction of the space as the member, again from the start when the Event's source
 * moved under it or a deadlock ended it; `null` when the user is no active member. The role that opens the scope is read
 * first, and the scope refuses to open when the membership ended since.
 */
export async function inSpaceAsMember<T>(
  pool: Pool,
  binding: Pick<BoundBinding, "spaceId" | "userId">,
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
  base: DayBase;
  source: SpaceEventBinding;
}

export type SourceVersionRead = (source: SpaceEventBinding, item: ItemRow) => Promise<RemoteEventFields | null>;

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
  /** The stored version of the source's copy of the item, `null` when it cannot be told (`readSourceVersion`). */
  sourceVersionOf?: SourceVersionRead | undefined;
  /**
   * What becomes of the Event whose source's copy is deleted while no other copy of the member's is bound to it, by the
   * Event's UID; without it the deletion is held. It must read in a transaction of its own that waits for no lock.
   */
  decideDeletion?: (eventUid: string | null) => Promise<DeletionDecision>;
  /**
   * Runs in the space's transaction after a deletion made the member's other copy the Event's source, before any item is
   * locked: writes what the member changed with the move and leaves the waiting changes to that copy's calendar.
   */
  carryMove?: (
    client: PoolClient,
    move: CopyMove,
  ) => Promise<Pick<AppliedChange, "lost" | "overwritten" | "comparedDays" | "recordedIds">>;
  /**
   * Runs instead of the change when it is of a day marked with its base (`withDayBase`) and the copy is the Event's source
   * by now, under the locks of the change and before any item is locked.
   */
  settleNamedDay?: (client: PoolClient, day: NamedDay) => Promise<BoundSpaceOutcome>;
  /** For a series: the days the calendar has an exception of, those the same pass brings included. */
  exceptionDays?: ReadonlySet<string>;
  /** For an exception: what the member's own series gives its day by now, `null` when that is not known. */
  ownDay?: RemoteEventFields | null;
  /** For an exception that has a state of its own: that of the member's series. */
  ownSeries?: BoundRemoteEvent | null;
  /** The change takes a value that waited for its push, which the caller tells the member once the state is stored. */
  takesWaiting?: boolean;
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
  const outcome = await inSpaceAsMember(pool, change.live.binding, (client) => writeInSpace(client, change, options));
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
  await inSpaceAsMember(pool, binding, (client) => restartBoundSeriesDayAttempts(client, binding.masterEventId));
}

/** `work` under the locks a sync's write takes before the items, while the binding is the Event's source. */
async function underSource(
  pool: Pool,
  binding: BoundBinding,
  work: (client: PoolClient, events: DatabaseRow) => Promise<void>,
): Promise<void> {
  await inSpaceAsMember(pool, binding, async (client) => {
    const membership = await getActiveSpaceMembership(client, binding.spaceId, binding.userId, { lock: "share" });
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    if (membership === null || events === null) return;
    const { source } = await lockEventSource(client, binding, "share");
    if (source?.id === binding.bindingId) await work(client, events);
  });
}
