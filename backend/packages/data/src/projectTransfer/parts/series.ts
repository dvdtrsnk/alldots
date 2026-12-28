// The tasks' own state in a move: the series behind repeating tasks, the trail of what happened to a task, and the day
// a task gets from the event it was put into.
import { logger } from "../logger.js";
import type { PoolClient } from "pg";
import { recomputeTaskHostStateLater } from "../../tasks/taskHostEventState.js";
import { readTrail, trailToStored, type TrailEntry } from "../../tasks/taskTrail.js";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { insertRows, takeRows } from "../movedRows.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { insertParkedRows } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { requireDatabaseId } from "../systemSchema.js";

/** The reminders of a series, kept per member in a space and so in no template there. */
const TEMPLATE_REMINDERS = ["notifications", "alarm"] as const;

/**
 * The trails of moved tasks that name an event that stays, without its id, name and day, by task. The full trail is
 * parked.
 */
export async function stripTrails(
  { client, transfer }: TransferHalf,
  set: ProjectSet,
): Promise<Record<string, unknown>> {
  const { rows } = await client.query<{ id: string; trail: unknown }>(
    `SELECT id, properties -> 'sinceTime' AS trail FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND database_id = $2
        AND properties @? '$.sinceTime.log[*] ? (exists (@.eventId) || exists (@.eventName))'`,
    [set.itemIds, requireDatabaseId(set.schema, TASKS_MODULE_ID)],
  );
  const moved = new Set(set.itemIds);
  const trails: Record<string, unknown> = {};
  const parked: { itemId: string; row: string }[] = [];
  for (const { id, trail: stored } of rows) {
    const trail = readTrail(stored);
    const log = trail.log.map((entry) => withoutStayingEvent(entry, moved));
    if (log.every((entry, index) => entry === trail.log[index])) continue;
    trails[id] = trailToStored({ ...trail, log });
    parked.push({ itemId: id, row: JSON.stringify({ id, properties: { sinceTime: stored } }) });
  }
  await insertParkedRows(client, transfer.spaceTenantId, "items", parked);
  return trails;
}

function withoutStayingEvent(entry: TrailEntry, moved: ReadonlySet<string>): TrailEntry {
  if (entry.eventId === undefined && entry.eventName === undefined) return entry;
  if (entry.eventId !== undefined && moved.has(entry.eventId)) return entry;
  return { at: entry.at, kind: entry.kind };
}

export interface TakenSeries {
  rows: readonly string[];
  /** Days a series has a stored task on that stays, by the task the series points at. */
  skippedDates: Readonly<Record<string, readonly string[]>>;
}

/**
 * Takes the series of moved tasks. A day whose stored task stays, in the trash or in another project, goes along as a
 * skipped one, so the series does not show it again.
 */
export async function takeSeries({ client, transfer }: TransferHalf, set: ProjectSet): Promise<TakenSeries> {
  const staying = await client.query<{ item_id: string; dates: string[] }>(
    `SELECT series.item_id, array_agg(DISTINCT task.properties ->> 'occurrenceDate') AS dates
       FROM task_recurrence series
       JOIN items task ON task.tenant_id = series.tenant_id AND task.database_id = $2
        AND task.properties @> jsonb_build_object('seriesId', series.series_id)
      WHERE series.tenant_id = app_tenant_default() AND series.item_id = ANY($1::uuid[])
        AND NOT task.id = ANY($1::uuid[]) AND task.properties ->> 'occurrenceDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
      GROUP BY series.item_id`,
    [set.itemIds, requireDatabaseId(set.schema, TASKS_MODULE_ID)],
  );
  const reminders = await client.query<{ item_id: string; row: string }>(
    `SELECT item_id, jsonb_build_object('item_id', item_id, 'template',
              (SELECT jsonb_object_agg(key, template -> key) FROM unnest($2::text[]) key WHERE template ? key))::text AS row
       FROM task_recurrence
      WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[]) AND template ?| $2::text[]
        FOR UPDATE`,
    [set.itemIds, TEMPLATE_REMINDERS],
  );
  await insertParkedRows(
    client,
    transfer.spaceTenantId,
    "task_recurrence",
    reminders.rows.map((row) => ({ itemId: row.item_id, row: row.row })),
  );
  return {
    rows: await takeRows(client, "task_recurrence", "x.item_id = ANY($1::uuid[])", [set.itemIds]),
    skippedDates: Object.fromEntries(staying.rows.map((row) => [row.item_id, row.dates])),
  };
}

/**
 * Notes the days of moved tasks whose series stays as skipped ones of it, so it neither shows nor stores them again. The
 * new ones are parked, for the project's return.
 */
export async function skipMovedDays({ client, transfer }: TransferHalf, set: ProjectSet): Promise<void> {
  const { rows } = await client.query<{ row: string }>(
    `WITH moved AS (
       SELECT series.item_id, series.series_id,
              array_agg(DISTINCT (task.properties ->> 'occurrenceDate')::date) AS dates
         FROM items task
         JOIN task_recurrence series ON series.tenant_id = task.tenant_id
          AND series.series_id::text = task.properties ->> 'seriesId'
        WHERE task.tenant_id = app_tenant_default() AND task.id = ANY($1::uuid[]) AND task.database_id = $2
          AND NOT series.item_id = ANY($1::uuid[]) AND task.properties ->> 'occurrenceDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
        GROUP BY series.item_id, series.series_id
     ), held AS (
       SELECT moved.series_id, ARRAY(SELECT unnest(moved.dates) EXCEPT SELECT unnest(series.skipped_dates)) AS dates
         FROM moved JOIN task_recurrence series ON series.tenant_id = app_tenant_default() AND series.item_id = moved.item_id
        ORDER BY moved.item_id
          FOR UPDATE OF series
     )
     UPDATE task_recurrence series
        SET skipped_dates = ARRAY(SELECT unnest(series.skipped_dates) UNION SELECT unnest(held.dates) ORDER BY 1)
       FROM held
      WHERE series.tenant_id = app_tenant_default() AND series.series_id = held.series_id
      RETURNING jsonb_build_object('series_id', held.series_id, 'skipped_dates', held.dates)::text AS row`,
    [set.itemIds, requireDatabaseId(set.schema, TASKS_MODULE_ID)],
  );
  await insertParkedRows(
    client,
    transfer.spaceTenantId,
    "task_recurrence",
    rows.map((row) => ({ itemId: null, row: row.row })),
  );
}

/**
 * Notes on the moved series the days whose stored task stays, so they do not show them again. For a move that leaves the
 * series' space standing, where `takeSeries` of the way in notes the same on the rows it hands over.
 */
export async function skipStayingDays({ client }: TransferHalf, set: ProjectSet): Promise<void> {
  const result = await client.query(
    `WITH staying AS (
       SELECT series.item_id, array_agg(DISTINCT (task.properties ->> 'occurrenceDate')::date) AS dates
         FROM task_recurrence series
         JOIN items task ON task.tenant_id = series.tenant_id AND task.database_id = $2
          AND task.properties @> jsonb_build_object('seriesId', series.series_id)
        WHERE series.tenant_id = app_tenant_default() AND series.item_id = ANY($1::uuid[])
          AND NOT task.id = ANY($1::uuid[]) AND task.properties ->> 'occurrenceDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
        GROUP BY series.item_id
     )
     UPDATE task_recurrence series
        SET skipped_dates = ARRAY(SELECT unnest(series.skipped_dates) UNION SELECT unnest(staying.dates) ORDER BY 1)
       FROM staying
      WHERE series.tenant_id = app_tenant_default() AND series.item_id = staying.item_id`,
    [set.itemIds, requireDatabaseId(set.schema, TASKS_MODULE_ID)],
  );
  if (result.rowCount) logger.debug({ series: result.rowCount }, "Skipped the days that stay");
}

export async function insertSeries(client: PoolClient, series: TakenSeries): Promise<void> {
  await insertRows(
    client,
    "task_recurrence",
    series.rows,
    {
      template: "x.template - $3::text[]",
      // Names a task in the trash, which stays.
      trashed_active_item_id: "NULL",
      skipped_dates: `ARRAY(SELECT DISTINCT day FROM (
          SELECT unnest(x.skipped_dates) AS day
          UNION ALL
          SELECT value::date FROM jsonb_array_elements_text($2::jsonb -> x.item_id::text) value
        ) days ORDER BY day)`,
    },
    [JSON.stringify(series.skippedDates), TEMPLATE_REMINDERS],
  );
}

/** Queues what the space computes anew for its tasks: the day of one whose event stayed or has not ended yet. */
export async function enqueueMovedTaskJobs(
  client: PoolClient,
  set: Pick<ProjectSet, "itemIds">,
  unhostedTaskIds: readonly string[],
): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
        AND (id = ANY($2::uuid[]) OR properties ->> 'hiddenUntil' <> '')`,
    [set.itemIds, unhostedTaskIds],
  );
  for (const { id } of rows) await recomputeTaskHostStateLater(client, id);
}
