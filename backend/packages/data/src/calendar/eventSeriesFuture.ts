// "This and all future events" of a local Event series with a `recurrence` rule: ending the series before a day, or
// splitting it there into a new series that the client then edits. Both run in the caller's transaction and lock the
// series row before any of its occurrence items, the order an occurrence's own writes take.
import { moveDaysElsewhere } from "./eventDaysElsewhereStore.js";
import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { z } from "zod";
import * as databasesStore from "../chokePoint/databasesStore.js";
import {
  createItemWithClient,
  updateItemWithClient,
  type CreateItemWithClientOptions,
} from "../chokePoint/itemWrites.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { CALENDAR_BINDING_WRITER, type WriterIdentity } from "../chokePoint/writerKind.js";
import { assertMemberMayWrite } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { copyItemMemberValues, lockMembersWithValues } from "../personalValues/memberPropertyValuesStore.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { firstOccurrenceAfter } from "../tasks/nextDueDate.js";
import type { Weekday } from "../tasks/taskRecurrenceRule.js";
import type { DatabaseRow, ItemRow } from "../types.js";
import { readActiveBinding } from "./boundEventWriteGuard.js";
import { CALENDAR_MODULE_ID } from "./calendarModuleId.js";
import { exceptionDatesWithStarts, occurrenceDayOf, readCancelledStarts } from "./cancelledOccurrences.js";
import { createEventInCalendar } from "./defaultCalendarCreateHook.js";
import {
  copiedEndDate,
  copiedProperties,
  copyEventEdges,
  EVENT_CALENDAR_RELATION_KEY,
  EVENT_PROPERTY_KEYS,
  liveEdgesOf,
} from "./duplicateCalendarItem.js";
import { EVENT_OCCURRENCE_DATE_PROPERTY_KEY, EVENT_SERIES_ID_PROPERTY_KEY } from "./eventOccurrenceId.js";
import {
  EVENT_RECURRENCE_END_PROPERTY_KEY,
  EVENT_RECURRENCE_PROPERTY_KEY,
  eventRecurrenceOccursOn,
  type EventRecurrenceRule,
} from "./eventRecurrenceRule.js";
import { readEventSeries, type EventSeriesDefinition } from "./eventSeries.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { isInAccountCalendar } from "./materializeEventOccurrence.js";
import { refreshSeriesNextOccurrenceDate } from "./nextOccurrenceSeriesHooks.js";
import { shiftDays } from "./recurrenceExpansion.js";
import { listPersonFields, removePersonFields } from "./sync/boundEventPushStore.js";
import {
  dayOfStart,
  EVENT_CANCELLED_PROPERTY_KEY,
  EVENT_EXCEPTION_DATES_PROPERTY_KEY,
  EVENT_RECURRENCE_ID_PROPERTY_KEY,
  EVENT_TIME_ZONE_PROPERTY_KEY,
  SPLIT_COPIED_KEYS,
  withKeysCopiedFromSeries,
  type LocalStart,
} from "./syncedEventFields.js";
import { withTimesInEventZone } from "./zonedEventEdit.js";

const seriesIdSchema = z.uuid();

const USER_WRITER: WriterIdentity = { writerKind: "user" };

const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const OCCURRENCE_PROPERTY_KEYS = [EVENT_SERIES_ID_PROPERTY_KEY, EVENT_OCCURRENCE_DATE_PROPERTY_KEY] as const;

export interface EndEventSeriesInput {
  seriesId: string;
  /** The first day without an occurrence. */
  from: string;
  userId: string;
}

export interface SplitEventSeriesInput extends EndEventSeriesInput {
  /** The day the occurrence of `from` moves to, and every later one by as many days; `from` when absent. */
  to?: string;
}

export interface SplitEventSeriesResult {
  /** The new series, or the series itself when nothing is split off. */
  item: ItemRow;
  created: boolean;
}

interface OccurrenceRow {
  id: string;
  properties: Record<string, unknown>;
}

interface LockedSeries {
  events: DatabaseRow;
  series: ItemRow;
  definition: EventSeriesDefinition;
  /** `undefined` when the series has no live calendar edge. */
  calendarId: string | undefined;
  /** The first day of the series (`firstDayOf`); `null` when it has none. */
  firstDay: string | null;
}

/** Whether a change from `from` on reaches the series' first day, and so the whole series. */
function reachesFirstDay(locked: LockedSeries, from: string): boolean {
  return locked.firstDay === null || from <= locked.firstDay;
}

function requireDate(value: string, field: string): string {
  if (!isCalendarDate(value)) throw new ValidationError(`'${field}' must be a calendar date YYYY-MM-DD`, { field });
  return value;
}

function requireSeriesId(value: string): string {
  if (!seriesIdSchema.safeParse(value).success) {
    throw new ValidationError("'seriesId' must be a UUID string", { field: "seriesId" });
  }
  // Occurrence items store the UUID in PostgreSQL's lower-case spelling.
  return value.toLowerCase();
}

function notFound(seriesId: string): NotFoundError {
  return new NotFoundError(`Series ${seriesId} not found`);
}

/**
 * The first rule day on or after the series' `date` that its `exceptionDates` do not name, or that they name and a live
 * occurrence item stands in for. Its `recurrenceEnd` and its cancelled days, of which it shows none, are not judged.
 */
async function firstDayOf(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  { rule, startDate, excludedDays }: EventSeriesDefinition,
): Promise<string | null> {
  const after = (day: string): string | null => firstOccurrenceAfter(rule, day, day, day, startDate);
  let first = eventRecurrenceOccursOn(rule, startDate, startDate) ? startDate : after(startDate);
  if (first === null || !excludedDays.has(first)) return first;
  const occurrences = await lockOccurrencesFrom(client, eventsDatabaseId, seriesId, startDate);
  const stoodInFor = new Set(occurrences.map(({ properties }) => occurrenceDayOf(properties)));
  while (first !== null && excludedDays.has(first) && !stoodInFor.has(first)) first = after(first);
  return first;
}

/**
 * The series row is locked first. `null` for a trashed series with a `recurrence` rule. Unknown ids, other tenants'
 * ids (RLS) and rows of other databases are not found alike; a live Event that is no local series with a
 * `recurrence` rule (a plain Event, an occurrence item, a series with a raw `recurrenceRule`, a series in an account
 * calendar, a space series that follows a member's calendar) answers 409 `conflict`, whoever asks. The binding is read
 * without its lock: the bound sync locks the binding before the series row, which is already locked here.
 */
async function lockLocalSeries(client: PoolClient, seriesId: string): Promise<LockedSeries | null> {
  const events = await databasesStore.getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  if (!events) throw notFound(seriesId);
  const series = await itemsStore.lockItemById(client, events.id, seriesId);
  if (!series) throw notFound(seriesId);
  const definition = readEventSeries(series.properties);
  if (series.deletedAt !== null) {
    if (definition === null) throw notFound(seriesId);
    return null;
  }
  const conflict = () => new ConflictError("The Event is no local repeating series", { field: "seriesId" }, "conflict");
  if (definition === null) throw conflict();
  const calendarId = (await liveEdgesOf(client, events.id, series.id, EVENT_CALENDAR_RELATION_KEY))?.edges[0]
    ?.counterpartId;
  if (calendarId !== undefined && (await isInAccountCalendar(client, calendarId))) throw conflict();
  if ((await readActiveBinding(client, series.id)) !== null) throw conflict();
  const firstDay = await firstDayOf(client, events.id, series.id, definition);
  return { events, series, definition, calendarId, firstDay };
}

/**
 * The live occurrence items of the series that stand for `from` or a later day, locked after the series row, in id
 * order. One a provider made names its day by `recurrenceId` alone.
 */
async function lockOccurrencesFrom(
  client: PoolClient,
  eventsDatabaseId: string,
  seriesId: string,
  from: string,
): Promise<OccurrenceRow[]> {
  const { rows } = await client.query<OccurrenceRow>(
    `SELECT id, properties FROM items
      WHERE database_id = $1 AND deleted_at IS NULL AND properties->>'seriesId' = $2
        AND coalesce(properties->>'occurrenceDate', left(properties->>'recurrenceId', 10)) COLLATE "C" >= $3
      ORDER BY id
      FOR NO KEY UPDATE`,
    [eventsDatabaseId, seriesId, from],
  );
  return rows;
}

async function trash(client: PoolClient, eventsDatabaseId: string, itemId: string, userId: string): Promise<void> {
  await itemDeleteWithClient(client, eventsDatabaseId, itemId, {
    queueAffinity: createActionQueueAffinity(),
    actingUserId: userId,
    writer: USER_WRITER,
  });
}

/** Keeps an earlier end the series already has. */
async function endBefore(client: PoolClient, locked: LockedSeries, from: string, userId: string): Promise<void> {
  const lastDay = shiftDays(from, -1);
  const current = locked.definition.recurrenceEnd;
  if (current !== null && current <= lastDay) return;
  await updateItemWithClient(
    client,
    {
      databaseId: locked.events.id,
      itemId: locked.series.id,
      propertiesPatch: { [EVENT_RECURRENCE_END_PROPERTY_KEY]: lastDay },
    },
    { writer: USER_WRITER, actingUserId: userId, humanWriterUserId: userId },
  );
}

/**
 * Deletes the occurrences of a series from `from` on. A `from` on or before the series' first day trashes the
 * series row as a delete of it does; otherwise the series ends the day before `from` and its live occurrence items
 * for `from` and later are trashed. A repeated call changes nothing, including one for a series already trashed.
 */
export async function endEventSeries(client: PoolClient, input: EndEventSeriesInput): Promise<void> {
  assertMemberMayWrite();
  const seriesId = requireSeriesId(input.seriesId);
  const from = requireDate(input.from, "from");
  const locked = await lockLocalSeries(client, seriesId);
  if (locked === null) return;
  if (reachesFirstDay(locked, from)) {
    await trash(client, locked.events.id, locked.series.id, input.userId);
    return;
  }
  for (const occurrence of await lockOccurrencesFrom(client, locked.events.id, seriesId, from)) {
    await trash(client, locked.events.id, occurrence.id, input.userId);
  }
  await endBefore(client, locked, from, input.userId);
}

function daysBetween(from: string, to: string): number {
  const days = DateTime.fromISO(to, { zone: "utc" }).diff(DateTime.fromISO(from, { zone: "utc" }), "days").days;
  return Math.round(days);
}

function shiftWeekday(weekday: Weekday, delta: number): Weekday {
  const shifted = WEEKDAYS[(((WEEKDAYS.indexOf(weekday) + delta) % 7) + 7) % 7];
  if (shifted === undefined) throw new RangeError(`Cannot shift ${weekday} by ${delta} days`);
  return shifted;
}

/** Weekdays move by `delta` days; month dates by `delta`, kept within 1..31. */
function shiftEventRecurrenceRule(rule: EventRecurrenceRule, delta: number): EventRecurrenceRule {
  switch (rule.kind) {
    case "weekdays": {
      const days = new Set(rule.days.map((day) => shiftWeekday(day, delta)));
      return { kind: "weekdays", days: WEEKDAYS.filter((day) => days.has(day)) };
    }
    case "nthWeekday":
      return { kind: "nthWeekday", n: rule.n, weekday: shiftWeekday(rule.weekday, delta) };
    case "monthDates": {
      const dates = new Set(rule.dates.map((date) => Math.min(31, Math.max(1, date + delta))));
      return { kind: "monthDates", dates: [...dates].sort((a, b) => a - b) };
    }
  }
}

function shiftStart(start: LocalStart, delta: number): LocalStart {
  const day = dayOfStart(start);
  return `${shiftDays(day, delta)}${start.slice(day.length)}`;
}

/**
 * The series' user fields and zone as an occurrence copies them, as a series that starts `delta` days after `from`,
 * with the rule, the end and the exception dates from `from` on moved by as many days. The `cancelledStarts`, which the
 * trashed occurrence items of the old series keep, are exception dates of the new one.
 */
function newSeriesProperties(
  locked: LockedSeries,
  from: string,
  delta: number,
  cancelledStarts: readonly string[],
): Record<string, unknown> {
  const { properties } = locked.series;
  const date = shiftDays(from, delta);
  const endDate = copiedEndDate(properties, date, undefined);
  const { rule, recurrenceEnd } = locked.definition;
  const exceptionDates = exceptionDatesWithStarts(properties, cancelledStarts)
    .filter((start) => dayOfStart(start) >= from)
    .map((start) => shiftStart(start, delta));
  return {
    ...copiedProperties(properties, EVENT_PROPERTY_KEYS),
    ...copiedProperties(properties, ["timeFrom", "timeTo", EVENT_TIME_ZONE_PROPERTY_KEY]),
    date,
    ...(endDate === undefined ? {} : { endDate }),
    [EVENT_RECURRENCE_PROPERTY_KEY]: shiftEventRecurrenceRule(rule, delta),
    ...(recurrenceEnd === null ? {} : { [EVENT_RECURRENCE_END_PROPERTY_KEY]: shiftDays(recurrenceEnd, delta) }),
    ...(exceptionDates.length === 0 ? {} : { [EVENT_EXCEPTION_DATES_PROPERTY_KEY]: exceptionDates }),
  };
}

/** The occurrence stands for the new series' day `delta` days later and moves with it. */
export function repointPatch(occurrence: OccurrenceRow, newSeriesId: string, delta: number): Record<string, unknown> {
  const patch: Record<string, unknown> = { [EVENT_SERIES_ID_PROPERTY_KEY]: newSeriesId };
  if (delta === 0) return patch;
  for (const key of [EVENT_OCCURRENCE_DATE_PROPERTY_KEY, "date", "endDate"] as const) {
    const value = occurrence.properties[key];
    if (isCalendarDate(value)) patch[key] = shiftDays(value, delta);
  }
  return patch;
}

/**
 * The original start an occurrence names, moved to the day it now stands for; `null` when there is nothing to move. Only
 * an occurrence stored while its series followed a member's calendar names one.
 */
export function movedOriginalStart(occurrence: OccurrenceRow, delta: number): string | null {
  const start = occurrence.properties[EVENT_RECURRENCE_ID_PROPERTY_KEY];
  return delta === 0 || typeof start !== "string" ? null : shiftStart(start, delta);
}

/**
 * Prepares an edit of a series from `from` on. A `from` on or before the series' first day with no move (`to`
 * absent or `from`) splits nothing and returns the series row. Otherwise a new series copies the series' user fields,
 * zone and edges as an occurrence materialization does, and in a space each member's own values, starts on `to`, and
 * has the rule, `recurrenceEnd` and the exception dates from `from` on moved by `to - from` days, the days of trashed
 * occurrence items among them; the live occurrence items for `from` and later move to it by as many days, and the
 * trashed ones stay with the old series; the old series ends the day before `from`, or is trashed when
 * the new one replaces all of it. Refused with 400 on `from` when the series has no rule day from `from` on because its
 * `recurrenceEnd` passed, and with 409 `conflict` when the series is `cancelled`: its rest would become a live series.
 */
export async function splitEventSeries(
  client: PoolClient,
  input: SplitEventSeriesInput,
): Promise<SplitEventSeriesResult> {
  assertMemberMayWrite();
  const seriesId = requireSeriesId(input.seriesId);
  const from = requireDate(input.from, "from");
  const to = input.to === undefined ? from : requireDate(input.to, "to");
  await lockMembersWithValues(client, seriesId);
  const locked = await lockLocalSeries(client, seriesId);
  if (locked === null) throw notFound(seriesId);
  const { events, series, definition } = locked;
  if (series.properties[EVENT_CANCELLED_PROPERTY_KEY] === true) {
    throw new ConflictError("The series is cancelled", { field: "seriesId" }, "conflict");
  }
  const delta = daysBetween(from, to);
  const replacesAll = reachesFirstDay(locked, from);
  if (replacesAll && delta === 0) return { item: series, created: false };
  if (definition.recurrenceEnd !== null && definition.recurrenceEnd < from) {
    throw new ValidationError("The series ends before 'from'", { field: "from" });
  }

  const { userId } = input;
  const options: CreateItemWithClientOptions = { writer: USER_WRITER, actingUserId: userId, humanWriterUserId: userId };
  const cancelledStarts = await readCancelledStarts(client, events.id, series);
  const properties = newSeriesProperties(locked, from, delta, cancelledStarts);
  const { calendarId } = locked;
  const createOptions = { ...options, allowedSystemKeys: SPLIT_COPIED_KEYS };
  const created = await withKeysCopiedFromSeries(SPLIT_COPIED_KEYS, () =>
    calendarId === undefined
      ? createItemWithClient(client, { databaseId: events.id, properties }, createOptions)
      : createEventInCalendar(client, { properties }, calendarId, createOptions),
  );
  await copyEventEdges(client, {
    databaseId: events.id,
    fromItemId: series.id,
    toItemId: created.id,
    writer: USER_WRITER,
    userId,
  });
  await copyItemMemberValues(client, { fromItemId: series.id, toItemId: created.id });
  await moveDaysElsewhere(client, series.id, created.id, from, delta);

  for (const occurrence of await lockOccurrencesFrom(client, events.id, seriesId, from)) {
    const propertiesPatch = repointPatch(occurrence, created.id, delta);
    const chosen = await listPersonFields(client, occurrence.id);
    await withTimesInEventZone(() =>
      updateItemWithClient(
        client,
        { databaseId: events.id, itemId: occurrence.id, propertiesPatch },
        { ...options, allowedSystemKeys: OCCURRENCE_PROPERTY_KEYS, systemOwnerProcess: CALENDAR_MODULE_ID },
      ),
    );
    // The day moved with its series, which is no choice of a person for that day.
    if (!chosen.has("schedule")) await removePersonFields(client, occurrence.id, ["schedule"]);
    const originalStart = movedOriginalStart(occurrence, delta);
    if (originalStart === null) continue;
    // `updateItemWithClient` takes a provider field only from the calendar sync and the calendar binding.
    await updateItemWithClient(
      client,
      {
        databaseId: events.id,
        itemId: occurrence.id,
        propertiesPatch: { [EVENT_RECURRENCE_ID_PROPERTY_KEY]: originalStart },
      },
      {
        writer: CALENDAR_BINDING_WRITER,
        actingUserId: userId,
        allowedSystemKeys: [EVENT_RECURRENCE_ID_PROPERTY_KEY],
      },
    );
  }
  await refreshSeriesNextOccurrenceDate(client, events.id, created.id);
  if (replacesAll) {
    await trash(client, events.id, series.id, userId);
  } else {
    await endBefore(client, locked, from, userId);
    await refreshSeriesNextOccurrenceDate(client, events.id, series.id);
  }

  const item = await itemsStore.getItemById(client, events.id, created.id);
  if (!item) throw new Error(`Item ${created.id} disappeared during its series split`);
  return { item, created: true };
}
