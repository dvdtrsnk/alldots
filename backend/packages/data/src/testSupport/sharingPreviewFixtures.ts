// What the numbers of the preview of a share are made of, written the way the owner and the agent runtime write it.
import type { Pool } from "pg";
import { createAgentRun, createChainedAgentRun } from "../agentRuns/agentRunsStore.js";
import { requireAffectedRows } from "../db/pool.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { MCP_SERVERS_MODULE_ID } from "../seed/mcpModuleKeys.js";
import { claimSempMessage, finishSempMessageTurn, startSempMessageTurn } from "../semp/sempMessagesStore.js";
import { sendSempMessage } from "../sempThreads/sempThreadsStore.js";
import { asOwner } from "./projectMoveAgentFixtures.js";
import type { ShareOwner } from "./projectTransferFixtures.js";

/** The database a module owns, for the ones `world.databaseId` cannot name because they have no key. */
export async function moduleDatabaseId(owner: ShareOwner, moduleId: string): Promise<string> {
  const databases = await owner.world.run(() => owner.world.cp.listDatabases());
  const found = databases.find((database) => database.ownerModuleId === moduleId);
  if (!found) throw new Error(`Missing database of ${moduleId}`);
  return found.id;
}

export async function newMcpServer(owner: ShareOwner, name: string): Promise<{ databaseId: string; id: string }> {
  const databaseId = await moduleDatabaseId(owner, MCP_SERVERS_MODULE_ID);
  const server = await owner.world.run(() =>
    owner.world.cp.createItem({ databaseId, properties: { name, active: true } }),
  );
  return { databaseId, id: server.id };
}

/** One automation of the project, tried twice for one due time. */
export function addRetriedRun(pool: Pool, owner: ShareOwner, projectId: string): Promise<void> {
  return asOwner(pool, owner, async (client) => {
    const heartbeat = await createHeartbeat(client, {
      projectItemId: projectId,
      name: "Daily",
      rule: { kind: "dailyTime", at: "07:00" },
      actionId: "core.agentRun",
      actionConfig: { task: "report" },
      origin: "user",
    });
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO heartbeat_occurrences (heartbeat_id, scheduled_for, rule_snapshot, status)
       VALUES ($1, now(), '{}', 'queued') RETURNING id`,
      [heartbeat.id],
    );
    const run = {
      projectItemId: projectId,
      heartbeatId: heartbeat.id,
      heartbeatOccurrenceId: rows[0]!.id,
      triggeredBy: "heartbeat",
      task: "report",
    } as const;
    const first = await createAgentRun(client, run);
    const retry = await createChainedAgentRun(client, { ...run, retryOfRunId: first.id, attempt: 2 });
    if (!retry) throw new Error("The run was retried already");
  });
}

/** A chat of one run with two answered messages. */
export function addChatWithTwoAnswers(pool: Pool, owner: ShareOwner, projectId: string): Promise<void> {
  return asOwner(pool, owner, async (client) => {
    const message = { text: "Water?", context: [], hasContext: false };
    const first = await sendSempMessage(client, message);
    const run = await createAgentRun(client, {
      projectItemId: projectId,
      threadId: first.threadId,
      triggeredBy: "user",
      unit: "session",
      task: "Water?",
    });
    const answer = async (assistantMessageId: string) => {
      if (!(await claimSempMessage(client, first.threadId, assistantMessageId))) {
        throw new Error("The answer was claimed already");
      }
      await startSempMessageTurn(client, assistantMessageId, run.id, "1");
      await finishSempMessageTurn(client, assistantMessageId, { status: "done", text: "Yes.", lastEventId: "1" });
    };
    await answer(first.assistantMessageId);
    await answer((await sendSempMessage(client, { ...message, threadId: first.threadId })).assistantMessageId);
  });
}

/** A run of a supervisor under a plain run, which is the one row of the two. */
export function addRunWithSupervisor(pool: Pool, owner: ShareOwner, projectId: string): Promise<void> {
  return asOwner(pool, owner, async (client) => {
    const run = await createAgentRun(client, { projectItemId: projectId, triggeredBy: "user", task: "Plan" });
    await createAgentRun(client, {
      projectItemId: projectId,
      parentRunId: run.id,
      triggeredBy: "supervisor",
      task: "Delegated",
    });
  });
}

/** Leaves the written instructions of the project saying nothing, with a proposed text waiting beside them. */
export async function proposeGuidance(adminPool: Pool, projectId: string): Promise<void> {
  requireAffectedRows(
    await adminPool.query(
      `UPDATE project_agent_guidance SET markdown = '', proposed_markdown = 'Water.', proposed_version = now(), proposed_by_name = 'Eva'
        WHERE project_item_id = $1`,
      [projectId],
    ),
    "the proposed instructions",
  );
}
