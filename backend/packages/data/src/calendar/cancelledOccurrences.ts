// The days a series was cancelled on here. Each is kept by its trashed occurrence item, which its `exceptionDates` need
// not name; the purge of that item hands the day over to them.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import {
  runItemUpdatePreLockHooks,
  type ItemPurgeHook,
  type ItemPurgePreLockHook,
  type ItemRestorePreLockHook,
  type ItemTrashPreLockHookContext,
} from "../chokePoint/hooks.js";
import { getItemById, lockItemById } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { isEventsDatabase } from "./boundEventWriteGuard.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { readTime } from "./eventTime.js";
import { isCalendarDate } from "./eventValidationHook.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  formatLocalStart,
  namesLocalStart,
  readExceptionDates,
  startsAt,
  withinExceptionDatesLimit,
  type LocalStart,
} from "./syncedEventFields.js";

/** The day an occurrence item stands for: its `occurrenceDate`, else the day of the original start it names. */
export function occurrenceDayOf(properties: Record<string, unknown>): string | null {
  const day = properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (isCalendarDate(day)) return day;
  const start = properties[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  return typeof start === "string" ? dayOfStart(start) : null;
}

/**
 * The original start an occurrence item stands for: the one it names, else its `occurrenceDate` at the time its series
 * starts now.
 */
export function originalStartOf(
  occurrence: Record<string, unknown>,
  series: Record<string, unknown>,
): LocalStart | null {
  const named = occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  if (typeof named === "string" && named !== "") return named;
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (!isCalendarDate(day)) return null;
  return formatLocalStart({ date: day, time: readTime(series.timeFrom ?? null, "timeFrom") ?? null });
}

/**
 * The days of the series' trashed occurrence items, ascending. A day a live occurrence item stands for is not cancelled,
 * and an Event that is no series has none. The caller holds the series row when no occurrence item may change meanwhile.
 */
export async function readCancelledDays(
  client: PoolClient,
  eventsDatabaseId: string,
  series: { id: string; properties: Record<string, unknown> },
): Promise<string[]> {
  if (!isEventSeriesRow(series.properties)) return [];
  const { rows } = await client.query<{ day: string }>(
    `SELECT day
       FROM (SELECT coalesce(properties->>'occurrenceDate', left(properties->>'recurrenceId', 10)) COLLATE "C" AS day,
                    deleted_at
               FROM items
              WHERE database_id = $1 AND properties->>$3 = $2) occurrence
      WHERE day IS NOT NULL
      GROUP BY day
     HAVING bool_and(deleted_at IS NOT NULL)
      ORDER BY day`,
    [eventsDatabaseId, series.id, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.map(({ day }) => day);
}

/**
 * The series' `exceptionDates` with every day of `days`, each at the time the series starts now, which is the start a
 * raw rule and the providers compare; the stored list when it names all of them. The oldest days give way when the list
 * is full (`withinExceptionDatesLimit`).
 */
export function exceptionDatesWith(properties: Record<string, unknown>, days: readonly string[]): LocalStart[] {
  const stored = readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  const missing = startsAt(days, readTime(properties.timeFrom ?? null, "timeFrom") ?? null).filter(
    (start) => !namesStart(stored, start),
  );
  if (missing.length === 0) return stored;
  // An entry of such a day at another start is no occurrence of a raw rule or of the provider's: this one replaces it.
  const missingDays = new Set(missing.map(dayOfStart));
  return withinExceptionDatesLimit([...stored.filter((entry) => !missingDays.has(dayOfStart(entry))), ...missing]);
}

/** Whether an entry of `exceptionDates` names the occurrence that starts at `start`. */
export function namesStart(exceptionDates: readonly LocalStart[], start: LocalStart): boolean {
  const [date = "", time] = start.split("T");
  return exceptionDates.some((entry) => namesLocalStart(entry, { date, time: time ?? "" }, time === undefined));
}

/**
 * Lock order: what a write of the series takes before its row, then that row, before its occurrence item's, as
 * `seriesOccurrenceDeletePreLockHook` takes them. A trashed item keeps its series: only live ones move to the new series
 * of a split.
 */
async function lockSeriesOfTrashedItem({ client, database, itemId }: ItemTrashPreLockHookContext): Promise<void> {
  if (!isEventsDatabase(database)) return;
  const seriesId = (await getItemById(client, database.id, itemId))?.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string") return;
  await runItemUpdatePreLockHooks(EVENTS_MODULE_ID, {
    client,
    database,
    itemId: seriesId,
    patch: { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: null },
  });
  await lockItemById(client, database.id, seriesId);
}

export const cancelledOccurrencePurgePreLockHook: ItemPurgePreLockHook = lockSeriesOfTrashedItem;

/** The restore writes the series' `nextOccurrenceDate`. */
export const cancelledOccurrenceRestorePreLockHook: ItemRestorePreLockHook = lockSeriesOfTrashedItem;

/**
 * The purge of the item a cancelled day was kept by: a live series keeps the day on its `exceptionDates` from then on.
 * Written as the calendar binding, which records no push: the cancellation had its own. A day a live item of the
 * series stands for is left to that item. A trashed series, or one removed for good, gets nothing.
 */
export const cancelledOccurrencePurgeHook: ItemPurgeHook = async ({ client, database, item }) => {
  if (!isEventsDatabase(database)) return;
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  const day = occurrenceDayOf(item.properties);
  if (typeof seriesId !== "string" || day === null) return;
  const series = await lockItemById(client, database.id, seriesId);
  if (series === null || series.deletedAt !== null || !isEventSeriesRow(series.properties)) return;
  if (await hasLiveOccurrence(client, database.id, seriesId, day)) return;
  const exceptionDates = exceptionDatesWith(series.properties, [day]);
  if (isDeepStrictEqual(exceptionDates, series.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY])) return;
  await updateItemWithClient(
    client,
    {
      databaseId: database.id,
      itemId: seriesId,
      propertiesPatch: { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDates },
    },
    { writer: CALENDAR_BINDING_WRITER, allowedSystemKeys: [EVENT_EXCEPTION_DATES_PROPERTY_KEY] },
  );
};

async function hasLiveOccurrence(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  day: string,
): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM items
        WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$4 = $2
          AND coalesce(properties->>'occurrenceDate', left(properties->>'recurrenceId', 10)) = $3
     ) AS found`,
    [eventsDatabaseId, seriesId, day, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows[0]?.found === true;
}
