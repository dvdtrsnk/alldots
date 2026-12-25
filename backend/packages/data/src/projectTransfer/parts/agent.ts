// The part `agent` of a shared project. Until instructions, heartbeats and grants of tools can cross, a project that has
// any, or an agent at work, is refused. Its finished runs are the owner's history and stay.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { MCP_SERVERS_MODULE_ID } from "../../seed/mcpModuleKeys.js";
import { finds, holdsItemsOf, refusingPart, SPACE_SEEDED_AT_SQL, type ColumnClass } from "./part.js";

const HISTORY = "names the item for the owner's history";

const historyItem = { holds: ["item"], never: HISTORY } as const satisfies ColumnClass;

/** Rows that name the project without a foreign key or lose it by `SET NULL`: deleting the project would not stop at them. */
const CONTENT_TABLES = [
  "project_agent_guidance",
  "project_agent_guidance_versions",
  "project_heartbeats",
  "project_mcp_grants",
  "agent_guidance_drift_findings",
  "semp_problems",
] as const;

export const agentPart = refusingPart(
  "agent",
  {
    tables: {
      project_agent_guidance: {
        class: "refused",
        columns: {
          project_item_id: { holds: ["item"], writer: "projectAgentGuidanceStore.ts#upsert" },
          owner_user_id: "user",
        },
        keys: { project_agent_guidance_pkey: "part" },
      },
      project_agent_guidance_versions: {
        class: "refused",
        columns: {
          project_item_id: { holds: ["item"], writer: "projectAgentGuidanceVersionStore.ts#lock" },
        },
      },
      project_heartbeats: {
        class: "refused",
        columns: {
          id: "row",
          project_item_id: { holds: ["item"], writer: "scheduler/schedulerStore.ts#createHeartbeat" },
          rule: { holds: ["database"], writer: "scheduler/schedulerStore.ts#createHeartbeat" },
          action_config: {
            holds: ["database", "property", "item"],
            writer: "scheduler/schedulerStore.ts#createHeartbeat",
          },
        },
        keys: { project_heartbeats_pkey: "part", project_heartbeats_guidance_drift_unique: "part" },
      },
      heartbeat_occurrences: {
        class: "refused",
        columns: { id: "row", heartbeat_id: "row", rule_snapshot: { holds: ["database"], never: HISTORY } },
        keys: { heartbeat_occurrences_pkey: "part", heartbeat_occurrences_heartbeat_id_scheduled_for_key: "part" },
      },
      project_mcp_grants: {
        class: "refused",
        columns: {
          project_item_id: { holds: ["item"], writer: "mcp/mcpGrantsAdminStore.ts#setProjectMcpGrant" },
          mcp_tool_registration_id: "row",
        },
        keys: { project_mcp_grants_pkey: "part" },
      },
      agent_guidance_drift_findings: {
        class: "refused",
        columns: {
          id: "row",
          project_item_id: {
            holds: ["item"],
            writer: "guidanceDrift/agentGuidanceDriftFindingsStore.ts#upsertActive",
          },
          payload: [],
          resolved_by: "user",
        },
        keys: {
          agent_guidance_drift_findings_pkey: "part",
          agent_guidance_drift_findings_project_item_id_fingerprint_key: "part",
        },
      },
      semp_problems: {
        class: "refused",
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
          payload: { holds: ["item"], never: "the execution finds no item and ends as a conflict" },
          decided_by: "user",
          resource_snapshot: { holds: ["item"], never: "the execution finds no item and ends as a conflict" },
          execution_result_jsonb: [],
          description: { holds: ["item"], never: HISTORY },
          database_ids: { holds: ["database"], never: HISTORY },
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
  async (client, { itemIds }) => {
    for (const table of CONTENT_TABLES) {
      // The table name comes from the constant list above.
      const sql = `SELECT 1 FROM ${table} WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`;
      if (await finds(client, sql, [itemIds])) return true;
    }
    return (
      (await finds(
        client,
        `SELECT 1 FROM agent_runs WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[]) AND status = 'running'`,
        [itemIds],
      )) ||
      (await finds(
        client,
        `SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])
            AND btrim(coalesce(properties ->> 'agents', '')) <> ''`,
        [itemIds],
      ))
    );
  },
  async (client, schema) => {
    // The seed of a space has heartbeats of its own.
    const made = [
      "project_agent_guidance",
      "project_agent_guidance_versions",
      "project_mcp_grants",
      "agent_guidance_drift_findings",
      `project_heartbeats WHERE tenant_id = app_tenant_default() AND created_at IS DISTINCT FROM ${SPACE_SEEDED_AT_SQL}`,
    ];
    for (const from of made) {
      // The sources are the constants of the list above.
      const sql = `SELECT 1 FROM ${from.includes(" WHERE ") ? from : `${from} WHERE tenant_id = app_tenant_default()`}`;
      if (await finds(client, sql, [])) return true;
    }
    return (
      (await holdsItemsOf(client, schema, MCP_SERVERS_MODULE_ID)) ||
      (await finds(
        client,
        `SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND btrim(coalesce(properties ->> 'agents', '')) <> ''
            AND created_at IS DISTINCT FROM ${SPACE_SEEDED_AT_SQL}`,
        [],
      ))
    );
  },
);
