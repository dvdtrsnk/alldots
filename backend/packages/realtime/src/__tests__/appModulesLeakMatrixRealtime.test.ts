import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket, type RawData } from "ws";
import {
  APP_MODULES,
  setInvalidationHook,
  setInvalidationPublisher,
  setNotificationCreatedHook,
  setNotificationReadStateHook,
  withTransaction,
  writeNotification,
  type AppModuleKey,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  getTestPool,
  resetDatabase,
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  setAppModulesForTest,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "@alldots/data/testSupport";
import { runInTenant } from "@alldots/shared";
import { publishRealtimeMessage } from "../pgNotifyPublisher.js";
import { createSyncServer, type SyncServer } from "../syncServer.js";
import { wireRealtimeHooks } from "../wireHooks.js";

// The realtime row of the leak matrix (`appModulesLeakMatrix.test.ts` in the data package, which cannot reach the sync
// server): a client that is connected while an app module is off is told nothing of a change to its data, and is told
// the same things again about the same changes once the app module is on.

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 60_000;
const ALL_ON = Object.fromEntries(APP_MODULES.map(({ key }) => [key, true])) as Record<AppModuleKey, boolean>;

type Frame = Record<string, unknown>;

let adminPool: Pool;
let runtimePool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();
let syncServer: SyncServer;
let httpServer: Server;
let socket: WebSocket;
let frames: Frame[] = [];
/** The NOTIFYs that the fire-and-forget hooks of `wireHooks` are still sending. */
const hookQueries = new Set<Promise<unknown>>();

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(runtimePool, world.tenantId, modules);

function messageText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
}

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

/** The production hooks, publishing through a pool whose queries are recorded, so `drained` can wait for the NOTIFYs. */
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

async function startServer(): Promise<void> {
  syncServer = await createSyncServer(runtimePool, {
    authenticate: async () => ({ tenantId: world.tenantId, userId: world.userId, sessionId: randomUUID() }),
    revalidateSession: async () => true,
    heartbeatIntervalMs: 30_000,
  });
  httpServer = createServer();
  httpServer.on("upgrade", (req, upgraded, head) => syncServer.handleUpgrade(req, upgraded, head));
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  socket = new WebSocket(`ws://127.0.0.1:${address.port}/sync`);
  socket.on("message", (data, isBinary) => {
    if (isBinary) return;
    const frame: unknown = JSON.parse(messageText(data));
    if (!isFrame(frame)) throw new Error("The server sent a text frame that is not an object");
    frames.push(frame);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  wireHooks();
}

beforeAll(async () => {
  adminPool = getTestPool();
  runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  world = await seedAppModuleLeakWorld(adminPool, runtimePool);
  for (const { key } of APP_MODULES) fixtures.set(key, await seedAppModuleLeakData(world, key));
  await startServer();
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_ON);
});

afterAll(async () => {
  setInvalidationHook(() => {});
  setInvalidationPublisher(async () => {});
  setNotificationCreatedHook(() => {});
  setNotificationReadStateHook(() => {});
  socket?.close();
  await syncServer?.close();
  await new Promise<void>((resolve) => (httpServer ? httpServer.close(() => resolve()) : resolve()));
  await runtimePool?.end();
});

/**
 * Waits until everything sent before has been decided: the NOTIFYs of the work under test have gone out, and a frame
 * about an open database and a notification of no app module, sent after them, have arrived. NOTIFYs arrive in the
 * order they were sent and a tenant's messages are decided in the order they arrived.
 */
async function drained(): Promise<void> {
  while (hookQueries.size > 0) await Promise.all([...hookQueries]);
  const markerItemId = randomUUID();
  const markerNotificationId = await inTenant(() =>
    withTransaction(runtimePool, async (client) => {
      await publishRealtimeMessage(runtimePool, {
        type: "invalidation",
        scope: "item",
        databaseId: world.people.id,
        itemId: markerItemId,
        op: "update",
        updatedAt: new Date().toISOString(),
      });
      return writeNotification(client, {
        userId: world.userId,
        kind: "heartbeat_error",
        titleParams: { name: "Marker" },
        linkHref: null,
        sourceTable: "project_heartbeats",
        sourceId: randomUUID(),
        transitionInstance: randomUUID(),
      });
    }),
  );
  await waitUntil(
    () =>
      frames.some((frame) => frame.itemId === markerItemId) &&
      frames.some((frame) => isFrame(frame.notification) && frame.notification.id === markerNotificationId),
  );
  // Only what the work under test sent remains.
  frames = frames.filter(
    (frame) =>
      frame.itemId !== markerItemId && !(isFrame(frame.notification) && frame.notification.id === markerNotificationId),
  );
}

interface Batch {
  /** The ids the changes created, which no frame may name while the app module is off. */
  created: string[];
  /** What the connected client received. */
  received: Frame[];
  /** The same, in a form that two batches of the same changes share. */
  frames: string[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

/** A frame with the ids of the fixture named and every other id and time left out, so batches compare. */
function shaped(frame: Frame, named: ReadonlyMap<string, string>): string {
  let text = JSON.stringify(frame);
  for (const [id, name] of named) text = text.replaceAll(id, name);
  return text.replace(UUID, "<id>").replace(TIMESTAMP, "<time>");
}

/** Every kind of change that tells a connected client about a database, made through the production writers. */
async function changes(f: AppModuleLeakData): Promise<string[]> {
  const cp = world.chokePoint;
  const relation = {
    relationPropertyId: f.relationProperty.id,
    callerItemId: world.person.id,
    targetItemId: f.item.id,
  };
  const created: string[] = [];
  await inTenant(async () => {
    await cp.updateItem({ databaseId: f.database.id, itemId: f.item.id, propertiesPatch: { name: f.title } });
    const item = await cp.createItem({ databaseId: f.database.id, properties: { name: `Changed ${f.appModule}` } });
    created.push(item.id);
    await cp.softDeleteItem(f.database.id, item.id);
    await cp.restoreItem(f.database.id, item.id);
    await cp.deleteRelation(relation);
    await cp.createRelation(relation);
    const view = await cp.createView({ databaseId: f.database.id, type: "table", name: `Changed ${f.appModule}` });
    created.push(view.id);
    await cp.deleteView({ id: view.id, actor: { type: "user" } });
    created.push(
      await withTransaction(runtimePool, (client) =>
        writeNotification(client, {
          userId: world.userId,
          kind: "automation_error",
          linkHref: `?page=library-item&id=${f.item.id}`,
          sourceTable: "item_automation",
          sourceId: f.item.id,
          transitionInstance: randomUUID(),
        }),
      ),
    );
  });
  return created;
}

async function batchOf(f: AppModuleLeakData): Promise<Batch> {
  frames = [];
  const created = await changes(f);
  await drained();
  const named = new Map([
    [f.database.id, "<database>"],
    [f.item.id, "<item>"],
    [world.person.id, "<person>"],
    [world.people.id, "<people>"],
    [f.relationProperty.id, "<relation>"],
  ]);
  return { created, received: frames, frames: frames.map((frame) => shaped(frame, named)).sort() };
}

describe.each(APP_MODULES)("the app module $key", ({ key }) => {
  it(
    "tells a connected client nothing of a change made while it is off, and the same things again once it is on",
    async () => {
      const f = fixtures.get(key);
      if (!f) throw new Error(`${key} was not seeded`);
      await setModules(ALL_ON);
      await drained();
      const open = await batchOf(f);
      // The surface sees the changes while the app module is on, as item, relation, schema and notification frames.
      expect(open.frames.length).toBeGreaterThan(0);
      expect(open.frames.some((text) => text.includes('"scope":"item"') && text.includes("<database>"))).toBe(true);
      expect(open.frames.some((text) => text.includes('"scope":"relation"'))).toBe(true);
      expect(open.frames.some((text) => text.includes('"scope":"schema"') && text.includes("<database>"))).toBe(true);
      expect(open.frames.some((text) => text.includes('"type":"notification"'))).toBe(true);

      await setModules({ [key]: false });
      await drained();
      const closed = await batchOf(f);
      const closedText = JSON.stringify(closed.received).toLowerCase();
      const leaked = [...f.secrets, ...open.created, ...closed.created].filter((value) =>
        closedText.includes(value.toLowerCase()),
      );
      expect(leaked).toEqual([]);
      expect(closed.frames).toEqual([]);

      await setModules({ [key]: true });
      await drained();
      const reopened = await batchOf(f);
      expect(reopened.frames).toEqual(open.frames);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});
