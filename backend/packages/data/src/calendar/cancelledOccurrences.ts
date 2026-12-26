// The days a series was cancelled on here. Each is kept by its trashed occurrence item, which its `exceptionDates` need
// not name; the purge of that item hands the day over to them.
import { isDeepStrictEqual } from "node:util";
import { currentTenantScope } from "@alldots/shared";
import type { PoolClient } from "pg";
import {
  runItemUpdatePreLockHooks,
  type ItemPurgeHook,
  type ItemPurgePreLockHook,
  type ItemRestoreHook,
  type ItemDeleteHook,
  type ItemRestorePreLockHook,
  type ItemTrashPreLockHookContext,
} from "../chokePoint/hooks.js";
import { getItemById, lockItemById, setTrashedItemProperty } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { CALENDAR_BINDING_WRITER } from "../chokePoint/writerKind.js";
import { isSpaceTenant } from "../personalValues/personalContext.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { isEventsDatabase } from "./boundEventWriteGuard.js";
import { getSourceOfTruthBinding } from "./calendarBindingStore.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { readTime } from "./eventTime.js";
import { isCalendarDate } from "./eventValidationHook.js";
import {
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  formatLocalStart,
  namesLocalStart,
  readExceptionDates,
  isRegularEntry,
  readEventTimeZone,
  seriesTimeOf,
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
 * The start a cancelled occurrence item takes off its series: the regular one of its day as the bare day, which is read
 * at the series' own time, else exactly the start it names. `null` for an item that names none.
 */
export function cancelledStartOf(
  occurrence: Readonly<Record<string, unknown>>,
  series: Readonly<Record<string, unknown>>,
): LocalStart | null {
  const named = occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  return regularDayOf(occurrence, series) ?? (typeof named === "string" && named !== "" ? named : null);
}

/**
 * The starts of the series' trashed occurrence items (`cancelledStartOf`), ascending. A start a live occurrence item
 * stands for is not cancelled, and an Event that is no series has none. The caller holds the series row when no
 * occurrence item may change meanwhile.
 */
export async function readCancelledStarts(
  client: PoolClient,
  eventsDatabaseId: string,
  series: { id: string; properties: Record<string, unknown> },
): Promise<LocalStart[]> {
  if (!isEventSeriesRow(series.properties)) return [];
  const { rows } = await client.query<{ properties: Record<string, unknown>; isTrashed: boolean }>(
    `SELECT properties, deleted_at IS NOT NULL AS "isTrashed" FROM items
      WHERE database_id = $1 AND properties->>$3 = $2`,
    [eventsDatabaseId, series.id, EVENT_SERIES_ID_PROPERTY_KEY],
  );
  const live = rows.filter((row) => !row.isTrashed).map((row) => row.properties);
  const starts = rows
    .filter((row) => row.isTrashed)
    .flatMap((row) => cancelledStartOf(row.properties, series.properties) ?? [])
    .filter((start) => !live.some((occurrence) => standsFor(occurrence, series.properties, start)));
  return [...new Set(starts)].sort();
}

/** Whether the item stands for `start`: the regular occurrence of its day, or for an extra date the very start it names. */
function standsFor(
  occurrence: Readonly<Record<string, unknown>>,
  series: Readonly<Record<string, unknown>>,
  start: LocalStart,
): boolean {
  return isRegularStartOf(series, start)
    ? regularDayOf(occurrence, series) === dayOfStart(start)
    : occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY] === start;
}

/** The series' `exceptionDates` with every start of `starts`, the regular ones first, which replace their days' others. */
export function exceptionDatesWithStarts(
  properties: Record<string, unknown>,
  starts: readonly LocalStart[],
): LocalStart[] {
  const regular = starts.filter((start) => isRegularStartOf(properties, start));
  let listed = exceptionDatesWith(properties, regular.map(dayOfStart));
  for (const start of starts.filter((entry) => !regular.includes(entry))) {
    listed = exceptionDatesWithStart({ ...properties, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: listed }, start);
  }
  return listed;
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

/** The start of the regular occurrence of `day` in the series with `properties`. */
export function regularStartOf(properties: Readonly<Record<string, unknown>>, day: string): LocalStart {
  return formatLocalStart({ date: day, time: seriesTimeOf(properties) });
}

/** Whether `start` is at the time the series with `properties` starts, or a bare day. */
export function isRegularStartOf(properties: Readonly<Record<string, unknown>>, start: LocalStart): boolean {
  return isRegularEntry(start, seriesTimeOf(properties), readEventTimeZone(properties) ?? null);
}

/**
 * The day whose regular occurrence the item stands for: its `occurrenceDate`, else that of the original start it names
 * when the series starts then. `null` for an item that names another start, which is an extra date or an exception from
 * before the series got another start time.
 */
export function regularDayOf(
  occurrence: Readonly<Record<string, unknown>>,
  series: Readonly<Record<string, unknown>>,
): string | null {
  const day = occurrence[EVENT_OCCURRENCE_DATE_PROPERTY_KEY];
  if (isCalendarDate(day)) return day;
  const start = occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  return typeof start === "string" && start !== "" && isRegularStartOf(series, start) ? dayOfStart(start) : null;
}

/** The series' `exceptionDates` without the entry of `start`, every regular one of its day for a regular start. */
export function exceptionDatesWithout(
  properties: Readonly<Record<string, unknown>>,
  start: LocalStart,
): LocalStart[] | null {
  const stored = readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  const isRegular = isRegularStartOf(properties, start);
  const kept = stored.filter((entry) =>
    isRegular ? !(dayOfStart(entry) === dayOfStart(start) && isRegularStartOf(properties, entry)) : entry !== start,
  );
  return kept.length === 0 ? null : kept;
}

/** The series' `exceptionDates` with `start`, which leaves the other entries of its day when it is an extra date. */
export function exceptionDatesWithStart(properties: Record<string, unknown>, start: LocalStart): LocalStart[] {
  if (isRegularStartOf(properties, start)) return exceptionDatesWith(properties, [dayOfStart(start)]);
  const stored = readExceptionDates(properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  return stored.includes(start) ? stored : withinExceptionDatesLimit([...stored, start]);
}

/**
 * Writes `exceptionDates` onto the series as the calendar binding, which records no push; nothing when the series holds
 * that list already. The caller holds the series row.
 */
export async function writeExceptionDates(
  client: PoolClient,
  series: { id: string; databaseId: string; properties: Record<string, unknown> },
  exceptionDates: LocalStart[] | null,
): Promise<void> {
  const stored = readExceptionDates(series.properties[EVENT_EXCEPTION_DATES_PROPERTY_KEY]);
  if (isDeepStrictEqual(exceptionDates ?? [], stored ?? [])) return;
  await updateItemWithClient(
    client,
    {
      databaseId: series.databaseId,
      itemId: series.id,
      propertiesPatch: { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDates },
    },
    { writer: CALENDAR_BINDING_WRITER, allowedSystemKeys: [EVENT_EXCEPTION_DATES_PROPERTY_KEY] },
  );
}

/**
 * The start an occurrence item of `series` stands for when no calendar tells it apart: the one it names when the list
 * excludes just that, which the trash of an extra date does, else the regular one of its day. `null` for an item that
 * names no day.
 */
export function listedStartOf(
  occurrence: Readonly<Record<string, unknown>>,
  series: Readonly<Record<string, unknown>>,
): LocalStart | null {
  const named = occurrence[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  const regular = regularDayOf(occurrence, series);
  const stored = readExceptionDates(series[EVENT_EXCEPTION_DATES_PROPERTY_KEY]) ?? [];
  if (regular === null && typeof named === "string" && stored.includes(named)) return named;
  const day = occurrenceDayOf(occurrence);
  return day === null ? null : regularStartOf(series, day);
}

/**
 * The restore of an occurrence in a space gives its day back: the regular entry leaves the series' list. An item that
 * names another start keeps the list as it is while a calendar is the source, whose push of the restore decides.
 */
export const cancelledOccurrenceRestoreHook: ItemRestoreHook = async ({ client, database, item }) => {
  if (!isEventsDatabase(database)) return;
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string" || !(await isSpaceTenant(client))) return;
  const series = await lockItemById(client, database.id, seriesId);
  if (series === null || series.deletedAt !== null || !isEventSeriesRow(series.properties)) return;
  const day = regularDayOf(item.properties, series.properties);
  let start = day === null ? null : regularStartOf(series.properties, day);
  if (start === null) {
    const scope = currentTenantScope();
    if (scope?.kind !== "tenant" || (await getSourceOfTruthBinding(client, scope.tenantId, seriesId)) !== null) return;
    start = listedStartOf(item.properties, series.properties);
  }
  if (start !== null) await writeExceptionDates(client, series, exceptionDatesWithout(series.properties, start));
};

/**
 * Stores, on a trashed Event that names a regular start of its series and has no `occurrenceDate`, that start's day. The
 * start it names tells the day only until the series gets another start time.
 */
export const trashedRegularDayHook: ItemDeleteHook = async ({ client, database, item }) => {
  if (!isEventsDatabase(database) || item.properties[EVENT_OCCURRENCE_DATE_PROPERTY_KEY] != null) return;
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  const start = item.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string" || typeof start !== "string" || start === "") return;
  const series = await getItemById(client, database.id, seriesId);
  if (series === null || !isRegularStartOf(series.properties, start)) return;
  const key = EVENT_OCCURRENCE_DATE_PROPERTY_KEY;
  await setTrashedItemProperty(client, database.id, item.id, key, dayOfStart(start), { keepVersion: true });
};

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
 * The purge of the item a cancelled day was kept by: a live series keeps its start on its `exceptionDates` from then on.
 * Written as the calendar binding, which records no push: the cancellation had its own. A start a live item of the
 * series stands for is left to that item. A trashed series, or one removed for good, gets nothing.
 */
export const cancelledOccurrencePurgeHook: ItemPurgeHook = async ({ client, database, item }) => {
  if (!isEventsDatabase(database)) return;
  const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
  if (typeof seriesId !== "string") return;
  const series = await lockItemById(client, database.id, seriesId);
  if (series === null || series.deletedAt !== null || !isEventSeriesRow(series.properties)) return;
  const start = cancelledStartOf(item.properties, series.properties);
  if (start === null || (await hasLiveOccurrenceAt(client, database.id, seriesId, series.properties, start))) return;
  const exceptionDates = exceptionDatesWithStart(series.properties, start);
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

/**
 * Whether a live occurrence item of the series stands for `start`: the regular one of its day, or for an extra date the
 * very start it names. With `shownOnly` a cancelled item does not count.
 */
export async function hasLiveOccurrenceAt(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  series: Record<string, unknown>,
  start: LocalStart,
  { shownOnly = false }: { shownOnly?: boolean } = {},
): Promise<boolean> {
  const { rows } = await client.query<{ properties: Record<string, unknown> }>(
    `SELECT properties FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>$4 = $2
        AND coalesce(properties->>'occurrenceDate', left(properties->>'recurrenceId', 10)) = $3`,
    [eventsDatabaseId, seriesId, dayOfStart(start), EVENT_SERIES_ID_PROPERTY_KEY],
  );
  return rows.some(
    ({ properties }) =>
      !(shownOnly && properties[EVENT_CANCELLED_PROPERTY_KEY] === true) && standsFor(properties, series, start),
  );
}

/**
 * The starts the series of `master` leaves out once it is the space's: `cancelledStarts` among them. The regular entry of a
 * day that one of the live `occurrences` stands for is not one, as a restored day stays on the member's list.
 */
export function listedDaysOfSeries(
  master: Record<string, unknown>,
  cancelledStarts: readonly LocalStart[],
  occurrences: readonly Record<string, unknown>[],
): LocalStart[] {
  let listed = exceptionDatesWithStarts(master, cancelledStarts);
  for (const occurrence of occurrences) {
    const day = regularDayOf(occurrence, master);
    if (day === null) continue;
    const series = { ...master, [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: listed };
    listed = exceptionDatesWithout(series, regularStartOf(series, day)) ?? [];
  }
  return listed;
}
