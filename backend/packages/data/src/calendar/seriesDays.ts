// What the live occurrence items of a series in an account calendar are when the series is shared (the attach, the
// pairing, an accepted merge): exceptions the provider holds, or days that hold nothing of their own, as one that was
// only opened or that the provider set back to its series, which go with the series.
import type { PoolClient } from "pg";
import { getItemById, getItemsByIds } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { setPersonalValuesWithClient } from "../chokePoint/personalValueOps.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import type { ItemRow } from "../types.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { RESET_SYSTEM_KEYS, resetPatch } from "./occurrenceReset.js";
import {
  getEventAccountCalendar,
  getEventPushState,
  getEventRemoteState,
  type CalendarSyncIds,
} from "./sync/calendarSyncStore.js";
import { EVENT_RECURRENCE_ID_PROPERTY_KEY } from "./syncedEventFields.js";

/** The values of a personal Event that become its member's own values in the space. */
export const REMINDER_KEYS = ["alertMinutes", "travelMinutes"] as const;

export interface SeriesDays {
  exceptions: { item: ItemRow; remote: NonNullable<Awaited<ReturnType<typeof getEventRemoteState>>> }[];
  /** The days that go with the series. Their linked and page content is the caller's to check. */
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
