// Reads of the project hierarchy: the tenant's `Projects.subprojects` relation (one parent per project, stored as an
// edge from the parent, item A, to the child, item B). A walk follows an edge only to a live project, so the children
// of a trashed project read as top level and nest under it again once it is restored. The project a walk starts from
// is not checked, so a caller may ask about a project that is being trashed.
// Imports nothing of the choke point, so the view filter compiler can use it.
import type { PoolClient } from "pg";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

/**
 * The most levels a project tree has: a project without a parent is level 1. The write guard and every walk below
 * share it, so a walk reaches every project a stored tree can hold.
 */
export const PROJECT_TREE_MAX_DEPTH = 10;

/** Key of the Projects relation property that holds a project's children (side A of the tree relation). */
export const PROJECT_SUBPROJECTS_KEY = "subprojects";
/** Key of the Projects relation property that holds a project's parent (side B of the tree relation). */
export const PROJECT_PARENT_KEY = "parent";

/** The advisory lock key of the tenant's projects tree; the exclusive and the shared lock below share it. */
const PROJECT_TREE_LOCK_KEY_SQL = "hashtextextended('projects-tree:' || app_tenant_default()::text, 0)";

/**
 * Takes the tenant's projects tree lock, held to the end of the transaction. A writer of a parent edge holds it from
 * before it reads any ancestor or descendant until it commits, so two moves decide against each other's result.
 * Keyed by `app_tenant_default()`, so other tenants never wait. A writer takes the relation definition's cardinality
 * lock (`relationsStore.lockRelationDefinition`) first.
 */
export async function lockProjectTree(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(${PROJECT_TREE_LOCK_KEY_SQL})`);
}

/**
 * The same lock in shared mode, held to the end of the transaction. Shared holders do not wait for each other; a
 * writer of a parent edge (`lockProjectTree`) waits for every shared holder to commit, and a shared holder waits for a
 * writer of a parent edge that has not committed. A transaction that reads the ancestors of a project it has just
 * written about holds it from before the read until it commits, so a move of an ancestor either committed before the
 * read, which then sees the new chain, or starts after this transaction committed. A transaction that already holds the
 * lock exclusively is granted it at once.
 */
export async function lockProjectTreeShared(client: PoolClient): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock_shared(${PROJECT_TREE_LOCK_KEY_SQL})`);
}

/** The id of the tenant's `Projects.subprojects` relation definition; `null` until the Projects database is seeded. */
export async function getProjectTreeDefinitionId(client: PoolClient): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT rd.id
       FROM databases d
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.key = $2 AND p.type = 'relation'
       JOIN relation_definitions rd ON rd.tenant_id = p.tenant_id AND rd.property_id_a = p.id
      WHERE d.tenant_id = app_tenant_default() AND d.owner_module_id = $1 AND d.system`,
    [PROJECTS_MODULE_ID, PROJECT_SUBPROJECTS_KEY],
  );
  return rows[0]?.id ?? null;
}

/**
 * The statement `SELECT id` of a project and every project below it, to be embedded as a subquery (`ARRAY(...)` or
 * `IN (...)`). `definitionParam` and `rootParam` are the 1-based positions of the `Projects.subprojects` definition id
 * and of the root project id among the statement's parameters.
 *
 * Bounded twice: by `PROJECT_TREE_MAX_DEPTH` levels, and by the ids already on the path, so a cycle in stored edges
 * ends the walk. The root is always in the set; a descendant is in it only through live projects. The tenant is
 * restated on every table next to row-level security.
 */
export function projectSubtreeIdsSql(definitionParam: number, rootParam: number): string {
  // Only the two parameter positions and the depth constant are interpolated; all are numbers.
  return `WITH RECURSIVE project_subtree (id, depth, path) AS (
      SELECT $${rootParam}::uuid, 1, ARRAY[$${rootParam}::uuid]
      UNION ALL
      SELECT child.id, project_subtree.depth + 1, project_subtree.path || child.id
      FROM project_subtree
      JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
        AND edge.relation_definition_id = $${definitionParam}::uuid AND edge.item_a = project_subtree.id
      JOIN items child ON child.tenant_id = app_tenant_default() AND child.id = edge.item_b AND child.deleted_at IS NULL
      WHERE project_subtree.depth < ${PROJECT_TREE_MAX_DEPTH} AND NOT child.id = ANY(project_subtree.path)
    )
    SELECT id FROM project_subtree`;
}

/** Every live project below `projectId`, at any depth, in no particular order; empty for a project without children. */
export async function listProjectDescendantIds(client: PoolClient, projectId: string): Promise<string[]> {
  const definitionId = await getProjectTreeDefinitionId(client);
  if (definitionId === null) return [];
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM (${projectSubtreeIdsSql(1, 2)}) subtree WHERE id <> $2::uuid`,
    [definitionId, projectId],
  );
  return rows.map((row) => row.id);
}

/**
 * The live projects above `projectId`, nearest parent first, up to the root. The walk ends at a trashed ancestor, as
 * that project's children read as top level.
 */
export async function listProjectAncestorIds(client: PoolClient, projectId: string): Promise<string[]> {
  const definitionId = await getProjectTreeDefinitionId(client);
  if (definitionId === null) return [];
  const { rows } = await client.query<{ id: string }>(
    `WITH RECURSIVE project_chain (id, depth, path) AS (
       SELECT $2::uuid, 1, ARRAY[$2::uuid]
       UNION ALL
       SELECT parent.id, project_chain.depth + 1, project_chain.path || parent.id
       FROM project_chain
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_b = project_chain.id
       JOIN items parent ON parent.tenant_id = app_tenant_default() AND parent.id = edge.item_a
         AND parent.deleted_at IS NULL
       WHERE project_chain.depth < ${PROJECT_TREE_MAX_DEPTH} AND NOT parent.id = ANY(project_chain.path)
     )
     SELECT id FROM project_chain WHERE depth > 1 ORDER BY depth`,
    [definitionId, projectId],
  );
  return rows.map((row) => row.id);
}
