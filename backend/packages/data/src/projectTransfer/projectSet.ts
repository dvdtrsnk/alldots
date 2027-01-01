// What belongs to a project when it moves into its own space: the root with its live subprojects, their tasks with
// subtasks and series, the inline databases of any of them, and what each part adds. The move reads it under its locks,
// the preview of a share without any. Trashed items are never in it, and neither is what only they lead to.
import type { PoolClient } from "pg";
import { COMPANIES_MODULE_ID, PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSelfPersonId } from "../selfPerson.js";
import { projectSubtreeIdsSql } from "../projects/projectTree.js";
import { listCompanyEdgesOfFormerProjects, listProjectFiles, type ProjectFiles } from "./projectFiles.js";
import type { TransferPart } from "./parts/part.js";
import { crossingEdgeSql } from "./returnedValuesStore.js";
import { readSystemSchema, requireDatabaseId, requireDefinition, type SystemSchema } from "./systemSchema.js";

export interface ProjectSet {
  /** The item that was named: a project for the move of a whole one, any movable item for the move of a single item. */
  rootItemId: string;
  /** The project the copies are made for: the moved one, or the shared project a single item goes into. */
  copyProjectId: string;
  /** Originals the space already has a live copy of, by original; they are linked, not copied again. */
  reusedCopies: ReadonlyMap<string, string>;
  /** Every item that moves, sorted. */
  itemIds: readonly string[];
  /** The live inline databases under those items, sorted. */
  databaseIds: readonly string[];
  /**
   * The live people and companies linked to those items, with the companies of those people, sorted; they are copied and
   * stay.
   */
  personIds: readonly string[];
  companyIds: readonly string[];
  /** The files that something outside the project uses too, sorted; they are copied and stay. */
  fileCopyIds: readonly string[];
  /**
   * The edges from moving files to companies that only a project they are taken from gives them: none reaches the space,
   * neither as a link nor by a copy of the company.
   */
  withheldEdgeIds: ReadonlySet<string>;
  /** The owner's own person, of whom only the name is copied. */
  selfPersonId: string | null;
  schema: SystemSchema;
}

/**
 * The set of a live project; `null` when the project is not one of the tenant in scope or is in the trash. A part that
 * cannot move the project's content refuses with `ConflictError` `project_not_shareable`.
 */
export async function readProjectSet(
  client: PoolClient,
  rootItemId: string,
  parts: readonly TransferPart[],
): Promise<ProjectSet | null> {
  const schema = await readSystemSchema(client);
  const projectsId = requireDatabaseId(schema, PROJECTS_MODULE_ID);
  const root = await client.query(
    "SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = $1 AND database_id = $2 AND deleted_at IS NULL",
    [rootItemId, projectsId],
  );
  if (root.rows.length === 0) return null;
  const seeds = await listProjects(client, schema, rootItemId);
  return closeSet(client, { schema, rootItemId, copyProjectId: rootItemId, seeds, reusedCopies: new Map() }, parts);
}

/** Everything that belongs to the move because one of `seeds` does. */
export async function closeSet(
  client: PoolClient,
  input: {
    schema: SystemSchema;
    rootItemId: string;
    copyProjectId: string;
    seeds: readonly string[];
    reusedCopies: ReadonlyMap<string, string>;
    formerProjectIds?: readonly string[];
  },
  parts: readonly TransferPart[],
): Promise<ProjectSet> {
  const { schema, rootItemId, copyProjectId, reusedCopies } = input;
  const itemIds = new Set<string>();
  const databaseIds = new Set<string>();
  let frontier = [...input.seeds];
  let files: ProjectFiles = { movedIds: [], copiedIds: [] };
  while (frontier.length > 0) {
    for (const id of frontier) itemIds.add(id);
    const found = await listTasksOf(client, schema, frontier);
    const databases = await listInlineDatabases(client, frontier);
    for (const id of databases) databaseIds.add(id);
    found.push(...(await listRowsOf(client, databases)));
    for (const part of parts) found.push(...(await part.related(client, { itemIds: frontier, schema })));
    frontier = [...new Set(found)].filter((id) => !itemIds.has(id));
    // Last, once nothing else joins: whether a file moves depends on everything else that does.
    if (frontier.length === 0) {
      files = await listProjectFiles(client, schema, [...itemIds], input.formerProjectIds);
      frontier = files.movedIds.filter((id) => !itemIds.has(id));
    }
  }
  const moved = [...itemIds].sort();
  const companiesId = requireDatabaseId(schema, COMPANIES_MODULE_ID);
  const personIds = await listLinked(client, moved, requireDatabaseId(schema, PEOPLE_MODULE_ID));
  const selfPersonId = await getSelfPersonId(client);
  const others = personIds.filter((id) => id !== selfPersonId);
  const withheld = await listCompanyEdgesOfFormerProjects(client, schema, moved);
  const fresh = (id: string): boolean => !reusedCopies.has(id);
  return {
    rootItemId,
    copyProjectId,
    reusedCopies,
    itemIds: moved,
    databaseIds: [...databaseIds].sort(),
    fileCopyIds: files.copiedIds.filter(fresh),
    withheldEdgeIds: new Set(withheld),
    personIds: personIds.filter(fresh),
    // Of a person, only the companies a copy for this project may show.
    companyIds: [
      ...new Set([
        ...(await listLinked(client, moved, companiesId, undefined, withheld)),
        ...(await listLinked(client, others, companiesId, copyProjectId)),
      ]),
    ]
      .filter(fresh)
      .sort(),
    selfPersonId,
    schema,
  };
}

/** Whether both hold the same items and databases; the copies are read again under the locks and may differ. */
export function isSameSet(a: ProjectSet, b: ProjectSet): boolean {
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((id, i) => id === y[i]);
  return same(a.itemIds, b.itemIds) && same(a.databaseIds, b.databaseIds);
}

const ids = (rows: { id: string }[]): string[] => rows.map((row) => row.id);

async function listProjects(client: PoolClient, schema: SystemSchema, rootItemId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(projectSubtreeIdsSql(1, 2), [
    requireDefinition(schema, "projects.subprojects").id,
    rootItemId,
  ]);
  return ids(rows);
}

/**
 * The live tasks that belong to the project because one of `frontier` does: a task of a project, a subtask of a task and
 * a stored day of a series whose current task it is. A subtask or a day that has a project of its own goes with that
 * one, so it is found through it or not at all.
 */
async function listTasksOf(client: PoolClient, schema: SystemSchema, frontier: readonly string[]): Promise<string[]> {
  const tasksId = requireDatabaseId(schema, "tasks");
  const { rows } = await client.query<{ id: string }>(
    `SELECT task.id
       FROM item_relations edge
       JOIN items task ON task.tenant_id = edge.tenant_id AND task.id = edge.item_b AND task.deleted_at IS NULL
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2 AND edge.item_a = ANY($1::uuid[])
     UNION
     SELECT task.id
       FROM item_relations edge
       JOIN items task ON task.tenant_id = edge.tenant_id AND task.id = edge.item_b AND task.deleted_at IS NULL
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $3 AND edge.item_a = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM item_relations own WHERE own.tenant_id = task.tenant_id
                          AND own.relation_definition_id = $2 AND own.item_b = task.id)
     UNION
     SELECT task.id
       FROM task_recurrence series
       JOIN items task ON task.tenant_id = series.tenant_id AND task.database_id = $4 AND task.deleted_at IS NULL
        AND task.properties @> jsonb_build_object('seriesId', series.series_id)
      WHERE series.tenant_id = app_tenant_default() AND series.item_id = ANY($1::uuid[]) AND series.series_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM item_relations own WHERE own.tenant_id = task.tenant_id
                          AND own.relation_definition_id = $2 AND own.item_b = task.id)`,
    [frontier, requireDefinition(schema, "projects.tasks").id, requireDefinition(schema, "tasks.subtasks").id, tasksId],
  );
  return ids(rows);
}

/** An archived database stays with its rows, as the trash does. */
async function listInlineDatabases(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM databases
      WHERE tenant_id = app_tenant_default() AND parent_item_id = ANY($1::uuid[]) AND archived_at IS NULL AND NOT system`,
    [itemIds],
  );
  return ids(rows);
}

async function listRowsOf(client: PoolClient, databaseIds: readonly string[]): Promise<string[]> {
  if (databaseIds.length === 0) return [];
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND database_id = ANY($1::uuid[]) AND deleted_at IS NULL",
    [databaseIds],
  );
  return ids(rows);
}

/** With `projectId`, without the links a return of another project made; never through the edges `without`. */
export async function listLinked(
  client: PoolClient,
  itemIds: readonly string[],
  databaseId: string,
  projectId?: string,
  without: readonly string[] = [],
): Promise<string[]> {
  const crossing = projectId === undefined ? "true" : crossingEdgeSql("relation", 4);
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT linked.id
       FROM (SELECT item_b AS id FROM item_relations relation
              WHERE tenant_id = app_tenant_default() AND item_a = ANY($1::uuid[]) AND NOT id = ANY($3::uuid[]) AND ${crossing}
             UNION
             SELECT item_a FROM item_relations relation
              WHERE tenant_id = app_tenant_default() AND item_b = ANY($1::uuid[]) AND NOT id = ANY($3::uuid[]) AND ${crossing}) edge
       JOIN items linked ON linked.tenant_id = app_tenant_default() AND linked.id = edge.id
      WHERE linked.database_id = $2 AND linked.deleted_at IS NULL
      ORDER BY linked.id`,
    projectId === undefined ? [itemIds, databaseId, without] : [itemIds, databaseId, without, projectId],
  );
  return ids(rows);
}
