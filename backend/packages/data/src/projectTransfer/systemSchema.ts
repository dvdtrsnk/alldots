// The system databases of the tenant in scope with their properties and relation definitions, by key: the ids differ in
// every tenant, the keys do not.
import type { PoolClient } from "pg";
import { assertKnownValue } from "../dbRowValidation.js";
import { PROPERTY_TYPES, type PropertyType } from "../types.js";

/** What names a system database `d` in every tenant: its key, or its module for one without a key. */
export const DATABASE_KEY_SQL = "coalesce(d.key, d.owner_module_id)";

export interface SchemaProperty {
  id: string;
  databaseId: string;
  key: string;
  type: PropertyType;
  personal: boolean;
  /** The definition of a relation property, with the side the property is on. */
  definition: { id: string; side: "a" | "b" } | null;
}

export interface SystemSchema {
  /** Database key, as `DATABASE_KEY_SQL` reads it, to id. */
  databases: ReadonlyMap<string, string>;
  /** `<database key>.<property key>` to the property. */
  properties: ReadonlyMap<string, SchemaProperty>;
}

export async function readSystemSchema(client: PoolClient): Promise<SystemSchema> {
  const databases = await client.query<{ id: string; key: string }>(
    `SELECT d.id, ${DATABASE_KEY_SQL} AS key FROM databases d WHERE d.tenant_id = app_tenant_default() AND d.system`,
  );
  const properties = await client.query<{
    id: string;
    database_id: string;
    database_key: string;
    key: string;
    type: string;
    personal: boolean;
    definition_id: string | null;
    is_side_a: boolean | null;
  }>(
    `SELECT p.id, p.database_id, ${DATABASE_KEY_SQL} AS database_key, p.key, p.type, p.personal, rd.id AS definition_id,
            rd.property_id_a = p.id AS is_side_a
       FROM databases d
       JOIN properties p ON p.tenant_id = d.tenant_id AND p.database_id = d.id
       LEFT JOIN relation_definitions rd ON rd.tenant_id = p.tenant_id AND (rd.property_id_a = p.id OR rd.property_id_b = p.id)
      WHERE d.tenant_id = app_tenant_default() AND d.system`,
  );
  return {
    databases: new Map(databases.rows.map((row) => [row.key, row.id])),
    properties: new Map(
      properties.rows.map((row) => [
        `${row.database_key}.${row.key}`,
        {
          id: row.id,
          databaseId: row.database_id,
          key: row.key,
          type: assertKnownValue(PROPERTY_TYPES, row.type, "property type"),
          personal: row.personal,
          definition: row.definition_id === null ? null : { id: row.definition_id, side: row.is_side_a ? "a" : "b" },
        },
      ]),
    ),
  };
}

export function requireDatabaseId(schema: SystemSchema, databaseKey: string): string {
  const id = schema.databases.get(databaseKey);
  if (id === undefined) throw new Error(`The tenant has no system database '${databaseKey}'`);
  return id;
}

/** The definition of a relation both kinds of tenant have. */
export function requireDefinition(schema: SystemSchema, property: string): { id: string; side: "a" | "b" } {
  const definition = schema.properties.get(property)?.definition;
  if (!definition) throw new Error(`The tenant has no relation '${property}'`);
  return definition;
}

/** Maps the id of every system database, property and definition of `source` to the one of the same key in `target`. */
export function mapSystemIds(source: SystemSchema, target: SystemSchema): Map<string, string> {
  const ids = new Map<string, string>();
  for (const [key, id] of source.databases) {
    const counterpart = target.databases.get(key);
    if (counterpart !== undefined) ids.set(id, counterpart);
  }
  for (const [key, property] of source.properties) {
    const counterpart = target.properties.get(key);
    if (!counterpart) continue;
    ids.set(property.id, counterpart.id);
    if (property.definition?.side === "a" && counterpart.definition?.side === "a") {
      ids.set(property.definition.id, counterpart.definition.id);
    }
  }
  return ids;
}
