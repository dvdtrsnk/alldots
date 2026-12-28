import type { PoolClient } from "pg";
import type { GuidanceHeartbeatStore } from "@alldots/shared";
import { currentActingUserId } from "@alldots/shared";
import { getSystemTimezone } from "../systemSettings.js";
import { computeNextFireAt } from "../scheduler/nextFireAt.js";

export const AGENT_GUIDANCE_DRIFT_ACTION_ID = "core.agentGuidanceDrift";

const AGENT_GUIDANCE_DRIFT_HEARTBEAT_NAME = "Detect agent guidance drift";
const AGENT_GUIDANCE_DRIFT_RULE = { kind: "dailyTime", at: "04:30" } as const;

/**
 * The upsert is race-safe through the partial unique index `project_heartbeats_guidance_drift_unique`. It recomputes
 * `next_fire_at` from now, which is idempotent for the fixed `dailyTime` rule.
 */
export const guidanceDriftHeartbeatStore: GuidanceHeartbeatStore<PoolClient> = {
  async disableDriftHeartbeat(tx, projectItemId) {
    const result = await tx.query(
      `UPDATE project_heartbeats SET enabled = false
        WHERE project_item_id = $1 AND action_id = $2 AND enabled = true AND transferred_to IS NULL`,
      [projectItemId, AGENT_GUIDANCE_DRIFT_ACTION_ID],
    );
    if (result.rowCount === null || result.rowCount > 1) throw new Error("Unexpected guidance heartbeat update count");
  },
  async upsertDriftHeartbeat(tx, projectItemId) {
    const timezone = await getSystemTimezone(tx);
    const nextFireAt = computeNextFireAt(AGENT_GUIDANCE_DRIFT_RULE, timezone, new Date());

    await tx.query(
      `INSERT INTO project_heartbeats
         (project_item_id, name, rule, action_id, action_config, enabled, next_fire_at, updated_by)
       VALUES ($1, $2, $3::jsonb, $4, '{}'::jsonb, true, $5, $6)
       ON CONFLICT (tenant_id, project_item_id, action_id)
         WHERE action_id = 'core.agentGuidanceDrift' AND transferred_to IS NULL
       DO UPDATE SET
         name = EXCLUDED.name,
         rule = EXCLUDED.rule,
         action_config = EXCLUDED.action_config,
         enabled = true,
         next_fire_at = EXCLUDED.next_fire_at,
         updated_by = coalesce(EXCLUDED.updated_by, project_heartbeats.updated_by),
         review_required = false`,
      [
        projectItemId,
        AGENT_GUIDANCE_DRIFT_HEARTBEAT_NAME,
        JSON.stringify(AGENT_GUIDANCE_DRIFT_RULE),
        AGENT_GUIDANCE_DRIFT_ACTION_ID,
        nextFireAt,
        currentActingUserId(),
      ],
    );
  },
};
