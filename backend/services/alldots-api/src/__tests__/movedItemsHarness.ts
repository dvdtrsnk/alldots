// The server, the people and the projects the tests of requests for moved items share.
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import type { Pool } from "pg";
import { WebSocket } from "ws";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { createProjectTreeWorld } from "@alldots/data/testSupport/projectTreeFixtures";
import type { ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { createSyncServer, wireRealtimeHooks, type SyncServer } from "@alldots/realtime";
import { createDispatcher } from "../app.js";

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

export const itemBody = z.object({
  id: z.string(),
  version: z.string(),
  properties: z.record(z.string(), z.unknown()),
});

export interface Person extends ShareOwner {
  email: string;
  headers: Record<string, string>;
}

export interface Answer {
  status: number;
  space: string | null;
  body: unknown;
  etag: string | null;
  /** Every response header but the time of the answer. */
  headers: Record<string, string>;
}

/** Starts the HTTP and sync servers on a database of its own for the tests of the calling file. */
export function movedItemsHarness() {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let sync: SyncServer;
  const sessions = new Map<string, { tenantId: string; userId: string; sessionId: string }>();

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    // A transfer copies the files the routes stored, so both read one root.
    const filesDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);
    process.env.FILES_STORAGE_DIR = filesDir;
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(filesDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    wireRealtimeHooks(runtimePool);
    sync = await createSyncServer(runtimePool, {
      authenticate: async (req) =>
        sessions.get(new URL(req.url ?? "/", "http://localhost").searchParams.get("user") ?? "") ?? null,
      revalidateSession: async () => true,
      heartbeatIntervalMs: 30_000,
    });
    server = createServer(dispatch);
    server.on("upgrade", (req, socket, head) => sync.handleUpgrade(req, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    await sync?.close();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function newPerson(): Promise<Person> {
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
    return {
      userId: user.id,
      email,
      tenantId,
      world: await createProjectTreeWorld(runtimePool, tenantId),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  async function call(
    person: Person,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const markdown = typeof body === "string";
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...person.headers,
        ...(markdown ? { "Content-Type": "text/markdown; charset=utf-8" } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: markdown ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      space: response.headers.get("x-alldots-space"),
      etag: response.headers.get("etag"),
      headers: Object.fromEntries([...response.headers].filter(([name]) => name !== "date")),
      body: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text,
    };
  }

  /** A socket of `person`, not yet open. */
  function socketOf(person: Person): WebSocket {
    sessions.set(person.userId, { tenantId: person.tenantId, userId: person.userId, sessionId: randomUUID() });
    return new WebSocket(`${baseUrl.replace("http", "ws")}/api/sync?user=${person.userId}`);
  }

  /** A project of `owner` with two tasks and a person linked to one. */
  async function newProject(owner: Person) {
    const { world } = owner;
    const project = await world.run(() =>
      world.cp.createItem({ databaseId: world.projectsDatabaseId, properties: { name: "Garden" } }),
    );
    const task = (name: string) => world.newLinkedItem("tasks", "project", project.id, { name });
    const person = async (name: string) =>
      (await world.run(() => world.cp.createItem({ databaseId: world.databaseId("people"), properties: { name } }))).id;
    const dig = await task("Dig");
    const water = await task("Water");
    const [ada, bob] = [await person("Ada"), await person("Bob")];
    await world.link("tasks", "people", water, bob);
    await world.link("tasks", "people", await task("Meet Ada"), ada);
    const version = async (id: string) => itemBody.parse((await call(owner, "GET", `/api/items/${id}`)).body).version;
    const inserted = await call(owner, "POST", `/api/items/${dig}/page/insert`, {
      placement: "end",
      markdown: "Before\n",
    });
    expect(inserted).toMatchObject({ status: 200 });
    const etag = (await call(owner, "GET", `/api/items/${dig}/page.md`)).etag ?? "";
    const versions = { dig: await version(dig), water: await version(water), project: await version(project.id) };
    return { id: project.id, tasks: world.databaseId("tasks"), dig, water, ada, bob, versions, etag };
  }

  return {
    get adminPool() {
      return adminPool;
    },
    get runtimePool() {
      return runtimePool;
    },
    get baseUrl() {
      return baseUrl;
    },
    newPerson,
    call,
    newProject,
    socketOf,
  };
}
