// What the move of a project stops in the tenant the project leaves: working runs, approvals nobody can execute there
// any more, and the due times of heartbeats that did not start yet.
import type { PoolClient } from "pg";
import { finishAgentRun } from "../../agentRuns/agentRunsStore.js";
import { publishApprovalRequestChange } from "../../mcp/approvalRequestRealtime.js";
import { terminalizeApprovalRequestAsConflict } from "../../mcp/approvalRequestsStore.js";
import { resolveNotificationsBySource } from "../../notifications/notificationsStore.js";
import { requireAffectedRows } from "../../db/pool.js";
import { logger } from "../logger.js";

/** The runs a move stops: those of the named projects and those of the named heartbeats. */
export interface MovedRuns {
  projectItemIds: readonly string[];
  heartbeatIds: readonly string[];
}

const RUNS_SQL = `r.tenant_id = app_tenant_default()
  AND (r.project_item_id = ANY($1::uuid[]) OR r.heartbeat_id = ANY($2::uuid[]))`;

export async function listWorkingRuns(client: PoolClient, runs: MovedRuns): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT r.id FROM agent_runs r WHERE ${RUNS_SQL} AND r.status = 'running' ORDER BY r.id FOR UPDATE`,
    [runs.projectItemIds, runs.heartbeatIds],
  );
  return rows.map((row) => row.id);
}

export async function closeRuns(client: PoolClient, runIds: readonly string[]): Promise<void> {
  for (const runId of runIds) await finishAgentRun(client, runId, "error", "interrupted");
}

const PROJECT_MOVED = { reason: "projectMoved" };

/** A pending approval is rejected and an approved one that waits for its execution ends as a conflict. */
export async function closeApprovals(client: PoolClient, runs: MovedRuns): Promise<void> {
  const { rows } = await client.query<{ id: string; agent_run_id: string; status: string }>(
    `SELECT a.id, a.agent_run_id, a.status FROM approval_requests a
       JOIN agent_runs r ON r.tenant_id = a.tenant_id AND r.id = a.agent_run_id
      WHERE ${RUNS_SQL} AND (a.status = 'pending' OR a.execution_status = 'queued')
      ORDER BY a.id FOR UPDATE OF a`,
    [runs.projectItemIds, runs.heartbeatIds],
  );
  for (const approval of rows) {
    if (approval.status === "pending") {
      requireAffectedRows(
        await client.query(
          `UPDATE approval_requests SET status = 'rejected', decided_at = now(), execution_result_jsonb = $2::jsonb
          WHERE id = $1 AND status = 'pending'`,
          [approval.id, JSON.stringify({ error: { code: "version_conflict", details: PROJECT_MOVED } })],
        ),
        "closed approval",
      );
    } else {
      await terminalizeApprovalRequestAsConflict(client, approval.id, PROJECT_MOVED);
    }
    await resolveNotificationsBySource(client, { sourceTable: "approval_requests", sourceId: approval.id });
    await publishApprovalRequestChange(client, { id: approval.id, agentRunId: approval.agent_run_id });
  }
}

/**
 * Ends the occurrences of the heartbeats that are queued or running and returns, by heartbeat, when the earliest one
 * that started no run was due. Such an occurrence is deleted, so the same time can be due again; one with a run is
 * cancelled, so no attempt follows it.
 */
export async function takeDueTimes(client: PoolClient, heartbeatIds: readonly string[]): Promise<Map<string, string>> {
  const { rows, rowCount: freed } = await client.query<{ heartbeat_id: string; scheduled_for: Date }>(
    `DELETE FROM heartbeat_occurrences o
      WHERE o.tenant_id = app_tenant_default() AND o.heartbeat_id = ANY($1::uuid[])
        AND o.status IN ('queued', 'running')
        AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id = o.tenant_id AND r.heartbeat_occurrence_id = o.id)
      RETURNING o.heartbeat_id, o.scheduled_for`,
    [heartbeatIds],
  );
  const { rowCount: cancelled } = await client.query(
    `UPDATE heartbeat_occurrences SET status = 'cancelled'
      WHERE tenant_id = app_tenant_default() AND heartbeat_id = ANY($1::uuid[]) AND status IN ('queued', 'running')`,
    [heartbeatIds],
  );
  logger.info({ step: "occurrences", freed, cancelled }, "project_transfer_agent");
  const due = new Map<string, string>();
  for (const row of rows) {
    const at = row.scheduled_for.toISOString();
    const earlier = due.get(row.heartbeat_id);
    if (earlier === undefined || at < earlier) due.set(row.heartbeat_id, at);
  }
  return due;
}
