// Moves an Event of a member's internet account calendar into a space and binds it to that calendar as its source of
// truth. One attempt reads the space Event an earlier attempt left and, in the member's personal tenant, whether the
// move is done already and the Event with what refuses it; creates or refreshes the space Event and its binding in the
// space; then moves the Event's remote state to `bound_event_remote_state` and removes the personal Event for good. Every
// write is the `calendarBinding` system writer's, so none reaches the provider; an edit whose push was still waiting,
// a cancelled day of a series among them, is recorded for the bound push instead.
//
// The bound state is the only mark of a finished move. The move commits it while it holds the binding `FOR SHARE`, so a
// space transaction that holds the binding `FOR UPDATE` and finds none knows that no move is done and none can end before
// it does. A repeated space transaction and the undo both look for it that way, and never write over a finished attach.
//
// An attempt that finds its plan outdated starts over. The member's request runs at most `MAX_ATTACH_ATTEMPTS` and undoes
// the attach when they are used up or the Event is refused by then; what a failed request leaves, the pairing job
// finishes or undoes (`settleSpaceEventAttach`). Both find the space Events by the idempotency key of the personal Events
// they came from.
//
// Lock order in the space: the membership, the UID, the bindings, then the Events, a series before its occurrences. In
// the personal tenant: the account calendar, the Events, a series before its occurrence items as a sync pass locks
// them, the binding.
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { errorName, runDetachedAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemReportingReplay, updateItemWithClient } from "../chokePoint/itemWrites.js";
import {
  findIdempotentReplay,
  getItemById,
  getItemIdempotencyKey,
  lockItemById,
  lockItemForShare,
  lockTrashedItemBefore,
} from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, lockTrashPurge, purgeTrashedSubtreeWithClient } from "../chokePoint/itemTrash.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../chokePoint/relationOps.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../chokePoint/relationsStore.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { spaceReadOnlyError, withTransaction } from "../db/pool.js";
import { hasPageContentLocked } from "../docs/pageContent.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getSystemTimezone } from "../systemSettings.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import type { ItemRow } from "../types.js";
import {
  endSpaceEventBindingsById,
  getSourceOfTruthBinding,
  getSpaceEventBindingById,
  insertActiveSpaceEventBinding,
  lockActiveEventBindings,
  setBindingPrivateDetails,
  type SpaceEventBinding,
} from "./calendarBindingStore.js";
import { takeOverSpaceEventSource } from "./calendarSourceTakeover.js";
import {
  exceptionDatesWith,
  exceptionDatesWithout,
  namesStart,
  readCancelledDays,
  regularDayOf,
  regularStartOf,
} from "./cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, parseOccurrenceId } from "./eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "./eventRecurrenceRule.js";
import { logger } from "./logger.js";
import {
  hasEdges,
  hasLinkedContent,
  listLiveOccurrenceIds,
  lockEventsForRemoval,
  readSeriesDays,
  REMINDER_KEYS,
  resetSpaceDay,
} from "./seriesDays.js";
import { listSpaceEventsByUid, lockSpaceEventUids } from "./sync/boundEventPairing.js";
import { hasWaitingAttendeesChange } from "./sync/attendeesChangeJob.js";
import { recordBoundEventPushIntent } from "./sync/boundEventPushStore.js";
import { enqueueCalendarBoundEventPush, enqueueCalendarSpaceEventPairing } from "./sync/calendarAccountSyncEnqueue.js";
import {
  bindEventRemoteStates,
  getBoundEventRemoteStateOfSpaceEvent,
  getEventAccountCalendar,
  getEventRemoteState,
  resolveCalendarSyncIds,
  type CalendarSyncIds,
} from "./sync/calendarSyncStore.js";
import { getEventPushState } from "./sync/eventPushStore.js";
import { baseSnapshotSchema } from "./sync/calendarSyncSchemas.js";
import { snapshotFields } from "./sync/remoteEventPatch.js";
import { copyRoleOf } from "./sync/syncedInvitations.js";
import {
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
  readExceptionDates,
  type LocalStart,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "./syncedEventFields.js";

export const EVENT_NOT_ATTACHABLE_REASONS = [
  "notAccountCalendar",
  "readOnlyCalendar",
  "invitation",
  "linkedContent",
  "alreadyInSpace",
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

/** The provider's own identity, taken from the base snapshot and written by the binding. */
const IDENTITY_KEYS = ["icalUid", "icalSequence"] as const;

const BINDING_SYSTEM_KEYS = [
  ...SYNCED_EVENT_PROPERTY_KEYS,
  EVENT_SERIES_ID_PROPERTY_KEY,
  "occurrenceDate",
  ...IDENTITY_KEYS,
] as const;

/** An Event of the personal tenant with the remote state that makes it an Event of an account calendar. */
interface PlannedEvent {
  item: ItemRow;
  remoteId: string;
  baseSnapshot: Record<string, unknown>;
  /** The zone its times are wall clock in; `null` for an all-day Event without a zone. */
  timeZone: string | null;
}

interface AttachPlan {
  /** The account calendar all the Events are in. */
  calendarItemId: string;
  master: PlannedEvent;
  /** The series' live exceptions, by id. */
  exceptions: PlannedEvent[];
  /** The live occurrence items that hold nothing of their own (`readSeriesDays`), by id: removed, never bound. */
  plainDays: ItemRow[];
  /** The days the member cancelled, whose trashed items stay behind (`readCancelledDays`). */
  cancelledDays: string[];
  /** Whether a change of the Event's guests is on its way to the provider, which refuses the attach. */
  guestsChange: boolean;
}

/** The attempts of one request, or of one run of the pairing job, to finish an attach. */
const MAX_ATTACH_ATTEMPTS = 3;

class EventNotAttachableError extends ConflictError {
  readonly reason: EventNotAttachableReason;

  constructor(reason: EventNotAttachableReason) {
    super("The event cannot be attached to a space", { reason }, "event_not_attachable");
    this.name = "EventNotAttachableError";
    this.reason = reason;
  }
}

/**
 * A change of the Event's guests is on its way to the provider, and its job would find no personal Event any more. The
 * attach is refused until that job ended.
 */
class GuestsChangeOnItsWayError extends ConflictError {
  constructor() {
    super("The event's guests are being changed", undefined, "conflict");
    this.name = "GuestsChangeOnItsWayError";
  }
}

/** What an attempt read no longer holds: the attach starts over from the look for the bound state. */
class AttachOutdatedError extends Error {
  constructor() {
    super("The event changed while it was being attached");
    this.name = "AttachOutdatedError";
  }
}

const attachOutdated = (): AttachOutdatedError => new AttachOutdatedError();

function attachConflict(): ConflictError {
  return new ConflictError("The event changed while it was being attached", undefined, "conflict");
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * An Event without `timeZone` is wall clock in its own tenant's zone, which the space need not share: a timed one takes
 * the zone the provider has it in, else `fallback`, into the space.
 */
function plannedEvent(
  item: ItemRow,
  remote: { remoteId: string; baseSnapshot: Record<string, unknown> },
  fallback: string,
): PlannedEvent {
  const timed = text(item.properties.timeFrom) !== null;
  return {
    item,
    remoteId: remote.remoteId,
    baseSnapshot: remote.baseSnapshot,
    timeZone:
      text(item.properties[EVENT_TIME_ZONE_PROPERTY_KEY]) ?? (timed ? (snapshotZone(remote) ?? fallback) : null),
  };
}

function snapshotZone(remote: { baseSnapshot: Record<string, unknown> }): string | null {
  return text(snapshotFields(remote.baseSnapshot).timeZone);
}

/** Whether the snapshot makes the calendar's account an attendee of a meeting someone else organizes. */
async function isAttendeesCopy(
  client: PoolClient,
  ids: CalendarSyncIds,
  remote: NonNullable<Awaited<ReturnType<typeof getEventRemoteState>>>,
): Promise<boolean> {
  const { remoteId, href, etag, calendarItemId } = remote;
  const snapshot = baseSnapshotSchema.parse(remote.baseSnapshot);
  return (await copyRoleOf(client, ids, calendarItemId, { ...snapshot, remoteId, href, etag })) === "attendee";
}

/**
 * Reads the series master or single Event, its live exceptions with their remote states and the live days that go with
 * it, and refuses what cannot be attached, in the order of `EVENT_NOT_ATTACHABLE_REASONS`; `alreadyInSpace` is the space
 * transaction's, and so is the refusal for a change of guests, which comes after every other.
 */
async function readAttachPlan(client: PoolClient, ids: CalendarSyncIds, masterId: string): Promise<AttachPlan> {
  const item = await getItemById(client, ids.eventsDatabaseId, masterId);
  if (item === null || item.deletedAt !== null) throw new NotFoundError("Not found");
  const remote = await getEventRemoteState(client, item.id);
  if (remote === null) throw new EventNotAttachableError("notAccountCalendar");
  const tenantZone = await getSystemTimezone(client);
  const master = plannedEvent(item, remote, tenantZone);
  const seriesZone = text(item.properties[EVENT_TIME_ZONE_PROPERTY_KEY]) ?? snapshotZone(remote) ?? tenantZone;
  const days = await readSeriesDays(client, ids, item.id, remote.calendarItemId);
  if (days === null) throw new EventNotAttachableError("notAccountCalendar");
  const exceptions = days.exceptions.map((day) => plannedEvent(day.item, day.remote, seriesZone));
  const calendar = await getItemById(client, ids.calendarsDatabaseId, remote.calendarItemId);
  const onCalendar = (await listRelationsForItems(client, ids.calendarEventsRelationDefinitionId, [item.id])).some(
    (edge) => edge.itemA === remote.calendarItemId || edge.itemB === remote.calendarItemId,
  );
  if (calendar === null || calendar.properties.kind !== "account" || !onCalendar) {
    throw new EventNotAttachableError("notAccountCalendar");
  }
  if (calendar.properties.readOnly === true) throw new EventNotAttachableError("readOnlyCalendar");
  const allIds = [item, ...days.plainDays, ...days.exceptions.map((day) => day.item)].map((event) => event.id);
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  if (
    (invitations !== null && (await hasEdges(client, invitations.id, "event", allIds))) ||
    (await isAttendeesCopy(client, ids, remote))
  ) {
    throw new EventNotAttachableError("invitation");
  }
  if (await hasLinkedContent(client, ids, item.id, days)) throw new EventNotAttachableError("linkedContent");
  const cancelledDays = await readCancelledDays(client, ids.eventsDatabaseId, item);
  return {
    calendarItemId: remote.calendarItemId,
    master,
    exceptions,
    plainDays: days.plainDays,
    cancelledDays,
    guestsChange: await hasWaitingAttendeesChange(client, item.id),
  };
}

interface SpaceEventContent {
  properties: Record<string, unknown>;
  personalValues: Record<string, unknown>;
}

/** The UID the provider holds the Event under, else the one it was created with here. */
function icalUidOf({ item, baseSnapshot }: PlannedEvent): unknown {
  return text(baseSnapshot.icalUid) ?? item.properties.icalUid;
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
  if (planned.timeZone !== null) properties[EVENT_TIME_ZONE_PROPERTY_KEY] = planned.timeZone;
  if (spaceMasterId !== null) {
    properties[EVENT_SERIES_ID_PROPERTY_KEY] = spaceMasterId;
    // An occurrence item that names only its day has its original start in what the provider was sent.
    const recurrenceId = text(item.properties.recurrenceId) ?? text(snapshotFields(baseSnapshot).recurrenceId);
    if (recurrenceId !== null) properties.recurrenceId = recurrenceId;
  }
  const sequence = baseSnapshot.sequence ?? item.properties.icalSequence;
  properties.icalUid = icalUidOf(planned);
  properties.icalSequence =
    typeof sequence === "number" && Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : 0;

  const personalValues: Record<string, unknown> = {};
  for (const key of REMINDER_KEYS) {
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

/**
 * The days the space's series leaves out: those of the member's, a day the member cancelled among them. The regular entry
 * of a day that a live occurrence stands for is not one, as a restored day stays on the member's list.
 */
function spaceExceptionDates({ master, cancelledDays, exceptions, plainDays }: AttachPlan): LocalStart[] {
  let listed = exceptionDatesWith(master.item.properties, cancelledDays);
  for (const item of [...exceptions.map((day) => day.item), ...plainDays]) {
    const day = regularDayOf(item.properties, master.item.properties);
    if (day === null) continue;
    const series = { ...master.item.properties, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: listed };
    listed = exceptionDatesWithout(series, regularStartOf(series, day)) ?? [];
  }
  return listed;
}

/** The content of the series master or single Event, with the days the space's series leaves out. */
function spaceMasterContent(plan: AttachPlan, privateDetails: boolean): SpaceEventContent {
  const content = spaceEventContent(plan.master, null, privateDetails);
  const listed = spaceExceptionDates(plan);
  const stored = readExceptionDates(plan.master.item.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  if (isDeepStrictEqual(listed, stored)) return content;
  const exceptionDates = listed.length === 0 ? null : listed;
  return { ...content, properties: { ...content.properties, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDates } };
}

/** Whether the provider's version the last sync or push stored misses a day the space's series leaves out. */
function hasUnsentCancellation(plan: AttachPlan): boolean {
  const sent = readExceptionDates(snapshotFields(plan.master.baseSnapshot).exceptionDates) ?? [];
  return spaceExceptionDates(plan).some((start) => !namesStart(sent, start));
}

interface SpaceWrite {
  planned: PlannedEvent;
  spaceEventId: string;
}

const SPACE_EVENT_KEY_PREFIX = "calendarBinding:";
const spaceEventKey = (personalEventId: string): string => `${SPACE_EVENT_KEY_PREFIX}${personalEventId}`;

/** The personal Event a space Event was made of; `null` for one that no attach made. */
async function readPersonalEventId(
  client: PoolClient,
  eventsDatabaseId: string,
  spaceEventId: string,
): Promise<string | null> {
  const key = await getItemIdempotencyKey(client, eventsDatabaseId, spaceEventId);
  return key?.startsWith(SPACE_EVENT_KEY_PREFIX) ? key.slice(SPACE_EVENT_KEY_PREFIX.length) : null;
}

/**
 * Creates the space Event under the idempotency key of its personal Event. An Event that already exists (a retry) gets
 * the content the personal Event holds now, so the copy is as fresh as the attach that finishes; its UID stays. An
 * occurrence item that outlived the trash of its series joins the series made anew.
 */
async function ensureSpaceEvent(
  client: PoolClient,
  input: {
    eventsDatabaseId: string;
    userId: string;
    planned: PlannedEvent;
    content: SpaceEventContent;
  },
): Promise<{ id: string; created: boolean }> {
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
    // A provider's exception names its original start, not the day an earlier `resetSpaceDay` gave the item.
    for (const key of [...SHARED_CONTENT_KEYS, EVENT_SERIES_ID_PROPERTY_KEY, "recurrenceId", "occurrenceDate"]) {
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
  return { id: item.id, created };
}

/** Clears what a private attach keeps out of the space from those of the live items that hold it. */
async function clearPrivateDetails(
  client: PoolClient,
  eventsDatabaseId: string,
  userId: string,
  itemIds: readonly string[],
): Promise<void> {
  for (const itemId of itemIds) {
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

/** Trashes space Events as the binding, which records no push to a provider. */
async function trashSpaceEvents(
  client: PoolClient,
  eventsDatabaseId: string,
  userId: string,
  itemIds: readonly string[],
): Promise<void> {
  const queueAffinity = createActionQueueAffinity();
  for (const itemId of itemIds) {
    await itemDeleteWithClient(client, eventsDatabaseId, itemId, {
      queueAffinity,
      actingUserId: userId,
      writer: CALENDAR_BINDING_WRITER,
    });
  }
}

/** An attach in progress, run by the member's request or by the pairing job. */
interface Attach {
  userId: string;
  spaceId: string;
  /** The series master or single Event in the member's personal tenant; `null` when nothing names one. */
  personalEventId: string | null;
  /** What only the member's request sets; `null` for the pairing job. */
  request: { projectId: string | null; privateDetails: boolean } | null;
}

/** The space Event of the attach as an attempt read it before it looked for the bound state. */
interface SpaceSide {
  eventId: string;
  /** The versions of the series master or single Event and of its live occurrence items, by id; `null` in the trash. */
  versions: ReadonlyMap<string, string> | null;
  cancelled: boolean;
  source: SpaceEventBinding | null;
}

async function requireEventsDatabaseId(client: PoolClient): Promise<string> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new NotFoundError("Not found");
  return events.id;
}

/** Reads, or with `lockItemById` locks, a series before its occurrence items. */
async function readVersions(
  client: PoolClient,
  eventsDatabaseId: string,
  eventId: string,
  read: typeof getItemById,
): Promise<ReadonlyMap<string, string> | null> {
  const master = await read(client, eventsDatabaseId, eventId);
  if (master === null || master.deletedAt !== null) return null;
  const versions = new Map([[master.id, master.version]]);
  for (const id of await listLiveOccurrenceIds(client, eventsDatabaseId, eventId)) {
    const occurrence = await read(client, eventsDatabaseId, id);
    if (occurrence !== null && occurrence.deletedAt === null) versions.set(id, occurrence.version);
  }
  return versions;
}

/** Work in a transaction of the space that no member's role decides. */
function inSpaceTenant<T>(pool: Pool, spaceId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runDetachedAsSystem("calendar-binding-attach", () => runInTenant(spaceId, () => withTransaction(pool, work)));
}

/** The space Event `knownEventId`, else the live one the attach's idempotency key names. */
function readSpaceSide(pool: Pool, attach: Attach, knownEventId: string | null): Promise<SpaceSide | null> {
  return inSpaceTenant(pool, attach.spaceId, async (client) => {
    const eventsDatabaseId = await requireEventsDatabaseId(client);
    const item = await findSpaceEvent(client, eventsDatabaseId, attach, knownEventId);
    if (item === null) return null;
    return {
      eventId: item.id,
      versions: await readVersions(client, eventsDatabaseId, item.id, getItemById),
      cancelled: item.properties[EVENT_CANCELLED_PROPERTY_KEY] === true,
      source: await getSourceOfTruthBinding(client, attach.spaceId, item.id),
    };
  });
}

async function findSpaceEvent(
  client: PoolClient,
  eventsDatabaseId: string,
  attach: Attach,
  knownEventId: string | null,
): Promise<ItemRow | null> {
  if (knownEventId !== null) return getItemById(client, eventsDatabaseId, knownEventId);
  if (attach.personalEventId === null) return null;
  return findIdempotentReplay(client, eventsDatabaseId, spaceEventKey(attach.personalEventId), { requireLive: true });
}

/** Whether the move of the attach is done: the member's binding has its bound state. */
async function isMoved(
  client: PoolClient,
  spaceId: string,
  eventId: string,
  source: SpaceEventBinding,
): Promise<boolean> {
  return (await getBoundEventRemoteStateOfSpaceEvent(client, spaceId, eventId, source.calendarItemId)) !== null;
}

/**
 * The look for the bound state from a space transaction that holds the Event's bindings, and whether the personal Event
 * still has a row, live or trashed. A transaction of its own that takes no lock, so it waits for no move.
 */
function lookWhileBindingsAreHeld(
  pool: Pool,
  attach: Attach,
  eventId: string,
  source: SpaceEventBinding,
): Promise<{ moved: boolean; personalEventExists: boolean }> {
  return inPersonalTenantOf(pool, attach.userId, async (client) => {
    const ids = await resolveCalendarSyncIds(client);
    const personalEvent =
      ids === null || attach.personalEventId === null
        ? null
        : await getItemById(client, ids.eventsDatabaseId, attach.personalEventId);
    return {
      moved: await isMoved(client, attach.spaceId, eventId, source),
      personalEventExists: personalEvent !== null,
    };
  });
}

type PersonalSide =
  | { kind: "moved"; eventId: string }
  | { kind: "refused"; error: ConflictError | NotFoundError }
  | { kind: "planned"; plan: AttachPlan };

function readPersonalSide(pool: Pool, attach: Attach, space: SpaceSide | null): Promise<PersonalSide> {
  const { userId, spaceId, personalEventId } = attach;
  return inPersonalTenantOf(pool, userId, async (client) => {
    if (space?.source?.userId === userId && (await isMoved(client, spaceId, space.eventId, space.source))) {
      return { kind: "moved", eventId: space.eventId };
    }
    const ids = await resolveCalendarSyncIds(client);
    if (ids === null || personalEventId === null) return { kind: "refused", error: new NotFoundError("Not found") };
    try {
      return { kind: "planned", plan: await readAttachPlan(client, ids, personalEventId) };
    } catch (error) {
      if (error instanceof EventNotAttachableError || error instanceof NotFoundError) return { kind: "refused", error };
      throw error;
    }
  });
}

interface WrittenAttach {
  eventId: string;
  bindingId: string;
  privateDetails: boolean;
  writes: SpaceWrite[];
}

/** Refuses a project of the attach's request that is not a live project of the space. */
async function requireLiveProject(client: PoolClient, projectId: string): Promise<void> {
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const project = projects === null ? null : await getItemById(client, projects.id, projectId);
  if (project === null || project.deletedAt !== null) {
    throw new ValidationError("'projectId' must be a live project of the space", { field: "projectId" });
  }
}

/** The project relation of the space's Events, and the projects a space Event is in. */
async function projectRelationOf(client: PoolClient, eventsDatabaseId: string) {
  const property = await getPropertyByKey(client, eventsDatabaseId, "project");
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!property || !definition) throw new Error("Events 'project' relation not found");
  return {
    propertyId: property.id,
    projectsOf: async (eventId: string): Promise<string[]> =>
      (await listRelationsForItems(client, definition.id, [eventId])).map((edge) =>
        edge.itemA === eventId ? edge.itemB : edge.itemA,
      ),
  };
}

/**
 * Takes over the space Event an earlier attempt left, with its bindings and items held, and answers the choice of private
 * details it goes on with. Starts over unless the Event is as `space` read it and the member's move is still open; the
 * member's source binding of another calendar than the plan's ends here.
 */
async function resumeSpaceEvent(
  pool: Pool,
  client: PoolClient,
  attach: Attach,
  input: { eventsDatabaseId: string; space: SpaceSide; setsChoice: boolean; calendarItemId: string },
): Promise<{ privateDetails: boolean; choiceChanged: boolean }> {
  const { spaceId, userId, request } = attach;
  const { eventsDatabaseId, space, setsChoice, calendarItemId } = input;
  await lockActiveEventBindings(client, spaceId, space.eventId);
  const source = await getSourceOfTruthBinding(client, spaceId, space.eventId);
  if (source !== null && source.userId !== userId) throw new EventNotAttachableError("alreadyInSpace");
  if (source === null && !setsChoice) throw attachOutdated();
  if (source !== null && (await lookWhileBindingsAreHeld(pool, attach, space.eventId, source)).moved) {
    throw attachOutdated();
  }
  const versions = await readVersions(client, eventsDatabaseId, space.eventId, lockItemById);
  if (versions === null || !isDeepStrictEqual(versions, space.versions)) throw attachOutdated();
  const privateDetails = setsChoice && request !== null ? request.privateDetails : source?.privateDetails === true;
  const choiceChanged = source?.privateDetails !== privateDetails;
  if (source !== null && source.calendarItemId !== calendarItemId) {
    await endSpaceEventBindingsById(client, spaceId, [source.id]);
  } else if (source !== null && choiceChanged) {
    await setBindingPrivateDetails(client, spaceId, source.id, privateDetails);
  }
  return { privateDetails, choiceChanged };
}

/**
 * The space transaction: the Events, their project edge and the binding. Writes nothing when the project is refused,
 * when the space has another live Event of the UID, or another member's calendar became the source of the one an
 * earlier attempt left (`alreadyInSpace`), or when a change of the Event's guests is on its way. `known` names that
 * Event once a transaction of this attach committed: it is refreshed and never made a second time.
 */
async function writeSpaceEvents(
  pool: Pool,
  client: PoolClient,
  attach: Attach,
  plan: AttachPlan,
  { space, known }: { space: SpaceSide | null; known: string | null },
): Promise<WrittenAttach> {
  const { spaceId, userId, request } = attach;
  const eventsDatabaseId = await requireEventsDatabaseId(client);
  const projectId = request?.projectId ?? null;
  if (projectId !== null) await requireLiveProject(client, projectId);
  const icalUid = text(icalUidOf(plan.master));
  if (icalUid !== null) await lockSpaceEventUids(client, spaceId, [icalUid]);
  // Before the look for the UID, which would take the Event of the member's own attach at the same time for another's.
  const existing = await findSpaceEvent(client, eventsDatabaseId, attach, known);
  if ((existing?.id ?? null) !== (space?.eventId ?? null)) throw attachOutdated();
  if (icalUid !== null) {
    const sameUid = await listSpaceEventsByUid(client, eventsDatabaseId, [icalUid]);
    if (sameUid.some((event) => event.id !== space?.eventId)) throw new EventNotAttachableError("alreadyInSpace");
  }

  // Only the member's request sets the choice, and only until one of its transactions has committed.
  const setsChoice = request !== null && known === null;
  const resumed =
    space === null
      ? null
      : await resumeSpaceEvent(pool, client, attach, {
          eventsDatabaseId,
          space,
          setsChoice,
          calendarItemId: plan.calendarItemId,
        });
  if (plan.guestsChange) throw new GuestsChangeOnItsWayError();
  const privateDetails = resumed?.privateDetails ?? request?.privateDetails === true;
  // Its key makes a new Event: a cancelled one stays cancelled, only the calendar sync writes that.
  if (space?.cancelled) {
    const cancelledIds = [...(space.versions?.keys() ?? [])];
    // The members can still read a trashed Event.
    if (privateDetails) await clearPrivateDetails(client, eventsDatabaseId, userId, cancelledIds);
    await trashSpaceEvents(client, eventsDatabaseId, userId, cancelledIds);
  }

  const project = await projectRelationOf(client, eventsDatabaseId);
  const write = async (
    planned: PlannedEvent,
    spaceMasterId: string | null,
    content: SpaceEventContent,
  ): Promise<SpaceWrite> => {
    const { id: spaceEventId, created } = await ensureSpaceEvent(client, {
      eventsDatabaseId,
      userId,
      planned,
      content,
    });
    // Another attach made the Event since the look above, which its UID did not hold back.
    if (!created && resumed === null && spaceMasterId === null) throw attachOutdated();
    // The pairing job has no project of its own: a new occurrence item is in the projects of its series.
    const inherited = created && spaceMasterId !== null ? await project.projectsOf(spaceMasterId) : [];
    for (const targetItemId of projectId === null ? inherited : [projectId]) {
      await createRelationIfAbsentWithClient(
        client,
        { relationPropertyId: project.propertyId, callerItemId: spaceEventId, targetItemId },
        undefined,
        CALENDAR_BINDING_WRITER,
        userId,
      );
    }
    return { planned, spaceEventId };
  };
  const masterContent = spaceMasterContent(plan, privateDetails);
  const master = await write(plan.master, null, masterContent);
  const writes = [master];
  for (const exception of plan.exceptions) {
    const content = spaceEventContent(exception, master.spaceEventId, privateDetails);
    writes.push(await write(exception, master.spaceEventId, content));
  }

  if (resumed !== null) {
    const written = new Set(writes.map((event) => event.spaceEventId));
    const others = (await listLiveOccurrenceIds(client, eventsDatabaseId, master.spaceEventId)).filter(
      (id) => !written.has(id),
    );
    if (resumed.choiceChanged && privateDetails) await clearPrivateDetails(client, eventsDatabaseId, userId, others);
    const gone: string[] = [];
    const reset = { eventsDatabaseId, userId, spaceSeriesId: master.spaceEventId, privateDetails };
    for (const id of others) {
      // An occurrence item another member's change or sync made has no such key and stays.
      const personalId = await readPersonalEventId(client, eventsDatabaseId, id);
      if (personalId === null) continue;
      const day = plan.plainDays.find((plainDay) => plainDay.id === personalId);
      if (day === undefined) gone.push(id);
      else
        await resetSpaceDay(client, { ...reset, spaceEventId: id, day, personalValues: masterContent.personalValues });
    }
    await trashSpaceEvents(client, eventsDatabaseId, userId, gone);
  }

  const binding = await insertActiveSpaceEventBinding(client, {
    spaceId,
    eventId: master.spaceEventId,
    userId,
    role: "sourceOfTruth",
    calendarItemId: plan.calendarItemId,
    writable: true,
    privateDetails,
    merged: false,
  });
  // The job goes on to pair the members itself.
  if (request !== null) await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: master.spaceEventId });
  return { eventId: master.spaceEventId, bindingId: binding.id, privateDetails, writes };
}

const versionsOf = (items: readonly ItemRow[]) => items.map(({ id, version }) => ({ id, version }));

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
 * The personal transaction: the Events, the days that go with the series and the cancelled days must still be as the plan
 * read them, the Events in its calendar and all of them without linked content, and no change of guests may be on its
 * way; the Events' remote states move to the space Events they bind, and the personal items are removed for good
 * (`removePersonalItems`). The trash purge is locked before any row, the order a purge takes them in, the account
 * calendar before the Events, the order an Event write takes them in, and a series before its occurrence items, the
 * order a sync pass takes them in; the binding is held `FOR SHARE` last and must still be the member's active source,
 * so the move never follows an undo. Answers the space Events whose personal Event had an edit still waiting for its
 * push, and the series when the provider does not have a cancelled day yet.
 */
async function moveToSpace(
  client: PoolClient,
  { spaceId, userId }: Attach,
  plan: AttachPlan,
  { eventId, bindingId, privateDetails, writes }: WrittenAttach,
): Promise<string[]> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new NotFoundError("Not found");
  await lockTrashPurge(client);
  await lockItemForShare(client, ids.calendarsDatabaseId, plan.calendarItemId);
  const occurrences = [...plan.exceptions.map((exception) => exception.item), ...plan.plainDays];
  const locked = await lockEventsForRemoval(client, ids.eventsDatabaseId, [
    plan.master.item.id,
    ...occurrences.map((occurrence) => occurrence.id).sort(),
  ]);
  for (const { planned: event } of writes) {
    const current = locked.get(event.item.id) ?? null;
    const state = await getEventRemoteState(client, event.item.id);
    if (!unchanged(event, current, state?.baseSnapshot ?? null)) throw attachOutdated();
    if (state?.calendarItemId !== plan.calendarItemId) throw attachOutdated();
  }
  // The member moves an Event to another calendar by its edge alone, which changes no version.
  const calendar = await getEventAccountCalendar(client, ids, plan.master.item.id);
  if (calendar?.calendarItemId !== plan.calendarItemId) throw attachOutdated();
  const days = await readSeriesDays(client, ids, plan.master.item.id, plan.calendarItemId);
  if (days === null || !isDeepStrictEqual(versionsOf(days.plainDays), versionsOf(plan.plainDays))) {
    throw attachOutdated();
  }
  const plannedIds = plan.exceptions.map((exception) => exception.item.id);
  if (
    !isDeepStrictEqual(
      days.exceptions.map((day) => day.item.id),
      plannedIds,
    )
  )
    throw attachOutdated();
  // Cancelling an occurrence takes the series row first, which is held here.
  const cancelledDays = await readCancelledDays(client, ids.eventsDatabaseId, plan.master.item);
  if (!isDeepStrictEqual(cancelledDays, plan.cancelledDays)) throw attachOutdated();
  const binding = await getSpaceEventBindingById(client, spaceId, bindingId, { lock: "share" });
  if (binding?.state !== "active" || binding.role !== "sourceOfTruth" || binding.userId !== userId) {
    throw attachOutdated();
  }
  if (binding.privateDetails !== privateDetails) throw attachOutdated();
  if (await hasLinkedContent(client, ids, plan.master.item.id, days)) {
    throw attachOutdated();
  }
  if (await hasWaitingAttendeesChange(client, plan.master.item.id)) throw attachOutdated();
  // The purge below deletes the push state, and the waiting push then finds nothing to send. A waiting cancellation has
  // its push state on the trashed occurrence item, whose push finds no series to exclude the day from.
  const unsent: string[] = [];
  for (const { planned: event, spaceEventId } of writes) {
    const waits = (await getEventPushState(client, event.item.id))?.status === "pending";
    if (waits || (spaceEventId === eventId && hasUnsentCancellation(plan))) unsent.push(spaceEventId);
  }
  const moved = await bindEventRemoteStates(
    client,
    spaceId,
    writes.map(({ planned: event, spaceEventId }) => ({ eventItemId: event.item.id, spaceEventId })),
  );
  if (moved !== writes.length) throw attachOutdated();
  // The series last.
  await removePersonalItems(
    client,
    ids.eventsDatabaseId,
    [...occurrences.map((occurrence) => occurrence.id), plan.master.item.id],
    attachOutdated,
  );
  return unsent;
}

/**
 * Hands the edits the personal push had not sent to the bound push, which sends what the provider does not hold yet.
 * Nothing once the member's binding is no longer the source: the edit never goes to a successor's calendar.
 */
async function pushUnsentEdits(
  pool: Pool,
  spaceId: string,
  written: WrittenAttach,
  unsent: readonly string[],
): Promise<void> {
  if (unsent.length === 0) return;
  await inSpaceTenant(pool, spaceId, async (client) => {
    const source = await getSourceOfTruthBinding(client, spaceId, written.eventId, { lock: "share" });
    if (source?.id !== written.bindingId) return;
    for (const eventId of unsent) {
      await recordBoundEventPushIntent(client, eventId, "update", source.id);
      await enqueueCalendarBoundEventPush(client, eventId);
    }
  });
}

/**
 * Undoes an attach that cannot be finished: with the Event's bindings held, unless the move is done after all
 * (`moved`), every active binding ends and the Event is trashed with its occurrence items, for another member may have
 * written into it. When the personal Event has no row left, the move was done and its state deleted since, or another
 * space took the Event: then only the member's `sourceOfTruth` binding ends and a successor may take over. An attach
 * whose source is no longer the member's leaves nothing to undo.
 */
async function undoAttach(pool: Pool, attach: Attach, eventId: string): Promise<"moved" | "undone"> {
  const { spaceId, userId, request } = attach;
  const outcome = await inSpaceTenant(pool, spaceId, async (client) => {
    const eventsDatabaseId = await requireEventsDatabaseId(client);
    const bindingIds = await lockActiveEventBindings(client, spaceId, eventId);
    const source = await getSourceOfTruthBinding(client, spaceId, eventId);
    if (source?.userId !== userId) return "undone";
    const { moved, personalEventExists } = await lookWhileBindingsAreHeld(pool, attach, eventId, source);
    if (moved) return "moved";
    if (!personalEventExists) {
      await endSpaceEventBindingsById(client, spaceId, [source.id]);
      return "sourceEnded";
    }
    const versions = await readVersions(client, eventsDatabaseId, eventId, lockItemById);
    await endSpaceEventBindingsById(client, spaceId, bindingIds);
    if (versions === null) return "undone";
    const [masterId, ...occurrenceIds] = versions.keys();
    const itemIds = [...occurrenceIds, ...(masterId === undefined ? [] : [masterId])];
    // The members can still read a trashed Event.
    if (request?.privateDetails === true) await clearPrivateDetails(client, eventsDatabaseId, userId, itemIds);
    await trashSpaceEvents(client, eventsDatabaseId, userId, itemIds);
    return "undone";
  });
  if (outcome !== "sourceEnded") return outcome;
  await takeOverSpaceEventSource(pool, spaceId, eventId);
  return "undone";
}

/** Lets the job bind the member's copy to the Event the space has; the refusal stands also when this fails. */
async function queuePairingOfMember(pool: Pool, { spaceId, userId }: Attach): Promise<void> {
  try {
    await inSpaceTenant(pool, spaceId, (client) => enqueueCalendarSpaceEventPairing(client, spaceId, { userId }));
  } catch (error) {
    logger.error(
      { spaceId, userId, errorName: errorName(error) },
      "Failed to queue the pairing of a member whose event is in the space already",
    );
  }
}

type AttachOutcome =
  | { kind: "attached"; eventId: string }
  | { kind: "refused"; error: ConflictError | NotFoundError }
  /** The member's binding ended meanwhile, with their membership or their role: the space Event stays as it is. */
  | { kind: "ended" };

async function refuse(
  pool: Pool,
  attach: Attach,
  eventId: string | null,
  error: ConflictError | NotFoundError,
): Promise<AttachOutcome> {
  if (eventId !== null && (await undoAttach(pool, attach, eventId)) === "moved") return { kind: "attached", eventId };
  if (error instanceof EventNotAttachableError && error.reason === "alreadyInSpace") {
    await queuePairingOfMember(pool, attach);
  }
  return { kind: "refused", error };
}

/**
 * Finishes the attach or undoes it; see the file comment. `spaceEventId` is the Event the pairing job settles, `null` for
 * a request, whose first space transaction makes or finds it. Whoever's move finishes it, the attach is `attached`.
 */
async function finishOrUndoAttach(pool: Pool, attach: Attach, spaceEventId: string | null): Promise<AttachOutcome> {
  const { spaceId, userId, request } = attach;
  let known = spaceEventId;
  for (let attempt = 1; attempt <= MAX_ATTACH_ATTEMPTS; attempt++) {
    const space = await readSpaceSide(pool, attach, known);
    const personal = await readPersonalSide(pool, attach, space);
    if (personal.kind === "moved") return { kind: "attached", eventId: personal.eventId };
    if (personal.kind === "refused") return refuse(pool, attach, space?.eventId ?? null, personal.error);
    if (known !== null) {
      if (space === null || space.source === null) return { kind: "ended" };
      if (space.versions === null) return refuse(pool, attach, known, attachConflict());
    }
    try {
      const { plan } = personal;
      const written = await inSpaceAsMember(pool, spaceId, userId, (client) =>
        writeSpaceEvents(pool, client, attach, plan, { space, known }),
      );
      known = written.eventId;
      const unsent = await inPersonalTenantOf(pool, userId, (client) => moveToSpace(client, attach, plan, written));
      await pushUnsentEdits(pool, spaceId, written, unsent);
      return { kind: "attached", eventId: written.eventId };
    } catch (error) {
      if (error instanceof EventNotAttachableError || error instanceof GuestsChangeOnItsWayError) {
        return refuse(pool, attach, space?.eventId ?? null, error);
      }
      if (!(error instanceof AttachOutdatedError)) throw error;
    }
  }
  // The queue repeats the job; a request has no later attempt.
  if (request === null) throw attachConflict();
  const left = known ?? (await readSpaceSide(pool, attach, null))?.eventId ?? null;
  return refuse(pool, attach, left, attachConflict());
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
  contentFound: () => Error,
): Promise<void> {
  const queueAffinity = createActionQueueAffinity();
  const { rows } = await client.query<{ cutoff: Date }>("SELECT now() + interval '1 second' AS cutoff");
  const cutoff = rows[0]?.cutoff;
  if (cutoff === undefined) throw new Error("The database returned no time");
  // All are trashed before the first is purged, so that no series takes over the day of an occurrence removed with it.
  for (const itemId of itemIds) {
    await itemDeleteWithClient(client, databaseId, itemId, { queueAffinity, writer: CALENDAR_BINDING_WRITER });
  }
  for (const itemId of itemIds) {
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

async function inSpaceAsMember<T>(
  pool: Pool,
  spaceId: string,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const role = await requireWritingMember(pool, spaceId, userId);
  return runDetachedAsSystem("calendar-binding-attach", () =>
    runInSpace(spaceId, { userId, role }, () => withTransaction(pool, work)),
  );
}

/** The series master or single Event an id stands for: the id itself, or the series of an occurrence or exception. */
function readMasterId(pool: Pool, userId: string, eventId: string): Promise<string> {
  return inPersonalTenantOf(pool, userId, async (client) => {
    const occurrence = parseOccurrenceId(eventId);
    if (occurrence !== null) return occurrence.seriesId;
    const found = await getItemById(client, await requireEventsDatabaseId(client), eventId);
    const seriesId = found?.properties[EVENT_SERIES_ID_PROPERTY_KEY];
    if (typeof seriesId !== "string") return eventId;
    if (found?.deletedAt !== null) throw new NotFoundError("Not found");
    return seriesId;
  });
}

/**
 * Attaches the Event, or the series an occurrence or exception belongs to, to the space as the member's. The user comes
 * from the session. It answers the space Event also when the pairing job or another request finished the attach. It
 * refuses with 404 for a user who is no active member of an active space or an Event that is gone, 403 for a viewer, 409
 * `event_not_attachable` with a `reason`, 400 for a project that is not a live project of the space, and 409 `conflict`
 * when the Event kept changing or a change of its guests is on its way to the provider. What an earlier attempt left in
 * the space is undone when the Event is refused or kept changing. It stays without the member's binding when another
 * space took the Event, when another member's calendar became its source or when the member lost the right to write.
 * After any other failure, a refused project included, the pairing job settles what is left.
 */
export async function attachEventToSpace(
  pool: Pool,
  input: AttachEventToSpaceInput,
): Promise<AttachEventToSpaceResult> {
  const { userId, spaceId, projectId, privateDetails } = input;
  await requireWritingMember(pool, spaceId, userId);
  const personalEventId = await readMasterId(pool, userId, input.eventId);
  const outcome = await finishOrUndoAttach(
    pool,
    { userId, spaceId, personalEventId, request: { projectId, privateDetails } },
    null,
  );
  if (outcome.kind === "attached") return { spaceId, eventId: outcome.eventId };
  if (outcome.kind === "refused") throw outcome.error;
  // What usually ended the binding is the end of the member's right to write.
  await requireWritingMember(pool, spaceId, userId);
  throw attachConflict();
}

/**
 * The pairing job's first step: finishes or undoes the attach of a space Event whose active `sourceOfTruth` binding has
 * no bound state, which a request that failed on its way leaves. The member is the binding's, never a value of the job's
 * payload. A conflict when the attempts are used up, for the queue to repeat.
 */
export async function settleSpaceEventAttach(pool: Pool, spaceId: string, spaceEventId: string): Promise<void> {
  const attach = await inSpaceTenant(pool, spaceId, async (client): Promise<Attach | null> => {
    const source = await getSourceOfTruthBinding(client, spaceId, spaceEventId);
    if (source?.userId == null) return null;
    const personalEventId = await readPersonalEventId(client, await requireEventsDatabaseId(client), spaceEventId);
    return { userId: source.userId, spaceId, personalEventId, request: null };
  });
  if (attach === null) return;
  try {
    const outcome = await finishOrUndoAttach(pool, attach, spaceEventId);
    if (outcome.kind === "refused") {
      logger.info({ spaceId, eventId: spaceEventId, code: outcome.error.code }, "Undid an unfinished event attach");
    }
  } catch (error) {
    if (!(error instanceof NotFoundError || error instanceof ForbiddenError)) throw error;
    // Losing the membership or the right to write ended the binding: nothing is left to finish.
    const source = await inSpaceTenant(pool, spaceId, (client) =>
      getSourceOfTruthBinding(client, spaceId, spaceEventId),
    );
    if (source?.userId === attach.userId) throw error;
  }
}
