// The days on which a series takes place as the calendar shows it, and whether two series take place on the same ones.
// A series is read in its own tenant and compared as plain days, so no transaction reads the two tenants of a pair.
import { isDeepStrictEqual } from "node:util";
import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import { getCalendarClock } from "../calendarTime.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemTimezone } from "../systemSettings.js";
import { eventSeriesDatesInRange, readEventSeries, readSyncedEventSeries } from "./eventSeries.js";
import { readTime } from "./eventTime.js";
import { recurrenceDatesInZone, shiftDays } from "./recurrenceExpansion.js";
import { dayOfStart, EVENT_CANCELLED_PROPERTY_KEY, namesLocalStart, readEventTimeZone } from "./syncedEventFields.js";

/** Both days inclusive. */
interface DayWindow {
  from: string;
  to: string;
}

/** The days of a series in its own zone, whichever kind of rule it has. */
export interface SeriesCalendar {
  /** The day of the series row. */
  firstDay: string;
  /** Ascending; a day on which the series takes place twice is listed twice. */
  daysIn: (window: DayWindow) => string[];
}

const seriesItemRow = z.object({
  /** `null` for an occurrence item. */
  series: z.record(z.string(), z.unknown()).nullable(),
  trashed: z.boolean(),
  cancelled: z.boolean(),
  date: z.string().nullable(),
  occurrence_date: z.string().nullable(),
  recurrence_id: z.string().nullable(),
});

/** The rule's days without the excluded ones; `null` for a rule or a zone that cannot be read. */
async function readRuleDays(client: PoolClient, properties: Record<string, unknown>): Promise<SeriesCalendar | null> {
  const zone = readEventTimeZone(properties);
  if (zone === undefined) return null;
  const fixed = readEventSeries(properties);
  if (fixed !== null) {
    return { firstDay: fixed.startDate, daysIn: ({ from, to }) => eventSeriesDatesInRange(fixed, from, to) };
  }
  const synced = readSyncedEventSeries(properties);
  if (synced === null || synced.rule === null) return null;
  const { rule, exceptions, startDate } = synced;
  const timeFrom = readTime(properties.timeFrom, "timeFrom") ?? null;
  const allDay = timeFrom === null;
  const time = timeFrom ?? "00:00";
  const seriesZone = zone ?? (await getSystemTimezone(client));
  return {
    firstDay: startDate,
    daysIn: (window) =>
      recurrenceDatesInZone(rule, { date: startDate, time }, allDay, seriesZone, window).filter((date) =>
        exceptions.every((entry) => !namesLocalStart(entry, { date, time }, allDay)),
      ),
  };
}

/**
 * The days of the live, not cancelled series in the tenant in scope: those of its rule for which no occurrence item is
 * stored, live or trashed, and the own `date` of each live occurrence item that is not cancelled. The series and its
 * items are read in one statement. `null` for any other id, and when the days are not known: the rule is outside the
 * supported RRULE subset or the zone cannot be read.
 */
export async function readSeriesCalendar(client: PoolClient, seriesId: string): Promise<SeriesCalendar | null> {
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (events === null) return null;
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT CASE WHEN id = $2::uuid THEN properties END AS series, deleted_at IS NOT NULL AS trashed,
            COALESCE(properties->>$3, 'false') = 'true' AS cancelled, properties->>'date' AS date,
            properties->>'occurrenceDate' AS occurrence_date, properties->>'recurrenceId' AS recurrence_id
       FROM items
      WHERE database_id = $1 AND (id = $2::uuid OR properties->>'seriesId' = $2::uuid::text)`,
    [events.id, seriesId, EVENT_CANCELLED_PROPERTY_KEY],
  );
  const items = rows.map((raw) => seriesItemRow.parse(raw));
  const master = items.find((item) => item.series !== null);
  if (master === undefined || master.series === null || master.trashed || master.cancelled) return null;
  const rule = await readRuleDays(client, master.series);
  if (rule === null) return null;
  const occurrences = items.filter((item) => item !== master);
  const stored = new Set(
    occurrences.flatMap(({ occurrence_date, recurrence_id }) => [
      ...(occurrence_date === null ? [] : [occurrence_date]),
      ...(recurrence_id === null ? [] : [dayOfStart(recurrence_id)]),
    ]),
  );
  const own = occurrences.flatMap(({ trashed, cancelled, date }) =>
    trashed || cancelled || date === null ? [] : [date],
  );
  return {
    firstDay: rule.firstDay,
    daysIn: (window) =>
      [
        ...rule.daysIn(window).filter((day) => !stored.has(day)),
        ...own.filter((day) => day >= window.from && day <= window.to),
      ].sort(),
  };
}

const LAST_CALENDAR_DAY = "9999-12-31";

function shiftYears(day: string, years: number): string {
  const shifted = DateTime.fromISO(day, { zone: "utc" }).plus({ years });
  return shifted.year > 9999 ? LAST_CALENDAR_DAY : shifted.toFormat("yyyy-MM-dd");
}

/**
 * Whether both take place on the same days, and on at least one, from the later of the earlier first day and a year before
 * `today` to two years after the latest of the first days and `today`. A year each way is compared at a time, because the
 * first days can lie thousands of years apart.
 */
function onTheSameDays(one: SeriesCalendar, other: SeriesCalendar, today: string): boolean {
  const [earlier = today, later = today] = [one.firstDay, other.firstDay].sort();
  const yearAgo = shiftYears(today, -1);
  const end = shiftYears(later > today ? later : today, 2);
  let from = earlier > yearAgo ? earlier : yearAgo;
  let hasDays = false;
  for (;;) {
    const yearOn = shiftYears(from, 1);
    const window = { from, to: yearOn < end ? yearOn : end };
    const days = one.daysIn(window);
    if (!isDeepStrictEqual(days, other.daysIn(window))) return false;
    hasDays ||= days.length > 0;
    if (window.to === end) return hasDays;
    from = shiftDays(window.to, 1);
  }
}

/**
 * Whether the series of the member's personal tenant in scope takes place on the same days as `other`, a series read in
 * its own tenant. `false` also when the days of one of them are not known.
 */
export async function takesPlaceOnDaysOf(
  client: PoolClient,
  seriesId: string,
  other: SeriesCalendar | null,
): Promise<boolean> {
  if (other === null) return false;
  const own = await readSeriesCalendar(client, seriesId);
  return own !== null && onTheSameDays(own, other, (await getCalendarClock(client)).today());
}
