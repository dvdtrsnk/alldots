import type { PoolClient } from "pg";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import { appModuleClosedSql, sqlLiteral } from "./closedAppModuleDatabases.js";

// Some items of an open database exist only because of an item above them: a Pages subpage hangs under its host item
// (the `parentItemId` property), and an item of an inline database hangs under the item that owns the database
// (`databases.parent_item_id`). Such an item belongs to whatever its host belongs to, so a closed database closes it
// too. This is the walk `getItemPath` and `assertReaderItemPathAccess` make, in SQL.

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
 * A boolean SQL expression: true when a database *above* the item aliased `itemAlias` is closed (see
 * `appModuleClosedSql`), which makes the item closed although its own database is open. The item's own database is
 * not tested here. The walk goes up through trashed items like live ones, stops at an item with nothing above it, a
 * missing ancestor or a cycle, and reads the switches without a lock; a caller that decides a write takes them
 * `FOR SHARE` first (`listClosedAppModuleDatabaseIds`). `itemAlias` is a table alias written by the caller (`i`),
 * never a request value.
 */
export function itemUnderClosedDatabaseSql(itemAlias: string): string {
  return `EXISTS (
    WITH RECURSIVE walk(id, database_id, properties, depth, seen) AS (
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
    )
    SELECT 1 FROM walk
      JOIN databases walk_database ON walk_database.id = walk.database_id
     WHERE walk.depth > 0 AND ${appModuleClosedSql("walk_database", "")}
  )`;
}

interface ItemIdRow {
  id: string;
}

/**
 * The ids among `itemIds` of items that lie under a closed database (`itemUnderClosedDatabaseSql`); the caller adds
 * the test of the item's own database. Reads the switches without a lock.
 */
export async function listItemIdsUnderClosedDatabases(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0) return new Set();
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i WHERE i.id = ANY($1::uuid[]) AND ${itemUnderClosedDatabaseSql("i")}`,
    [itemIds],
  );
  return new Set(rows.map((row) => row.id));
}
