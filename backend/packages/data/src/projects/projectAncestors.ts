// Reads of the live ancestors of many projects at once, and the two ways the mail rules pick one project out of a
// set of related ones by its place in the project tree. Follows the same rule as `projectTree.ts`: an edge counts only
// to a live parent, so the children of a trashed project read as top level.
import type { PoolClient } from "pg";
import { z } from "zod";
import { getProjectTreeDefinitionId, PROJECT_TREE_MAX_DEPTH } from "./projectTree.js";

export interface ProjectAncestor {
  id: string;
  /** The project's name cut to the `nameCharacters` the read asked for; empty for a project without a name. */
  name: string;
}

const ancestorRow = z.object({ start_id: z.uuid(), id: z.uuid(), name: z.string() });

/**
 * The live ancestors of each of `projectIds`, nearest parent first, in one statement however many projects there are.
 * Every requested id has an entry, empty for a project without a live parent, a trashed or unknown one and an id of
 * another tenant. The walk is bounded by `PROJECT_TREE_MAX_DEPTH` and by the ids already on its path, so a cycle in
 * stored edges ends it. `nameCharacters` cuts each ancestor's name in SQL (0 reads no name).
 */
export async function listLiveProjectAncestors(
  client: PoolClient,
  projectIds: readonly string[],
  nameCharacters = 0,
): Promise<Map<string, ProjectAncestor[]>> {
  const unique = [...new Set(projectIds)];
  const ancestors = new Map<string, ProjectAncestor[]>(unique.map((id) => [id, []]));
  const definitionId = unique.length > 0 ? await getProjectTreeDefinitionId(client) : null;
  if (definitionId === null) return ancestors;
  const { rows } = await client.query<Record<string, unknown>>(
    // Only the depth constant is interpolated; it is a number.
    `WITH RECURSIVE project_chain (start_id, id, depth, path, name) AS (
       SELECT seed.id, seed.id, 1, ARRAY[seed.id], ''::text
       FROM unnest($2::uuid[]) AS seed(id)
       UNION ALL
       SELECT project_chain.start_id, parent.id, project_chain.depth + 1, project_chain.path || parent.id,
         left(COALESCE(parent.properties->>'name', ''), $3::int)
       FROM project_chain
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default()
         AND edge.relation_definition_id = $1::uuid AND edge.item_b = project_chain.id
       JOIN items parent ON parent.tenant_id = app_tenant_default() AND parent.id = edge.item_a
         AND parent.deleted_at IS NULL
       WHERE project_chain.depth < ${PROJECT_TREE_MAX_DEPTH} AND NOT parent.id = ANY(project_chain.path)
     )
     SELECT start_id, id, name FROM project_chain WHERE depth > 1 ORDER BY start_id, depth`,
    [definitionId, unique, nameCharacters],
  );
  for (const raw of rows) {
    const row = ancestorRow.parse(raw);
    ancestors.get(row.start_id)?.push({ id: row.id, name: row.name });
  }
  return ancestors;
}

type AncestorsOf = ReadonlyMap<string, readonly { id: string }[]>;

/**
 * The deepest of `ids` when all of them lie on one ancestor chain, that is every other one is a live ancestor of it;
 * `null` for two siblings, for unrelated projects and for an empty list. A project that is the only one is its own
 * answer. `ancestorsOf` must hold an entry for each id (`listLiveProjectAncestors`).
 */
export function deepestOnOneChain(ids: readonly string[], ancestorsOf: AncestorsOf): string | null {
  const depthOf = (id: string): number => ancestorsOf.get(id)?.length ?? 0;
  let deepest: string | null = null;
  for (const id of ids) if (deepest === null || depthOf(id) > depthOf(deepest)) deepest = id;
  if (deepest === null) return null;
  const above = new Set((ancestorsOf.get(deepest) ?? []).map((ancestor) => ancestor.id));
  return ids.every((id) => id === deepest || above.has(id)) ? deepest : null;
}

/**
 * The one of `ids` that is a live ancestor of every other one, so that all of them lie in its subtree; `null` when
 * none is, for example for two siblings, and for an empty list. A project that is the only one is its own answer.
 * `ancestorsOf` must hold an entry for each id (`listLiveProjectAncestors`).
 */
export function topmostAncestorOfAll(ids: readonly string[], ancestorsOf: AncestorsOf): string | null {
  const roots = ids.filter((candidate) =>
    ids.every((id) => id === candidate || (ancestorsOf.get(id) ?? []).some((ancestor) => ancestor.id === candidate)),
  );
  const [only] = roots;
  return roots.length === 1 && only !== undefined ? only : null;
}
