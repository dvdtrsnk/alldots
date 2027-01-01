import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createItemReportingReplay } from "../chokePoint/itemWrites.js";
import { lockItemById, lockItemForShare } from "../chokePoint/itemsStore.js";
import { lockTrashPurge } from "../chokePoint/itemTrash.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { createRelationIfAbsentWithClient } from "../chokePoint/relationOps.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import {
  getSourceOfTruthBinding,
  insertActiveSpaceEventBinding,
  putCalendarAddresses,
} from "../calendar/calendarBindingStore.js";
import { removePersonalItems } from "../calendar/calendarBinding.js";
import { listedDaysOfSeries, namesStart, readCancelledStarts } from "../calendar/cancelledOccurrences.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "../calendar/eventOccurrenceId.js";
import { EVENT_RECURRENCE_END_PROPERTY_KEY, EVENT_RECURRENCE_PROPERTY_KEY } from "../calendar/eventRecurrenceRule.js";
import { lockEventsForRemoval, readSeriesDays, REMINDER_KEYS } from "../calendar/seriesDays.js";
import { lockSpaceEventUids } from "../calendar/sync/boundEventPairing.js";
import { recordBoundEventPushIntent } from "../calendar/sync/boundEventPushStore.js";
import {
  enqueueCalendarBoundEventPush,
  enqueueCalendarSpaceEventPairing,
} from "../calendar/sync/calendarAccountSyncEnqueue.js";
import {
  bindEventRemoteStates,
  getEventRemoteState,
  resolveCalendarSyncIds,
} from "../calendar/sync/calendarSyncStore.js";
import { getEventPushState } from "../calendar/sync/eventPushStore.js";
import { snapshotFields } from "../calendar/sync/remoteEventPatch.js";
import { calendarAddressesOf } from "../calendar/sync/syncedInvitations.js";
import {
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
  readExceptionDates,
  type LocalStart,
  SYNCED_EVENT_PROPERTY_KEYS,
} from "../calendar/syncedEventFields.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import type { ItemRow } from "../types.js";

// A bound space Event for tests: the synced Event of a member moves into a space and follows their calendar, in one
// straight pass through the production stores. Nothing is refused, retried or undone.

export interface BindSyncedEventInput {
  userId: string;
  /** The series master or single Event in the member's personal tenant. */
  eventId: string;
  spaceId: string;
  projectId: string | null;
  privateDetails: boolean;
}

/** An Event of the personal tenant with its remote state. */
interface PlannedEvent {
  item: ItemRow;
  remoteId: string;
  baseSnapshot: Record<string, unknown>;
  /** The zone its times are wall clock in; `null` for an all-day Event without a zone. */
  timeZone: string | null;
}

interface Plan {
  calendarItemId: string;
  calendarAddresses: string[];
  master: PlannedEvent;
  exceptions: PlannedEvent[];
  /** The live occurrence items that hold nothing of their own: removed, never bound. */
  plainDays: ItemRow[];
  cancelledStarts: string[];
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

function spaceExceptionDates({ master, cancelledStarts, exceptions, plainDays }: Plan): LocalStart[] {
  const live = [...exceptions.map((day) => day.item), ...plainDays].map((item) => item.properties);
  return listedDaysOfSeries(master.item.properties, cancelledStarts, live);
}

/** The content of the series master or single Event, with the days the space's series leaves out. */
function spaceMasterContent(plan: Plan, privateDetails: boolean): SpaceEventContent {
  const content = spaceEventContent(plan.master, null, privateDetails);
  const listed = spaceExceptionDates(plan);
  const stored = readExceptionDates(plan.master.item.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  if (isDeepStrictEqual(listed, stored)) return content;
  const exceptionDates = listed.length === 0 ? null : listed;
  return { ...content, properties: { ...content.properties, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDates } };
}

async function readPlan(client: PoolClient, masterId: string): Promise<Plan> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The member has no calendars");
  // A change of the series that is open now, such as the cancellation of a day, is waited for and read.
  const item = await lockItemById(client, ids.eventsDatabaseId, masterId);
  const remote = item === null ? null : await getEventRemoteState(client, item.id);
  if (item === null || remote === null) throw new Error("The Event is not a synced one");
  const tenantZone = await getSystemTimezone(client);
  const seriesZone = text(item.properties[EVENT_TIME_ZONE_PROPERTY_KEY]) ?? snapshotZone(remote) ?? tenantZone;
  const days = await readSeriesDays(client, ids, item.id, remote.calendarItemId);
  if (days === null) throw new Error("A day of the series is in another calendar or holds something of its own");
  return {
    calendarItemId: remote.calendarItemId,
    calendarAddresses: await calendarAddressesOf(client, ids, remote.calendarItemId),
    master: plannedEvent(item, remote, tenantZone),
    exceptions: days.exceptions.map((day) => plannedEvent(day.item, day.remote, seriesZone)),
    plainDays: days.plainDays,
    cancelledStarts: await readCancelledStarts(client, ids.eventsDatabaseId, item),
  };
}

interface SpaceWrite {
  planned: PlannedEvent;
  spaceEventId: string;
}

/** The space Event, its exceptions, their project edge and the binding, in the space as the member. */
async function writeSpaceEvents(
  client: PoolClient,
  input: BindSyncedEventInput,
  plan: Plan,
): Promise<{ eventId: string; bindingId: string; writes: SpaceWrite[] }> {
  const { spaceId, userId, projectId, privateDetails } = input;
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) throw new Error("The space has no Events database");
  const icalUid = text(icalUidOf(plan.master));
  if (icalUid !== null) await lockSpaceEventUids(client, spaceId, [icalUid]);
  const project = projectId === null ? null : await getPropertyByKey(client, events.id, "project");

  const write = async (planned: PlannedEvent, content: SpaceEventContent): Promise<SpaceWrite> => {
    const { item } = await createItemReportingReplay(
      client,
      { databaseId: events.id, properties: content.properties },
      { writer: CALENDAR_BINDING_WRITER, allowedSystemKeys: BINDING_SYSTEM_KEYS, actingUserId: userId },
    );
    if (Object.keys(content.personalValues).length > 0) {
      await setPersonalValuesWithClient(
        client,
        { itemId: item.id, values: content.personalValues },
        { writer: CALENDAR_BINDING_WRITER, actingUserId: userId },
      );
    }
    if (project !== null && projectId !== null) {
      await createRelationIfAbsentWithClient(
        client,
        { relationPropertyId: project.id, callerItemId: item.id, targetItemId: projectId },
        undefined,
        CALENDAR_BINDING_WRITER,
        userId,
      );
    }
    return { planned, spaceEventId: item.id };
  };
  const master = await write(plan.master, spaceMasterContent(plan, privateDetails));
  const writes = [master];
  for (const exception of plan.exceptions) {
    writes.push(await write(exception, spaceEventContent(exception, master.spaceEventId, privateDetails)));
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
  await putCalendarAddresses(client, userId, plan.calendarItemId, plan.calendarAddresses);
  await enqueueCalendarSpaceEventPairing(client, spaceId, { eventId: master.spaceEventId });
  return { eventId: master.spaceEventId, bindingId: binding.id, writes };
}

/** Moves the remote states to the space Events and removes the personal items; answers those with an unsent edit. */
async function moveRemoteStates(
  client: PoolClient,
  spaceId: string,
  plan: Plan,
  { eventId, writes }: { eventId: string; writes: SpaceWrite[] },
): Promise<string[]> {
  const ids = await resolveCalendarSyncIds(client);
  if (ids === null) throw new Error("The member has no calendars");
  await lockTrashPurge(client);
  await lockItemForShare(client, ids.calendarsDatabaseId, plan.calendarItemId);
  const occurrences = [...plan.exceptions.map((exception) => exception.item), ...plan.plainDays];
  const itemIds = occurrences.map((occurrence) => occurrence.id);
  await lockEventsForRemoval(client, ids.eventsDatabaseId, [plan.master.item.id, ...[...itemIds].sort()]);
  // The purge deletes the push state, so an edit the provider does not have yet is read first.
  const sent = readExceptionDates(snapshotFields(plan.master.baseSnapshot).exceptionDates) ?? [];
  const unsentCancellation = spaceExceptionDates(plan).some((start) => !namesStart(sent, start));
  const unsent: string[] = [];
  for (const { planned, spaceEventId } of writes) {
    const waits = (await getEventPushState(client, planned.item.id))?.status === "pending";
    if (waits || (spaceEventId === eventId && unsentCancellation)) unsent.push(spaceEventId);
  }
  await bindEventRemoteStates(
    client,
    spaceId,
    writes.map(({ planned, spaceEventId }) => ({ eventItemId: planned.item.id, spaceEventId })),
  );
  // The series last.
  await removePersonalItems(
    client,
    ids.eventsDatabaseId,
    [...itemIds, plan.master.item.id],
    () => new Error("A personal Event has page content"),
  );
  return unsent;
}

/**
 * Binds the member's synced Event to the space and answers the space Event, the series master for a series. A day of
 * the series that is only stored is not copied and a cancelled one is an exception date. With `privateDetails` the
 * description and the link stay the member's private note.
 */
export async function bindSyncedEvent(
  pool: Pool,
  input: BindSyncedEventInput,
): Promise<{ spaceId: string; eventId: string }> {
  const { spaceId, userId } = input;
  const membership = await runDetachedAsSystem("boundEventAttach", () =>
    getActiveSpaceMembership(pool, spaceId, userId),
  );
  if (membership === null) throw new Error("The person is not a member of the space");
  const inSpace = <T>(work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runDetachedAsSystem("boundEventAttach", () =>
      runInSpace(spaceId, { userId, role: membership.role }, () => withTransaction(pool, work)),
    );

  const plan = await inPersonalTenantOf(pool, userId, (client) => readPlan(client, input.eventId));
  const written = await inSpace((client) => writeSpaceEvents(client, input, plan));
  const unsent = await inPersonalTenantOf(pool, userId, (client) => moveRemoteStates(client, spaceId, plan, written));
  if (unsent.length > 0) {
    await inSpace(async (client) => {
      const source = await getSourceOfTruthBinding(client, spaceId, written.eventId, { lock: "share" });
      if (source?.id !== written.bindingId) return;
      for (const eventId of unsent) {
        await recordBoundEventPushIntent(client, eventId, "update", source.id);
        await enqueueCalendarBoundEventPush(client, eventId);
      }
    });
  }
  return { spaceId, eventId: written.eventId };
}
