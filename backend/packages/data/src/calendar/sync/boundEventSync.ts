// The calendar sync of an Event bound to a space (`calendarBinding.ts`, `boundEventPairing.ts`): which of a member's
// bound remote states still have an active binding, what a provider's change, new exception or deletion does to the
// space Event as the binding's member, and how a lost account or calendar ends its bindings. A binding applies content
// only as the `sourceOfTruth` or an `observer` of an owner or editor; an `attendee` binding and every binding of a
// viewer store their state and write nothing. The space side runs in the space's scope, one transaction per change;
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
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import {
  endAllEventBindings,
  endMemberBindings,
  endSpaceEventBindingsById,
  getSpaceEventBindingById,
  listActiveMemberBindings,
  memberBindingKey,
  type BindingRole,
  type MemberBindingKey,
  type SpaceEventBinding,
} from "../calendarBindingStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../eventOccurrenceId.js";
import {
  clearsRecurrenceReplacedByProviderRule,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../syncedEventFields.js";
import type { RemoteEvent } from "./adapter.js";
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
 * `ended`: the binding is not active any more, or its member is no member of the space, so nothing was written.
 * `applied`: the space holds what the change asks; `spaceEventId` is the space Event of a created exception, `null`
 * when nothing was created because the series is gone from the space.
 */
export type BoundSpaceOutcome = { kind: "ended" } | { kind: "applied"; spaceEventId: string | null };

const BOUND_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY] as const;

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
  for (const key of Object.keys(patch)) {
    if (isDeepStrictEqual(current[key] ?? null, patch[key])) delete patch[key];
  }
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

/** The live occurrence item of a series that replaces the start `recurrenceId`; `null` when there is none. */
export async function findOccurrenceItemId(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  recurrenceId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties @> $2::jsonb
      ORDER BY id
      LIMIT 1`,
    [eventsDatabaseId, JSON.stringify({ [EVENT_SERIES_ID_PROPERTY_KEY]: seriesId, recurrenceId })],
  );
  return rows[0]?.id ?? null;
}

/**
 * The occurrence item of a bound series for a new exception of the provider: the one the space holds for the same
 * `recurrenceId`, else, when the binding may write, a new one that keeps the provider's UID and sequence. The series
 * row is locked first, so two members' syncs that meet the same exception make one item.
 */
async function createException(
  client: PoolClient,
  eventsDatabaseId: string,
  change: Extract<BoundChange, { kind: "create" }>,
  mayWrite: boolean,
): Promise<string | null> {
  const { row, binding } = change.live;
  const master = await liveItem(client, eventsDatabaseId, binding.masterEventId);
  if (master === null) return null;
  await lockItemById(client, eventsDatabaseId, master.id);
  const { event } = change;
  const recurrenceId = event.fields.recurrenceId;
  const existing =
    recurrenceId === null ? null : await findOccurrenceItemId(client, eventsDatabaseId, master.id, recurrenceId);
  if (existing !== null) return existing;
  if (!mayWrite) return null;
  const properties = createProperties(event.fields, binding.masterEventId);
  dropUnshared(properties, binding.privateDetails);
  const icalUid = text(event.icalUid) ?? text(master.properties.icalUid);
  if (icalUid !== null) properties.icalUid = icalUid;
  properties.icalSequence =
    typeof event.sequence === "number" && Number.isSafeInteger(event.sequence) && event.sequence >= 0
      ? event.sequence
      : 0;
  const { item } = await createItemReportingReplay(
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

async function writeInSpace(client: PoolClient, change: BoundChange): Promise<BoundSpaceOutcome> {
  const { binding, row } = change.live;
  const membership = await getActiveSpaceMembership(client, binding.spaceId, binding.userId, { lock: "share" });
  if (membership === null) return { kind: "ended" };
  const current = await getSpaceEventBindingById(client, binding.spaceId, binding.bindingId, { lock: "share" });
  if (current?.state !== "active" || current.userId !== binding.userId) return { kind: "ended" };
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("The space has no Events database");
  const mayWrite = membership.role !== "viewer" && current.role !== "attendee";
  if (change.kind === "cancel") {
    const isException = seriesRemoteIdOf(row) !== null;
    if (current.role === "sourceOfTruth") {
      await cancelEvent(client, events.id, change);
    } else if (!isException) {
      await endSpaceEventBindingsById(client, binding.spaceId, [binding.bindingId]);
    }
    return { kind: "applied", spaceEventId: row.spaceEventId };
  }
  // The choice of the binding as it is held here, which a repeated attach may have changed since the pass read it.
  const live = { row, binding: { ...binding, privateDetails: current.privateDetails } };
  if (change.kind === "create") {
    return {
      kind: "applied",
      spaceEventId: await createException(client, events.id, { ...change, live }, mayWrite),
    };
  }
  const item = mayWrite ? await liveItem(client, events.id, row.spaceEventId) : null;
  if (item !== null) {
    const patch = spacePatch({ ...change, live }, item.properties);
    if (Object.keys(patch).length > 0) {
      await updateItemWithClient(
        client,
        { databaseId: events.id, itemId: item.id, propertiesPatch: patch },
        { writer: CALENDAR_SYNC_WRITER, allowedSystemKeys: BOUND_SYSTEM_KEYS, actingUserId: binding.userId },
      );
    }
  }
  return { kind: "applied", spaceEventId: row.spaceEventId };
}

/**
 * Applies one change to the space Event as the binding's member and the calendar sync, in one transaction of the
 * space under a share lock on the member's membership and then on the binding, in the order a membership change
 * takes them, so a membership change waits for the write or finds nothing to write. The role that opens the scope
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
