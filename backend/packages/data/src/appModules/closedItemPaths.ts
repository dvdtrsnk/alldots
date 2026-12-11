import type { PoolClient } from "pg";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { appModuleClosedSql, appModuleSatelliteHiddenSql, sqlLiteral } from "./closedAppModuleDatabases.js";

// Some items of an open database exist only because of an item above them: a Pages subpage hangs under its host item
// (the `parentItemId` property), and an item of an inline database hangs under the item that owns the database
// (`databases.parent_item_id`). Such an item belongs to whatever its host belongs to, so a closed database closes it
// too, and so does a satellite of a disabled app module, as the page operations refuse "the pages below" a satellite.
// This is the walk `getItemPath` and `assertReaderItemPathAccess` make, in SQL.

/** The longest chain of pages and inline databases the walk follows; a longer one is cut there. */
const MAX_ITEM_PATH_LENGTH = 1000;

/**
 * The UUID the text `expression` holds, or NULL when it is NULL or not a UUID (never fails the cast). `expression`
 * is SQL written by this code, never taken from a request.
 */
export function uuidOrNullSql(expression: string): string {
  return `CASE WHEN ${expression} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${expression}::uuid END`;
}

/**
 * The item id a `parentItemId` property names, or NULL when absent or not a UUID (never fails the cast). `expression`
 * is SQL written by this code, never taken from a request.
 */
export function parentItemIdSql(expression: string): string {
  return uuidOrNullSql(`(${expression} ->> 'parentItemId')`);
}

/**
 * The `WITH RECURSIVE walk(id, database_id, properties, depth, seen)` clause that lists the item aliased `itemAlias`
 * at depth 0 and every item above it, one row each: the host of a Pages subpage, the item that owns the inline
 * database an item lies in, and so on up. The walk goes up through trashed items like live ones and stops at an item
 * with nothing above it, a missing ancestor or a cycle. `itemAlias` is a table alias written by the caller (`i`),
 * never a request value.
 */
function itemAncestorWalkSql(itemAlias: string): string {
  return `WITH RECURSIVE walk(id, database_id, properties, depth, seen) AS (
      SELECT ${itemAlias}.id, ${itemAlias}.database_id, ${itemAlias}.properties, 0, ARRAY[${itemAlias}.id]
      UNION ALL
      SELECT above.id, above.database_id, above.properties, walked.depth + 1, walked.seen || above.id
        FROM walk walked
        JOIN databases walked_database ON walked_database.id = walked.database_id
        JOIN items above ON above.id = CASE
               WHEN walked_database.system AND walked_database.owner_module_id = ${sqlLiteral(PAGES_MODULE_ID)}
               THEN ${parentItemIdSql("walked.properties")}
               ELSE walked_database.parent_item_id
             END
       WHERE walked.depth < ${MAX_ITEM_PATH_LENGTH} AND above.id <> ALL(walked.seen)
    )`;
}

/**
 * A boolean SQL expression: true when a database *above* the item aliased `itemAlias` is closed (see
 * `appModuleClosedSql`), which makes the item closed although its own database is open. The item's own database is
 * not tested here. The walk goes up through trashed items like live ones, stops at an item with nothing above it, a
 * missing ancestor or a cycle, and reads the switches without a lock; a caller that decides a write takes them
 * `FOR SHARE` first (`listClosedAppModuleDatabaseIds`). `itemAlias` is a table alias written by the caller (`i`),
 * never a request value.
 */
export function itemUnderClosedDatabaseSql(itemAlias: string): string {
  return `EXISTS (
    ${itemAncestorWalkSql(itemAlias)}
    SELECT 1 FROM walk
      JOIN databases walk_database ON walk_database.id = walk.database_id
     WHERE walk.depth > 0 AND ${appModuleClosedSql("walk_database", "")}
  )`;
}

/**
 * A boolean SQL expression: true when an item *above* the item aliased `itemAlias` is a satellite of a disabled app
 * module (`appModuleSatelliteHiddenSql`), which hides the item with it although neither its own database nor a
 * database above it is closed: a Pages subpage hosted by the system project of a closed database or by a Files item
 * linked only to a closed one, however deep, and an item of an inline database that such an item owns. The item itself
 * is not tested here. The walk and the reading of the switches are those of `itemUnderClosedDatabaseSql`. Binds the
 * satellite rule's own value into `params`, which already holds every earlier one. `itemAlias` is a table alias written
 * by the caller (`i`), never a request value.
 */
export function itemUnderAppModuleSatelliteSql(params: unknown[], itemAlias: string): string {
  const satellite = appModuleSatelliteHiddenSql(params, { itemId: "walk.id", databaseId: "walk.database_id" });
  return `EXISTS (
    ${itemAncestorWalkSql(itemAlias)}
    SELECT 1 FROM walk WHERE walk.depth > 0 AND ${satellite}
  )`;
}

/**
 * A boolean SQL expression: true when the item aliased `itemAlias` is in the scope of the closed databases: it lies in
 * one (`inClosedDatabaseSql` says so, as a condition on the item), lies under one (`itemUnderClosedDatabaseSql`), is a
 * satellite of a disabled app module (`appModuleSatelliteHiddenSql`) or lies under a satellite
 * (`itemUnderAppModuleSatelliteSql`). The one place that says which items a disabled app module hides, for the callers
 * that have to decide it in SQL next to another condition. Binds the satellite rule's own values into `params`, which
 * already holds every earlier one. `itemAlias` and `inClosedDatabaseSql` are SQL written by the caller, never a request
 * value.
 */
export function itemInClosedScopeWithSql(params: unknown[], itemAlias: string, inClosedDatabaseSql: string): string {
  const satellite = appModuleSatelliteHiddenSql(params, {
    itemId: `${itemAlias}.id`,
    databaseId: `${itemAlias}.database_id`,
  });
  const underSatellite = itemUnderAppModuleSatelliteSql(params, itemAlias);
  return `(${inClosedDatabaseSql} OR ${itemUnderClosedDatabaseSql(itemAlias)} OR ${satellite} OR ${underSatellite})`;
}

/**
 * `itemInClosedScopeWithSql` for a caller that holds the closed databases as a bound `uuid[]`:
 * `closedDatabaseIdsParam` is the number of the bind parameter that holds their ids.
 */
export function itemInClosedScopeSql(params: unknown[], itemAlias: string, closedDatabaseIdsParam: number): string {
  return itemInClosedScopeWithSql(
    params,
    itemAlias,
    `${itemAlias}.database_id = ANY($${closedDatabaseIdsParam}::uuid[])`,
  );
}

/**
 * A boolean SQL expression: true when the database aliased `databaseAlias` is an inline database that hangs under an
 * item a disabled app module hides: its owner item (`databases.parent_item_id`) lies in a closed database, under one,
 * is a satellite, or lies under a satellite. Such a database belongs to its owner item as the items of an inline
 * database do (`itemUnderClosedDatabaseSql`), trashed or live, archived or not. A database without an owner item is
 * not tested. Reads the switches without a lock; a caller that decides a write takes them `FOR SHARE` first. Binds the
 * satellite rule's own value into `params`, which already holds every earlier one. `databaseAlias` is a table alias
 * written by the caller, never a request value.
 */
export function databaseUnderClosedHostSql(params: unknown[], databaseAlias: string): string {
  const satellite = appModuleSatelliteHiddenSql(params, { itemId: "host.id", databaseId: "host.database_id" });
  const underSatellite = itemUnderAppModuleSatelliteSql(params, "host");
  return `EXISTS (
    SELECT 1 FROM items host JOIN databases host_database ON host_database.id = host.database_id
     WHERE host.id = ${databaseAlias}.parent_item_id
       AND (${appModuleClosedSql("host_database", "")} OR ${itemUnderClosedDatabaseSql("host")} OR ${satellite}
            OR ${underSatellite})
  )`;
}

interface ItemIdRow {
  id: string;
}

/**
 * The ids among `itemIds` of the items in the scope of the closed databases `closedDatabaseIds`, in lower case: an
 * item of one, an item under one (`itemUnderClosedDatabaseSql`), a satellite of a disabled app module
 * (`appModuleSatelliteHiddenSql`) and an item under a satellite (`itemUnderAppModuleSatelliteSql`). An id that names no
 * item of the tenant is not among them. The caller reads the closed databases, with the lock it needs.
 */
export async function listItemIdsInClosedScope(
  client: PoolClient,
  itemIds: readonly string[],
  closedDatabaseIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0 || closedDatabaseIds.size === 0) return new Set();
  const params: unknown[] = [itemIds, [...closedDatabaseIds]];
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i
      WHERE i.id = ANY($1::uuid[]) AND ${itemInClosedScopeSql(params, "i", 2)}`,
    params,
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
  const params: unknown[] = [databaseIds];
  const { rows } = await client.query<ItemIdRow>(
    `SELECT d.id FROM databases d WHERE d.id = ANY($1::uuid[]) AND ${databaseUnderClosedHostSql(params, "d")}`,
    params,
  );
  return new Set(rows.map((row) => row.id));
}
