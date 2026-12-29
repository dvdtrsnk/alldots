// Which Files items belong to a project: those linked to its items. One that is used by nothing else moves; one that
// something else is linked to as well stays, and the project gets a copy. A company a file takes over from its projects
// is no use of its own.
import type { PoolClient } from "pg";
import { FILES_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { requireDefinition, type SystemSchema } from "./systemSchema.js";

/** The rule by which a file takes over the companies of its projects. */
const FILE_COMPANIES_RULE_KEY = "fileCompaniesFromProjects";

export interface ProjectFiles {
  /** Every use is a moved item or a file that moves. */
  movedIds: string[];
  /** Linked to something that does not move, a trashed item too. */
  copiedIds: string[];
}

/**
 * `formerProjectIds` are projects the items are taken from: a file is not used by one whose link it has inherited, nor
 * by a company it takes over from such a project and the moved ones alone.
 */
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
                      AND v.property_key = 'projects' AND v.state = 'on'))
        AND NOT (edge.relation_definition_id = $4
          AND EXISTS (SELECT 1 FROM items company WHERE company.tenant_id = app_tenant_default() AND company.deleted_at IS NULL
                        AND company.id = CASE WHEN edge.item_a = linked.id THEN edge.item_b ELSE edge.item_a END)
          AND EXISTS (SELECT 1 FROM value_links v
                        JOIN value_link_sources source ON source.tenant_id = v.tenant_id AND source.link_id = v.id
                       WHERE v.tenant_id = app_tenant_default() AND v.item_id = linked.id AND v.rule_key = $5 AND v.state = 'on'
                       GROUP BY v.id
                      HAVING bool_and(coalesce(source.source_item_id = ANY($1::uuid[] || $3::uuid[]), false))))`,
    [
      itemIds,
      schema.databases.get(FILES_MODULE_ID) ?? null,
      formerProjectIds,
      requireDefinition(schema, "files.companies").id,
      FILE_COMPANIES_RULE_KEY,
    ],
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

/**
 * The edges by which a moving file has a company only from a project it is taken from: a project that stays gives it, and
 * no moving project does.
 */
export async function listCompanyEdgesOfFormerProjects(
  client: PoolClient,
  schema: SystemSchema,
  itemIds: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT edge.id
       FROM value_links link
       JOIN item_relations edge ON edge.tenant_id = link.tenant_id AND edge.relation_definition_id = $3
        AND (edge.item_a = link.item_id OR edge.item_b = link.item_id)
      WHERE link.tenant_id = app_tenant_default() AND link.item_id = ANY($1::uuid[]) AND link.rule_key = $2
        AND link.state = 'on'
        AND EXISTS (SELECT 1 FROM value_link_sources source WHERE source.tenant_id = link.tenant_id
                      AND source.link_id = link.id AND NOT source.source_item_id = ANY($1::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM value_link_sources source
              JOIN item_relations held ON held.tenant_id = source.tenant_id AND held.relation_definition_id = $4
               AND (held.item_a = source.source_item_id OR held.item_b = source.source_item_id)
             WHERE source.tenant_id = link.tenant_id AND source.link_id = link.id
               AND source.source_item_id = ANY($1::uuid[])
               AND (CASE WHEN held.item_a = source.source_item_id THEN held.item_b ELSE held.item_a END)
                 = (CASE WHEN edge.item_a = link.item_id THEN edge.item_b ELSE edge.item_a END))`,
    [
      itemIds,
      FILE_COMPANIES_RULE_KEY,
      requireDefinition(schema, "files.companies").id,
      requireDefinition(schema, "projects.company").id,
    ],
  );
  return rows.map((row) => row.id);
}
