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

/** Resolves once some query of the database is waiting for a lock, and fails when none does. */
const waitUntilBlocked = () =>
  waitUntilAsync(async () => {
    const { rows } = await adminPool.query<{ waiting: number }>(
      "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0",
    );
    return (rows[0]?.waiting ?? 0) > 0;
  });

/** A `PATCH` that switches `key` off and has not committed yet: it holds the switch row until `release`. */
async function holdSwitchRow(fixture: Fixture, key: AppModuleKey): Promise<{ release: () => Promise<void> }> {
  let commit: () => void = () => {};
  const committed = new Promise<void>((resolve) => (commit = resolve));
  let holding: () => void = () => {};
  const held = new Promise<void>((resolve) => (holding = resolve));
  const switching = runInTenant(fixture.tenantId, () =>
    withTransaction(runtimePool, async (client) => {
      await client.query("UPDATE tenant_app_modules SET enabled = false WHERE module_key = $1", [key]);
      holding();
      await committed;
    }),
  );
  await held;
  return {
    release: async () => {
      commit();
      await switching;
    },
  };
}

/**
 * `pool` whose next read of a document's content (its snapshot or updates) waits for `resume`, after every query
 * before it, such as the check of the document, has run. `reached` resolves when a read is waiting.
 */
function poolHoldingContentRead(pool: Pool): {
  pool: Pool;
  arm: () => void;
  reached: Promise<void>;
  resume: () => void;
} {
  let armed = false;
  let reach: () => void = () => {};
  const reached = new Promise<void>((resolve) => (reach = resolve));
  let resume: () => void = () => {};
  const resumed = new Promise<void>((resolve) => (resume = resolve));
  const holding = poolWithConnect(pool, async () => {
    const client = await pool.connect();
    return new Proxy(client, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        if (property !== "query") return value.bind(target);
        return async (...args: unknown[]) => {
          const [text] = args;
          if (armed && typeof text === "string" && /doc_snapshots|doc_updates/.test(text)) {
            armed = false;
            reach();
            await resumed;
          }
          return Reflect.apply(value, target, args);
        };
      },
    });
  });
  return {
    pool: holding,
    arm: () => {
      armed = true;
    },
    reached,
    resume,
  };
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

/** A socket for the document registry that keeps what was sent to it. */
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
  const { rows } = await adminPool.query<{ count: string }>("SELECT count(*) FROM doc_updates WHERE doc_id = $1", [
    docId,
  ]);
  return Number(rows[0]?.count);
}

async function latestUpdateId(docId: string): Promise<string> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM doc_updates WHERE doc_id = $1 ORDER BY id DESC LIMIT 1",
    [docId],
  );
  const latest = rows[0];
  if (!latest) throw new Error("The document has no update");
  return latest.id;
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
const aboutItems = (connection: Inbox, itemIds: readonly string[]) =>
  connection.frames.filter((frame) => typeof frame.itemId === "string" && itemIds.includes(frame.itemId));

const CARD_OPS = ["created", "updated", "closed"] as const;

/** A proposal card's invalidation, which names the card and no database. */
const publishCard = (fixture: Fixture, op: (typeof CARD_OPS)[number], cardId: string, userId?: string) =>
  runInTenant(fixture.tenantId, () =>
    publishRealtimeMessage(runtimePool, { type: "invalidation", scope: "inboxCards", op, cardId, userId }),
  );

const aboutCard = (connection: Inbox, cardId: string) =>
  connection.frames.filter((frame) => frame.scope === "inboxCards" && frame.cardId === cardId);

/** A Pages subpage below `hostItemId`, made by the page operation, and the database it lies in. */
async function subpageBelow(fixture: Fixture, hostItemId: string): Promise<{ id: string; databaseId: string }> {
  return inTenant(fixture, async (chokePoint) => {
    const created = await createDocStore(runtimePool).createSubpage(
      { parent: { itemId: hostItemId }, title: "Notes" },
      "user",
    );
    const id = created.pages[0]?.pageItemId;
    if (!id) throw new Error("The subpage was not created");
    const item = await chokePoint.findItem(id);
    if (!item) throw new Error("The subpage is missing");
    return { id, databaseId: item.databaseId };
  });
}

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

  describe.each(APP_MODULE_KEYS)("item invalidations of the pages below an item of the %s database", (key) => {
    it("are withheld while the app module is off, though the Pages database is open, and sent to every socket of the tenant, and no other tenant's, while it is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      wireHooks();
      const docs = createDocStore(runtimePool);
      const rename = (pageItemId: string) =>
        runInTenant(owner.tenantId, () => docs.renamePage({ pageItemId, title: `Renamed ${randomUUID()}` }, "user"));

      const host = await inTenant(owner, (chokePoint) =>
        chokePoint.createItem({ databaseId: owner.databaseIds[key], properties: { name: "Host" } }),
      );
      const subpage = await subpageBelow(owner, host.id);
      const deeper = await subpageBelow(owner, subpage.id);
      await rename(subpage.id);
      await inTenant(owner, (chokePoint) => chokePoint.softDeleteItem(deeper.databaseId, deeper.id));
      await drained(owner, [phone, laptop]);
      expect(aboutItems(phone, [subpage.id, deeper.id])).toEqual([]);
      expect(aboutItems(laptop, [subpage.id, deeper.id])).toEqual([]);

      await setModules(owner, { [key]: true });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      laptop.frames.length = 0;
      const openPage = await subpageBelow(owner, host.id);
      await rename(subpage.id);
      await waitUntil(() =>
        [phone, laptop].every(
          (connection) =>
            aboutItems(connection, [openPage.id]).length > 0 && aboutItems(connection, [subpage.id]).length > 0,
        ),
      );
      await drained(owner, [phone, laptop]);
      for (const connection of [phone, laptop]) {
        expect(connection.frames).toContainEqual(
          expect.objectContaining({
            type: "invalidate",
            scope: "item",
            databaseId: openPage.databaseId,
            itemId: openPage.id,
            op: "create",
          }),
        );
        expect(connection.frames).toContainEqual(
          expect.objectContaining({ scope: "item", itemId: subpage.id, op: "update" }),
        );
      }
      expect(aboutItems(other, [openPage.id, subpage.id])).toEqual([]);

      await setModules(owner, { [key]: false });
      await drained(owner, [phone, laptop]);
      phone.frames.length = 0;
      laptop.frames.length = 0;
      await rename(openPage.id);
      await inTenant(owner, async (chokePoint) => {
        await chokePoint.softDeleteItem(openPage.databaseId, openPage.id);
        await chokePoint.restoreItem(openPage.databaseId, openPage.id);
      });
      await drained(owner, [phone, laptop]);
      expect(aboutItems(phone, [openPage.id, subpage.id, deeper.id])).toEqual([]);
      expect(aboutItems(laptop, [openPage.id, subpage.id, deeper.id])).toEqual([]);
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
      // Neither refusal answers with a frame, an error or an acknowledgement either.
      expect(phone.frames).toEqual([]);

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

    /**
     * A subpage of the host's page, with a document. It is an item of the open Pages database, and closes with the
     * app module of its host like the page operations do.
     */
    async function subpageOf(host: { item: { id: string } }) {
      return inTenant(owner, async () => {
        const docs = createDocStore(runtimePool);
        const created = await docs.createSubpage({ parent: { itemId: host.item.id }, title: "Notes" }, "user");
        const itemId = created.pages[0]?.pageItemId;
        if (!itemId) throw new Error("The subpage was not created");
        await docs.putBlock(itemId, { id: "root", flavour: "page" }, "system");
        const doc = await docs.getDoc(itemId);
        if (!doc) throw new Error("The subpage document was not created");
        return { item: { id: itemId }, doc };
      });
    }

    it("refuses doc:open of a subpage of an item of a closed database and sends no document invalidation for it, until the app module is on", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      wireHooks();
      const recipe = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
      const subpage = await subpageOf(recipe);

      open(phone, subpage.doc.id);
      await edit(owner, subpage.item.id, "closed-edit");
      await drained(owner, [phone]);
      await settle(1300);
      expect(phone.documents).toEqual([]);
      expect(ofScope(phone, "doc")).toEqual([]);

      await setModules(owner, { recipes: true });
      open(phone, subpage.doc.id);
      await waitUntil(() => phone.documents.includes(subpage.doc.id));
      await edit(owner, subpage.item.id, "open-edit");
      await waitUntil(() => ofScope(phone, "doc").length > 0);
      expect(ofScope(phone, "doc")).toEqual([expect.objectContaining({ scope: "doc", docId: subpage.doc.id })]);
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
      type Page = { item: { id: string }; doc: { id: string } };
      let registry: DocSyncRegistry;

      beforeEach(() => {
        registry = createDocSyncRegistry(runtimePool);
      });

      /**
       * A Recipe's page that a socket has opened on `on` while recipes is on; the socket has received the server's
       * SyncStep1.
       */
      async function openRecipePage(on: DocSyncRegistry = registry) {
        await setModules(owner, { recipes: true });
        const page = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
        const socket = new FakeSocket();
        await on.handleOpen(asSocket(socket), owner.tenantId, page.doc.id);
        expect(socket.sent).toHaveLength(1);
        return { socket, page };
      }

      /** The system edits the page, and its update is fanned out as the NOTIFY of the edit would do. */
      async function editAndFanOut(page: Page, blockId: string) {
        await edit(owner, page.item.id, blockId);
        await registry.fanOutDocUpdate(owner.tenantId, page.doc.id, await latestUpdateId(page.doc.id));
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

      it("closes the subpage of the app module's item with it: no content, no acknowledgement, and the subscription ends", async () => {
        await setModules(owner, { recipes: true });
        const subpage = await subpageOf(await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" }));
        const socket = new FakeSocket();
        await registry.handleOpen(asSocket(socket), owner.tenantId, subpage.doc.id);
        expect(socket.sent).toHaveLength(1);
        const stored = await countUpdates(subpage.doc.id);

        await setModules(owner, { recipes: false });
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, subpage.doc.id, syncStep1());
        await registry.handleBinaryFrame(asSocket(socket), owner.tenantId, subpage.doc.id, updateOf("x", "refused"));
        expect(acks(socket)).toEqual([]);
        expect(await countUpdates(subpage.doc.id)).toBe(stored);
        await editAndFanOut(subpage, "while-off");

        expect(socket.sent).toHaveLength(1);
      });

      it("refuses an update that was waiting for the switch that closes the page's database", async () => {
        const { socket, page } = await openRecipePage();
        const stored = await countUpdates(page.doc.id);
        const switching = await holdSwitchRow(owner, "recipes");

        const writing = registry.handleBinaryFrame(
          asSocket(socket),
          owner.tenantId,
          page.doc.id,
          updateOf("x", "race"),
        );
        try {
          // The write passed no check yet, or it holds the switch row: it must be waiting for the PATCH.
          await waitUntilBlocked();
        } finally {
          await switching.release();
          await writing;
        }

        expect(acks(socket)).toEqual([]);
        expect(await countUpdates(page.doc.id)).toBe(stored);
      });

      describe("holds the switch of the page's app module from the check until the content is read", () => {
        /**
         * A registry on a pool that stops before the first read of a document's content, once armed. `act` starts the
         * use that the check guards. While it waits there, a `PATCH` that closes the database must wait for it: a
         * `PATCH` that committed in that gap would be followed by the content of a closed page.
         */
        async function switchWhileReadingContent(
          act: (on: DocSyncRegistry, socket: FakeSocket, page: Page) => Promise<void>,
        ) {
          const held = poolHoldingContentRead(runtimePool);
          const holding = createDocSyncRegistry(held.pool);
          const { socket, page } = await openRecipePage(holding);
          held.arm();
          const using = act(holding, socket, page);
          await held.reached;
          const sentBefore = socket.sent.length;

          const switching = setModules(owner, { recipes: false });
          try {
            await waitUntilBlocked();
          } finally {
            held.resume();
            await using;
            await switching;
          }
          return { socket, page, sentBefore, holding };
        }

        it("for its SyncStep1, whose answer is the page content", async () => {
          const { socket, page, sentBefore, holding } = await switchWhileReadingContent((on, reader, opened) =>
            on.handleBinaryFrame(asSocket(reader), owner.tenantId, opened.doc.id, syncStep1()),
          );

          // It passed the check before the PATCH committed, so it is answered; the next one is not.
          expect(socket.sent).toHaveLength(sentBefore + 1);
          await holding.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, syncStep1());
          expect(socket.sent).toHaveLength(sentBefore + 1);
        });

        it("for the fan-out of an update, which carries the page content", async () => {
          const { socket, page, sentBefore, holding } = await switchWhileReadingContent(async (on, _reader, opened) => {
            await on.fanOutDocUpdate(owner.tenantId, opened.doc.id, await latestUpdateId(opened.doc.id));
          });

          expect(socket.sent).toHaveLength(sentBefore + 1);
          await holding.fanOutDocUpdate(owner.tenantId, page.doc.id, await latestUpdateId(page.doc.id));
          expect(socket.sent).toHaveLength(sentBefore + 1);
        });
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

    describe("that a socket has open in a database that no app module owns", () => {
      async function openNotesPage(on: DocSyncRegistry) {
        const notes = await inTenant(
          owner,
          async (chokePoint) => (await chokePoint.createDatabase({ name: "Notes" })).id,
        );
        const page = await pageOf(owner, notes, {});
        const socket = new FakeSocket();
        await on.handleOpen(asSocket(socket), owner.tenantId, page.doc.id);
        expect(socket.sent).toHaveLength(1);
        return { socket, page };
      }

      // No switch can close such a page, so none of its uses may wait for a `PATCH` that holds a switch row.
      it.each([
        {
          name: "an update to it is acknowledged",
          act: (on: DocSyncRegistry, socket: FakeSocket, page: { doc: { id: string } }) =>
            on.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, updateOf("typing", "typed")),
          done: (socket: FakeSocket) => acks(socket).length === 1,
        },
        {
          name: "its SyncStep1 is answered",
          act: (on: DocSyncRegistry, socket: FakeSocket, page: { doc: { id: string } }) =>
            on.handleBinaryFrame(asSocket(socket), owner.tenantId, page.doc.id, syncStep1()),
          done: (socket: FakeSocket) => socket.sent.length === 2,
        },
        {
          name: "the fan-out of an update to it is sent",
          act: async (on: DocSyncRegistry, _socket: FakeSocket, page: { doc: { id: string } }) =>
            on.fanOutDocUpdate(owner.tenantId, page.doc.id, await latestUpdateId(page.doc.id)),
          done: (socket: FakeSocket) => socket.sent.length === 2,
        },
      ])("does not wait for a PATCH holding a switch row: $name", async ({ act, done }) => {
        const on = createDocSyncRegistry(runtimePool);
        const { socket, page } = await openNotesPage(on);
        const switching = await holdSwitchRow(owner, "recipes");

        const using = act(on, socket, page);
        try {
          await waitUntil(() => done(socket));
        } finally {
          await switching.release();
          await using;
        }
      });
    });

    it("answers doc:open of a page of a closed database exactly as doc:open of an unknown document", async () => {
      const on = createDocSyncRegistry(runtimePool);
      const recipe = await pageOf(owner, owner.databaseIds.recipes, { name: "Soup" });
      const stored = await countUpdates(recipe.doc.id);

      // What a socket can observe: what it was sent, and whether it can then use the document.
      const observe = async (docId: string) => {
        const socket = new FakeSocket();
        await on.handleOpen(asSocket(socket), owner.tenantId, docId);
        const afterOpen = [...socket.sent];
        await on.handleBinaryFrame(asSocket(socket), owner.tenantId, docId, syncStep1());
        await on.handleBinaryFrame(asSocket(socket), owner.tenantId, docId, updateOf("x", "refused"));
        return { afterOpen, afterUse: [...socket.sent] };
      };
      const closed = await observe(recipe.doc.id);
      const unknown = await observe(randomUUID());

      expect(closed).toEqual({ afterOpen: [], afterUse: [] });
      expect(unknown).toEqual(closed);
      expect(await countUpdates(recipe.doc.id)).toBe(stored);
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

    describe("when it is closed", () => {
      it("drops the messages waiting, sends nothing from the check running, and resolves only once that check has finished", async () => {
        let connects = 0;
        let release: () => void = () => {};
        const firstRead = new Promise<void>((resolve) => (release = resolve));
        const gate = createClosedDatabaseGate(
          poolWithConnect(runtimePool, async () => {
            connects += 1;
            if (connects === 1) await firstRead;
            return runtimePool.connect();
          }),
        );
        const sent: string[] = [];
        const admit = (name: string) =>
          gate.admit(owner.tenantId, itemMessage(owner.databaseIds.people, randomUUID()), () => sent.push(name));

        admit("running");
        await waitUntil(() => connects > 0);
        admit("waiting");
        let resolved = false;
        const closing = gate.close().then(() => {
          resolved = true;
        });
        admit("late");
        await settle();
        expect(resolved).toBe(false);

        release();
        await closing;

        // The running check sent nothing, and neither did the messages that waited for it or came after the close; no
        // further check was started for them.
        expect(sent).toEqual([]);
        expect(connects).toBe(1);
      });

      it("is awaited by the closing of the sync server", async () => {
        let holding = false;
        let heldConnects = 0;
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await startServer(
          poolWithConnect(runtimePool, async () => {
            if (holding) {
              heldConnects += 1;
              await held;
            }
            return runtimePool.connect();
          }),
        );
        await connect("phone", owner);
        const server = syncServer;
        if (!server) throw new Error("The sync server was not started");
        holding = true;

        await publishItem(owner, owner.databaseIds.people, randomUUID());
        await waitUntil(() => heldConnects > 0);
        let resolved = false;
        const closing = server.close().then(() => {
          resolved = true;
        });
        // The server is closed for the rest of the test; `afterEach` must not close it twice.
        syncServer = undefined;
        await settle();
        expect(resolved).toBe(false);

        release();
        await closing;
        expect(resolved).toBe(true);
      });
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

    describe("of the item an invalidation names", () => {
      async function itemsOf(fixture: Fixture) {
        const book = await inTenant(fixture, (chokePoint) =>
          chokePoint.createItem({ databaseId: fixture.databaseIds.books, properties: { name: "Dune" } }),
        );
        const person = await inTenant(fixture, (chokePoint) =>
          chokePoint.createItem({ databaseId: fixture.databaseIds.people, properties: { name: "Alice" } }),
        );
        const subpage = await subpageBelow(fixture, book.id);
        const { rows } = await adminPool.query<{ id: string; database_id: string }>(
          `SELECT i.id, i.database_id FROM databases d JOIN items i ON i.id = d.owner_project_item_id WHERE d.id = $1`,
          [fixture.databaseIds.books],
        );
        const systemProject = rows[0];
        if (!systemProject) throw new Error("The Books database has no system project");
        return [
          { name: "a subpage of an item of a closed database", hidden: true, ...subpage },
          { name: "a page below that subpage", hidden: true, ...(await subpageBelow(fixture, subpage.id)) },
          {
            name: "the system project of a closed database",
            hidden: true,
            id: systemProject.id,
            databaseId: systemProject.database_id,
          },
          { name: "an item of an open database", hidden: false, id: person.id, databaseId: person.databaseId },
          {
            name: "a subpage of an item of an open database",
            hidden: false,
            ...(await subpageBelow(fixture, person.id)),
          },
        ];
      }

      it.each([
        { name: "withholds those that are hidden while the app module is off", booksOn: false },
        { name: "sends all of them once the app module is on", booksOn: true },
      ])("$name, whichever of an item and a relation invalidation names them", async ({ booksOn }) => {
        const items = await itemsOf(owner);
        await setModules(owner, { books: booksOn });
        const gate = createClosedDatabaseGate(runtimePool);
        const arrived: string[] = [];
        const messages = items.flatMap((item) => [
          { item, label: `item: ${item.name}`, message: itemMessage(item.databaseId, item.id) },
          {
            item,
            label: `relation: ${item.name}`,
            message: {
              type: "invalidation",
              scope: "relation",
              databaseId: item.databaseId,
              counterpartDatabaseId: owner.databaseIds.people,
              itemId: item.id,
              propertyKey: null,
              op: "put",
            } satisfies DatabaseInvalidation,
          },
        ]);

        for (const { label, message } of messages) gate.admit(owner.tenantId, message, () => arrived.push(label));
        gate.admit(owner.tenantId, itemMessage(owner.databaseIds.people, randomUUID()), () => arrived.push("after"));
        await waitUntil(() => arrived.includes("after"));
        await gate.close();

        const sent = messages.filter(({ item }) => booksOn || !item.hidden).map(({ label }) => label);
        expect(arrived).toEqual([...sent, "after"]);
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

      it("sends no inboxCards invalidation it could not check, logs the failure, and sends the next once the database answers again", async () => {
        await startServerOnFlakyPool();
        const phone = await connect("phone", owner);

        failing = true;
        const lost = randomUUID();
        await publishCard(owner, "updated", lost);
        await waitUntil(() => realtimeError.mock.calls.length > 0);
        failing = false;
        const kept = randomUUID();
        await publishCard(owner, "updated", kept);
        await waitUntil(() => aboutCard(phone, kept).length > 0);

        expect(aboutCard(phone, lost)).toEqual([]);
        expect(aboutCard(phone, kept)).toEqual([
          { type: "invalidate", scope: "inboxCards", op: "updated", cardId: kept },
        ]);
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

  describe("inboxCards invalidations", () => {
    it("are sent to every socket of the tenant in the order they were published, and to no other tenant's", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const other = await connect("other", foreign);
      const cardId = randomUUID();

      for (const op of CARD_OPS) await publishCard(owner, op, cardId);
      await waitUntil(() => [phone, laptop].every((connection) => aboutCard(connection, cardId).length === 3));
      await drained(owner, [phone, laptop]);
      await drained(foreign, [other]);

      for (const connection of [phone, laptop]) {
        expect(aboutCard(connection, cardId)).toEqual(
          CARD_OPS.map((op) => ({ type: "invalidate", scope: "inboxCards", op, cardId })),
        );
      }
      expect(aboutCard(other, cardId)).toEqual([]);
    });

    it("go only to the sockets of the user a message names", async () => {
      await startServer();
      const phone = await connect("phone", owner);
      const laptop = await connect("laptop", owner);
      const phoneUser = identityByPath.get("/phone")?.userId;
      if (phoneUser === undefined) throw new Error("The phone has no identity");
      const cardId = randomUUID();

      await publishCard(owner, "created", cardId, phoneUser);
      await waitUntil(() => aboutCard(phone, cardId).length > 0);
      await drained(owner, [phone, laptop]);

      expect(aboutCard(phone, cardId)).toHaveLength(1);
      expect(aboutCard(laptop, cardId)).toEqual([]);
    });
  });
});
