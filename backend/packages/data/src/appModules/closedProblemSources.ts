import type { NotificationKind } from "../notifications/notificationKinds.js";
import { appModuleClosedSql, sqlLiteral } from "./closedAppModuleDatabases.js";
import { approvalRequestClosedSql } from "./closedApprovalRequests.js";
import { AUTOMATION_PROBLEM_KEY_PREFIX } from "../semp/sourceProblemKeys.js";
import { uuidOrNullSql } from "./closedItemPaths.js";

// A Semp problem and the notifications about it can name an item as their source: the Library metadata job and the
// transcription job write `item_automation` with the id of the item they ran on. When that item lies in a closed
// database, the person is not shown the problem or its notifications, whose texts and links name the item. The Library
// problem is keyed per database (`automation:<databaseId>`) and keeps the first failing item as its source, which may
// be purged while the problem stays, so the database named by the key closes it as well. A problem of another source
// table and a notification of another kind name no item of an app module's databases, so they are never closed here,
// except an `approval_pending` notification, whose text and push name what its approval request is about.

const ITEM_SOURCE_TABLE = "item_automation";
const PROBLEM_SOURCE_TABLE = "semp_problems";
const AUTOMATION_ERROR_KIND = "automation_error" satisfies NotificationKind;
const PROBLEM_KIND = "semp_problem" satisfies NotificationKind;
const APPROVAL_PENDING_KIND = "approval_pending" satisfies NotificationKind;
const APPROVAL_SOURCE_TABLE = "approval_requests";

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
 * A boolean SQL expression: true when the database with id `databaseIdSql` in the tenant `tenantIdSql` is closed. Both
 * arguments are SQL written by this code, never taken from a request. A database that does not exist is not closed.
 */
function databaseClosedSql(databaseIdSql: string, tenantIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM databases keyed_database
     WHERE keyed_database.id = ${databaseIdSql} AND keyed_database.tenant_id = ${tenantIdSql}
       AND ${appModuleClosedSql("keyed_database", "")})`;
}

/**
 * A boolean SQL expression: true when the `semp_problems` row aliased `problemAlias`, active or resolved, has an item
 * of a closed database as its source, or is the Library problem of a closed database (its key `automation:<id>` names
 * the database, so it stays closed after the first failing item it names was purged). `problemAlias` is a table alias
 * written by the caller (`p`), never taken from a request. Reads the switches without a lock, like the other listings.
 */
export function problemSourceClosedSql(problemAlias: string): string {
  const keyedDatabaseId = uuidOrNullSql(
    `substring(${problemAlias}.dedupe_key from ${AUTOMATION_PROBLEM_KEY_PREFIX.length + 1})`,
  );
  return `(${problemAlias}.source_table = ${sqlLiteral(ITEM_SOURCE_TABLE)}
    AND (${itemInClosedDatabaseSql(`${problemAlias}.source_id`, `${problemAlias}.tenant_id`)}
      OR (starts_with(${problemAlias}.dedupe_key, ${sqlLiteral(AUTOMATION_PROBLEM_KEY_PREFIX)})
        AND ${databaseClosedSql(keyedDatabaseId, `${problemAlias}.tenant_id`)})))`;
}

/**
 * A boolean SQL expression: true when the `notifications` row aliased `notificationAlias` is an `automation_error`
 * whose source is an item of a closed database, a `semp_problem` whose problem has such a source
 * (`problemSourceClosedSql`), or an `approval_pending` whose approval request names something a disabled app module
 * hides (`approvalRequestClosedSql`). Every other notification is never closed. `notificationAlias` is a table alias
 * written by the caller (`n`, or `notifications` itself), never taken from a request. `notifications.source_id` is
 * text, so it is read as a UUID only when it is one.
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
    WHEN ${notificationAlias}.kind = ${sqlLiteral(APPROVAL_PENDING_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(APPROVAL_SOURCE_TABLE)}
      THEN EXISTS (
        SELECT 1 FROM approval_requests source_request
         WHERE source_request.id = ${sourceId} AND source_request.tenant_id = ${notificationAlias}.tenant_id
           AND ${approvalRequestClosedSql("source_request")})
    ELSE false
  END)`;
}
