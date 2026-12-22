// Moves an Event of a member's internet account calendar into a space and binds it to that calendar as its source of
// truth. The attach runs one transaction per tenant, in sequence: it reads and checks the Event in the member's
// personal tenant, creates the space Event and its binding in the space, then moves the Event's remote state to
// `bound_event_remote_state` and removes the personal Event for good. Every write is the `calendarBinding` system
// writer's, so none reaches the provider. A retry after a failure between the scopes finds the space Events by the
// idempotency key of the personal Events they came from and finishes the move.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemReportingReplay, updateItemWithClient } from "../chokePoint/itemWrites.js";
import {
  findIdempotentReplay,
  getItemById,
  lockItemById,
  lockItemForShare,
  lockTrashedItemBefore,
} from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../chokePoint/relationsStore.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { spaceReadOnlyError, withTransaction } from "../db/pool.js";
import { hasPageContent, hasPageContentLocked } from "../docs/pageContent.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import type { ItemRow } from "../types.js";
import {
  eventKeepsDetailsPrivate,
  getSourceOfTruthBinding,
  insertActiveSpaceEventBinding,
  setEventPrivateDetails,
} from "./calendarBindingStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, parseOccurrenceId } from "./eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "./eventRecurrenceRule.js";
import { enqueueCalendarSpaceEventPairing } from "./sync/calendarAccountSyncEnqueue.js";
import {
  bindEventRemoteStates,
  getEventRemoteState,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "./sync/calendarSyncStore.js";
import { SYNCED_EVENT_PROPERTY_KEYS } from "./syncedEventFields.js";

export const EVENT_NOT_ATTACHABLE_REASONS = [
  "notAccountCalendar",
  "readOnlyCalendar",
  "invitation",
  "linkedContent",
] as const;

export type EventNotAttachableReason = (typeof EVENT_NOT_ATTACHABLE_REASONS)[number];

export interface AttachEventToSpaceInput {
  userId: string;
  /** An Event, or the id of an occurrence or exception of a series, which attaches the series. */
  eventId: string;
  spaceId: string;
  projectId: string | null;
  privateDetails: boolean;
}

export interface AttachEventToSpaceResult {
  spaceId: string;
  /** The space Event: the series master for a series. */
  eventId: string;
}

/** The properties that are the Event's shared content; the same keys move to the space Event when they are set. */
const SHARED_CONTENT_KEYS = [
  "name",
  "type",
  "date",
  "endDate",
  "timeFrom",
  "timeTo",
  "place",
  "url",
  "description",
  "timeZone",
  "recurrenceRule",
  "exceptionDates",
  EVENT_RECURRENCE_PROPERTY_KEY,
  EVENT_RECURRENCE_END_PROPERTY_KEY,
] as const;

/** Never copied to a space Event on a private attach; the member keeps them as their private note. */
const PRIVATE_DETAIL_KEYS = ["description", "url"] as const;

/** The values of an Event that become the member's personal values in the space. */
const PERSONAL_VALUE_KEYS = ["alertMinutes", "travelMinutes"] as const;

/** The provider's own identity, taken from the base snapshot and written by the binding. */
const IDENTITY_KEYS = ["icalUid", "icalSequence"] as const;

const BINDING_SYSTEM_KEYS = [...SYNCED_EVENT_PROPERTY_KEYS, EVENT_SERIES_ID_PROPERTY_KEY, ...IDENTITY_KEYS] as const;

/** An Event of the personal tenant with the remote state that makes it an Event of an account calendar. */
interface PlannedEvent {
  item: ItemRow;
  remoteId: string;
  baseSnapshot: Record<string, unknown>;
}

interface AttachPlan {
  /** The account calendar all the Events are in. */
  calendarItemId: string;
  master: PlannedEvent;
  /** The series' live exceptions, by id. */
  exceptions: PlannedEvent[];
}

function notAttachable(reason: EventNotAttachableReason): ConflictError {
  return new ConflictError("The event cannot be attached to a space", { reason }, "event_not_attachable");
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** The series master an Event id stands for: the id itself, or the series of an occurrence or exception. */
async function resolveMaster(client: PoolClient, eventsDatabaseId: string, eventId: string): Promise<ItemRow> {
  const occurrence = parseOccurrenceId(eventId);
  const found = await getItemById(client, eventsDatabaseId, occurrence?.seriesId ?? eventId);
  if (found === null || found.deletedAt !== null) throw new NotFoundError("Not found");
  const seriesId = found.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string") return found;
  const series = await getItemById(client, eventsDatabaseId, seriesId);
  if (series === null || series.deletedAt !== null) throw new NotFoundError("Not found");
  return series;
}

export async function listLiveExceptionIds(
  client: PoolClient,
  eventsDatabaseId: string,
  masterId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$3 = $2
      ORDER BY id`,
    [eventsDatabaseId, masterId, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map((row) => row.id);
}

/** Whether any Event of `eventIds` has an edge on the relation `propertyKey` of `databaseId`, from either side. */
async function hasEdges(
  client: PoolClient,
  databaseId: string,
  propertyKey: string,
  eventIds: string[],
): Promise<boolean> {
  const property = await getPropertyByKey(client, databaseId, propertyKey);
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!property || !definition) throw new Error(`The '${propertyKey}' relation is missing`);
  return (await listRelationsForItems(client, definition.id, eventIds)).length > 0;
}

const LINKED_CONTENT_KEYS = ["transcript", "actionItems", "hostedTasks", "completedTasks", "files"] as const;

/** Whether any Event of `eventIds` has a transcript, action items, hosted or completed tasks, files or page content. */
export async function hasLinkedContent(
  client: PoolClient,
  eventsDatabaseId: string,
  eventIds: string[],
): Promise<boolean> {
  for (const key of LINKED_CONTENT_KEYS) {
    if (await hasEdges(client, eventsDatabaseId, key, eventIds)) return true;
  }
  return hasPageContent(client, eventIds);
}

/**
 * Reads the Event and its live exceptions with their remote states and refuses what cannot be attached, in the order
 * of `EVENT_NOT_ATTACHABLE_REASONS`.
 */
async function readAttachPlan(client: PoolClient, ids: CalendarSyncIds, eventId: string): Promise<AttachPlan> {
  const item = await resolveMaster(client, ids.eventsDatabaseId, eventId);
  const remote = await getEventRemoteState(client, item.id);
  if (remote === null) throw notAttachable("notAccountCalendar");
  const master: PlannedEvent = { item, remoteId: remote.remoteId, baseSnapshot: remote.baseSnapshot };
  const exceptions: PlannedEvent[] = [];
  for (const id of await listLiveExceptionIds(client, ids.eventsDatabaseId, item.id)) {
    const exception = await getItemById(client, ids.eventsDatabaseId, id);
    const exceptionRemote = await getEventRemoteState(client, id);
    if (exception === null || exceptionRemote?.calendarItemId !== remote.calendarItemId) {
      throw notAttachable("notAccountCalendar");
    }
    exceptions.push({
      item: exception,
      remoteId: exceptionRemote.remoteId,
      baseSnapshot: exceptionRemote.baseSnapshot,
    });
  }
  const calendar = await getItemById(client, ids.calendarsDatabaseId, remote.calendarItemId);
  const onCalendar = (await listRelationsForItems(client, ids.calendarEventsRelationDefinitionId, [item.id])).some(
    (edge) => edge.itemA === remote.calendarItemId || edge.itemB === remote.calendarItemId,
  );
  if (calendar === null || calendar.properties.kind !== "account" || !onCalendar) {
    throw notAttachable("notAccountCalendar");
  }
  if (calendar.properties.readOnly === true) throw notAttachable("readOnlyCalendar");
  const allIds = [item.id, ...exceptions.map((exception) => exception.item.id)];
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  if (invitations !== null && (await hasEdges(client, invitations.id, "event", allIds))) {
    throw notAttachable("invitation");
  }
  if (await hasLinkedContent(client, ids.eventsDatabaseId, allIds)) throw notAttachable("linkedContent");
  return { calendarItemId: remote.calendarItemId, master, exceptions };
}

interface SpaceEventContent {
  properties: Record<string, unknown>;
  personalValues: Record<string, unknown>;
}

/** What the space Event of `planned` holds and the values the member keeps as their own. */
function spaceEventContent(
  planned: PlannedEvent,
  spaceMasterId: string | null,
  privateDetails: boolean,
): SpaceEventContent {
  const { item, baseSnapshot } = planned;
  const properties: Record<string, unknown> = {};
  for (const key of SHARED_CONTENT_KEYS) {
    if (privateDetails && (PRIVATE_DETAIL_KEYS as readonly string[]).includes(key)) continue;
    const value = item.properties[key];
    if (value !== undefined && value !== null) properties[key] = value;
  }
  if (spaceMasterId !== null) {
    properties[EVENT_SERIES_ID_PROPERTY_KEY] = spaceMasterId;
    const recurrenceId = item.properties.recurrenceId;
    if (recurrenceId !== undefined && recurrenceId !== null) properties.recurrenceId = recurrenceId;
  }
  const sequence = baseSnapshot.sequence ?? item.properties.icalSequence;
  properties.icalUid = text(baseSnapshot.icalUid) ?? item.properties.icalUid;
  properties.icalSequence =
    typeof sequence === "number" && Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : 0;

  const personalValues: Record<string, unknown> = {};
  for (const key of PERSONAL_VALUE_KEYS) {
    const value = item.properties[key];
    if (typeof value === "number") personalValues[key] = value;
  }
  if (privateDetails) {
    const note = [text(item.properties.description), text(item.properties.url)]
      .filter((part) => part !== null)
      .join("\n");
    if (note !== "") personalValues.privateNote = note;
  }
  return { properties, personalValues };
}

interface SpaceWrite {
  planned: PlannedEvent;
  spaceEventId: string;
}

const spaceEventKey = (personalEventId: string): string => `calendarBinding:${personalEventId}`;

/**
 * Creates the space Event under the idempotency key of its personal Event. An Event that already exists (a retry) gets
 * the content the personal Event holds now, so the copy is as fresh as the attach that finishes.
 */
async function ensureSpaceEvent(
  client: PoolClient,
  input: {
    eventsDatabaseId: string;
    userId: string;
    planned: PlannedEvent;
    content: SpaceEventContent;
  },
): Promise<string> {
  const { eventsDatabaseId, userId, planned, content } = input;
  const options = { writer: CALENDAR_BINDING_WRITER, allowedSystemKeys: BINDING_SYSTEM_KEYS, actingUserId: userId };
  const { item, created } = await createItemReportingReplay(
    client,
    {
      databaseId: eventsDatabaseId,
      properties: content.properties,
      idempotencyKey: spaceEventKey(planned.item.id),
    },
    options,
  );
  if (!created) {
    const patch: Record<string, unknown> = {};
    for (const key of [...SHARED_CONTENT_KEYS, "recurrenceId"]) {
      const next = content.properties[key] ?? null;
      if (!isDeepStrictEqual(item.properties[key] ?? null, next)) patch[key] = next;
    }
    if (Object.keys(patch).length > 0) {
      await updateItemWithClient(
        client,
        { databaseId: eventsDatabaseId, itemId: item.id, propertiesPatch: patch },
        options,
      );
    }
  }
  if (Object.keys(content.personalValues).length > 0) {
    await setPersonalValuesWithClient(
      client,
      { itemId: item.id, values: content.personalValues },
      { writer: CALENDAR_BINDING_WRITER, actingUserId: userId },
    );
  }
  return item.id;
}

/**
 * Clears what a private attach keeps out of the space from the live occurrence items of the series that the attach does
 * not write: an exception the provider has removed since a public attempt, or one that another member's sync created.
 */
async function clearPrivateDetailsOfOtherExceptions(
  client: PoolClient,
  eventsDatabaseId: string,
  userId: string,
  seriesId: string,
  writes: readonly SpaceWrite[],
): Promise<void> {
  const written = new Set(writes.map((write) => write.spaceEventId));
  for (const itemId of await listLiveExceptionIds(client, eventsDatabaseId, seriesId)) {
    if (written.has(itemId)) continue;
    const item = await getItemById(client, eventsDatabaseId, itemId);
    const held = PRIVATE_DETAIL_KEYS.filter((key) => (item?.properties[key] ?? null) !== null);
    if (held.length === 0) continue;
    await updateItemWithClient(
      client,
      { databaseId: eventsDatabaseId, itemId, propertiesPatch: Object.fromEntries(held.map((key) => [key, null])) },
      { writer: CALENDAR_BINDING_WRITER, allowedSystemKeys: BINDING_SYSTEM_KEYS, actingUserId: userId },
    );
  }
}

/**
 * The space transaction: the Events, their project edge and the binding. Writes nothing when the project is refused. A
 * repeat with another choice of private details first gives it to the bindings of the Event, before it writes an item: a
 * sync holds its binding before the item, so it writes either before the content is refreshed or with the new choice.
 */
async function writeSpaceEvents(
  client: PoolClient,
  input: AttachEventToSpaceInput,
  plan: AttachPlan,
): Promise<{ master: SpaceWrite; writes: SpaceWrite[] }> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new NotFoundError("Not found");
  let projectPropertyId: string | null = null;
  if (input.projectId !== null) {
    const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
    const project = projects === null ? null : await getItemById(client, projects.id, input.projectId);
    if (project === null || project.deletedAt !== null) {
      throw new ValidationError("'projectId' must be a live project of the space", { field: "projectId" });
    }
    const property = await getPropertyByKey(client, events.id, "project");
    if (!property) throw new Error("Events 'project' relation not found");
    projectPropertyId = property.id;
  }
  const existing = await findIdempotentReplay(client, events.id, spaceEventKey(plan.master.item.id), {
    requireLive: true,
  });
  let choiceChanged = false;
  if (existing !== null) {
    const source = await getSourceOfTruthBinding(client, input.spaceId, existing.id);
    choiceChanged = source?.privateDetails !== input.privateDetails;
    if (choiceChanged) {
      await setEventPrivateDetails(client, input.spaceId, existing.id, input.privateDetails);
    }
  }
  const write = async (planned: PlannedEvent, spaceMasterId: string | null): Promise<SpaceWrite> => {
    const spaceEventId = await ensureSpaceEvent(client, {
      eventsDatabaseId: events.id,
      userId: input.userId,
      planned,
      content: spaceEventContent(planned, spaceMasterId, input.privateDetails),
    });
    if (projectPropertyId !== null && input.projectId !== null) {
      await createRelationIfAbsentWithClient(
        client,
        { relationPropertyId: projectPropertyId, callerItemId: spaceEventId, targetItemId: input.projectId },
        undefined,
        CALENDAR_BINDING_WRITER,
        input.userId,
      );
    }
    return { planned, spaceEventId };
  };
  const master = await write(plan.master, null);
  const exceptions: SpaceWrite[] = [];
  for (const exception of plan.exceptions) exceptions.push(await write(exception, master.spaceEventId));
  const writes = [master, ...exceptions];
  if (choiceChanged && input.privateDetails) {
    await clearPrivateDetailsOfOtherExceptions(client, events.id, input.userId, master.spaceEventId, writes);
  }
  const binding = await insertActiveSpaceEventBinding(client, {
    spaceId: input.spaceId,
    eventId: master.spaceEventId,
    userId: input.userId,
    role: "sourceOfTruth",
    calendarItemId: plan.calendarItemId,
    writable: true,
    privateDetails: input.privateDetails,
  });
  // A concurrent attach of the Event committed after the bindings were read above, with the other choice.
  if (binding.privateDetails !== input.privateDetails) throw changedWhileAttaching();
  await enqueueCalendarSpaceEventPairing(client, input.spaceId, { eventId: master.spaceEventId });
  return { master, writes };
}

function changedWhileAttaching(): ConflictError {
  return new ConflictError("The event changed while it was being attached");
}

/** `true` while the Event is as the plan read it: same version, same provider snapshot. */
function unchanged(planned: PlannedEvent, current: ItemRow | null, snapshot: Record<string, unknown> | null): boolean {
  return (
    current !== null &&
    current.deletedAt === null &&
    current.version === planned.item.version &&
    snapshot !== null &&
    isDeepStrictEqual(snapshot, planned.baseSnapshot)
  );
}

/**
 * The personal transaction: the Events must still be as the plan read them and have no linked content, their remote
 * states move to the space Events they bind, and the personal Events are removed for good (`removePersonalItems`). The
 * account calendar is locked before the Events, the order an Event write takes them in.
 */
async function moveToSpace(
  client: PoolClient,
  ids: CalendarSyncIds,
  input: AttachEventToSpaceInput,
  plan: AttachPlan,
  { master, writes }: Awaited<ReturnType<typeof writeSpaceEvents>>,
): Promise<void> {
  await lockItemForShare(client, ids.calendarsDatabaseId, plan.calendarItemId);
  const planned = writes.map((write) => write.planned).sort((a, b) => (a.item.id < b.item.id ? -1 : 1));
  for (const event of planned) {
    const current = await lockItemById(client, ids.eventsDatabaseId, event.item.id);
    const state = await getEventRemoteState(client, event.item.id);
    if (!unchanged(event, current, state?.baseSnapshot ?? null)) throw changedWhileAttaching();
  }
  const liveExceptions = await listLiveExceptionIds(client, ids.eventsDatabaseId, plan.master.item.id);
  if (!isDeepStrictEqual(liveExceptions, plan.exceptions.map((exception) => exception.item.id).sort())) {
    throw changedWhileAttaching();
  }
  // A concurrent attach may have given the Event the other choice since the space transaction of this one.
  const keepsPrivate = await eventKeepsDetailsPrivate(client, input.spaceId, master.spaceEventId);
  if (keepsPrivate !== input.privateDetails) throw changedWhileAttaching();
  if (await hasLinkedContent(client, ids.eventsDatabaseId, [plan.master.item.id, ...liveExceptions])) {
    throw changedWhileAttaching();
  }
  const moved = await bindEventRemoteStates(
    client,
    input.spaceId,
    writes.map(({ planned: event, spaceEventId }) => ({ eventItemId: event.item.id, spaceEventId })),
  );
  if (moved !== writes.length) throw changedWhileAttaching();
  // Exceptions before their series.
  await removePersonalItems(
    client,
    ids.eventsDatabaseId,
    [...writes].reverse().map(({ planned: event }) => event.item.id),
    changedWhileAttaching,
  );
}

/**
 * Removes the items for good, in the order given (soft delete, then purge, so the trash holds nothing to restore) as
 * the `calendarBinding` writer, which records no push to a provider. A page goes with its item, so an item whose page
 * has content fails the transaction with `contentFound`. That is checked with the item held `FOR UPDATE`: a first page write
 * takes its lock on the item as it commits, and the lock an Event write takes would let it commit after the check.
 */
export async function removePersonalItems(
  client: PoolClient,
  databaseId: string,
  itemIds: readonly string[],
  contentFound: () => ConflictError,
): Promise<void> {
  const queueAffinity = createActionQueueAffinity();
  const { rows } = await client.query<{ cutoff: Date }>("SELECT now() + interval '1 second' AS cutoff");
  const cutoff = rows[0]?.cutoff;
  if (cutoff === undefined) throw new Error("The database returned no time");
  for (const itemId of itemIds) {
    await itemDeleteWithClient(client, databaseId, itemId, { queueAffinity, writer: CALENDAR_BINDING_WRITER });
    await lockTrashedItemBefore(client, databaseId, itemId, cutoff);
    if (await hasPageContentLocked(client, itemId)) throw contentFound();
    await purgeTrashedSubtreeWithClient(client, itemId, cutoff);
  }
}

async function requireWritingMember(pool: Pool, spaceId: string, userId: string): Promise<MembershipRole> {
  const membership = await runDetachedAsSystem("calendar-binding-attach", () =>
    getActiveSpaceMembership(pool, spaceId, userId),
  );
  if (membership === null) throw new NotFoundError("Not found");
  if (membership.role === "viewer") throw spaceReadOnlyError();
  return membership.role;
}

/**
 * Attaches the Event, or the series an occurrence or exception belongs to, to the space as the member's. The user comes
 * from the session. Nothing changes in either tenant when it refuses: 404 for a user who is no active member of an
 * active space, 403 for a viewer, 409 `event_not_attachable` with a `reason`, 400 for a project that is not a live
 * project of the space.
 */
export async function attachEventToSpace(
  pool: Pool,
  input: AttachEventToSpaceInput,
): Promise<AttachEventToSpaceResult> {
  const { userId, spaceId } = input;
  const role = await requireWritingMember(pool, spaceId, userId);
  const { ids, plan } = await inPersonalTenantOf(pool, userId, async (client) => {
    const calendarIds = await resolveCalendarSyncIds(client);
    if (calendarIds === null) throw new NotFoundError("Not found");
    return { ids: calendarIds, plan: await readAttachPlan(client, calendarIds, input.eventId) };
  });
  const written = await runDetachedAsSystem("calendar-binding-attach", () =>
    runInSpace(spaceId, { userId, role }, () =>
      withTransaction(pool, (client) => writeSpaceEvents(client, input, plan)),
    ),
  );
  await inPersonalTenantOf(pool, userId, (client) => moveToSpace(client, ids, input, plan, written));
  return { spaceId, eventId: written.master.spaceEventId };
}
