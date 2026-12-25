import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket, type RawData } from "ws";
import * as Y from "yjs";
import type { Pool } from "pg";
import { z } from "zod";
import { runInSpace, runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { createProjectTreeWorld } from "@alldots/data/testSupport/projectTreeFixtures";
import { endShare, shareWithEditor, type SharedProject } from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly, type ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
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
import {
  appendClientUpdateId,
  buildBinaryFrame,
  createSyncServer,
  wireRealtimeHooks,
  type SyncServer,
} from "@alldots/realtime";
import { createDispatcher } from "../app.js";

// A device that was offline while its project moved sends what it has to the address it knows.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const itemBody = z.object({ id: z.string(), version: z.string(), properties: z.record(z.string(), z.unknown()) });

const frameBody = z.record(z.string(), z.unknown());

/** A y-protocols sync update of one inserted text. */
function yjsUpdate(text: string): Buffer {
  const ydoc = new Y.Doc();
  ydoc.getText("body").insert(0, text);
  const bytes = Y.encodeStateAsUpdate(ydoc);
  const length: number[] = [];
  for (let n = bytes.length; ; n >>>= 7) {
    length.push(n > 127 ? (n & 127) | 128 : n);
    if (n <= 127) break;
  }
  return Buffer.concat([Buffer.from([2, ...length]), Buffer.from(bytes)]);
}

/** A device's open socket: its text frames are kept until a test takes them. */
function device(socket: WebSocket) {
  const frames: Array<Record<string, unknown>> = [];
  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (!isBinary && Buffer.isBuffer(data)) frames.push(frameBody.parse(JSON.parse(data.toString("utf8"))));
  });
  return {
    frames,
    /** Resolves once the server answered with the page, so an update sent afterwards finds the page open. */
    async open(docId: string, spaceId?: string): Promise<void> {
      const answered = new Promise<void>((resolve) => {
        socket.on("message", function onPage(_data: RawData, isBinary: boolean) {
          if (!isBinary) return;
          socket.off("message", onPage);
          resolve();
        });
      });
      socket.send(JSON.stringify({ type: "doc:open", docId, ...(spaceId === undefined ? {} : { spaceId }) }));
      await answered;
    },
    /** Asks for a page the server does not answer with. */
    ask: (docId: string, spaceId?: string) =>
      socket.send(JSON.stringify({ type: "doc:open", docId, ...(spaceId === undefined ? {} : { spaceId }) })),
    update: (docId: string, text: string, id: string) =>
      socket.send(buildBinaryFrame(docId, appendClientUpdateId(yjsUpdate(text), id))),
    close: () => socket.close(),
    async take(type: string): Promise<Record<string, unknown>> {
      const found = await vi.waitFor(
        () => {
          const index = frames.findIndex((frame) => frame.type === type);
          if (index < 0) throw new Error(`No ${type} frame yet`);
          return frames.splice(index, 1)[0];
        },
        { timeout: 20_000 },
      );
      return frameBody.parse(found);
    },
  };
}

interface Person extends ShareOwner {
  headers: Record<string, string>;
}

describe("a request whose item moved", () => {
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
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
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
  ): Promise<{ status: number; space: string | null; body: unknown; etag: string | null }> {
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
      body: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text,
    };
  }

  async function connect(person: Person) {
    sessions.set(person.userId, { tenantId: person.tenantId, userId: person.userId, sessionId: randomUUID() });
    const socket = new WebSocket(`${baseUrl.replace("http", "ws")}/api/sync?user=${person.userId}`);
    const opened = device(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return opened;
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
    await call(owner, "POST", `/api/items/${dig}/page/insert`, { placement: { at: "end" }, markdown: "Before\n" });
    const etag = (await call(owner, "GET", `/api/items/${dig}/page.md`)).etag ?? "";
    const versions = { dig: await version(dig), water: await version(water), project: await version(project.id) };
    return { id: project.id, tasks: world.databaseId("tasks"), dig, water, ada, bob, versions, etag };
  }

  /** What a device that knows the old address sends after the move, in order. */
  async function replayDay(owner: Person, base: string, project: Awaited<ReturnType<typeof newProject>>) {
    const answers: Record<string, Awaited<ReturnType<typeof call>>> = {};
    const items = `${base}/api/items`;
    answers.create = await call(
      owner,
      "POST",
      `${base}/api/databases/${project.tasks}/items`,
      { properties: { name: "Plant" }, relations: [{ propertyKey: "project", targetItemIds: [project.id] }] },
      { "Idempotency-Key": `plant-${project.id}` },
    );
    const planted = itemBody.safeParse(answers.create.body);
    answers.subtask = await call(
      owner,
      "POST",
      `${base}/api/databases/${project.tasks}/items`,
      {
        properties: { name: "Buy seeds" },
        relations: [{ propertyKey: "parent", targetItemIds: [planted.data?.id] }],
      },
      { "Idempotency-Key": `seeds-${project.id}` },
    );
    answers.rename = await call(owner, "PATCH", `${items}/${project.dig}`, {
      properties: { name: "Dig deeper", notifications: true, alarm: true },
      ifVersion: project.versions.dig,
    });
    answers.pin = await call(owner, "PATCH", `${items}/${project.id}`, {
      properties: { name: "Garden beds", pinned: true },
      ifVersion: project.versions.project,
    });
    answers.done = await call(owner, "PATCH", `${items}/${project.water}`, {
      properties: { status: "done" },
      ifVersion: project.versions.water,
    });
    answers.assign = await call(owner, "PUT", `${items}/${project.dig}/relations/people/${project.ada}`, {});
    answers.unassign = await call(owner, "DELETE", `${items}/${project.water}/relations/people/${project.bob}`);
    const markdown = `${base}/api/items/${project.dig}/page.md`;
    answers.page = await call(owner, "PUT", markdown, "Offline text\n", { "If-Match": project.etag });
    answers.delete = await call(owner, "DELETE", `${items}/${project.water}`);
    return answers;
  }

  function statuses(answers: Awaited<ReturnType<typeof replayDay>>) {
    return Object.fromEntries(
      Object.entries(answers).map(([name, answer]) => [
        name,
        answer.status < 300 ? answer.space : `${answer.status} ${JSON.stringify(answer.body)}`,
      ]),
    );
  }

  const everyAnswer = (space: string) =>
    Object.fromEntries(
      ["create", "subtask", "rename", "pin", "done", "assign", "unassign", "page", "delete"].map((name) => [
        name,
        space,
      ]),
    );

  it("applies a day of an offline device in the space, and after the return at home", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared: SharedProject = await shareWithEditor(adminPool, runtimePool, owner, project.id);

    const inSpace = await replayDay(owner, "", project);
    expect(statuses(inSpace)).toEqual(everyAnswer(shared.spaceId));

    const space = `/api/spaces/${shared.spaceId}`;
    const read = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true });
    const renamed = itemBody.parse((await call(owner, "GET", `${space}/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
    expect((await call(owner, "GET", `${space}/api/items/${project.dig}/page.md`)).body).toBe("Offline text");
  });

  it("applies it at home when it is addressed to the space that ended", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const shared = await shareWithEditor(adminPool, runtimePool, owner, project.id);
    const space = `/api/spaces/${shared.spaceId}`;
    const listed = databaseList.parse((await call(owner, "GET", `${space}/api/databases`)).body);
    const spaceTasks = listed.databases.find((database) => database.key === "tasks")?.id;
    if (!spaceTasks) throw new Error("The space has no tasks");
    const transfer = await endShare(runtimePool, owner, project.id);
    await runTransferStrictly(runtimePool, transfer.id);

    const answers = await replayDay(owner, space, { ...project, tasks: spaceTasks });
    expect(statuses(answers)).toEqual(everyAnswer("personal"));
    const read = itemBody.parse((await call(owner, "GET", `/api/items/${project.dig}`)).body);
    expect(read.properties).toMatchObject({ name: "Dig deeper", alarm: true });
    const renamed = itemBody.parse((await call(owner, "GET", `/api/items/${project.id}`)).body);
    expect(renamed.properties).toMatchObject({ name: "Garden beds", pinned: true });
    expect((await call(owner, "GET", `/api/items/${project.dig}/page.md`)).body).toBe("Offline text");
  });

  it("tells an owner's open device where its page went, in both directions, and stores what it sends there", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const docStore = createDocStore(runtimePool);
    const docId = await runInTenant(owner.tenantId, async () => {
      await docStore.putBlock(project.dig, { id: "root", flavour: "page" }, "user");
      const doc = await docStore.getDoc(project.dig);
      if (!doc) throw new Error("The task has no page");
      return doc.id;
    });
    const socket = await connect(owner);
    await socket.open(docId);
    socket.update(docId, "before", "before");
    await socket.take("doc:ack");
    const warn = vi.spyOn(console, "warn");

    const shared = await shareWithEditor(adminPool, runtimePool, owner, project.id);
    await socket.take("spaces");
    socket.update(docId, "offline", "offline");
    expect(await socket.take("doc:moved")).toEqual({
      type: "doc:moved",
      docId,
      itemId: project.dig,
      movedTo: shared.spaceId,
    });
    // The page has a new document where the item is now; the device asks for it by the item.
    const moved = await runInSpace(shared.spaceId, { userId: owner.userId, role: "owner" }, () =>
      docStore.getDoc(project.dig),
    );
    if (!moved) throw new Error("The page did not move with its item");
    await socket.open(moved.id, shared.spaceId);
    socket.update(moved.id, "offline", "resent");
    expect(await socket.take("doc:ack")).toMatchObject({ docId: moved.id, clientUpdateId: "resent" });

    socket.frames.length = 0;
    const transfer = await endShare(runtimePool, owner, project.id);
    await runTransferStrictly(runtimePool, transfer.id);
    await socket.take("spaces");
    socket.ask(moved.id, shared.spaceId);
    expect(await socket.take("doc:moved")).toMatchObject({ docId: moved.id, itemId: project.dig, movedTo: null });
    expect(socket.frames.filter((frame) => frame.type === "reset")).toEqual([]);
    expect(warn.mock.calls.filter((args) => JSON.stringify(args).includes("realtime_message"))).toEqual([]);
    warn.mockRestore();
    socket.close();
  });

  it("tells a read of a page where its item went", async () => {
    const owner = await newPerson();
    const project = await newProject(owner);
    const page = `/api/items/${project.dig}/page.md`;
    const shared = await shareWithEditor(adminPool, runtimePool, owner, project.id);
    expect(await call(owner, "GET", page)).toMatchObject({
      status: 410,
      body: { error: { code: "item_moved", details: { itemId: project.dig, spaceId: shared.spaceId } } },
    });
    const stranger = await newPerson();
    expect((await call(stranger, "GET", page)).status).toBe(404);
    expect((await call(stranger, "PUT", page, "Theirs\n", { "If-Match": project.etag })).status).toBe(404);
    expect((await call(stranger, "GET", `/api/spaces/${shared.spaceId}${page}`)).status).toBe(404);
  });
});
