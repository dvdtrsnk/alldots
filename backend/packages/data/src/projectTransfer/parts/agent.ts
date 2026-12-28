// The part `agent` of a shared project: its instructions move, its heartbeats are copied, its grants of tools wait with
// its owner and what is running or waiting for an approval ends. Its finished runs are the owner's history and stay.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { projectAgentGuidanceVersionStore } from "../../projectAgentGuidanceVersionStore.js";
import { resolveProblem } from "../../semp/sempProblemsStore.js";
import type { SpaceAgent } from "./agentReturn.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { insertParkedRows, parkTakenRows, listParkedRows, replaceParkedHeartbeat } from "../parkedRowsStore.js";
import type { ProjectSet } from "../projectSet.js";
import { mapSystemIds, readSystemSchema, type SystemSchema } from "../systemSchema.js";
import { NotPreparedError } from "../transferStorage.js";
import { insertHeartbeats, lockHeartbeats, type MovedHeartbeat } from "./agentHeartbeats.js";
import { pointNotificationsToSpace, resolveDriftNotifications } from "./agentNotifications.js";
import { closeApprovals, closeRuns, listWorkingRuns, takeDueTimes } from "./agentStops.js";
import type { ColumnClass, PartInsert, TransferPart } from "./part.js";
import { replaceIds } from "./viewConfigTransfer.js";
import { requireAffectedRows } from "../../db/pool.js";

const HISTORY = "names the item for the owner's history";

/** How long after its start a sharing waits for a working run of the project before it closes the run. */
const RUN_WAIT_MS = 10 * 60 * 1000;

const historyItem = { holds: ["item"], never: HISTORY } as const satisfies ColumnClass;

export const agentPart: TransferPart = {
  name: "agent",
  classes: {
    tables: {
      project_agent_guidance: {
        class: "moves",
        columns: {
          project_item_id: { holds: ["item"], writer: "projectAgentGuidanceStore.ts#upsert" },
          owner_user_id: "user",
          updated_by: { holds: ["user"], never: "a person is the same in both tenants" },
        },
      },
      project_agent_guidance_versions: {
        class: "copied",
        columns: {
          project_item_id: { holds: ["item"], writer: "projectAgentGuidanceVersionStore.ts#lock" },
          cleared_by: { holds: ["user"], never: "a person is the same in both tenants" },
        },
      },
      project_heartbeats: {
        class: "copied",
        columns: {
          id: "row",
          project_item_id: { holds: ["item"], writer: "scheduler/schedulerStore.ts#createHeartbeat" },
          rule: { holds: ["database"], writer: "scheduler/schedulerStore.ts#createHeartbeat" },
          action_config: {
            holds: ["database", "property", "item"],
            writer: "scheduler/schedulerStore.ts#createHeartbeat",
          },
          updated_by: { holds: ["user"], never: "a person is the same in both tenants" },
          transferred_to: { holds: ["row"], writer: "projectTransfer/parts/agent.ts#takeHeartbeats" },
          carried_outcome: [],
        },
        keys: { project_heartbeats_pkey: "part" },
      },
      heartbeat_occurrences: {
        class: "stays",
        columns: { id: "row", heartbeat_id: "row", rule_snapshot: { holds: ["database"], never: HISTORY } },
        keys: {
          heartbeat_occurrences_pkey: "rowStays",
          heartbeat_occurrences_heartbeat_id_scheduled_for_key: "rowStays",
        },
      },
      project_mcp_grants: {
        class: "parked",
        columns: {
          project_item_id: { holds: ["item"], writer: "mcp/mcpGrantsAdminStore.ts#setProjectMcpGrant" },
          mcp_tool_registration_id: "row",
        },
      },
      agent_guidance_drift_findings: {
        class: "stays",
        columns: {
          id: "row",
          project_item_id: {
            holds: ["item"],
            writer: "guidanceDrift/agentGuidanceDriftFindingsStore.ts#upsertActive",
          },
          payload: [],
          resolved_by: "user",
        },
        keys: { agent_guidance_drift_findings_pkey: "rowStays" },
      },
      semp_problems: {
        class: "stays",
        columns: {
          id: "row",
          user_id: "user",
          source_id: historyItem,
          project_item_id: "item",
          dedupe_key: { holds: ["item", "row"], never: "names a project only beside `project_item_id`" },
          last_occurrence_key: { holds: ["row"], never: "names no item" },
        },
        keys: { semp_problems_pkey: "rowStays" },
      },
      semp_problem_occurrences: {
        class: "stays",
        columns: { problem_id: "row", occurrence_key: { holds: ["row"], never: "names no item" } },
      },
      agent_runs: {
        class: "stays",
        columns: {
          id: "row",
          project_item_id: { holds: ["item"], writer: "agentRuns/agentRunsStore.ts#createAgentRun" },
          parent_run_id: "row",
          heartbeat_id: "row",
          actor_user_id: "user",
          thread_id: "row",
          error_detail: [],
          retry_of_run_id: "row",
          heartbeat_occurrence_id: "row",
          handoff_id: [],
        },
        keys: { agent_runs_pkey: "rowStays" },
      },
      agent_run_events: {
        class: "stays",
        columns: { agent_run_id: "row", payload: { holds: ["item", "database"], never: HISTORY } },
        keys: { agent_run_events_pkey: "rowStays" },
      },
      agent_run_read_allowances: {
        class: "stays",
        columns: { agent_run_id: "row", item_id: { holds: ["item"], never: "ends with its run" } },
      },
      ai_gateway_calls: {
        class: "stays",
        columns: { agent_run_id: "row", project_item_id: historyItem, semp_message_id: "row" },
        keys: { ai_gateway_calls_pkey: "rowStays" },
      },
      approval_requests: {
        class: "stays",
        columns: {
          id: "row",
          agent_run_id: "row",
          payload: { holds: ["item"], never: HISTORY },
          decided_by: "user",
          resource_snapshot: { holds: ["item"], never: HISTORY },
          execution_result_jsonb: [],
          description: { holds: ["item"], never: HISTORY },
          database_ids: { holds: ["database"], never: HISTORY },
          acting_space_tenant_id: [],
        },
        keys: { approval_requests_pkey: "rowStays" },
      },
      mcp_server_connection_state: { class: "stays", columns: { mcp_server_item_id: "item" } },
      mcp_tool_registrations: {
        class: "stays",
        columns: {
          id: "row",
          mcp_server_item_id: { holds: ["item"], never: "an MCP server never moves" },
          tool_schema: [],
          display_label: [],
        },
        keys: {
          mcp_tool_registrations_pkey: "rowStays",
          mcp_tool_registrations_mcp_server_item_id_tool_name_key: "rowStays",
        },
      },
      semp_threads: {
        class: "stays",
        columns: {
          id: "row",
          subject_inbox_item_id: { holds: ["item"], never: "an Inbox item never moves" },
          subject_proposal_id: "item",
          heartbeat_id: "row",
        },
        keys: { semp_threads_pkey: "rowStays" },
      },
      semp_messages: {
        class: "stays",
        columns: {
          id: "row",
          thread_id: "row",
          system_params: historyItem,
          context: historyItem,
          reply_to_message_id: "row",
          agent_run_id: "row",
          steps: historyItem,
          tokens: [],
          changes: historyItem,
          error_params: [],
          replaced_by_message_id: "row",
        },
        keys: { semp_messages_pkey: "rowStays" },
      },
      semp_message_speech: { class: "stays", columns: { message_id: "row", blob_id: "blob" } },
      semp_space_handoffs: {
        class: "stays",
        columns: {
          id: "row",
          thread_id: "row",
          space_tenant_id: { holds: ["tenant"], never: "names a space" },
          project_item_id: { holds: ["item"], never: "names a project of a space" },
          agent_run_id: [],
        },
      },
    },
    properties: { "projects.agents": [] },
    tasks: {
      [CORE_TASK_NAMES.HEARTBEAT_SWEEP]: "none",
      [CORE_TASK_NAMES.HEARTBEAT_FIRE_CORE]: "ends",
      [CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE]: "ends",
      [CORE_TASK_NAMES.MCP_RUN_CREDENTIAL_EXPIRY_SWEEP]: "none",
      [CORE_TASK_NAMES.MCP_SERVER_SYNC]: "stays",
      [CORE_TASK_NAMES.AGENT_RUN_EVENTS_RETENTION]: "none",
      [CORE_TASK_NAMES.SEMP_PROBLEMS_PRUNE]: "none",
      [CORE_TASK_NAMES.SEMP_THREAD_TITLE]: "none",
      [CORE_TASK_NAMES.SEMP_SPACE_HANDOFF_REPORT]: "none",
      [CORE_TASK_NAMES.AI_BUDGET_RESET]: "none",
    },
  },
  related: () => Promise.resolve([]),
  take: takeAgent,
};

async function takeAgent(half: TransferHalf, set: ProjectSet, target: SystemSchema): Promise<PartInsert> {
  const { client, transfer } = half;
  const heartbeats = await lockHeartbeats(client, set.itemIds);
  const heartbeatIds = heartbeats.map((heartbeat) => heartbeat.id);
  const runs = { projectItemIds: set.itemIds, heartbeatIds };

  const working = await listWorkingRuns(client, runs);
  if (working.length > 0 && Date.now() - transfer.createdAt.getTime() < RUN_WAIT_MS) {
    throw new NotPreparedError("an agent run of the project is working");
  }
  await closeRuns(client, working);
  await closeApprovals(client, runs);
  await resolveProjectProblems(client, set.itemIds);
  await resolveDriftNotifications(client, set.itemIds);
  await pointNotificationsToSpace(client, {
    ownerUserId: transfer.ownerUserId,
    itemIds: set.itemIds,
    spaceTenantId: transfer.spaceTenantId,
  });
  await parkTakenRows(
    client,
    transfer.spaceTenantId,
    "project_mcp_grants",
    "project_item_id",
    "x.project_item_id = ANY($1::uuid[])",
    [set.itemIds],
  );
  const guidance = await takeGuidance(client, transfer.spaceTenantId, set.itemIds);
  const copies = await takeHeartbeats(half, heartbeats, mapSystemIds(await readSystemSchema(client), target));

  return async ({ client: space }) => {
    await insertGuidance(space, guidance);
    await insertHeartbeats(space, copies);
  };
}

async function insertGuidance(client: PoolClient, guidance: readonly MovedGuidance[]): Promise<void> {
  for (const row of guidance) {
    await client.query(`INSERT INTO project_agent_guidance_versions (project_item_id, last_version) VALUES ($1, $2)`, [
      row.project_item_id,
      row.updated_at,
    ]);
    await client.query(
      `INSERT INTO project_agent_guidance (project_item_id, owner_user_id, markdown, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [row.project_item_id, row.owner_user_id, row.markdown, row.updated_at, row.updated_by],
    );
  }
}

async function resolveProjectProblems(client: PoolClient, projectItemIds: readonly string[]): Promise<void> {
  const { rows } = await client.query<{ dedupe_key: string }>(
    `SELECT dedupe_key FROM semp_problems
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[]) AND resolved_at IS NULL`,
    [projectItemIds],
  );
  for (const problem of rows) {
    await resolveProblem(client, { dedupeKey: problem.dedupe_key, resolutionKind: "sourceDeleted" });
  }
}

interface MovedGuidance {
  project_item_id: string;
  owner_user_id: string;
  markdown: string;
  updated_at: Date;
  updated_by: string | null;
}

/**
 * Takes the instructions under a new version and parks what they were. A row that holds only a proposed text has
 * nothing to move: it is parked and the space gets none.
 */
async function takeGuidance(
  client: PoolClient,
  spaceTenantId: string,
  projectItemIds: readonly string[],
): Promise<MovedGuidance[]> {
  const { rows } = await client.query<
    MovedGuidance & { proposed_markdown: string | null; proposed_by_name: string | null }
  >(
    `SELECT project_item_id, owner_user_id, markdown, updated_at, updated_by, proposed_markdown, proposed_by_name
       FROM project_agent_guidance
      WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])
      ORDER BY project_item_id FOR UPDATE`,
    [projectItemIds],
  );
  const moved: MovedGuidance[] = [];
  for (const { proposed_markdown, proposed_by_name, ...row } of rows) {
    await insertParkedRows(client, spaceTenantId, "project_agent_guidance", [
      {
        itemId: row.project_item_id,
        row: JSON.stringify({
          project_item_id: row.project_item_id,
          markdown: row.markdown,
          proposed_markdown,
          proposed_by_name,
        }),
      },
    ]);
    await projectAgentGuidanceVersionStore.lock(client, row.project_item_id);
    const version = await projectAgentGuidanceVersionStore.next(client, row.project_item_id, row.updated_at);
    requireAffectedRows(
      await client.query(
        "DELETE FROM project_agent_guidance WHERE tenant_id = app_tenant_default() AND project_item_id = $1",
        [row.project_item_id],
      ),
      "moved instructions",
    );
    if (row.markdown !== "") moved.push({ ...row, updated_at: version });
  }
  return moved;
}

/** Switches the originals off and returns the space's copies, which carry their state, rule and due time. */
async function takeHeartbeats(
  { client, transfer }: TransferHalf,
  heartbeats: readonly MovedHeartbeat[],
  systemIds: ReadonlyMap<string, string>,
): Promise<MovedHeartbeat[]> {
  const due = await takeDueTimes(
    client,
    heartbeats.map((heartbeat) => heartbeat.id),
  );
  const copies: MovedHeartbeat[] = [];
  for (const original of heartbeats) {
    const copy: MovedHeartbeat = {
      ...original,
      id: randomUUID(),
      rule: mapIds(original.rule, systemIds),
      action_config: mapIds(original.action_config, systemIds),
      next_fire_at: original.enabled ? (due.get(original.id) ?? original.next_fire_at) : null,
      // How the owner's runs ended stays with the owner.
      last_error: null,
      carried_outcome: null,
    };
    requireAffectedRows(
      await client.query(
        `UPDATE project_heartbeats SET transferred_to = $2, enabled = false, next_fire_at = NULL
        WHERE tenant_id = app_tenant_default() AND id = $1`,
        [original.id, copy.id],
      ),
      "original heartbeat",
    );
    await insertParkedRows(client, transfer.spaceTenantId, "project_heartbeats", [
      {
        itemId: original.project_item_id,
        row: JSON.stringify({
          id: copy.id,
          project_item_id: copy.project_item_id,
          enabled: original.enabled,
          made: madeAs(copy),
        }),
      },
    ]);
    copies.push(copy);
  }
  return copies;
}

export function mapIds(value: Record<string, unknown>, ids: ReadonlyMap<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replaceIds(entry, ids)]));
}

/** What of a heartbeat a person can change. */
function madeAs(heartbeat: MovedHeartbeat): Record<string, unknown> {
  const { name, rule, action_config, enabled } = heartbeat;
  return { name, rule, action_config, enabled };
}

export function isAsMade(heartbeat: MovedHeartbeat, made: Record<string, unknown>): boolean {
  return isDeepStrictEqual(madeAs(heartbeat), made);
}

/**
 * In the person's own tenant: ties each of their heartbeats that a space has a copy of to the copy under its id in
 * `ids`, with what the move made of it in the words of that space, so a later return still knows its original.
 */
export async function relinkMovedHeartbeats(
  client: PoolClient,
  spaceTenantId: string,
  ids: ReadonlyMap<string, string>,
  systemIds: ReadonlyMap<string, string>,
): Promise<void> {
  const parked = await listParkedRows(client, spaceTenantId, "project_heartbeats");
  for (const row of parked) {
    const id = ids.get(row.id);
    if (id === undefined) continue;
    const made = Object.fromEntries(
      Object.entries(row.made).map(([key, value]) => [
        key,
        key === "rule" || key === "action_config"
          ? mapIds(z.record(z.string(), z.unknown()).parse(value), systemIds)
          : value,
      ]),
    );
    await replaceParkedHeartbeat(client, spaceTenantId, row.id, { ...row, id, made });
    // None for a heartbeat whose original the person has deleted.
    const originals = await client.query<{ id: string }>(
      `SELECT id FROM project_heartbeats WHERE tenant_id = app_tenant_default() AND transferred_to = $1 FOR UPDATE`,
      [row.id],
    );
    for (const original of originals.rows) {
      const tied = await client.query(
        "UPDATE project_heartbeats SET transferred_to = $2 WHERE tenant_id = app_tenant_default() AND id = $1",
        [original.id, id],
      );
      requireAffectedRows(tied, "Heartbeat original tie");
    }
  }
}

/**
 * Puts the agent of projects that left one space into another, as a share writes one: instructions as they are, and
 * each heartbeat as a new one that carries its rule and due time. How its runs ended stays with the space it left.
 */
export async function insertMovedAgent(
  client: PoolClient,
  agent: SpaceAgent,
  moved: {
    ownerUserId: string;
    itemIds: ReadonlySet<string>;
    systemIds: ReadonlyMap<string, string>;
    /** The id each heartbeat gets. */
    heartbeatIds: ReadonlyMap<string, string>;
  },
): Promise<void> {
  const guidance = agent.guidance
    .filter((row) => moved.itemIds.has(row.project_item_id) && row.markdown !== "")
    .map((row) => ({ ...row, owner_user_id: moved.ownerUserId }));
  await insertGuidance(client, guidance);
  await insertHeartbeats(
    client,
    agent.heartbeats.map((original) => ({
      ...original,
      id: moved.heartbeatIds.get(original.id) ?? randomUUID(),
      rule: mapIds(original.rule, moved.systemIds),
      action_config: mapIds(original.action_config, moved.systemIds),
      next_fire_at: original.enabled ? original.next_fire_at : null,
      last_error: null,
      carried_outcome: null,
    })),
  );
}
