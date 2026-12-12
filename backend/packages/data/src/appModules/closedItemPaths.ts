import type { PoolClient } from "pg";
import {
  databaseUnderClosedHostSql,
  itemUnderAppModuleSatelliteSql,
  itemUnderClosedDatabaseSql,
  satelliteOfClosedDatabaseSql,
} from "./closedAppModuleDatabases.js";

/**
 * A boolean SQL expression: true when the item aliased `itemAlias` is in the scope of the closed databases: it lies in
 * one (`inClosedDatabaseSql` says so, as a condition on the item), lies under one (`itemUnderClosedDatabaseSql`), is a
 * satellite of a disabled app module (`satelliteOfClosedDatabaseSql`) or lies under a satellite
 * (`itemUnderAppModuleSatelliteSql`). The one place that says which items a disabled app module hides, for the callers
 * that have to decide it in SQL next to another condition. It binds no parameter, so it is spliced into a statement
 * whatever its parameters are. `itemAlias` and `inClosedDatabaseSql` are SQL written by the caller, never a request
 * value.
 */
export function itemInClosedScopeWithSql(itemAlias: string, inClosedDatabaseSql: string): string {
  const satellite = satelliteOfClosedDatabaseSql({ itemId: `${itemAlias}.id`, databaseId: `${itemAlias}.database_id` });
  return `(${inClosedDatabaseSql} OR ${itemUnderClosedDatabaseSql(itemAlias)} OR ${satellite}
    OR ${itemUnderAppModuleSatelliteSql(itemAlias)})`;
}

/**
 * `itemInClosedScopeWithSql` for a caller that holds the closed databases as a bound `uuid[]`:
 * `closedDatabaseIdsParam` is the number of the bind parameter that holds their ids.
 */
export function itemInClosedScopeSql(itemAlias: string, closedDatabaseIdsParam: number): string {
  return itemInClosedScopeWithSql(itemAlias, `${itemAlias}.database_id = ANY($${closedDatabaseIdsParam}::uuid[])`);
}

interface ItemIdRow {
  id: string;
}

/**
 * The ids among `itemIds` of the items in the scope of the closed databases `closedDatabaseIds`, in lower case: an
 * item of one, an item under one (`itemUnderClosedDatabaseSql`), a satellite of a disabled app module
 * (`satelliteOfClosedDatabaseSql`) and an item under a satellite (`itemUnderAppModuleSatelliteSql`). An id that names no
 * item of the tenant is not among them. The caller reads the closed databases, with the lock it needs.
 */
export async function listItemIdsInClosedScope(
  client: PoolClient,
  itemIds: readonly string[],
  closedDatabaseIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0 || closedDatabaseIds.size === 0) return new Set();
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i
      WHERE i.id = ANY($1::uuid[]) AND ${itemInClosedScopeSql("i", 2)}`,
    [itemIds, [...closedDatabaseIds]],
  );
  return new Set(rows.map((row) => row.id));
}

/**
 * The ids among `databaseIds` of the inline databases that hang under an item a disabled app module hides
 * (`databaseUnderClosedHostSql`), in lower case. An id that names no database of the tenant is not among them. The
 * caller adds the test of the database's own app module, and reads the switches with the lock it needs.
 */
export async function listDatabaseIdsUnderClosedHosts(
  client: PoolClient,
  databaseIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (databaseIds.length === 0) return new Set();
  const { rows } = await client.query<ItemIdRow>(
    `SELECT d.id FROM databases d WHERE d.id = ANY($1::uuid[]) AND ${databaseUnderClosedHostSql("d")}`,
    [databaseIds],
  );
  return new Set(rows.map((row) => row.id));
}
