import "../../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import type { ModuleRegistry } from "@alldots/module-registry";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant } from "@alldots/shared";
import { resolveModuleAgentToolsForRun } from "../../agentTools/moduleAgentTools.js";
import {
  createAgentRun,
  finishAgentRun,
  finishAgentRunWithErrorNotification,
  getAgentRunsOfHandoffs,
} from "../../agentRuns/agentRunsStore.js";
import { createUser } from "../../auth/usersStore.js";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { softDeleteItem } from "../../chokePoint/itemsStore.js";
import { withTransaction } from "../../db/pool.js";
import { loadFullModuleRegistry } from "../../manifest/fullModuleRegistry.js";
import { createHeartbeat } from "../../scheduler/schedulerStore.js";
import { createSempChatThread } from "../../sempThreads/sempThreadsStore.js";
import { createSpace } from "../../tenancy/createSpace.js";
import { setMembershipRole } from "../../tenancy/membershipsStore.js";
import { provisionTenant } from "../../tenancy/provisionTenant.js";
import { transferSpaceOwnership } from "../../tenancy/spaceMembers.js";
import { setAppModulesForTest } from "../../testSupport/appModuleFixtures.js";
import { holdTransaction } from "../../testSupport/heldTransaction.js";
import { waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import {
  createSpaceAgentRunGetTool,
  createSpaceAgentRunStartTool,
  createSpaceProjectListTool,
  type SpaceHandoffTool,
  type SpaceHandoffToolResult,
} from "../sempSpaceHandoffTools.js";
import { handleSempSpaceHandoffReportTask } from "../sempSpaceHandoffReport.js";
import { getOrCreateTickThread } from "../sempTickThreadStore.js";

const SETUP_TIMEOUT_MS = 180_000;
const HANDOFF_TOOLS = ["space.project.list", "space.agentRun.start", "space.agentRun.get"];
const NOT_A_CHAT = { error: true, result: "Shared projects are reached only from a Semp chat" };
const REFUSED = { error: true, result: "Project not found among the shared projects the user owns" };

let admin: Pool;
let pool: Pool;
let registry: ModuleRegistry;
let owner: { userId: string; tenantId: string };
let editor: { userId: string; tenantId: string };
/** Owned by `owner`, `editor` is its editor. */
let spaceId: string;
/** Owned by `editor`, `owner` is its editor. */
let foreignSpaceId: string;
let project: string;
let foreignProject: string;

function inTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, work);
}

async function newUser(): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const user = await createUser(admin, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId };
}

async function newSpace(ownerUserId: string, editorUserId: string, name: string): Promise<string> {
  const id = await createSpace(pool, { ownerUserId, name });
  // Raw SQL: an accepted invitation without its mail round trip.
  await admin.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'editor', 'active')",
    [id, editorUserId],
  );
  return id;
}

function moduleDatabaseId(tenantId: string, moduleId: string): Promise<string> {
  return inTenant(tenantId, async () => {
    const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
    if (!database) throw new Error(`Missing ${moduleId} database`);
    return database.id;
  });
}

async function newProject(tenantId: string, name: string): Promise<string> {
  const databaseId = await moduleDatabaseId(tenantId, "projects");
  const item = await inTenant(tenantId, () => createChokePoint(pool).createItem({ databaseId, properties: { name } }));
  return item.id;
}

async function trash(tenantId: string, itemId: string): Promise<void> {
  const databaseId = await moduleDatabaseId(tenantId, "projects");
  await inTenant(tenantId, () => createChokePoint(pool).softDeleteItem(databaseId, itemId));
}

interface Chat {
  threadId: string;
  runId: string;
}

/** A run on a chat thread of the user's personal tenant, a fresh one unless `threadId` names it. */
function chatRunOf(user: { userId: string; tenantId: string }, threadId?: string): Promise<Chat> {
  return inTenant(user.tenantId, async () => {
    const thread = threadId ?? (await withTransaction(pool, createSempChatThread));
    const run = await createAgentRun(pool, {
      threadId: thread,
      triggeredBy: "user",
      unit: "session",
      task: "chat",
      userId: user.userId,
    });
    return { threadId: thread, runId: run.id };
  });
}

const call = (create: (pool: Pool) => SpaceHandoffTool, tenantId: string, runId: string, args: unknown) =>
  inTenant(tenantId, () => create(pool)(runId, args));

function start(
  chat: Chat,
  args: { spaceId?: string; projectItemId?: string; task?: string } = {},
  user = owner,
): Promise<SpaceHandoffToolResult> {
  return call(createSpaceAgentRunStartTool, user.tenantId, chat.runId, {
    spaceId,
    projectItemId: project,
    task: "Plan the week",
    ...args,
  });
}

function parsed(outcome: SpaceHandoffToolResult): unknown {
  expect(outcome.error).toBe(false);
  return JSON.parse(outcome.result);
}

async function started(chat: Chat): Promise<string> {
  const answer = parsed(await start(chat));
  if (typeof answer !== "object" || answer === null || !("handoffId" in answer)) throw new Error("No hand-off");
  if (typeof answer.handoffId !== "string") throw new Error("Malformed hand-off id");
  return answer.handoffId;
}

const get = (chat: Chat, args: { handoffId?: string } = {}) =>
  call(createSpaceAgentRunGetTool, owner.tenantId, chat.runId, args);

interface StoredHandoff {
  id: string;
  tenant_id: string;
  thread_id: string;
  space_tenant_id: string;
  project_item_id: string;
  agent_run_id: string | null;
  state: string;
  finished: boolean;
}

async function handoffs(): Promise<StoredHandoff[]> {
  const { rows } = await admin.query<StoredHandoff>(
    `SELECT id, tenant_id, thread_id, space_tenant_id, project_item_id, agent_run_id, state,
            finished_at IS NOT NULL AS finished FROM semp_space_handoffs ORDER BY created_at`,
  );
  return rows;
}

async function runsOfSpaces(): Promise<{ id: string; handoff_id: string | null }[]> {
  const { rows } = await admin.query<{ id: string; handoff_id: string | null }>(
    "SELECT id, handoff_id FROM agent_runs WHERE tenant_id = ANY($1::uuid[])",
    [[spaceId, foreignSpaceId]],
  );
  return rows;
}

async function runIdOf(handoffId: string): Promise<string> {
  const run = (await inTenant(spaceId, () => getAgentRunsOfHandoffs(pool, [handoffId]))).get(handoffId);
  if (!run) throw new Error("The hand-off has no run");
  return run.id;
}

interface QueuedJob {
  task: string;
  payload: unknown;
  queue_name: string | null;
  max_attempts: number;
}

async function jobs(): Promise<QueuedJob[]> {
  const { rows } = await admin.query<QueuedJob>(
    `SELECT t.identifier AS task, j.payload, q.queue_name, j.max_attempts
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
       LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
      WHERE t.identifier = ANY($1::text[]) ORDER BY j.id`,
    [["agentRun", CORE_TASK_NAMES.SEMP_SPACE_HANDOFF_REPORT]],
  );
  return rows;
}

const reportJobs = async () => (await jobs()).filter((job) => job.task === CORE_TASK_NAMES.SEMP_SPACE_HANDOFF_REPORT);

const report = (handoffId: string) => inTenant(spaceId, () => handleSempSpaceHandoffReportTask(pool, { handoffId }));

async function messagesOf(threadId: string): Promise<{ role: string; system_key: string; system_params: unknown }[]> {
  const { rows } = await admin.query<{ role: string; system_key: string; system_params: unknown }>(
    "SELECT role, system_key, system_params FROM semp_messages WHERE thread_id = $1 ORDER BY created_at",
    [threadId],
  );
  return rows;
}

/** The hand-off messages of every tenant. */
async function outcomeCount(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM semp_messages WHERE system_key LIKE 'handoff.%'",
  );
  return rows[0]?.n ?? 0;
}

const finish = (agentRunId: string, result: string | null) =>
  inTenant(spaceId, () => finishAgentRun(pool, agentRunId, "done", result));

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  registry = await loadFullModuleRegistry();
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  owner = await newUser();
  editor = await newUser();
  spaceId = await newSpace(owner.userId, editor.userId, "Household");
  foreignSpaceId = await newSpace(editor.userId, owner.userId, "Elsewhere");
  project = await newProject(spaceId, "Garden");
  foreignProject = await newProject(foreignSpaceId, "Attic");
}, SETUP_TIMEOUT_MS);

beforeEach(async () => {
  await admin.query("DELETE FROM semp_space_handoffs");
  await admin.query("DELETE FROM graphile_worker._private_jobs");
  // Between tests nobody holds a run of the spaces.
  await admin.query("DELETE FROM agent_runs WHERE tenant_id = ANY($1::uuid[])", [[spaceId, foreignSpaceId]]);
});

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

describe("space.project.list", () => {
  it("lists the live projects of the owned space and nothing of a space where the person is an editor", async () => {
    const trashed = await newProject(spaceId, "Old shed");
    await trash(spaceId, trashed);
    const chat = await chatRunOf(owner);

    const answer = await call(createSpaceProjectListTool, owner.tenantId, chat.runId, {});

    expect(parsed(answer)).toEqual({
      spaces: [
        {
          id: spaceId,
          name: "Household",
          projects: expect.arrayContaining([{ id: project, name: "Garden" }]),
        },
      ],
    });
    expect(answer.result).not.toContain(trashed);
    expect(answer.result).not.toContain(foreignProject);
  });

  it("leaves out the system project of an app module the space has switched off, which start refuses", async () => {
    // Raw SQL: no space is seeded with an app module's system project.
    const own = await admin.query(
      "UPDATE databases SET owner_project_item_id = $2 WHERE tenant_id = $1 AND owner_module_id = 'transcripts'",
      [spaceId, project],
    );
    expect(own.rowCount).toBe(1);
    const chat = await chatRunOf(owner);
    const listed = async () => (await call(createSpaceProjectListTool, owner.tenantId, chat.runId, {})).result;
    try {
      await setAppModulesForTest(pool, spaceId, { transcripts: false });
      expect(await listed()).not.toContain(project);
      expect(await start(chat)).toEqual(REFUSED);
      expect(await runsOfSpaces()).toEqual([]);

      await setAppModulesForTest(pool, spaceId, { transcripts: true });
      expect(await listed()).toContain(project);
      await started(chat);
    } finally {
      await admin.query(
        "UPDATE databases SET owner_project_item_id = NULL WHERE tenant_id = $1 AND owner_module_id = 'transcripts'",
        [spaceId],
      );
    }
  });
});

describe("space.agentRun.start", () => {
  it("records the hand-off and queues one run of the space with the owner as actor on the space's agent lane", async () => {
    const chat = await chatRunOf(owner);

    const handoffId = await started(chat);

    const runId = await runIdOf(handoffId);
    expect(await handoffs()).toEqual([
      {
        id: handoffId,
        tenant_id: owner.tenantId,
        thread_id: chat.threadId,
        space_tenant_id: spaceId,
        project_item_id: project,
        agent_run_id: runId,
        state: "running",
        finished: false,
      },
    ]);
    const { rows } = await admin.query<Record<string, unknown>>(
      `SELECT tenant_id, project_item_id, actor_user_id, triggered_by, unit, task, status, thread_id, parent_run_id
         FROM agent_runs WHERE id = $1`,
      [runId],
    );
    expect(rows).toEqual([
      {
        tenant_id: spaceId,
        project_item_id: project,
        actor_user_id: owner.userId,
        triggered_by: "user",
        unit: "invocation",
        task: "Plan the week",
        status: "running",
        thread_id: null,
        parent_run_id: null,
      },
    ]);
    expect(await runsOfSpaces()).toHaveLength(1);
    expect(await jobs()).toEqual([
      {
        task: "agentRun",
        payload: expect.objectContaining({ tenantId: spaceId, payload: { agentRunId: runId } }),
        queue_name: `agent-run:${spaceId}`,
        max_attempts: 1,
      },
    ]);
  });

  it("gives a space not owned, an unknown space, the personal tenant and an unknown or trashed project one refusal that starts nothing", async () => {
    const trashed = await newProject(spaceId, "Trashed");
    await trash(spaceId, trashed);
    const personalProject = await newProject(owner.tenantId, "Personal");
    const chat = await chatRunOf(owner);
    const asEditor = await chatRunOf(editor);

    const answers = [
      await start(chat, { spaceId: foreignSpaceId, projectItemId: foreignProject }),
      await start(asEditor, {}, editor),
      await start(chat, { spaceId: randomUUID() }),
      await start(chat, { spaceId: owner.tenantId, projectItemId: personalProject }),
      await start(chat, { projectItemId: randomUUID() }),
      await start(chat, { projectItemId: trashed }),
      await start(chat, { projectItemId: foreignProject }),
    ];

    for (const answer of answers) expect(answer).toEqual(REFUSED);
    expect(await runsOfSpaces()).toEqual([]);
    expect(await handoffs()).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it.each([
    [
      "the person stops owning the space",
      (client: PoolClient) => setMembershipRole(client, spaceId, owner.userId, "editor"),
    ],
    [
      "the project is trashed",
      (client: PoolClient, databaseId: string, projectItemId: string) =>
        softDeleteItem(client, databaseId, projectItemId),
    ],
  ])("waits for the running transaction in which %s, then refuses", async (_name, change) => {
    const target = await newProject(spaceId, "Raced");
    const databaseId = await moduleDatabaseId(spaceId, "projects");
    const chat = await chatRunOf(owner);
    const held = await holdTransaction(
      (work) => inTenant(spaceId, work),
      pool,
      (client) => change(client, databaseId, target),
    );
    const starting = start(chat, { projectItemId: target });
    try {
      await waitForBackendBlockedBy(admin, held.pid);
    } finally {
      held.release();
    }
    try {
      await held.done;
      expect(await starting).toEqual(REFUSED);
      expect(await runsOfSpaces()).toEqual([]);
      expect(await handoffs()).toEqual([]);
    } finally {
      // The other tests need the owner back.
      await admin.query("UPDATE tenant_memberships SET role = 'owner' WHERE tenant_id = $1 AND user_id = $2", [
        spaceId,
        owner.userId,
      ]);
    }
  });
});

describe("a start whose transaction in the space fails", () => {
  /**
   * The pool with a connection that fails the run's INSERT or a statement after it that starts with `text`, once,
   * before or after it ran. `beforeRecovery` runs when the next connection is taken.
   */
  function poolFailingAt(text: string, when: "before" | "after", beforeRecovery?: () => Promise<void>): Pool {
    let armed = true;
    let recovery = beforeRecovery;
    const failing = (client: PoolClient): PoolClient =>
      new Proxy(client, {
        get(target, prop) {
          if (prop === "query") {
            return async (sql: string, params?: unknown[]) => {
              if (sql.startsWith("INSERT INTO agent_runs")) insertedRun = true;
              const fails = armed && sql.startsWith(text) && insertedRun;
              if (fails) armed = false;
              if (fails && when === "before") throw new Error("connection lost");
              const result = await target.query(sql, params);
              if (fails) throw new Error("connection lost");
              return result;
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    let insertedRun = false;
    return new Proxy(pool, {
      get(target, prop) {
        if (prop === "connect")
          return async () => {
            const run = armed ? undefined : recovery;
            if (run) {
              recovery = undefined;
              await run();
            }
            return failing(await target.connect());
          };
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  const startOn = (failingPool: Pool, chat: Chat) =>
    inTenant(owner.tenantId, () =>
      createSpaceAgentRunStartTool(failingPool)(chat.runId, { spaceId, projectItemId: project, task: "Plan the week" }),
    );

  it("fails and leaves no record, run or job when nothing was committed", async () => {
    const chat = await chatRunOf(owner);

    await expect(startOn(poolFailingAt("INSERT INTO agent_runs", "before"), chat)).rejects.toThrow("connection lost");

    expect(await handoffs()).toEqual([]);
    expect(await runsOfSpaces()).toEqual([]);
    expect(await jobs()).toEqual([]);
  });

  it("leaves no record when the person lost the space before the failure was looked into", async () => {
    const chat = await chatRunOf(owner);
    const losing = poolFailingAt("INSERT INTO agent_runs", "before", () =>
      transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: editor.userId }),
    );
    try {
      await expect(startOn(losing, chat)).rejects.toThrow("connection lost");

      expect(await handoffs()).toEqual([]);
    } finally {
      await transferSpaceOwnership(pool, { spaceId, actorUserId: editor.userId, newOwnerUserId: owner.userId });
    }
  });

  it("answers the hand-off when the commit went through but its answer was lost", async () => {
    const chat = await chatRunOf(owner);

    const answer = await startOn(poolFailingAt("COMMIT", "after"), chat);

    const [run] = await runsOfSpaces();
    expect(parsed(answer)).toEqual({ handoffId: run?.handoff_id });
    expect(await runsOfSpaces()).toHaveLength(1);
    expect(await handoffs()).toEqual([
      expect.objectContaining({ id: run?.handoff_id, agent_run_id: run?.id, state: "running" }),
    ]);
  });
});

describe("space.agentRun.get", () => {
  it("answers the state, then the result or the error of the chat's hand-offs, newest first", async () => {
    const chat = await chatRunOf(owner);
    const first = await started(chat);
    const second = await started(chat);
    expect(parsed(await get(chat, { handoffId: first }))).toMatchObject({
      handoffId: first,
      spaceId,
      projectItemId: project,
      projectName: "Garden",
      state: "running",
      finishedAt: null,
    });

    await finish(await runIdOf(first), "Watered");
    const failed = await runIdOf(second);
    await inTenant(spaceId, () => finishAgentRunWithErrorNotification(pool, failed, "budgetExceeded"));

    expect(parsed(await get(chat, { handoffId: first }))).toMatchObject({ state: "done", result: "Watered" });
    expect(parsed(await get(chat))).toEqual({
      handoffs: [
        expect.objectContaining({ handoffId: second, state: "error", errorCode: "budgetExceeded" }),
        expect.objectContaining({ handoffId: first, state: "done", result: "Watered" }),
      ],
    });
  });

  it("refuses the hand-off of another thread as an unknown one and lists none of it", async () => {
    const chat = await chatRunOf(owner);
    const other = await chatRunOf(owner);
    const handoffId = await started(chat);
    const unknown = randomUUID();

    expect(await get(other, { handoffId })).toEqual({
      error: true,
      result: `Hand-off ${handoffId} not found in this chat`,
    });
    expect(await get(other, { handoffId: unknown })).toEqual({
      error: true,
      result: `Hand-off ${unknown} not found in this chat`,
    });
    expect(parsed(await get(other))).toEqual({ handoffs: [] });
  });

  it("answers at most the ten latest", async () => {
    const chat = await chatRunOf(owner);
    const ids: string[] = [];
    for (let i = 0; i < 11; i += 1) ids.push(await started(chat));

    const answer = parsed(await get(chat));

    expect(answer).toEqual({
      handoffs: ids
        .slice(1)
        .reverse()
        .map((handoffId) => expect.objectContaining({ handoffId })),
    });
  });
});

describe("the report of an ended run", () => {
  it("closes the hand-off, writes one message with the bounded result and adds nothing when it runs again", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    const agentRunId = await runIdOf(handoffId);
    const result = "🌱".repeat(2001);

    await finish(agentRunId, result);

    expect(await reportJobs()).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ tenantId: spaceId, payload: { handoffId } }) }),
    ]);
    await report(handoffId);
    await report(handoffId);
    expect(await messagesOf(chat.threadId)).toEqual([
      {
        role: "system",
        system_key: "handoff.outcome.done",
        system_params: {
          spaceId,
          spaceName: "Household",
          projectItemId: project,
          projectName: "Garden",
          agentRunId,
          result: "🌱".repeat(2000),
        },
      },
    ]);
    expect(await handoffs()).toEqual([
      expect.objectContaining({ state: "done", agent_run_id: agentRunId, finished: true }),
    ]);
  });

  it("writes one message when two reports of a run meet", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    await finish(await runIdOf(handoffId), "Watered");

    await Promise.all([report(handoffId), report(handoffId)]);

    expect(await messagesOf(chat.threadId)).toHaveLength(1);
  });

  it("closes a hand-off whose run ended before its id was stored", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    const agentRunId = await runIdOf(handoffId);
    // Raw SQL: the state between the space's commit and the write of the run's id.
    await admin.query("UPDATE semp_space_handoffs SET state = 'starting', agent_run_id = NULL WHERE id = $1", [
      handoffId,
    ]);
    await inTenant(spaceId, () => finishAgentRunWithErrorNotification(pool, agentRunId, "modelError"));

    await report(handoffId);

    expect(await handoffs()).toEqual([
      expect.objectContaining({ state: "error", agent_run_id: agentRunId, finished: true }),
    ]);
    expect(await messagesOf(chat.threadId)).toEqual([
      expect.objectContaining({
        system_key: "handoff.outcome.error",
        system_params: expect.objectContaining({ errorCode: "modelError" }),
      }),
    ]);
  });

  it("writes nothing while the run is running", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    await report(handoffId);
    expect(await messagesOf(chat.threadId)).toEqual([]);
  });

  it("writes nothing anywhere for a hand-off whose thread was deleted", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    await admin.query("DELETE FROM semp_threads WHERE id = $1", [chat.threadId]);
    await finish(await runIdOf(handoffId), "Watered");
    const before = await outcomeCount();

    await report(handoffId);

    expect(await outcomeCount()).toBe(before);
  });

  it("queues no report for a run without a hand-off", async () => {
    const run = await inTenant(spaceId, () =>
      createAgentRun(pool, { projectItemId: project, triggeredBy: "user", task: "alone" }),
    );
    await finish(run.id, "Done");
    expect(await reportJobs()).toEqual([]);
  });
});

describe("a person who no longer owns the space", () => {
  it("reads nothing of it through the tools, and the report finds no hand-off of the new owner", async () => {
    const chat = await chatRunOf(owner);
    const handoffId = await started(chat);
    const agentRunId = await runIdOf(handoffId);
    await transferSpaceOwnership(pool, { spaceId, actorUserId: owner.userId, newOwnerUserId: editor.userId });
    try {
      await finish(agentRunId, "Watered");
      await report(handoffId);

      expect(await messagesOf(chat.threadId)).toEqual([]);
      const { rows } = await admin.query<{ id: string }>("SELECT id FROM semp_messages WHERE tenant_id = $1", [
        editor.tenantId,
      ]);
      expect(rows).toEqual([]);
      expect(await handoffs()).toEqual([expect.objectContaining({ state: "running", finished: false })]);

      expect(await get(chat, { handoffId })).toEqual({
        error: true,
        result: `Hand-off ${handoffId} not found in this chat`,
      });
      expect(parsed(await get(chat))).toEqual({ handoffs: [] });
      expect(parsed(await call(createSpaceProjectListTool, owner.tenantId, chat.runId, {}))).toEqual({ spaces: [] });
      expect(await start(chat)).toEqual(REFUSED);
    } finally {
      await transferSpaceOwnership(pool, { spaceId, actorUserId: editor.userId, newOwnerUserId: owner.userId });
    }
  });
});

describe("runs that hand nothing off", () => {
  interface Caller {
    tenantId: string;
    runId: string;
    projectItemId: string;
  }

  async function runWith(
    tenantId: string,
    projectItemId: string,
    thread: () => Promise<string | null>,
  ): Promise<Caller> {
    return inTenant(tenantId, async () => {
      const run = await createAgentRun(pool, {
        projectItemId,
        threadId: await thread(),
        triggeredBy: "user",
        task: "look around",
      });
      return { tenantId, runId: run.id, projectItemId };
    });
  }

  const newChatThread = () => withTransaction(pool, createSempChatThread);

  async function offeredTo(caller: Caller): Promise<string[]> {
    const tools = await inTenant(caller.tenantId, () =>
      resolveModuleAgentToolsForRun(pool, registry, caller.runId, caller.projectItemId, undefined, {
        includeApprovalGated: true,
      }),
    );
    return tools.map((tool) => tool.name).filter((name) => name.startsWith("space."));
  }

  it("offers the tools to a run on a chat thread of a personal tenant, a delegated one included", async () => {
    const personalProject = await newProject(owner.tenantId, "Own work");
    const chat = await runWith(owner.tenantId, personalProject, newChatThread);
    const delegated = await inTenant(owner.tenantId, () =>
      createAgentRun(pool, {
        projectItemId: personalProject,
        parentRunId: chat.runId,
        triggeredBy: "supervisor",
        task: "part of it",
      }),
    );

    expect(await offeredTo(chat)).toEqual(HANDOFF_TOOLS);
    expect(await offeredTo({ ...chat, runId: delegated.id })).toEqual(HANDOFF_TOOLS);
  });

  it.each([
    [
      "a heartbeat run",
      async () => {
        const projectItemId = await newProject(owner.tenantId, "Ticking");
        return runWith(owner.tenantId, projectItemId, () =>
          withTransaction(pool, async (client) => {
            const heartbeat = await createHeartbeat(client, {
              projectItemId,
              name: "Daily",
              rule: { kind: "dailyTime", at: "09:00" },
              actionId: "core.agentRun",
            });
            return (await getOrCreateTickThread(client, heartbeat.id)).id;
          }),
        );
      },
    ],
    [
      "a run on an item thread",
      async () => {
        const inboxId = await moduleDatabaseId(owner.tenantId, "inbox");
        return runWith(owner.tenantId, await newProject(owner.tenantId, "Item"), async () => {
          const item = await createChokePoint(pool).createItem({
            databaseId: inboxId,
            properties: { date: "2026-01-01", time: "12:00", text: "question" },
          });
          const { rows } = await pool.query<{ id: string }>(
            "INSERT INTO semp_threads (kind, subject_inbox_item_id) VALUES ('item', $1) RETURNING id",
            [item.id],
          );
          return rows[0]?.id ?? null;
        });
      },
    ],
    [
      "a run without a thread",
      async () => runWith(owner.tenantId, await newProject(owner.tenantId, "Bare"), async () => null),
    ],
    ["a run on a chat thread of a space", async () => runWith(spaceId, project, newChatThread)],
  ])("offers %s none of the tools, and their handlers refuse it", async (_name, make) => {
    const caller = await make();

    expect(await offeredTo(caller)).toEqual([]);
    const { tenantId, runId } = caller;
    const before = await runsOfSpaces();
    expect(await call(createSpaceProjectListTool, tenantId, runId, {})).toEqual(NOT_A_CHAT);
    expect(
      await call(createSpaceAgentRunStartTool, tenantId, runId, { spaceId, projectItemId: project, task: "Work" }),
    ).toEqual(NOT_A_CHAT);
    expect(await call(createSpaceAgentRunGetTool, tenantId, runId, {})).toEqual(NOT_A_CHAT);
    expect(await runsOfSpaces()).toEqual(before);
    expect(await handoffs()).toEqual([]);
  });
});
