// The calendar sync of an Event bound to a space (`calendarBinding.ts`, `boundEventPairing.ts`): which of a member's
// bound remote states still have an active binding, what a provider's change, new exception or deletion does to the
// space Event as the binding's member, and how a lost account or calendar ends its bindings. A binding applies content
// only as the `sourceOfTruth` of an owner or editor, or as their `observer` in a calendar that accepts writes when the
// copy has the space Event's own UID. A read-only copy may be the space's own feed, which is late and in UTC, and a
// merged copy with another UID is another event. Every other binding, an `attendee` one and a viewer's included, stores
// its state and writes nothing. The space side runs in the space's scope, one transaction per change;
// the member's tenant side (the stored snapshot) is the apply's own transaction.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { getItemById, lockItemById } from "../../chokePoint/itemsStore.js";
import { createItemReportingReplay, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../../chokePoint/relationsStore.js";
import { CALENDAR_SYNC_WRITER } from "../../chokePoint/writerKind.js";
import { getTenantUserId } from "../../auth/usersStore.js";
import { withTransaction } from "../../db/pool.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../../types.js";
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
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  readEventTimeZone,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import { TIMELINE_VISIBILITY_KEY } from "../timelineVisibilityKeys.js";
import type { RemoteEvent, RemoteEventFields } from "./adapter.js";
import { deleteBoundEventRemoteStatesOfCalendars, type BoundRemoteEvent } from "./calendarSyncStore.js";
import { createProperties, providerChanges, snapshotFields } from "./remoteEventPatch.js";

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
export function seriesRemoteIdOf(row: BoundRemoteEvent): string | null {
  const value = row.baseSnapshot.seriesRemoteId;
  return typeof value === "string" ? value : null;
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
        masterUid: text(master.baseSnapshot.icalUid),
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
  | { kind: "update"; live: LiveBoundEvent; event: RemoteEvent }
  /** A new exception of a bound series; `live` is the series master's. */
  | { kind: "create"; live: LiveBoundEvent; event: RemoteEvent }
  | { kind: "cancel"; live: LiveBoundEvent };

/**
 * The cancellations of a calendar's `deletions` among its live bound events. An exception whose series is deleted too
 * has none: the series' own one decides what becomes of the exceptions, and deletes their states.
 */
export function boundCancellations(
  liveById: ReadonlyMap<string, LiveBoundEvent>,
  deletions: readonly string[],
): BoundChange[] {
  const deleted = new Set(deletions);
  return deletions.flatMap((remoteId): BoundChange[] => {
    const live = liveById.get(remoteId);
    if (live === undefined) return [];
    const seriesRemoteId = seriesRemoteIdOf(live.row);
    if (seriesRemoteId !== null && deleted.has(seriesRemoteId)) return [];
    return [{ kind: "cancel", live }];
  });
}

/**
 * `ended`: the binding is not active any more, or its member is no member of the space, so nothing was written.
 * `applied`: the space holds what the change asks; `spaceEventId` is the space Event of a created exception, `null`
 * when nothing was created because the series is gone from the space.
 */
export type BoundSpaceOutcome = { kind: "ended" } | { kind: "applied"; spaceEventId: string | null };

const BOUND_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

/** What the source's exception clears on an item it takes: the item's own day and an earlier cancellation. */
const CLEARED_BY_EXCEPTION_KEYS = [EVENT_CANCELLED_PROPERTY_KEY, EVENT_OCCURRENCE_DATE_PROPERTY_KEY] as const;

/** The member's own values, which are personal in a space, and what a private binding never reads. */
const PERSONAL_FIELD_KEYS = ["alertMinutes"] as const;
const PRIVATE_DETAIL_KEYS = ["description", "url"] as const;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function dropUnshared(properties: Record<string, unknown>, privateDetails: boolean): void {
  for (const key of PERSONAL_FIELD_KEYS) delete properties[key];
  if (privateDetails) for (const key of PRIVATE_DETAIL_KEYS) delete properties[key];
}

/** The fields to write to the space Event: what the provider changed, that the Event does not hold already. */
function spacePatch(
  change: Extract<BoundChange, { kind: "update" }>,
  current: Record<string, unknown>,
): Record<string, unknown> {
  const { row, binding } = change.live;
  const patch = providerChanges(change.event.fields, snapshotFields(row.baseSnapshot), seriesRemoteIdOf(row) !== null);
  dropUnshared(patch, binding.privateDetails);
  if (Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) {
    Object.assign(patch, clearsRecurrenceReplacedByProviderRule(current));
  }
  dropHeld(patch, current);
  return patch;
}

function dropHeld(patch: Record<string, unknown>, current: Record<string, unknown>): void {
  for (const key of Object.keys(patch)) {
    if (isDeepStrictEqual(current[key] ?? null, patch[key])) delete patch[key];
  }
}

/**
 * A timed exception without a zone is wall clock in the zone of its series, which the space series names although the
 * provider does not: the space's own zone may be another.
 */
function inSeriesZone(fields: RemoteEventFields, series: Record<string, unknown>): RemoteEventFields {
  if (fields.timeFrom === null || fields.timeZone !== null) return fields;
  return { ...fields, timeZone: readEventTimeZone(series) ?? null };
}

/** What makes `current`, the item the space holds for the day, the source's exception with `fields`. */
function exceptionPatch(
  fields: RemoteEventFields,
  current: Record<string, unknown>,
  privateDetails: boolean,
): Record<string, unknown> {
  const patch: Record<string, unknown> = providerChanges(fields, current, true);
  dropUnshared(patch, privateDetails);
  for (const key of CLEARED_BY_EXCEPTION_KEYS) patch[key] = null;
  dropHeld(patch, current);
  return patch;
}

async function liveItem(client: PoolClient, eventsDatabaseId: string, itemId: string): Promise<ItemRow | null> {
  const item = await getItemById(client, eventsDatabaseId, itemId);
  return item === null || item.deletedAt !== null ? null : item;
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

/**
 * The live occurrence item of a series for the day of `recurrenceId`: the one that names exactly this start, else one
 * whose `occurrenceDate` or start is that day. A series has one occurrence a day, so its item is found by the day also
 * after the series' start time changed.
 */
async function findOccurrenceItemId(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  recurrenceId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2
        AND (properties->>'occurrenceDate' = $3 OR left(properties->>'recurrenceId', 10) = $3)
      ORDER BY properties->>'recurrenceId' IS NOT DISTINCT FROM $4 DESC, id
      LIMIT 1`,
    [eventsDatabaseId, seriesId, recurrenceId.slice(0, 10), recurrenceId],
  );
  return rows[0]?.id ?? null;
}

/**
 * The occurrence item of a bound series for a new exception of the provider: the one the space holds for the day, which
 * the `sourceOfTruth` makes the provider's exception and any other binding leaves as it is; else, when the binding may
 * write, a new one that keeps the provider's UID and sequence and gets every member's own values of the series, except
 * `timelineVisibility`, which a read takes from the series. The series row is locked first, so two members' syncs that
 * meet the same exception, or a sync and a member who opens the occurrence, make one item.
 */
async function createException(
  client: PoolClient,
  eventsDatabaseId: string,
  change: Extract<BoundChange, { kind: "create" }>,
  { mayWrite, isSource }: { mayWrite: boolean; isSource: boolean },
): Promise<string | null> {
  const { row, binding } = change.live;
  const master = await lockItemById(client, eventsDatabaseId, binding.masterEventId);
  if (master === null || master.deletedAt !== null) return null;
  const { event } = change;
  const fields = inSeriesZone(event.fields, master.properties);
  const recurrenceId = fields.recurrenceId;
  const existing =
    recurrenceId === null ? null : await findOccurrenceItemId(client, eventsDatabaseId, master.id, recurrenceId);
  if (existing !== null) {
    const item = mayWrite && isSource ? await liveItem(client, eventsDatabaseId, existing) : null;
    if (item !== null) {
      const patch = exceptionPatch(fields, item.properties, binding.privateDetails);
      await writeBoundItem(client, eventsDatabaseId, item.id, patch, binding.userId);
    }
    return existing;
  }
  if (!mayWrite) return null;
  const properties = createProperties(fields, binding.masterEventId);
  dropUnshared(properties, binding.privateDetails);
  const icalUid = text(event.icalUid) ?? text(master.properties.icalUid);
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
  return item.id;
}

/**
 * The provider deleted the Event of a `sourceOfTruth` binding: marks the space Event `cancelled`, and for a series
 * master or a single Event also the exceptions of the series, and ends every binding of the Event. The Events stay; a
 * repeat writes nothing more.
 */
async function cancelEvent(
  client: PoolClient,
  eventsDatabaseId: string,
  change: Extract<BoundChange, { kind: "cancel" }>,
): Promise<void> {
  const { row, binding } = change.live;
  const isException = seriesRemoteIdOf(row) !== null;
  const ids = isException
    ? [row.spaceEventId]
    : [row.spaceEventId, ...(await seriesItemIds(client, eventsDatabaseId, row.spaceEventId))];
  for (const itemId of ids) {
    const item = await liveItem(client, eventsDatabaseId, itemId);
    if (item === null || item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) continue;
    await updateItemWithClient(
      client,
      { databaseId: eventsDatabaseId, itemId, propertiesPatch: { [EVENT_CANCELLED_PROPERTY_KEY]: true } },
      { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: [EVENT_CANCELLED_PROPERTY_KEY], actingUserId: binding.userId },
    );
  }
  if (!isException) await endAllEventBindings(client, binding.spaceId, binding.masterEventId);
}

/** Writes `patch` as the calendar sync acting for the member; an empty one writes nothing. */
async function writeBoundItem(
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
 * the Event, unless the member holds another writable copy of it: they moved it between their own calendars, and that
 * copy's binding becomes the source. Another member's copy never takes over here, as that would hide a cancellation.
 * Seen through any other binding, only that binding ends.
 *
 * The caller holds the member's membership. The Event's `sourceOfTruth` rows come next, then for a cancellation its
 * other active bindings, before any item: a member's sync holds its binding while it waits for the item.
 */
async function applyMasterDeletion(
  client: PoolClient,
  eventsDatabaseId: string,
  change: Extract<BoundChange, { kind: "cancel" }>,
): Promise<BoundSpaceOutcome> {
  const { binding, row } = change.live;
  const { spaceId, masterEventId } = binding;
  await lockSourceRows(client, spaceId, [masterEventId]);
  const current = await getSpaceEventBindingById(client, spaceId, binding.bindingId);
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  if (current.role !== "sourceOfTruth") {
    await endSpaceEventBindingsById(client, spaceId, [current.id]);
  } else if (!(await moveSourceToOwnCopy(client, spaceId, masterEventId, current))) {
    await lockActiveEventBindings(client, spaceId, masterEventId);
    await cancelEvent(client, eventsDatabaseId, change);
  }
  return { kind: "applied", spaceEventId: row.spaceEventId };
}

/**
 * Holds what the write of an Event's content relies on besides the member's own binding: the membership of the member
 * whose calendar is the Event's source, then the source binding, the order `boundEventWriteGuard.ts` takes them in
 * before the write locks the item. They come before the member's own binding, as a cancellation holds the source row
 * when it asks for the others.
 */
async function lockSourceForContent(client: PoolClient, binding: BoundBinding): Promise<void> {
  const source = await getSourceOfTruthBinding(client, binding.spaceId, binding.masterEventId);
  if (source === null) return;
  if (source.userId !== null && source.userId !== binding.userId) {
    await getCalendarWriteThrough(client, binding.spaceId, source.userId, { lock: "share" });
  }
  await getSourceOfTruthBinding(client, binding.spaceId, binding.masterEventId, { lock: "share" });
}

/** Whether the copy an `observer` binding follows is the space Event itself: it has the UID of the Event's master. */
async function isSameEvent(client: PoolClient, eventsDatabaseId: string, binding: BoundBinding): Promise<boolean> {
  if (binding.masterUid == null) return false;
  const master = await getItemById(client, eventsDatabaseId, binding.masterEventId);
  return master?.properties.icalUid === binding.masterUid;
}

async function writeInSpace(client: PoolClient, change: BoundChange): Promise<BoundSpaceOutcome> {
  const { binding, row } = change.live;
  const membership = await getActiveSpaceMembership(client, binding.spaceId, binding.userId, { lock: "share" });
  if (membership === null) return { kind: "ended" };
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("The space has no Events database");
  if (change.kind === "cancel" && seriesRemoteIdOf(row) === null) {
    return applyMasterDeletion(client, events.id, change);
  }
  if (change.kind === "create") await lockMembersWithValues(client, binding.masterEventId);
  if (change.kind !== "cancel") await lockSourceForContent(client, binding);
  const current = await getSpaceEventBindingById(client, binding.spaceId, binding.bindingId, { lock: "share" });
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  const isSource = current.role === "sourceOfTruth";
  if (change.kind === "cancel") {
    if (isSource) await cancelEvent(client, events.id, change);
    return { kind: "applied", spaceEventId: row.spaceEventId };
  }
  const mayWrite =
    membership.role !== "viewer" &&
    (isSource || (current.role === "observer" && current.writable && (await isSameEvent(client, events.id, binding))));
  // The choice of the binding as it is held here, which a repeated attach may have changed since the pass read it.
  const live = { row, binding: { ...binding, privateDetails: current.privateDetails } };
  if (change.kind === "create") {
    return {
      kind: "applied",
      spaceEventId: await createException(client, events.id, { ...change, live }, { mayWrite, isSource }),
    };
  }
  const item = mayWrite ? await liveItem(client, events.id, row.spaceEventId) : null;
  if (item !== null) {
    const patch = spacePatch({ ...change, live }, item.properties);
    await writeBoundItem(client, events.id, item.id, patch, binding.userId);
  }
  return { kind: "applied", spaceEventId: row.spaceEventId };
}

/**
 * Applies one change to the space Event as the binding's member and the calendar sync, in one transaction of the
 * space under a share lock on the member's membership and then on the binding, in the order a membership change
 * takes them, so a membership change waits for the write or finds nothing to write. The deletion of a series master or
 * single Event holds the Event's `sourceOfTruth` rows `FOR UPDATE` instead. The role that opens the scope
 * is read first; the write re-reads it under the lock. Call it with no transaction open.
 */
export async function applyBoundChangeInSpace(pool: Pool, change: BoundChange): Promise<BoundSpaceOutcome> {
  const { binding } = change.live;
  const membership = await runDetachedAsSystem("calendar-bound-sync", () =>
    getActiveSpaceMembership(pool, binding.spaceId, binding.userId),
  );
  if (membership === null) return { kind: "ended" };
  return runDetachedAsSystem("calendar-bound-sync", () =>
    runInSpace(binding.spaceId, { userId: binding.userId, role: membership.role }, () =>
      withTransaction(pool, (client) => writeInSpace(client, change)),
    ),
  );
}
