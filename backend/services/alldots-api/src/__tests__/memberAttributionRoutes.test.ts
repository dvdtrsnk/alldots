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
  createDocStore,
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

// What an item route and a page route record about the acting user, and what the `member` property refuses over HTTP.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const attributedItem = z.object({
  id: z.string(),
  version: z.string(),
  properties: z.record(z.string(), z.unknown()),
  createdBy: z.string().nullable(),
  lastEditedBy: z.string().nullable(),
});
const queryBody = z.object({ items: z.array(attributedItem) });
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const errorBody = z.object({ error: z.object({ code: z.string() }) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface TestSpace {
  id: string;
  owner: Caller;
  editor: Caller;
  otherEditor: Caller;
  tasksDatabaseId: string;
}

describe("attribution and assignees over HTTP", () => {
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
    const id = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(id, editor, "editor");
    await addMember(id, otherEditor, "editor");
    const response = await fetch(`${baseUrl}/api/spaces/${id}/api/databases`, { headers: owner.headers });
    const tasks = databaseList.parse(await response.json()).databases.find((database) => database.key === "tasks");
    if (!tasks) throw new Error("The space has no Tasks database");
    return { id, owner, editor, otherEditor, tasksDatabaseId: tasks.id };
  }

  const json = { "Content-Type": "application/json" };

  const send = (caller: Caller, method: string, path: string, body?: unknown, target?: TestSpace): Promise<Response> =>
    fetch(`${baseUrl}${target === undefined ? "" : `/api/spaces/${target.id}`}/api${path}`, {
      method,
      headers: { ...caller.headers, ...json },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  async function createTask(caller: Caller, properties: Record<string, unknown>): Promise<Response> {
    return send(caller, "POST", `/databases/${space.tasksDatabaseId}/items`, { properties }, space);
  }

  const patchTask = (
    caller: Caller,
    item: { id: string; version: string },
    properties: Record<string, unknown>,
  ): Promise<Response> => send(caller, "PATCH", `/items/${item.id}`, { properties, ifVersion: item.version }, space);

  async function parsed(response: Response, status: number): Promise<z.infer<typeof attributedItem>> {
    expect(response.status).toBe(status);
    return attributedItem.parse(await response.json());
  }

  describe("the item envelope in a space", () => {
    it("names the creating editor, then the editor of an update, on the create, the read and a database query", async () => {
      const created = await parsed(await createTask(space.editor, { name: "Attributed" }), 201);
      expect(created).toMatchObject({ createdBy: space.editor.userId, lastEditedBy: space.editor.userId });

      const updated = await parsed(await patchTask(space.otherEditor, created, { name: "Renamed" }), 200);
      expect(updated).toMatchObject({ createdBy: space.editor.userId, lastEditedBy: space.otherEditor.userId });

      const read = await parsed(await send(space.owner, "GET", `/items/${created.id}`, undefined, space), 200);
      expect(read).toMatchObject({ createdBy: space.editor.userId, lastEditedBy: space.otherEditor.userId });

      const queried = queryBody.parse(
        await (
          await send(space.owner, "POST", `/databases/${space.tasksDatabaseId}/query`, { limit: 100 }, space)
        ).json(),
      );
      expect(queried.items.find((item) => item.id === created.id)).toMatchObject({
        createdBy: space.editor.userId,
        lastEditedBy: space.otherEditor.userId,
      });
    });
  });

  describe("the item envelope in a personal tenant", () => {
    it("names the session user on create and update", async () => {
      const person = await newCaller();
      const databases = databaseList.parse(await (await send(person, "GET", "/databases")).json());
      const tasks = databases.databases.find((database) => database.key === "tasks")!;
      const created = await parsed(
        await send(person, "POST", `/databases/${tasks.id}/items`, { properties: { name: "Mine" } }),
        201,
      );
      expect(created).toMatchObject({ createdBy: person.userId, lastEditedBy: person.userId });
      const updated = await parsed(
        await send(person, "PATCH", `/items/${created.id}`, { properties: { name: "X" }, ifVersion: created.version }),
        200,
      );
      expect(updated).toMatchObject({ createdBy: person.userId, lastEditedBy: person.userId });
    });

    it("has no assignees property in its Tasks", async () => {
      const person = await newCaller();
      const databases = databaseList.parse(await (await send(person, "GET", "/databases")).json());
      const tasks = databases.databases.find((database) => database.key === "tasks")!;
      const refused = await send(person, "POST", `/databases/${tasks.id}/items`, {
        properties: { name: "Mine", assignees: [person.userId] },
      });
      expect(refused.status).toBe(400);
    });
  });

  describe("a page edit through the page routes", () => {
    it("names the editing user on the page summary", async () => {
      const task = await parsed(await createTask(space.editor, { name: "Page host" }), 201);
      const summaryOf = () =>
        runInTenant(space.id, () => createDocStore(runtimePool).getPageSummary(task.id, "en")).then((summary) => ({
          lastEditedBy: summary.lastEditedBy,
          lastEditedByUserId: summary.lastEditedByUserId,
        }));

      const inserted = await send(
        space.editor,
        "POST",
        `/items/${task.id}/page/insert`,
        { placement: "end", markdown: "First" },
        space,
      );
      expect(inserted.status).toBe(200);
      expect(await summaryOf()).toEqual({ lastEditedBy: "user", lastEditedByUserId: space.editor.userId });

      const other = await send(
        space.otherEditor,
        "POST",
        `/items/${task.id}/page/insert`,
        { placement: "end", markdown: "Second" },
        space,
      );
      expect(other.status).toBe(200);
      expect(await summaryOf()).toEqual({ lastEditedBy: "user", lastEditedByUserId: space.otherEditor.userId });
    });
  });

  describe("assignees", () => {
    it("accepts an active member and refuses a user outside the space, changing nothing", async () => {
      const stranger = await newCaller();
      const task = await parsed(
        await createTask(space.editor, { name: "Assigned", assignees: [space.owner.userId] }),
        201,
      );
      expect(task.properties.assignees).toEqual([space.owner.userId]);

      const refused = await patchTask(space.editor, task, { assignees: [stranger.userId] });
      expect(refused.status).toBe(400);
      expect(errorBody.parse(await refused.json()).error.code).toBe("validation_failed");
      const refusedCreate = await createTask(space.editor, { name: "Nobody", assignees: [stranger.userId] });
      expect(refusedCreate.status).toBe(400);

      const read = await parsed(await send(space.owner, "GET", `/items/${task.id}`, undefined, space), 200);
      expect(read.properties.assignees).toEqual([space.owner.userId]);
      expect(read.lastEditedBy).toBe(space.editor.userId);
    });

    it("filters a database query by `in` and `is_empty`", async () => {
      const assigned = await parsed(
        await createTask(space.editor, { name: "Filtered", assignees: [space.otherEditor.userId] }),
        201,
      );
      const open = await parsed(await createTask(space.editor, { name: "Filtered open", assignees: [] }), 201);
      const idsFor = async (filter: unknown): Promise<string[]> =>
        queryBody
          .parse(
            await (
              await send(
                space.owner,
                "POST",
                `/databases/${space.tasksDatabaseId}/query`,
                { filter, limit: 100 },
                space,
              )
            ).json(),
          )
          .items.map((item) => item.id);

      const withMember = await idsFor({ type: "in", property: "assignees", value: [space.otherEditor.userId] });
      expect(withMember).toContain(assigned.id);
      expect(withMember).not.toContain(open.id);
      const unassigned = await idsFor({ type: "is_empty", property: "assignees" });
      expect(unassigned).toContain(open.id);
      expect(unassigned).not.toContain(assigned.id);
    });

    it("refuses a sort by assignees", async () => {
      const response = await send(
        space.owner,
        "POST",
        `/databases/${space.tasksDatabaseId}/query`,
        { sort: [{ property: "assignees", direction: "asc" }] },
        space,
      );
      expect(response.status).toBe(400);
    });
  });
});
