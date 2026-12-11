import { appModuleClosedSql } from "./closedAppModuleDatabases.js";

// A heartbeat belongs to a disabled app module when its project is the system project that owns a closed database, or
// when its rule fires on the items of one. The scheduler leaves such a heartbeat out of every list and every fire; an
// approval request that would create or change one is closed the same way (`closedApprovalRequests.ts`).

/**
 * A boolean SQL expression: true when the `onItemEvent` rule held by the jsonb expression `ruleSql` names a closed
 * database. The rule's id is compared in lower case: the rule schema accepts a `uuid` in either case and stores it as
 * written, while `uuid::text` is lower case. Casting the text to `uuid` instead would raise on a malformed value
 * wherever the planner evaluates it first. `ruleSql` is SQL written by this code, never a request value. The switches
 * are read without a lock.
 */
export function ruleNamesClosedDatabaseSql(ruleSql: string): string {
  return `EXISTS (
      SELECT 1 FROM databases closed_db
      WHERE ${ruleSql} ->> 'kind' = 'onItemEvent' AND closed_db.id::text = lower(${ruleSql} ->> 'databaseId')
        AND ${appModuleClosedSql("closed_db", "")})`;
}

/**
 * True for a heartbeat of a disabled app module: its project owns a closed database
 * (`databases.owner_project_item_id`), or it is an `onItemEvent` heartbeat whose rule names one. `heartbeat` is the
 * alias (or table name) of `project_heartbeats` in the surrounding statement, written by this code, never a request
 * value. The switches are read without a lock.
 */
export function closedAppModuleHeartbeatSql(heartbeat: string): string {
  return `(EXISTS (
      SELECT 1 FROM databases closed_db
      WHERE closed_db.owner_project_item_id = ${heartbeat}.project_item_id AND ${appModuleClosedSql("closed_db", "")})
    OR ${ruleNamesClosedDatabaseSql(`${heartbeat}.rule`)})`;
}
