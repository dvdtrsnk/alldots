import { createServer, request as httpRequest, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { CAPABILITY_IDS, runInTenant, type SpaceMemberRole } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  mintMcpRunCredential,
  provisionTenant,
  withTransaction,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// The content listeners (page Markdown, file and blob upload, blob download, schema) serve the space form through the
// same edge check as the route-table routes: the membership is read before a byte of the body is.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();
const NOT_FOUND = { error: { code: "not_found" } };

const itemBody = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });
const fileBody = z.object({ id: z.string(), properties: z.object({ file: z.object({ blobId: z.string() }) }) });
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface TestSpace {
  id: string;
  owner: Caller;
  editor: Caller;
  viewer: Caller;
  tasksDatabaseId: string;
}

describe("the content listeners in a space", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let port: number;
  let space: TestSpace;
  let otherSpace: TestSpace;
  let stranger: Caller;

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
    port = address.port;
    baseUrl = `http://127.0.0.1:${port}`;
    stranger = await newCaller();
    space = await newSpace();
    otherSpace = await newSpace();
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
    const viewer = await newCaller();
    const id = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(id, editor, "editor");
    await addMember(id, viewer, "viewer");
    const response = await fetch(`${baseUrl}/api/spaces/${id}/api/databases`, { headers: owner.headers });
    const tasks = databaseList.parse(await response.json()).databases.find((database) => database.key === "tasks");
    if (!tasks) throw new Error("The space has no Tasks database");
    return { id, owner, editor, viewer, tasksDatabaseId: tasks.id };
  }

  const inSpace = (
    target: TestSpace,
    caller: Caller,
    method: string,
    path: string,
    options: { body?: string | Buffer; headers?: Record<string, string> } = {},
  ): Promise<Response> =>
    fetch(`${baseUrl}/api/spaces/${target.id}/api${path}`, {
      method,
      headers: { ...caller.headers, ...options.headers },
      ...(options.body === undefined ? {} : { body: options.body }),
    });

  async function createTask(caller: Caller): Promise<string> {
    const response = await inSpace(space, caller, "POST", `/databases/${space.tasksDatabaseId}/items`, {
      body: JSON.stringify({ properties: { name: "A task" } }),
      headers: { "Content-Type": "application/json" },
    });
    expect(response.status).toBe(201);
    return itemBody.parse(await response.json()).id;
  }

  async function uploadFile(caller: Caller, content = `ID3 audio of ${randomUUID()}`): Promise<Response> {
    return inSpace(space, caller, "POST", "/files", {
      body: content,
      headers: { "Content-Type": "audio/mpeg", "X-Filename": "space.mp3" },
    });
  }

  /**
   * The answer to a request whose headers promise a body that is never sent. A listener that read the body before
   * refusing would wait for it, so an answer is proof the body was not read.
   */
  function answerWithoutBody(
    path: string,
    caller: Caller,
    method: string,
    headers: Record<string, string>,
  ): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path, method, headers: { ...caller.headers, "Content-Length": "1000", ...headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            req.destroy();
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.flushHeaders();
    });
  }

  // `table` and `column` are members of the literal unions, never caller input.
  const rowTenant = async (
    table: "items" | "blobs" | "docs",
    column: "id" | "item_id",
    id: string,
  ): Promise<string | undefined> =>
    (await adminPool.query<{ tenant_id: string }>(`SELECT tenant_id FROM ${table} WHERE ${column} = $1`, [id])).rows[0]
      ?.tenant_id;

  describe("an editor's file upload", () => {
    it("creates the Files item and its blob in the space, and members download it through the space form only", async () => {
      const content = `ID3 audio of ${randomUUID()}`;
      const uploaded = await uploadFile(space.editor, content);
      expect(uploaded.status).toBe(201);
      const file = fileBody.parse(await uploaded.json());

      expect(await rowTenant("items", "id", file.id)).toBe(space.id);
      expect(await rowTenant("blobs", "id", file.properties.file.blobId)).toBe(space.id);
      const { rows } = await adminPool.query<{ storage_key: string }>("SELECT storage_key FROM blobs WHERE id = $1", [
        file.properties.file.blobId,
      ]);
      expect(rows[0]?.storage_key.startsWith(`${space.id}/`)).toBe(true);

      for (const member of [space.owner, space.editor, space.viewer]) {
        const download = await inSpace(space, member, "GET", `/blobs/${file.properties.file.blobId}`);
        expect(download.status).toBe(200);
        expect(await download.text()).toBe(content);
      }
      const blobPath = `/blobs/${file.properties.file.blobId}`;
      for (const [label, answer] of [
        [
          "the personal form of the uploader",
          await fetch(`${baseUrl}/api${blobPath}`, { headers: space.editor.headers }),
        ],
        ["another space the uploader belongs to", await inSpace(otherSpace, otherSpace.editor, "GET", blobPath)],
        ["a user outside the space", await inSpace(space, stranger, "GET", blobPath)],
      ] as const) {
        expect(answer.status, label).toBe(404);
      }
    });

    it("leaves the personal tenant of the uploader without the upload", async () => {
      const uploaded = fileBody.parse(await (await uploadFile(space.editor)).json());

      const { rows } = await adminPool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM blobs WHERE tenant_id = $1 AND id = $2",
        [space.editor.tenantId, uploaded.properties.file.blobId],
      );
      expect(rows[0]?.count).toBe("0");
    });
  });

  describe("a viewer", () => {
    it.each([
      ["a page Markdown replace", "PUT", "/items/ID/page.md", { "Content-Type": "text/markdown", "If-Match": '"A"' }],
      ["a page Markdown insert", "POST", "/items/ID/page/insert", { "Content-Type": "application/json" }],
      ["a file upload", "POST", "/files", { "Content-Type": "audio/mpeg", "X-Filename": "viewer.mp3" }],
      ["a blob upload", "POST", "/blobs", { "Content-Type": "image/png" }],
    ])("is refused %s with 403 space_read_only before the body is read", async (_label, method, path, headers) => {
      const itemId = await createTask(space.editor);
      const answer = await answerWithoutBody(
        `/api/spaces/${space.id}/api${path.replace("ID", itemId)}`,
        space.viewer,
        method,
        headers,
      );

      expect(answer).toEqual({ status: 403, body: { error: { code: "space_read_only" } } });
    });

    it("stores nothing when it uploads", async () => {
      const count = async (): Promise<string> =>
        (
          await adminPool.query<{ count: string }>("SELECT count(*)::text AS count FROM blobs WHERE tenant_id = $1", [
            space.id,
          ])
        ).rows[0]!.count;
      const before = await count();

      const refused = await uploadFile(space.viewer);
      expect(refused.status).toBe(403);
      expect(await count()).toBe(before);
    });

    it("reads a page as Markdown and the schema, as an owner does", async () => {
      const itemId = await createTask(space.editor);

      for (const caller of [space.owner, space.viewer]) {
        expect((await inSpace(space, caller, "GET", `/items/${itemId}/page.md`)).status).toBe(200);
        expect((await inSpace(space, caller, "GET", "/schema")).status).toBe(200);
      }
    });
  });

  describe("the schema's personal flag", () => {
    const schemaBody = z.object({
      databases: z.array(
        z.object({
          key: z.string().nullable(),
          properties: z.array(z.object({ key: z.string(), personal: z.boolean() })),
        }),
      ),
    });

    // The flags the seed stored for one tenant, as "<database>.<property>" in order.
    async function seededPersonal(tenantId: string): Promise<string[]> {
      const { rows } = await adminPool.query<{ name: string }>(
        `SELECT d.key || '.' || p.key AS name
           FROM properties p JOIN databases d ON d.id = p.database_id
          WHERE p.tenant_id = $1 AND p.personal
          ORDER BY name`,
        [tenantId],
      );
      return rows.map((row) => row.name);
    }

    function publishedPersonal(body: unknown): string[] {
      return schemaBody
        .parse(body)
        .databases.flatMap((database) =>
          database.properties
            .filter((property) => property.personal)
            .map((property) => `${database.key}.${property.key}`),
        )
        .sort();
    }

    it("marks exactly the properties the seed marks personal in a personal tenant", async () => {
      const response = await fetch(`${baseUrl}/api/schema`, { headers: stranger.headers });
      expect(response.status).toBe(200);

      const seeded = await seededPersonal(stranger.tenantId);
      expect(seeded).toEqual(expect.arrayContaining(["projects.pinned", "tasks.manualOrder", "tasks.alarm"]));
      expect(publishedPersonal(await response.json())).toEqual(seeded);
    });

    it("marks exactly the properties the seed marks personal in a space, the private notes included", async () => {
      const response = await inSpace(space, space.viewer, "GET", "/schema");
      expect(response.status).toBe(200);

      const seeded = await seededPersonal(space.id);
      expect(seeded).toEqual(
        expect.arrayContaining(["projects.pinned", "projects.privateNote", "tasks.notifications", "tasks.privateNote"]),
      );
      expect(publishedPersonal(await response.json())).toEqual(seeded);
    });
  });

  describe("an editor's page Markdown", () => {
    it("replaces and inserts in the space, with the document row in the space tenant", async () => {
      const itemId = await createTask(space.editor);
      const read = await inSpace(space, space.editor, "GET", `/items/${itemId}/page.md`);
      const etag = read.headers.get("etag");
      expect(etag).not.toBeNull();

      const replaced = await inSpace(space, space.editor, "PUT", `/items/${itemId}/page.md`, {
        body: "Replaced in a space",
        headers: { "Content-Type": "text/markdown", "If-Match": etag! },
      });
      expect(replaced.status).toBe(200);
      const inserted = await inSpace(space, space.owner, "POST", `/items/${itemId}/page/insert`, {
        body: JSON.stringify({ placement: "end", markdown: "Inserted in a space" }),
        headers: { "Content-Type": "application/json" },
      });
      expect(inserted.status).toBe(200);

      expect(await rowTenant("docs", "item_id", itemId)).toBe(space.id);
      const markdown = await (await inSpace(space, space.viewer, "GET", `/items/${itemId}/page.md`)).text();
      expect(markdown).toContain("Replaced in a space");
      expect(markdown).toContain("Inserted in a space");
    });
  });

  describe("a user who is no member", () => {
    it.each([
      ["a page Markdown read", "GET", "/items/ID/page.md", {}],
      ["a page Markdown replace", "PUT", "/items/ID/page.md", { "Content-Type": "text/markdown", "If-Match": '"A"' }],
      ["a file upload", "POST", "/files", { "Content-Type": "audio/mpeg", "X-Filename": "stranger.mp3" }],
      ["a blob upload", "POST", "/blobs", { "Content-Type": "image/png" }],
      ["a blob download", "GET", `/blobs/${randomUUID()}`, {}],
      ["the schema", "GET", "/schema", {}],
    ])("gets the unknown-space 404 for %s, before the body is read", async (_label, method, path, headers) => {
      const itemId = await createTask(space.editor);
      const refused = await answerWithoutBody(
        `/api/spaces/${space.id}/api${path.replace("ID", itemId)}`,
        stranger,
        method,
        headers,
      );
      const unknown = await answerWithoutBody(
        `/api/spaces/${randomUUID()}/api${path.replace("ID", itemId)}`,
        stranger,
        method,
        headers,
      );

      expect(refused).toEqual({ status: 404, body: NOT_FOUND });
      expect(unknown).toEqual(refused);
    });
  });

  describe("a scoped agent run credential", () => {
    async function mintCredential(caller: Caller): Promise<{ headers: Record<string, string>; hostItemId: string }> {
      const minted = await runInTenant(caller.tenantId, async () => {
        const projectItemId = await createTestProjectItem(runtimePool);
        return withTransaction(runtimePool, (client) =>
          mintMcpRunCredential(client, { projectItemId, capabilities: [...CAPABILITY_IDS], userId: caller.userId }),
        );
      });
      const hostItemId = await runInTenant(caller.tenantId, async () => {
        const chokePoint = createChokePoint(runtimePool);
        const database = await chokePoint.createDatabase({ name: "Personal pages" });
        return (await chokePoint.createItem({ databaseId: database.id, properties: {} })).id;
      });
      return { headers: { Authorization: `Bearer ${minted.token}` }, hostItemId };
    }

    it("writes a page in the personal tenant of its user, and gets the unknown-space 404 on every space-scoped path", async () => {
      const { headers, hostItemId } = await mintCredential(space.editor);
      const credential: Caller = { ...space.editor, headers };
      const itemId = await createTask(space.editor);

      const personal = await fetch(`${baseUrl}/api/items/${hostItemId}/page/insert`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ placement: "end", markdown: "From a run" }),
      });
      expect(personal.status).toBe(200);

      const json = { "Content-Type": "application/json" };
      for (const [method, path, requestHeaders, body] of [
        ["POST", `/items/${itemId}/page/insert`, json, JSON.stringify({ placement: "end", markdown: "x" })],
        ["PUT", `/items/${itemId}/page.md`, { "Content-Type": "text/markdown", "If-Match": '"A"' }, "x"],
        ["GET", `/items/${itemId}/page.md`, {}, undefined],
        ["GET", `/items/${itemId}`, {}, undefined],
        ["POST", "/files", { "Content-Type": "audio/mpeg", "X-Filename": "run.mp3" }, `ID3 audio of ${randomUUID()}`],
        ["GET", "/schema", {}, undefined],
      ] as const) {
        const answer = await inSpace(space, credential, method, path, {
          headers: requestHeaders,
          ...(body === undefined ? {} : { body }),
        });
        expect(answer.status, `${method} ${path}`).toBe(404);
        expect(await answer.json()).toEqual(NOT_FOUND);
      }
      const pageOfTask = await inSpace(space, space.editor, "GET", `/items/${itemId}/page.md`);
      expect(await pageOfTask.text()).not.toContain("x");
    });

    it("answers a bearer token that is no credential and no session with 401, as the personal form does", async () => {
      const answer = await inSpace(
        space,
        { ...space.editor, headers: { Authorization: "Bearer nope" } },
        "GET",
        "/schema",
      );

      expect(answer.status).toBe(401);
    });
  });
});
