import type { Pool } from "pg";

/**
 * Every row of a tenant that a schema operation (a database, property, view or option write, or the item values an
 * option removal rewrites) could change, as the stored rows. Two reads of an unchanged tenant are equal.
 */
export interface SchemaState {
  databases: unknown[];
  properties: unknown[];
  views: unknown[];
  relationDefinitions: unknown[];
  items: unknown[];
}

interface StoredRow {
  row: unknown;
}

/** Read with the admin pool, so what a refused write left behind is seen whatever the row-level security says. */
export async function readSchemaState(adminPool: Pool, tenantId: string): Promise<SchemaState> {
  const rowsOf = async (sql: string): Promise<unknown[]> =>
    (await adminPool.query<StoredRow>(sql, [tenantId])).rows.map(({ row }) => row);
  return {
    databases: await rowsOf("SELECT to_jsonb(t) AS row FROM databases t WHERE t.tenant_id = $1 ORDER BY t.id"),
    properties: await rowsOf("SELECT to_jsonb(t) AS row FROM properties t WHERE t.tenant_id = $1 ORDER BY t.id"),
    views: await rowsOf("SELECT to_jsonb(t) AS row FROM views t WHERE t.tenant_id = $1 ORDER BY t.id"),
    relationDefinitions: await rowsOf(
      "SELECT to_jsonb(t) AS row FROM relation_definitions t WHERE t.tenant_id = $1 ORDER BY t.id",
    ),
    items: await rowsOf("SELECT to_jsonb(t) AS row FROM items t WHERE t.tenant_id = $1 ORDER BY t.id"),
  };
}
