import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob, runOnce } from "@alldots/queue";
import { CAPABILITY_IDS, runAsSystem, runInTenant, type AiGatewayClientPort } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestTenant,
  getOrCreateTickThread,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  FakeCalendarProvider,
  remoteEvent,
  runAccountSyncPass,
  syncAccountCalendars,
  syncedEventId,
} from "@alldots/data/testSupport/accountCalendarFixture";
import { backendPid, holdTableWrites, waitForBackendBlockedBy } from "@alldots/data/testSupport/lockWaits";
import {
  ApprovalRequiredError,
  claimSempMessage,
  CORE_AGENT_RUN_ACTION_ID,
  createAgentRun,
  createChainedAgentRun,
  createChokePoint,
  createCollectionMetadataResolver,
  createActionRegistry,
  createCoreTaskList,
  createHeartbeat,
  createPendingApprovalRequest,
  createUser,
  decideAndEnqueueApprovalRequest,
  finishAgentRun,
  finishAgentRunWithErrorNotification,
  finishSempMessageTurn,
  getDatabaseByModuleId,
  getApprovalRequest,
  hashPassword,
  insertAgentRunEvent,
  isGenericOperationApprovalRequestPayload,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  raiseAgentReplyProblem,
  startSempMessageTurn,
  transferSpaceOwnership,
  withTransaction,
  type AgentRunRow,
  type CollectionMetadataResolver,
} from "@alldots/data";
import { createGenericOperationGateway, replayApprovedGenericOperation } from "@alldots/application";
import { createDispatcher } from "../app.js";
import { createAgentGuidanceDriftActionForApi } from "../projectAgentGuidanceComposition.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// What the owner and the members of a space see and decide of its agents through the space-scoped paths.

const PASSWORD = "s3cret-password";
const ALL_CAPABILITIES = new Set(CAPABILITY_IDS);

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface Space {
  id: string;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
}

interface Answer {
  status: number;
  body: unknown;
}

const queueRow = z.object({
  id: z.string(),
  source: z.object({ kind: z.string(), threadId: z.string().nullable(), threadTitle: z.string().nullable() }),
});
const queueBody = z.object({ rows: z.array(queueRow) });
const runListBody = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      costUsd: z.number().nullable(),
      displayStatus: z.string(),
      attempts: z.array(z.object({ id: z.string(), costUsd: z.number().nullable() })).optional(),
    }),
  ),
});
const runBody = z.object({
  id: z.string(),
  result: z.string().nullable(),
  threadId: z.string().nullable(),
  usage: z.unknown(),
  trigger: z.object({ kind: z.string(), threadId: z.string().nullable() }),
  approvals: z.object({ pending: z.number(), requestIds: z.array(z.string()) }).optional(),
});
const grantsBody = z.object({ rows: z.array(z.object({ databaseId: z.string(), access: z.string() })) });

let admin: Pool;
let pool: Pool;
let server: Server;
let baseUrl: string;
let resolver: CollectionMetadataResolver;
let stranger: Caller;

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  await provisionTenant(pool, tenantId);
  const { token } = await runInTenant(tenantId, () =>
    login(admin, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
  );
  return {
    userId: user.id,
    tenantId,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  };
}

async function newSpace(): Promise<Space> {
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  const owner = await newCaller();
  const editor = await newCaller();
  const viewer = await newCaller();
  const id = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Shared" });
  for (const [caller, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    // Raw SQL: an accepted invitation without its mail round trip.
    await admin.query(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')",
      [id, caller.userId, role],
    );
  }
  return { id, owner, editor, viewer };
}

async function send(caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: caller.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

function call(space: Space, caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> {
  return send(caller, method, `/api/spaces/${space.id}/api${path}`, body);
}

async function ok(space: Space, caller: Caller, method: string, path: string, body?: unknown): Promise<unknown> {
  const answer = await call(space, caller, method, path, body);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

/** The custom routes and the approval and run listeners word their error bodies differently. */
function errorCode(answer: Answer): string {
  const body = z
    .union([z.object({ code: z.string() }), z.object({ error: z.object({ code: z.string() }) })])
    .parse(answer.body);
  return "code" in body ? body.code : body.error.code;
}

async function expectOwnerOnly(space: Space, method: string, path: string, body?: unknown): Promise<void> {
  for (const member of [space.editor, space.viewer]) {
    const refused = await call(space, member, method, path, body);
    expect(refused.status, `${method} ${path}`).toBe(403);
    expect(errorCode(refused)).toBe("space_owner_required");
  }
  const outside = await call(space, stranger, method, path, body);
  const unknown = await call({ ...space, id: randomUUID() }, stranger, method, path, body);
  expect(outside).toEqual(unknown);
  expect(outside.status).toBe(404);
}

function databaseIdOf(spaceId: string, moduleId: string): Promise<string> {
  return runInTenant(spaceId, async () => {
    const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
    if (!database) throw new Error(`The space has no ${moduleId} database`);
    return database.id;
  });
}

async function createProject(spaceId: string): Promise<string> {
  const projects = await databaseIdOf(spaceId, "projects");
  return runInTenant(spaceId, async () => {
    const project = await createChokePoint(pool).createItem({ databaseId: projects, properties: { name: "Home" } });
    return project.id;
  });
}

/** A database of the space's own, with one item. */
function createList(spaceId: string): Promise<{ databaseId: string; itemId: string }> {
  return runInTenant(spaceId, async () => {
    const chokePoint = createChokePoint(pool);
    const database = await chokePoint.createDatabase({ name: "Shopping" });
    const item = await chokePoint.createItem({ databaseId: database.id, properties: {} });
    return { databaseId: database.id, itemId: item.id };
  });
}

/** A running heartbeat run of the project, in its tick thread and on an occurrence that failed. */
function startRun(spaceId: string, projectItemId: string): Promise<AgentRunRow & { heartbeatId: string }> {
  return runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      const heartbeat = await createHeartbeat(client, {
        projectItemId,
        name: "Household",
        rule: { kind: "interval", minutes: 60 },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "Plan the shopping" },
        origin: "user",
      });
      // Raw SQL: only the sweep inserts an occurrence, at a time the test cannot set.
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO heartbeat_occurrences (heartbeat_id, scheduled_for, rule_snapshot, status)
         VALUES ($1, now(), $2::jsonb, 'failed') RETURNING id`,
        [heartbeat.id, JSON.stringify({ kind: "interval", minutes: 60 })],
      );
      const thread = await getOrCreateTickThread(client, heartbeat.id);
      const run = await createAgentRun(client, {
        projectItemId,
        heartbeatId: heartbeat.id,
        heartbeatOccurrenceId: rows[0]!.id,
        threadId: thread.id,
        triggeredBy: "heartbeat",
        task: "Plan the shopping",
      });
      return { ...run, heartbeatId: heartbeat.id };
    }),
  );
}

function agentInvoke(
  spaceId: string,
  run: AgentRunRow,
  operation: "item.delete" | "item.create" | "relation.delete",
  input: unknown,
) {
  return runInTenant(spaceId, () =>
    createGenericOperationGateway(pool, resolver).invoke(
      operation,
      { userId: run.actorUserId, runId: run.id, agentProjectItemId: run.projectItemId! },
      ALL_CAPABILITIES,
      input,
    ),
  );
}

/** The space's agent asks to delete an item; the run then ends. */
async function requestDelete(
  spaceId: string,
  projectItemId: string,
): Promise<{ requestId: string; itemId: string; run: AgentRunRow }> {
  const { itemId } = await createList(spaceId);
  const run = await startRun(spaceId, projectItemId);
  const error = await agentInvoke(spaceId, run, "item.delete", { itemId }).then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof ApprovalRequiredError)) throw new Error("The delete was not held for approval");
  await runInTenant(spaceId, () => finishAgentRun(pool, run.id, "done", "Asked to delete it"));
  return { requestId: error.details.approvalRequestId, itemId, run };
}

/** As the job the approval queued replays it. */
async function execute(spaceId: string, requestId: string): Promise<void> {
  await runInTenant(spaceId, async () => {
    const request = await withTransaction(pool, (client) => getApprovalRequest(client, requestId));
    if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
      throw new Error("No generic operation request to replay");
    }
    await replayApprovedGenericOperation(pool, { ...request, payload: request.payload });
  });
}

/**
 * The rows the message job of `alldots-agents`, which this service cannot run, leaves of an answered outcome: the run
 * stays open with its session. That the job stores this `task` is tested by its own `spaceAgentRun.test.ts`.
 */
async function answerOutcome(
  spaceId: string,
  projectItemId: string,
  threadId: string,
  modelText: string,
): Promise<{ runId: string; messageId: string }> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM semp_messages WHERE thread_id = $1 AND role = 'assistant' AND status = 'queued'",
    [threadId],
  );
  const messageId = rows[0]?.id;
  if (!messageId) throw new Error("The outcome queued no reply");
  const runId = await runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      expect(await claimSempMessage(client, threadId, messageId)).toBe(true);
      const run = await createAgentRun(client, {
        projectItemId,
        threadId,
        triggeredBy: "user",
        unit: "session",
        task: "Automatic follow-up",
      });
      const prompt = { kind: "user_message", text: modelText, context: [] };
      const first = await insertAgentRunEvent(client, run.id, "user_message", prompt);
      await startSempMessageTurn(client, messageId, run.id, first.id);
      const answer = { kind: "message", role: "assistant", text: "Noted" };
      const last = await insertAgentRunEvent(client, run.id, "message", answer);
      const outcome = { status: "done", text: "Noted", lastEventId: last.id } as const;
      expect(await finishSempMessageTurn(client, messageId, outcome)).toBe(true);
      return run.id;
    }),
  );
  return { runId, messageId };
}

async function executionOf(requestId: string, itemId: string): Promise<unknown> {
  const { rows } = await admin.query(
    `SELECT a.execution_status, i.deleted_at IS NOT NULL AS deleted
       FROM approval_requests a, items i WHERE a.id = $1 AND i.id = $2`,
    [requestId, itemId],
  );
  return rows[0];
}

async function approvalNotifications(requestId: string): Promise<Array<{ user_id: string; open: boolean }>> {
  const { rows } = await admin.query<{ user_id: string; open: boolean }>(
    `SELECT user_id, read_at IS NULL AND resolved_at IS NULL AS open FROM notifications
      WHERE source_table = 'approval_requests' AND source_id = $1 ORDER BY created_at`,
    [requestId],
  );
  return rows;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  const moduleRegistry = await loadFullModuleRegistry();
  resolver = await createCollectionMetadataResolver(moduleRegistry);
  const dispatch = await createDispatcher(pool, {
    passwordResetMailer: { async sendPasswordResetEmail() {} },
    appBaseUrl: "http://localhost",
    setupToken: "unused-setup-token",
    moduleRegistry,
    blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-space-agent-owner-${randomUUID()}`)),
    maxFileSizeBytes: 1024,
  });
  server = createServer(dispatch);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected the server to listen on a TCP port");
  baseUrl = `http://127.0.0.1:${address.port}`;
  stranger = await newCaller();
}, 180_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await pool?.end();
  await admin?.end();
});

describe("the agents of a space, its owner and its members", () => {
  let space: Space;

  beforeAll(async () => {
    space = await newSpace();
  }, 120_000);

  it("lets the owner alone list, count, read and approve a request of a space agent, which runs in the space", async () => {
    const { requestId, itemId } = await requestDelete(space.id, await createProject(space.id));
    for (const [method, path, body] of [
      ["GET", "/approval-requests"],
      ["GET", "/approval-requests/count"],
      ["GET", `/approval-requests/${requestId}`],
      ["PATCH", `/approval-requests/${requestId}`, { decision: "approved" }],
    ] as const) {
      await expectOwnerOnly(space, method, path, body);
    }

    const noThread = { kind: "tick", threadId: null, threadTitle: null };
    for (const path of ["/approval-requests", "/approval-requests?status=pending"]) {
      const { rows } = queueBody.parse(await ok(space, space.owner, "GET", path));
      expect(rows).toEqual([{ id: requestId, source: noThread }]);
    }
    expect(await ok(space, space.owner, "GET", "/approval-requests/count")).toEqual({ count: 1 });
    expect(queueRow.parse(await ok(space, space.owner, "GET", `/approval-requests/${requestId}`))).toEqual({
      id: requestId,
      source: noThread,
    });
    const decided = await ok(space, space.owner, "PATCH", `/approval-requests/${requestId}`, { decision: "approved" });
    expect(decided).toMatchObject({ status: "approved", outcome: "decided", source: noThread });

    await execute(space.id, requestId);

    expect(await executionOf(requestId, itemId)).toEqual({ execution_status: "succeeded", deleted: true });
  });

  it("shows every member a run and its result, the requests to the owner alone and no cost or thread", async () => {
    const projectItemId = await createProject(space.id);
    const { requestId, run } = await requestDelete(space.id, projectItemId);

    for (const member of [space.owner, space.editor, space.viewer]) {
      const { rows } = runListBody.parse(await ok(space, member, "GET", `/agent-runs?projectItemId=${projectItemId}`));
      expect(rows).toEqual([
        { id: run.id, costUsd: null, displayStatus: "waiting_approval", attempts: [{ id: run.id, costUsd: null }] },
      ]);
      const detail = runBody.parse(await ok(space, member, "GET", `/agent-runs/${run.id}`));
      expect(detail).toEqual({
        id: run.id,
        result: "Asked to delete it",
        threadId: null,
        usage: null,
        trigger: { kind: "tick", threadId: null },
        ...(member === space.owner ? { approvals: { pending: 1, requestIds: [requestId] } } : {}),
      });
    }
    for (const path of [`/agent-runs?projectItemId=${projectItemId}`, `/agent-runs/${run.id}`]) {
      expect((await call(space, stranger, "GET", path)).status).toBe(404);
    }
    expect((await call(space, space.owner, "POST", "/agent-runs/mcp-credentials", {})).status).toBe(404);
  });

  it("adds nothing of the request or its result to the stored task and the reply title it serves the members", async () => {
    const projectItemId = await createProject(space.id);
    const { requestId, itemId, run } = await requestDelete(space.id, projectItemId);
    await ok(space, space.owner, "PATCH", `/approval-requests/${requestId}`, { decision: "approved" });
    await execute(space.id, requestId);
    const outcome = `Approval outcome: executed. {"result":{"id":"${itemId}"}}`;
    const { runId, messageId } = await answerOutcome(space.id, projectItemId, run.threadId!, outcome);

    for (const member of [space.editor, space.viewer]) {
      const answers = [];
      for (const [path, title, displayStatus] of [
        [`/agent-runs/${runId}`, "Automatic follow-up", "running"],
        [`/agent-runs/${runId}?messageId=${messageId}`, "Approved action carried out", "done"],
      ] as const) {
        const detail = await ok(space, member, "GET", path);
        expect(detail).toMatchObject({ id: runId, title, task: "Automatic follow-up", displayStatus });
        answers.push(detail);
      }
      const list = await ok(space, member, "GET", `/agent-runs?projectItemId=${projectItemId}`);
      expect(list).toMatchObject({
        rows: [{ id: runId, messageId, title: "Approved action carried out" }, { id: run.id }],
      });
      const told = JSON.stringify([...answers, list]);
      expect([itemId, requestId, "Approval outcome"].filter((text) => told.includes(text))).toEqual([]);
    }
    await expectOwnerOnly(space, "GET", `/agent-runs/${runId}/steps`);
    expect(await ok(space, space.owner, "GET", `/agent-runs/${runId}/steps`)).toMatchObject({
      steps: [{ kind: "answer", state: "ok" }],
    });
  });

  it("lets the owner alone read a run's steps and retry it", async () => {
    const run = await startRun(space.id, await createProject(space.id));
    await runInTenant(space.id, () => finishAgentRun(pool, run.id, "error", "internal"));
    await expectOwnerOnly(space, "GET", `/agent-runs/${run.id}/steps`);
    await expectOwnerOnly(space, "POST", `/agent-runs/${run.id}/retry`);

    expect(await ok(space, space.owner, "GET", `/agent-runs/${run.id}/steps`)).toMatchObject({ steps: [] });
    const retried = await call(space, space.owner, "POST", `/agent-runs/${run.id}/retry`);
    expect(retried.status).toBe(202);
    const { jobKey } = z.object({ jobKey: z.string() }).parse(retried.body);
    const jobs = await admin.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [jobKey]);
    expect(jobs.rowCount).toBe(1);
  });

  it("lets the owner alone set a project's database grant, which the next run obeys", async () => {
    const projectItemId = await createProject(space.id);
    const { databaseId } = await createList(space.id);
    const path = `/projects/${projectItemId}/database-grants`;
    const add = (run: AgentRunRow) => agentInvoke(space.id, run, "item.create", { databaseId, properties: {} });
    await expect(add(await startRun(space.id, projectItemId))).resolves.toMatchObject({ databaseId });
    await expectOwnerOnly(space, "GET", path);
    await expectOwnerOnly(space, "PATCH", path, { databaseId, access: "none" });

    await ok(space, space.owner, "PATCH", path, { databaseId, access: "none" });

    const { rows } = grantsBody.parse(await ok(space, space.owner, "GET", path));
    expect(rows).toContainEqual({ databaseId, access: "none" });
    await expect(add(await startRun(space.id, projectItemId))).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    { title: "an approval decision", of: "approval" },
    { title: "a grant change", of: "grant" },
  ])("refuses $title of an owner who is demoted while the request runs", async ({ of }) => {
    const projectItemId = await createProject(space.id);
    const { requestId } = await requestDelete(space.id, projectItemId);
    const { databaseId } = await createList(space.id);
    const [path, body] =
      of === "approval"
        ? [`/approval-requests/${requestId}`, { decision: "approved" }]
        : [`/projects/${projectItemId}/database-grants`, { databaseId, access: "none" }];
    const setRole = "UPDATE tenant_memberships SET role = $3 WHERE tenant_id = $1 AND user_id = $2";
    const demotion = await admin.connect();
    try {
      // The edge reads the committed role and lets the owner in; the handler's transaction then waits for the row.
      await demotion.query("BEGIN");
      await demotion.query(setRole, [space.id, space.owner.userId, "editor"]);
      const answer = call(space, space.owner, "PATCH", path, body);
      await expect
        .poll(async () => {
          await sleep(20);
          const waiting = await admin.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          return waiting.rowCount;
        })
        .toBeGreaterThan(0);
      await demotion.query("COMMIT");

      const refused = await answer;

      expect(refused.status).toBe(403);
      expect(errorCode(refused)).toBe("space_owner_required");
    } finally {
      demotion.release();
      await admin.query(setRole, [space.id, space.owner.userId, "owner"]);
    }
    const stored = await admin.query(
      `SELECT (SELECT status FROM approval_requests WHERE id = $1) AS status,
              (SELECT count(*)::int FROM agent_database_grants WHERE database_id = $2) AS grants`,
      [requestId, databaseId],
    );
    expect(stored.rows).toEqual([{ status: "pending", grants: 0 }]);
  });
});

describe("an agent's trash of an event and delete of its calendar edge", () => {
  let space: Space;
  let projectItemId: string;

  beforeAll(async () => {
    space = await newSpace();
    projectItemId = await createProject(space.id);
  }, 120_000);

  type Operation = "item.delete" | "relation.delete";

  const idRow = z.object({ id: z.uuid() });

  /** The caller syncs a calendar of their own account; answers their personal Event of each remote event. */
  async function syncOwn(caller: Caller, events: ReadonlyArray<ReturnType<typeof remoteEvent>>, readOnly = false) {
    const fake = new FakeCalendarProvider();
    fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
    for (const event of events) fake.putEvent("work", event);
    const accountId = await syncAccountCalendars(pool, caller.tenantId, caller.userId, fake);
    if (readOnly) {
      fake.updateCalendar("work", { readOnly });
      await runAccountSyncPass(pool, caller.tenantId, accountId, fake);
    }
    return Promise.all(events.map((event) => syncedEventId(admin, caller.tenantId, event.remoteId)));
  }

  const dinner = (remoteId: string) =>
    remoteEvent(remoteId, { name: remoteId, date: "2026-12-26", timeFrom: "12:00", timeTo: "13:00" });

  /** The caller attaches a new event of their own calendar to the space; answers the space Event. */
  async function attachOwn(
    caller: Caller,
    events: ReadonlyArray<ReturnType<typeof remoteEvent>> = [dinner(randomUUID())],
  ): Promise<string> {
    const [personalId] = await syncOwn(caller, events);
    const answer = await send(caller, "POST", `/api/events/${personalId}/attach-to-space`, {
      spaceId: space.id,
      projectId: null,
      privateDetails: false,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return z.object({ eventId: z.uuid() }).parse(answer.body).eventId;
  }

  async function createUnbound(): Promise<string> {
    const databaseId = await databaseIdOf(space.id, "events");
    return runInTenant(space.id, async () => {
      const properties = { name: "Unbound", date: "2026-12-28" };
      return (await createChokePoint(pool).createItem({ databaseId, properties })).id;
    });
  }

  const letOthersWrite = (caller: Caller, writeThrough: boolean) =>
    ok(space, caller, "PUT", "/calendar/write-through", { writeThrough });

  /** The input of the operation on the Event: the Event itself, or its `Events.calendar` edge. */
  async function inputOf(tenantId: string, operation: Operation, eventId: string): Promise<unknown> {
    if (operation === "item.delete") return { itemId: eventId };
    const { rows } = await admin.query(
      `SELECT p.id AS property_id, CASE WHEN r.item_a = $2 THEN r.item_b ELSE r.item_a END AS calendar_id
         FROM properties p JOIN databases d ON d.id = p.database_id
         JOIN relation_definitions rd ON p.id IN (rd.property_id_a, rd.property_id_b)
         JOIN item_relations r ON r.relation_definition_id = rd.id AND $2 IN (r.item_a, r.item_b)
        WHERE d.tenant_id = $1 AND d.owner_module_id = 'events' AND p.key = 'calendar'`,
      [tenantId, eventId],
    );
    const edge = z.object({ property_id: z.uuid(), calendar_id: z.uuid() }).parse(rows[0]);
    return { relationPropertyId: edge.property_id, callerItemId: eventId, targetItemId: edge.calendar_id };
  }

  /** An agent run of the tenant asks for the operation and ends; answers what it was told. */
  async function ask(tenantId: string, projectId: string, operation: Operation, eventId: string) {
    const input = await inputOf(tenantId, operation, eventId);
    const run = await startRun(tenantId, projectId);
    const error = await agentInvoke(tenantId, run, operation, input).then(
      () => null,
      (caught: unknown) => caught,
    );
    await runInTenant(tenantId, () => finishAgentRun(pool, run.id, "done", "Asked"));
    return { run, error };
  }

  async function held(operation: Operation, eventId: string) {
    const { run, error } = await ask(space.id, projectItemId, operation, eventId);
    if (!(error instanceof ApprovalRequiredError)) throw new Error("Not held for approval", { cause: error });
    return { run, requestId: error.details.approvalRequestId };
  }

  const approve = (requestId: string) =>
    ok(space, space.owner, "PATCH", `/approval-requests/${requestId}`, { decision: "approved" });

  /** One delivery of the request's queued job by the production task. */
  async function deliver(): Promise<void> {
    const { approvalExecute } = createCoreTaskList(
      pool,
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      replayApprovedGenericOperation,
    );
    if (!approvalExecute) throw new Error("no approval execution task");
    await runOnce({ pgPool: admin, taskList: { [CORE_TASK_NAMES.APPROVAL_REQUEST_EXECUTE]: approvalExecute } });
  }

  const resultRow = z.object({ execution_status: z.string(), result: z.unknown() });

  async function resultOf({ run, requestId }: { run: AgentRunRow; requestId: string }) {
    const request = await admin.query(
      "SELECT execution_status, execution_result_jsonb AS result FROM approval_requests WHERE id = $1",
      [requestId],
    );
    const outcomes = await admin.query<{ system_key: string }>(
      "SELECT system_key FROM semp_messages WHERE thread_id = $1 AND system_key LIKE 'approval.outcome.%'",
      [run.threadId],
    );
    const jobs = await admin.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [
      `approval-request-execute-${requestId}`,
    ]);
    return { ...resultRow.parse(request.rows[0]), outcomes: outcomes.rows, jobs: jobs.rowCount };
  }

  /** Whether what the operation removes is still there. */
  async function isThere(operation: Operation, eventId: string): Promise<boolean> {
    const { rows } = await admin.query(
      operation === "item.delete"
        ? "SELECT 1 FROM items WHERE id = $1 AND deleted_at IS NULL"
        : `SELECT 1 FROM item_relations r JOIN items c ON c.id IN (r.item_a, r.item_b) AND c.id <> $1
             JOIN databases d ON d.id = c.database_id AND d.owner_module_id = 'calendars'
            WHERE $1 IN (r.item_a, r.item_b)`,
      [eventId],
    );
    return rows.length > 0;
  }

  /** The agent gets the hook's 403, and neither a request nor a notification is left of it. */
  async function expectRefused(
    tenantId: string,
    projectId: string,
    operation: Operation,
    eventId: string,
    code: string,
  ): Promise<void> {
    const notified = async () =>
      (await admin.query<{ id: string }>("SELECT id FROM notifications WHERE tenant_id = $1 ORDER BY id", [tenantId]))
        .rows;
    const before = await notified();

    const { run, error } = await ask(tenantId, projectId, operation, eventId);

    expect(error).toMatchObject({ status: 403, code });
    const requests = await admin.query("SELECT 1 FROM approval_requests WHERE agent_run_id = $1", [run.id]);
    expect(requests.rowCount).toBe(0);
    expect(await notified()).toEqual(before);
    expect(await isThere(operation, eventId)).toBe(true);
  }

  const OPERATIONS: ReadonlyArray<{ operation: Operation }> = [
    { operation: "item.delete" },
    { operation: "relation.delete" },
  ];

  it.each(OPERATIONS)("refuses $operation of a bound event at once, also of the owner's own", async ({ operation }) => {
    for (const caller of [space.editor, space.owner]) {
      const eventId = await attachOwn(caller);
      await expectRefused(space.id, projectItemId, operation, eventId, "calendar_binding_read_only");
    }
  });

  it("refuses the trash of an occurrence of a bound series at once", async () => {
    const icalUid = `${randomUUID()}@provider.example`;
    const zone = { timeZone: "Europe/Prague" };
    const seriesId = await attachOwn(space.editor, [
      remoteEvent(
        "weekly",
        {
          name: "Weekly",
          date: "2026-12-02",
          timeFrom: "09:00",
          timeTo: "09:30",
          recurrenceRule: "FREQ=WEEKLY;BYDAY=WE",
          ...zone,
        },
        { icalUid },
      ),
      remoteEvent(
        "weekly-moved",
        {
          name: "Weekly (moved)",
          date: "2026-12-10",
          timeFrom: "10:00",
          timeTo: "10:30",
          recurrenceId: "2026-12-09T09:00",
          ...zone,
        },
        { seriesRemoteId: "weekly", icalUid },
      ),
    ]);
    const { rows } = await admin.query("SELECT id FROM items WHERE tenant_id = $1 AND properties->>'seriesId' = $2", [
      space.id,
      seriesId,
    ]);
    const occurrenceId = idRow.parse(rows[0]).id;

    await expectRefused(space.id, projectItemId, "item.delete", occurrenceId, "calendar_binding_read_only");
  });

  it.each(OPERATIONS)(
    "refuses $operation of an event in a read-only account calendar at once",
    async ({ operation }) => {
      const personal = await newCaller();
      const [eventId = ""] = await syncOwn(personal, [dinner("lunch")], true);

      await expectRefused(
        personal.tenantId,
        await createProject(personal.tenantId),
        operation,
        eventId,
        "calendar_read_only",
      );
    },
  );

  it.each(OPERATIONS)(
    "holds $operation of an unbound event, and of a bound one whose member lets others write, and runs it",
    async ({ operation }) => {
      const eventIds = [await createUnbound(), await attachOwn(space.editor)];
      await letOthersWrite(space.editor, true);
      try {
        for (const eventId of eventIds) {
          const request = await held(operation, eventId);
          await approve(request.requestId);

          await deliver();

          expect(await resultOf(request)).toMatchObject({
            execution_status: "succeeded",
            outcomes: [{ system_key: "approval.outcome.executed" }],
            jobs: 0,
          });
          expect(await isThere(operation, eventId)).toBe(false);
        }
      } finally {
        await letOthersWrite(space.editor, false);
      }
    },
  );

  it.each(OPERATIONS)(
    "holds nothing of the event while its refusal of $operation waits for a change of the membership",
    async ({ operation }) => {
      const eventId = await attachOwn(space.editor);
      const input = await inputOf(space.id, operation, eventId);
      const run = await startRun(space.id, projectItemId);
      const change = await admin.connect();
      try {
        await change.query("BEGIN");
        await change.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE", [
          space.id,
          space.editor.userId,
        ]);
        const refused = expect(agentInvoke(space.id, run, operation, input)).rejects.toMatchObject({
          status: 403,
          code: "calendar_binding_read_only",
        });
        try {
          await waitForBackendBlockedBy(admin, await backendPid(change));
          const free = await admin.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE SKIP LOCKED", [eventId]);
          expect(free.rowCount).toBe(1);
        } finally {
          await change.query("ROLLBACK");
        }

        await refused;
      } finally {
        change.release();
      }
      await runInTenant(space.id, () => finishAgentRun(pool, run.id, "done", "Asked"));
    },
  );

  it.each(
    OPERATIONS.flatMap(({ operation }) => [
      { operation, when: "after the approval", approveFirst: true },
      { operation, when: "before the approval", approveFirst: false },
    ]),
  )(
    "ends an approved $operation as a conflict on its first delivery when the member stopped letting others write $when",
    async ({ operation, approveFirst }) => {
      const eventId = await attachOwn(space.editor);
      await letOthersWrite(space.editor, true);
      const request = await held(operation, eventId);
      if (approveFirst) await approve(request.requestId);
      await letOthersWrite(space.editor, false);
      if (!approveFirst) await approve(request.requestId);

      await deliver();

      expect(await resultOf(request)).toMatchObject({
        execution_status: "conflict",
        result: { error: { details: { reason: "calendar_binding_read_only" } } },
        outcomes: [{ system_key: "approval.outcome.conflict" }],
        jobs: 0,
      });
      expect(await isThere(operation, eventId)).toBe(true);
    },
  );
});

describe("a transfer of a space's ownership", () => {
  let space: Space;

  beforeAll(async () => {
    space = await newSpace();
  }, 120_000);

  function transfer(from: Caller, to: Caller): Promise<Answer> {
    return send(from, "POST", `/api/spaces/${space.id}/ownership`, { userId: to.userId });
  }

  async function problemOwners(spaceId = space.id): Promise<Array<{ category: string; user_id: string }>> {
    const { rows } = await admin.query<{ category: string; user_id: string }>(
      "SELECT category, user_id FROM semp_problems WHERE tenant_id = $1 AND resolved_at IS NULL ORDER BY category",
      [spaceId],
    );
    return rows;
  }

  it("hands the new owner the pending and the approved requests, the notifications and the problems", async () => {
    const { owner, editor } = space;
    const projectItemId = await createProject(space.id);
    const pending = await requestDelete(space.id, projectItemId);
    const approved = await requestDelete(space.id, projectItemId);
    await ok(space, owner, "PATCH", `/approval-requests/${approved.requestId}`, { decision: "approved" });
    const failed = await startRun(space.id, projectItemId);
    await runInTenant(space.id, () => finishAgentRunWithErrorNotification(pool, failed.id, "internal"));
    expect(await problemOwners()).toEqual([{ category: "agents", user_id: owner.userId }]);
    expect(await approvalNotifications(pending.requestId)).toEqual([{ user_id: owner.userId, open: true }]);

    expect((await transfer(owner, editor)).status).toBe(200);

    expect(await problemOwners()).toEqual([{ category: "agents", user_id: editor.userId }]);
    expect(await approvalNotifications(pending.requestId)).toEqual([
      { user_id: owner.userId, open: false },
      { user_id: editor.userId, open: true },
    ]);
    expect((await call(space, owner, "GET", "/approval-requests")).status).toBe(403);
    const { rows } = queueBody.parse(await ok(space, editor, "GET", "/approval-requests"));
    expect(rows.map((row) => row.id)).toEqual([pending.requestId]);
    await ok(space, editor, "PATCH", `/approval-requests/${pending.requestId}`, { decision: "approved" });
    for (const { requestId, itemId } of [approved, pending]) {
      await execute(space.id, requestId);
      expect(await executionOf(requestId, itemId)).toEqual({ execution_status: "succeeded", deleted: true });
    }
  });

  it("notifies a user who owned the space before again", async () => {
    const { owner, editor } = space;
    // The space is the editor's after the transfer above.
    const { requestId } = await requestDelete(space.id, await createProject(space.id));

    expect((await transfer(editor, owner)).status).toBe(200);

    expect(await approvalNotifications(requestId)).toEqual([
      { user_id: editor.userId, open: false },
      { user_id: owner.userId, open: true },
    ]);
    expect((await transfer(owner, editor)).status).toBe(200);
    expect(await approvalNotifications(requestId)).toEqual([
      { user_id: editor.userId, open: false },
      { user_id: owner.userId, open: false },
      { user_id: editor.userId, open: true },
    ]);
  });

  async function lockWaiters(): Promise<number> {
    const waiting = await admin.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    return waiting.rowCount ?? 0;
  }

  // Each writer is handed the pool, as an agent session hands it, so it has to open the transaction itself. `block`
  // stops it between naming the owner and its insert, without stopping the transfer.
  const holdRunInserts = (client: PoolClient) => client.query("LOCK TABLE agent_runs IN SHARE MODE");

  it.each([
    {
      title: "a new run",
      block: holdRunInserts,
      write: (run: AgentRunRow) =>
        createAgentRun(pool, { projectItemId: run.projectItemId, triggeredBy: "user", task: "Answer" }),
      stored: "SELECT actor_user_id AS user_id FROM agent_runs WHERE id = $1",
    },
    {
      title: "a chained retry",
      block: holdRunInserts,
      write: (run: AgentRunRow) =>
        createChainedAgentRun(pool, { retryOfRunId: run.id, triggeredBy: "heartbeat", task: "Answer" }),
      stored: "SELECT actor_user_id AS user_id FROM agent_runs WHERE id = $1",
    },
    {
      title: "an approval request",
      // An uncommitted request of the same tool call: the writer's insert waits to see whether it commits.
      block: (client: PoolClient, spaceId: string, run: AgentRunRow) =>
        client.query(
          `INSERT INTO approval_requests (tenant_id, agent_run_id, tool_name, risk_class, payload, resource_snapshot, tool_call_id)
           VALUES ($1, $2, 'probe.tool', 'write', '{}', '{}', 'call-1')`,
          [spaceId, run.id],
        ),
      write: (run: AgentRunRow) =>
        createPendingApprovalRequest(pool, {
          agentRunId: run.id,
          toolName: "probe.tool",
          riskClass: "write",
          payload: { moduleToolName: "probe.tool", args: {} },
          resourceSnapshot: { kind: "module_tool", resourceId: "probe.tool", sha256: null },
          toolCallId: "call-1",
        }),
      stored: "SELECT user_id FROM notifications WHERE source_table = 'approval_requests' AND source_id = $1",
    },
  ])("waits for $title that is being written and hands it to the new owner", async ({ block, write, stored }) => {
    const fresh = await newSpace();
    const run = await startRun(fresh.id, await createProject(fresh.id));
    const blocker = await admin.connect();
    let writing: Promise<{ id: string } | null>;
    let transferring: Promise<Answer>;
    try {
      await blocker.query("BEGIN");
      await block(blocker, fresh.id, run);
      writing = runInTenant(fresh.id, () => write(run));
      await expect.poll(lockWaiters).toBe(1);
      transferring = send(fresh.owner, "POST", `/api/spaces/${fresh.id}/ownership`, { userId: fresh.editor.userId });
      await expect.poll(lockWaiters).toBe(2);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    const written = await writing;

    expect((await transferring).status).toBe(200);
    const { rows } = await admin.query(stored, [written?.id]);
    expect(rows).toEqual([{ user_id: fresh.editor.userId }]);
  });

  it.each([
    {
      title: "the problem of a failed reply",
      kind: "reply",
      prepare: async (spaceId: string, projectItemId: string) => {
        const { requestId, run } = await requestDelete(spaceId, projectItemId);
        await runInTenant(spaceId, () =>
          withTransaction(pool, (client) =>
            decideAndEnqueueApprovalRequest(client, {
              approvalRequestId: requestId,
              decision: "rejected",
              decidedByUserId: run.actorUserId,
            }),
          ),
        );
        const { rows } = await admin.query<{ id: string }>(
          "SELECT id FROM semp_messages WHERE thread_id = $1 AND role = 'assistant'",
          [run.threadId],
        );
        const replyId = z.object({ id: z.string() }).parse(rows[0]).id;
        return async () => {
          await runInTenant(spaceId, () => withTransaction(pool, (client) => raiseAgentReplyProblem(client, replyId)));
        };
      },
    },
    {
      title: "the error of a heartbeat without a run",
      kind: "agentHeartbeat",
      prepare: async (spaceId: string, projectItemId: string) => {
        // No handler is registered for its action, so the fire fails and starts no run.
        const heartbeat = await runInTenant(spaceId, () =>
          withTransaction(pool, (client) =>
            createHeartbeat(client, {
              projectItemId,
              name: "Probe",
              rule: { kind: "interval", minutes: 60 },
              actionId: "probe.unregistered",
              actionConfig: {},
              origin: "user",
            }),
          ),
        );
        await runInTenant(spaceId, () =>
          withTransaction(pool, (client) =>
            enqueueJob(
              client,
              CORE_TASK_NAMES.HEARTBEAT_FIRE_CORE,
              { heartbeatId: heartbeat.id, triggeredByRunId: randomUUID() },
              { maxAttempts: 1 },
            ),
          ),
        );
        return () => runOnce({ pgPool: pool, taskList: createCoreTaskList(pool, createActionRegistry()) });
      },
    },
  ])("makes $title that is written during it the new owner's", async ({ kind, prepare }) => {
    const fresh = await newSpace();
    const write = await prepare(fresh.id, await createProject(fresh.id));
    // The transfer stops at its last write, with the roles already changed.
    const held = await holdTableWrites(admin, "project_mcp_grants");
    let transferring: Promise<Answer> | undefined;
    let writing: Promise<unknown> | undefined;
    try {
      transferring = send(fresh.owner, "POST", `/api/spaces/${fresh.id}/ownership`, { userId: fresh.editor.userId });
      const transferPid = await waitForBackendBlockedBy(admin, held.pid);
      writing = write();
      await waitForBackendBlockedBy(admin, transferPid);
    } finally {
      await held.release();
      await Promise.all([transferring, writing]);
    }

    expect((await transferring)?.status).toBe(200);
    const { rows } = await admin.query<{ kind: string; user_id: string }>(
      "SELECT kind, user_id FROM semp_problems WHERE tenant_id = $1",
      [fresh.id],
    );
    expect(rows).toEqual([{ kind, user_id: fresh.editor.userId }]);
  });

  const DRIFT_GATEWAY: AiGatewayClientPort = {
    async complete() {
      const contradiction = {
        subject: { operation: "files.read", databaseId: null },
        claim: "Reads files",
        guidanceExcerpt: "Read files",
        manifestFacts: ["files.read is not granted"],
        severity: "blocking",
      };
      return { content: { contradictions: [contradiction] }, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };

  async function saveInstructions(fresh: Space): Promise<string> {
    const projectItemId = await createProject(fresh.id);
    await ok(fresh, fresh.owner, "PUT", `/projects/${projectItemId}/agent-guidance`, {
      sections: { purpose: "Shop", allowed: "Read files", notAllowed: "", generalInstructions: "" },
      expectedUpdatedAt: null,
    });
    return projectItemId;
  }

  it("waits for a drift pass that writes its finding and hands the problem to the new owner", async () => {
    const fresh = await newSpace();
    const projectItemId = await saveInstructions(fresh);
    // The pass stops at its finding, with the instructions already locked.
    const held = await holdTableWrites(admin, "agent_guidance_drift_findings");
    let passing: Promise<void> | undefined;
    let transferring: Promise<void> | undefined;
    try {
      passing = runInTenant(fresh.id, () =>
        createAgentGuidanceDriftActionForApi(pool, DRIFT_GATEWAY)({ projectItemId }),
      );
      const passPid = await waitForBackendBlockedBy(admin, held.pid);
      transferring = runAsSystem("spaceAgentOwnerRoutes.test", () =>
        transferSpaceOwnership(pool, {
          spaceId: fresh.id,
          actorUserId: fresh.owner.userId,
          newOwnerUserId: fresh.editor.userId,
        }),
      );
      await waitForBackendBlockedBy(admin, passPid);
    } finally {
      await held.release();
      // The pass over the agent's behavior follows in its own transaction. One that the transfer
      // overtakes is refused, and the heartbeat repeats it.
      await Promise.allSettled([passing]);
      await transferring;
    }

    expect(await problemOwners(fresh.id)).toEqual([{ category: "guidance", user_id: fresh.editor.userId }]);
  });

  it("runs the instructions' next drift pass for the new owner", async () => {
    const fresh = await newSpace();
    const projectItemId = await saveInstructions(fresh);
    expect(
      (await send(fresh.owner, "POST", `/api/spaces/${fresh.id}/ownership`, { userId: fresh.editor.userId })).status,
    ).toBe(200);
    await runInTenant(fresh.id, () => createAgentGuidanceDriftActionForApi(pool, DRIFT_GATEWAY)({ projectItemId }));

    const { rows } = await admin.query(
      `SELECT g.owner_user_id, n.user_id AS notified, p.user_id AS problem_user
         FROM project_agent_guidance g, notifications n, semp_problems p
        WHERE g.tenant_id = $1 AND n.tenant_id = $1 AND p.tenant_id = $1
          AND n.kind = 'agent_guidance_drift' AND p.category = 'guidance'`,
      [fresh.id],
    );
    const newOwner = fresh.editor.userId;
    expect(rows).toEqual([{ owner_user_id: newOwner, notified: newOwner, problem_user: newOwner }]);
  });
});
