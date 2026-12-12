import type { NotificationKind } from "../notifications/notificationKinds.js";
import { closedAppModuleHeartbeatSql } from "../scheduler/closedAppModuleHeartbeats.js";
import {
  appModuleClosedSql,
  projectOwnsClosedDatabaseSql,
  sqlLiteral,
  uuidOrNullSql,
} from "./closedAppModuleDatabases.js";
import { approvalRequestClosedSql } from "./closedApprovalRequests.js";
import { AUTOMATION_PROBLEM_KEY_PREFIX } from "../semp/sourceProblemKeys.js";

// A Semp problem and the notifications about it can name what a disabled app module hides, and are left out while it is
// off; nothing is changed, so they show again once it is on.
//
// - An item: the Library metadata job and the transcription job write `item_automation` with the id of the item they ran
//   on. When that item lies in a closed database, the problem and its notifications, whose texts and links name the item,
//   are left out. The Library problem is keyed per database (`automation:<databaseId>`) and keeps the first failing item as
//   its source, which may be purged while the problem stays, so the database named by the key closes it as well.
// - A project: the system project that owns a closed database. A problem keeps the project it was raised for
//   (`project_item_id`: a failed run, a guidance drift finding) and is left out with it.
// - A heartbeat: one of the project, or an `onItemEvent` heartbeat whose rule names a closed database
//   (`closedAppModuleHeartbeatSql`). Its failed fire, its problem and the failed runs it started are left out.
// - A guidance drift finding of such a project, with its two notifications (found, resolved).
//
// A problem that names none of these and a notification of another kind name nothing of an app module's, so they are
// never closed here, except an `approval_pending` notification, whose text and push name what its approval request is
// about.

const ITEM_SOURCE_TABLE = "item_automation";
const PROBLEM_SOURCE_TABLE = "semp_problems";
const HEARTBEAT_SOURCE_TABLE = "project_heartbeats";
const RUN_SOURCE_TABLE = "agent_runs";
const FINDING_SOURCE_TABLE = "agent_guidance_drift_findings";
const AUTOMATION_ERROR_KIND = "automation_error" satisfies NotificationKind;
const PROBLEM_KIND = "semp_problem" satisfies NotificationKind;
const APPROVAL_PENDING_KIND = "approval_pending" satisfies NotificationKind;
const HEARTBEAT_ERROR_KIND = "heartbeat_error" satisfies NotificationKind;
const RUN_ERROR_KIND = "agent_run_error" satisfies NotificationKind;
const GUIDANCE_DRIFT_KINDS = [
  "agent_guidance_drift",
  "agent_guidance_drift_resolved",
] as const satisfies readonly NotificationKind[];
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
 * A boolean SQL expression: true when the heartbeat with id `heartbeatIdSql` in the tenant `tenantIdSql` belongs to a
 * disabled app module (`closedAppModuleHeartbeatSql`). Both arguments are SQL written by this code, never taken from a
 * request. A heartbeat that does not exist is not closed.
 */
function heartbeatClosedSql(heartbeatIdSql: string, tenantIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM project_heartbeats source_heartbeat
     WHERE source_heartbeat.id = ${heartbeatIdSql} AND source_heartbeat.tenant_id = ${tenantIdSql}
       AND ${closedAppModuleHeartbeatSql("source_heartbeat")})`;
}

/**
 * A boolean SQL expression: true when the agent run with id `runIdSql` in the tenant `tenantIdSql` ran in a project that
 * owns a closed database, or was started by a heartbeat a disabled app module owns. Both arguments are SQL written by
 * this code, never taken from a request. A run that does not exist is not closed.
 */
function agentRunClosedSql(runIdSql: string, tenantIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM agent_runs source_run
     WHERE source_run.id = ${runIdSql} AND source_run.tenant_id = ${tenantIdSql}
       AND (${projectOwnsClosedDatabaseSql("source_run.project_item_id")}
            OR ${heartbeatClosedSql("source_run.heartbeat_id", "source_run.tenant_id")}))`;
}

/**
 * A boolean SQL expression: true when the guidance drift finding with id `findingIdSql` in the tenant `tenantIdSql` is
 * about a project that owns a closed database. Both arguments are SQL written by this code, never taken from a request.
 * A finding that does not exist is not closed.
 */
function guidanceFindingClosedSql(findingIdSql: string, tenantIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM agent_guidance_drift_findings source_finding
     WHERE source_finding.id = ${findingIdSql} AND source_finding.tenant_id = ${tenantIdSql}
       AND ${projectOwnsClosedDatabaseSql("source_finding.project_item_id")})`;
}

/**
 * A boolean SQL expression: true when the `semp_problems` row aliased `problemAlias`, active or resolved, has an item
 * of a closed database as its source, or is the Library problem of a closed database (its key `automation:<id>` names
 * the database, so it stays closed after the first failing item it names was purged), or is the problem of a heartbeat
 * a disabled app module owns, or was raised for a project that owns a closed database (`project_item_id`: a failed run,
 * a guidance drift finding). `problemAlias` is a table alias written by the caller (`p`), never taken from a request.
 * Reads the switches without a lock, like the other listings.
 */
export function problemSourceClosedSql(problemAlias: string): string {
  const keyedDatabaseId = uuidOrNullSql(
    `substring(${problemAlias}.dedupe_key from ${AUTOMATION_PROBLEM_KEY_PREFIX.length + 1})`,
  );
  return `((${problemAlias}.source_table = ${sqlLiteral(ITEM_SOURCE_TABLE)}
      AND (${itemInClosedDatabaseSql(`${problemAlias}.source_id`, `${problemAlias}.tenant_id`)}
        OR (starts_with(${problemAlias}.dedupe_key, ${sqlLiteral(AUTOMATION_PROBLEM_KEY_PREFIX)})
          AND ${databaseClosedSql(keyedDatabaseId, `${problemAlias}.tenant_id`)})))
    OR (${problemAlias}.source_table = ${sqlLiteral(HEARTBEAT_SOURCE_TABLE)}
      AND ${heartbeatClosedSql(`${problemAlias}.source_id`, `${problemAlias}.tenant_id`)})
    OR ${projectOwnsClosedDatabaseSql(`${problemAlias}.project_item_id`)})`;
}

/**
 * A boolean SQL expression: true when the `notifications` row aliased `notificationAlias` is an `automation_error`
 * whose source is an item of a closed database, a `semp_problem` whose problem is closed (`problemSourceClosedSql`), a
 * `heartbeat_error` of a heartbeat a disabled app module owns, an `agent_run_error` of a run of such a heartbeat or of
 * a project that owns a closed database, an `agent_guidance_drift` or `agent_guidance_drift_resolved` about a finding of
 * such a project, or an `approval_pending` whose approval request names something a disabled app module hides
 * (`approvalRequestClosedSql`). Every other notification is never closed. `notificationAlias` is a table alias written by
 * the caller (`n`, or `notifications` itself), never taken from a request. `notifications.source_id` is text, so it is
 * read as a UUID only when it is one.
 */
export function notificationSourceClosedSql(notificationAlias: string): string {
  const sourceId = uuidOrNullSql(`${notificationAlias}.source_id`);
  const tenantId = `${notificationAlias}.tenant_id`;
  return `(CASE
    WHEN ${notificationAlias}.kind = ${sqlLiteral(AUTOMATION_ERROR_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(ITEM_SOURCE_TABLE)}
      THEN ${itemInClosedDatabaseSql(sourceId, tenantId)}
    WHEN ${notificationAlias}.kind = ${sqlLiteral(PROBLEM_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(PROBLEM_SOURCE_TABLE)}
      THEN EXISTS (
        SELECT 1 FROM semp_problems source_problem
         WHERE source_problem.id = ${sourceId} AND source_problem.tenant_id = ${tenantId}
           AND ${problemSourceClosedSql("source_problem")})
    WHEN ${notificationAlias}.kind = ${sqlLiteral(HEARTBEAT_ERROR_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(HEARTBEAT_SOURCE_TABLE)}
      THEN ${heartbeatClosedSql(sourceId, tenantId)}
    WHEN ${notificationAlias}.kind = ${sqlLiteral(RUN_ERROR_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(RUN_SOURCE_TABLE)}
      THEN ${agentRunClosedSql(sourceId, tenantId)}
    WHEN ${notificationAlias}.kind IN (${GUIDANCE_DRIFT_KINDS.map(sqlLiteral).join(", ")})
         AND ${notificationAlias}.source_table = ${sqlLiteral(FINDING_SOURCE_TABLE)}
      THEN ${guidanceFindingClosedSql(sourceId, tenantId)}
    WHEN ${notificationAlias}.kind = ${sqlLiteral(APPROVAL_PENDING_KIND)}
         AND ${notificationAlias}.source_table = ${sqlLiteral(APPROVAL_SOURCE_TABLE)}
      THEN EXISTS (
        SELECT 1 FROM approval_requests source_request
         WHERE source_request.id = ${sourceId} AND source_request.tenant_id = ${tenantId}
           AND ${approvalRequestClosedSql("source_request")})
    ELSE false
  END)`;
}
