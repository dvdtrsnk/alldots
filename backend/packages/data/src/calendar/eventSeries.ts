// The one series test shared by occurrence materialization and the timeline, so both agree.
import { ValidationError } from "../errors.js";
import { occurrenceDatesInRange } from "../tasks/nextDueDate.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import {
  EVENT_RECURRENCE_END_PROPERTY_KEY,
  EVENT_RECURRENCE_PROPERTY_KEY,
  parseEventRecurrenceRule,
  type EventRecurrenceRule,
} from "./eventRecurrenceRule.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { parseRecurrenceRule, type RecurrenceRule } from "./recurrenceExpansion.js";
import {
  dayOfStart,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  isRegularEntry,
  readEventTimeZone,
  readExceptionDates,
  seriesTimeOf,
  type LocalStart,
} from "./syncedEventFields.js";

export interface EventSeriesDefinition {
  rule: EventRecurrenceRule;
  startDate: string;
  /** The inclusive last day with an occurrence; `null` for a series without an end. */
  recurrenceEnd: string | null;
  /** The days the regular entries of `exceptionDates` name, in the series' zone. */
  excludedDays: ReadonlySet<string>;
}

/** Unreadable stored `exceptionDates` exclude nothing. */
function readStoredExceptions(properties: Record<string, unknown>): LocalStart[] {
  return readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
}

function regularDays(properties: Record<string, unknown>): Set<string> {
  const from = seriesTimeOf(properties);
  const zone = readEventTimeZone(properties) ?? null;
  const regular = readStoredExceptions(properties).filter((entry) => isRegularEntry(entry, from, zone));
  return new Set(regular.map(dayOfStart));
}

/**
 * `null` without a valid `recurrence` rule or calendar `date`, or for an occurrence item (it has a `seriesId`,
 * even JSON `null`, as `readLiveEventSeries` reads it).
 */
export function readEventSeries(properties: Record<string, unknown>): EventSeriesDefinition | null {
  const recurrence = properties[EVENT_RECURRENCE_PROPERTY_KEY];
  const { date } = properties;
  if (recurrence === undefined || recurrence === null) return null;
  if (properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined || !isCalendarDate(date)) return null;
  try {
    const end = properties[EVENT_RECURRENCE_END_PROPERTY_KEY];
    return {
      rule: parseEventRecurrenceRule(recurrence),
      startDate: date,
      recurrenceEnd: isCalendarDate(end) ? end : null,
      excludedDays: regularDays(properties),
    };
  } catch (error) {
    if (error instanceof ValidationError) return null;
    throw error;
  }
}

/**
 * The series' days in `from`..`to`: rule days from its start through its `recurrenceEnd` without its excluded days.
 * Ascending.
 */
export function eventSeriesDatesInRange(series: EventSeriesDefinition, from: string, to: string): string[] {
  const last = series.recurrenceEnd !== null && series.recurrenceEnd < to ? series.recurrenceEnd : to;
  return occurrenceDatesInRange(series.rule, series.startDate, from, last).filter(
    (date) => !series.excludedDays.has(date),
  );
}

/** Throws `RangeError` for a non-`YYYY-MM-DD` date. */
export function eventSeriesOccursOn(series: EventSeriesDefinition, date: string): boolean {
  return eventSeriesDatesInRange(series, date, date).length > 0;
}

export interface SyncedEventSeriesDefinition {
  /** `null` for a rule outside the supported RRULE subset; such a series is shown once, at its own start. */
  rule: RecurrenceRule | null;
  exceptions: LocalStart[];
  startDate: string;
}

/**
 * A series the calendar sync stored with a raw `recurrenceRule` instead of `recurrence`. `null` like
 * `readEventSeries`, and for an Event that also carries `recurrence` (that rule wins).
 */
export function readSyncedEventSeries(properties: Record<string, unknown>): SyncedEventSeriesDefinition | null {
  const text = properties[EVENT_RECURRENCE_RULE_PROPERTY_KEY];
  const { date } = properties;
  if (typeof text !== "string" || text === "") return null;
  if (properties[EVENT_SERIES_ID_PROPERTY_KEY] !== undefined || !isCalendarDate(date)) return null;
  if (readEventSeries(properties) !== null) return null;
  return {
    rule: parseRecurrenceRule(text),
    exceptions: readStoredExceptions(properties),
    startDate: date,
  };
}

/** A row that stands for a whole series, with either kind of rule. */
export function isEventSeriesRow(properties: Record<string, unknown>): boolean {
  return readEventSeries(properties) !== null || readSyncedEventSeries(properties) !== null;
}
