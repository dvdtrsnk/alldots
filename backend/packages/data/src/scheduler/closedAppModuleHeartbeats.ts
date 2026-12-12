import { appModuleClosedSql, databaseClosedSql } from "../appModules/closedAppModuleDatabases.js";

/**
 * True for a heartbeat whose project owns a closed database (`databases.owner_project_item_id`): the system project of
 * a disabled app module, a satellite. `heartbeat` is the alias (or table name) of `project_heartbeats` in the
 * surrounding statement, written by this code, never a request value. The switches are read without a lock.
 */
export function closedProjectHeartbeatSql(heartbeat: string): string {
  return `EXISTS (
      SELECT 1 FROM databases closed_db
      WHERE closed_db.owner_project_item_id = ${heartbeat}.project_item_id AND ${appModuleClosedSql("closed_db", "")})`;
}

/**
 * The lower case id of the database the `onItemEvent` rule held by the jsonb expression `ruleSql` names, as text, or NULL
 * when the rule is none or of another kind. The id is compared in lower case: the rule schema accepts a `uuid` in either
 * case and stores it as written, while `uuid::text` is lower case. Casting the text to `uuid` instead would raise on a
 * malformed value wherever the planner evaluates it first. `ruleSql` is SQL written by this code, never a request value.
 */
export function onItemEventDatabaseIdSql(ruleSql: string): string {
  return `(CASE WHEN ${ruleSql} ->> 'kind' = 'onItemEvent' THEN lower(${ruleSql} ->> 'databaseId') END)`;
}

/**
 * A boolean SQL expression: true when the `onItemEvent` rule held by the jsonb expression `ruleSql` names a closed
 * database (`databaseClosedSql`: one a disabled app module owns, or an inline database that hangs under an item it
 * hides; a rule's `databaseId` names a database, not an owner; the id as `onItemEventDatabaseIdSql` reads it). The
 * switches are read without a lock. An approval request that would create or change a heartbeat is closed by the same
 * rule (`appModules/closedApprovalRequests.ts`).
 */
export function ruleNamesClosedDatabaseSql(ruleSql: string): string {
  return `EXISTS (
      SELECT 1 FROM databases closed_db
      WHERE closed_db.id::text = ${onItemEventDatabaseIdSql(ruleSql)} AND ${databaseClosedSql("closed_db", "")})`;
}

/**
 * True for a heartbeat of a disabled app module: its project owns a closed database (`closedProjectHeartbeatSql`), or
 * it is an `onItemEvent` heartbeat whose rule names one (`ruleNamesClosedDatabaseSql`), which a heartbeat of any other
 * project may be. This is what an agent may not see; the signed-in person's trigger leaves out only the first branch
 * (`ClosedHeartbeatReader`).
 */
export function closedAppModuleHeartbeatSql(heartbeat: string): string {
  return `(${closedProjectHeartbeatSql(heartbeat)}
    OR ${ruleNamesClosedDatabaseSql(`${heartbeat}.rule`)})`;
}

/**
 * Who asks for a heartbeat while an app module is disabled. An `agent` may not reach any heartbeat of the app module
 * (`closedAppModuleHeartbeatSql`). The signed-in `person` may not reach those of its system project only: an
 * `onItemEvent` heartbeat of another project that watches a closed database is still in the project's own list, so it
 * answers as before.
 */
export type ClosedHeartbeatReader = "agent" | "person";

export function hiddenFromReaderSql(reader: ClosedHeartbeatReader, heartbeat: string): string {
  return reader === "agent" ? closedAppModuleHeartbeatSql(heartbeat) : closedProjectHeartbeatSql(heartbeat);
}
