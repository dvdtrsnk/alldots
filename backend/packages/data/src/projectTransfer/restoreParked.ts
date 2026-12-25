// What a project left behind when it was shared comes back where what it names still exists. A row written since under
// the same key wins. What cannot be restored is counted by the table it was in.
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { readTrail, trailToStored, type TrailEntry } from "../tasks/taskTrail.js";
import { listParkedRows, type ParkedRow, type ParkedTable } from "./parkedRowsStore.js";
import { replaceIds } from "./parts/viewConfigTransfer.js";
import type { ReturnedEdge } from "./returnTake.js";

/** Counts by kind of what could not be restored. */
export class Unrestored {
  readonly counts: Record<string, number> = {};

  add(kind: string, count = 1): void {
    this.counts[kind] = (this.counts[kind] ?? 0) + count;
  }
}

/** The tables a row can be looked up in, by id. */
type Referent = "items" | "databases" | "properties" | "relation_definitions" | "views" | "value_links";

async function exists(client: PoolClient, table: Referent, ids: readonly (string | null)[]): Promise<boolean> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  // The type of `table` is the closed list of what is interpolated.
  const { rows } = await client.query(
    `SELECT id FROM ${table} WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [wanted],
  );
  return rows.length === wanted.length;
}

/** Inserts a parked row unless one with its key is there; the column names come from the row's checked shape. */
async function insertRow(client: PoolClient, table: ParkedTable, row: object): Promise<boolean> {
  const columns = Object.keys(row)
    .map((column) => `"${column}"`)
    .join(", ");
  const result = await client.query(
    `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM jsonb_populate_record(null::${table}, $1::jsonb)
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(row)],
  );
  return result.rowCount === 1;
}

async function restoreRow(
  client: PoolClient,
  unrestored: Unrestored,
  table: ParkedTable,
  row: object,
  referentsExist: boolean,
): Promise<void> {
  if (!referentsExist || !(await insertRow(client, table, row))) unrestored.add(table);
}

/** What the returned rows are compared with: the space's own tenant, the id mapping and the tasks that came back. */
export interface ReturnedProject {
  spaceTenantId: string;
  ids: ReadonlyMap<string, string>;
  arrivingIds: readonly string[];
}

/** The parked edges, inserted with the others, and the value links to look at once the edges are in. */
export interface RestoredRows {
  edges: ReturnedEdge[];
  links: RestoredLinks;
}

export interface RestoredLinks {
  /** Followed links that were parked: each is followed only while the value is what its sources give. */
  parked: readonly ParkedRow<"value_links">[];
  /** Sources that went back to a link that stayed, which therefore has to take their values over again. */
  sources: readonly ParkedRow<"value_link_sources">[];
}

/** Restores every parked row of the space's project. */
export async function restoreParked(
  client: PoolClient,
  project: ReturnedProject,
  unrestored: Unrestored,
): Promise<RestoredRows> {
  const { spaceTenantId } = project;
  const swapped = await restoreSchema(client, spaceTenantId, unrestored);
  await restoreItemValues(client, spaceTenantId, unrestored);
  for (const row of await listParkedRows(client, spaceTenantId, "item_origins")) {
    const named = async (id: string | null) => ((await exists(client, "items", [id])) ? id : null);
    const origin = {
      ...row,
      inbox_item_id: await named(row.inbox_item_id),
      source_transcript_id: await named(row.source_transcript_id),
    };
    await restoreRow(client, unrestored, "item_origins", origin, await exists(client, "items", [row.item_id]));
  }
  for (const row of await listParkedRows(client, spaceTenantId, "project_mail_signals")) {
    const found = await exists(client, "items", [row.project_item_id]);
    await restoreRow(client, unrestored, "project_mail_signals", row, found);
  }
  const links = await restoreValueLinks(client, spaceTenantId, unrestored);
  for (const row of await listParkedRows(client, spaceTenantId, "agent_database_grants")) {
    const found =
      (await exists(client, "items", [row.project_item_id])) && (await exists(client, "databases", [row.database_id]));
    await restoreRow(client, unrestored, "agent_database_grants", row, found);
  }
  await restoreViews(client, project, unrestored);
  await restoreSeries(client, project, unrestored);
  const edges = (await listParkedRows(client, spaceTenantId, "item_relations")).map((row) => {
    const [itemA, itemB] = swapped.has(row.relation_definition_id)
      ? [row.item_b, row.item_a]
      : [row.item_a, row.item_b];
    return {
      id: row.id,
      definitionId: row.relation_definition_id,
      itemA,
      itemB,
      metadata: JSON.stringify(row.metadata),
    };
  });
  return { edges, links };
}

async function restoreValueLinks(
  client: PoolClient,
  spaceTenantId: string,
  unrestored: Unrestored,
): Promise<RestoredLinks> {
  const parked: ParkedRow<"value_links">[] = [];
  for (const row of await listParkedRows(client, spaceTenantId, "value_links")) {
    const found = await exists(client, "items", [row.item_id]);
    if (found && (await insertRow(client, "value_links", row))) parked.push(row);
    else unrestored.add("value_links");
  }
  const ownLinks = new Set(parked.map((row) => row.id));
  const sources: ParkedRow<"value_link_sources">[] = [];
  for (const row of await listParkedRows(client, spaceTenantId, "value_link_sources")) {
    const found =
      (await exists(client, "value_links", [row.link_id])) && (await exists(client, "items", [row.source_item_id]));
    if (found && (await insertRow(client, "value_link_sources", row))) {
      if (!ownLinks.has(row.link_id)) sources.push(row);
    } else unrestored.add("value_link_sources");
  }
  return { parked, sources };
}

const relationTargetSchema = z.object({ targetDatabaseId: z.uuid() });

/**
 * The columns of inline databases that pointed to a database that stayed, with their relations and rollups. Returns
 * the relations whose two sides changed places, because only the column on the second side is left.
 */
async function restoreSchema(client: PoolClient, spaceTenantId: string, unrestored: Unrestored): Promise<Set<string>> {
  const properties = await listParkedRows(client, spaceTenantId, "properties");
  for (const row of properties.filter((property) => property.type !== "rollup")) {
    const target = relationTargetSchema.safeParse(row.config);
    const found =
      (await exists(client, "databases", [row.database_id])) &&
      (!target.success || (await exists(client, "databases", [target.data.targetDatabaseId])));
    await restoreRow(client, unrestored, "properties", row, found);
  }
  const swapped = new Set<string>();
  const parkedColumns = new Set(properties.map((row) => row.id));
  for (const row of await listParkedRows(client, spaceTenantId, "relation_definitions")) {
    if (await restoreDefinition(client, row, parkedColumns, unrestored)) swapped.add(row.id);
  }
  const dependencies = await listParkedRows(client, spaceTenantId, "rollup_dependencies");
  const readable = async (row: ParkedRow<"rollup_dependencies">) =>
    (await exists(client, "relation_definitions", [row.relation_definition_id])) &&
    (await exists(client, "databases", [row.source_database_id]));
  for (const row of properties.filter((property) => property.type === "rollup")) {
    let found = await exists(client, "databases", [row.database_id]);
    for (const dependency of dependencies.filter((entry) => entry.rollup_property_id === row.id)) {
      found = found && (await readable(dependency));
    }
    await restoreRow(client, unrestored, "properties", row, found);
  }
  for (const row of dependencies) {
    const found = (await exists(client, "properties", [row.rollup_property_id])) && (await readable(row));
    await restoreRow(client, unrestored, "rollup_dependencies", row, found);
  }
  return swapped;
}

/**
 * A column that stayed got a relation of its own when its pair left; it gives that one up while it has no edges, and is
 * paired again. A parked column whose pair is gone or in use comes back on its own; returns whether that swapped the
 * sides.
 */
async function restoreDefinition(
  client: PoolClient,
  row: ParkedRow<"relation_definitions">,
  parkedColumns: ReadonlySet<string>,
  unrestored: Unrestored,
): Promise<boolean> {
  const columns = [row.property_id_a, row.property_id_b].filter((id) => id !== null);
  const { rows: given } = await client.query<{ id: string; property_id_a: string }>(
    `SELECT d.id, d.property_id_a FROM relation_definitions d
      WHERE d.tenant_id = app_tenant_default() AND d.id <> $2 AND d.property_id_b IS NULL
        AND d.property_id_a = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM item_relations e
                         WHERE e.tenant_id = d.tenant_id AND e.relation_definition_id = d.id)`,
    [columns, row.id],
  );
  const { rows: free } = await client.query<{ id: string }>(
    `SELECT p.id FROM properties p
      WHERE p.tenant_id = app_tenant_default() AND p.id = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM relation_definitions d
                         WHERE d.tenant_id = p.tenant_id AND p.id IN (d.property_id_a, d.property_id_b)
                           AND d.id <> ALL($2::uuid[]))`,
    [columns, given.map((definition) => definition.id)],
  );
  const left = columns.filter((id) => free.some((property) => property.id === id));
  // A column that stayed keeps what it has when the parked one cannot come back.
  if (!left.some((id) => parkedColumns.has(id))) {
    unrestored.add("relation_definitions");
    return false;
  }
  await client.query(
    "DELETE FROM relation_definitions WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
    [given.map((definition) => definition.id)],
  );
  const [first, second = null] = left;
  const swapped = first !== row.property_id_a;
  const paired = second !== null;
  // No kind of relation means "many of the first side to one of the second", so a swapped one allows both.
  const cardinality = swapped && row.cardinality === "one_to_many" ? "many_to_many" : row.cardinality;
  const definition = { id: row.id, property_id_a: first, property_id_b: second, cardinality };
  if (!(await insertRow(client, "relation_definitions", definition))) {
    unrestored.add("relation_definitions");
    return false;
  }
  if (!paired && columns.length > 1) unrestored.add("relation_definitions");
  await client.query(
    `UPDATE properties SET config = jsonb_set(config, '{relationDefinitionId}', to_jsonb($2::text))
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])`,
    [left, row.id],
  );
  return swapped;
}

/** The areas of a project and the events in the trail of a task, which a space is never told. */
async function restoreItemValues(client: PoolClient, spaceTenantId: string, unrestored: Unrestored): Promise<void> {
  for (const row of await listParkedRows(client, spaceTenantId, "items")) {
    const { rows } = await client.query<{ properties: Record<string, unknown> }>(
      "SELECT properties FROM items WHERE tenant_id = app_tenant_default() AND id = $1 FOR NO KEY UPDATE",
      [row.id],
    );
    const item = rows[0];
    if (!item) {
      unrestored.add("items");
      continue;
    }
    const restored: Record<string, unknown> = {};
    if ("sinceTime" in row.properties) {
      const trail = await trailWithEvents(client, row.properties.sinceTime, item.properties.sinceTime, unrestored);
      if (trail !== null) restored.sinceTime = trail;
    }
    if ("tags" in row.properties) {
      const areas = await existingAreas(client, row.id, row.properties.tags);
      const current = item.properties.tags;
      if (current === undefined || current === null || (Array.isArray(current) && current.length === 0)) {
        if (areas.length > 0) restored.tags = areas;
      } else if (!isDeepStrictEqual(current, areas)) unrestored.add("items");
    }
    if (Object.keys(restored).length === 0) continue;
    await client.query(
      `UPDATE items SET properties = properties || $2::jsonb, version = version + 1, updated_at = now()
        WHERE tenant_id = app_tenant_default() AND id = $1`,
      [row.id, JSON.stringify(restored)],
    );
  }
}

async function existingAreas(client: PoolClient, itemId: string, parked: unknown): Promise<string[]> {
  const { rows } = await client.query<{ key: string }>(
    `SELECT option.value ->> 'key' AS key
       FROM items i
       JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.key = 'tags'
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(p.config -> 'options', '[]')) option
      WHERE i.tenant_id = app_tenant_default() AND i.id = $1`,
    [itemId],
  );
  const options = new Set(rows.map((row) => row.key));
  return z
    .array(z.string())
    .parse(parked)
    .filter((key) => options.has(key));
}

/**
 * The trail as it is, with each entry that lost its event when it was shared, found by time and kind, naming it again;
 * `null` when there is nothing to change.
 */
async function trailWithEvents(
  client: PoolClient,
  parked: unknown,
  current: unknown,
  unrestored: Unrestored,
): Promise<Record<string, unknown> | null> {
  const trail = readTrail(current);
  const log: TrailEntry[] = [...trail.log];
  let changed = false;
  for (const before of readTrail(parked).log) {
    if (before.eventId === undefined && before.eventName === undefined) continue;
    const index = log.findIndex((entry) => entry.at === before.at && entry.kind === before.kind);
    const entry = log[index];
    if (!entry || (before.eventId !== undefined && !(await exists(client, "items", [before.eventId])))) {
      unrestored.add("items");
      continue;
    }
    if (entry.eventId !== undefined || entry.eventName !== undefined) continue;
    log[index] = before;
    changed = true;
  }
  return changed ? trailToStored({ ...trail, log }) : null;
}

/**
 * A view gets its creator and the items picked into it back, and its columns and filters unless somebody changed them
 * in the space.
 */
async function restoreViews(client: PoolClient, project: ReturnedProject, unrestored: Unrestored): Promise<void> {
  const { spaceTenantId, ids } = project;
  for (const row of await listParkedRows(client, spaceTenantId, "views")) {
    const { rows } = await client.query<{ config: unknown }>(
      "SELECT config FROM views WHERE tenant_id = app_tenant_default() AND id = $1 FOR UPDATE",
      [row.id],
    );
    const view = rows[0];
    if (!view) {
      unrestored.add("views");
      continue;
    }
    if (row.config !== undefined) {
      if (isDeepStrictEqual(view.config, replaceIds(row.adapted, ids))) {
        await client.query("UPDATE views SET config = $2::jsonb WHERE tenant_id = app_tenant_default() AND id = $1", [
          row.id,
          JSON.stringify(row.config),
        ]);
      } else unrestored.add("views");
    }
    if (row.creator_project_item_id !== undefined) {
      if (await exists(client, "items", [row.creator_project_item_id])) {
        await client.query(
          `UPDATE views SET creator_project_item_id = $2
            WHERE tenant_id = app_tenant_default() AND id = $1 AND creator_project_item_id IS NULL`,
          [row.id, row.creator_project_item_id],
        );
      } else unrestored.add("views");
    }
  }
  for (const row of await listParkedRows(client, spaceTenantId, "view_items")) {
    const found = (await exists(client, "views", [row.view_id])) && (await exists(client, "items", [row.item_id]));
    await restoreRow(client, unrestored, "view_items", row, found);
  }
}

/** Whether the task a series points at is there and not in the trash. */
const CURRENT_TASK_IS_LIVE = `EXISTS (SELECT 1 FROM items task
  WHERE task.tenant_id = series.tenant_id AND task.id = series.item_id AND task.deleted_at IS NULL)`;

/**
 * A series skips no day any more whose task is live again. The reminders in the template of a returned series are those
 * of its current task, which are the owner's now; only a series without a live one gets the parked ones back.
 */
async function restoreSeries(client: PoolClient, project: ReturnedProject, unrestored: Unrestored): Promise<void> {
  await client.query(
    `UPDATE task_recurrence series
        SET template = series.template || jsonb_build_object(
              'notifications', coalesce(task.properties -> 'notifications' = 'true', false),
              'alarm', coalesce(task.properties -> 'alarm' = 'true', false))
       FROM items task
      WHERE series.tenant_id = app_tenant_default() AND series.item_id = ANY($1::uuid[]) AND series.template IS NOT NULL
        AND task.tenant_id = series.tenant_id AND task.id = series.item_id AND task.deleted_at IS NULL`,
    [project.arrivingIds],
  );
  for (const row of await listParkedRows(client, project.spaceTenantId, "task_recurrence")) {
    if ("template" in row) {
      const { rows } = await client.query<{ live: boolean }>(
        `SELECT ${CURRENT_TASK_IS_LIVE} AS live FROM task_recurrence series
          WHERE series.tenant_id = app_tenant_default() AND series.item_id = $1`,
        [row.item_id],
      );
      if (!rows[0]) unrestored.add("task_recurrence");
      else if (!rows[0].live) {
        await client.query(
          `UPDATE task_recurrence SET template = template || $2::jsonb
            WHERE tenant_id = app_tenant_default() AND item_id = $1 AND template IS NOT NULL`,
          [row.item_id, JSON.stringify(row.template)],
        );
      }
      continue;
    }
    await client.query(
      `UPDATE task_recurrence series
          SET skipped_dates = ARRAY(
                SELECT day FROM unnest(series.skipped_dates) day
                 WHERE NOT (day = ANY($2::date[]) AND EXISTS (
                         SELECT 1 FROM items task
                          WHERE task.tenant_id = series.tenant_id AND task.deleted_at IS NULL
                            AND task.properties ->> 'seriesId' = series.series_id::text
                            AND task.properties ->> 'occurrenceDate' = day::text))
                 ORDER BY day)
        WHERE series.tenant_id = app_tenant_default() AND series.series_id = $1`,
      [row.series_id, row.skipped_dates],
    );
  }
}
