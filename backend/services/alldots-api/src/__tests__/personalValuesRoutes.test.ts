import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant, type SpaceMemberRole } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// A member's own values of a shared item over HTTP: `PUT /api/items/:id/personal`, and what a read of the item, a
// database query and an item write answer around it.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const itemBody = z.object({
  id: z.string(),
  version: z.string(),
  properties: z.record(z.string(), z.unknown()),
});
const queryBody = z.object({ items: z.array(itemBody) });
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const errorBody = z.object({ error: z.object({ code: z.string() }) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface TestSpace {
  id: string;
  editor: Caller;
  otherEditor: Caller;
  viewer: Caller;
  projectsDatabaseId: string;
}

describe("personal values over HTTP", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let space: TestSpace;

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    space = await newSpace();
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function newCaller(): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale: "en",
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return { userId: user.id, tenantId, headers: { Authorization: `Bearer ${token}` } };
  }

  async function addMember(spaceId: string, user: Caller, role: SpaceMemberRole): Promise<void> {
    await adminPool.query(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')",
      [spaceId, user.userId, role],
    );
  }

  async function newSpace(): Promise<TestSpace> {
    const owner = await newCaller();
    const editor = await newCaller();
    const otherEditor = await newCaller();
    const viewer = await newCaller();
    const id = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(id, editor, "editor");
    await addMember(id, otherEditor, "editor");
    await addMember(id, viewer, "viewer");
    const response = await fetch(`${baseUrl}/api/spaces/${id}/api/databases`, { headers: owner.headers });
    const projects = databaseList
      .parse(await response.json())
      .databases.find((database) => database.key === "projects");
    if (!projects) throw new Error("The space has no Projects database");
    return { id, editor, otherEditor, viewer, projectsDatabaseId: projects.id };
  }

  const send = (caller: Caller, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/spaces/${space.id}/api${path}`, {
      method,
      headers: { ...caller.headers, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function createProject(name: string): Promise<z.infer<typeof itemBody>> {
    const response = await send(space.editor, "POST", `/databases/${space.projectsDatabaseId}/items`, {
      properties: { name },
    });
    expect(response.status).toBe(201);
    return itemBody.parse(await response.json());
  }

  const put = (caller: Caller, itemId: string, values: unknown): Promise<Response> =>
    send(caller, "PUT", `/items/${itemId}/personal`, { values });

  async function pinnedOf(caller: Caller, itemId: string): Promise<[unknown, unknown]> {
    const detail = itemBody.parse(await (await send(caller, "GET", `/items/${itemId}`)).json());
    const queried = queryBody.parse(
      await (await send(caller, "POST", `/databases/${space.projectsDatabaseId}/query`, {})).json(),
    );
    const row = queried.items.find((item) => item.id === itemId);
    expect(row?.properties.pinned).toEqual(detail.properties.pinned);
    return [detail.properties.pinned, detail.properties.privateNote];
  }

  it("keeps what each member set to the member, whatever their role", async () => {
    const project = await createProject("Garden");

    for (const [caller, note] of [
      [space.editor, "first editor"],
      [space.viewer, "viewer"],
    ] as const) {
      const response = await put(caller, project.id, { pinned: true, privateNote: note });
      expect(response.status, await response.clone().text()).toBe(200);
      expect(itemBody.parse(await response.json()).properties).toMatchObject({ pinned: true, privateNote: note });
    }

    expect(await pinnedOf(space.editor, project.id)).toEqual([true, "first editor"]);
    expect(await pinnedOf(space.viewer, project.id)).toEqual([true, "viewer"]);
    expect(await pinnedOf(space.otherEditor, project.id)).toEqual([undefined, undefined]);
  });

  it("answers a viewer's item write of a personal property 403 while their personal write is answered 200", async () => {
    const project = await createProject("Garden");

    const refused = await send(space.viewer, "PATCH", `/items/${project.id}`, {
      properties: { pinned: true },
      ifVersion: project.version,
    });
    expect(refused.status).toBe(403);
    expect(errorBody.parse(await refused.json()).error.code).toBe("space_read_only");
    expect((await put(space.viewer, project.id, { pinned: true })).status).toBe(200);
  });

  it("answers an editor's item write of a personal property 400 and changes nothing", async () => {
    const project = await createProject("Garden");

    const patched = await send(space.editor, "PATCH", `/items/${project.id}`, {
      properties: { pinned: true },
      ifVersion: project.version,
    });
    expect(patched.status).toBe(400);
    expect(errorBody.parse(await patched.json()).error.code).toBe("validation_failed");
    const created = await send(space.editor, "POST", `/databases/${space.projectsDatabaseId}/items`, {
      properties: { name: "Created", privateNote: "mine" },
    });
    expect(created.status).toBe(400);
    expect(await pinnedOf(space.editor, project.id)).toEqual([undefined, undefined]);
  });

  it.each([
    ["a body without values", undefined],
    ["values that are not an object", "pinned"],
    ["a property that is not personal", { name: "Renamed" }],
    ["a value of the wrong type", { pinned: "yes" }],
  ])("answers %s with 400 on the personal route", async (_label, values) => {
    const project = await createProject("Garden");

    const response = await put(space.editor, project.id, values);
    expect(response.status).toBe(400);
    expect(errorBody.parse(await response.json()).error.code).toBe("validation_failed");
  });
});
