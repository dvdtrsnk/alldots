// The guard of an edge of the task hierarchy (`Tasks.subtasks` / `Tasks.parent`), registered as a relation edge write
// hook and a relation edge delete hook. It runs in the write's own transaction for every writer and every path that
// writes the edge, from either side. It measures the stored tree, trashed tasks included: a trashed task keeps its
// edges and comes back with them.
import type { PoolClient } from "pg";
import * as databasesStore from "../chokePoint/databasesStore.js";
import type { RelationEdgeDeleteHook, RelationEdgeWriteHook } from "../chokePoint/hooks.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { normalizeRelationSides, type RelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { requireSingleRow } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockTaskTree, TASK_PARENT_KEY, TASK_SUBTASKS_KEY, TASK_TREE_MAX_DEPTH } from "./taskTree.js";

const TREE_PROPERTY_KEYS: ReadonlySet<string> = new Set([TASK_SUBTASKS_KEY, TASK_PARENT_KEY]);

interface ParentEdge {
  databaseId: string;
  parentId: string;
  childId: string;
}

/** The edge's ends when the written relation is the tree relation of the Tasks database, else `null`. */
async function parentEdgeOf(
  client: PoolClient,
  edgeContext: RelationEdgeContext,
  callerItemId: string,
  targetItemId: string,
): Promise<ParentEdge | null> {
  const { property, targetDatabaseId, reldef } = edgeContext;
  if (targetDatabaseId !== property.databaseId || !TREE_PROPERTY_KEYS.has(property.key)) return null;
  const database = await databasesStore.getDatabase(client, property.databaseId);
  if (database?.ownerModuleId !== TASKS_MODULE_ID) return null;
  const { itemA, itemB } = normalizeRelationSides(reldef, property.id, callerItemId, targetItemId);
  return { databaseId: property.databaseId, parentId: itemA.toLowerCase(), childId: itemB.toLowerCase() };
}

/**
 * The relation definition's cardinality lock first, which the edge insert takes anyway and an approved replay already
 * holds when it reaches the hook; then the tree lock. Both are held to the end of the transaction.
 */
async function lockForParentEdge(client: PoolClient, definitionId: string): Promise<void> {
  await relationsStore.lockRelationDefinition(client, definitionId);
  await lockTaskTree(client);
}

/**
 * The ids among `taskIds` that belong to a recurring series. Each task is locked `FOR SHARE` first, in id order, so a
 * concurrent recurrence write, which locks the task before it checks the tree, either committed before this read or
 * waits until this edge has committed and then sees it.
 */
async function lockAndListRecurringTaskIds(
  client: PoolClient,
  databaseId: string,
  taskIds: readonly string[],
): Promise<string[]> {
  const sorted = [...taskIds].sort();
  for (const id of sorted) await itemsStore.lockItemForShare(client, databaseId, id);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND coalesce(properties ->> 'seriesId', '') <> ''`,
    [sorted],
  );
  return rows.map((row) => row.id);
}

/** `parentId` and the stored ancestors above it, nearest first; at most `TASK_TREE_MAX_DEPTH` ids. */
async function listStoredChain(client: PoolClient, definitionId: string, parentId: string): Promise<string[]> {
  // The only interpolated value is the numeric constant TASK_TREE_MAX_DEPTH; ids are bound parameters.
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE chain (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT edge.item_a, chain.depth + 1, chain.path || edge.item_a
       FROM chain
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_b = chain.id
       WHERE chain.depth < ${TASK_TREE_MAX_DEPTH} AND NOT edge.item_a = ANY(chain.path)
     )
     SELECT id FROM chain ORDER BY depth`,
    [definitionId, parentId],
  );
  return rows.map((row) => row.id);
}

/** The levels of the stored subtree rooted at `childId`, the child alone being 1; capped at `TASK_TREE_MAX_DEPTH`. */
async function storedSubtreeLevels(client: PoolClient, definitionId: string, childId: string): Promise<number> {
  // The only interpolated value is the numeric constant TASK_TREE_MAX_DEPTH; ids are bound parameters.
  const { rows } = await client.query<{ levels: number }>(
    `WITH RECURSIVE subtree (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT edge.item_b, subtree.depth + 1, subtree.path || edge.item_b
       FROM subtree
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_a = subtree.id
       WHERE subtree.depth < ${TASK_TREE_MAX_DEPTH} AND NOT edge.item_b = ANY(subtree.path)
     )
     SELECT max(depth)::int AS levels FROM subtree`,
    [definitionId, childId],
  );
  return requireSingleRow(rows, "task subtree levels").levels;
}

function refusal(field: string, message: string, code: string, extra: Record<string, unknown> = {}): ValidationError {
  return new ValidationError(message, { field, code, ...extra });
}

/**
 * Refuses, with a `ValidationError` whose `details.code` names the reason:
 * - `taskParentSelf`: a task under itself;
 * - `taskRecurringNotNestable` (`details.taskId`): a task of a recurring series as parent or subtask;
 * - `taskParentCycle`: the parent lies below the subtask;
 * - `taskDepthExceeded` (`details.maxDepth`): the parent's chain plus the subtask's subtree passes
 *   `TASK_TREE_MAX_DEPTH` levels.
 */
async function assertParentEdgeAllowed(
  client: PoolClient,
  edgeContext: RelationEdgeContext,
  { databaseId, parentId, childId }: ParentEdge,
): Promise<void> {
  const field = edgeContext.property.key;
  if (parentId === childId) throw refusal(field, "A task cannot be its own parent", "taskParentSelf");
  const [recurringTaskId] = await lockAndListRecurringTaskIds(client, databaseId, [parentId, childId]);
  if (recurringTaskId !== undefined) {
    throw refusal(field, "A recurring task cannot be part of a task tree", "taskRecurringNotNestable", {
      taskId: recurringTaskId,
    });
  }
  const chain = await listStoredChain(client, edgeContext.reldef.id, parentId);
  if (chain.includes(childId)) {
    throw refusal(field, "A task cannot be moved under one of its own subtasks", "taskParentCycle");
  }
  // A chain that already fills every level leaves none for the subtask, so its subtree is not measured.
  if (chain.length < TASK_TREE_MAX_DEPTH) {
    const levels = await storedSubtreeLevels(client, edgeContext.reldef.id, childId);
    if (chain.length + levels <= TASK_TREE_MAX_DEPTH) return;
  }
  throw refusal(field, `A task tree has at most ${TASK_TREE_MAX_DEPTH} levels`, "taskDepthExceeded", {
    maxDepth: TASK_TREE_MAX_DEPTH,
  });
}

/** Serializes the write with every other write of the tree, then refuses what `assertParentEdgeAllowed` names. */
export const taskTreeEdgeWriteHook: RelationEdgeWriteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
}) => {
  const edge = await parentEdgeOf(client, edgeContext, callerItemId, targetItemId);
  if (edge === null) return;
  await lockForParentEdge(client, edgeContext.reldef.id);
  await assertParentEdgeAllowed(client, edgeContext, edge);
};

/**
 * Removing an edge refuses nothing. It takes the same locks as a write, before the edge row is deleted, so a move
 * (delete, then create) holds them from its first statement.
 */
export const taskTreeEdgeDeleteHook: RelationEdgeDeleteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
}) => {
  if ((await parentEdgeOf(client, edgeContext, callerItemId, targetItemId)) === null) return;
  await lockForParentEdge(client, edgeContext.reldef.id);
};
