// What the calendar sync makes of an occurrence whose own version the provider dropped: while the series still has the
// occurrence, its item takes the series' content again and follows it, as an occurrence item no provider holds does.
import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { namesStart } from "./cancelledOccurrences.js";
import { copiedEndDate, EVENT_PROPERTY_KEYS } from "./duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { occursOn } from "./materializeEventOccurrence.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
  readEventTimeZone,
  readExceptionDates,
  type LocalStart,
} from "./syncedEventFields.js";

/** The keys a write of `resetPatch` names besides the user's own, for the write's `allowedSystemKeys`. */
export const RESET_SYSTEM_KEYS = [
  EVENT_TIME_ZONE_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_OCCURRENCE_DATE_PROPERTY_KEY,
] as const;

/**
 * Whether `series`, an Event's properties or a provider's fields of one, has a rule day at `start` and leaves out
 * neither that start nor the day. `false` for an Event that is no series and for a rule that cannot be read.
 */
export async function hasOccurrenceAt(
  client: PoolClient,
  series: Record<string, unknown>,
  start: LocalStart,
): Promise<boolean> {
  if ((await occursOn(client, series, dayOfStart(start))) !== true) return false;
  return !namesStart(readExceptionDates(series[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [], start);
}

/**
 * What `occurrence` changes to be the series' plain occurrence on `day`: the series' content at the series' times, its
 * `occurrenceDate` instead of a provider's `recurrenceId`. `keptKeys` stay as the item has them.
 */
export function resetPatch(
  occurrence: Record<string, unknown>,
  series: Record<string, unknown>,
  day: string,
  keptKeys: readonly string[] = [],
): Record<string, unknown> {
  const given: Record<string, unknown> = {
    date: day,
    endDate: copiedEndDate(series, day, undefined) ?? null,
    [EVENT_TIME_ZONE_PROPERTY_KEY]: readEventTimeZone(series) ?? null,
    [EVENT_OCCURRENCE_DATE_PROPERTY_KEY]: day,
    [EVENT_RECURRENCE_ID_PROPERTY_KEY]: null,
  };
  for (const key of [...EVENT_PROPERTY_KEYS, "timeFrom", "timeTo"]) given[key] = series[key] ?? null;
  return Object.fromEntries(
    Object.entries(given).filter(
      ([key, value]) => !keptKeys.includes(key) && !isDeepStrictEqual(occurrence[key] ?? null, value),
    ),
  );
}
