import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { DelegationRegistry, repairInterruptedRuns } from "@alldots/agent-runtime";
import { replayApprovedGenericOperation } from "@alldots/application";
import { composeProjectAgentGuidanceMarkdown, runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import {
  claimSempMessage,
  copyMcpServerToSpace,
  CORE_AGENT_RUN_ACTION_ID,
  createActionRegistry,
  createCoreTaskList,
  createItemWithClient,
  createListAgentRunsRouteHandler,
  createAgentRun,
  createAgentTaskList,
  createChokePoint,
  createHeartbeat,
  createPendingApprovalRequest,
  createUser,
  decideAndEnqueueApprovalRequest,
  enqueueManualHeartbeatFire,
  getAgentRun,
  getAgentRunDetail,
  getDatabaseByModuleId,
  insertAgentRunEvent,
  listAgentRunEvents,
  listMcpToolRegistrationsForServer,
  loadFullModuleRegistry,
  projectAgentGuidanceStore,
  provisionTenant,
  reclassifyMcpTool,
  resolveAgentRunReply,
  setProjectMcpGrantForAgentPage,
  sweepDueHeartbeats,
  transferSpaceOwnership,
  withTransaction,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  storeCredential,
} from "@alldots/data/testSupport";
import { backendPid, holdTableWrites, waitForBackendBlockedBy } from "@alldots/data/testSupport/lockWaits";
import {
  allowLoopbackOutboundForTests,
  startHttpContractServer,
  type McpContractServer,
} from "@alldots/data/testSupport/mcpContractServers";
import type { ModuleRegistry } from "@alldots/module-registry";
import { AGENT_TASK_NAMES, CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import type * as AlldotsData from "@alldots/data";
import { createAgentsActionRegistry } from "../actionRegistryComposition.js";
import { mcpModelToolName } from "../agentSessionComposition.js";
import { createAgentRunTask, createRunAgentForHeartbeats } from "../agentRunTasks.js";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { systemPromptOf } from "./transcriptContext.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

/**
 * While set, a run read on the pool `from` goes through `to`, so that a case knows which backend it is. A read on a
 * transaction's own client stays on it.
 */
const runReads = vi.hoisted((): { from?: Pool; to?: Pool } => ({}));

vi.mock("@alldots/data", async (importOriginal) => {
  const actual = await importOriginal<typeof AlldotsData>();
  return {
    ...actual,
    getAgentRun: (...[client, ...rest]: Parameters<typeof actual.getAgentRun>) =>
      actual.getAgentRun(client === runReads.from ? (runReads.to ?? client) : client, ...rest),
  };
});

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
let viewerId: string;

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

/** The one request of the run that waits for the owner's decision. */
async function pendingRequestOf(run: StoredRun): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM approval_requests WHERE tenant_id = $1 AND agent_run_id = $2 AND status = 'pending'",
    [spaceId, run.id],
  );
  expect(rows).toHaveLength(1);
  const [request] = rows;
  if (!request) throw new Error("The call was not held for approval");
  return request.id;
}

async function decideAsOwner(
  approvalRequestId: string,
  decision: "approved" | "rejected",
  userId: string = ownerId,
): Promise<void> {
  await runInSpace(spaceId, { userId, role: "owner", ownerOnly: true }, () =>
    withTransaction(pool, (client) =>
      decideAndEnqueueApprovalRequest(client, { approvalRequestId, decision, decidedByUserId: userId }),
    ),
  );
}

/** Runs the queued jobs that carry out approved requests. */
async function executeApproved(): Promise<void> {
  const execute = createCoreTaskList(
    pool,
    createActionRegistry(),
    undefined,
    undefined,
    undefined,
    registry,
    undefined,
    replayApprovedGenericOperation,
  )[CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE];
  if (!execute) throw new Error("Missing approval handler");
  await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE]: execute } });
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
  ({ id: viewerId } = await newUser());
  spaceId = await createSeededSpace(pool, { ownerUserId: ownerId, name: "Shared" });
  // Raw SQL: an accepted invitation without its mail round trip.
  await admin.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'editor', 'active'), ($1, $3, 'viewer', 'active')",
    [spaceId, editorId, viewerId],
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

describe("the continuation after an approval outcome in a space", () => {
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

describe("what the members read of the run that continues after an approval outcome", () => {
  const RUN_TASK = "Automatic follow-up";
  /** The run that asked for the approval, the older one of a project's two. */
  const ASKING_ROW = { messageId: null, title: "Household" };
  const members = () => [
    { userId: editorId, role: "editor" as const },
    { userId: viewerId, role: "viewer" as const },
  ];

  interface Asked {
    project: string;
    itemId: string;
    /** Part of the item's name, which the result of the approved deletion holds. */
    marker: string;
    threadId: string;
    requestId: string;
  }

  /** A finished run whose agent asked to delete an item. */
  async function askToDelete(): Promise<Asked> {
    const marker = randomUUID();
    const tasks = await databaseId("tasks");
    const item = await runInTenant(spaceId, () =>
      createChokePoint(pool).createItem({ databaseId: tasks, properties: { name: `Marker ${marker}` } }),
    );
    const project = await createProject();
    const heartbeat = await createAgentHeartbeat(project);
    await fireAsEditor(heartbeat);
    await work(gatewayFor([toolCall("item_delete", { itemId: item.id }), fauxAssistantMessage("Asked")]));
    const run = await onlyRunOf(heartbeat);
    return { project, itemId: item.id, marker, threadId: run.thread_id, requestId: await pendingRequestOf(run) };
  }

  const outcomes = [
    {
      kind: "executed",
      title: "Approved action carried out",
      decide: async ({ requestId }: Asked) => {
        await decideAsOwner(requestId, "approved");
        await executeApproved();
      },
    },
    {
      kind: "rejected",
      title: "Action rejected",
      decide: ({ requestId }: Asked) => decideAsOwner(requestId, "rejected"),
    },
    {
      kind: "conflict",
      title: "Approved action could not be carried out",
      decide: async ({ requestId, itemId, marker }: Asked) => {
        await decideAsOwner(requestId, "approved");
        const tasks = await databaseId("tasks");
        await runInTenant(spaceId, () =>
          createChokePoint(pool).updateItem({
            databaseId: tasks,
            itemId,
            propertiesPatch: { name: `Renamed ${marker}` },
          }),
        );
        await executeApproved();
      },
    },
  ];

  /** Every text of the request's stored execution result that is long enough to tell something. */
  async function resultTextsOf(requestId: string): Promise<string[]> {
    const { rows } = await admin.query<{ result: unknown }>(
      "SELECT execution_result_jsonb AS result FROM approval_requests WHERE id = $1",
      [requestId],
    );
    const textsOf = (value: unknown): string[] => {
      if (typeof value === "string") return value.length > 5 ? [value] : [];
      return typeof value === "object" && value !== null ? Object.values(value).flatMap(textsOf) : [];
    };
    return textsOf(rows);
  }

  async function continuationOf(threadId: string): Promise<{ runId: string; messageId: string }> {
    const { rows } = await admin.query<{ run_id: string; message_id: string }>(
      `SELECT r.id AS run_id, m.id AS message_id
         FROM agent_runs r JOIN semp_messages m ON m.agent_run_id = r.id AND m.role = 'assistant'
        WHERE r.thread_id = $1 AND r.unit = 'session'`,
      [threadId],
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (!row) throw new Error("The outcome was not answered by a run");
    return { runId: row.run_id, messageId: row.message_id };
  }

  /** What the run detail route takes from the data layer, for the whole run or one reply. */
  function readDetail(member: ReturnType<typeof members>[number], runId: string, messageId?: string) {
    return runInSpace(spaceId, member, () =>
      withTransaction(pool, async (client) => {
        const run = await getAgentRun(client, runId);
        if (!run) throw new Error("The member does not see the run");
        const resolved = messageId === undefined ? undefined : await resolveAgentRunReply(client, run, messageId, "en");
        const reply = resolved?.kind === "reply" ? resolved.reply : undefined;
        expect(reply?.messageId).toBe(messageId);
        return { ...run, ...(await getAgentRunDetail(client, run, undefined, reply)) };
      }),
    );
  }

  /** The project's run list as the route answers it to the viewer. */
  async function listAsViewer(project: string): Promise<unknown> {
    const { body } = await runInSpace(spaceId, { userId: viewerId, role: "viewer" }, () =>
      createListAgentRunsRouteHandler(pool)({
        identity: { user: { id: viewerId, locale: "en" } },
        req: { url: `/api/agent-runs?projectItemId=${project}` },
      }),
    );
    return body;
  }

  it.each(outcomes)(
    "holds nothing of an outcome that is $kind, which the model and the durable event get in full",
    async ({ kind, title, decide }) => {
      const asked = await askToDelete();
      await decide(asked);
      const prompts: string[] = [];
      await work(
        gatewayFor([
          (context) => {
            prompts.push(JSON.stringify(context.messages));
            return fauxAssistantMessage("Noted");
          },
        ]),
      );
      const { runId, messageId } = await continuationOf(asked.threadId);

      const resultTexts = await resultTextsOf(asked.requestId);
      // Only a rejected request was never replayed; the result of a deletion is the deleted item.
      expect(resultTexts.length > 0).toBe(kind !== "rejected");
      expect(resultTexts.includes(`Marker ${asked.marker}`)).toBe(kind === "executed");
      const list = await listAsViewer(asked.project);
      expect(list).toMatchObject({ rows: [{ id: runId, messageId, title }, ASKING_ROW] });
      const answers: unknown[] = [list];
      for (const member of members()) {
        for (const scope of [undefined, messageId]) {
          const detail = await readDetail(member, runId, scope);
          expect(detail).toMatchObject({ task: RUN_TASK, title: scope === undefined ? RUN_TASK : title });
          answers.push(detail);
        }
      }
      const told = JSON.stringify(answers);
      const hidden = [...resultTexts, asked.marker, asked.itemId, "Approval outcome", "approval-outcome-data"];
      expect(hidden.filter((text) => told.includes(text))).toEqual([]);
      const events = await runInTenant(spaceId, () => listAgentRunEvents(pool, runId));
      const stored = JSON.stringify(events.filter((event) => event.kind === "user_message"));
      expect(prompts).toHaveLength(1);
      for (const text of [prompts[0], stored]) {
        expect(text).toContain(`Approval outcome: ${kind}.`);
        expect(resultTexts.filter((part) => !text?.includes(part))).toEqual([]);
      }
    },
  );

  it("shows the viewer the neutral title while the run has no reply yet", async () => {
    const asked = await askToDelete();
    await decideAsOwner(asked.requestId, "approved");
    await executeApproved();
    const blocker = await admin.connect();
    let working: Promise<void> | undefined;
    try {
      await blocker.query("BEGIN");
      // Stops the run at its first event, before its reply names it.
      await blocker.query("LOCK TABLE agent_run_events IN SHARE MODE");
      working = work(gatewayFor([fauxAssistantMessage("Noted")]));
      await waitForBackendBlockedBy(admin, await backendPid(blocker));

      expect(await listAsViewer(asked.project)).toMatchObject({
        rows: [{ messageId: null, title: RUN_TASK, displayStatus: "running" }, ASKING_ROW],
      });
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await working;
    }
    const continuation = await continuationOf(asked.threadId);
    expect(await listAsViewer(asked.project)).toMatchObject({
      rows: [
        { id: continuation.runId, messageId: continuation.messageId, title: "Approved action carried out" },
        ASKING_ROW,
      ],
    });
  });

  it("shows the viewer the neutral title of a run that failed before its turn started", async () => {
    const asked = await askToDelete();
    await decideAsOwner(asked.requestId, "approved");
    await executeApproved();

    await work({
      ...gatewayFor([]),
      get model(): never {
        throw new Error("no model");
      },
    });

    expect(await listAsViewer(asked.project)).toMatchObject({
      rows: [{ messageId: null, title: RUN_TASK, displayStatus: "error" }, ASKING_ROW],
    });
  });
});

describe("a transfer of the space's ownership while its agent writes", () => {
  const transfer = (from: string, to: string) =>
    runAsSystem("spaceAgentRun.test", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: from, newOwnerUserId: to }),
    );

  interface Signal {
    promise: Promise<void>;
    resolve: () => void;
  }

  function signal(): Signal {
    let resolve = (): void => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  afterEach(async () => {
    // An executed approval queues a continuation, which would answer in the next test.
    await work(gatewayFor([fauxAssistantMessage("Noted")]));
    const { rows } = await admin.query<{ user_id: string }>(
      "SELECT user_id FROM tenant_memberships WHERE tenant_id = $1 AND role = 'owner'",
      [spaceId],
    );
    if (rows[0]?.user_id === editorId) await transfer(editorId, ownerId);
  });

  interface FailingRun {
    /** What the run's owner is told of: the source of the problem. */
    source: () => Promise<string>;
    problem: { kind: string };
    /** Ends with the run closed as failed; `beforeClose` runs while the run is still open. */
    close: (beforeClose?: () => Promise<void>) => Promise<unknown>;
    runs: () => Promise<Array<{ status: string }>>;
  }

  const NO_MODEL: GatewayModel = {
    ...gatewayFor([]),
    get model(): never {
      throw new Error("no model");
    },
  };

  const nothing = async (): Promise<void> => undefined;

  const failingModel = (beforeClose: () => Promise<void>) =>
    gatewayFor([
      async () => {
        await beforeClose();
        return MODEL_ERROR;
      },
    ]);

  const runById = async (id: string) =>
    (await admin.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [id])).rows;

  const openRun = async (): Promise<string> => {
    const project = await createProject();
    const run = await runInTenant(spaceId, () =>
      createAgentRun(pool, { projectItemId: project, triggeredBy: "supervisor", task: "Plan" }),
    );
    return run.id;
  };

  /** Hands a task to the agent of another project, whose session does `turn` and then answers. */
  const delegate = async (supervisorRunId: string, targetProjectItemId: string, turn: () => Promise<void>) => {
    const delegations = new DelegationRegistry(pool);
    try {
      return await runInTenant(spaceId, () =>
        delegations.delegate({
          supervisorRunId,
          targetProjectItemId,
          task: "Shop",
          createAgentSession: () => ({
            async *messages() {
              yield { kind: "turn_start" };
              await turn();
              yield { kind: "message", text: "Bought" };
              yield { kind: "turn_end" };
            },
          }),
        }),
      );
    } finally {
      delegations.clear();
    }
  };

  async function delegatedRunOf(supervisorRunId: string): Promise<StoredRun> {
    const { rows } = await admin.query<StoredRun>("SELECT * FROM agent_runs WHERE parent_run_id = $1", [
      supervisorRunId,
    ]);
    const [run] = rows;
    if (!run || rows.length > 1) throw new Error("Expected one delegated run");
    return run;
  }

  /** The open runs of the space, and those of them that no transaction has locked. */
  async function openRuns(): Promise<{ open: string[]; unlocked: string[] }> {
    const query = "SELECT id FROM agent_runs WHERE tenant_id = $1 AND status = 'running' ORDER BY id";
    const { rows: open } = await admin.query<{ id: string }>(query, [spaceId]);
    const { rows: unlocked } = await admin.query<{ id: string }>(`${query} FOR UPDATE SKIP LOCKED`, [spaceId]);
    return { open: open.map(({ id }) => id), unlocked: unlocked.map(({ id }) => id) };
  }

  const failingRuns: Array<{ title: string; prepare: () => Promise<FailingRun> }> = [
    {
      title: "the last attempt of a heartbeat run",
      prepare: async () => {
        const heartbeat = await createAgentHeartbeat(await createProject());
        await fireAsEditor(heartbeat, 1);
        return {
          source: async () => heartbeat,
          problem: { kind: "agentHeartbeat" },
          close: (beforeClose = nothing) => work(failingModel(beforeClose)),
          runs: () => runsOf(heartbeat),
        };
      },
    },
    {
      title: "the run of a continuation and its reply",
      prepare: async () => {
        const { threadId, assistantMessageId } = await queuedContinuation();
        return {
          source: async () => assistantMessageId,
          problem: { kind: "reply" },
          close: (beforeClose = nothing) => work(failingModel(beforeClose)),
          runs: async () =>
            (
              await admin.query<{ status: string }>(
                "SELECT status FROM agent_runs WHERE thread_id = $1 AND unit = 'session'",
                [threadId],
              )
            ).rows,
        };
      },
    },
    {
      title: "a run whose session could not be composed",
      prepare: async () => {
        const agentRunId = await openRun();
        const task = createAgentRunTask(pool, registry, NO_MODEL, createInFlightAgentRuns());
        return {
          source: async () => agentRunId,
          problem: { kind: "agentRun" },
          close: async (beforeClose = nothing) => {
            await beforeClose();
            await expect(runInTenant(spaceId, async () => task({ agentRunId }, { job: { id: "1" } }))).rejects.toThrow(
              "no model",
            );
          },
          runs: () => runById(agentRunId),
        };
      },
    },
    {
      title: "a run the startup repair finds",
      prepare: async () => {
        const agentRunId = await openRun();
        // The repair pairs the call before it closes the run, which locks the run first.
        await runInTenant(spaceId, () =>
          insertAgentRunEvent(pool, agentRunId, "tool_use", {
            kind: "tool_use",
            toolCallId: "call_1",
            name: "item.query",
          }),
        );
        return {
          source: async () => agentRunId,
          problem: { kind: "agentRun" },
          close: async (beforeClose = nothing) => {
            await beforeClose();
            await repairInterruptedRuns(pool);
          },
          runs: () => runById(agentRunId),
        };
      },
    },
    {
      title: "a delegated run",
      prepare: async () => {
        const supervisorRunId = await openRun();
        const targetProjectItemId = await createProject();
        return {
          source: async () => (await delegatedRunOf(supervisorRunId)).id,
          problem: { kind: "agentRun" },
          close: (beforeClose = nothing) =>
            expect(
              delegate(supervisorRunId, targetProjectItemId, async () => {
                await beforeClose();
                throw new Error("the turn failed");
              }),
            ).rejects.toThrow("the turn failed"),
          runs: async () => [await delegatedRunOf(supervisorRunId)],
        };
      },
    },
  ];

  it.each(failingRuns)("waits for the close of $title and takes its problem over", async ({ prepare }) => {
    const { source, problem, close, runs } = await prepare();
    // The close stops at its notification, with the run already written.
    const held = await holdTableWrites(admin, "notifications");
    let closing: Promise<unknown> | undefined;
    let transferring: Promise<void> | undefined;
    try {
      closing = close();
      const closer = await waitForBackendBlockedBy(admin, held.pid);
      transferring = transfer(ownerId, editorId);
      await waitForBackendBlockedBy(admin, closer);
    } finally {
      await held.release();
      await Promise.all([closing, transferring]);
    }

    expect(await runs()).toEqual([expect.objectContaining({ status: "error" })]);
    expect(await problemsOfSource(await source())).toEqual([{ user_id: editorId, ...problem }]);
  });

  it.each(failingRuns)("makes the close of $title wait for it without a lock on a run", async ({ prepare }) => {
    const { source, problem, close, runs } = await prepare();
    const [failing, transferWaits] = [signal(), signal()];
    // The transfer stops at the requests, with the memberships locked and the runs still to come.
    const held = await holdTableWrites(admin, "approval_requests");
    let closing: Promise<unknown> | undefined;
    let transferring: Promise<void> | undefined;
    try {
      closing = close(async () => {
        failing.resolve();
        await transferWaits.promise;
      });
      await failing.promise;
      transferring = transfer(ownerId, editorId);
      const transferPid = await waitForBackendBlockedBy(admin, held.pid);
      transferWaits.resolve();
      await waitForBackendBlockedBy(admin, transferPid);
      const { open, unlocked } = await openRuns();
      expect(open).not.toEqual([]);
      expect(unlocked).toEqual(open);
    } finally {
      transferWaits.resolve();
      await held.release();
      await Promise.all([closing, transferring]);
    }

    expect(await runs()).toEqual([expect.objectContaining({ status: "error" })]);
    expect(await problemsOfSource(await source())).toEqual([{ user_id: editorId, ...problem }]);
  });

  it.each(failingRuns)("closes $title although Postgres ends the first try for a deadlock", async ({ prepare }) => {
    const { source, problem, close, runs } = await prepare();
    // A sequence keeps its value when the first try is rolled back.
    await admin.query("CREATE SEQUENCE deadlock_tries");
    await admin.query(`
      CREATE FUNCTION end_first_try() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF nextval('public.deadlock_tries') = 1 THEN
          RAISE EXCEPTION 'deadlock detected' USING ERRCODE = 'deadlock_detected';
        END IF;
        RETURN NEW;
      END $$`);
    await admin.query(
      "CREATE TRIGGER end_first_try BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION end_first_try()",
    );
    let tries: string | undefined;
    try {
      await close();
      const { rows } = await admin.query<{ last_value: string }>("SELECT last_value FROM deadlock_tries");
      tries = rows[0]?.last_value;
    } finally {
      await admin.query("DROP TRIGGER end_first_try ON notifications");
      await admin.query("DROP FUNCTION end_first_try()");
      await admin.query("DROP SEQUENCE deadlock_tries");
    }

    expect(Number(tries)).toBeGreaterThan(1);
    expect(await runs()).toEqual([expect.objectContaining({ status: "error" })]);
    expect(await problemsOfSource(await source())).toEqual([{ user_id: ownerId, ...problem }]);
  });

  it("makes a delegated run wait for it without a lock on the supervisor's run, for the new owner", async () => {
    const supervisorRunId = await openRun();
    const targetProjectItemId = await createProject();
    const held = await holdTableWrites(admin, "approval_requests");
    let transferring: Promise<void> | undefined;
    let delegating: ReturnType<typeof delegate> | undefined;
    try {
      transferring = transfer(ownerId, editorId);
      const transferPid = await waitForBackendBlockedBy(admin, held.pid);
      delegating = delegate(supervisorRunId, targetProjectItemId, nothing);
      await waitForBackendBlockedBy(admin, transferPid);
      const { open, unlocked } = await openRuns();
      expect(open).toContain(supervisorRunId);
      expect(unlocked).toEqual(open);
    } finally {
      await held.release();
      await Promise.all([transferring, delegating]);
    }

    expect(await delegating).toEqual({ ok: true, message: "Bought" });
    expect(await delegatedRunOf(supervisorRunId)).toMatchObject({ actor_user_id: editorId });
  });

  it("waits for a tick whose reply left a failed tool call and takes its problem over", async () => {
    const heartbeat = await createAgentHeartbeat(await createProject());
    await fireAsEditor(heartbeat);
    // The tick stops at its message, with the run already written.
    const held = await holdTableWrites(admin, "semp_messages");
    let working: Promise<void> | undefined;
    let transferring: Promise<void> | undefined;
    try {
      working = work(
        gatewayFor([toolCall("item_get", { itemId: randomUUID() }), fauxAssistantMessage("Could not read it")]),
      );
      const closer = await waitForBackendBlockedBy(admin, held.pid);
      transferring = transfer(ownerId, editorId);
      await waitForBackendBlockedBy(admin, closer);
    } finally {
      await held.release();
      await Promise.all([working, transferring]);
    }

    expect(await onlyRunOf(heartbeat)).toMatchObject({ status: "done", actor_user_id: editorId });
    expect(await problemsOfSource(heartbeat)).toEqual([{ user_id: editorId, kind: "agentHeartbeat" }]);
  });

  async function createTask(): Promise<string> {
    const tasks = await databaseId("tasks");
    const item = await runInTenant(spaceId, () =>
      createChokePoint(pool).createItem({ databaseId: tasks, properties: { name: "Old list" } }),
    );
    return item.id;
  }

  async function isTrashed(itemId: string): Promise<boolean> {
    const { rows } = await admin.query("SELECT 1 FROM items WHERE id = $1 AND deleted_at IS NOT NULL", [itemId]);
    return rows.length === 1;
  }

  /** The users the run's requests name, and the ones told since it started that a request of the space waits. */
  async function approvalsOf(run: StoredRun): Promise<{ requested: string[]; told: string[] }> {
    const { rows: requested } = await admin.query<{ user_id: string }>(
      `SELECT payload #>> '{actor,userId}' AS user_id FROM approval_requests
        WHERE tenant_id = $1 AND agent_run_id = $2`,
      [spaceId, run.id],
    );
    const { rows: told } = await admin.query<{ user_id: string }>(
      `SELECT user_id FROM notifications
        WHERE tenant_id = $1 AND kind = 'approval_pending' AND resolved_at IS NULL
          AND created_at >= (SELECT started_at FROM agent_runs WHERE id = $2)`,
      [spaceId, run.id],
    );
    return { requested: requested.map((row) => row.user_id), told: told.map((row) => row.user_id) };
  }

  /** The new owner's approval executes the request; before it the item is untouched. */
  async function expectApprovalTrashes(run: StoredRun, itemId: string): Promise<void> {
    expect(await isTrashed(itemId)).toBe(false);
    const requestId = await pendingRequestOf(run);
    await decideAsOwner(requestId, "approved", editorId);
    await executeApproved();
    const { rows } = await admin.query<{ execution_status: string }>(
      "SELECT execution_status FROM approval_requests WHERE id = $1",
      [requestId],
    );
    expect(rows).toEqual([{ execution_status: "succeeded" }]);
    expect(await isTrashed(itemId)).toBe(true);
  }

  it("takes over the request of a destructive call that is being stored, and executes it once approved", async () => {
    const itemId = await createTask();
    const heartbeat = await createAgentHeartbeat(await createProject());
    await fireAsEditor(heartbeat);
    // The call stops at its request, with the owner already held.
    const held = await holdTableWrites(admin, "approval_requests");
    let working: Promise<void> | undefined;
    let transferring: Promise<void> | undefined;
    try {
      working = work(gatewayFor([toolCall("item_delete", { itemId }), fauxAssistantMessage("Asked")]));
      const callerPid = await waitForBackendBlockedBy(admin, held.pid);
      transferring = transfer(ownerId, editorId);
      await waitForBackendBlockedBy(admin, callerPid);
    } finally {
      await held.release();
      await Promise.all([working, transferring]);
    }

    const run = await onlyRunOf(heartbeat);
    expect(await approvalsOf(run)).toEqual({ requested: [editorId], told: [editorId] });
    await expectApprovalTrashes(run, itemId);
  });

  it("holds a destructive call until it has committed, which then asks the new owner", async () => {
    const itemId = await createTask();
    const heartbeat = await createAgentHeartbeat(await createProject());
    await fireAsEditor(heartbeat);
    const callPool = await createRuntimeRolePool(admin, "alldots_data", { max: 1 });
    const callPid = await runInTenant(spaceId, async () => {
      const client = await callPool.connect();
      try {
        return await backendPid(client);
      } finally {
        client.release();
      }
    });
    // The transfer stops at its last write, with the roles and the runs already changed.
    const held = await holdTableWrites(admin, "project_mcp_grants");
    const [calling, transferWaits] = [signal(), signal()];
    let transferring: Promise<void> | undefined;
    let working: Promise<void> | undefined;
    const afterCall: unknown[] = [];
    try {
      working = work(
        gatewayFor([
          async () => {
            calling.resolve();
            await transferWaits.promise;
            return toolCall("item_delete", { itemId });
          },
          async (context) => {
            await transferring;
            afterCall.push(
              JSON.stringify(context.messages.at(-1)).includes("owner_violation"),
              await isTrashed(itemId),
            );
            return fauxAssistantMessage("Asked");
          },
        ]),
      );
      await calling.promise;
      transferring = transfer(ownerId, editorId);
      const transferPid = await waitForBackendBlockedBy(admin, held.pid);
      // The call starts by reading its run. The run's own delta and event writes wait for the transfer too, on other
      // connections, so the wait is for this one.
      Object.assign(runReads, { from: pool, to: callPool });
      transferWaits.resolve();
      await vi.waitFor(
        async () => {
          const { rows } = await admin.query("SELECT 1 WHERE $1::int = ANY(pg_blocking_pids($2))", [
            transferPid,
            callPid,
          ]);
          expect(rows).toHaveLength(1);
        },
        { timeout: 20_000 },
      );
    } finally {
      transferWaits.resolve();
      await held.release();
      await Promise.all([transferring, working]);
      Object.assign(runReads, { from: undefined, to: undefined });
      await callPool.end();
    }

    expect(afterCall).toEqual([false, false]);
    const run = await onlyRunOf(heartbeat);
    expect(await approvalsOf(run)).toEqual({ requested: [editorId], told: [editorId] });
    await expectApprovalTrashes(run, itemId);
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
    const requestId = await pendingRequestOf(await onlyRunOf(heartbeat));
    expect(contract.getLastToolCall()).not.toMatchObject({ arguments: { query: "squash" } });

    await decideAsOwner(requestId, "approved");
    await executeApproved();

    expect(contract.getLastToolCall()).toMatchObject({ name: "search_web", arguments: { query: "squash" } });
    expect(contract.getObservedCredential()).toBe(TOKEN);
    const executed = await admin.query("SELECT execution_status FROM approval_requests WHERE id = $1", [requestId]);
    expect(executed.rows).toEqual([{ execution_status: "succeeded" }]);
  });
});
