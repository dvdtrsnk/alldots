import type { PoolClient } from "pg";
import { currentActingUserId } from "@alldots/shared";
import { appModuleClosedSql } from "../appModules/closedAppModuleDatabases.js";
import { projectPersonalValues } from "../personalValues/personalReads.js";
import { eventEnd, getCalendarClock, type WallClock } from "../calendarTime.js";
import { INVITATIONS_MODULE_ID } from "../seed/invitationsKeys.js";
import { EVENTS_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { taskDisplayDay } from "../tasks/taskDisplayDay.js";
import { TASK_DISPLAY_DAY_SQL } from "../tasks/taskDisplayDaySql.js";
import {
  EVENT_SERIES_ID_PROPERTY_KEY,
  parseOccurrenceId,
  SUBSCRIBED_EVENT_KEY_PROPERTY_KEY,
} from "./eventOccurrenceId.js";
import { listCalendarLocks, calendarLocksSpace } from "./calendarLockRead.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { readTime } from "./eventTime.js";
import { isCalendarDate } from "./eventValidationHook.js";
import { logger } from "./logger.js";
import { shiftDays } from "./recurrenceExpansion.js";
import { EVENT_CANCELLED_PROPERTY_KEY, readEventTimeZone, scheduleInTenantZone } from "./syncedEventFields.js";
import { createCalendarTimelineLookups, type CalendarTimelineLookups } from "./timelineLookups.js";
import { applyMemberDay } from "./timelineMemberDay.js";
import { attachTaskInEventState } from "./timelineTaskInEvent.js";
import {
  CALENDAR_TIMELINE_SOURCES,
  type CalendarDerivedTimelineItem,
  type CalendarEventOccurrence,
  type CalendarTimelineContext,
  type CalendarTimelineEntry,
  type CalendarTimelineItem,
} from "./timelineSources.js";

export interface StoredRow {
  id: string;
  properties: Record<string, unknown>;
  updated_at: Date;
  /** `items.version`, a `bigint` that pg returns as a string. */
  version: string;
}

/** Bound as `$4` by the candidate queries, against a stored value's first ten characters. */
const DAY_PATTERN = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";

/**
 * A companion Event is the page of a subscribed event, which the subscribed source shows; it is left out here.
 * Stored days are compared as text, never cast, so an unreadable value cannot fail the statement. A row whose days
 * do not start with a date is always a candidate, so `readSchedule` can log it. An Event with its own `timeZone` can
 * be stored a day away from the tenant day it is shown on, so its days are compared with `$5`..`$6`, a day wider.
 */
const EVENT_CANDIDATES_SQL = `
  SELECT i.id, i.properties, i.updated_at, i.version
    FROM items i
   CROSS JOIN LATERAL (SELECT left(i.properties->>'date', 10) AS first_day,
                              left(i.properties->>'endDate', 10) AS last_day,
                              jsonb_typeof(i.properties->'timeZone') = 'string' AS zoned) days
   WHERE i.database_id = $1 AND i.deleted_at IS NULL
     AND i.properties->>'date' <> ''
     AND i.properties->'${SUBSCRIBED_EVENT_KEY_PROPERTY_KEY}' IS NULL
     AND (days.first_day !~ $4
          OR days.last_day !~ $4
          OR (days.first_day COLLATE "C" <= $3 AND coalesce(days.last_day, days.first_day) COLLATE "C" >= $2)
          OR (days.zoned IS TRUE
              AND days.first_day COLLATE "C" <= $6 AND coalesce(days.last_day, days.first_day) COLLATE "C" >= $5))`;

/** Selected like `EVENT_CANDIDATES_SQL`, by the Task's display day. `seriesFilter` is a condition on row `i`. */
function taskCandidatesSql(seriesFilter: string): string {
  return `
  SELECT i.id, i.properties, i.updated_at, i.version
    FROM items i
   CROSS JOIN LATERAL (SELECT ${TASK_DISPLAY_DAY_SQL} AS day) days
   WHERE i.database_id = $1 AND i.deleted_at IS NULL
     AND ${seriesFilter}
     AND days.day IS NOT NULL
     AND (days.day !~ $4 OR days.day COLLATE "C" BETWEEN $2 AND $3)`;
}

/** Tasks of a series come only from the Task occurrence source. */
const TASK_CANDIDATES_SQL = taskCandidatesSql(`i.properties->>'seriesId' IS NULL`);

/**
 * Tasks whose `seriesId` no series projects any more: the history of a series that was restarted (new `series_id`)
 * or deleted stays as ordinary items with the old `seriesId`, which the projection never returns.
 */
const ORPHANED_SERIES_TASK_CANDIDATES_SQL = taskCandidatesSql(`i.properties->>'seriesId' IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM task_recurrence r
                      WHERE r.series_id::text = i.properties->>'seriesId' AND r.anchor_date IS NOT NULL)`);

export interface Schedule {
  date: string;
  endDate: string | null;
  timeFrom: string | null;
  timeTo: string | null;
}

type ScheduleKey = keyof Schedule;

/** Returns the first invalid key instead of a schedule. A Task has no `endDate`. */
export function readSchedule(
  kind: CalendarTimelineItem["kind"],
  properties: Record<string, unknown>,
): Schedule | { invalidKey: ScheduleKey } {
  const { date } = properties;
  if (!isCalendarDate(date)) return { invalidKey: "date" };
  let endDate: string | null = null;
  if (kind === "event" && properties.endDate != null) {
    if (!isCalendarDate(properties.endDate)) return { invalidKey: "endDate" };
    endDate = properties.endDate;
  }
  const timeFrom = readTime(properties.timeFrom, "timeFrom");
  if (timeFrom === undefined) return { invalidKey: "timeFrom" };
  const timeTo = readTime(properties.timeTo, "timeTo");
  if (timeTo === undefined) return { invalidKey: "timeTo" };
  return { date, endDate, timeFrom, timeTo };
}

/**
 * `readSchedule` as the tenant's wall clock: an Event with its own `timeZone` is converted from that zone. Returns
 * the first invalid key instead of a schedule.
 */
export function readZonedSchedule(
  kind: CalendarTimelineItem["kind"],
  properties: Record<string, unknown>,
  tenantZone: string,
): Schedule | { invalidKey: ScheduleKey | "timeZone" } {
  const schedule = readSchedule(kind, properties);
  if ("invalidKey" in schedule || kind !== "event") return schedule;
  const zone = readEventTimeZone(properties);
  if (zone === undefined) return { invalidKey: "timeZone" };
  return scheduleInTenantZone(schedule, zone, tenantZone);
}

/** Inclusive; the days of a schedule overlap `from`..`to`. */
export function overlapsRange(schedule: Pick<Schedule, "date" | "endDate">, from: string, to: string): boolean {
  return schedule.date <= to && (schedule.endDate ?? schedule.date) >= from;
}

/**
 * The stored wall-clock value, never the end instant formatted back: a time the zone skips on a daylight-saving
 * day would read an hour later. Only a timed Event without `timeTo` falls back to `eventEnd`.
 */
export function effectiveTo(kind: CalendarTimelineItem["kind"], schedule: Schedule, zone: string): string | null {
  const { date, endDate, timeFrom, timeTo } = schedule;
  if (timeFrom === null) return null;
  if (timeTo !== null) return timeTo;
  if (kind === "task") return timeFrom;
  return eventEnd({ date, endDate }, zone).toFormat("HH:mm");
}

interface EdgeRow {
  property_key: string;
  source_id: string;
  target_id: string;
}

/** Edges come in the order the generic relation expansion lists them. */
async function readEdges(
  client: PoolClient,
  databaseId: string,
  keys: readonly string[],
  itemIds: string[],
): Promise<EdgeRow[]> {
  const { rows } = await client.query<EdgeRow>(
    `SELECT p.key AS property_key,
            CASE WHEN d.property_id_a = p.id THEN e.item_a ELSE e.item_b END AS source_id,
            CASE WHEN d.property_id_a = p.id THEN e.item_b ELSE e.item_a END AS target_id
       FROM properties p
       JOIN relation_definitions d ON p.id IN (d.property_id_a, d.property_id_b)
       JOIN item_relations e ON e.relation_definition_id = d.id
        AND ((d.property_id_a = p.id AND e.item_a = ANY($3::uuid[]))
          OR (d.property_id_b = p.id AND e.item_b = ANY($3::uuid[])))
      WHERE p.database_id = $1 AND p.type = 'relation' AND p.key = ANY($2::text[])
      ORDER BY coalesce(e.metadata->>'addedAt', e.id::text), e.id`,
    [databaseId, keys, itemIds],
  );
  return rows;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * The colour a Project shows with: that of its first Area that has one, otherwise its own `color`. Read live, so
 * recolouring an Area recolours every item of its Projects, past and future, without rewriting any of them.
 */
export async function resolveProjectColors(
  lookups: CalendarTimelineLookups,
  projects: { id: string; properties: Record<string, unknown> }[],
): Promise<Map<string, string | null>> {
  const resolved = new Map<string, string | null>();
  if (projects.length === 0) return resolved;
  const areaColors = await lookups.areaColors();
  for (const { id, properties } of projects) {
    const keys = Array.isArray(properties.tags) ? (properties.tags as unknown[]) : [];
    const areaColor = keys.flatMap((key) => (typeof key === "string" ? [areaColors.get(key)] : [])).find(Boolean);
    resolved.set(id, areaColor ?? text(properties.color));
  }
  return resolved;
}

function minutes(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * What a client needs to remind of an Event or a Task itself, read from the item's (or its template's) properties. A
 * cancelled Event has no minutes, whatever is stored: the phones plan from these two values and not from the status.
 */
export function reminderInputs(
  kind: CalendarTimelineItem["kind"],
  properties: Record<string, unknown>,
): Pick<CalendarTimelineItem, "alertMinutes" | "travelMinutes" | "notifications" | "alarm"> {
  const cancelled = properties[EVENT_CANCELLED_PROPERTY_KEY] === true;
  return kind === "event"
    ? {
        alertMinutes: cancelled ? null : minutes(properties.alertMinutes),
        travelMinutes: cancelled ? null : minutes(properties.travelMinutes),
        notifications: false,
        alarm: false,
      }
    : {
        alertMinutes: null,
        travelMinutes: null,
        notifications: properties.notifications === true,
        alarm: properties.alarm === true,
      };
}

/**
 * The first live transcript per Event, in `readEdges` order. `Events.transcript` is property A of its definition
 * (the Events seed declares it), so the Event is `item_a` and the transcript `item_b`. While a disabled app module owns
 * the Transcripts database the statement finds no row, so no Event shows a transcript, its id or its status. The switch
 * is read without a lock, like the other listings.
 */
const EVENT_TRANSCRIPTS_SQL = `
  SELECT DISTINCT ON (e.item_a) e.item_a AS event_id, t.id AS transcript_id, t.properties->'status' AS status
    FROM properties p
    JOIN relation_definitions d ON d.property_id_a = p.id
    JOIN item_relations e ON e.relation_definition_id = d.id AND e.item_a = ANY($2::uuid[])
    JOIN items t ON t.database_id = (p.config->>'targetDatabaseId')::uuid
     AND t.id = e.item_b AND t.deleted_at IS NULL
    JOIN databases transcripts_db ON transcripts_db.id = t.database_id
   WHERE p.database_id = $1 AND p.type = 'relation' AND p.key = 'transcript'
     AND NOT ${appModuleClosedSql("transcripts_db", "")}
   ORDER BY e.item_a, coalesce(e.metadata->>'addedAt', e.id::text), e.id`;

/** One statement whatever the number of Events. */
export async function readEventTranscripts(
  client: PoolClient,
  eventsDatabaseId: string,
  eventIds: string[],
): Promise<Map<string, NonNullable<CalendarTimelineItem["transcript"]>>> {
  const { rows } = await client.query<{ event_id: string; transcript_id: string; status: unknown }>(
    EVENT_TRANSCRIPTS_SQL,
    [eventsDatabaseId, eventIds],
  );
  return new Map(rows.map((row) => [row.event_id, { id: row.transcript_id, status: text(row.status) }]));
}

/** A virtual occurrence's `<seriesId>@<date>` names no item. */
const ITEM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `Invitations.event` is one-directional and property A of its definition, so the invitation is `item_a` and the
 * Event `item_b`. `$1` is the Invitations database.
 */
const TENTATIVE_EVENTS_SQL = `
  SELECT DISTINCT e.item_b AS event_id
    FROM properties p
    JOIN relation_definitions d ON d.property_id_a = p.id
    JOIN item_relations e ON e.relation_definition_id = d.id AND e.item_b = ANY($2::uuid[])
    JOIN items invitation ON invitation.database_id = $1 AND invitation.id = e.item_a
     AND invitation.deleted_at IS NULL AND invitation.properties->>'status' = 'tentative'
   WHERE p.database_id = $1 AND p.type = 'relation' AND p.key = 'event'`;

/** One query whatever the number of Events; virtual occurrence ids are never tentative. */
export async function readTentativeEventIds(
  client: PoolClient,
  eventIds: string[],
  lookups: CalendarTimelineLookups,
): Promise<Set<string>> {
  const itemIds = eventIds.filter((id) => ITEM_ID_PATTERN.test(id));
  if (itemIds.length === 0) return new Set();
  const invitations = await lookups.database(INVITATIONS_MODULE_ID);
  if (!invitations) return new Set();
  const { rows } = await client.query<{ event_id: string }>(TENTATIVE_EVENTS_SQL, [invitations.id, itemIds]);
  return new Set(rows.map((row) => row.event_id));
}

const EVENT_RELATION_KEYS = ["calendar", "project", "people"] as const;
const TASK_RELATION_KEYS = ["project", "people"] as const;

/**
 * The number of statements does not depend on the number of rows. An invalid row is logged and left out.
 * `transcript` is left `null` for the Event sources to fill.
 */
export async function toTimelineItems(
  client: PoolClient,
  kind: CalendarTimelineItem["kind"],
  databaseId: string,
  rows: StoredRow[],
  context: Pick<CalendarTimelineContext, "timezone" | "lookups">,
): Promise<CalendarTimelineItem[]> {
  const readable: { row: StoredRow; schedule: Schedule }[] = [];
  for (const row of rows) {
    const read = readZonedSchedule(kind, row.properties, context.timezone);
    if ("invalidKey" in read) {
      logger.warn(
        { itemId: row.id, databaseId, property: read.invalidKey },
        "Calendar timeline left out an item with an invalid stored value",
      );
      continue;
    }
    readable.push({ row, schedule: read });
  }
  // In a space the reminder values are the requesting member's own, never what the row stores.
  const scheduled = await projectPersonalValues(
    client,
    readable.map(({ row, schedule }) => ({ id: row.id, databaseId, properties: row.properties, row, schedule })),
  );

  const edges = await readEdges(
    client,
    databaseId,
    kind === "event" ? EVENT_RELATION_KEYS : TASK_RELATION_KEYS,
    scheduled.map(({ row }) => row.id),
  );
  const targetIdsByLink = new Map<string, string[]>();
  for (const edge of edges) {
    const link = `${edge.source_id} ${edge.property_key}`;
    targetIdsByLink.set(link, [...(targetIdsByLink.get(link) ?? []), edge.target_id]);
  }
  const targetIds = (itemId: string, key: string): string[] => targetIdsByLink.get(`${itemId} ${key}`) ?? [];
  const linked = await context.lookups.itemsByIds([
    ...new Set(edges.filter((edge) => edge.property_key !== "calendar").map((edge) => edge.target_id)),
  ]);
  const live = new Map(linked.map((item) => [item.id, item.properties]));
  const liveTargets = (itemId: string, key: string): { id: string; properties: Record<string, unknown> }[] =>
    targetIds(itemId, key).flatMap((id) => {
      const properties = live.get(id);
      return properties === undefined ? [] : [{ id, properties }];
    });
  const projectColors = await resolveProjectColors(
    context.lookups,
    edges
      .filter((edge) => edge.property_key === "project")
      .flatMap((edge) => {
        const properties = live.get(edge.target_id);
        return properties === undefined ? [] : [{ id: edge.target_id, properties }];
      }),
  );
  const calendars = await context.lookups.calendarIds();
  const tasksCalendarId = calendars.systemCalendarIds.get("tasks") ?? null;

  return scheduled.map(({ row, schedule, properties }) => {
    const isEvent = kind === "event";
    const project = liveTargets(row.id, "project")[0];
    const calendarId = isEvent ? (targetIds(row.id, "calendar")[0] ?? calendars.defaultCalendarId) : tasksCalendarId;
    return {
      kind,
      id: row.id,
      databaseId,
      title: text(row.properties.name) ?? "",
      type: isEvent ? text(row.properties.type) : null,
      date: schedule.date,
      endDate: schedule.endDate,
      timeFrom: schedule.timeFrom,
      timeTo: schedule.timeTo,
      effectiveTo: effectiveTo(kind, schedule, context.timezone),
      hasEnd: schedule.timeTo !== null,
      allDay: schedule.timeFrom === null,
      calendarId,
      status: isEvent
        ? row.properties[EVENT_CANCELLED_PROPERTY_KEY] === true
          ? "cancelled"
          : null
        : text(row.properties.status),
      place: isEvent ? text(row.properties.place) : null,
      ...reminderInputs(kind, properties),
      project:
        project === undefined
          ? null
          : { id: project.id, name: text(project.properties.name) ?? "", color: projectColors.get(project.id) ?? null },
      people: liveTargets(row.id, "people").map(({ id, properties }) => ({ id, name: text(properties.name) ?? "" })),
      transcript: null,
      attendance: null,
      hostEvent: null,
      tasks: null,
      counts: null,
      carriedFrom: null,
      updatedAt: row.updated_at.toISOString(),
      version: row.version,
      readOnly: isEvent && calendarId !== null && calendars.readOnlyCalendarIds.has(calendarId),
    };
  });
}

/** Series rows and occurrence items come only from the Event occurrence source, so neither is shown twice. */
export async function readEventTimelineItems(
  client: PoolClient,
  context: CalendarTimelineContext,
): Promise<CalendarTimelineItem[]> {
  const events = await context.lookups.database(EVENTS_MODULE_ID);
  if (!events) return [];
  const { rows } = await client.query<StoredRow>(EVENT_CANDIDATES_SQL, [
    events.id,
    context.from,
    context.to,
    DAY_PATTERN,
    shiftDays(context.from, -1),
    shiftDays(context.to, 1),
  ]);
  const stored = rows.filter(
    (row) => row.properties[EVENT_SERIES_ID_PROPERTY_KEY] == null && !isEventSeriesRow(row.properties),
  );
  const items = (await toTimelineItems(client, "event", events.id, stored, context)).filter((item) =>
    overlapsRange(item, context.from, context.to),
  );
  const transcripts = await readEventTranscripts(
    client,
    events.id,
    items.map((item) => item.id),
  );
  return items.map((item) => ({ ...item, transcript: transcripts.get(item.id) ?? null }));
}

const COMPLETED_IN_EVENT_KEY = "completedInEvent";

/** `hiddenUntil` is derived state, so an unreadable value must not make a Task disappear. */
function isHiddenAt(hiddenUntil: unknown, at: Date): boolean {
  if (typeof hiddenUntil !== "string") return false;
  return Date.parse(hiddenUntil) > at.getTime();
}

/**
 * `since` when it is before the day the Task is shown on (`date`), unless the Task was done before `today` or is a
 * missed occurrence, which stays on its own day and was carried nowhere.
 */
function carriedFrom(properties: Record<string, unknown> | undefined, today: string): string | null {
  if (properties === undefined || !isCalendarDate(properties.since)) return null;
  const { status, completedOn, date } = properties;
  if (status === "missed" || !isCalendarDate(date) || properties.since >= date) return null;
  return status === "done" && isCalendarDate(completedOn) && completedOn < today ? null : properties.since;
}

/**
 * The item's `date` is the Task's display day. Tasks that are hidden (sitting in an unfinished Event) or completed
 * in an Event are left out, because the Event shows them. `status` and `seriesId` are the caller's to filter.
 */
export async function toShownTaskItems(
  client: PoolClient,
  tasksDatabaseId: string,
  rows: StoredRow[],
  context: Pick<CalendarTimelineContext, "timezone" | "today" | "at" | "lookups">,
): Promise<CalendarTimelineItem[]> {
  const shown = rows.filter((row) => !isHiddenAt(row.properties.hiddenUntil, context.at));
  const completedInEvent = new Set(
    (
      await readEdges(
        client,
        tasksDatabaseId,
        [COMPLETED_IN_EVENT_KEY],
        shown.map((row) => row.id),
      )
    ).map((edge) => edge.source_id),
  );
  const onDisplayDay = shown
    .filter((row) => !completedInEvent.has(row.id))
    .map((row) => ({ ...row, properties: { ...row.properties, date: taskDisplayDay(row) } }));
  const items = await toTimelineItems(client, "task", tasksDatabaseId, onDisplayDay, context);
  const storedById = new Map(onDisplayDay.map((row) => [row.id, row.properties]));
  return items.map((item) => ({ ...item, carriedFrom: carriedFrom(storedById.get(item.id), context.today) }));
}

/** Tasks with a `seriesId` come only from the Task occurrence source, so no Task is shown twice. */
export async function readTaskTimelineItems(
  client: PoolClient,
  context: CalendarTimelineContext,
): Promise<CalendarTimelineItem[]> {
  const tasks = await context.lookups.database(TASKS_MODULE_ID);
  if (!tasks) return [];
  const { rows } = await client.query<StoredRow>(TASK_CANDIDATES_SQL, [
    tasks.id,
    context.from,
    context.to,
    DAY_PATTERN,
  ]);
  return toShownTaskItems(client, tasks.id, rows, context);
}

/**
 * The Task occurrence source shows these, so a Task the core source leaves out for its `seriesId` is never left
 * out by both sources.
 */
export async function readOrphanedSeriesTaskRows(
  client: PoolClient,
  tasksDatabaseId: string,
  context: Pick<CalendarTimelineContext, "from" | "to">,
): Promise<StoredRow[]> {
  const { rows } = await client.query<StoredRow>(ORPHANED_SERIES_TASK_CANDIDATES_SQL, [
    tasksDatabaseId,
    context.from,
    context.to,
    DAY_PATTERN,
  ]);
  return rows;
}

interface SortKey {
  date: string;
  group: number;
  timeFrom: string;
  title: string;
}

/**
 * Sleep nights belong to the day of their evening. A carried-over Task's trace sits with the Tasks at its first
 * day's time, and before them, as it has no title.
 */
function sortKey(entry: CalendarTimelineEntry): SortKey {
  switch (entry.kind) {
    case "holiday":
      return { date: entry.date, group: 0, timeFrom: "", title: entry.title };
    case "birthday":
      return { date: entry.date, group: 1, timeFrom: "", title: entry.title };
    case "event":
      return { date: entry.date, group: entry.allDay ? 2 : 4, timeFrom: entry.timeFrom ?? "", title: entry.title };
    case "task":
      return { date: entry.date, group: entry.allDay ? 3 : 5, timeFrom: entry.timeFrom ?? "", title: entry.title };
    case "trace":
      return {
        date: entry.day,
        group: entry.sinceTime?.from ? 5 : 3,
        timeFrom: entry.sinceTime?.from ?? "",
        title: "",
      };
    case "sleep":
      return { date: entry.night, group: 6, timeFrom: "", title: "" };
  }
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The month view's shape. Occurrences carry `seriesId` and `occurrenceDate` so a month can tell changed
 * occurrences apart.
 */
export type CalendarTimelineCompactItem = Pick<
  CalendarTimelineItem,
  | "id"
  | "kind"
  | "title"
  | "calendarId"
  | "allDay"
  | "date"
  | "endDate"
  | "timeFrom"
  | "status"
  | "counts"
  | "attendance"
  | "updatedAt"
  | "version"
  | "readOnly"
  | "calendarLock"
> &
  Partial<Pick<CalendarEventOccurrence, "seriesId" | "occurrenceDate">>;

/** A derived entry has none of the dropped fields, so it is returned as it is. */
function toCompactItem(entry: CalendarTimelineEntry): CalendarTimelineCompactItem | CalendarDerivedTimelineItem {
  if (entry.kind !== "event" && entry.kind !== "task") return entry;
  const { id, kind, title, calendarId, allDay, date, endDate, timeFrom, status, counts, attendance } = entry;
  const { updatedAt, version, readOnly, calendarLock } = entry;
  const compact = {
    id,
    kind,
    title,
    calendarId,
    allDay,
    date,
    endDate,
    timeFrom,
    status,
    counts,
    attendance,
    updatedAt,
    version,
    readOnly,
    ...(calendarLock === undefined ? {} : { calendarLock }),
  };
  return "seriesId" in entry ? { ...compact, seriesId: entry.seriesId, occurrenceDate: entry.occurrenceDate } : compact;
}

export interface CalendarTimeline {
  timezone: string;
  today: string;
  now: WallClock;
  from: string;
  to: string;
  items: CalendarTimelineEntry[] | (CalendarTimelineCompactItem | CalendarDerivedTimelineItem)[];
}

export interface CalendarTimelineInFullShape extends CalendarTimeline {
  items: CalendarTimelineEntry[];
}

interface CalendarTimelineInput {
  from: string;
  to: string;
  /**
   * `false` reads none of the sleep databases, which are sensitive. Defaults to `true`: the routes answer the user,
   * who has no per-database grant.
   */
  includeSleep?: boolean;
  /** For a caller whose range is longer than the timeline route's; see `CalendarTimelineContext`. */
  maxEntriesPerSeries?: number;
}

/** In a space, each Event entry carries `calendarLock`, `null` when the reader may change it. */
async function markCalendarLocks(client: PoolClient, items: CalendarTimelineEntry[]): Promise<CalendarTimelineEntry[]> {
  const spaceId = calendarLocksSpace();
  if (spaceId === null) return items;
  const userId = currentActingUserId();
  if (userId == null) return items;
  const itemIdOf = (id: string): string => parseOccurrenceId(id)?.seriesId ?? id;
  const events = items.filter((item) => item.kind === "event");
  const locks = await listCalendarLocks(client, spaceId, userId, [...new Set(events.map((item) => itemIdOf(item.id)))]);
  return items.map((item) =>
    item.kind === "event" ? { ...item, calendarLock: locks.get(itemIdOf(item.id)) ?? null } : item,
  );
}

/**
 * `from`..`to` inclusive. Titles collate in the tenant user's language, Czech when there is no user. The caller
 * validates the dates and bounds the range length. Read-only.
 */
export function readCalendarTimeline(
  client: PoolClient,
  input: CalendarTimelineInput & { shape: "full" },
): Promise<CalendarTimelineInFullShape>;
export function readCalendarTimeline(
  client: PoolClient,
  input: CalendarTimelineInput & { shape: "full" | "compact" },
): Promise<CalendarTimeline>;
export async function readCalendarTimeline(
  client: PoolClient,
  input: CalendarTimelineInput & { shape: "full" | "compact" },
): Promise<CalendarTimeline> {
  const clock = await getCalendarClock(client);
  const at = new Date();
  const context: CalendarTimelineContext = {
    from: input.from,
    to: input.to,
    timezone: clock.zone,
    today: clock.today(at),
    now: clock.now(at),
    at,
    includeSleep: input.includeSleep ?? true,
    maxEntriesPerSeries: input.maxEntriesPerSeries,
    lookups: createCalendarTimelineLookups(client),
  };
  const read: CalendarTimelineEntry[] = [];
  for (const source of CALENDAR_TIMELINE_SOURCES) read.push(...(await source.readItems(client, context)));
  const shown = await applyMemberDay(client, read, context.lookups);
  const attached = await attachTaskInEventState(client, shown, context);
  const tentative = await readTentativeEventIds(
    client,
    attached.filter((entry) => entry.kind === "event").map((entry) => entry.id),
    context.lookups,
  );
  const items = await markCalendarLocks(
    client,
    attached.map((entry) =>
      entry.kind === "event" && tentative.has(entry.id) ? { ...entry, attendance: "tentative" as const } : entry,
    ),
  );

  const collator = new Intl.Collator(await context.lookups.locale());
  items.sort((a, b) => {
    const keyA = sortKey(a);
    const keyB = sortKey(b);
    return (
      compareText(keyA.date, keyB.date) ||
      keyA.group - keyB.group ||
      compareText(keyA.timeFrom, keyB.timeFrom) ||
      collator.compare(keyA.title, keyB.title) ||
      compareText(a.id, b.id)
    );
  });
  const shaped = input.shape === "compact" ? items.map(toCompactItem) : items;
  return {
    timezone: context.timezone,
    today: context.today,
    now: context.now,
    from: input.from,
    to: input.to,
    items: shaped,
  };
}
