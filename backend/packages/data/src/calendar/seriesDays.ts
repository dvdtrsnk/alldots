// What the live occurrence items of a series in an account calendar are when the series is shared (the attach, the
// pairing, an accepted merge): exceptions the provider holds, or days that hold nothing of their own, as one that was
// only opened or that the provider set back to its series, which go with the series; and what is tied to them.
import type { PoolClient } from "pg";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById, getItemsByIds } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { getRelationDefinitionByPropertyId, listRelationsForItems } from "../chokePoint/relationsStore.js";
import { hasPageContent } from "../docs/pageContent.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import type { ItemRow } from "../types.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { EVENT_PEOPLE_PROPERTY_KEY, readEventParticipantMetadata } from "./eventParticipantEdgeHook.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { RESET_SYSTEM_KEYS, resetPatch } from "./occurrenceReset.js";
import { getEventAccountCalendar, getEventRemoteState, type CalendarSyncIds } from "./sync/calendarSyncStore.js";
import { getEventPushState } from "./sync/eventPushStore.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY } from "./syncedEventFields.js";

/** The values of a personal Event that become its member's own values in the space. */
export const REMINDER_KEYS = ["alertMinutes", "travelMinutes"] as const;

export interface SeriesDays {
  exceptions: { item: ItemRow; remote: NonNullable<Awaited<ReturnType<typeof getEventRemoteState>>> }[];
  /** The days that go with the series unless something is tied to them (`hasLinkedContent`). */
  plainDays: ItemRow[];
}

/** The live occurrence items of the series, exceptions or not, in id order. */
export async function listLiveOccurrenceIds(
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

/** Whether the item is on its own day with the content, times, zone, length and reminders the series gives that day. */
function isPlainDay(occurrence: Record<string, unknown>, series: Record<string, unknown>): boolean {
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (!isCalendarDate(day)) return false;
  return Object.keys(resetPatch(occurrence, series, day, [EVENT_RECURRENCE_ID_PROPERTY_KEY])).length === 0;
}

/**
 * The live occurrence items of the series, each list in id order; `null` when one of them holds something the series'
 * calendar does not have: a remote state of another calendar, or no remote state and another calendar, a push that is not
 * settled or anything of its own. Moving a day to another calendar records no push while its content is the series'.
 * The series and its days are read in one statement, so a change of the series that they follow is never seen on only
 * some of them.
 */
export async function readSeriesDays(
  client: PoolClient,
  ids: CalendarSyncIds,
  masterId: string,
  calendarItemId: string,
): Promise<SeriesDays | null> {
  const days: SeriesDays = { exceptions: [], plainDays: [] };
  const occurrenceIds = await listLiveOccurrenceIds(client, ids.eventsDatabaseId, masterId);
  const items = new Map((await getItemsByIds(client, [masterId, ...occurrenceIds])).map((item) => [item.id, item]));
  const series = items.get(masterId);
  for (const id of occurrenceIds) {
    const item = items.get(id);
    // Trashed since the ids were read.
    if (series === undefined || item === undefined) continue;
    const remote = await getEventRemoteState(client, id);
    if (remote !== null) {
      if (remote.calendarItemId !== calendarItemId) return null;
      days.exceptions.push({ item, remote });
      continue;
    }
    if ((await getEventAccountCalendar(client, ids, id))?.calendarItemId !== calendarItemId) return null;
    const push = await getEventPushState(client, id);
    if ((push !== null && push.status !== "sent") || !isPlainDay(item.properties, series.properties)) return null;
    days.plainDays.push(item);
  }
  return days;
}

/**
 * Locks the Events that are about to be removed, in the order given, and answers the live ones as they are then. A write
 * that links an Event or gives its page a first text shares the row's key (`FOR KEY SHARE`), at the latest as it commits,
 * which only `FOR UPDATE` excludes: such a write is either committed and seen by a read that follows this lock, or it
 * waits, and then fails because the row is gone or is one side of a deadlock, whose loser starts over.
 */
export async function lockEventsForRemoval(
  client: PoolClient,
  eventsDatabaseId: string,
  eventIds: string[],
): Promise<Map<string, ItemRow>> {
  for (const id of eventIds) {
    await client.query<{ id: string }>("SELECT id FROM items WHERE database_id = $1 AND id = $2 FOR UPDATE", [
      eventsDatabaseId,
      id,
    ]);
  }
  return new Map((await getItemsByIds(client, eventIds)).map((item) => [item.id, item]));
}

async function relationDefinitionIdOf(client: PoolClient, databaseId: string, propertyKey: string): Promise<string> {
  const property = await getPropertyByKey(client, databaseId, propertyKey);
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!definition) throw new Error(`The '${propertyKey}' relation is missing`);
  return definition.id;
}

/** Whether any Event of `eventIds` has an edge on the relation `propertyKey` of `databaseId`, from either side. */
export async function hasEdges(
  client: PoolClient,
  databaseId: string,
  propertyKey: string,
  eventIds: string[],
): Promise<boolean> {
  const definitionId = await relationDefinitionIdOf(client, databaseId, propertyKey);
  return (await listRelationsForItems(client, definitionId, eventIds)).length > 0;
}

const LINKED_CONTENT_KEYS = ["transcript", "actionItems", "hostedTasks", "completedTasks", "files"] as const;

/**
 * Whether a guest of one of the Events has an invitation by e-mail that they did not decline. Once it is sent, a later
 * change of the time or place of the personal Event is mailed to them, and one still to be sent carries the Event as it
 * is then; a space Event mails neither.
 */
async function hasInvitedGuests(client: PoolClient, ids: CalendarSyncIds, eventIds: string[]): Promise<boolean> {
  const definitionId = await relationDefinitionIdOf(client, ids.eventsDatabaseId, EVENT_PEOPLE_PROPERTY_KEY);
  return (await listRelationsForItems(client, definitionId, eventIds)).some((edge) => {
    const { invitation } = readEventParticipantMetadata(edge.metadata);
    return invitation !== null && invitation.status !== "declined";
  });
}

/**
 * Whether the series, an exception or a plain day has a transcript, action items, hosted or completed tasks, files or page
 * content, the series or an exception has guests invited by e-mail (`hasInvitedGuests`), or a plain day has an edge the
 * series does not have (`hasOwnEdges`), an invitation of its own included.
 */
export async function hasLinkedContent(
  client: PoolClient,
  ids: CalendarSyncIds,
  masterId: string,
  { exceptions, plainDays }: SeriesDays,
): Promise<boolean> {
  const plainDayIds = plainDays.map((day) => day.id);
  const heldAtProvider = [masterId, ...exceptions.map(({ item }) => item.id)];
  const eventIds = [...heldAtProvider, ...plainDayIds];
  for (const key of LINKED_CONTENT_KEYS) {
    if (await hasEdges(client, ids.eventsDatabaseId, key, eventIds)) return true;
  }
  return (
    (await hasPageContent(client, eventIds)) ||
    (await hasInvitedGuests(client, ids, heldAtProvider)) ||
    (await hasOwnEdges(client, ids, masterId, plainDayIds))
  );
}

/**
 * Whether one of the days has an edge the series does not have: on any relation and from either side, as a Journal page and
 * a database of the member's own point at the day from theirs. The same item with other metadata counts; a participant
 * without a role is an attendee, and an `invitation` the series sent them is no difference, because an opened day does not
 * take it over. Two edges are left out: `readSeriesDays` judges the one to the calendar, and one to an Invitations item is
 * a reason of its own to refuse the attach and none for the pairing.
 */
async function hasOwnEdges(
  client: PoolClient,
  ids: CalendarSyncIds,
  masterId: string,
  dayIds: string[],
): Promise<boolean> {
  if (dayIds.length === 0) return false;
  const judgedElsewhere = [ids.calendarEventsRelationDefinitionId];
  const invitations = await getDatabaseByModuleId(client, INVITATIONS_MODULE_ID);
  if (invitations !== null) judgedElsewhere.push(await relationDefinitionIdOf(client, invitations.id, "event"));
  const { rows } = await client.query<{ id: string }>(
    `SELECT own.id
       FROM item_relations own
      WHERE (own.item_a = ANY($2::uuid[]) OR own.item_b = ANY($2::uuid[]))
        AND own.relation_definition_id <> ALL($3::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM item_relations series
           WHERE series.relation_definition_id = own.relation_definition_id
             AND $4::jsonb || (series.metadata - 'invitation') = $4::jsonb || own.metadata
             AND ((series.item_a = $1 AND own.item_a = ANY($2::uuid[]) AND series.item_b = own.item_b)
               OR (series.item_b = $1 AND own.item_b = ANY($2::uuid[]) AND series.item_a = own.item_a)))
      LIMIT 1`,
    [masterId, dayIds, judgedElsewhere, JSON.stringify({ role: "attendee" })],
  );
  return rows.length > 0;
}

/**
 * Gives the space item an earlier attempt of an attach made of an exception, which is the plain day `day` by now, what the
 * space series has that day, with the member's `personalValues` of the series and none of the exception's: in the trash it
 * would cancel the day. The caller holds the space series and its item.
 */
export async function resetSpaceDay(
  client: PoolClient,
  input: {
    eventsDatabaseId: string;
    userId: string;
    spaceSeriesId: string;
    /** Whether the attach keeps `description` and `url` as the member's private note. */
    privateDetails: boolean;
    spaceEventId: string;
    day: ItemRow;
    personalValues: Record<string, unknown>;
  },
): Promise<void> {
  const { eventsDatabaseId, userId, spaceEventId, day, personalValues } = input;
  const options = { writer: CALENDAR_BINDING_WRITER, actingUserId: userId };
  const occurrence = await getItemById(client, eventsDatabaseId, spaceEventId);
  const spaceSeries = await getItemById(client, eventsDatabaseId, input.spaceSeriesId);
  const date = day.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (occurrence === null || spaceSeries === null || !isCalendarDate(date))
    throw new Error("The stored day has no series");
  await updateItemWithClient(
    client,
    {
      databaseId: eventsDatabaseId,
      itemId: spaceEventId,
      propertiesPatch: resetPatch(occurrence.properties, spaceSeries.properties, date),
    },
    { ...options, allowedSystemKeys: RESET_SYSTEM_KEYS },
  );
  const values: Record<string, unknown> = input.privateDetails ? { privateNote: null } : {};
  for (const key of REMINDER_KEYS) values[key] = null;
  Object.assign(values, personalValues);
  await setPersonalValuesWithClient(client, { itemId: spaceEventId, values }, options);
}
