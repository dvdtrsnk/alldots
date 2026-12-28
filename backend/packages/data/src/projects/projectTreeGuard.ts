// The guard of an edge of the project hierarchy (`Projects.subprojects` / `Projects.parent`), registered as a relation
// edge write hook and a relation edge delete hook. It runs in the write's own transaction for every writer and every
// path that writes the edge, from either side, so a move (`relation.set` on `parent`) and a clear are guarded like a
// first parent. It measures the stored tree, trashed projects included: a trashed project keeps its edges, so a move
// decided against live projects alone could close a cycle or pass the depth cap when the project is restored.
import type { PoolClient } from "pg";
import * as databasesStore from "../chokePoint/databasesStore.js";
import type { RelationEdgeDeleteHook, RelationEdgeWriteHook } from "../chokePoint/hooks.js";
import { normalizeRelationSides, type RelationEdgeContext } from "../chokePoint/relationEdgeContext.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { requireSingleRow } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockProjectTree, PROJECT_PARENT_KEY, PROJECT_SUBPROJECTS_KEY, PROJECT_TREE_MAX_DEPTH } from "./projectTree.js";

const TREE_PROPERTY_KEYS: ReadonlySet<string> = new Set([PROJECT_SUBPROJECTS_KEY, PROJECT_PARENT_KEY]);

interface ParentEdge {
  parentId: string;
  childId: string;
}

/** The edge's ends when the written relation is the tree relation of the Projects database, else `null`. */
async function parentEdgeOf(
  client: PoolClient,
  edgeContext: RelationEdgeContext,
  callerItemId: string,
  targetItemId: string,
): Promise<ParentEdge | null> {
  const { property, targetDatabaseId, reldef } = edgeContext;
  if (targetDatabaseId !== property.databaseId || !TREE_PROPERTY_KEYS.has(property.key)) return null;
  const database = await databasesStore.getDatabase(client, property.databaseId);
  if (database?.ownerModuleId !== PROJECTS_MODULE_ID) return null;
  const { itemA, itemB } = normalizeRelationSides(reldef, property.id, callerItemId, targetItemId);
  return { parentId: itemA.toLowerCase(), childId: itemB.toLowerCase() };
}

/**
 * The relation definition's cardinality lock first, which the edge insert takes anyway and an approved replay already
 * holds when it reaches the hook; then the tree lock. Both are held to the end of the transaction.
 */
async function lockForParentEdge(client: PoolClient, definitionId: string): Promise<void> {
  await relationsStore.lockRelationDefinition(client, definitionId);
  await lockProjectTree(client);
}

/** The ids among `projectIds` that carry `systemActive` (true or false): the projects of system modules. */
export async function listSystemProjectIds(client: PoolClient, projectIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND properties ->> 'systemActive' IS NOT NULL`,
    [projectIds],
  );
  return rows.map((row) => row.id);
}

/** `parentId` and the stored ancestors above it, nearest first; at most `PROJECT_TREE_MAX_DEPTH` ids. */
async function listStoredChain(client: PoolClient, definitionId: string, parentId: string): Promise<string[]> {
  // The only interpolated value is the numeric constant PROJECT_TREE_MAX_DEPTH; ids are bound parameters.
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE chain (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT edge.item_a, chain.depth + 1, chain.path || edge.item_a
       FROM chain
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_b = chain.id
       WHERE chain.depth < ${PROJECT_TREE_MAX_DEPTH} AND NOT edge.item_a = ANY(chain.path)
     )
     SELECT id FROM chain ORDER BY depth`,
    [definitionId, parentId],
  );
  return rows.map((row) => row.id);
}

/** The levels of the stored subtree rooted at `childId`, the child alone being 1; capped at `PROJECT_TREE_MAX_DEPTH`. */
async function storedSubtreeLevels(client: PoolClient, definitionId: string, childId: string): Promise<number> {
  // The only interpolated value is the numeric constant PROJECT_TREE_MAX_DEPTH; ids are bound parameters.
  const { rows } = await client.query<{ levels: number }>(
    `WITH RECURSIVE subtree (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT edge.item_b, subtree.depth + 1, subtree.path || edge.item_b
       FROM subtree
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_a = subtree.id
       WHERE subtree.depth < ${PROJECT_TREE_MAX_DEPTH} AND NOT edge.item_b = ANY(subtree.path)
     )
     SELECT max(depth)::int AS levels FROM subtree`,
    [definitionId, childId],
  );
  return requireSingleRow(rows, "project subtree levels").levels;
}

function refusal(field: string, message: string, code: string, extra: Record<string, unknown> = {}): ValidationError {
  return new ValidationError(message, { field, code, ...extra });
}

/**
 * Refuses, with a `ValidationError` whose `details.code` names the reason:
 * - `projectParentSelf`: a project under itself;
 * - `projectSystemNotNestable` (`details.projectId`): a system project as parent or child;
 * - `projectParentCycle`: the parent lies below the child;
 * - `projectDepthExceeded` (`details.maxDepth`): the parent's chain plus the child's subtree passes
 *   `PROJECT_TREE_MAX_DEPTH` levels.
 */
async function assertParentEdgeAllowed(
  client: PoolClient,
  edgeContext: RelationEdgeContext,
  { parentId, childId }: ParentEdge,
): Promise<void> {
  const field = edgeContext.property.key;
  if (parentId === childId) throw refusal(field, "A project cannot be its own parent", "projectParentSelf");
  const [systemProjectId] = await listSystemProjectIds(client, [parentId, childId]);
  if (systemProjectId !== undefined) {
    throw refusal(field, "A system project cannot be part of a project tree", "projectSystemNotNestable", {
      projectId: systemProjectId,
    });
  }
  const chain = await listStoredChain(client, edgeContext.reldef.id, parentId);
  if (chain.includes(childId)) {
    throw refusal(field, "A project cannot be moved under one of its own subprojects", "projectParentCycle");
  }
  // A chain that already fills every level leaves none for the child, so its subtree is not measured.
  if (chain.length < PROJECT_TREE_MAX_DEPTH) {
    const levels = await storedSubtreeLevels(client, edgeContext.reldef.id, childId);
    if (chain.length + levels <= PROJECT_TREE_MAX_DEPTH) return;
  }
  throw refusal(field, `A project tree has at most ${PROJECT_TREE_MAX_DEPTH} levels`, "projectDepthExceeded", {
    maxDepth: PROJECT_TREE_MAX_DEPTH,
  });
}

/** Serializes the write with every other write of the tree, then refuses what `assertParentEdgeAllowed` names. */
export const projectTreeEdgeWriteHook: RelationEdgeWriteHook = async ({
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
export const projectTreeEdgeDeleteHook: RelationEdgeDeleteHook = async ({
  client,
  edgeContext,
  callerItemId,
  targetItemId,
}) => {
  if ((await parentEdgeOf(client, edgeContext, callerItemId, targetItemId)) === null) return;
  await lockForParentEdge(client, edgeContext.reldef.id);
};
