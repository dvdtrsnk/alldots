// The days a series was cancelled on here, which its trashed occurrence items keep and its `exceptionDates` need not name.
import type { PoolClient } from "pg";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { readTime } from "./eventTime.js";
import {
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  formatLocalStart,
  namesLocalStart,
  readExceptionDates,
  type LocalStart,
} from "./syncedEventFields.js";

/**
 * The starts of the series' trashed occurrence items, ascending: the day each stands for, at the time the series starts
 * now, which is the start a raw rule compares `exceptionDates` with. A day a live occurrence item stands for is not
 * cancelled, and an Event that is no series has none. The caller holds the series row when no occurrence item may change
 * meanwhile.
 */
export async function readCancelledStarts(
  client: PoolClient,
  eventsDatabaseId: string,
  series: { id: string; properties: Record<string, unknown> },
): Promise<LocalStart[]> {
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
  const time = readTime(series.properties.timeFrom, "timeFrom") ?? null;
  return rows.map(({ day }) => formatLocalStart({ date: day, time }));
}

/** The series' `exceptionDates` with every start of `starts` they do not name yet; the stored list when they name all. */
export function exceptionDatesWith(properties: Record<string, unknown>, starts: readonly LocalStart[]): LocalStart[] {
  const stored = readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  const missing = starts.filter((start) => !namesStart(stored, start));
  return missing.length === 0 ? stored : [...stored, ...missing].sort();
}

/** Whether an entry of `exceptionDates` names the occurrence that starts at `start`. */
export function namesStart(exceptionDates: readonly LocalStart[], start: LocalStart): boolean {
  const [date = "", time] = start.split("T");
  return exceptionDates.some((entry) => namesLocalStart(entry, { date, time: time ?? "" }, time === undefined));
}
