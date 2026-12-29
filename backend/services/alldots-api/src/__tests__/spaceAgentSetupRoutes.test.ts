import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { fingerprintGuidanceDriftSubject, runInTenant } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestTenant,
  getOrCreateTickThread,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  agentGuidanceDriftFindingsStore,
  createChokePoint,
  createUser,
  getDatabaseByModuleId,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  withTransaction,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// The heartbeats and the instructions of a space project as its members set them up through the space-scoped paths.

const PASSWORD = "s3cret-password";
const WEEKLY = { kind: "weekly", days: ["mon"], at: "08:30" } as const;
const DAILY = { kind: "dailyTime", at: "07:00" } as const;

interface Caller {
  userId: string;
  headers: Record<string, string>;
}

const errorBody = z.object({ error: z.object({ code: z.string(), details: z.unknown().optional() }) });
const entrySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    rule: z.record(z.string(), z.unknown()),
    ruleLabel: z.string(),
    enabled: z.boolean(),
    nextFireAt: z.string().nullable(),
    lastOccurrence: z.null(),
    threadId: z.string().nullable(),
    task: z.string(),
  })
  .strict();
const listSchema = z.object({ rows: z.array(entrySchema) }).strict();
const updatedSchema = z
  .object({
    id: z.string(),
    enabled: z.boolean(),
    nextFireAt: z.string().nullable(),
    name: z.string(),
    rule: z.record(z.string(), z.unknown()),
    task: z.string(),
  })
  .strict();
const guidanceSchema = z.object({
  sections: z.object({ purpose: z.string(), allowed: z.string() }),
  updatedAt: z.string().nullable(),
});

let admin: Pool;
let pool: Pool;
let server: Server;
let baseUrl: string;
let spaceId: string;
let owner: Caller;
let editor: Caller;
let viewer: Caller;

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(admin, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  await provisionTenant(pool, tenantId);
  const { token } = await runInTenant(tenantId, () =>
    login(admin, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
  );
  return { userId: user.id, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } };
}

/** Raw SQL: an accepted invitation without its mail round trip. */
async function addMember(caller: Caller, role: "editor" | "viewer"): Promise<void> {
  await admin.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')", [
    spaceId,
    caller.userId,
    role,
  ]);
}

async function call(caller: Caller, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/spaces/${spaceId}/api${path}`, {
    method,
    headers: caller.headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

async function expectReadOnly(method: string, path: string, body?: unknown): Promise<void> {
  const refused = await call(viewer, method, path, body);
  expect(refused.status).toBe(403);
  expect(errorBody.parse(refused.body).error.code).toBe("space_read_only");
}

function createProject(name: string): Promise<string> {
  return runInTenant(spaceId, async () => {
    const projects = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "projects"));
    if (!projects) throw new Error("The space has no Projects database");
    return (await createChokePoint(pool).createItem({ databaseId: projects.id, properties: { name } })).id;
  });
}

async function listed(caller: Caller, projectId: string) {
  const answer = await call(caller, "GET", `/projects/${projectId}/heartbeats`);
  expect(answer.status).toBe(200);
  return listSchema.parse(answer.body).rows;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  pool = await createRuntimeRolePool(admin, "alldots_data");
  const dispatch = await createDispatcher(pool, {
    passwordResetMailer: { async sendPasswordResetEmail() {} },
    appBaseUrl: "http://localhost",
    setupToken: "unused-setup-token",
    moduleRegistry: await loadFullModuleRegistry(),
    blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-space-agent-setup-${randomUUID()}`)),
    maxFileSizeBytes: 1024,
  });
  server = createServer(dispatch);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
  owner = await newCaller();
  editor = await newCaller();
  viewer = await newCaller();
  spaceId = await createSeededSpace(pool, { ownerUserId: owner.userId, name: "Shared" });
  await addMember(editor, "editor");
  await addMember(viewer, "viewer");
}, 180_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  await pool?.end();
  await admin?.end();
});

describe("the heartbeats of a space project", () => {
  it("are created, changed, switched and fired by an editor, read by a viewer and refused to a viewer", async () => {
    const projectId = await createProject("Household");
    const collection = `/projects/${projectId}/heartbeats`;
    const creation = { name: "Weekly review", rule: WEEKLY, task: "Plan the week" };
    await expectReadOnly("POST", collection, creation);
    expect(await listed(editor, projectId)).toEqual([]);

    const created = await call(editor, "POST", collection, creation);
    expect(created.status).toBe(201);
    const entry = entrySchema.parse(created.body);
    expect(entry).toMatchObject({
      name: "Weekly review",
      rule: WEEKLY,
      task: "Plan the week",
      enabled: true,
      lastOccurrence: null,
      threadId: null,
    });
    expect(entry.nextFireAt).not.toBeNull();
    const path = `/heartbeats/${entry.id}`;

    const changed = await call(editor, "PATCH", path, { rule: DAILY, task: "Plan the day" });
    expect(changed.status).toBe(200);
    expect(updatedSchema.parse(changed.body)).toMatchObject({
      id: entry.id,
      name: "Weekly review",
      rule: DAILY,
      task: "Plan the day",
      enabled: true,
    });
    const off = await call(editor, "PATCH", path, { enabled: false });
    expect(updatedSchema.parse(off.body)).toMatchObject({ enabled: false, nextFireAt: null });
    const on = await call(editor, "PATCH", path, { enabled: true });
    expect(updatedSchema.parse(on.body).nextFireAt).not.toBeNull();

    const fired = await call(editor, "POST", `${path}/trigger`);
    expect(fired.status).toBe(202);
    expect(fired.body).toEqual({ jobKey: expect.any(String), activeRun: null });

    // A heartbeat that has run has a tick thread, which a space does not serve.
    await runInTenant(spaceId, () => withTransaction(pool, (client) => getOrCreateTickThread(client, entry.id)));
    for (const member of [viewer, editor, owner]) {
      expect(await listed(member, projectId)).toEqual([
        { ...entry, ...updatedSchema.parse(on.body), ruleLabel: expect.any(String) },
      ]);
    }
    const before = await listed(viewer, projectId);
    await expectReadOnly("PATCH", path, { name: "Renamed" });
    await expectReadOnly("PATCH", path, { enabled: false });
    await expectReadOnly("POST", `${path}/trigger`);
    expect(await listed(viewer, projectId)).toEqual(before);
  });
});

describe("the instructions of a space project", () => {
  const sections = (purpose: string) => ({ purpose, allowed: "", notAllowed: "", generalInstructions: "" });

  async function ownerOfGuidance(projectId: string): Promise<string | undefined> {
    const { rows } = await admin.query<{ owner_user_id: string }>(
      "SELECT owner_user_id FROM project_agent_guidance WHERE project_item_id = $1",
      [projectId],
    );
    return rows[0]?.owner_user_id;
  }

  async function save(caller: Caller, projectId: string, purpose: string, expectedUpdatedAt: string | null) {
    return call(caller, "PUT", `/projects/${projectId}/agent-guidance`, {
      sections: sections(purpose),
      expectedUpdatedAt,
    });
  }

  async function saved(caller: Caller, projectId: string, purpose: string, expectedUpdatedAt: string | null) {
    const answer = await save(caller, projectId, purpose, expectedUpdatedAt);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return guidanceSchema.parse(answer.body);
  }

  it("are saved by an editor first and after the owner, and a stale version answers 409", async () => {
    const projectId = await createProject("Trip");
    await expectReadOnly("PUT", `/projects/${projectId}/agent-guidance`, {
      sections: sections("Viewer"),
      expectedUpdatedAt: null,
    });
    expect(await ownerOfGuidance(projectId)).toBeUndefined();

    const first = await saved(editor, projectId, "Plan the trip", null);
    expect(await ownerOfGuidance(projectId)).toBe(owner.userId);
    const second = await saved(owner, projectId, "Plan the whole trip", first.updatedAt);
    const third = await saved(editor, projectId, "Book the trip", second.updatedAt);
    expect(await ownerOfGuidance(projectId)).toBe(owner.userId);

    const stale = await save(editor, projectId, "Stale", first.updatedAt);
    expect(stale.status).toBe(409);
    expect(errorBody.parse(stale.body).error.code).toBe("version_conflict");

    const read = await call(viewer, "GET", `/projects/${projectId}/agent-guidance`);
    expect(read.status).toBe(200);
    expect(guidanceSchema.parse(read.body)).toMatchObject({
      sections: { purpose: "Book the trip" },
      updatedAt: third.updatedAt,
    });
  });

  it("take an editor's drift decision, and the space's owner is notified", async () => {
    const projectId = await createProject("Garden");
    const guidance = await saved(editor, projectId, "Keep the garden", null);
    const subject = { mcpTool: "search_web", databaseId: null };
    const { finding } = await runInTenant(spaceId, () =>
      withTransaction(pool, (client) =>
        agentGuidanceDriftFindingsStore.upsertActive(client, {
          projectItemId: projectId,
          fingerprint: fingerprintGuidanceDriftSubject(projectId, "behavior", subject),
          payload: {
            kind: "behavior",
            subject,
            claim: "The agent searches the web",
            evidence: { runIds: [randomUUID()], count: 3 },
            suggestedAllowedLine: "Search the web",
            suggestedNotAllowedLine: "Do not search the web",
            severity: "warning",
          },
          seenAt: new Date(),
        }),
      ),
    );
    const listedFindings = await call(viewer, "GET", `/projects/${projectId}/agent-guidance/drift`);
    expect(listedFindings.status).toBe(200);
    expect(listedFindings.body).toMatchObject({
      guidanceUpdatedAt: guidance.updatedAt,
      findings: [{ id: finding.id }],
    });
    const decision = { choice: "allow", expectedGuidanceUpdatedAt: guidance.updatedAt };
    await expectReadOnly("POST", `/agent-guidance-drift/${finding.id}/resolve`, decision);

    const resolved = await call(editor, "POST", `/agent-guidance-drift/${finding.id}/resolve`, decision);

    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(resolved.body).toMatchObject({
      finding: { id: finding.id, status: "resolved" },
      guidance: { sections: { allowed: "- Search the web" } },
    });
    const { rows } = await admin.query<{ tenant_id: string; user_id: string }>(
      "SELECT tenant_id, user_id FROM notifications WHERE kind = 'agent_guidance_drift_resolved' AND source_id = $1",
      [finding.id],
    );
    expect(rows).toEqual([{ tenant_id: spaceId, user_id: owner.userId }]);
  });
});
