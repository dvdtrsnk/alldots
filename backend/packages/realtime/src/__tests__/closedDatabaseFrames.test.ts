import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync.js";
import * as Y from "yjs";
import { WebSocket, type RawData } from "ws";
import {
  createChokePoint,
  createDocStore,
  createPatchAppModulesRouteHandler,
  getDatabaseByModuleId,
  provisionTenant,
  setDocUpdateHook,
  setInvalidationHook,
  setInvalidationPublisher,
  withTransaction,
  type ChokePoint,
} from "@alldots/data";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { runInTenant } from "@alldots/shared";
import { createClosedDatabaseGate, type DatabaseInvalidation } from "../closedDatabaseGate.js";
import { createDocSyncRegistry, type DocSyncRegistry } from "../docSync.js";
import { appendClientUpdateId, decodeDocId, parseBinaryFrame } from "../protocolV1.js";
import { publishRealtimeMessage } from "../pgNotifyPublisher.js";
import { createSyncServer, type SyncServer } from "../syncServer.js";
import { wireRealtimeHooks } from "../wireHooks.js";

const { realtimeError } = vi.hoisted(() => ({ realtimeError: vi.fn() }));

// Only the realtime package's own logger is replaced, so the failed check can be asserted.
vi.mock("@alldots/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alldots/shared")>();
  return {
    ...actual,
    createLogger: (name: string) =>
      name === "realtime" ? ({ warn: vi.fn(), error: realtimeError } as never) : actual.createLogger(name),
  };
});

type AppModuleKey = "books" | "movies" | "recipes";
const APP_MODULE_KEYS: readonly AppModuleKey[] = ["books", "movies", "recipes"];

type Frame = Record<string, unknown>;

interface Inbox {
  frames: Frame[];
  /** The document ids of the binary frames received. */
  documents: string[];
}

interface Fixture {
  tenantId: string;
  chokePoint: ChokePoint;
  databaseIds: Record<AppModuleKey | "people", string>;
}

let adminPool: Pool;
let runtimePool: Pool;
let owner: Fixture;
let foreign: Fixture;

let syncServer: SyncServer | undefined;
let httpServer: Server | undefined;
let sockets: WebSocket[] = [];
let identityByPath: Map<string, { tenantId: string; userId: string; sessionId: string }>;
let port: number;

function messageBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data);
}

const messageText = (data: RawData): string => messageBytes(data).toString("utf8");

function isFrame(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitUntil: condition never became true");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitUntilAsync(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("waitUntilAsync: condition never became true");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lets frames that were going to arrive arrive, where no later frame can show that they would not. */
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

/** `pool` with its `connect` replaced; every other member is the pool's own. */
function poolWithConnect(pool: Pool, connect: () => Promise<PoolClient>): Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property === "connect") return connect;
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** `pool` whose queries are handed to `record` while they run. */
function poolRecordingQueries(pool: Pool, record: (query: Promise<unknown>) => void): Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      if (property !== "query") return value.bind(target);
      return (...args: unknown[]) => {
        const result: unknown = Reflect.apply(value, target, args);
        if (result instanceof Promise) record(result);
        return result;
      };
    },
  });
}

/** The NOTIFYs that the fire-and-forget hooks of `wireHooks` are still sending. */
const hookQueries = new Set<Promise<unknown>>();

/**
 * The production hooks, publishing through a pool whose queries are recorded, so `drained` can wait for the NOTIFYs of
 * the work under test instead of for a while.
 */
function wireHooks(): void {
  wireRealtimeHooks(
    poolRecordingQueries(runtimePool, (query) => {
      const tracked = query.then(
        () => undefined,
        () => undefined,
      );
      hookQueries.add(tracked);
      void tracked.then(() => hookQueries.delete(tracked));
    }),
  );
}

async function provisionFixture(): Promise<Fixture> {
  const tenantId = await createTestTenant(adminPool);
  await provisionTenant(runtimePool, tenantId);
  const databaseIds = await runInTenant(tenantId, () =>
    withTransaction(runtimePool, async (client) => {
      const idOf = async (moduleId: string) => {
        const database = await getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`The ${moduleId} database was not provisioned`);
        return database.id;
      };
      return {
        books: await idOf("books"),
        movies: await idOf("movies"),
        recipes: await idOf("recipes"),
        people: await idOf("people"),
      };
    }),
  );
  return { tenantId, chokePoint: createChokePoint(runtimePool), databaseIds };
}

/** The production `PATCH /api/app-modules`. */
async function setModules(fixture: Fixture, modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> {
  const answer = await runInTenant(fixture.tenantId, () =>
    createPatchAppModulesRouteHandler(runtimePool)({ body: { modules } }),
  );
  expect(answer.status).toBe(200);
}

function inTenant<T>(fixture: Fixture, fn: (chokePoint: ChokePoint) => Promise<T>): Promise<T> {
  return runInTenant(fixture.tenantId, () => fn(fixture.chokePoint));
}

/** Starts a sync server on `serverPool`; its sockets are closed after the test. */
async function startServer(serverPool: Pool = runtimePool): Promise<void> {
  syncServer = await createSyncServer(serverPool, {
    authenticate: async (req: IncomingMessage) => identityByPath.get(req.url ?? "") ?? null,
    revalidateSession: async () => true,
    heartbeatIntervalMs: 30_000,
  });
  const server = syncServer;
  httpServer = createServer();
  httpServer.on("upgrade", (req, socket, head) => server.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => httpServer!.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  port = address.port;
}

interface Connection extends Inbox {
  socket: WebSocket;
}

async function connect(name: string, fixture: Fixture): Promise<Connection> {
  identityByPath.set(`/${name}`, { tenantId: fixture.tenantId, userId: randomUUID(), sessionId: randomUUID() });
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${name}`);
  sockets.push(socket);
  const connection: Connection = { socket, frames: [], documents: [] };
  socket.on("message", (data, isBinary) => {
    if (!isBinary) {
      const frame: unknown = JSON.parse(messageText(data));
      if (!isFrame(frame)) throw new Error("The server sent a text frame that is not an object");
      connection.frames.push(frame);
      return;
    }
    const frame = parseBinaryFrame(Buffer.from(messageBytes(data)));
    const documentId = frame ? decodeDocId(frame.docId) : null;
    if (documentId) connection.documents.push(documentId);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return connection;
}

/**
 * Publishes a frame about an open database once the NOTIFYs of the work under test have been sent, and waits for every
 * connection to receive it. NOTIFYs arrive in the order they were sent and the messages of a tenant are decided in the
 * order they arrived, so whatever the work published has been sent or withheld by the time the frame arrives.
 */
async function drained(fixture: Fixture, connections: readonly Connection[]): Promise<void> {
  while (hookQueries.size > 0) await Promise.all([...hookQueries]);
  const itemId = randomUUID();
  await runInTenant(fixture.tenantId, () =>
    publishRealtimeMessage(runtimePool, {
      type: "invalidation",
      scope: "item",
      databaseId: fixture.databaseIds.people,
      itemId,
      op: "update",
      updatedAt: new Date().toISOString(),
    }),
  );
  await waitUntil(() => connections.every((connection) => connection.frames.some((frame) => frame.itemId === itemId)));
}

const aboutDatabase = (connection: Inbox, databaseId: string) =>
  connection.frames.filter((frame) => frame.databaseId === databaseId);
const ofScope = (connection: Inbox, scope: string) => connection.frames.filter((frame) => frame.scope === scope);

beforeAll(async () => {
  adminPool = getTestPool();
  runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  owner = await provisionFixture();
  foreign = await provisionFixture();
});

afterAll(async () => {
  await runtimePool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  realtimeError.mockClear();
  identityByPath = new Map();
  sockets = [];
  for (const fixture of [owner, foreign]) await setModules(fixture, { books: false, movies: false, recipes: false });
});

afterEach(async () => {
  setInvalidationHook(() => {});
  setInvalidationPublisher(async () => {});
  setDocUpdateHook(() => {});
  for (const socket of sockets) socket.close();
  await syncServer?.close();
  await new Promise<void>((resolve) => (httpServer ? httpServer.close(() => resolve()) : resolve()));
  syncServer = undefined;
  httpServer = undefined;
});

describe("realtime frames about the databases of a disabled app module", () => {
  describe.each(APP_MODULE_KEYS)("item invalidations of the %s database", (key) => {
    it("are withheld while the app module is off and sent to every socket of the tenant, and no other tenant's, while it is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      const databaseId = owner.databaseIds[key];
      wireHooks();

      await inTenant(owner, (chokePoint) => chokePoint.createItem({ databaseId, properties: { name: "Closed" } }));
      await drained(owner, [phone, laptop]);
      expect(aboutDatabase(phone, databaseId)).toEqual([]);
      expect(aboutDatabase(laptop, databaseId)).toEqual([]);

      await setModules(owner, { [key]: true });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      laptop.frames.length = 0;
      const openItem = await inTenant(owner, (chokePoint) =>
        chokePoint.createItem({ databaseId, properties: { name: "Open" } }),
      );
      await waitUntil(() => [phone, laptop].every((connection) => aboutDatabase(connection, databaseId).length > 0));
      await drained(owner, [phone, laptop]);
      for (const connection of [phone, laptop]) {
        expect(connection.frames).toContainEqual({
          type: "invalidate",
          scope: "item",
          databaseId,
          itemId: openItem.id,
          op: "create",
          updatedAt: openItem.updatedAt,
        });
      }
      expect(aboutDatabase(other, databaseId)).toEqual([]);

      await setModules(owner, { [key]: false });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      laptop.frames.length = 0;
      await inTenant(owner, async (chokePoint) => {
        await chokePoint.updateItem({ databaseId, itemId: openItem.id, propertiesPatch: { name: "Renamed" } });
        await chokePoint.softDeleteItem(databaseId, openItem.id);
      });
      await drained(owner, [phone, laptop]);
      expect(aboutDatabase(phone, databaseId)).toEqual([]);
      expect(aboutDatabase(laptop, databaseId)).toEqual([]);
    });
  });

  describe("relation invalidations", () => {
    async function watchedWithFixture() {
      const person = await inTenant(owner, (chokePoint) =>
        chokePoint.createItem({ databaseId: owner.databaseIds.people, properties: { name: "Alice" } }),
      );
      const movie = await inTenant(owner, (chokePoint) =>
        chokePoint.createItem({ databaseId: owner.databaseIds.movies, properties: { name: "Heat" } }),
      );
      const watchedWith = (
        await inTenant(owner, (chokePoint) => chokePoint.listProperties(owner.databaseIds.movies))
      ).find((property) => property.key === "watchedWith");
      if (!watchedWith) throw new Error("The watchedWith relation was not provisioned");
      return {
        input: { relationPropertyId: watchedWith.id, callerItemId: movie.id, targetItemId: person.id },
        movie,
        person,
      };
    }

    it("are all withheld for a watchedWith edge while movies is off, and both ends are sent once it is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      const { input, movie, person } = await watchedWithFixture();
      wireHooks();

      await inTenant(owner, (chokePoint) => chokePoint.createRelation(input));
      await inTenant(owner, (chokePoint) => chokePoint.deleteRelation(input));
      await drained(owner, [phone, laptop]);
      expect(ofScope(phone, "relation")).toEqual([]);
      expect(ofScope(laptop, "relation")).toEqual([]);

      await setModules(owner, { movies: true });
      await drained(owner, [phone, laptop]);
      await inTenant(owner, (chokePoint) => chokePoint.createRelation(input));
      await waitUntil(() => [phone, laptop].every((connection) => ofScope(connection, "relation").length >= 2));
      await drained(owner, [phone, laptop]);
      for (const connection of [phone, laptop]) {
        expect(ofScope(connection, "relation")).toEqual(
          expect.arrayContaining([
            {
              type: "invalidate",
              scope: "relation",
              databaseId: owner.databaseIds.movies,
              itemId: movie.id,
              propertyKey: "watchedWith",
              op: "put",
            },
            {
              type: "invalidate",
              scope: "relation",
              databaseId: owner.databaseIds.people,
              itemId: person.id,
              propertyKey: null,
              op: "put",
            },
          ]),
        );
      }
      expect(ofScope(other, "relation")).toEqual([]);

      await setModules(owner, { movies: false });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      await inTenant(owner, (chokePoint) => chokePoint.deleteRelation(input));
      await drained(owner, [phone, laptop]);
      expect(ofScope(phone, "relation")).toEqual([]);
    });

    it("withhold both ends of an edge from an open database into a closed one, and send them once the app module is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const { source, target, relationPropertyId } = await inTenant(owner, async (chokePoint) => {
        const sourceDatabase = await chokePoint.createDatabase({ name: "Wish list" });
        const { property } = await chokePoint.createRelationProperty({
          sourceDatabaseId: sourceDatabase.id,
          targetDatabaseId: owner.databaseIds.recipes,
          key: "wanted",
          name: "Wanted",
        });
        return {
          source: await chokePoint.createItem({ databaseId: sourceDatabase.id, properties: {} }),
          target: await chokePoint.createItem({ databaseId: owner.databaseIds.recipes, properties: { name: "Soup" } }),
          relationPropertyId: property.id,
        };
      });
      const input = { relationPropertyId, callerItemId: source.id, targetItemId: target.id };
      wireHooks();

      await inTenant(owner, (chokePoint) => chokePoint.createRelation(input));
      await drained(owner, [phone]);
      expect(ofScope(phone, "relation")).toEqual([]);

      await setModules(owner, { recipes: true });
      await drained(owner, [phone]);
      await inTenant(owner, (chokePoint) => chokePoint.deleteRelation(input));
      await waitUntil(() => ofScope(phone, "relation").length >= 2);
      expect(ofScope(phone, "relation")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            databaseId: source.databaseId,
            itemId: source.id,
            propertyKey: "wanted",
            op: "delete",
          }),
          expect.objectContaining({
            databaseId: owner.databaseIds.recipes,
            itemId: target.id,
            propertyKey: null,
            op: "delete",
          }),
        ]),
      );
    });

    it.each([
      { name: "a one-way relation", inverse: undefined },
      { name: "a two-way relation", inverse: { key: "ownedBy", name: "Owned by" } },
    ])("are sent for an edge of $name between databases that no closed database touches", async ({ inverse }) => {
      await startServer();
      const phone = await connect("phone", owner);
      const { from, to, relationPropertyId, inverseKey } = await inTenant(owner, async (chokePoint) => {
        const left = await chokePoint.createDatabase({ name: "Left" });
        const right = await chokePoint.createDatabase({ name: "Right" });
        const { property, inverseProperty } = await chokePoint.createRelationProperty({
          sourceDatabaseId: left.id,
          targetDatabaseId: right.id,
          key: "links",
          name: "Links",
          inverse,
        });
        return {
          from: await chokePoint.createItem({ databaseId: left.id, properties: {} }),
          to: await chokePoint.createItem({ databaseId: right.id, properties: {} }),
          relationPropertyId: property.id,
          inverseKey: inverseProperty?.key ?? null,
        };
      });
      wireHooks();

      await inTenant(owner, (chokePoint) =>
        chokePoint.createRelation({ relationPropertyId, callerItemId: from.id, targetItemId: to.id }),
      );
      await waitUntil(() => ofScope(phone, "relation").length >= 2);

      expect(ofScope(phone, "relation")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ databaseId: from.databaseId, itemId: from.id, propertyKey: "links", op: "put" }),
          expect.objectContaining({ databaseId: to.databaseId, itemId: to.id, propertyKey: inverseKey, op: "put" }),
        ]),
      );
    });

    it("are sent for an edge between two open databases while a closed database has a one-way relation into the same target", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const { from, person, relationPropertyId } = await inTenant(owner, async (chokePoint) => {
        // Movies/TV, which is off, has the one-way relation watchedWith into People; this open database has another.
        const watchedWith = (await chokePoint.listProperties(owner.databaseIds.movies)).find(
          (property) => property.key === "watchedWith",
        );
        expect(watchedWith?.config.targetDatabaseId).toBe(owner.databaseIds.people);
        const wishList = await chokePoint.createDatabase({ name: "Wish list" });
        const { property } = await chokePoint.createRelationProperty({
          sourceDatabaseId: wishList.id,
          targetDatabaseId: owner.databaseIds.people,
          key: "forPerson",
          name: "For person",
        });
        return {
          from: await chokePoint.createItem({ databaseId: wishList.id, properties: {} }),
          person: await chokePoint.createItem({ databaseId: owner.databaseIds.people, properties: { name: "Alice" } }),
          relationPropertyId: property.id,
        };
      });
      wireHooks();

      await inTenant(owner, (chokePoint) =>
        chokePoint.createRelation({ relationPropertyId, callerItemId: from.id, targetItemId: person.id }),
      );
      await drained(owner, [phone]);

      expect(ofScope(phone, "relation")).toHaveLength(2);
      expect(ofScope(phone, "relation")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ databaseId: from.databaseId, itemId: from.id, propertyKey: "forPerson" }),
          expect.objectContaining({ databaseId: owner.databaseIds.people, itemId: person.id, propertyKey: null }),
        ]),
      );
    });
  });

  describe("schema invalidations", () => {
    it("are withheld for a closed database and sent for an open one, and are sent for a closed database when it is switched", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      const notes = await inTenant(owner, (chokePoint) => chokePoint.createDatabase({ name: "Notes" }));
      wireHooks();
      // A system database's schema is locked, so the schema of a closed database changes through its views.
      const addView = (databaseId: string, name: string) =>
        inTenant(owner, (chokePoint) => chokePoint.createView({ databaseId, type: "table", name }));

      await addView(notes.id, "Summary");
      await addView(owner.databaseIds.recipes, "Servings");
      await drained(owner, [phone, laptop]);
      expect(aboutDatabase(phone, notes.id)).toContainEqual({
        type: "invalidate",
        scope: "schema",
        databaseId: notes.id,
      });
      expect(new Set(ofScope(phone, "schema").map((frame) => frame.databaseId))).toEqual(new Set([notes.id]));
      expect(aboutDatabase(laptop, owner.databaseIds.recipes)).toEqual([]);

      await setModules(owner, { recipes: true });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      await addView(owner.databaseIds.recipes, "Cuisine");
      await waitUntil(() => aboutDatabase(phone, owner.databaseIds.recipes).length > 0);
      expect(aboutDatabase(phone, owner.databaseIds.recipes)).toContainEqual({
        type: "invalidate",
        scope: "schema",
        databaseId: owner.databaseIds.recipes,
      });
      expect(ofScope(other, "schema")).toEqual([]);
    });

    it("of an app module switch reach every socket of the tenant and no other tenant's, whichever way the switch goes", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      wireHooks();
      const announced = [
        { type: "invalidate", scope: "appModules" },
        { type: "invalidate", scope: "overview" },
        { type: "invalidate", scope: "schema", databaseId: owner.databaseIds.books },
      ];

      await setModules(owner, { books: true });
      await drained(owner, [phone, laptop]);
      for (const connection of [phone, laptop]) expect(connection.frames).toEqual(expect.arrayContaining(announced));
      phone.frames.length = 0;
      laptop.frames.length = 0;

      await setModules(owner, { books: false });
      await drained(owner, [phone, laptop]);
      for (const connection of [phone, laptop]) {
        expect(connection.frames).toEqual(expect.arrayContaining(announced));
        expect(ofScope(connection, "schema")).toHaveLength(1);
      }
      expect(other.frames).toEqual([]);
    });
  });

  describe("documents", () => {
    async function pageOf(fixture: Fixture, databaseId: string, properties: Record<string, unknown>) {
      return inTenant(fixture, async (chokePoint) => {
        const item = await chokePoint.createItem({ databaseId, properties });
        const docs = createDocStore(runtimePool);
        await docs.putBlock(item.id, { id: "root", flavour: "page" }, "system");
        const doc = await docs.getDoc(item.id);
        if (!doc) throw new Error("The page document was not created");
        return { item, doc };
      });
    }

    const edit = (fixture: Fixture, itemId: string, blockId: string) =>
      runInTenant(fixture.tenantId, () =>
        createDocStore(runtimePool).putBlock(itemId, { id: blockId, flavour: "page" }, "system"),
      );

    const open = (connection: Connection, docId: string) =>
      connection.socket.send(JSON.stringify({ type: "doc:open", docId }));

    it("refuses doc:open of a page of a closed database like an unknown document, and opens it once the app module is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const recipe = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
      const note = await inTenant(owner, async (chokePoint) => (await chokePoint.createDatabase({ name: "Notes" })).id);
      const notePage = await pageOf(owner, note, {});

      open(phone, recipe.doc.id);
      open(phone, randomUUID());
      open(phone, notePage.doc.id);
      await waitUntil(() => phone.documents.includes(notePage.doc.id));
      await settle();
      expect(phone.documents).toEqual([notePage.doc.id]);

      await setModules(owner, { recipes: true });
      open(phone, recipe.doc.id);
      await waitUntil(() => phone.documents.includes(recipe.doc.id));
      expect(phone.documents).toEqual([notePage.doc.id, recipe.doc.id]);
    });

    it("still opens the page of a trashed item of an open database", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const note = await inTenant(owner, async (chokePoint) => (await chokePoint.createDatabase({ name: "Notes" })).id);
      const page = await pageOf(owner, note, {});
      await inTenant(owner, (chokePoint) => chokePoint.softDeleteItem(note, page.item.id));

      open(phone, page.doc.id);

      await waitUntil(() => phone.documents.includes(page.doc.id));
    });

    it("sends no document invalidation for an edit of a page of a closed database, and sends it once the app module is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const other = await connect("other", foreign);
      wireHooks();

      const closedPage = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
      await edit(owner, closedPage.item.id, "closed-edit");
      await drained(owner, [phone]);
      await settle(1300);
      expect(ofScope(phone, "doc")).toEqual([]);

      await setModules(owner, { recipes: true });
      await edit(owner, closedPage.item.id, "open-edit");
      await waitUntil(() => ofScope(phone, "doc").length > 0);
      expect(ofScope(phone, "doc")).toEqual([
        expect.objectContaining({
          type: "invalidate",
          scope: "doc",
          docId: closedPage.doc.id,
          itemId: closedPage.item.id,
          databaseId: owner.databaseIds.recipes,
        }),
      ]);

      await settle(1300);
      await setModules(owner, { recipes: false });
      phone.frames.length = 0;
      await edit(owner, closedPage.item.id, "closed-again");
      await settle(1300);
      expect(ofScope(phone, "doc")).toEqual([]);
      expect(ofScope(other, "doc")).toEqual([]);
    });

    describe("that a socket has open when its app module is switched off", () => {
      class FakeSocket {
        readonly OPEN = 1;
        readyState = 1;
        readonly sent: Array<Buffer | string> = [];
        send(data: Buffer | string): void {
          this.sent.push(data);
        }
      }
      // The registry takes the `ws` socket; this double implements the part of it that the registry uses.
      const asSocket = (socket: FakeSocket) => socket as unknown as WebSocket;
      const acks = (socket: FakeSocket): unknown[] => {
        const parsed: unknown[] = [];
        for (const frame of socket.sent) if (typeof frame === "string") parsed.push(JSON.parse(frame));
        return parsed;
      };
      let registry: DocSyncRegistry;

      beforeEach(() => {
        registry = createDocSyncRegistry(runtimePool);
      });

      function syncStep1(): Buffer {
        const encoder = encoding.createEncoder();
        syncProtocol.writeSyncStep1(encoder, new Y.Doc());
        return Buffer.from(encoding.toUint8Array(encoder));
      }

      function updateOf(text: string, clientUpdateId: string): Buffer {
        const doc = new Y.Doc();
        doc.gc = false;
        const updates: Uint8Array[] = [];
        doc.on("update", (update: Uint8Array) => updates.push(update));
        doc.getText("body").insert(0, text);
        const [update] = updates;
        if (!update) throw new Error("The client document made no update");
        const encoder = encoding.createEncoder();
        syncProtocol.writeUpdate(encoder, update);
        return Buffer.from(appendClientUpdateId(encoding.toUint8Array(encoder), clientUpdateId));
      }

      async function countUpdates(docId: string): Promise<number> {
        const { rows } = await adminPool.query<{ count: string }>(
          "SELECT count(*) FROM doc_updates WHERE doc_id = $1",
          [docId],
        );
        return Number(rows[0]?.count);
      }

      /** A Recipe's page that a socket has opened while recipes is on; the socket has received the server's SyncStep1. */
      async function openRecipePage() {
        await setModules(owner, { recipes: true });
        const page = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
        const socket = new FakeSocket();
        await registry.handleOpen(asSocket(socket), owner.tenantId, page.doc.id);
        expect(socket.sent).toHaveLength(1);
        return { socket, page };
      }

      /** The system edits the page, and its update is fanned out as the NOTIFY of the edit would do. */
      async function editAndFanOut(page: { item: { id: string }; doc: { id: string } }, blockId: string) {
        await edit(owner, page.item.id, blockId);
        const { rows } = await adminPool.query<{ id: string }>(
          "SELECT id FROM doc_updates WHERE doc_id = $1 ORDER BY id DESC LIMIT 1",
          [page.doc.id],
        );
        const latest = rows[0];
        if (!latest) throw new Error("The edit left no document update");
        await registry.fanOutDocUpdate(owner.tenantId, page.doc.id, latest.id);
      }

      it("stops sending it the page content, and ends its subscription", async () => {
        const { socket, page } = await openRecipePage();

        await editAndFanOut(page, "while-on");
        expect(socket.sent).toHaveLength(2);

        await setModules(owner, { recipes: false });
        await editAndFanOut(page, "while-off");
        expect(socket.sent).toHaveLength(2);

        await setModules(owner, { recipes: true });
        await editAndFanOut(page, "on-again");
        expect(socket.sent).toHaveLength(2);
      });

      it("stops answering its SyncStep1 with the page content, and ends its subscription", async () => {
        const { socket, page } = await openRecipePage();

        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, syncStep1());
        expect(socket.sent).toHaveLength(2);

        await setModules(owner, { recipes: false });
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, syncStep1());
        expect(socket.sent).toHaveLength(2);

        await setModules(owner, { recipes: true });
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, syncStep1());
        expect(socket.sent).toHaveLength(2);
      });

      it("refuses its updates to the page without acknowledging them, and ends its subscription", async () => {
        const { socket, page } = await openRecipePage();

        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, updateOf("on", "while-on"));
        expect(acks(socket)).toEqual([{ type: "doc:ack", docId: page.doc.id, clientUpdateId: "while-on" }]);
        const stored = await countUpdates(page.doc.id);

        await setModules(owner, { recipes: false });
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, updateOf("off", "while-off"));
        await setModules(owner, { recipes: true });
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, updateOf("again", "on-again"));

        expect(acks(socket)).toHaveLength(1);
        expect(await countUpdates(page.doc.id)).toBe(stored);
      });

      it("refuses an update that was waiting for the switch that closes the page's database", async () => {
        const { socket, page } = await openRecipePage();
        const stored = await countUpdates(page.doc.id);
        let commit: () => void = () => {};
        const committed = new Promise<void>((resolve) => (commit = resolve));
        let holding: () => void = () => {};
        const held = new Promise<void>((resolve) => (holding = resolve));
        // The PATCH of the switch, which holds the switch row until it commits.
        const switching = runInTenant(owner.tenantId, () =>
          withTransaction(runtimePool, async (client) => {
            await client.query("UPDATE tenant_app_modules SET enabled = false WHERE module_key = 'recipes'");
            holding();
            await committed;
          }),
        );
        await held;

        const writing = registry.handleBinaryFrame(
          asSocket(socket),
          owner.tenantId,
          page.doc.id,
          updateOf("x", "race"),
        );
        try {
          // The write passed no check yet, or it holds the switch row: it must be waiting for the PATCH.
          await waitUntilAsync(async () => {
            const { rows } = await adminPool.query<{ waiting: number }>(
              "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0",
            );
            return (rows[0]?.waiting ?? 0) > 0;
          });
        } finally {
          commit();
          await switching;
          await writing;
        }

        expect(acks(socket)).toEqual([]);
        expect(await countUpdates(page.doc.id)).toBe(stored);
      });

      it("ends its subscription when it opens the page again after the switch", async () => {
        const { socket, page } = await openRecipePage();

        await setModules(owner, { recipes: false });
        await registry.handleOpen(asSocket(socket), owner.tenantId, page.doc.id);
        expect(socket.sent).toHaveLength(1);

        await setModules(owner, { recipes: true });
        await editAndFanOut(page, "on-again");
        expect(socket.sent).toHaveLength(1);
      });
    });
  });

  describe("the check against the closed databases", () => {
    const itemMessage = (databaseId: string, itemId: string): DatabaseInvalidation => ({
      type: "invalidation",
      scope: "item",
      databaseId,
      itemId,
      op: "update",
      updatedAt: new Date().toISOString(),
    });

    const publishItem = (fixture: Fixture, databaseId: string, itemId: string) =>
      runInTenant(fixture.tenantId, () => publishRealtimeMessage(runtimePool, itemMessage(databaseId, itemId)));

    it("reads the switches of the tenant the message belongs to, so one tenant's switch does not open another's", async () => {
      await startServer();
      const ownerSocket = await connect("owner", owner);
      const foreignSocket = await connect("foreign", foreign);
      wireHooks();
      await setModules(foreign, { books: true });
      await drained(owner, [ownerSocket]);
      await drained(foreign, [foreignSocket]);
      ownerSocket.frames.length = 0;
      foreignSocket.frames.length = 0;

      await inTenant(owner, (chokePoint) =>
        chokePoint.createItem({ databaseId: owner.databaseIds.books, properties: { name: "Owner's" } }),
      );
      const foreignBook = await inTenant(foreign, (chokePoint) =>
        chokePoint.createItem({ databaseId: foreign.databaseIds.books, properties: { name: "Foreign's" } }),
      );
      await waitUntil(() => aboutDatabase(foreignSocket, foreign.databaseIds.books).length > 0);
      await drained(owner, [ownerSocket]);

      expect(aboutDatabase(foreignSocket, foreign.databaseIds.books).map((frame) => frame.itemId)).toEqual([
        foreignBook.id,
      ]);
      expect(aboutDatabase(foreignSocket, owner.databaseIds.books)).toEqual([]);
      expect(aboutDatabase(ownerSocket, owner.databaseIds.books)).toEqual([]);
    });

    it("decides the messages of a tenant in the order they arrived, the withheld ones left out, when its first read is the slowest", async () => {
      let connects = 0;
      let release: () => void = () => {};
      const firstRead = new Promise<void>((resolve) => (release = resolve));
      // Only the first read is held: a gate that started one read per message would send the later messages first.
      const gate = createClosedDatabaseGate(
        poolWithConnect(runtimePool, async () => {
          connects += 1;
          if (connects === 1) await firstRead;
          return runtimePool.connect();
        }),
      );
      const itemIds = Array.from({ length: 12 }, () => randomUUID());
      const sent: string[] = [];

      itemIds.forEach((itemId, index) => {
        const databaseId = index % 3 === 1 ? owner.databaseIds.books : owner.databaseIds.people;
        gate.admit(owner.tenantId, itemMessage(databaseId, itemId), () => sent.push(itemId));
      });
      await waitUntil(() => connects > 0);
      release();
      await waitUntil(() => sent.length === 8);
      await gate.close();

      expect(sent).toEqual(itemIds.filter((_, index) => index % 3 !== 1));
    });

    describe("of a relation invalidation", () => {
      const relationMessage = (databaseId: string, counterpartDatabaseId: string): DatabaseInvalidation => ({
        type: "invalidation",
        scope: "relation",
        databaseId,
        counterpartDatabaseId,
        itemId: randomUUID(),
        propertyKey: null,
        op: "put",
      });

      it.each([
        { name: "an open database and an open one", ends: ["people", "people"], sent: true },
        { name: "a closed database and an open one", ends: ["recipes", "people"], sent: false },
        { name: "an open database and a closed one", ends: ["people", "recipes"], sent: false },
        { name: "two closed databases", ends: ["books", "movies"], sent: false },
      ] as const)("is sent only when neither end is closed: $name", async ({ ends: [from, to], sent }) => {
        const gate = createClosedDatabaseGate(runtimePool);
        const arrived: string[] = [];

        gate.admit(owner.tenantId, relationMessage(owner.databaseIds[from], owner.databaseIds[to]), () =>
          arrived.push("relation"),
        );
        gate.admit(owner.tenantId, itemMessage(owner.databaseIds.people, randomUUID()), () => arrived.push("after"));
        await waitUntil(() => arrived.includes("after"));
        await gate.close();

        expect(arrived).toEqual(sent ? ["relation", "after"] : ["after"]);
      });
    });

    it("reads nothing for a tenant none of whose sockets is connected, and reads for one that has a socket", async () => {
      let connects = 0;
      await startServer(
        poolWithConnect(runtimePool, async () => {
          connects += 1;
          return runtimePool.connect();
        }),
      );
      const phone = await connect("phone", owner);

      connects = 0;
      await publishItem(foreign, foreign.databaseIds.people, randomUUID());
      await settle();
      expect(connects).toBe(0);

      const itemId = randomUUID();
      await publishItem(owner, owner.databaseIds.people, itemId);
      await waitUntil(() => phone.frames.some((frame) => frame.itemId === itemId));
      expect(connects).toBeGreaterThan(0);
    });

    it("sends a frame to the sockets that were open when its message arrived, not to one that connected while the check ran", async () => {
      let release: () => void = () => {};
      let held: Promise<void> | undefined;
      let heldConnects = 0;
      await startServer(
        poolWithConnect(runtimePool, async () => {
          if (held) {
            heldConnects += 1;
            await held;
          }
          return runtimePool.connect();
        }),
      );
      const phone = await connect("phone", owner);

      held = new Promise<void>((resolve) => (release = resolve));
      const first = randomUUID();
      await publishItem(owner, owner.databaseIds.people, first);
      await waitUntil(() => heldConnects > 0);
      const laptop = await connect("laptop", owner);
      held = undefined;
      release();
      await waitUntil(() => phone.frames.some((frame) => frame.itemId === first));
      const second = randomUUID();
      await publishItem(owner, owner.databaseIds.people, second);
      await waitUntil(() => laptop.frames.some((frame) => frame.itemId === second));

      expect(laptop.frames.some((frame) => frame.itemId === first)).toBe(false);
    });

    describe("when the database cannot be read", () => {
      let failing = false;

      async function startServerOnFlakyPool(): Promise<void> {
        failing = false;
        await startServer(
          poolWithConnect(runtimePool, () =>
            failing ? Promise.reject(new Error("database unavailable")) : runtimePool.connect(),
          ),
        );
      }

      it("sends nothing it could not check, logs the failure, and sends the next message once the database answers again", async () => {
        await startServerOnFlakyPool();
        const phone = await connect("phone", owner);

        failing = true;
        const lost = randomUUID();
        await publishItem(owner, owner.databaseIds.people, lost);
        await waitUntil(() => realtimeError.mock.calls.length > 0);
        failing = false;
        const kept = randomUUID();
        await publishItem(owner, owner.databaseIds.people, kept);
        await waitUntil(() => phone.frames.some((frame) => frame.itemId === kept));

        expect(phone.frames.some((frame) => frame.itemId === lost)).toBe(false);
        expect(realtimeError).toHaveBeenCalledTimes(1);
      });

      it("still sends the schema invalidation of an app module switch, which needs no check", async () => {
        await startServerOnFlakyPool();
        const phone = await connect("phone", owner);
        const other = await connect("other", foreign);

        failing = true;
        await runInTenant(owner.tenantId, () =>
          publishRealtimeMessage(runtimePool, {
            type: "invalidation",
            scope: "schema",
            databaseId: owner.databaseIds.books,
            appModuleSwitch: true,
          }),
        );

        await waitUntil(() => aboutDatabase(phone, owner.databaseIds.books).length > 0);
        expect(aboutDatabase(phone, owner.databaseIds.books)).toEqual([
          { type: "invalidate", scope: "schema", databaseId: owner.databaseIds.books },
        ]);
        expect(realtimeError).not.toHaveBeenCalled();
        expect(other.frames).toEqual([]);
      });
    });
  });
});
