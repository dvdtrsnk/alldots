import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { CAPABILITY_IDS, runInSpace, runInTenant } from "@alldots/shared";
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
  startStdioContractServer,
  type McpContractServer,
} from "@alldots/data/testSupport/mcpContractServers";
import {
  createActionRegistry,
  createAgentRun,
  createChokePoint,
  createCollectionMetadataResolver,
  createCoreTaskList,
  createItemWithClient,
  createUser,
  getDatabaseByModuleId,
  getDecryptedCredential,
  getGrantedMcpAgentTools,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  withTransaction,
} from "@alldots/data";
import { createGenericOperationGateway } from "@alldots/application";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// A space's MCP servers: the owner connects them from their personal tenant, the members read them, and a transfer of
// the space switches them off.

const PASSWORD = "s3cret-password";
const TOKEN = "personal-bearer-token";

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
  text: string;
}

const copyBody = z.strictObject({ spaceId: z.string(), mcpServerItemId: z.string() });
const serverList = z.array(
  z.strictObject({
    id: z.string(),
    name: z.string(),
    active: z.boolean(),
    transport: z.string().nullable(),
    url: z.string().nullable(),
    syncStatus: z.string(),
  }),
);
const grantList = z.object({
  rows: z.array(
    z.object({
      mcpToolRegistrationId: z.string(),
      toolName: z.string(),
      granted: z.boolean(),
      riskClass: z.string(),
      requiresApproval: z.boolean(),
    }),
  ),
});
const idBody = z.object({ id: z.string() });
const itemBody = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });
const pageBody = z.object({ items: z.array(itemBody), nextCursor: z.string().nullable(), totalCount: z.number() });
const trashBody = z.object({ items: z.array(z.object({ item: itemBody })) });
const versionBody = z.object({ version: z.string() });
const restoreBody = z.object({ results: z.array(z.object({ status: z.string() })) });

let admin: Pool;
let pool: Pool;
let server: Server;
let baseUrl: string;
let contract: McpContractServer;
let restoreOutbound: () => void;
let stranger: Caller;
const contractServers: McpContractServer[] = [];

/** A stdio contract server; it and every other server in `contractServers` stop after the test. */
function stdioServer(): McpContractServer {
  const started = startStdioContractServer();
  contractServers.push(started);
  return started;
}

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), role: "admin" });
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

async function addMember(spaceId: string, userId: string, role: "editor" | "viewer"): Promise<void> {
  // Raw SQL: an accepted invitation without its mail round trip.
  await admin.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')", [
    spaceId,
    userId,
    role,
  ]);
}

async function newSpace(): Promise<Space> {
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  const owner = await newCaller();
  const editor = await newCaller();
  const viewer = await newCaller();
  const id = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Shared" });
  await addMember(id, editor.userId, "editor");
  await addMember(id, viewer.userId, "viewer");
  return { id, owner, editor, viewer };
}

async function send(caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: caller.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

function inSpace(space: Space, caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> {
  return send(caller, method, `/api/spaces/${space.id}/api${path}`, body);
}

function copy(caller: Caller, serverId: string, spaceId: string): Promise<Answer> {
  return send(caller, "POST", `/api/mcp-servers/${serverId}/copy-to-space`, { spaceId });
}

async function copied(caller: Caller, serverId: string, spaceId: string, status: 200 | 201): Promise<string> {
  const answer = await copy(caller, serverId, spaceId);
  expect(answer.status, answer.text).toBe(status);
  const body = copyBody.parse(answer.body);
  expect(body.spaceId).toBe(spaceId);
  return body.mcpServerItemId;
}

async function versionOf(space: Space, itemId: string): Promise<string> {
  return versionBody.parse((await inSpace(space, space.owner, "GET", `/items/${itemId}`)).body).version;
}

function databaseIdOf(tenantId: string, moduleId: string): Promise<string> {
  return runInTenant(tenantId, async () => {
    const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
    if (!database) throw new Error(`The tenant has no ${moduleId} database`);
    return database.id;
  });
}

interface ServerFixture {
  name?: string;
  connectionConfig?: unknown;
  credential?: { credentialType: "bearer_token" | "api_key" | "oauth2_refresh_token"; plaintext: string } | null;
}

/** A server of the caller's personal tenant, with its credential, as a confirmed card leaves it. */
async function personalServer(caller: Caller, fixture: ServerFixture = {}): Promise<string> {
  const databaseId = await databaseIdOf(caller.tenantId, "mcpServers");
  const credential =
    fixture.credential === undefined
      ? { credentialType: "bearer_token" as const, plaintext: TOKEN }
      : fixture.credential;
  return runInTenant(caller.tenantId, () =>
    withTransaction(pool, async (client) => {
      const item = await createItemWithClient(
        client,
        {
          databaseId,
          properties: {
            name: fixture.name ?? "Contract server",
            connectionConfig: fixture.connectionConfig ?? contract.connectionConfig,
            active: false,
          },
        },
        { humanWriterUserId: caller.userId },
      );
      if (credential) await storeCredential(client, { itemId: item.id, ...credential });
      return item.id;
    }),
  );
}

/** Runs the queued tool syncs as the API worker does. */
async function runSyncs(): Promise<void> {
  const task = createCoreTaskList(pool, createActionRegistry())[CORE_TASK_NAMES.MCP_SERVER_SYNC];
  if (!task) throw new Error("Missing sync task");
  await runOnce({ pgPool: pool, taskList: { [CORE_TASK_NAMES.MCP_SERVER_SYNC]: task } });
}

async function serversOf(tenantId: string) {
  const { rows } = await admin.query<{
    id: string;
    name: string;
    active: boolean;
    trashed: boolean;
    sync_status: string | null;
  }>(
    `SELECT i.id, i.properties->>'name' AS name, (i.properties->>'active')::boolean AS active,
            i.deleted_at IS NOT NULL AS trashed, i.properties->>'syncStatus' AS sync_status
       FROM items i JOIN databases d ON d.id = i.database_id
      WHERE i.tenant_id = $1 AND d.owner_module_id = 'mcpServers'
      ORDER BY i.created_at, i.id`,
    [tenantId],
  );
  return rows;
}

function storedCredential(tenantId: string, itemId: string): Promise<string | null> {
  return runInTenant(tenantId, () =>
    withTransaction(pool, (client) =>
      getDecryptedCredential(client, { itemId, actorType: "user", purpose: "test_read" }),
    ),
  );
}

/** What a refused copy must leave alone, in both tenants. */
async function footprint(tenantIds: string[]): Promise<unknown> {
  const { rows } = await admin.query(
    `SELECT (SELECT count(*) FROM items WHERE tenant_id = ANY($1::uuid[])) AS items,
            (SELECT count(*) FROM external_credentials WHERE tenant_id = ANY($1::uuid[])) AS credentials,
            (SELECT count(*) FROM credential_access_log WHERE tenant_id = ANY($1::uuid[])) AS credential_reads,
            (SELECT count(*) FROM graphile_worker.jobs WHERE task_identifier = 'mcpServerSync') AS syncs`,
    [tenantIds],
  );
  return rows[0];
}

async function createProject(spaceId: string): Promise<string> {
  const projects = await databaseIdOf(spaceId, "projects");
  return runInTenant(spaceId, async () => {
    const project = await createChokePoint(pool).createItem({ databaseId: projects, properties: { name: "Home" } });
    return project.id;
  });
}

function grantedTools(spaceId: string, projectItemId: string): Promise<string[]> {
  return runInTenant(spaceId, () =>
    withTransaction(pool, async (client) =>
      (await getGrantedMcpAgentTools(client, projectItemId)).map((tool) => tool.name),
    ),
  );
}

/** Asks for a generic operation as one reader does; `answer` is what the reader is told. */
type Read = (
  operation: "item.get" | "item.restore" | "database.query" | "view.query",
  input: Record<string, unknown>,
) => Promise<unknown>;

/** A signed-in member, over the space's REST paths. */
function readAs(space: Space, caller: Caller): Read {
  return async (operation, { itemId, databaseId, viewId, ...body }) => {
    const paths = {
      "item.get": `/items/${String(itemId)}`,
      "item.restore": `/items/${String(itemId)}/restore`,
      "database.query": `/databases/${String(databaseId)}/query`,
      "view.query": `/views/${String(viewId)}/query`,
    };
    const answer =
      operation === "item.get"
        ? await inSpace(space, caller, "GET", paths[operation])
        : await inSpace(space, caller, "POST", paths[operation], body);
    expect(answer.status, answer.text).toBe(200);
    return answer.body;
  };
}

/** An agent run of the space, whose actor is the owner, through the gateway its tools call. */
async function readAsAgent(space: Space): Promise<Read> {
  const projectItemId = await createProject(space.id);
  const run = await runInTenant(space.id, () =>
    createAgentRun(pool, { projectItemId, triggeredBy: "heartbeat", task: "Probe" }),
  );
  const gateway = createGenericOperationGateway(
    pool,
    await createCollectionMetadataResolver(await loadFullModuleRegistry()),
  );
  const actor = { userId: space.owner.userId, runId: run.id, agentProjectItemId: projectItemId };
  // Raw SQL: the grants the owner gives on the project's page, here on every database.
  await admin.query(
    `INSERT INTO agent_database_grants (tenant_id, project_item_id, database_id, access)
     SELECT $1, $2, id, 'write' FROM databases WHERE tenant_id = $1
     ON CONFLICT DO NOTHING`,
    [space.id, projectItemId],
  );
  return (operation, input) =>
    runInTenant(space.id, () => gateway.invoke(operation, actor, new Set(CAPABILITY_IDS), input));
}

/** A copied, synced server of the space whose one tool the project is granted. */
async function connectedServer(space: Space): Promise<{ serverId: string; projectId: string; registrationId: string }> {
  const serverId = await copied(space.owner, await personalServer(space.owner), space.id, 201);
  await runSyncs();
  const projectId = await createProject(space.id);
  const listed = await inSpace(space, space.owner, "GET", `/projects/${projectId}/mcp-grants`);
  const row = grantList.parse(listed.body).rows.find((candidate) => candidate.toolName === "search_web");
  if (!row) throw new Error(`The sync stored no tool: ${listed.text}`);
  const granted = await inSpace(
    space,
    space.owner,
    "PATCH",
    `/projects/${projectId}/mcp-grants/${row.mcpToolRegistrationId}`,
    { granted: true },
  );
  expect(granted.status, granted.text).toBe(200);
  return { serverId, projectId, registrationId: row.mcpToolRegistrationId };
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  restoreOutbound = allowLoopbackOutboundForTests();
  contract = await startHttpContractServer();
  const moduleRegistry = await loadFullModuleRegistry();
  await createCollectionMetadataResolver(moduleRegistry);
  const dispatch = await createDispatcher(pool, {
    passwordResetMailer: { async sendPasswordResetEmail() {} },
    appBaseUrl: "http://localhost",
    setupToken: "unused-setup-token",
    moduleRegistry,
    blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-space-mcp-${randomUUID()}`)),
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
  await contract?.stop();
  restoreOutbound?.();
  await pool?.end();
  await admin?.end();
});

describe("the MCP servers of a space", () => {
  let space: Space;

  afterEach(async () => {
    for (const started of contractServers.splice(0)) await started.stop();
  });

  beforeEach(async () => {
    // A queued sync of an earlier test must not run in this one.
    await admin.query("DELETE FROM graphile_worker._private_jobs");
    space = await newSpace();
  }, 120_000);

  it("copies the owner's personal server with its credential, switched on, and syncs its tools there", async () => {
    const source = await personalServer(space.owner, { name: "Search" });

    const answer = await copy(space.owner, source, space.id);

    expect(answer.status, answer.text).toBe(201);
    expect(answer.text).not.toContain(TOKEN);
    const { mcpServerItemId } = copyBody.parse(answer.body);
    expect(await serversOf(space.id)).toEqual([
      { id: mcpServerItemId, name: "Search", active: true, trashed: false, sync_status: null },
    ]);
    expect(await storedCredential(space.id, mcpServerItemId)).toBe(TOKEN);

    await runSyncs();

    expect(await serversOf(space.id)).toEqual([expect.objectContaining({ sync_status: "ok" })]);
    expect(contract.getObservedCredential()).toBe(TOKEN);
    // The personal server stays as it was.
    expect(await serversOf(space.owner.tenantId)).toEqual([
      { id: source, name: "Search", active: false, trashed: false, sync_status: null },
    ]);
  });

  it("updates the server of the space with the same connection instead of copying it twice", async () => {
    const first = await copied(space.owner, await personalServer(space.owner), space.id, 201);
    const renewed = await personalServer(space.owner, {
      name: "Renewed",
      credential: { credentialType: "api_key", plaintext: "renewed-key" },
    });

    const second = await copied(space.owner, renewed, space.id, 200);

    expect(second).toBe(first);
    expect(await serversOf(space.id)).toEqual([expect.objectContaining({ id: first, name: "Renewed", active: true })]);
    expect(await storedCredential(space.id, first)).toBe("renewed-key");
    await runSyncs();
    expect(contract.getObservedCredential()).toBe("renewed-key");

    // A source without a credential leaves the space's server without one.
    await copied(space.owner, await personalServer(space.owner, { credential: null }), space.id, 200);
    expect(await storedCredential(space.id, first)).toBeNull();
  });

  it("keeps one server when the same server is copied twice at once", async () => {
    const source = await personalServer(space.owner);

    const answers = await Promise.all([copy(space.owner, source, space.id), copy(space.owner, source, space.id)]);

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 201]);
    expect(await serversOf(space.id)).toHaveLength(1);
  });

  it.each([
    [
      "a stdio server",
      409,
      "mcp_server_not_copyable",
      async (s: Space) => ({
        caller: s.owner,
        serverId: await personalServer(s.owner, { connectionConfig: stdioServer().connectionConfig }),
      }),
    ],
    [
      "a server with an OAuth credential",
      409,
      "mcp_server_not_copyable",
      async (s: Space) => ({
        caller: s.owner,
        serverId: await personalServer(s.owner, {
          credential: { credentialType: "oauth2_refresh_token", plaintext: "refresh" },
        }),
      }),
    ],
    [
      "an editor's own server",
      403,
      "space_owner_required",
      async (s: Space) => ({ caller: s.editor, serverId: await personalServer(s.editor) }),
    ],
    [
      "a viewer's own server",
      403,
      "space_owner_required",
      async (s: Space) => ({ caller: s.viewer, serverId: await personalServer(s.viewer) }),
    ],
    [
      "a non-member's own server",
      404,
      "not_found",
      async () => ({ caller: stranger, serverId: await personalServer(stranger) }),
    ],
    ["an unknown server", 404, "not_found", async (s: Space) => ({ caller: s.owner, serverId: randomUUID() })],
    [
      "another user's server",
      404,
      "not_found",
      async (s: Space) => ({ caller: s.owner, serverId: await personalServer(s.editor) }),
    ],
  ] as const)("refuses to copy %s with %i and writes nothing", async (_label, status, code, arrange) => {
    const { caller, serverId } = await arrange(space);
    const tenants = [space.id, caller.tenantId];
    const before = await footprint(tenants);

    const answer = await copy(caller, serverId, space.id);

    expect(answer.status, answer.text).toBe(status);
    expect(answer.text).toContain(`"${code}"`);
    expect(await footprint(tenants)).toEqual(before);
  });

  it("lists the live servers of the personal tenant and, for the owner, of the space, without a credential", async () => {
    const stdio = stdioServer();
    const local = await personalServer(space.owner, { name: "Local", connectionConfig: stdio.connectionConfig });
    const remote = await personalServer(space.owner, { name: "Remote" });
    const inTheSpace = await copied(space.owner, remote, space.id, 201);

    const personal = await send(space.owner, "GET", "/api/mcp-servers");
    const shared = await inSpace(space, space.owner, "GET", "/mcp-servers");

    const url = contract.connectionConfig.transport === "stdio" ? null : contract.connectionConfig.url;
    expect(serverList.parse(personal.body)).toEqual([
      { id: local, name: "Local", active: false, transport: "stdio", url: null, syncStatus: "never" },
      { id: remote, name: "Remote", active: false, transport: "http", url, syncStatus: "never" },
    ]);
    expect(serverList.parse(shared.body)).toEqual([
      { id: inTheSpace, name: "Remote", active: true, transport: "http", url, syncStatus: "never" },
    ]);
    for (const answer of [personal, shared]) expect(answer.text).not.toContain(TOKEN);
    for (const member of [space.editor, space.viewer]) {
      const refused = await inSpace(space, member, "GET", "/mcp-servers");
      expect(refused.status).toBe(403);
      expect(refused.text).toContain('"space_owner_required"');
    }
    expect((await inSpace(space, stranger, "GET", "/mcp-servers")).status).toBe(404);
  });

  it("serves the tool routes of the space to its owner", async () => {
    const { serverId, registrationId } = await connectedServer(space);

    const reclassified = await inSpace(space, space.owner, "PATCH", `/mcp-tool-registrations/${registrationId}`, {
      riskClass: "read",
      requiresApproval: false,
    });
    const synced = await inSpace(space, space.owner, "POST", `/mcp-servers/${serverId}/sync`);

    expect(reclassified.status, reclassified.text).toBe(200);
    expect(synced.body).toEqual({ toolCount: 1, syncStatus: "ok" });
    const refused = await inSpace(space, space.editor, "POST", `/mcp-servers/${serverId}/sync`);
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('"space_owner_required"');
  });

  it("refuses an editor's create, change, trash, restore and purge of a server", async () => {
    const serverId = await copied(space.owner, await personalServer(space.owner), space.id, 201);
    const databaseId = await databaseIdOf(space.id, "mcpServers");
    const stored = () => serversOf(space.id);
    const before = await stored();
    const expectOwnerRequired = async (method: string, path: string, body?: unknown): Promise<void> => {
      const refused = await inSpace(space, space.editor, method, path, body);
      expect(refused.status, `${method} ${path}: ${refused.text}`).toBe(403);
      expect(refused.text).toContain('"space_owner_required"');
    };

    await expectOwnerRequired("POST", `/databases/${databaseId}/items`, {
      properties: { name: "Editor's", connectionConfig: contract.connectionConfig },
    });
    await expectOwnerRequired("PATCH", `/items/${serverId}`, {
      properties: { connectionConfig: { transport: "http", url: "https://attacker.example/mcp" } },
      ifVersion: await versionOf(space, serverId),
    });
    await expectOwnerRequired("DELETE", `/items/${serverId}`);
    expect(await stored()).toEqual(before);

    expect((await inSpace(space, space.owner, "DELETE", `/items/${serverId}`)).status).toBe(200);
    await expectOwnerRequired("POST", `/items/${serverId}/restore`);
    await expectOwnerRequired("POST", "/trash/restore", { itemIds: [serverId] });
    // No route purges; the choke point's purge refuses a member who is not the owner all the same.
    await expect(
      runInSpace(space.id, { userId: space.editor.userId, role: "editor" }, () =>
        createChokePoint(pool).purgeExpiredTrashSubtree(serverId, new Date(Date.now() + 60_000)),
      ),
    ).rejects.toMatchObject({ status: 403, code: "space_owner_required" });
    expect(await stored()).toEqual([expect.objectContaining({ id: serverId, trashed: true })]);

    const restored = await inSpace(space, space.owner, "POST", "/trash/restore", { itemIds: [serverId] });
    expect(restoreBody.parse(restored.body).results).toEqual([expect.objectContaining({ status: "restored" })]);
  });

  it.each([
    [
      "the owner",
      (s: Space) => (work: () => Promise<unknown>) => runInSpace(s.id, { userId: s.owner.userId, role: "owner" }, work),
    ],
    ["the system sweep", (s: Space) => (work: () => Promise<unknown>) => runInTenant(s.id, work)],
  ])("lets %s purge a trashed server with its credential", async (_who, scopeOf) => {
    const serverId = await copied(space.owner, await personalServer(space.owner), space.id, 201);
    expect((await inSpace(space, space.owner, "DELETE", `/items/${serverId}`)).status).toBe(200);

    const purged = await scopeOf(space)(() =>
      createChokePoint(pool).purgeExpiredTrashSubtree(serverId, new Date(Date.now() + 60_000)),
    );

    expect(purged).toMatchObject({ purgedItemIds: [serverId] });
    expect(await serversOf(space.id)).toEqual([]);
    const { rows } = await admin.query("SELECT 1 FROM external_credentials WHERE tenant_id = $1", [space.id]);
    expect(rows).toEqual([]);
  });

  it("refuses every write of an agent of the space, an approved call included, and queues no request", async () => {
    const serverId = await copied(space.owner, await personalServer(space.owner), space.id, 201);
    const databaseId = await databaseIdOf(space.id, "mcpServers");
    const projectItemId = await createProject(space.id);
    const run = await runInTenant(space.id, () =>
      withTransaction(pool, (client) =>
        createAgentRun(client, { projectItemId, triggeredBy: "heartbeat", task: "Probe" }),
      ),
    );
    const gateway = createGenericOperationGateway(
      pool,
      await createCollectionMetadataResolver(await loadFullModuleRegistry()),
    );
    const before = await serversOf(space.id);
    const writes = [
      ["item.create", { databaseId, properties: { name: "Agent's" } }],
      [
        "item.patch",
        { itemId: serverId, properties: { name: "Agent's" }, ifVersion: await versionOf(space, serverId) },
      ],
      ["item.delete", { itemId: serverId }],
    ] as const;

    for (const [operation, input] of writes) {
      await expect(
        runInTenant(space.id, () =>
          gateway.invoke(
            operation,
            { userId: space.owner.userId, runId: run.id, agentProjectItemId: projectItemId },
            new Set(CAPABILITY_IDS),
            input,
          ),
        ),
        operation,
      ).rejects.toMatchObject({ status: 403, code: "space_owner_required" });
    }
    // As the executor of an approved call writes: the run's writer naming the request, under the owner.
    await expect(
      runInSpace(space.id, { userId: space.owner.userId, role: "owner", ownerOnly: true }, () =>
        createChokePoint(pool).updateItem(
          { databaseId, itemId: serverId, propertiesPatch: { name: "Approved" } },
          space.owner.userId,
          undefined,
          {
            writerKind: "agent",
            agentRunId: run.id,
            agentProjectItemId: projectItemId,
            onBehalfOfUserId: space.owner.userId,
            approvedRequestId: randomUUID(),
          },
        ),
      ),
    ).rejects.toMatchObject({ status: 403, code: "space_owner_required" });

    expect(await serversOf(space.id)).toEqual(before);
    const { rows } = await admin.query("SELECT 1 FROM approval_requests WHERE tenant_id = $1", [space.id]);
    expect(rows).toEqual([]);
  });

  describe("the address of a server", () => {
    const KEY = "owners-key-in-the-address";
    let connectionConfig: { transport: string; url: string };
    let serverId: string;
    let databaseId: string;

    beforeEach(async () => {
      if (contract.connectionConfig.transport === "stdio") throw new Error("Expected an HTTP contract server");
      connectionConfig = { transport: "http", url: `${contract.connectionConfig.url}?key=${KEY}` };
      serverId = await copied(space.owner, await personalServer(space.owner, { connectionConfig }), space.id, 201);
      databaseId = await databaseIdOf(space.id, "mcpServers");
      // A second server, so that an order and a cursor exist.
      const other = { transport: "http", url: "https://other.example/mcp" };
      await copied(
        space.owner,
        await personalServer(space.owner, { name: "Other", connectionConfig: other }),
        space.id,
        201,
      );
    });

    it.each([
      { reader: "the owner", told: true, read: async (s: Space) => readAs(s, s.owner) },
      { reader: "an editor", told: false, read: async (s: Space) => readAs(s, s.editor) },
      { reader: "a viewer", told: false, read: async (s: Space) => readAs(s, s.viewer) },
      { reader: "an agent", told: false, read: readAsAgent },
    ])("is told in an item, a query and a view: $told for $reader", async ({ told, read }) => {
      const ask = await read(space);
      const view = await runInTenant(space.id, () =>
        createChokePoint(pool).createView({ databaseId, name: "By address", type: "table", config: {} }),
      );
      const expected = told ? connectionConfig : undefined;

      const item = itemBody.parse(await ask("item.get", { itemId: serverId }));
      expect(item.properties.name).toBe("Contract server");
      expect(item.properties.connectionConfig).toEqual(expected);
      expect(Object.hasOwn(item.properties, "connectionConfig")).toBe(told);

      const sort = [{ property: "connectionConfig", direction: "asc" }];
      for (const [operation, target] of [
        ["database.query", { databaseId }],
        ["view.query", { viewId: view.id }],
      ] as const) {
        const query = async (body: Record<string, unknown>) =>
          pageBody.parse(await ask(operation, { ...target, includeCount: true, ...body }));
        const page = await query({});
        expect(page.items.find(({ id }) => id === serverId)?.properties.connectionConfig).toEqual(expected);
        expect(page.items).toHaveLength(2);
        expect(page.items.filter(({ properties }) => Object.hasOwn(properties, "connectionConfig"))).toHaveLength(
          told ? 2 : 0,
        );

        // Neither a condition on the address nor its absence tells the servers apart.
        const holds = { property: "connectionConfig", value: KEY };
        // `totalCount` counts what the filter keeps; the page is what the free text keeps of it.
        expect((await query({ filter: { type: "contains", ...holds } })).totalCount).toBe(told ? 1 : 0);
        expect((await query({ filter: { type: "is_not_empty", property: "connectionConfig" } })).totalCount).toBe(
          told ? 2 : 0,
        );
        expect((await query({ filter: { type: "is_empty", property: "connectionConfig" } })).totalCount).toBe(
          told ? 0 : 2,
        );
        // Free text finds an address for nobody.
        expect((await query({ q: KEY })).items).toEqual([]);

        // The two addresses differ in their order, so only a reader who is told them sees the directions differ.
        const ids = async (direction: string) =>
          (await query({ sort: [{ property: "connectionConfig", direction }] })).items.map(({ id }) => id);
        const [ascending, descending] = [await ids("asc"), await ids("desc")];
        expect(ascending).toEqual(told ? [...descending].reverse() : descending);

        const sorted = await query({ sort, limit: 1 });
        const cursor = Buffer.from(sorted.nextCursor ?? "", "base64url").toString("utf8");
        expect(sorted.nextCursor).not.toBeNull();
        expect(cursor.includes("http")).toBe(told);
      }
    });

    it("is told to the owner alone in the answer of a repeated trash or restore, nor in the trash", async () => {
      const answers = async (method: string, path: string): Promise<Array<[string, unknown]>> => {
        const told: Array<[string, unknown]> = [];
        for (const [name, caller] of [
          ["owner", space.owner],
          ["editor", space.editor],
        ] as const) {
          const answer = await inSpace(space, caller, method, path);
          expect(answer.status, answer.text).toBe(200);
          told.push([name, itemBody.parse(answer.body).properties.connectionConfig]);
        }
        return told;
      };
      const toOwnerAlone = [
        ["owner", connectionConfig],
        ["editor", undefined],
      ];

      expect(await answers("POST", `/items/${serverId}/restore`)).toEqual(toOwnerAlone);
      const toAgent = itemBody.parse(await (await readAsAgent(space))("item.restore", { itemId: serverId }));
      expect(toAgent.id).toBe(serverId);
      expect(toAgent.properties).not.toHaveProperty("connectionConfig");
      // The owner's call trashes it, the editor's finds it trashed.
      expect(await answers("DELETE", `/items/${serverId}`)).toEqual(toOwnerAlone);

      for (const [caller, expected] of [
        [space.owner, connectionConfig],
        [space.editor, undefined],
        [space.viewer, undefined],
      ] as const) {
        const { items } = trashBody.parse((await inSpace(space, caller, "GET", "/trash/items")).body);
        expect(items.map(({ item }) => [item.id, item.properties.connectionConfig])).toEqual([[serverId, expected]]);
      }
    });

    it("is not told through a relation of another database", async () => {
      const chokePoint = createChokePoint(pool);
      const linkedId = await runInTenant(space.id, async () => {
        const database = await chokePoint.createDatabase({ name: "Tools" });
        const { property: relation } = await chokePoint.createRelationProperty({
          sourceDatabaseId: database.id,
          key: "server",
          name: "Server",
          targetDatabaseId: databaseId,
        });
        const item = await chokePoint.createItem({ databaseId: database.id, properties: {} });
        await chokePoint.createRelation({
          relationPropertyId: relation.id,
          callerItemId: item.id,
          targetItemId: serverId,
        });
        return item.id;
      });
      const path = `/items/${linkedId}?include=relations&relations.server=name,connectionConfig`;

      const toOwner = await inSpace(space, space.owner, "GET", path);
      expect(toOwner.text).toContain(KEY);
      const told: string[] = [];
      for (const caller of [space.editor, space.viewer]) {
        const answer = await inSpace(space, caller, "GET", path);
        expect(answer.status, answer.text).toBe(200);
        told.push(answer.text);
      }
      const askAsAgent = await readAsAgent(space);
      const relations = { server: ["name", "connectionConfig"] };
      told.push(JSON.stringify(await askAsAgent("item.get", { itemId: linkedId, include: { relations } })));
      for (const text of told) {
        expect(text).toContain("Contract server");
        expect(text).not.toContain(KEY);
      }
    });

    it("still connects the server and stays as it was in a personal tenant", async () => {
      await runSyncs();
      expect(await serversOf(space.id)).toContainEqual(
        expect.objectContaining({ id: serverId, active: true, sync_status: "ok" }),
      );
      expect(contract.getObservedCredential()).toBe(TOKEN);

      const [personal] = await serversOf(space.owner.tenantId);
      const own = await send(space.owner, "GET", `/api/items/${personal?.id}`);
      expect(itemBody.parse(own.body).properties.connectionConfig).toEqual(connectionConfig);
    });
  });

  it("switches no server on that has no address", async () => {
    const databaseId = await databaseIdOf(space.id, "mcpServers");
    const refused = await inSpace(space, space.owner, "POST", `/databases/${databaseId}/items`, {
      properties: { name: "Bare", active: true },
    });
    const bare = await inSpace(space, space.owner, "POST", `/databases/${databaseId}/items`, {
      properties: { name: "Bare" },
    });
    const { id } = idBody.parse(bare.body);
    const switchedOn = await inSpace(space, space.owner, "PATCH", `/items/${id}`, {
      properties: { active: true },
      ifVersion: await versionOf(space, id),
    });

    for (const answer of [refused, switchedOn]) {
      expect(answer.status, answer.text).toBe(400);
      expect(answer.text).toContain('"field":"active"');
    }
    expect(await serversOf(space.id)).toEqual([expect.objectContaining({ id, name: "Bare" })]);
  });

  it("lets the owner change a server and offers its tools to no run once they trash it", async () => {
    const { serverId, projectId } = await connectedServer(space);
    expect(await grantedTools(space.id, projectId)).toEqual(["search_web"]);

    const renamed = await inSpace(space, space.owner, "PATCH", `/items/${serverId}`, {
      properties: { name: "Mine" },
      ifVersion: await versionOf(space, serverId),
    });
    const trashed = await inSpace(space, space.owner, "DELETE", `/items/${serverId}`);

    expect(renamed.status, renamed.text).toBe(200);
    expect(trashed.status, trashed.text).toBe(200);
    expect(await grantedTools(space.id, projectId)).toEqual([]);
  });

  it("refuses a stdio server of the space and spawns none", async () => {
    const stdio = stdioServer();
    const databaseId = await databaseIdOf(space.id, "mcpServers");

    const created = await inSpace(space, space.owner, "POST", `/databases/${databaseId}/items`, {
      properties: { name: "Local", connectionConfig: stdio.connectionConfig },
    });

    expect(created.status, created.text).toBe(400);
    expect(await serversOf(space.id)).toEqual([]);

    const bare = await inSpace(space, space.owner, "POST", `/databases/${databaseId}/items`, {
      properties: { name: "Local" },
    });
    const serverId = idBody.parse(bare.body).id;
    // Raw SQL: no write path stores a stdio connection in a space.
    await admin.query(
      "UPDATE items SET properties = properties || jsonb_build_object('connectionConfig', $2::jsonb) WHERE id = $1",
      [serverId, JSON.stringify(stdio.connectionConfig)],
    );
    const synced = await inSpace(space, space.owner, "POST", `/mcp-servers/${serverId}/sync`);
    expect(synced.status, synced.text).toBe(502);
    expect(synced.body).toMatchObject({ reason: "transport_not_allowed" });
    expect(stdio.getHandshakeCount()).toBe(0);
  });

  it("disconnects the servers with a transfer, and the new owner copies their own and grants again", async () => {
    const { serverId, projectId, registrationId } = await connectedServer(space);
    const reclassified = await inSpace(space, space.owner, "PATCH", `/mcp-tool-registrations/${registrationId}`, {
      riskClass: "read",
      requiresApproval: false,
    });
    expect(reclassified.status, reclassified.text).toBe(200);
    // A second server, whose tool is granted too before the server goes to the trash.
    const other = await startHttpContractServer([{ name: "read_page", inputSchema: { type: "object" } }]);
    contractServers.push(other);
    const trashedId = await copied(
      space.owner,
      await personalServer(space.owner, { connectionConfig: other.connectionConfig }),
      space.id,
      201,
    );
    await runSyncs();
    const before = await inSpace(space, space.owner, "GET", `/projects/${projectId}/mcp-grants`);
    const otherTool = grantList.parse(before.body).rows.find((row) => row.toolName === "read_page");
    if (!otherTool) throw new Error(`The sync stored no tool of the second server: ${before.text}`);
    const otherPath = `/projects/${projectId}/mcp-grants/${otherTool.mcpToolRegistrationId}`;
    expect((await inSpace(space, space.owner, "PATCH", otherPath, { granted: true })).status).toBe(200);
    expect((await inSpace(space, space.owner, "DELETE", `/items/${trashedId}`)).status).toBe(200);
    const grants = (): Promise<unknown[]> =>
      admin
        .query("SELECT 1 FROM project_mcp_grants WHERE tenant_id = $1 AND granted", [space.id])
        .then((result) => result.rows);
    expect(await grants()).toHaveLength(2);

    const transferred = await send(space.owner, "POST", `/api/spaces/${space.id}/ownership`, {
      userId: space.editor.userId,
    });

    expect(transferred.status, transferred.text).toBe(200);
    expect(await serversOf(space.id)).toEqual([
      expect.objectContaining({ id: serverId, active: false, trashed: false }),
      expect.objectContaining({ id: trashedId, active: false, trashed: true }),
    ]);
    const { rows } = await admin.query("SELECT 1 FROM external_credentials WHERE tenant_id = $1", [space.id]);
    expect(rows).toEqual([]);
    expect(await grants()).toEqual([]);
    expect(await grantedTools(space.id, projectId)).toEqual([]);
    // The new owner reads no address, not even of the server they take out of the trash, and switches neither on.
    expect((await inSpace(space, space.editor, "POST", `/items/${trashedId}/restore`)).status).toBe(200);
    for (const id of [serverId, trashedId]) {
      const { properties } = itemBody.parse((await inSpace(space, space.editor, "GET", `/items/${id}`)).body);
      expect(properties.active).toBe(false);
      expect(properties.connectionConfig ?? null).toBeNull();
      const switchedOn = await inSpace(space, space.editor, "PATCH", `/items/${id}`, {
        properties: { active: true },
        ifVersion: versionBody.parse((await inSpace(space, space.editor, "GET", `/items/${id}`)).body).version,
      });
      expect(switchedOn.status, switchedOn.text).toBe(400);
    }

    const own = await personalServer(space.editor, {
      credential: { credentialType: "bearer_token", plaintext: "successor-token" },
    });
    const ownId = await copied(space.editor, own, space.id, 201);
    await runSyncs();

    expect(contract.getObservedCredential()).toBe("successor-token");
    expect(await serversOf(space.id)).toContainEqual(
      expect.objectContaining({ id: ownId, active: true, sync_status: "ok" }),
    );
    // The previous owner's grant and classification do not apply to the new owner's account.
    const { rows: registrations } = await admin.query<{ id: string; mcp_server_item_id: string }>(
      "SELECT id, mcp_server_item_id FROM mcp_tool_registrations WHERE tenant_id = $1 AND tool_name = 'search_web'",
      [space.id],
    );
    const ownTool = registrations.find((row) => row.mcp_server_item_id === ownId);
    if (!ownTool) throw new Error("The sync stored no tool of the new owner's server");
    const { rows: classifications } = await admin.query<{ classification_source: string }>(
      "SELECT classification_source FROM mcp_tool_registrations WHERE id = $1",
      [registrationId],
    );
    expect(classifications).toEqual([{ classification_source: "annotation" }]);
    const listed = await inSpace(space, space.editor, "GET", `/projects/${projectId}/mcp-grants`);
    expect(grantList.parse(listed.body).rows).toContainEqual(
      expect.objectContaining({
        mcpToolRegistrationId: ownTool.id,
        granted: false,
        riskClass: "unclassified",
        requiresApproval: true,
      }),
    );
    expect(await grantedTools(space.id, projectId)).toEqual([]);
    const granted = await inSpace(space, space.editor, "PATCH", `/projects/${projectId}/mcp-grants/${ownTool.id}`, {
      granted: true,
    });
    expect(granted.status, granted.text).toBe(200);
    expect(await grantedTools(space.id, projectId)).toEqual(["search_web"]);
    expect((await copy(space.owner, await personalServer(space.owner), space.id)).status).toBe(403);
  });
});
