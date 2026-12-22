import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { repairInterruptedRuns } from "@alldots/agent-runtime";
import { composeProjectAgentGuidanceMarkdown, runInSpace, runInTenant } from "@alldots/shared";
import {
  claimSempMessage,
  copyMcpServerToSpace,
  CORE_AGENT_RUN_ACTION_ID,
  createActionRegistry,
  createCoreTaskList,
  createItemWithClient,
  createAgentTaskList,
  createChokePoint,
  createHeartbeat,
  createPendingApprovalRequest,
  createSpace,
  createUser,
  decideAndEnqueueApprovalRequest,
  enqueueManualHeartbeatFire,
  getDatabaseByModuleId,
  listMcpToolRegistrationsForServer,
  loadFullModuleRegistry,
  projectAgentGuidanceStore,
  provisionTenant,
  reclassifyMcpTool,
  setProjectMcpGrantForAgentPage,
  sweepDueHeartbeats,
  withTransaction,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  storeCredential,
} from "@alldots/data/testSupport";
import {
  allowLoopbackOutboundForTests,
  startHttpContractServer,
  type McpContractServer,
} from "@alldots/data/testSupport/mcpContractServers";
import type { ModuleRegistry } from "@alldots/module-registry";
import { AGENT_TASK_NAMES, CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { createAgentsActionRegistry } from "../actionRegistryComposition.js";
import { mcpModelToolName } from "../agentSessionComposition.js";
import { createRunAgentForHeartbeats } from "../agentRunTasks.js";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { systemPromptOf } from "./transcriptContext.js";

/**
 * The agent of a space project, run as `alldots-agents` runs it, on the runtime role pool. Only the model is faux.
 */

let admin: Pool;
let pool: Pool;
let registry: ModuleRegistry;
let spaceId: string;
let ownerId: string;
let ownerTenantId: string;
let editorId: string;

function gatewayFor(responses: FauxResponseStep[]): GatewayModel {
  const faux = fauxProvider();
  faux.setResponses(responses);
  return {
    model: faux.getModel(),
    streamFn: (model, context, options) => faux.provider.streamSimple(model, context, options),
    isBudgetRefusal: () => false,
  };
}

const toolCall = (name: string, args: Record<string, string | Record<string, string>>) =>
  fauxAssistantMessage([fauxToolCall(name, args, { id: randomUUID() })], { stopReason: "toolUse" });

const MODEL_ERROR = fauxAssistantMessage("", { stopReason: "error", errorMessage: "provider refused the request" });

/** Runs every waiting agent job, the ones those jobs queue included. */
async function work(gateway: GatewayModel): Promise<void> {
  const inFlight = createInFlightAgentRuns();
  const actions = createAgentsActionRegistry(pool, createRunAgentForHeartbeats(pool, registry, gateway, inFlight));
  const taskList = createAgentTaskList(
    pool,
    actions,
    registry,
    undefined,
    undefined,
    createSempMessageTask(pool, registry, gateway, inFlight),
  );
  // One pass ends at a lane its own previous job has not released yet, so passes repeat until no job waits.
  do {
    await runOnce({ pgPool: pool, taskList });
  } while (await hasWaitingAgentJob());
}

async function hasWaitingAgentJob(): Promise<boolean> {
  const { rows } = await admin.query(
    "SELECT 1 FROM graphile_worker.jobs WHERE task_identifier = ANY($1) AND attempts = 0 AND run_at <= now()",
    [[AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT, AGENT_TASK_NAMES.SEMP_MESSAGE]],
  );
  return rows.length > 0;
}

async function databaseId(moduleId: string): Promise<string> {
  const database = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The space has no ${moduleId} database`);
  return database.id;
}

async function createProject(): Promise<string> {
  const projects = await databaseId("projects");
  return runInTenant(spaceId, async () => {
    const project = await createChokePoint(pool).createItem({ databaseId: projects, properties: { name: "Home" } });
    return project.id;
  });
}

async function createAgentHeartbeat(projectItemId: string): Promise<string> {
  const heartbeat = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) =>
      createHeartbeat(client, {
        projectItemId,
        name: "Household",
        rule: { kind: "weekly", days: ["mon"], at: "08:00" },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "Plan the shopping" },
        origin: "user",
      }),
    ),
  );
  return heartbeat.id;
}

/** As the trigger route fires it for the signed-in editor; with one attempt, a failure is the final one. */
async function fireAsEditor(heartbeatId: string, maxAttempts?: number): Promise<void> {
  await runInSpace(spaceId, { userId: editorId, role: "editor" }, () =>
    withTransaction(pool, (client) =>
      enqueueManualHeartbeatFire(client, {
        heartbeatId,
        projectItemId: null,
        trigger: { triggeredByUserId: editorId },
        refuseWhileActive: true,
        hideClosedAppModules: "person",
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
      }),
    ),
  );
}

interface StoredRun {
  id: string;
  status: string;
  actor_user_id: string;
  parent_run_id: string | null;
  thread_id: string;
}

async function runsOf(heartbeatId: string): Promise<StoredRun[]> {
  const { rows } = await admin.query<StoredRun>(
    `SELECT id, status, actor_user_id, parent_run_id, thread_id FROM agent_runs
      WHERE tenant_id = $1 AND heartbeat_id = $2 ORDER BY started_at`,
    [spaceId, heartbeatId],
  );
  return rows;
}

async function onlyRunOf(heartbeatId: string): Promise<StoredRun> {
  const runs = await runsOf(heartbeatId);
  expect(runs).toHaveLength(1);
  const [run] = runs;
  if (!run) throw new Error("The heartbeat has no run");
  return run;
}

async function problemsOfSource(sourceId: string): Promise<Array<{ user_id: string; kind: string }>> {
  const { rows } = await admin.query<{ user_id: string; kind: string }>(
    "SELECT user_id, kind FROM semp_problems WHERE tenant_id = $1 AND source_id = $2 AND resolved_at IS NULL",
    [spaceId, sourceId],
  );
  return rows;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  registry = await loadFullModuleRegistry();
  const newUser = async (): Promise<{ id: string; tenantId: string }> => {
    const tenantId = await createTestTenant(admin, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(admin, { tenantId, email, passwordHash: "unused" });
    await provisionTenant(pool, tenantId);
    return { id: user.id, tenantId };
  };
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  ({ id: ownerId, tenantId: ownerTenantId } = await newUser());
  ({ id: editorId } = await newUser());
  spaceId = await createSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  // Raw SQL: an accepted invitation without its mail round trip.
  await admin.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'editor', 'active')",
    [spaceId, editorId],
  );
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

describe("a run of a space project's agent", () => {
  it("runs with the project's instructions in the space, writes an item there and ends done", async () => {
    const project = await createProject();
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) =>
        projectAgentGuidanceStore.upsert(client, {
          projectItemId: project,
          ownerUserId: ownerId,
          markdown: composeProjectAgentGuidanceMarkdown({
            purpose: "Buy only seasonal food",
            allowed: "",
            notAllowed: "",
            generalInstructions: "",
          }),
        }),
      ),
    );
    const heartbeat = await createAgentHeartbeat(project);
    const tasks = await databaseId("tasks");
    const prompts: string[] = [];

    await fireAsEditor(heartbeat);
    await work(
      gatewayFor([
        (context) => {
          prompts.push(systemPromptOf(context) ?? "");
          return toolCall("item_create", { databaseId: tasks, properties: { name: "Buy pumpkins" } });
        },
        fauxAssistantMessage("Added the task"),
      ]),
    );

    const run = await onlyRunOf(heartbeat);
    expect(run).toMatchObject({ status: "done", actor_user_id: ownerId });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Buy only seasonal food");
    const { rows } = await admin.query<{ name: string }>(
      "SELECT properties ->> 'name' AS name FROM items WHERE tenant_id = $1 AND database_id = $2",
      [spaceId, tasks],
    );
    expect(rows).toContainEqual({ name: "Buy pumpkins" });
  });

  it("has the space's owner as actor when an editor, the sweep or a run fired it", async () => {
    const project = await createProject();
    const byEditor = await createAgentHeartbeat(project);
    const bySweep = await createAgentHeartbeat(project);
    const byRun = await createAgentHeartbeat(project);

    await fireAsEditor(byEditor);
    await work(
      gatewayFor([
        toolCall("heartbeat_trigger", { heartbeatId: byRun }),
        fauxAssistantMessage("Fired"),
        fauxAssistantMessage("Ran"),
      ]),
    );
    // Only the clock makes a heartbeat due.
    await admin.query("UPDATE project_heartbeats SET next_fire_at = now() - interval '1 minute' WHERE id = $1", [
      bySweep,
    ]);
    await runInTenant(spaceId, () => withTransaction(pool, (client) => sweepDueHeartbeats(client)));
    await work(gatewayFor([fauxAssistantMessage("Swept")]));

    const first = await onlyRunOf(byEditor);
    expect(first).toMatchObject({ status: "done", actor_user_id: ownerId });
    expect(await onlyRunOf(bySweep)).toMatchObject({ status: "done", actor_user_id: ownerId });
    expect(await onlyRunOf(byRun)).toMatchObject({ status: "done", actor_user_id: ownerId, parent_run_id: first.id });
  });

  it("ends a run whose reply left a failed tool call and raises the owner's problem", async () => {
    const heartbeat = await createAgentHeartbeat(await createProject());

    await fireAsEditor(heartbeat);
    await work(gatewayFor([toolCall("item_get", { itemId: randomUUID() }), fauxAssistantMessage("Could not read it")]));

    expect(await onlyRunOf(heartbeat)).toMatchObject({ status: "done" });
    expect(await problemsOfSource(heartbeat)).toEqual([{ user_id: ownerId, kind: "agentHeartbeat" }]);
  });

  it("notifies the owner of a failed run with its error and its problem", async () => {
    const heartbeat = await createAgentHeartbeat(await createProject());

    // The job's only attempt is its last, the one that notifies.
    await fireAsEditor(heartbeat, 1);
    await work(gatewayFor([MODEL_ERROR]));

    const run = await onlyRunOf(heartbeat);
    expect(run.status).toBe("error");
    expect(await problemsOfSource(heartbeat)).toEqual([{ user_id: ownerId, kind: "agentHeartbeat" }]);
    const { rows } = await admin.query<{ user_id: string; kind: string }>(
      `SELECT n.user_id, n.kind FROM notifications n
        WHERE n.tenant_id = $1 AND (n.source_id = $2 OR n.source_id IN
              (SELECT id::text FROM semp_problems WHERE source_id::text = $3))
          AND n.kind <> 'heartbeat_error'
        ORDER BY n.kind`,
      [spaceId, run.id, heartbeat],
    );
    expect(rows).toEqual([
      { user_id: ownerId, kind: "agent_run_error" },
      { user_id: ownerId, kind: "semp_problem" },
    ]);
  });
});

describe("the continuation after an approval outcome in a space", () => {
  interface Continuation {
    threadId: string;
    assistantMessageId: string;
  }

  /** A finished run of a heartbeat whose rejected request queued the reply that acknowledges it. */
  async function queuedContinuation(): Promise<Continuation> {
    const heartbeat = await createAgentHeartbeat(await createProject());
    await fireAsEditor(heartbeat);
    await work(gatewayFor([fauxAssistantMessage("Asked for approval")]));
    const run = await onlyRunOf(heartbeat);
    await runInTenant(spaceId, () =>
      withTransaction(pool, async (client) => {
        const request = await createPendingApprovalRequest(client, {
          agentRunId: run.id,
          toolName: "unavailable",
          riskClass: "write",
          payload: { mcpToolRegistrationId: randomUUID(), mcpServerItemId: randomUUID(), args: {} },
          resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
        });
        await decideAndEnqueueApprovalRequest(client, {
          approvalRequestId: request.id,
          decision: "rejected",
          decidedByUserId: ownerId,
        });
      }),
    );
    const { rows } = await admin.query<{ id: string }>(
      "SELECT id FROM semp_messages WHERE thread_id = $1 AND role = 'assistant' AND status = 'queued'",
      [run.thread_id],
    );
    const assistantMessageId = rows[0]?.id;
    if (!assistantMessageId) throw new Error("No reply was queued");
    return { threadId: run.thread_id, assistantMessageId };
  }

  async function replyOf({ assistantMessageId }: Continuation) {
    const { rows } = await admin.query<{ status: string; error_code: string | null; text: string | null }>(
      "SELECT status, error_code, text FROM semp_messages WHERE id = $1",
      [assistantMessageId],
    );
    return rows[0];
  }

  it.each([
    {
      title: "is answered",
      response: fauxAssistantMessage("Understood"),
      stored: { status: "done", error_code: null, text: "Understood" },
      problems: [],
    },
    {
      title: "stores a failed reply and the owner's problem",
      response: MODEL_ERROR,
      stored: { status: "error", error_code: expect.any(String), text: null },
      problems: ["reply"],
    },
  ])("$title", async ({ response, stored, problems }) => {
    const continuation = await queuedContinuation();

    await work(gatewayFor([response]));

    expect(await replyOf(continuation)).toEqual(stored);
    expect(await problemsOfSource(continuation.assistantMessageId)).toEqual(
      problems.map((kind) => ({ user_id: ownerId, kind })),
    );
  });

  it("is repaired at startup when the process died during it", async () => {
    const continuation = await queuedContinuation();
    await runInTenant(spaceId, () =>
      withTransaction(pool, (client) =>
        claimSempMessage(client, continuation.threadId, continuation.assistantMessageId),
      ),
    );

    await repairInterruptedRuns(pool);

    expect(await replyOf(continuation)).toEqual({ status: "error", error_code: "interrupted", text: null });
    expect(await problemsOfSource(continuation.assistantMessageId)).toEqual([{ user_id: ownerId, kind: "reply" }]);
  });
});

describe("the tools of an MCP server the owner copied into the space", () => {
  const TOKEN = "owners-bearer-token";
  let contract: McpContractServer;
  let restoreOutbound: () => void;

  beforeAll(async () => {
    restoreOutbound = allowLoopbackOutboundForTests();
    contract = await startHttpContractServer();
  });

  afterAll(async () => {
    await contract?.stop();
    restoreOutbound?.();
  });

  /** The owner's personal server copied into the space and synced, and a project granted its tool. */
  async function grantedProject(requiresApproval: boolean): Promise<{ project: string; modelToolName: string }> {
    const personalServers = await runInTenant(ownerTenantId, () =>
      withTransaction(pool, (client) => getDatabaseByModuleId(client, "mcpServers")),
    );
    if (!personalServers) throw new Error("The owner has no mcpServers database");
    const personalServerId = await runInTenant(ownerTenantId, () =>
      withTransaction(pool, async (client) => {
        const item = await createItemWithClient(client, {
          databaseId: personalServers.id,
          properties: { name: "Search", active: true, connectionConfig: contract.connectionConfig },
        });
        await storeCredential(client, { itemId: item.id, credentialType: "bearer_token", plaintext: TOKEN });
        return item.id;
      }),
    );
    const { mcpServerItemId } = await copyMcpServerToSpace(pool, {
      userId: ownerId,
      mcpServerItemId: personalServerId,
      spaceId,
    });
    const sync = createCoreTaskList(pool, createActionRegistry())[CORE_TASK_NAMES.MCP_SERVER_SYNC];
    if (!sync) throw new Error("Missing sync task");
    await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.MCP_SERVER_SYNC]: sync } });
    const project = await createProject();
    await runInTenant(spaceId, async () => {
      const [registration] = await listMcpToolRegistrationsForServer(pool, mcpServerItemId);
      if (!registration) throw new Error("The sync stored no tool");
      await withTransaction(pool, async (client) => {
        await reclassifyMcpTool(client, {
          mcpToolRegistrationId: registration.id,
          riskClass: requiresApproval ? "write" : "read",
          requiresApproval,
        });
        await setProjectMcpGrantForAgentPage(client, {
          projectItemId: project,
          mcpToolRegistrationId: registration.id,
          granted: true,
        });
      });
    });
    return { project, modelToolName: mcpModelToolName("search_web", mcpServerItemId) };
  }

  it("a run of the project calls the tool with the copied credential", async () => {
    const { project, modelToolName } = await grantedProject(false);
    const heartbeat = await createAgentHeartbeat(project);

    await fireAsEditor(heartbeat);
    await work(gatewayFor([toolCall(modelToolName, { query: "pumpkins" }), fauxAssistantMessage("Found them")]));

    expect(await onlyRunOf(heartbeat)).toMatchObject({ status: "done" });
    expect(contract.getLastToolCall()).toMatchObject({ name: "search_web", arguments: { query: "pumpkins" } });
    expect(contract.getObservedCredential()).toBe(TOKEN);
  });

  it("a call that needs approval reaches the server once the owner approves it", async () => {
    const { project, modelToolName } = await grantedProject(true);
    const heartbeat = await createAgentHeartbeat(project);

    await fireAsEditor(heartbeat);
    await work(gatewayFor([toolCall(modelToolName, { query: "squash" }), fauxAssistantMessage("Awaiting approval")]));
    const run = await onlyRunOf(heartbeat);
    const { rows } = await admin.query<{ id: string }>(
      "SELECT id FROM approval_requests WHERE tenant_id = $1 AND agent_run_id = $2 AND status = 'pending'",
      [spaceId, run.id],
    );
    const requestId = rows[0]?.id;
    if (!requestId) throw new Error("The call was not held for approval");
    expect(contract.getLastToolCall()).not.toMatchObject({ arguments: { query: "squash" } });

    await runInSpace(spaceId, { userId: ownerId, role: "owner", ownerOnly: true }, () =>
      withTransaction(pool, (client) =>
        decideAndEnqueueApprovalRequest(client, {
          approvalRequestId: requestId,
          decision: "approved",
          decidedByUserId: ownerId,
        }),
      ),
    );
    const execute = createCoreTaskList(pool, createActionRegistry())[CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE];
    if (!execute) throw new Error("Missing approval handler");
    await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE]: execute } });

    expect(contract.getLastToolCall()).toMatchObject({ name: "search_web", arguments: { query: "squash" } });
    expect(contract.getObservedCredential()).toBe(TOKEN);
    const executed = await admin.query("SELECT execution_status FROM approval_requests WHERE id = $1", [requestId]);
    expect(executed.rows).toEqual([{ execution_status: "succeeded" }]);
  });
});
