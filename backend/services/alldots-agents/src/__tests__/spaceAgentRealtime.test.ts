import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { replayApprovedGenericOperation } from "@alldots/application";
import { runAsSystem, runInSpace, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import {
  acceptSpaceInvitation,
  CORE_AGENT_RUN_ACTION_ID,
  createActionRegistry,
  createAgentTaskList,
  createChokePoint,
  createCoreTaskList,
  createHeartbeat,
  createUser,
  decideAndEnqueueApprovalRequest,
  enqueueManualHeartbeatFire,
  getDatabaseByModuleId,
  inviteToSpace,
  listSpaceInvitationOffers,
  loadFullModuleRegistry,
  provisionTenant,
  readSyncChangesSince,
  withTransaction,
} from "@alldots/data";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import type { ModuleRegistry } from "@alldots/module-registry";
import { AGENT_TASK_NAMES, CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { createSyncServer, wireRealtimeHooks, type SyncServer } from "@alldots/realtime";
import { createAgentsActionRegistry } from "../actionRegistryComposition.js";
import { createRunAgentForHeartbeats } from "../agentRunTasks.js";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

/**
 * What the members of a space are told of its agent's writes: the agent runs from its queue job on the runtime role
 * pool, the members listen on sockets of the real sync server. Only the model is faux.
 */

const FRAME_TIMEOUT_MS = 10_000;

interface Member {
  userId: string;
  tenantId: string;
  email: string;
  role: SpaceMemberRole;
  frames: Array<Record<string, unknown>>;
}

let admin: Pool;
let pool: Pool;
let registry: ModuleRegistry;
let sync: SyncServer | undefined;
let server: Server | undefined;
const sockets: WebSocket[] = [];
let spaceId: string;
let tasksId: string;
let projectId: string;
let owner: Member;
let editor: Member;
let viewer: Member;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function waitUntil(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + FRAME_TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function newMember(role: SpaceMemberRole): Promise<Member> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, { tenantId, email, passwordHash: "unused" });
  await provisionTenant(pool, tenantId);
  return { userId: user.id, tenantId, email, role, frames: [] };
}

/** Invites the member as the space's owner and accepts for them. */
async function join(member: Member, role: "editor" | "viewer"): Promise<void> {
  await runAsSystem("test:join-space", async () => {
    await inviteToSpace(pool, {
      spaceId,
      inviterUserId: owner.userId,
      email: member.email,
      role,
      appBaseUrl: "http://localhost",
      mailer: null,
    });
    const [offer] = await listSpaceInvitationOffers(pool, member.userId);
    if (!offer) throw new Error("The invitation was not offered to the user");
    await acceptSpaceInvitation(pool, offer.id, member.userId);
  });
}

async function databaseId(moduleId: string): Promise<string> {
  const database = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`The space has no ${moduleId} database`);
  return database.id;
}

async function listen(member: Member, port: number): Promise<void> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/sync?user=${member.userId}`);
  sockets.push(socket);
  socket.addEventListener("message", (event) => {
    const frame: unknown = typeof event.data === "string" ? JSON.parse(event.data) : null;
    if (isRecord(frame)) member.frames.push(frame);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("the socket did not open")), { once: true });
  });
}

const toolCall = (name: string, args: Record<string, string | Record<string, string>>) =>
  fauxAssistantMessage([fauxToolCall(name, args, { id: randomUUID() })], { stopReason: "toolUse" });

/** Fires a new heartbeat of the space's project as the editor and works the agent queue until it is empty. */
async function runAgent(responses: FauxResponseStep[]): Promise<void> {
  const heartbeat = await runInTenant(spaceId, () =>
    withTransaction(pool, (client) =>
      createHeartbeat(client, {
        projectItemId: projectId,
        name: "Household",
        rule: { kind: "weekly", days: ["mon"], at: "08:00" },
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "Plan the shopping" },
        origin: "user",
      }),
    ),
  );
  await runInSpace(spaceId, { userId: editor.userId, role: "editor" }, () =>
    withTransaction(pool, (client) =>
      enqueueManualHeartbeatFire(client, {
        heartbeatId: heartbeat.id,
        projectItemId: null,
        trigger: { triggeredByUserId: editor.userId },
        refuseWhileActive: true,
        hideClosedAppModules: "person",
      }),
    ),
  );
  const faux = fauxProvider();
  faux.setResponses(responses);
  const gateway: GatewayModel = {
    model: faux.getModel(),
    streamFn: (model, context, options) => faux.provider.streamSimple(model, context, options),
    isBudgetRefusal: () => false,
  };
  const inFlight = createInFlightAgentRuns();
  const taskList = createAgentTaskList(
    pool,
    createAgentsActionRegistry(pool, createRunAgentForHeartbeats(pool, registry, gateway, inFlight)),
    registry,
    undefined,
    undefined,
    createSempMessageTask(pool, registry, gateway, inFlight),
  );
  const waiting = async () =>
    (
      await admin.query(
        "SELECT 1 FROM graphile_worker.jobs WHERE task_identifier = ANY($1) AND attempts = 0 AND run_at <= now()",
        [[AGENT_TASK_NAMES.HEARTBEAT_FIRE_AGENT, AGENT_TASK_NAMES.SEMP_MESSAGE]],
      )
    ).rows.length > 0;
  // One pass ends at a lane its own previous job has not released yet, so passes repeat until no job waits.
  do await runOnce({ pgPool: pool, taskList });
  while (await waiting());
}

/** Approves the space's one pending request as its owner and runs the job that carries it out. */
async function approveAsOwner(): Promise<void> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM approval_requests WHERE tenant_id = $1 AND status = 'pending'",
    [spaceId],
  );
  expect(rows).toHaveLength(1);
  const [request] = rows;
  if (!request) throw new Error("The call was not held for approval");
  await runInSpace(spaceId, { userId: owner.userId, role: "owner", ownerOnly: true }, () =>
    withTransaction(pool, (client) =>
      decideAndEnqueueApprovalRequest(client, {
        approvalRequestId: request.id,
        decision: "approved",
        decidedByUserId: owner.userId,
      }),
    ),
  );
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

async function createTask(name: string): Promise<{ id: string; version: string }> {
  const task = await runInTenant(spaceId, () =>
    createChokePoint(pool).createItem({ databaseId: tasksId, properties: { name } }),
  );
  await expectEveryMemberTold(task.id, "create");
  return { id: task.id, version: task.version };
}

/** What `member` reads when their client catches up from `since`. */
async function catchUp(member: Member, since: string): Promise<unknown[]> {
  const answer = await runInSpace(spaceId, { userId: member.userId, role: member.role }, () =>
    withTransaction(pool, (client) => readSyncChangesSince(client, member.userId, since)),
  );
  expect(answer.reset).toBe(false);
  return answer.changes;
}

/** A cursor from which only later changes are read: a catch-up reads a margin before it again, so the log is aged. */
async function cursor(): Promise<string> {
  await admin.query("UPDATE sync_changes SET created_at = created_at - interval '1 hour' WHERE tenant_id = $1", [
    spaceId,
  ]);
  const answer = await runInSpace(spaceId, { userId: owner.userId, role: "owner" }, () =>
    withTransaction(pool, (client) => readSyncChangesSince(client, owner.userId, null)),
  );
  return answer.cursor;
}

/** Every member's socket gets the frame, naming the space, and the log keeps the change for all of them. */
async function expectEveryMemberTold(itemId: string, op: "create" | "update" | "delete"): Promise<void> {
  for (const member of [owner, editor, viewer]) {
    await waitUntil(
      () =>
        member.frames.some(
          (frame) =>
            frame.type === "invalidate" &&
            frame.scope === "item" &&
            frame.itemId === itemId &&
            frame.op === op &&
            frame.spaceId === spaceId,
        ),
      `the ${member.role} is told of the ${op}`,
    );
  }
  const { rows } = await admin.query<{ user_id: string | null }>(
    `SELECT DISTINCT user_id FROM sync_changes
      WHERE tenant_id = $1 AND message->>'itemId' = $2 AND message->>'op' = $3`,
    [spaceId, itemId, op],
  );
  expect(rows).toEqual([{ user_id: null }]);
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  registry = await loadFullModuleRegistry();
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  owner = await newMember("owner");
  editor = await newMember("editor");
  viewer = await newMember("viewer");
  const members = [owner, editor, viewer];
  ({ spaceId } = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Shared", project: true }));
  await join(editor, "editor");
  await join(viewer, "viewer");
  tasksId = await databaseId("tasks");
  const projectsId = await databaseId("projects");
  projectId = await runInTenant(
    spaceId,
    async () => (await createChokePoint(pool).createItem({ databaseId: projectsId, properties: { name: "Home" } })).id,
  );
  wireRealtimeHooks(pool);
  sync = await createSyncServer(pool, {
    authenticate: async (req) => {
      const userId = new URL(req.url ?? "/", "http://localhost").searchParams.get("user");
      const member = members.find((candidate) => candidate.userId === userId);
      return member ? { tenantId: member.tenantId, userId: member.userId, sessionId: randomUUID() } : null;
    },
    revalidateSession: async () => true,
  });
  const syncServer = sync;
  const httpServer = createServer();
  server = httpServer;
  httpServer.on("upgrade", (req, socket, head) => syncServer.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  for (const member of members) await listen(member, address.port);
}, 180_000);

afterAll(async () => {
  for (const socket of sockets) socket.close();
  await sync?.close();
  const listening = server;
  if (listening) await new Promise<void>((resolve) => listening.close(() => resolve()));
  await pool?.end();
  await admin?.end();
});

describe("the writes of a space project's agent", () => {
  it("are told to the owner, the editor and the viewer, live and on a catch-up", async () => {
    const shared = await createTask("Shared task");
    const since = await cursor();

    await runAgent([
      toolCall("item_create", { databaseId: tasksId, properties: { name: "Buy pumpkins" } }),
      toolCall("item_patch", {
        itemId: shared.id,
        ifVersion: shared.version,
        properties: { name: "Renamed by the agent" },
      }),
      fauxAssistantMessage("Done"),
    ]);

    const { rows } = await admin.query<{ id: string; name: string }>(
      "SELECT id, properties->>'name' AS name FROM items WHERE tenant_id = $1 AND database_id = $2",
      [spaceId, tasksId],
    );
    expect(rows).toContainEqual({ id: shared.id, name: "Renamed by the agent" });
    const created = rows.find((row) => row.name === "Buy pumpkins");
    if (!created) throw new Error("The agent did not create the task");
    await expectEveryMemberTold(created.id, "create");
    await expectEveryMemberTold(shared.id, "update");
    for (const member of [editor, viewer]) {
      const changes = await catchUp(member, since);
      expect(changes).toContainEqual(expect.objectContaining({ scope: "item", itemId: created.id }));
      expect(changes).toContainEqual(expect.objectContaining({ scope: "item", itemId: shared.id }));
    }
  });

  it("are told to every member when the owner's approval carries out a deletion", async () => {
    const doomed = await createTask("Doomed task");
    const since = await cursor();

    await runAgent([toolCall("item_delete", { itemId: doomed.id }), fauxAssistantMessage("Asked")]);
    await approveAsOwner();

    await expectEveryMemberTold(doomed.id, "delete");
    for (const member of [editor, viewer]) {
      expect(await catchUp(member, since)).toContainEqual(
        expect.objectContaining({ scope: "item", itemId: doomed.id }),
      );
    }
  });
});
