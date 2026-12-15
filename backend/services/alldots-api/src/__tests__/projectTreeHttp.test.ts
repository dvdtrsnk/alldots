import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, getTenantZeroId, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createUser,
  createViewTypeRegistry,
  getDatabaseByModuleId,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  seedSystem,
  withTransaction,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// Seeding the system databases of the tenant is the slow part of this file.
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const PASSWORD = "s3cret-password";
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

/** The most targets of one relation property an item read expands. */
const RELATION_EXPANSION_LIMIT = 50;

const relationTarget = z
  .object({
    id: z.string(),
    databaseId: z.string(),
    databaseKey: z.string().nullable(),
    title: z.string(),
    metadata: z.record(z.string(), z.unknown()),
  })
  .passthrough();
type RelationTarget = z.infer<typeof relationTarget>;

const itemEnvelope = z
  .object({
    id: z.string(),
    databaseId: z.string(),
    deletedAt: z.string().nullable(),
    properties: z.record(z.string(), z.unknown()),
    relations: z.record(z.string(), z.array(relationTarget)).optional(),
    relationsTruncated: z.array(z.string()).optional(),
  })
  .passthrough();
type ItemEnvelope = z.infer<typeof itemEnvelope>;

const queryEnvelope = z.object({ items: z.array(itemEnvelope), nextCursor: z.string().nullable() });
const deleteImpactBody = z.object({ related: z.array(z.unknown()) }).passthrough();
const errorBody = z.object({ error: z.object({ code: z.string() }).passthrough() });

let admin: Pool;
let runtime: Pool;
let server: Server;
let baseUrl: string;
let token: string;
let projectsDatabaseId: string;
let tasksDatabaseId: string;

async function databaseIdOf(moduleId: string): Promise<string> {
  const database = await runInTenant(getTenantZeroId(), () =>
    withTransaction(runtime, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`Missing ${moduleId} database`);
  return database.id;
}

async function rest(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

/** A project through the REST write route, under `parentId` in the same write when one is named. */
async function createProject(name: string, parentId?: string): Promise<string> {
  const created = await rest("POST", `/api/databases/${projectsDatabaseId}/items`, {
    properties: { name },
    ...(parentId === undefined ? {} : { relations: [{ propertyKey: "parent", targetItemIds: [parentId] }] }),
  });
  expect(created.status).toBe(201);
  return itemEnvelope.parse(created.json).id;
}

async function createTask(name: string, projectId: string): Promise<string> {
  const created = await rest("POST", `/api/databases/${tasksDatabaseId}/items`, {
    properties: { name },
    relations: [{ propertyKey: "project", targetItemIds: [projectId] }],
  });
  expect(created.status).toBe(201);
  return itemEnvelope.parse(created.json).id;
}

async function trash(itemId: string): Promise<void> {
  expect((await rest("DELETE", `/api/items/${itemId}`)).status).toBe(200);
}

async function restore(itemId: string): Promise<void> {
  expect((await rest("POST", `/api/items/${itemId}/restore`)).status).toBe(200);
}

/** One item with the named relation properties expanded, as a client reads it. */
async function readItem(itemId: string, relationKeys: readonly string[]): Promise<ItemEnvelope> {
  const expansion = relationKeys.map((key) => `relations.${key}=`).join("&");
  const read = await rest("GET", `/api/items/${itemId}?include=relations&${expansion}`);
  expect(read.status).toBe(200);
  return itemEnvelope.parse(read.json);
}

/** Every live project of the tenant, read as the all-projects list reads them, keyed by id. */
async function listProjects(relationKeys: readonly string[]): Promise<Map<string, ItemEnvelope>> {
  const items = new Map<string, ItemEnvelope>();
  let cursor: string | null = null;
  do {
    const page = await rest("POST", `/api/databases/${projectsDatabaseId}/query`, {
      include: { relations: Object.fromEntries(relationKeys.map((key) => [key, []])) },
      limit: 100,
      ...(cursor === null ? {} : { cursor }),
    });
    expect(page.status).toBe(200);
    const parsed = queryEnvelope.parse(page.json);
    for (const item of parsed.items) items.set(item.id, item);
    cursor = parsed.nextCursor;
  } while (cursor !== null);
  return items;
}

const idsOf = (targets: readonly RelationTarget[] | undefined): string[] => (targets ?? []).map((t) => t.id).sort();

describe("the project tree over HTTP", () => {
  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
    await resetDatabase(admin);
    const tenantId = getTenantZeroId();
    const user = await createUser(admin, {
      email: `${randomUUID()}@example.com`,
      passwordHash: await hashPassword(PASSWORD),
      tenantId,
      locale: "en",
    });
    await runInTenant(tenantId, () => seedSystem(runtime, createViewTypeRegistry()));
    token = (
      await runInTenant(tenantId, () =>
        login(admin, { email: user.email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
      )
    ).token;
    // The runtime role serves the requests, so row-level security applies to every read below.
    server = createServer(
      await createDispatcher(runtime, {
        passwordResetMailer: noopMailer,
        appBaseUrl: "http://localhost",
        setupToken: "unused-setup-token",
        moduleRegistry,
        blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
        maxFileSizeBytes: 10 * 1024 * 1024,
      }),
    );
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    projectsDatabaseId = await databaseIdOf("projects");
    tasksDatabaseId = await databaseIdOf("tasks");
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    // A failed `beforeAll` leaves what it did not reach unset; closing only what exists keeps that failure visible.
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
    await runtime?.end();
    await admin?.end();
  });

  describe("GET /api/items/:id/delete-impact", () => {
    async function impactOf(itemId: string): Promise<z.infer<typeof deleteImpactBody>> {
      const res = await rest("GET", `/api/items/${itemId}/delete-impact`);
      expect(res.status).toBe(200);
      return deleteImpactBody.parse(res.json);
    }

    it("carries the live direct children of a project as the top-level number subprojects", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      await createProject("Second child project", parent);
      await createProject("Grandchild project", child);

      const impact = await impactOf(parent);

      expect(impact.subprojects).toBe(2);
      expect(typeof impact.subprojects).toBe("number");
    });

    it("does not count a trashed child, and counts it again once it is restored", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      await createProject("Second child project", parent);

      await trash(child);
      expect((await impactOf(parent)).subprojects).toBe(1);

      await restore(child);
      expect((await impactOf(parent)).subprojects).toBe(2);
    });

    it("answers 0 for a project without children, and for a child that has a parent but no children", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      expect((await impactOf(child)).subprojects).toBe(0);
      expect((await impactOf(await createProject("Standalone project"))).subprojects).toBe(0);
    });

    it("leaves the other kinds of item without the field", async () => {
      const project = await createProject("Parent project");
      await createProject("Child project", project);
      const task = await createTask("Task of the parent", project);

      expect(await impactOf(task)).not.toHaveProperty("subprojects");
    });

    it("answers an id that is no item with the usual 404", async () => {
      const missing = await rest("GET", `/api/items/${randomUUID()}/delete-impact`);
      expect(missing.status).toBe(404);
      expect(errorBody.parse(missing.json).error.code).toBe("not_found");
    });
  });

  describe("the parent and subprojects of a Projects item (GET /api/items/:id)", () => {
    it("carries no relations unless the read asks for them", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);

      const read = await rest("GET", `/api/items/${child}`);

      expect(read.status).toBe(200);
      const item = itemEnvelope.parse(read.json);
      expect(item.relations).toBeUndefined();
      expect(item.properties).not.toHaveProperty("parent");
    });

    it("names the live parent of a child by id, name and database, as Tasks.project names its project", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      const task = await createTask("Task of the child", child);

      const childRead = await readItem(child, ["parent", "subprojects"]);
      const taskRead = await readItem(task, ["project"]);

      expect(childRead.relations?.parent).toEqual([
        expect.objectContaining({
          id: parent,
          databaseId: projectsDatabaseId,
          databaseKey: "projects",
          title: "Parent project",
        }),
      ]);
      expect(childRead.relations?.parent?.[0]).not.toHaveProperty("hidden");
      // The same expansion, so a client reads `parent` as it reads `project`.
      expect(taskRead.relations?.project).toEqual([
        expect.objectContaining({ id: child, databaseId: projectsDatabaseId, databaseKey: "projects" }),
      ]);
      expect(Object.keys(childRead.relations?.parent?.[0] ?? {}).sort()).toEqual(
        Object.keys(taskRead.relations?.project?.[0] ?? {}).sort(),
      );
      expect(childRead.relationsTruncated).toEqual([]);
    });

    it("carries an empty list for a project without a parent", async () => {
      const root = await createProject("Parent project");
      await createProject("Child project", root);

      const read = await readItem(root, ["parent", "subprojects"]);

      expect(read.relations?.parent).toEqual([]);
    });

    it("carries nothing for a trashed parent, so the child reads as top level, and the parent again once restored", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);

      await trash(parent);
      const whileTrashed = await readItem(child, ["parent"]);
      expect(whileTrashed.deletedAt).toBeNull();
      expect(whileTrashed.relations).toEqual({ parent: [] });
      expect(whileTrashed.relationsTruncated).toEqual([]);

      await restore(parent);
      expect(idsOf((await readItem(child, ["parent"])).relations?.parent)).toEqual([parent]);
    });

    it("lists the live children of a parent and leaves out a trashed child", async () => {
      const parent = await createProject("Parent project");
      const childA = await createProject("Child project A", parent);
      const childB = await createProject("Child project B", parent);
      const grandchild = await createProject("Grandchild project", childA);

      expect(idsOf((await readItem(parent, ["subprojects"])).relations?.subprojects)).toEqual([childA, childB].sort());
      expect(idsOf((await readItem(childA, ["subprojects"])).relations?.subprojects)).toEqual([grandchild]);

      await trash(childB);
      expect(idsOf((await readItem(parent, ["subprojects"])).relations?.subprojects)).toEqual([childA]);
    });

    it("reads the parent name as a plain value, and a project of a renamed parent shows the new name", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      const current = await rest("GET", `/api/items/${parent}`);
      const { version } = z.object({ version: z.string() }).parse(current.json);
      const renamed = await rest("PATCH", `/api/items/${parent}`, {
        properties: { name: "Renamed parent project" },
        ifVersion: version,
      });
      expect(renamed.status).toBe(200);

      expect((await readItem(child, ["parent"])).relations?.parent?.[0]?.title).toBe("Renamed parent project");
    });

    it("expands at most 50 subprojects of a parent and says so, while a child always carries its one parent", async () => {
      const parent = await createProject("Parent project");
      const children: string[] = [];
      for (let index = 0; index <= RELATION_EXPANSION_LIMIT; index += 1) {
        children.push(await createProject(`Child project ${index}`, parent));
      }

      const parentRead = await readItem(parent, ["subprojects"]);
      expect(parentRead.relations?.subprojects).toHaveLength(RELATION_EXPANSION_LIMIT);
      expect(parentRead.relationsTruncated).toEqual(["subprojects"]);
      // The tree is built from the parent each child carries, so no child is lost to the cap.
      for (const child of [children[0]!, children.at(-1)!]) {
        expect(idsOf((await readItem(child, ["parent"])).relations?.parent)).toEqual([parent]);
      }
    });

    it("refuses to expand every relation of Projects at once, so a client names the keys it needs", async () => {
      const project = await createProject("Parent project");

      const unnamed = await rest("GET", `/api/items/${project}?include=relations`);

      expect(unnamed.status).toBe(400);
      expect(errorBody.parse(unnamed.json).error.code).toBe("validation_failed");
    });
  });

  describe("the parent and subprojects of the Projects list (POST /api/databases/:id/query)", () => {
    it("carries no relations unless the query asks for them", async () => {
      const parent = await createProject("Parent project");
      await createProject("Child project", parent);

      const page = await rest("POST", `/api/databases/${projectsDatabaseId}/query`, { limit: 100 });

      expect(page.status).toBe(200);
      for (const item of queryEnvelope.parse(page.json).items) expect(item.relations).toBeUndefined();
    });

    it("gives every project its live parent, and nothing for a root or a child of a trashed parent", async () => {
      const parent = await createProject("Parent project");
      const childA = await createProject("Child project A", parent);
      const childB = await createProject("Child project B", parent);
      const grandchild = await createProject("Grandchild project", childA);
      const trashedParent = await createProject("Trashed parent project");
      const orphan = await createProject("Child of a trashed parent", trashedParent);
      const standalone = await createProject("Standalone project");
      await trash(trashedParent);

      const projects = await listProjects(["parent", "subprojects"]);

      const parentOf = (id: string): string[] => idsOf(projects.get(id)?.relations?.parent);
      expect(parentOf(childA)).toEqual([parent]);
      expect(parentOf(childB)).toEqual([parent]);
      expect(parentOf(grandchild)).toEqual([childA]);
      expect(parentOf(parent)).toEqual([]);
      expect(parentOf(standalone)).toEqual([]);
      // The edge to the trashed parent is stored, but the payload says nothing of it: the child is a root.
      expect(projects.get(orphan)?.relations?.parent).toEqual([]);
      expect(projects.has(trashedParent), "a trashed project is not in the list").toBe(false);
    });

    it("gives the parent and the name of a child in one list, so the tree needs no further call", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);

      const projects = await listProjects(["parent"]);

      const edge = projects.get(child)?.relations?.parent?.[0];
      expect(edge).toMatchObject({ id: parent, title: "Parent project", databaseKey: "projects" });
      expect(projects.get(parent)?.properties.name).toBe("Parent project");
      expect(projects.get(child)?.properties.name).toBe("Child project");
    });

    it("gives the live children of every parent of the page and no trashed one", async () => {
      const parent = await createProject("Parent project");
      const childA = await createProject("Child project A", parent);
      const childB = await createProject("Child project B", parent);
      await trash(childB);

      const projects = await listProjects(["subprojects"]);

      expect(idsOf(projects.get(parent)?.relations?.subprojects)).toEqual([childA]);
      expect(projects.get(childA)?.relations?.subprojects).toEqual([]);
    });

    it("rebuilds the same tree after a parent is trashed and restored, with the same payload", async () => {
      const parent = await createProject("Parent project");
      const child = await createProject("Child project", parent);
      const before = (await listProjects(["parent"])).get(child)?.relations?.parent;
      expect(idsOf(before)).toEqual([parent]);

      await trash(parent);
      expect((await listProjects(["parent"])).get(child)?.relations?.parent).toEqual([]);

      await restore(parent);
      expect((await listProjects(["parent"])).get(child)?.relations?.parent).toEqual(before);
    });
  });
});
