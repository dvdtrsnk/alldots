// The part `agent` on the way back. Nothing another person wrote or changed last runs before the owner confirmed it: such
// instructions are only proposed, such a heartbeat comes back switched off and marked for review, and no grant of a tool
// returns to a project where either waits.
import { getAgentRunReplyOutcome } from "../../agentRuns/agentRunDetail.js";
import { deriveRunDisplayStatus } from "../../agentRuns/agentRunDisplayStatus.js";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  AGENT_GUIDANCE_DRIFT_ACTION_ID,
  guidanceDriftHeartbeatStore,
} from "../../guidanceDrift/guidanceDriftHeartbeatStore.js";
import { projectAgentGuidanceVersionStore } from "../../projectAgentGuidanceVersionStore.js";
import type { CarriedOutcome } from "../../scheduler/carriedOutcomes.js";
import { listLastFinishedOccurrenceRuns } from "../../scheduler/schedulerStore.js";
import { getAgentRun } from "../../agentRuns/agentRunsStore.js";
import { closeSpaceHandoff, deleteStartingSpaceHandoff } from "../../semp/sempSpaceHandoffsStore.js";
import type { ReadParked } from "../parkedRowsStore.js";
import type { Unrestored } from "../restoreParked.js";
import { isAsMade, mapIds } from "./agent.js";
import { insertHeartbeats, lockHeartbeats, type MovedHeartbeat } from "./agentHeartbeats.js";
import {
  bringNotifications,
  deleteSpaceNotifications,
  readSpaceNotifications,
  resolveDriftNotifications,
} from "./agentNotifications.js";
import { closeApprovals, closeRuns, listWorkingRuns, takeDueTimes } from "./agentStops.js";
import { requireAffectedRows } from "../../db/pool.js";
import { logger } from "../logger.js";

interface SpaceGuidance {
  project_item_id: string;
  markdown: string;
  updated_at: Date;
  updated_by: string | null;
  saver: string | null;
}

/** What the space holds of the agents of its projects. */
export interface SpaceAgent {
  guidance: readonly SpaceGuidance[];
  /** The projects whose instructions the owner emptied last. */
  clearedByOwner: ReadonlySet<string>;
  /** Each with its due time and, as `carried_outcome`, how its last run in the space ended. */
  heartbeats: readonly (MovedHeartbeat & { carried_outcome: CarriedOutcome | null })[];
  handoffRuns: readonly { handoff_id: string; id: string; status: string }[];
  notifications: readonly string[];
}

/**
 * Stops what runs in the space in scope and reads what comes back. The rows stay and are purged with the space; with
 * `ofSet` the space goes on, so what names a leaving project there is switched off or deleted, and only the chats that
 * handed work to a run of one of them are answered.
 */
export async function takeSpaceAgent(
  client: PoolClient,
  ownerUserId: string,
  itemIds: readonly string[],
  ofSet: boolean,
): Promise<SpaceAgent> {
  const heartbeats = await lockHeartbeats(client, itemIds);
  const heartbeatIds = heartbeats.map((heartbeat) => heartbeat.id);
  const runs = { projectItemIds: itemIds, heartbeatIds };
  await closeRuns(client, await listWorkingRuns(client, runs));
  await closeApprovals(client, runs);
  const due = await takeDueTimes(client, heartbeatIds);
  const outcomes = await readLastOutcomes(client, heartbeatIds);
  const guidance = await client.query<SpaceGuidance>(
    `SELECT g.project_item_id, g.markdown, g.updated_at, g.updated_by,
            coalesce(nullif(u.display_name, ''), u.email) AS saver
       FROM project_agent_guidance g LEFT JOIN users u ON u.id = g.updated_by
      WHERE g.tenant_id = app_tenant_default() AND g.project_item_id = ANY($1::uuid[])
      ORDER BY g.project_item_id`,
    [itemIds],
  );
  const cleared = await client.query<{ project_item_id: string }>(
    `SELECT project_item_id FROM project_agent_guidance_versions
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[]) AND cleared_by = $2`,
    [itemIds, ownerUserId],
  );
  const handoffRuns = await client.query<{ handoff_id: string; id: string; status: string }>(
    `SELECT handoff_id, id, status FROM agent_runs
      WHERE tenant_id = app_tenant_default() AND handoff_id IS NOT NULL
        AND (NOT $1::boolean OR project_item_id = ANY($2::uuid[]))`,
    [ofSet, itemIds],
  );
  const notifications = await readSpaceNotifications(client, ownerUserId, itemIds);
  if (ofSet) {
    await dropAgentOfLeavingProjects(client, itemIds);
    await deleteSpaceNotifications(client, ownerUserId, itemIds);
  }
  return {
    guidance: guidance.rows,
    clearedByOwner: new Set(cleared.rows.map((row) => row.project_item_id)),
    heartbeats: heartbeats.map((heartbeat) => ({
      ...heartbeat,
      next_fire_at: due.get(heartbeat.id) ?? heartbeat.next_fire_at,
      carried_outcome: outcomes.get(heartbeat.id) ?? null,
    })),
    handoffRuns: handoffRuns.rows,
    notifications,
  };
}

/**
 * A heartbeat stays for the runs that name it, but nothing of a project that left fires or waits there. It is marked as
 * gone elsewhere, so a later move of the project does not take it again.
 */
async function dropAgentOfLeavingProjects(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  const heartbeats = await client.query(
    `UPDATE project_heartbeats
        SET enabled = false, next_fire_at = NULL, transferred_to = coalesce(transferred_to, gen_random_uuid())
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
    [itemIds],
  );
  const dropped = [heartbeats.rowCount];
  for (const table of ["project_agent_guidance", "project_agent_guidance_versions", "project_mcp_grants"]) {
    // The names of this list are what is interpolated.
    const result = await client.query(
      `DELETE FROM ${table} WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
      [itemIds],
    );
    dropped.push(result.rowCount);
  }
  logger.info({ step: "agentOfLeavingProjects", dropped }, "project_transfer_agent");
}

async function readLastOutcomes(
  client: PoolClient,
  heartbeatIds: readonly string[],
): Promise<Map<string, CarriedOutcome>> {
  const outcomes = new Map<string, CarriedOutcome>();
  for (const last of await listLastFinishedOccurrenceRuns(client, heartbeatIds)) {
    const run = await getAgentRun(client, last.runId);
    if (!run) throw new Error("The run of the latest occurrence of a heartbeat is missing");
    const replyOutcome = run.status === "done" ? await getAgentRunReplyOutcome(client, run) : null;
    outcomes.set(last.heartbeatId, {
      at: last.scheduledFor,
      status:
        deriveRunDisplayStatus({ status: run.status, replyOutcome: replyOutcome?.outcome ?? null }, { pending: 0 }) ===
        "error"
          ? "failed"
          : "ok",
      errorCode: run.errorCode,
    });
  }
  return outcomes;
}

export interface ReturnedAgent {
  spaceTenantId: string;
  ownerUserId: string;
  trashAfter: boolean;
  /** The items that arrived, among them the projects. */
  itemIds: readonly string[];
  /** From the ids of the space to the owner's. */
  systemIds: ReadonlyMap<string, string>;
  /** Whether the space goes on, so that only the chats of the taken runs are answered. */
  spaceLives: boolean;
}

export async function bringAgent(
  client: PoolClient,
  agent: SpaceAgent,
  returned: ReturnedAgent,
  unrestored: Unrestored,
  read: ReadParked,
): Promise<void> {
  await bringGuidance(client, agent, returned, read);
  await bringHeartbeats(client, agent, returned, read);
  await settleDriftHeartbeats(client, returned.itemIds);
  await bringGrants(client, returned, unrestored, read);
  if (returned.trashAfter) {
    const { rowCount: switchedOff } = await client.query(
      `UPDATE project_heartbeats SET enabled = false, next_fire_at = NULL
        WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
      [returned.itemIds],
    );
    logger.info({ step: "trashedHeartbeats", switchedOff }, "project_transfer_agent");
  }
  await finishHandoffs(client, returned, agent.handoffRuns);
  await resolveDriftNotifications(client, returned.itemIds);
  await bringNotifications(
    client,
    returned.spaceTenantId,
    agent.notifications,
    returned.spaceLives ? returned.itemIds : null,
  );
}

/**
 * The space's text is active when the owner saved it last or it is what the project had when it was shared; otherwise
 * that older text is active, or none, and the space's is proposed. Instructions the owner emptied stay empty.
 */
async function bringGuidance(
  client: PoolClient,
  agent: SpaceAgent,
  { ownerUserId, itemIds }: ReturnedAgent,
  read: ReadParked,
): Promise<void> {
  const parked = new Map((await read("project_agent_guidance")).map((row) => [row.project_item_id, row]));
  const current = new Map(agent.guidance.map((row) => [row.project_item_id, row]));
  const arrived = new Set(itemIds);
  for (const projectItemId of [...new Set([...parked.keys(), ...current.keys()])].sort()) {
    if (!arrived.has(projectItemId)) continue;
    const before = parked.get(projectItemId);
    const space = current.get(projectItemId);
    const trusted = space && (space.updated_by === ownerUserId || space.markdown === (before?.markdown ?? ""));
    const emptied = !space && agent.clearedByOwner.has(projectItemId);
    const markdown = trusted ? space.markdown : emptied ? "" : (before?.markdown ?? "");
    const proposal =
      space && !trusted
        ? { markdown: space.markdown, byName: space.saver }
        : before?.proposed_markdown != null
          ? { markdown: before.proposed_markdown, byName: before.proposed_by_name }
          : null;
    if (markdown === "" && proposal === null) continue;
    await projectAgentGuidanceVersionStore.lock(client, projectItemId);
    const version = await projectAgentGuidanceVersionStore.next(client, projectItemId, space?.updated_at ?? null);
    await client.query(
      `INSERT INTO project_agent_guidance
         (project_item_id, owner_user_id, markdown, updated_at, updated_by,
          proposed_markdown, proposed_version, proposed_by_name)
       VALUES ($1, $2, $3, $4, $2, $5, $6, $7)`,
      [
        projectItemId,
        ownerUserId,
        markdown,
        version,
        proposal?.markdown ?? null,
        proposal ? version : null,
        proposal?.byName ?? null,
      ],
    );
  }
}

/**
 * A heartbeat with an original updates it: as the move made it, the original runs as before; changed by the owner last,
 * it takes the space's values; otherwise it takes them switched off and marked for review. A heartbeat made in the space
 * is inserted under the same rule. An original whose copy the space no longer has waits for review too.
 */
async function bringHeartbeats(
  client: PoolClient,
  agent: SpaceAgent,
  returned: ReturnedAgent,
  read: ReadParked,
): Promise<void> {
  const parked = new Map((await read("project_heartbeats")).map((row) => [row.id, row]));
  const { rows } = await client.query<{ id: string; transferred_to: string }>(
    `SELECT id, transferred_to FROM project_heartbeats
      WHERE tenant_id = app_tenant_default() AND transferred_to = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [[...parked.keys()]],
  );
  const originals = new Map(rows.map((row) => [row.transferred_to, row.id]));
  const arrived = new Set(returned.itemIds);
  const added: MovedHeartbeat[] = [];
  for (const heartbeat of agent.heartbeats) {
    if (heartbeat.action_id === AGENT_GUIDANCE_DRIFT_ACTION_ID || !arrived.has(heartbeat.project_item_id)) continue;
    const before = parked.get(heartbeat.id);
    const originalId = originals.get(heartbeat.id);
    if (before && originalId !== undefined && isAsMade(heartbeat, before.made)) {
      requireAffectedRows(
        await client.query(
          `UPDATE project_heartbeats
            SET transferred_to = NULL, enabled = $2, next_fire_at = $3, last_fired_at = coalesce($4, last_fired_at),
                carried_outcome = coalesce($5::jsonb, carried_outcome)
          WHERE tenant_id = app_tenant_default() AND id = $1`,
          [
            originalId,
            before.enabled,
            before.enabled ? heartbeat.next_fire_at : null,
            heartbeat.last_fired_at,
            heartbeat.carried_outcome,
          ],
        ),
        "returned heartbeat as made",
      );
      continue;
    }
    const confirmed = heartbeat.updated_by === returned.ownerUserId;
    const reviewRequired = confirmed ? heartbeat.review_required : true;
    const enabled = confirmed && heartbeat.enabled && !reviewRequired;
    const values = {
      ...heartbeat,
      rule: mapIds(heartbeat.rule, returned.systemIds),
      action_config: mapIds(heartbeat.action_config, returned.systemIds),
      enabled,
      review_required: reviewRequired,
      next_fire_at: enabled ? heartbeat.next_fire_at : null,
    };
    if (originalId === undefined) {
      added.push({ ...values, id: randomUUID(), transferred_to: null });
      continue;
    }
    requireAffectedRows(
      await client.query(
        `UPDATE project_heartbeats
          SET transferred_to = NULL, name = $2, rule = $3::jsonb, action_config = $4::jsonb, enabled = $5,
              review_required = $6, next_fire_at = $7, updated_by = $8,
              last_fired_at = coalesce($9, last_fired_at), carried_outcome = coalesce($10::jsonb, carried_outcome)
        WHERE tenant_id = app_tenant_default() AND id = $1`,
        [
          originalId,
          values.name,
          values.rule,
          values.action_config,
          values.enabled,
          values.review_required,
          values.next_fire_at,
          values.updated_by,
          values.last_fired_at,
          values.carried_outcome,
        ],
      ),
      "returned changed heartbeat",
    );
  }
  await insertHeartbeats(client, added);
  const { rowCount: unmatched } = await client.query(
    `UPDATE project_heartbeats
        SET transferred_to = NULL, enabled = false, next_fire_at = NULL,
            review_required = action_id <> $2
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[]) AND transferred_to IS NOT NULL`,
    [returned.itemIds, AGENT_GUIDANCE_DRIFT_ACTION_ID],
  );
  logger.info({ step: "originalsWithoutCopy", unmatched }, "project_transfer_agent");
}

/** The drift heartbeat follows the active instructions of its project. */
async function settleDriftHeartbeats(client: PoolClient, itemIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ project_item_id: string }>(
    `SELECT project_item_id FROM project_agent_guidance
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[]) AND markdown <> ''`,
    [itemIds],
  );
  for (const row of rows) await guidanceDriftHeartbeatStore.upsertDriftHeartbeat(client, row.project_item_id);
}

/** A parked grant returns where its tool and server still exist and nothing of its project waits for the owner. */
async function bringGrants(
  client: PoolClient,
  { itemIds }: ReturnedAgent,
  unrestored: Unrestored,
  read: ReadParked,
): Promise<void> {
  const waiting = await client.query<{ project_item_id: string }>(
    `SELECT project_item_id FROM project_agent_guidance
      WHERE tenant_id = app_tenant_default() AND proposed_markdown IS NOT NULL
      UNION
     SELECT project_item_id FROM project_heartbeats
      WHERE tenant_id = app_tenant_default() AND review_required`,
  );
  const blocked = new Set(waiting.rows.map((row) => row.project_item_id));
  const arrived = new Set(itemIds);
  for (const grant of await read("project_mcp_grants")) {
    const restored =
      arrived.has(grant.project_item_id) &&
      !blocked.has(grant.project_item_id) &&
      (
        await client.query(
          `INSERT INTO project_mcp_grants (project_item_id, mcp_tool_registration_id, granted, created_at)
           SELECT $1, tool.id, $3, $4 FROM mcp_tool_registrations tool
             JOIN items server ON server.tenant_id = tool.tenant_id AND server.id = tool.mcp_server_item_id
            WHERE tool.tenant_id = app_tenant_default() AND tool.id = $2 AND server.deleted_at IS NULL
           ON CONFLICT (tenant_id, project_item_id, mcp_tool_registration_id) DO NOTHING`,
          [grant.project_item_id, grant.mcp_tool_registration_id, grant.granted, grant.created_at],
        )
      ).rowCount === 1;
    if (!restored) unrestored.add("project_mcp_grants");
  }
}

/** A chat that handed work to the space is not left waiting for a report from it. */
export async function finishHandoffs(
  client: PoolClient,
  { spaceTenantId, spaceLives }: Pick<ReturnedAgent, "spaceTenantId" | "spaceLives">,
  runs: SpaceAgent["handoffRuns"],
): Promise<void> {
  const { rows } = await client.query<{ id: string; agent_run_id: string | null }>(
    `SELECT id, agent_run_id FROM semp_space_handoffs
      WHERE tenant_id = app_tenant_default() AND space_tenant_id = $1 AND state IN ('starting', 'running')
        AND (NOT $2::boolean OR id = ANY($3::uuid[]))
      ORDER BY id FOR UPDATE`,
    [spaceTenantId, spaceLives, runs.map((run) => run.handoff_id)],
  );
  for (const handoff of rows) {
    const run = runs.find((candidate) => candidate.handoff_id === handoff.id);
    const agentRunId = run?.id ?? handoff.agent_run_id;
    if (agentRunId === null) await deleteStartingSpaceHandoff(client, handoff.id);
    else {
      const state = run?.status === "done" ? "done" : "error";
      await closeSpaceHandoff(client, { handoffId: handoff.id, agentRunId, state });
    }
  }
}
