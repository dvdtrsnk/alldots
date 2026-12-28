import { z } from "zod";
import type { PoolClient } from "pg";
import type { PropertyRow } from "../types.js";
import { getRelationDefinitionsByPropertyIds } from "../chokePoint/relationsStore.js";
import { withheldPropertyIds } from "../tenancy/withheldProperties.js";
import { listRollupSourcesByDatabases } from "../rollup/rollupSources.js";
import { PROJECT_SUBPROJECTS_KEY } from "../projects/projectTree.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { sortKeyCast } from "./sortCompiler.js";
import type { FilterProperties } from "./filterCompiler.js";
import { personalValueSources } from "../personalValues/personalValueSql.js";

/**
 * At most three batched queries (relation definitions, one level of target relations, rollup sources). Relation
 * properties carry `targetDatabaseId` (also on a path's second hop) and rollups `sourceDatabaseId`, which the
 * compiler checks against an agent's closed databases. A relation that points at Projects carries `targetIsProjects`;
 * on a path's second hop it also carries the tree relation of Projects in `targetRelationProperties`, which the same
 * query reads, so a path into a project's subtree needs no further query.
 */
export async function buildFilterProperties(client: PoolClient, properties: PropertyRow[]): Promise<FilterProperties> {
  const relationProperties = properties.filter((property) => property.type === "relation");
  const definitions = await getRelationDefinitionsByPropertyIds(
    client,
    relationProperties.map((property) => property.id),
  );

  const targetIds = new Map<string, string>();
  for (const property of relationProperties) {
    const parsed = z.uuid().safeParse(property.config.targetDatabaseId);
    if (parsed.success) targetIds.set(property.id, parsed.data);
  }
  const targets = new Map<string, FilterProperties>();
  // The target databases that are the Projects database.
  const projectsDatabaseIds = new Set<string>();
  if (targetIds.size > 0) {
    const { rows } = await client.query<{
      database_id: string;
      key: string;
      definition_id: string | null;
      side: "a" | "b" | null;
      target_database_id: string | null;
      is_projects: boolean;
      target_is_projects: boolean;
      tree_definition_id: string | null;
    }>(
      // `td` is the database this property points at when that is the system Projects database, and `tree_rd` its
      // `subprojects` relation, whose side A is `tree_p`.
      `SELECT p.database_id, p.key, rd.id AS definition_id, p.config ->> 'targetDatabaseId' AS target_database_id,
         CASE WHEN rd.property_id_a = p.id THEN 'a' WHEN rd.property_id_b = p.id THEN 'b' END AS side,
         (d.system AND d.owner_module_id = $2) AS is_projects,
         (td.id IS NOT NULL) AS target_is_projects,
         tree_rd.id AS tree_definition_id
       FROM properties p
       JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
       LEFT JOIN relation_definitions rd ON rd.property_id_a = p.id OR rd.property_id_b = p.id
       LEFT JOIN databases td ON td.tenant_id = p.tenant_id AND td.id::text = lower(p.config ->> 'targetDatabaseId')
         AND td.system AND td.owner_module_id = $2
       LEFT JOIN properties tree_p ON tree_p.tenant_id = td.tenant_id AND tree_p.database_id = td.id
         AND tree_p.key = $3 AND tree_p.type = 'relation'
       LEFT JOIN relation_definitions tree_rd ON tree_rd.tenant_id = tree_p.tenant_id
         AND tree_rd.property_id_a = tree_p.id AND tree_p.config ->> 'targetDatabaseId' = td.id::text
       WHERE p.database_id = ANY($1::uuid[]) AND p.type = 'relation'`,
      [[...new Set(targetIds.values())], PROJECTS_MODULE_ID, PROJECT_SUBPROJECTS_KEY],
    );
    for (const row of rows) {
      if (row.is_projects) projectsDatabaseIds.add(row.database_id);
      let relations = targets.get(row.database_id);
      if (!relations) {
        relations = new Map();
        targets.set(row.database_id, relations);
      }
      relations.set(row.key, {
        type: "relation",
        relationDefinitionId: row.definition_id ?? undefined,
        relationSide: row.side ?? undefined,
        targetDatabaseId: row.target_database_id ?? undefined,
        targetIsProjects: row.target_is_projects,
        targetRelationProperties:
          row.tree_definition_id === null || row.target_database_id === null
            ? undefined
            : new Map([
                [
                  PROJECT_SUBPROJECTS_KEY,
                  {
                    type: "relation",
                    relationDefinitionId: row.tree_definition_id,
                    relationSide: "a",
                    targetDatabaseId: row.target_database_id,
                  },
                ],
              ]),
      });
    }
  }

  const rollupDatabaseIds = [
    ...new Set(properties.filter((property) => property.type === "rollup").map((property) => property.databaseId)),
  ];
  const rollupSources = new Map(
    (await listRollupSourcesByDatabases(client, rollupDatabaseIds)).map((row) => [
      `${row.databaseId}:${row.propertyKey}`,
      row.sourceDatabaseId,
    ]),
  );

  const personalSources = personalValueSources(properties);
  const withheldIds = await withheldPropertyIds(client, properties);
  const filterProperties: FilterProperties = new Map();
  for (const property of properties) {
    if (property.type !== "relation") {
      const personalSource = personalSources.get(property.key);
      filterProperties.set(
        property.key,
        property.type === "rollup"
          ? {
              type: property.type,
              numericRollup: sortKeyCast(property) === "::numeric",
              sourceDatabaseId: rollupSources.get(`${property.databaseId}:${property.key}`),
            }
          : {
              type: property.type,
              ...(personalSource === undefined ? {} : { personalSource }),
              ...(withheldIds.has(property.id) ? { withheld: true } : {}),
            },
      );
      continue;
    }
    const definition = definitions.get(property.id);
    const targetDatabaseId = targetIds.get(property.id);
    filterProperties.set(property.key, {
      type: property.type,
      targetDatabaseId,
      targetIsProjects: targetDatabaseId !== undefined && projectsDatabaseIds.has(targetDatabaseId),
      targetRelationProperties: targets.get(targetDatabaseId ?? ""),
      relationDefinitionId: definition?.id,
      relationSide: definition ? (definition.propertyIdA === property.id ? "a" : "b") : undefined,
    });
  }
  return filterProperties;
}
