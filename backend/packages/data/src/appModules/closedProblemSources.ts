import type { NotificationKind } from "../notifications/notificationKinds.js";
import { appModuleClosedSql, sqlLiteral } from "./closedAppModuleDatabases.js";
import { uuidOrNullSql } from "./closedItemPaths.js";

// A Semp problem and the notifications about it can name an item as their source: the Library metadata job and the
// transcription job write `item_automation` with the id of the item they ran on. When that item lies in a closed
// database, the person is not shown the problem or its notifications, whose texts and links name the item. A problem
// of another source table and a notification of another kind name no item of an app module's databases, so they are
// never closed here.

const ITEM_SOURCE_TABLE = "item_automation";
const PROBLEM_SOURCE_TABLE = "semp_problems";
const AUTOMATION_ERROR_KIND = "automation_error" satisfies NotificationKind;
const PROBLEM_KIND = "semp_problem" satisfies NotificationKind;

/**
 * A boolean SQL expression: true when the item with id `itemIdSql` in the tenant `tenantIdSql` lies in a closed
 * database. Both arguments are SQL written by this code, never taken from a request. An item that does not exist is
 * not in a closed database.
 */
function itemInClosedDatabaseSql(itemIdSql: string, tenantIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM items source_item
      JOIN databases source_database
        ON source_database.id = source_item.database_id AND source_database.tenant_id = source_item.tenant_id
     WHERE source_item.id = ${itemIdSql} AND source_item.tenant_id = ${tenantIdSql}
       AND ${appModuleClosedSql("source_database", "")})`;
}

/**
 * A boolean SQL expression: true when the `semp_problems` row aliased `problemAlias` has an item of a closed database
 * as its source. Reads the switches without a lock, like the other listings.
 */
export function problemSourceClosedSql(problemAlias: string): string {
  return `(${problemAlias}.source_table = ${sqlLiteral(ITEM_SOURCE_TABLE)}
    AND ${itemInClosedDatabaseSql(`${problemAlias}.source_id`, `${problemAlias}.tenant_id`)})`;
}

/**
 * A boolean SQL expression: true when the `notifications` row aliased `notificationAlias` is an `automation_error`
 * whose source is an item of a closed database, or a `semp_problem` whose problem has such a source
 * (`problemSourceClosedSql`). Every other notification is never closed. `notifications.source_id` is text, so it is
 * read as a UUID only when it is one.
 */
export function notificationSourceClosedSql(notificationAlias: string): string {
  const sourceId = uuidOrNullSql(`${notificationAlias}.source_id`);
  return `(CASE
    WHEN ${notificationAlias}.kind = ${sqlLiteral(AUTOMATION_ERROR_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(ITEM_SOURCE_TABLE)}
      THEN ${itemInClosedDatabaseSql(sourceId, `${notificationAlias}.tenant_id`)}
    WHEN ${notificationAlias}.kind = ${sqlLiteral(PROBLEM_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(PROBLEM_SOURCE_TABLE)}
      THEN EXISTS (
        SELECT 1 FROM semp_problems source_problem
         WHERE source_problem.id = ${sourceId} AND source_problem.tenant_id = ${notificationAlias}.tenant_id
           AND ${problemSourceClosedSql("source_problem")})
    ELSE false
  END)`;
}
