// Reads of the task hierarchy: the tenant's `Tasks.subtasks` relation (one parent per task, stored as an edge from the
// parent, item A, to the subtask, item B). A walk follows every stored edge, trashed tasks included.
import type { PoolClient } from "pg";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

/** The most levels a task tree has: a task without a parent is level 1. */
export const TASK_TREE_MAX_DEPTH = 10;

/** Key of the Tasks relation property that holds a task's subtasks (side A of the tree relation). */
export const TASK_SUBTASKS_KEY = "subtasks";
/** Key of the Tasks relation property that holds a task's parent (side B of the tree relation). */
export const TASK_PARENT_KEY = "parent";

const TASK_TREE_LOCK_KEY_SQL = "hashtextextended('tasks-tree:' || app_tenant_default()::text, 0)";

/**
 * Takes the tenant's task tree lock, held to the end of the transaction. A writer of a parent edge holds it from before
 * it reads any ancestor or descendant until it commits, so two moves decide against each other's result. A writer
 * takes the relation definition's cardinality lock (`relationsStore.lockRelationDefinition`) first.
 */
export async function lockTaskTree(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(${TASK_TREE_LOCK_KEY_SQL})`);
}

/**
 * The same lock in shared mode, held to the end of the transaction. A trash, restore or purge of a task holds it
 * before it locks the first task row, so the subtasks its cascade collects cannot change under it.
 */
export async function lockTaskTreeShared(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock_shared(${TASK_TREE_LOCK_KEY_SQL})`);
}

/** The id of the tenant's `Tasks.subtasks` relation definition; `null` until the Tasks database is seeded. */
export async function getTaskTreeDefinitionId(client: PoolClient): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT rd.id
       FROM databases d
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.key = $2 AND p.type = 'relation'
       JOIN relation_definitions rd ON rd.tenant_id = p.tenant_id AND rd.property_id_a = p.id
      WHERE d.tenant_id = app_tenant_default() AND d.owner_module_id = $1 AND d.system`,
    [TASKS_MODULE_ID, TASK_SUBTASKS_KEY],
  );
  return rows[0]?.id ?? null;
}

/**
 * Every task stored below `taskId`, trashed ones included, nearest level first and by id within a level; at most
 * `TASK_TREE_MAX_DEPTH - 1` levels below it.
 */
export async function listTaskDescendantIds(
  client: PoolClient,
  definitionId: string,
  taskId: string,
): Promise<string[]> {
  // The only interpolated value is the numeric constant TASK_TREE_MAX_DEPTH; ids are bound parameters.
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE subtree (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT edge.item_b, subtree.depth + 1, subtree.path || edge.item_b
       FROM subtree
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_a = subtree.id
       WHERE subtree.depth < ${TASK_TREE_MAX_DEPTH} AND NOT edge.item_b = ANY(subtree.path)
     )
     SELECT id FROM subtree WHERE depth > 1 ORDER BY depth, id`,
    [definitionId, taskId],
  );
  return rows.map((row) => row.id);
}

/** The direct subtasks of `taskId`, trashed ones included, by id. */
export async function listSubtaskIds(client: PoolClient, definitionId: string, taskId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT item_b AS id FROM item_relations
      WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND item_a = $2
      ORDER BY item_b`,
    [definitionId, taskId],
  );
  return rows.map((row) => row.id);
}

/** Whether `taskId` has a parent or a subtask stored, trashed tasks' edges included. */
export async function isTaskInTree(client: PoolClient, taskId: string): Promise<boolean> {
  const definitionId = await getTaskTreeDefinitionId(client);
  if (definitionId === null) return false;
  const { rows } = await client.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM item_relations
        WHERE tenant_id = app_tenant_default() AND relation_definition_id = $1 AND (item_a = $2 OR item_b = $2)
     ) AS found`,
    [definitionId, taskId],
  );
  return rows[0]?.found === true;
}
