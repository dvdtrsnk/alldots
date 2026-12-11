import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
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
import { decodeDocId, parseBinaryFrame } from "../protocolV1.js";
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

interface Inbox {
  frames: Array<Record<string, unknown>>;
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

async function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitUntil: condition never became true");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lets frames that were going to arrive arrive, so an absence can be asserted. */
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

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
      connection.frames.push(JSON.parse(messageText(data)) as Record<string, unknown>);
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
 * Publishes a frame about an open database after the work under test and waits for every connection to receive it.
 * Messages of a tenant are decided in the order they arrived, so what was published earlier has been decided by then.
 */
async function drained(fixture: Fixture, connections: readonly Connection[]): Promise<void> {
  await settle();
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
      wireRealtimeHooks(runtimePool);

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
      wireRealtimeHooks(runtimePool);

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
      wireRealtimeHooks(runtimePool);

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
      wireRealtimeHooks(runtimePool);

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
  });

  describe("schema invalidations", () => {
    it("are withheld for a closed database and sent for an open one, and are sent for a closed database when it is switched", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      const notes = await inTenant(owner, (chokePoint) => chokePoint.createDatabase({ name: "Notes" }));
      wireRealtimeHooks(runtimePool);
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
      wireRealtimeHooks(runtimePool);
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
      wireRealtimeHooks(runtimePool);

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
  });

  describe("the check against the closed databases", () => {
    it("reads the switches of the tenant the message belongs to, so one tenant's switch does not open another's", async () => {
      await startServer();
      const ownerSocket = await connect("owner", owner);
      const foreignSocket = await connect("foreign", foreign);
      wireRealtimeHooks(runtimePool);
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

    it("sends the messages of a tenant in the order they arrived, the withheld ones left out", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const itemIds: string[] = Array.from({ length: 12 }, () => randomUUID());
      const publish = (databaseId: string, itemId: string) =>
        runInTenant(owner.tenantId, () =>
          publishRealtimeMessage(runtimePool, {
            type: "invalidation",
            scope: "item",
            databaseId,
            itemId,
            op: "update",
            updatedAt: new Date().toISOString(),
          }),
        );

      for (const [index, itemId] of itemIds.entries()) {
        await publish(index % 3 === 1 ? owner.databaseIds.books : owner.databaseIds.people, itemId);
      }
      await drained(owner, [phone]);

      expect(
        phone.frames.filter((frame) => itemIds.includes(String(frame.itemId))).map((frame) => frame.itemId),
      ).toEqual(itemIds.filter((_, index) => index % 3 !== 1));
    });

    it("reads nothing for a tenant none of whose sockets is connected, and reads for one that has a socket", async () => {
      let connects = 0;
      const countingPool = new Proxy(runtimePool, {
        get(target, property, receiver) {
          const value: unknown = Reflect.get(target, property, receiver);
          if (property === "connect") {
            return (...args: unknown[]) => {
              connects += 1;
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await startServer(countingPool);
      const phone = await connect("phone", owner);
      const publish = (fixture: Fixture, itemId: string) =>
        runInTenant(fixture.tenantId, () =>
          publishRealtimeMessage(runtimePool, {
            type: "invalidation",
            scope: "item",
            databaseId: fixture.databaseIds.people,
            itemId,
            op: "update",
            updatedAt: new Date().toISOString(),
          }),
        );

      connects = 0;
      await publish(foreign, randomUUID());
      await settle();
      expect(connects).toBe(0);

      const itemId = randomUUID();
      await publish(owner, itemId);
      await waitUntil(() => phone.frames.some((frame) => frame.itemId === itemId));
      expect(connects).toBeGreaterThan(0);
    });

    it("sends a frame to the sockets that were open when its message arrived, not to one that connected while the check ran", async () => {
      let release: () => void = () => {};
      let held: Promise<void> | undefined;
      let heldConnects = 0;
      const slowPool = new Proxy(runtimePool, {
        get(target, property, receiver) {
          const value: unknown = Reflect.get(target, property, receiver);
          if (property === "connect") {
            return async (...args: unknown[]) => {
              if (held) {
                heldConnects += 1;
                await held;
              }
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await startServer(slowPool);
      const phone = await connect("phone", owner);
      const publish = (itemId: string) =>
        runInTenant(owner.tenantId, () =>
          publishRealtimeMessage(runtimePool, {
            type: "invalidation",
            scope: "item",
            databaseId: owner.databaseIds.people,
            itemId,
            op: "update",
            updatedAt: new Date().toISOString(),
          }),
        );

      held = new Promise<void>((resolve) => (release = resolve));
      const first = randomUUID();
      await publish(first);
      await waitUntil(() => heldConnects > 0);
      const laptop = await connect("laptop", owner);
      held = undefined;
      release();
      await waitUntil(() => phone.frames.some((frame) => frame.itemId === first));
      const second = randomUUID();
      await publish(second);
      await waitUntil(() => laptop.frames.some((frame) => frame.itemId === second));

      expect(laptop.frames.some((frame) => frame.itemId === first)).toBe(false);
    });

    it("sends nothing it could not check, logs the failure, and sends the next message once the database answers again", async () => {
      let failing = false;
      const flakyPool = new Proxy(runtimePool, {
        get(target, property, receiver) {
          const value: unknown = Reflect.get(target, property, receiver);
          if (property === "connect") {
            return (...args: unknown[]) =>
              failing
                ? Promise.reject(new Error("database unavailable"))
                : (value as (...a: unknown[]) => unknown).apply(target, args);
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await startServer(flakyPool);
      const phone = await connect("phone", owner);
      const publish = (itemId: string) =>
        runInTenant(owner.tenantId, () =>
          publishRealtimeMessage(runtimePool, {
            type: "invalidation",
            scope: "item",
            databaseId: owner.databaseIds.people,
            itemId,
            op: "update",
            updatedAt: new Date().toISOString(),
          }),
        );

      failing = true;
      const lost = randomUUID();
      await publish(lost);
      await waitUntil(() => realtimeError.mock.calls.length > 0);
      failing = false;
      const kept = randomUUID();
      await publish(kept);
      await waitUntil(() => phone.frames.some((frame) => frame.itemId === kept));

      expect(phone.frames.some((frame) => frame.itemId === lost)).toBe(false);
      expect(realtimeError).toHaveBeenCalledTimes(1);
    });
  });
});
