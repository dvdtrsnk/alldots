// Which Files items belong to a project: those linked to its items. One that is used by nothing else moves; one that
// something else is linked to as well stays, and the project gets a copy.
import type { PoolClient } from "pg";
import { FILES_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { SystemSchema } from "./systemSchema.js";

export interface ProjectFiles {
  /** Every use is a moved item or a file that moves. */
  movedIds: string[];
  /** Linked to something that does not move, a trashed item too. */
  copiedIds: string[];
}

/** `formerProjectIds` are projects the items are taken from: a file is not used by one whose link it has inherited. */
export async function listProjectFiles(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
  formerProjectIds: readonly string[] = [],
): Promise<ProjectFiles> {
  const { rows } = await client.query<{ file_id: string; other_id: string }>(
    `WITH linked AS (
       SELECT DISTINCT file.id
         FROM item_relations edge
         JOIN items file ON file.tenant_id = edge.tenant_id AND file.database_id = $2 AND file.deleted_at IS NULL
          AND file.id = CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END
        WHERE edge.tenant_id = app_tenant_default() AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
     )
     SELECT linked.id AS file_id, CASE WHEN edge.item_a = linked.id THEN edge.item_b ELSE edge.item_a END AS other_id
       FROM linked
       JOIN item_relations edge ON edge.tenant_id = app_tenant_default() AND (edge.item_a = linked.id OR edge.item_b = linked.id)
      WHERE NOT ((CASE WHEN edge.item_a = linked.id THEN edge.item_b ELSE edge.item_a END) = ANY($3::uuid[])
        AND EXISTS (SELECT 1 FROM value_links v WHERE v.tenant_id = app_tenant_default() AND v.item_id = linked.id
                      AND v.property_key = 'projects' AND v.state = 'on'))`,
    [itemIds, schema.databases.get(FILES_MODULE_ID) ?? null, formerProjectIds],
  );
  const inProject = new Set(itemIds);
  const uses = new Map<string, string[]>();
  for (const row of rows) uses.set(row.file_id, [...(uses.get(row.file_id) ?? []), row.other_id]);
  const moved = new Set(uses.keys());
  // A file that stays is a use outside the project of the files linked to it.
  for (let changed = true; changed;) {
    changed = false;
    for (const id of moved) {
      if (uses.get(id)?.some((other) => !inProject.has(other) && !moved.has(other))) {
        moved.delete(id);
        changed = true;
      }
    }
  }
  return {
    movedIds: [...moved].sort(),
    copiedIds: [...uses.keys()].filter((id) => !moved.has(id) && !inProject.has(id)).sort(),
  };
}
