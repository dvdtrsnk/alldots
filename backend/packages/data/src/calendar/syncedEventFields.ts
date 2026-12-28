// The provider fields of a synced Event: its own zone, a raw RRULE with its exceptions, and the original start an
// override replaces. The calendar sync and the calendar binding write them; the calendar module derives writes of its
// own: it clears the raw rule when the user edits `recurrence`, gives the exception dates the new start time a series
// is moved to, copies the zone of a series onto an occurrence item it materializes and onto the new series of a split,
// the original start onto an override, and the exception days a split takes along onto its new series. An Inbox card
// confirmed into a space of another zone gives its Event the person's zone. `cancelled` is written by the calendar sync
// and copied onto a materialized occurrence.
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { DateTime } from "luxon";
import { instantToWallClock, wallClockToInstant } from "../calendarTime.js";
import { occurrenceDatesInRange } from "../tasks/nextDueDate.js";
import { z } from "zod";
import type {
  ItemCreateHook,
  ItemPreWritePreparation,
  ItemPreWriteTransform,
  ItemUpdateHook,
} from "../chokePoint/hooks.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { ForbiddenError, ValidationError } from "../errors.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { isIanaZoneName } from "../timezone.js";
import type { DatabaseRow } from "../types.js";
import { EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import {
  EVENT_RECURRENCE_END_PROPERTY_KEY,
  EVENT_RECURRENCE_PROPERTY_KEY,
  parseEventRecurrenceRule,
  type EventRecurrenceRule,
} from "./eventRecurrenceRule.js";
import { readTime } from "./eventTime.js";
import {
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
} from "./syncedEventKeys.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { shiftDays } from "./recurrenceExpansion.js";
import type { Schedule } from "./timelineRead.js";

export {
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
};

export const SYNCED_EVENT_PROPERTY_KEYS = [
  EVENT_TIME_ZONE_PROPERTY_KEY,
  EVENT_RECURRENCE_RULE_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
] as const;

/** The provider keys an occurrence item takes from its series when the calendar module materializes it. */
export const OCCURRENCE_COPIED_KEYS = [
  EVENT_TIME_ZONE_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_CANCELLED_PROPERTY_KEY,
] as const;

/** The provider keys the new series of a split takes from the old one. */
export const SPLIT_COPIED_KEYS = [EVENT_TIME_ZONE_PROPERTY_KEY, EVENT_EXCEPTION_DATES_PROPERTY_KEY] as const;

const MAX_RULE_LENGTH = 2000;
const MAX_EXCEPTION_DATES = 1000;

/** A day, or a day and an `HH:MM` start, in the Event's zone. */
export type LocalStart = string;

function isLocalStart(value: unknown): value is LocalStart {
  if (typeof value !== "string") return false;
  const [date, time, ...rest] = value.split("T");
  if (rest.length > 0 || !isCalendarDate(date)) return false;
  if (time === undefined) return true;
  return /^\d{2}:\d{2}$/.test(time) && readTime(time, "timeFrom") === time;
}

const exceptionDatesSchema = z.array(z.string()).max(MAX_EXCEPTION_DATES);

/** `null` for a value that is no list of local starts. */
export function readExceptionDates(value: unknown): LocalStart[] | null {
  const parsed = exceptionDatesSchema.safeParse(value);
  if (!parsed.success || !parsed.data.every(isLocalStart)) return null;
  return parsed.data;
}

/** `starts` in order, without the oldest ones that are more than an Event may carry. */
export function withinExceptionDatesLimit(starts: readonly LocalStart[]): LocalStart[] {
  return [...starts].sort().slice(-MAX_EXCEPTION_DATES);
}

/** `null` for no zone (the tenant's); `undefined` for a value that is no IANA zone name. */
export function readEventTimeZone(properties: Record<string, unknown>): string | null | undefined {
  const value = properties[EVENT_TIME_ZONE_PROPERTY_KEY];
  if (value === undefined || value === null) return null;
  return typeof value === "string" && isIanaZoneName(value) ? value : undefined;
}

function daysFrom(from: string, to: string): number {
  return Math.round(DateTime.fromISO(to, { zone: "utc" }).diff(DateTime.fromISO(from, { zone: "utc" }), "days").days);
}

/**
 * An Event's wall-clock schedule in `eventZone` (`null`: the tenant's) as the tenant's wall clock. An all-day
 * schedule names days, not instants, and is not moved. A timed end that lands on the tenant's midnight is `24:00` of
 * the day before; without `timeTo`, `endDate` moves by as many days as the start did.
 */
export function scheduleInTenantZone(schedule: Schedule, eventZone: string | null, tenantZone: string): Schedule {
  if (eventZone === null || eventZone === tenantZone || schedule.timeFrom === null) return schedule;
  const start = instantToWallClock(
    wallClockToInstant(schedule.date, schedule.timeFrom, eventZone).toJSDate(),
    tenantZone,
  );
  if (schedule.timeTo === null) {
    const moved = daysFrom(schedule.date, start.date);
    return {
      date: start.date,
      endDate: schedule.endDate === null ? null : shiftDays(schedule.endDate, moved),
      timeFrom: start.time,
      timeTo: null,
    };
  }
  const endInstant = wallClockToInstant(schedule.endDate ?? schedule.date, schedule.timeTo, eventZone);
  const end = instantToWallClock(endInstant.toJSDate(), tenantZone);
  const closesDay = end.time === "00:00" && end.date > start.date;
  const lastDay = closesDay ? shiftDays(end.date, -1) : end.date;
  return {
    date: start.date,
    endDate: lastDay > start.date ? lastDay : null,
    timeFrom: start.time,
    timeTo: closesDay ? "24:00" : end.time,
  };
}

/**
 * Whether an entry of `exceptionDates` names the occurrence that starts at `start` in the series' zone: a day names that day's occurrence, a date-time the occurrence starting then.
 */
export function namesLocalStart(entry: LocalStart, start: { date: string; time: string }, allDay: boolean): boolean {
  if (!entry.includes("T")) return entry === start.date;
  return !allDay && entry === `${start.date}T${start.time}`;
}

/** What an override materialized for the occurrence at `start` stores as `recurrenceId`. */
export function formatLocalStart(start: { date: string; time: string | null }): LocalStart {
  return start.time === null ? start.date : `${start.date}T${start.time}`;
}

/** The day of a local start. */
export function dayOfStart(start: LocalStart): string {
  return start.slice(0, 10);
}

/** Whether two times of `date` are the same instant in `zone`, the series' own; without one they are compared as text. */
function isSameTime(date: string, time: string, other: string, zone: string | null): boolean {
  if (time === other) return true;
  if (zone === null) return false;
  return wallClockToInstant(date, time, zone).toMillis() === wallClockToInstant(date, other, zone).toMillis();
}

/** The time the series with `properties` starts at, `null` for one of whole days. */
export function seriesTimeOf(properties: Readonly<Record<string, unknown>>): string | null {
  return readTime(properties.timeFrom ?? null, "timeFrom") ?? null;
}

/**
 * Whether an entry of `exceptionDates` stands for the regular day of the series that starts at `from` in `zone`: a bare
 * day, or a start at that time. Any other names an extra date, a day of a further rule, or one from before the series
 * got another start time.
 */
export function isRegularEntry(entry: LocalStart, from: string | null, zone: string | null): boolean {
  if (!entry.includes("T")) return true;
  return from !== null && isSameTime(dayOfStart(entry), entry.slice(11), from, zone);
}

/**
 * The entries `starts` of a series that starts at `from` once it starts at `to`: a regular one is its day at the new time,
 * any other stays at its start. Such a one goes when the series changes between timed and whole days, or starts at that
 * very time, where it would name the regular day. `null` for none.
 */
export function exclusionsAt(
  starts: readonly LocalStart[],
  from: string | null,
  to: string | null,
  zone: string | null,
): LocalStart[] | null {
  const moved = starts.flatMap((entry) => {
    const date = dayOfStart(entry);
    if (isRegularEntry(entry, from, zone)) return [formatLocalStart({ date, time: to })];
    if ((from === null) !== (to === null)) return [];
    if (to !== null && entry.includes("T") && isSameTime(date, entry.slice(11), to, zone)) return [];
    return [entry];
  });
  return moved.length === 0 ? null : [...new Set(moved)];
}

/** The days `starts` name, each once and in their order, as starts at `time`; `null` for days alone. */
export function startsAt(starts: readonly LocalStart[], time: string | null): LocalStart[] {
  return [...new Set(starts.map(dayOfStart))].map((date) => formatLocalStart({ date, time }));
}

function assertValue(key: (typeof SYNCED_EVENT_PROPERTY_KEYS)[number], value: unknown): void {
  if (value === null) return;
  const valid =
    key === EVENT_TIME_ZONE_PROPERTY_KEY
      ? readEventTimeZone({ [key]: value }) !== undefined
      : key === EVENT_RECURRENCE_RULE_PROPERTY_KEY
        ? typeof value === "string" && value.trim() !== "" && value.length <= MAX_RULE_LENGTH
        : key === EVENT_EXCEPTION_DATES_PROPERTY_KEY
          ? readExceptionDates(value) !== null
          : isLocalStart(value);
  if (valid) return;
  const expected =
    key === EVENT_TIME_ZONE_PROPERTY_KEY
      ? "an IANA time zone name"
      : key === EVENT_RECURRENCE_RULE_PROPERTY_KEY
        ? `RRULE text of at most ${MAX_RULE_LENGTH} characters`
        : key === EVENT_EXCEPTION_DATES_PROPERTY_KEY
          ? `a list of at most ${MAX_EXCEPTION_DATES} dates YYYY-MM-DD or date-times YYYY-MM-DDTHH:MM`
          : "a date YYYY-MM-DD or a date-time YYYY-MM-DDTHH:MM";
  throw new ValidationError(`Property '${key}' must be ${expected}`, { field: key });
}

/** The written row: a raw rule belongs to a series row, an original start to an override of one. */
function assertRowShape(properties: Record<string, unknown>): void {
  const has = (key: string): boolean => properties[key] !== undefined && properties[key] !== null;
  if (has(EVENT_RECURRENCE_RULE_PROPERTY_KEY) && has(EVENT_RECURRENCE_PROPERTY_KEY)) {
    throw new ValidationError("An Event carries either 'recurrence' or 'recurrenceRule', not both", {
      field: EVENT_RECURRENCE_RULE_PROPERTY_KEY,
    });
  }
  if (has(EVENT_RECURRENCE_RULE_PROPERTY_KEY) && has(EVENT_SERIES_ID_PROPERTY_KEY)) {
    throw new ValidationError("An occurrence of a series cannot carry 'recurrenceRule'", {
      field: EVENT_RECURRENCE_RULE_PROPERTY_KEY,
    });
  }
  if (has(EVENT_RECURRENCE_ID_PROPERTY_KEY) && !has(EVENT_SERIES_ID_PROPERTY_KEY)) {
    throw new ValidationError("'recurrenceId' belongs to an occurrence of a series", {
      field: EVENT_RECURRENCE_ID_PROPERTY_KEY,
    });
  }
}

/** The provider keys the running create may name, whoever its writer is. */
const permittedKeysScope = new AsyncLocalStorage<readonly string[]>();

/** Runs `fn` as the calendar module's create of an Event that may take the provider keys `keys` from its series. */
export function withKeysCopiedFromSeries<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  return permittedKeysScope.run(keys, fn);
}

/**
 * Runs `fn` as the create of an Event that a person moves into a tenant of another zone and that names, as its
 * `timeZone`, the zone its wall-clock times are in.
 */
export function withZoneOfOtherTenant<T>(fn: () => Promise<T>): Promise<T> {
  return permittedKeysScope.run([EVENT_TIME_ZONE_PROPERTY_KEY], fn);
}

function isPermittedOnCreate(key: string): boolean {
  return permittedKeysScope.getStore()?.includes(key) === true;
}

function isProviderFieldWriter(writer: WriterIdentity): boolean {
  return (
    writer.writerKind === "system" &&
    (writer.systemProcess === "calendarSync" || writer.systemProcess === "calendarBinding")
  );
}

/** The calendar sync marks an Event `cancelled`; the calendar binding's writes never carry it. */
function assertCancelledWriter(values: Record<string, unknown>, writer: WriterIdentity): void {
  if (
    Object.hasOwn(values, EVENT_CANCELLED_PROPERTY_KEY) &&
    !(writer.writerKind === "system" && writer.systemProcess === "calendarSync")
  ) {
    throw ownerViolation(EVENT_CANCELLED_PROPERTY_KEY);
  }
}

function ownerViolation(key: string): ForbiddenError {
  return new ForbiddenError(
    `Property '${key}' is written only by the calendar sync`,
    { field: key },
    "owner_violation",
  );
}

function isEventsDatabase(database: DatabaseRow): boolean {
  return database.system && database.ownerModuleId === EVENTS_MODULE_ID;
}

function namedKeys(values: Record<string, unknown>): (typeof SYNCED_EVENT_PROPERTY_KEYS)[number][] {
  return SYNCED_EVENT_PROPERTY_KEYS.filter((key) => Object.hasOwn(values, key));
}

/**
 * Only the calendar sync and the calendar binding name the provider fields on a create, and only the calendar sync
 * `cancelled`, except the keys permitted by `withKeysCopiedFromSeries` and `withZoneOfOtherTenant`. Values are judged
 * for every writer.
 */
export const syncedEventItemCreateHook: ItemCreateHook = async ({ database, properties, writer }) => {
  if (!isEventsDatabase(database)) return;
  if (!isPermittedOnCreate(EVENT_CANCELLED_PROPERTY_KEY)) assertCancelledWriter(properties, writer);
  const keys = namedKeys(properties).filter((key) => properties[key] !== null);
  if (keys.length === 0) return;
  if (!isProviderFieldWriter(writer)) {
    const refused = keys.find((key) => !isPermittedOnCreate(key));
    if (refused !== undefined) throw ownerViolation(refused);
  }
  for (const key of keys) assertValue(key, properties[key]);
  assertRowShape(properties);
};

/**
 * Only the calendar sync and the calendar binding name the provider fields on an update, except what the calendar
 * module's transforms add to another writer's: the raw rule and its exceptions cleared together with a `recurrence` edit
 * (`syncedRecurrenceTransform`), and the exceptions at a new start time (`exceptionStartTransform`).
 */
export const syncedEventItemUpdateHook: ItemUpdateHook = async (context) => {
  const { database, item, propertiesPatch, writer } = context;
  if (!isEventsDatabase(database)) return;
  assertCancelledWriter(propertiesPatch, writer);
  const keys = namedKeys(propertiesPatch);
  if (keys.length === 0) return;
  if (!isProviderFieldWriter(writer)) {
    const clearsRule = Object.hasOwn(propertiesPatch, EVENT_RECURRENCE_PROPERTY_KEY);
    const isCleared = (key: string): boolean =>
      clearsRule &&
      propertiesPatch[key] === null &&
      (key === EVENT_RECURRENCE_RULE_PROPERTY_KEY || key === EVENT_EXCEPTION_DATES_PROPERTY_KEY);
    const refused = keys.find(
      (key) => !isCleared(key) && !(key === EVENT_EXCEPTION_DATES_PROPERTY_KEY && takesDerivedList(context)),
    );
    if (refused !== undefined) throw ownerViolation(refused);
  }
  for (const key of keys) assertValue(key, propertiesPatch[key]);
  assertRowShape(item.properties);
};

function hasRawRule(properties: Record<string, unknown> | undefined): boolean {
  const rule = properties?.[EVENT_RECURRENCE_RULE_PROPERTY_KEY];
  return rule !== undefined && rule !== null;
}

/**
 * The `exceptionDates` a write of `patch` by a person or an agent leaves the stored series with, when the write changes
 * its rule or start time; `undefined` when it keeps the stored list. A rule replaced by another loses the regular entries
 * whose day the old rule did not have, which were a further rule's, and a new start time moves the regular ones.
 */
function listAfterLocalWrite(
  stored: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): LocalStart[] | null | undefined {
  const starts = readExceptionDates(stored[EVENT_EXCEPTION_DATES_PROPERTY_KEY]);
  if (starts === null || starts.length === 0) return undefined;
  const from = seriesTimeOf(stored);
  const zone = readEventTimeZone(stored) ?? null;
  const own = ownRuleDaysReplaced(stored, patch);
  const kept = own === null ? starts : starts.filter((entry) => !isRegularEntry(entry, from, zone) || own(entry));
  const patched = Object.hasOwn(patch, "timeFrom") ? readTime(patch.timeFrom ?? null, "timeFrom") : undefined;
  const to = patched === undefined ? from : patched;
  const moved = to === from ? (kept.length === 0 ? null : kept) : exclusionsAt(kept, from, to, zone);
  return isDeepStrictEqual(moved, starts) ? undefined : moved;
}

/**
 * Whether the day of an entry is one the stored own rule had, for a write that replaces that rule with another; `null`
 * for any other write.
 */
function ownRuleDaysReplaced(
  stored: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): ((entry: LocalStart) => boolean) | null {
  const former = stored[EVENT_RECURRENCE_PROPERTY_KEY] ?? null;
  const next = patch[EVENT_RECURRENCE_PROPERTY_KEY] ?? null;
  const { date } = stored;
  if (former === null || next === null || isDeepStrictEqual(former, next) || !isCalendarDate(date)) return null;
  let rule: EventRecurrenceRule;
  try {
    rule = parseEventRecurrenceRule(former);
  } catch (error) {
    if (error instanceof ValidationError) return null;
    throw error;
  }
  return (entry) => occurrenceDatesInRange(rule, date, dayOfStart(entry), dayOfStart(entry)).length > 0;
}

/** Whether the write's `exceptionDates` are those its change of the series gives the stored ones. */
function takesDerivedList({ item, propertiesPatch, previous }: Parameters<ItemUpdateHook>[0]): boolean {
  const expected = listAfterLocalWrite({ ...item.properties, ...previous }, propertiesPatch);
  return expected !== undefined && isDeepStrictEqual(propertiesPatch[EVENT_EXCEPTION_DATES_PROPERTY_KEY], expected);
}

/**
 * A `recurrence` edit of a series that carries a raw rule replaces that rule: the raw rule and its exceptions are
 * cleared, and the sync serializes the simple rule. Edits that leave `recurrence` alone keep the raw rule.
 */
function clearRawRule(
  stored: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.hasOwn(patch, EVENT_RECURRENCE_PROPERTY_KEY) || !hasRawRule(stored)) return patch;
  if (Object.hasOwn(patch, EVENT_RECURRENCE_RULE_PROPERTY_KEY)) return patch;
  return { ...patch, [EVENT_RECURRENCE_RULE_PROPERTY_KEY]: null, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: null };
}

/**
 * What a provider rule written onto a stored Event also clears: the Event's `recurrence`, which a raw rule never sits
 * next to, and the `recurrenceEnd` that belonged to it.
 */
export function clearsRecurrenceReplacedByProviderRule(
  stored: Record<string, unknown> | undefined,
): Record<string, null> {
  const isSet = (key: string): boolean => stored?.[key] !== undefined && stored[key] !== null;
  if (!isSet(EVENT_RECURRENCE_PROPERTY_KEY)) return {};
  return {
    [EVENT_RECURRENCE_PROPERTY_KEY]: null,
    ...(isSet(EVENT_RECURRENCE_END_PROPERTY_KEY) ? { [EVENT_RECURRENCE_END_PROPERTY_KEY]: null } : {}),
  };
}

export const syncedRecurrenceTransform: ItemPreWriteTransform = async ({ stored, patch }) => {
  const cleared = clearRawRule(stored?.properties, patch);
  if (cleared !== patch || stored === null || ownRuleDaysReplaced(stored.properties, patch) === null) return cleared;
  const list = listAfterLocalWrite(stored.properties, patch);
  return list === undefined ? patch : { ...patch, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: list };
};

export const prepareSyncedRecurrence: ItemPreWritePreparation = async ({ stored, patch }) => ({
  patch: clearRawRule(stored?.properties, patch),
  deferredKeys: [],
});

/**
 * A new start time of a series made here (another time, timed to all-day or back) is the new time of the regular entries
 * of its `exceptionDates`, so that a raw rule and the provider, which compare the exact start, keep excluding the days.
 * The calendar sync and the calendar binding write the list themselves.
 */
export const exceptionStartTransform: ItemPreWriteTransform = async ({ stored, patch, writer }) => {
  if (stored === null || isProviderFieldWriter(writer) || !Object.hasOwn(patch, "timeFrom")) return patch;
  if (Object.hasOwn(patch, EVENT_EXCEPTION_DATES_PROPERTY_KEY)) return patch;
  const list = listAfterLocalWrite(stored.properties, patch);
  return list === undefined ? patch : { ...patch, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: list };
};

/** A prepared proposal names the edited time alone; the write that executes it moves the exceptions stored then. */
export const prepareExceptionStart: ItemPreWritePreparation = async ({ patch }) => ({ patch, deferredKeys: [] });
