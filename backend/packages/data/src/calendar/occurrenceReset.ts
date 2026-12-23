// What the calendar sync makes of an occurrence whose own version the provider dropped: while the series still has the
// occurrence, its item takes the series' content again and follows it, as an occurrence item no provider holds does.
// And what tells that the provider took the day of such an item off the series, which its item then follows out.
import type { PoolClient } from "pg";
import { isDeepStrictEqual } from "node:util";
import { today } from "../calendarTime.js";
import { namesStart } from "./cancelledOccurrences.js";
import { copiedEndDate, EVENT_PROPERTY_KEYS } from "./duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { EVENT_RECURRENCE_PROPERTY_KEY } from "./eventRecurrenceRule.js";
import { readSyncedEventSeries } from "./eventSeries.js";
import { occursOn } from "./materializeEventOccurrence.js";
import type { RemoteEventFields } from "./sync/adapter.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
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

/** The fields of a series that say which days it has. */
const SERIES_DAY_KEYS = [
  "date",
  "timeFrom",
  EVENT_TIME_ZONE_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
] as const;

/** Whether the provider's `fields` of a series differ from its earlier ones in what says which days the series has. */
export function changesDays(fields: RemoteEventFields, base: Readonly<Record<string, unknown>>): boolean {
  return SERIES_DAY_KEYS.some((key) => !isDeepStrictEqual(fields[key] ?? null, base[key] ?? null));
}

/**
 * Whether `day`, the `occurrenceDate` of an occurrence item, is none of the days of `series` any more. An Event whose
 * rule was removed has its own day alone. A rule or zone that cannot be read loses no day.
 */
export async function isDayGone(client: PoolClient, series: Record<string, unknown>, day: string): Promise<boolean> {
  const synced = readSyncedEventSeries(series);
  if (synced !== null && (synced.rule === null || readEventTimeZone(series) === undefined)) return false;
  const occurs = await occursOn(client, series, day);
  if (occurs !== null) return !occurs;
  const hasRule = SERIES_RULE_KEYS.some((key) => (series[key] ?? null) !== null);
  return !hasRule && series.date !== day;
}

const SERIES_RULE_KEYS = [EVENT_RECURRENCE_PROPERTY_KEY, EVENT_RECURRENCE_RULE_PROPERTY_KEY] as const;

/** Whether the Event's own last day is before today in its zone, `tenantZone` for one without a zone. */
export function isPastEvent(properties: Record<string, unknown>, tenantZone: string): boolean {
  const lastDay = properties.endDate ?? properties.date;
  return typeof lastDay === "string" && lastDay < today(readEventTimeZone(properties) ?? tenantZone);
}
