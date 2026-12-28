import {
  generateSchemaProjection,
  withTransaction,
  type ManifestLocale,
  type SchemaDatabaseProjection,
  type SchemaProjection,
} from "@alldots/data";
import type { ModuleDatabaseProjection } from "@alldots/module-registry";
import type { Pool } from "pg";

export type ModuleRegistryOfSchema = Parameters<typeof generateSchemaProjection>[1];

/**
 * The declared facet bar property of each database, by key. A declaration is published only when the database has a
 * `select` or `multi_select` property of that key; any other declaration is a configuration error and throws naming
 * only the database key.
 */
function resolveFacetBarProperties(
  databases: readonly SchemaDatabaseProjection[],
  declarations: readonly Pick<ModuleDatabaseProjection, "key" | "facetBarProperty">[],
): Map<string, string> {
  const declared = new Map(
    declarations.flatMap(({ key, facetBarProperty }) =>
      facetBarProperty === undefined ? [] : [[key, facetBarProperty] as const],
    ),
  );
  const resolved = new Map<string, string>();
  for (const database of databases) {
    if (database.key === null) continue;
    const propertyKey = declared.get(database.key);
    if (propertyKey === undefined) continue;
    const property = database.properties.find((candidate) => candidate.key === propertyKey);
    if (property?.type !== "select" && property?.type !== "multi_select") {
      throw new Error(
        `The declared facet bar property of database '${database.key}' is not a select or multi_select property`,
      );
    }
    resolved.set(database.key, propertyKey);
  }
  return resolved;
}

/** The body of `GET /api/schema` for a person in the tenant in scope, in their language. */
export async function readSchemaBody(
  pool: Pool,
  moduleRegistry: ModuleRegistryOfSchema,
  locale: ManifestLocale,
): Promise<SchemaProjection> {
  const declarations = await moduleRegistry.getDatabases();
  const projection = await withTransaction(pool, (client) =>
    generateSchemaProjection(client, moduleRegistry, { locale, person: true }),
  );
  // Checked against the properties this body publishes; a refused declaration fails the read.
  const facetBarProperties = resolveFacetBarProperties(projection.databases, declarations);
  return {
    ...projection,
    databases: projection.databases.map((db) => {
      const facetBarProperty = db.key === null ? undefined : facetBarProperties.get(db.key);
      return { ...db, ...(facetBarProperty === undefined ? {} : { facetBarProperty }) };
    }),
  };
}
