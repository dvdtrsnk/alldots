// Maps the projection of `projectTaskOccurrences` to timeline entries; computes no recurrence itself.
import { DateTime } from "luxon";
import type { PoolClient } from "pg";
import { appModuleSatelliteHiddenSql } from "../appModules/closedAppModuleDatabases.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { projectTaskOccurrences, type ProjectedTaskOccurrence } from "../tasks/projectTaskOccurrences.js";
import { logger } from "./logger.js";
import {
  effectiveTo,
  readOrphanedSeriesTaskRows,
  readSchedule,
  resolveProjectColors,
  reminderInputs,
  toShownTaskItems,
  type StoredRow,
} from "./timelineRead.js";
import type { CalendarTaskOccurrence, CalendarTimelineContext } from "./timelineSources.js";

/** A virtual occurrence has no version to pass back; a constant keeps reads stable. */
const VIRTUAL_UPDATED_AT = new Date(0).toISOString();
/** Below every stored version, which starts at 1. */
const VIRTUAL_VERSION = "0";

/** The projection refuses more than 400 days, and `readCalendarTimeline` does not bound its range. */
const PROJECTION_WINDOW_DAYS = 400;

type VirtualOccurrence = Extract<ProjectedTaskOccurrence, { virtual: true }>;
type StoredOccurrence = Extract<ProjectedTaskOccurrence, { virtual: false }>;

function projectionWindows(from: string, to: string): { from: string; to: string }[] {
  const last = DateTime.fromISO(to, { zone: "utc" });
  const windows: { from: string; to: string }[] = [];
  for (
    let start = DateTime.fromISO(from, { zone: "utc" });
    start <= last;
    start = start.plus({ days: PROJECTION_WINDOW_DAYS })
  ) {
    const end = DateTime.min(start.plus({ days: PROJECTION_WINDOW_DAYS - 1 }), last);
    const window = { from: start.toISODate(), to: end.toISODate() };
    if (window.from === null || window.to === null)
      throw new RangeError(`${from}..${to} is not a range of calendar dates`);
    windows.push({ from: window.from, to: window.to });
  }
  return windows;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** The template carries no project or people. An invalid template time is logged and left out. */
function virtualEntry(
  occurrence: VirtualOccurrence,
  tasksDatabaseId: string,
  tasksCalendarId: string | null,
  context: Pick<CalendarTimelineContext, "timezone">,
): CalendarTaskOccurrence | null {
  const schedule = readSchedule("task", occurrence.properties);
  if ("invalidKey" in schedule) {
    logger.warn(
      {
        seriesId: occurrence.seriesId,
        occurrenceDate: occurrence.occurrenceDate,
        databaseId: tasksDatabaseId,
        property: schedule.invalidKey,
      },
      "Calendar timeline left out a task occurrence with an invalid template value",
    );
    return null;
  }
  const status = text(occurrence.properties.status);
  return {
    kind: "task",
    id: occurrence.id,
    databaseId: tasksDatabaseId,
    title: text(occurrence.properties.name) ?? "",
    type: null,
    date: schedule.date,
    endDate: null,
    timeFrom: schedule.timeFrom,
    timeTo: schedule.timeTo,
    effectiveTo: effectiveTo("task", schedule, context.timezone),
    hasEnd: schedule.timeTo !== null,
    allDay: schedule.timeFrom === null,
    calendarId: tasksCalendarId,
    status,
    place: null,
    ...reminderInputs("task", occurrence.properties),
    project: null,
    people: [],
    transcript: null,
    attendance: null,
    hostEvent: null,
    tasks: null,
    counts: null,
    carriedFrom: null,
    updatedAt: VIRTUAL_UPDATED_AT,
    version: VIRTUAL_VERSION,
    readOnly: true,
    seriesId: occurrence.seriesId,
    occurrenceDate: occurrence.occurrenceDate,
    done: status === "done",
    overridden: false,
  };
}

function storedRows(occurrences: StoredOccurrence[]): StoredRow[] {
  return occurrences.map(({ item }) => ({
    id: item.id,
    properties: item.properties,
    updated_at: new Date(item.updatedAt),
    version: item.version,
  }));
}

interface OccurrenceKey {
  seriesId: string;
  occurrenceDate: string | null;
}

/**
 * One Project per series: the latest-edited stored occurrence that has a Project decides it for every occurrence of
 * the series, stored or virtual, past or future, so moving a recurring task into a Project moves them all.
 * A series with no Project on any occurrence keeps what its entries show. The system project of a disabled app module
 * is a satellite and counts as no Project (`appModuleSatelliteHiddenSql`), so the choice is the one the series would
 * make if the edge to it did not exist, and no reader can tell by it that such an edge is there.
 */
async function applySeriesProjects(
  client: PoolClient,
  tasksDatabaseId: string,
  context: CalendarTimelineContext,
  entries: CalendarTaskOccurrence[],
): Promise<void> {
  const seriesIds = [...new Set(entries.map((entry) => entry.seriesId))];
  if (seriesIds.length === 0) return;
  const { rows } = await client.query<{ series_id: string; project_id: string }>(
    `SELECT DISTINCT ON (s.series_id) s.series_id, target.id AS project_id
       FROM (SELECT i.id, i.updated_at, i.properties->>'seriesId' AS series_id
               FROM items i
              WHERE i.database_id = $1 AND i.deleted_at IS NULL AND i.properties->>'seriesId' = ANY($2::text[])) s
       JOIN properties p ON p.database_id = $1 AND p.type = 'relation' AND p.key = 'project'
       JOIN relation_definitions d ON p.id IN (d.property_id_a, d.property_id_b)
       JOIN item_relations e ON e.relation_definition_id = d.id
        AND ((d.property_id_a = p.id AND e.item_a = s.id) OR (d.property_id_b = p.id AND e.item_b = s.id))
       JOIN items target ON target.id = CASE WHEN d.property_id_a = p.id THEN e.item_b ELSE e.item_a END
      WHERE NOT ${appModuleSatelliteHiddenSql({ itemId: "target.id", databaseId: "target.database_id" })}
      ORDER BY s.series_id, s.updated_at DESC, e.id`,
    [tasksDatabaseId, seriesIds],
  );
  if (rows.length === 0) return;
  const projects = await context.lookups.itemsByIds([...new Set(rows.map((row) => row.project_id))]);
  const colors = await resolveProjectColors(context.lookups, projects);
  const byId = new Map(projects.map((project) => [project.id, project]));
  const projectOfSeries = new Map<string, { id: string; name: string; color: string | null }>();
  for (const row of rows) {
    const project = byId.get(row.project_id);
    if (project === undefined) continue;
    const name = project.properties.name;
    projectOfSeries.set(row.series_id, {
      id: project.id,
      name: typeof name === "string" ? name : "",
      color: colors.get(project.id) ?? null,
    });
  }
  for (const entry of entries) {
    const project = projectOfSeries.get(entry.seriesId);
    if (project !== undefined) entry.project = project;
  }
}

/**
 * Stored occurrences are read like core Tasks (`toShownTaskItems`). A missed occurrence stays on its own day:
 * nothing carries it forward. Tasks of a series no longer projected (restarted or deleted) are returned here too,
 * since the projection never returns them and the core source skips every Task with a `seriesId`. The number of
 * statements depends on the range length, not on the number of series.
 */
export async function readTaskOccurrenceTimelineItems(
  client: PoolClient,
  context: CalendarTimelineContext,
): Promise<CalendarTaskOccurrence[]> {
  const tasks = await context.lookups.database(TASKS_MODULE_ID);
  if (!tasks) return [];
  const projected: ProjectedTaskOccurrence[] = [];
  for (const window of projectionWindows(context.from, context.to)) {
    projected.push(...(await projectTaskOccurrences(client, { ...window, today: context.today })));
  }
  const virtual = projected.filter((occurrence): occurrence is VirtualOccurrence => occurrence.virtual);
  const stored = projected.filter((occurrence): occurrence is StoredOccurrence => !occurrence.virtual);

  const entries: CalendarTaskOccurrence[] = [];
  if (virtual.length > 0) {
    const tasksCalendarId = (await context.lookups.calendarIds()).systemCalendarIds.get("tasks") ?? null;
    for (const occurrence of virtual) {
      const entry = virtualEntry(occurrence, tasks.id, tasksCalendarId, context);
      if (entry !== null) entries.push(entry);
    }
  }
  const keyOf = new Map<string, OccurrenceKey>(
    stored.map((occurrence) => [
      occurrence.item.id,
      { seriesId: occurrence.seriesId, occurrenceDate: occurrence.occurrenceDate },
    ]),
  );
  const rows = storedRows(stored);
  for (const row of await readOrphanedSeriesTaskRows(client, tasks.id, context)) {
    const seriesId = text(row.properties.seriesId);
    if (seriesId === null) continue;
    keyOf.set(row.id, { seriesId, occurrenceDate: text(row.properties.occurrenceDate) });
    rows.push(row);
  }
  for (const item of await toShownTaskItems(client, tasks.id, rows, context)) {
    const key = keyOf.get(item.id);
    if (key === undefined) continue;
    entries.push({
      ...item,
      kind: "task",
      seriesId: key.seriesId,
      occurrenceDate: key.occurrenceDate ?? item.date,
      done: item.status === "done",
      overridden: true,
    });
  }
  await applySeriesProjects(client, tasks.id, context, entries);
  return entries;
}
