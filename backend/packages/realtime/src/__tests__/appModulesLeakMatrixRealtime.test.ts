import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket, type RawData } from "ws";
import {
  APP_MODULES,
  APP_MODULES_WITH_DATABASES,
  createDocStore,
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
import { decodeDocId, parseBinaryFrame } from "../protocolV1.js";
import { createSyncServer, type SyncServer } from "../syncServer.js";
import { wireRealtimeHooks } from "../wireHooks.js";

// The realtime row of the leak matrix (`appModulesLeakMatrixHarness.ts` in the data package, which cannot reach the sync
// server): a client that is connected while an app module is off is told nothing of a change to its data, and is told
// the same things again about the same changes once the app module is on. The document channel is a row of its own: the
// pages of the item, of its subpage and of a satellite are neither opened, edited into a frame nor sent an invalidation
// while the app module is off, and the page of an item of an open database is, as the control that says the probe works.

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 60_000;
const ALL_ON: Partial<Record<AppModuleKey, boolean>> = Object.fromEntries(APP_MODULES.map(({ key }) => [key, true]));

type Frame = Record<string, unknown>;

let adminPool: Pool;
let runtimePool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();
let syncServer: SyncServer;
let httpServer: Server;
let socket: WebSocket;
let frames: Frame[] = [];
/** The documents the client received a binary frame for, in the order they came. */
let documents: string[] = [];
/** The NOTIFYs that the fire-and-forget hooks of `wireHooks` are still sending. */
const hookQueries = new Set<Promise<unknown>>();
/** The queries the server runs on the pool it was given, which are the reads that decide its frames. */
const serverQueries = new Set<Promise<unknown>>();

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(runtimePool, world.tenantId, modules);

function messageBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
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

function trackServerQuery(query: Promise<unknown>): void {
  const tracked = query.then(
    () => undefined,
    () => undefined,
  );
  serverQueries.add(tracked);
  void tracked.then(() => serverQueries.delete(tracked));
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
  syncServer = await createSyncServer(poolRecordingQueries(runtimePool, trackServerQuery), {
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
    if (isBinary) {
      const binary = parseBinaryFrame(messageBytes(data));
      const documentId = binary ? decodeDocId(binary.docId) : null;
      if (documentId) documents.push(documentId);
      return;
    }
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
  for (const { key } of APP_MODULES_WITH_DATABASES) fixtures.set(key, await seedAppModuleLeakData(world, key));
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

interface Marker {
  itemId: string;
  notificationId: string;
}

/**
 * Sends a frame about an open database and a notification of no app module, in one transaction, and waits until both
 * have arrived.
 */
async function sendMarker(): Promise<Marker> {
  const itemId = randomUUID();
  const notificationId = await inTenant(() =>
    withTransaction(runtimePool, async (client) => {
      await publishRealtimeMessage(runtimePool, {
        type: "invalidation",
        scope: "item",
        databaseId: world.people.id,
        itemId,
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
      frames.some((frame) => frame.itemId === itemId) &&
      frames.some((frame) => isFrame(frame.notification) && frame.notification.id === notificationId),
  );
  return { itemId, notificationId };
}

/**
 * Waits until everything sent before has been decided: the NOTIFYs of the work under test have gone out, and a frame
 * about an open database and a notification of no app module, sent after them, have arrived. NOTIFYs arrive in the
 * order they were sent and a tenant's messages are decided in the order they arrived. The frame of a notification waits
 * for a read of its own, though, that the frame of a later notification does not wait for, so the first marker's frames
 * may pass those of an earlier notification. By the time they arrive the reads of every earlier NOTIFY have begun, and
 * once the server's reads are done their frames are sent, so a second marker, sent after that, arrives behind them.
 */
async function drained(): Promise<void> {
  while (hookQueries.size > 0) await Promise.all([...hookQueries]);
  const first = await sendMarker();
  while (serverQueries.size > 0) await Promise.all([...serverQueries]);
  const second = await sendMarker();
  // Only what the work under test sent remains.
  const isMarker = (frame: Frame) =>
    [first, second].some(
      ({ itemId, notificationId }) =>
        frame.itemId === itemId || (isFrame(frame.notification) && frame.notification.id === notificationId),
    );
  frames = frames.filter((frame) => !isMarker(frame));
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

/** The live inline database that hangs under the item: a database no app module owns, and one it closes. */
function inlineTargetOf(f: AppModuleLeakData) {
  const target = f.liveInlineDatabases.find(({ host }) => host === "item");
  if (!target) throw new Error("The live inline database below the item was not seeded");
  return target;
}

/**
 * The items of open databases that a disabled app module hides: the system project that owns its database (an app
 * module has one unless its database is declared without), the Files item that only the item links to, the item's subpage, the page below the Files item and the pages two steps below the
 * item.
 */
function hangingItemsOf(f: AppModuleLeakData): Array<{ name: string; databaseId: string; itemId: string }> {
  const pagesDatabaseId = f.subpage.databaseId;
  return [
    ...(f.system
      ? [{ name: "system project", databaseId: f.system.project.databaseId, itemId: f.system.project.id }]
      : []),
    { name: "Files item", databaseId: f.filesItem.databaseId, itemId: f.filesItem.id },
    { name: "subpage", databaseId: pagesDatabaseId, itemId: f.subpage.id },
    { name: "page below the Files item", databaseId: pagesDatabaseId, itemId: f.satelliteSubpageId },
    ...f.deepPages.map(({ host, page }) => ({
      name: `page two steps below the ${host}`,
      databaseId: page.databaseId,
      itemId: page.id,
    })),
  ];
}

/** Every kind of change that tells a connected client about a database, made through the production writers. */
async function changes(f: AppModuleLeakData): Promise<{ created: string[]; notificationId: string }> {
  const cp = world.chokePoint;
  const relation = {
    relationPropertyId: f.relationProperty.id,
    callerItemId: world.person.id,
    targetItemId: f.item.id,
  };
  // The same changes to the inline database below the item and to the relation from People into it.
  const inline = inlineTargetOf(f);
  const inlineRelation = {
    relationPropertyId: f.inlineRelation.property.id,
    callerItemId: world.person.id,
    targetItemId: inline.item.id,
  };
  const created: string[] = [];
  const written: { notificationId?: string } = {};
  await inTenant(async () => {
    await cp.updateItem({ databaseId: f.database.id, itemId: f.item.id, propertiesPatch: { name: f.title } });
    const item = await cp.createItem({ databaseId: f.database.id, properties: { name: `Changed ${f.appModule}` } });
    created.push(item.id);
    await cp.softDeleteItem(f.database.id, item.id);
    await cp.restoreItem(f.database.id, item.id);
    await cp.deleteRelation(relation);
    await cp.createRelation(relation);
    await cp.updateItem({
      databaseId: inline.database.id,
      itemId: inline.item.id,
      propertiesPatch: { name: inline.itemTitle },
    });
    const inlineItem = await cp.createItem({
      databaseId: inline.database.id,
      properties: { name: `Changed inline ${f.appModule}` },
    });
    created.push(inlineItem.id);
    await cp.softDeleteItem(inline.database.id, inlineItem.id);
    await cp.restoreItem(inline.database.id, inlineItem.id);
    await cp.deleteRelation(inlineRelation);
    await cp.createRelation(inlineRelation);
    // The same for what lies in an open database and exists for the app module alone: the Files item that only the item
    // links to is written (a real write), and every one of them (the system project, the item's subpage, the pages below
    // the Files item and below what the app module hides included) is announced by the messages its writers publish,
    // as a write to a page also changes the document of its parent, which this row does not time.
    await cp.updateItem({
      databaseId: world.files.id,
      itemId: f.filesItem.id,
      propertiesPatch: { name: `${f.filesTitle} changed` },
    });
    await cp.updateItem({
      databaseId: world.files.id,
      itemId: f.filesItem.id,
      propertiesPatch: { name: f.filesTitle },
    });
    for (const { databaseId, itemId } of hangingItemsOf(f)) {
      await publishRealtimeMessage(runtimePool, {
        type: "invalidation",
        scope: "item",
        databaseId,
        itemId,
        op: "update",
        updatedAt: new Date().toISOString(),
      });
      await publishRealtimeMessage(runtimePool, {
        type: "invalidation",
        scope: "relation",
        databaseId,
        counterpartDatabaseId: world.people.id,
        itemId,
        propertyKey: null,
        op: "put",
      });
    }
    const view = await cp.createView({ databaseId: f.database.id, type: "table", name: `Changed ${f.appModule}` });
    created.push(view.id);
    await cp.deleteView({ id: view.id, actor: { type: "user" } });
    written.notificationId = await withTransaction(runtimePool, (client) =>
      writeNotification(client, {
        userId: world.userId,
        kind: "automation_error",
        linkHref: `?page=library-item&id=${f.item.id}`,
        sourceTable: "item_automation",
        sourceId: f.item.id,
        transitionInstance: randomUUID(),
      }),
    );
    created.push(written.notificationId);
  });
  if (written.notificationId === undefined) throw new Error("The changes wrote no notification");
  return { created, notificationId: written.notificationId };
}

/**
 * Makes the changes and returns what the client received. `notified` is whether the app module is on, so that the client
 * must receive the notification of the changes: the server fetches each notification frame with a query of its own,
 * and the marker `drained` waits for is fetched by another one that can finish first, so the batch waits for it.
 */
async function batchOf(f: AppModuleLeakData, { notified }: { notified: boolean }): Promise<Batch> {
  frames = [];
  const { created, notificationId } = await changes(f);
  await drained();
  if (notified) {
    await waitUntil(
      () => frames.some((frame) => isFrame(frame.notification) && frame.notification.id === notificationId),
      15_000,
    );
  }
  const named = new Map([
    [f.database.id, "<database>"],
    [f.item.id, "<item>"],
    [world.person.id, "<person>"],
    [world.people.id, "<people>"],
    [f.relationProperty.id, "<relation>"],
    [inlineTargetOf(f).database.id, "<inline database>"],
    [inlineTargetOf(f).item.id, "<inline item>"],
    [f.inlineRelation.property.id, "<inline relation>"],
    [world.files.id, "<files>"],
    [world.projects.id, "<projects>"],
    [f.subpage.databaseId, "<pages>"],
    ...hangingItemsOf(f).map(({ name, itemId }): [string, string] => [itemId, `<${name}>`]),
  ]);
  return { created, received: frames, frames: frames.map((frame) => shaped(frame, named)).sort() };
}

/** A page the document channel is asked for: what it is called here, its item and its document. */
interface DocPage {
  name: string;
  itemId: string;
  docId: string;
}

/**
 * The pages of the item, of its subpage and of a satellite, which the app module closes, those that hang under what it
 * closes (the item of an inline database, the page of that item and the page of the subpage), and of an open item.
 */
async function docPagesOf(f: AppModuleLeakData): Promise<DocPage[]> {
  const docs = createDocStore(runtimePool);
  const items = [
    { name: "item", itemId: f.item.id },
    { name: "subpage", itemId: f.subpage.id },
    { name: "satellite subpage", itemId: f.satelliteSubpageId },
    { name: "inline item", itemId: inlineTargetOf(f).item.id },
    ...f.deepPages.map(({ host, page }) => ({ name: `deep page of the ${host}`, itemId: page.id })),
    { name: "control", itemId: f.holder.id },
  ];
  const pages: DocPage[] = [];
  for (const { name, itemId } of items) {
    await inTenant(() =>
      docs.putBlock(itemId, { id: randomUUID(), flavour: "paragraph", fields: { text: `${name} seed` } }, "system"),
    );
    const doc = await inTenant(() => docs.getDoc(itemId));
    if (!doc) throw new Error(`The page of the ${name} has no document`);
    pages.push({ name, itemId, docId: doc.id });
  }
  return pages;
}

/** What the client received once it opened every page and an edit was made to each. */
interface DocBatch {
  /** The pages it received a document frame for, by name. */
  documents: string[];
  /** The pages it received a document invalidation for, by name. */
  invalidated: string[];
  /** Every text frame, in a form that two batches of the same edits share. */
  frames: string[];
  /** Everything it received, for the ids that no frame may name. */
  text: string;
}

async function docBatchOf(f: AppModuleLeakData, pages: DocPage[], expected: readonly string[]): Promise<DocBatch> {
  const docs = createDocStore(runtimePool);
  frames = [];
  documents = [];
  for (const { docId } of pages) socket.send(JSON.stringify({ type: "doc:open", docId }));
  for (const { itemId } of pages) {
    await inTenant(() =>
      docs.putBlock(itemId, { id: randomUUID(), flavour: "paragraph", fields: { text: "edit" } }, "system"),
    );
  }
  await drained();
  const nameOf = new Map(pages.map((page) => [page.docId, page.name]));
  const invalidated = () =>
    [
      ...new Set(
        frames.filter((frame) => frame.scope === "doc").map((frame) => String(nameOf.get(String(frame.docId)))),
      ),
    ].sort();
  const received = () => [...new Set(documents.map((docId) => nameOf.get(docId) ?? `unknown ${docId}`))].sort();
  // What is expected arrives, the document frames at once and the invalidations within a second of the edit.
  await waitUntil(
    () =>
      JSON.stringify(invalidated()) === JSON.stringify([...expected].sort()) &&
      JSON.stringify(received()) === JSON.stringify([...expected].sort()),
  );
  // And then nothing more does, which is all that tells a page that is closed from one that has not answered yet.
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const named = new Map<string, string>([
    [f.database.id, "<database>"],
    ...pages.flatMap((page): [string, string][] => [
      [page.docId, `<doc ${page.name}>`],
      [page.itemId, `<item ${page.name}>`],
    ]),
  ]);
  return {
    documents: received(),
    invalidated: invalidated(),
    frames: [...new Set(frames.map((frame) => shaped(frame, named)))].sort(),
    text: JSON.stringify([frames, documents]).toLowerCase(),
  };
}

describe.each(APP_MODULES_WITH_DATABASES)("the app module $key", ({ key }) => {
  it(
    "tells a connected client nothing of a change made while it is off, and the same things again once it is on",
    async () => {
      const f = fixtures.get(key);
      if (!f) throw new Error(`${key} was not seeded`);
      await setModules(ALL_ON);
      await drained();
      const open = await batchOf(f, { notified: true });
      // The surface sees the changes while the app module is on, as item, relation, schema and notification frames.
      expect(open.frames.length).toBeGreaterThan(0);
      expect(open.frames.some((text) => text.includes('"scope":"item"') && text.includes("<database>"))).toBe(true);
      expect(open.frames.some((text) => text.includes('"scope":"relation"'))).toBe(true);
      expect(open.frames.some((text) => text.includes('"scope":"schema"') && text.includes("<database>"))).toBe(true);
      expect(open.frames.some((text) => text.includes('"type":"notification"'))).toBe(true);
      // And the inline database below the item is as open as any other database while the app module is on.
      expect(open.frames.some((text) => text.includes('"scope":"item"') && text.includes("<inline database>"))).toBe(
        true,
      );
      // So is every item of an open database that exists for the app module alone: the Files item, the system project and
      // the pages that hang under the item, each told about as an item and as the source of a relation.
      for (const { name } of hangingItemsOf(f)) {
        for (const scope of ["item", "relation"]) {
          expect(
            open.frames.some((text) => text.includes(`"scope":"${scope}"`) && text.includes(`<${name}>`)),
            `${scope} frame about the ${name}`,
          ).toBe(true);
        }
      }

      await setModules({ [key]: false });
      await drained();
      const closed = await batchOf(f, { notified: false });
      const closedText = JSON.stringify(closed.received).toLowerCase();
      const leaked = [
        ...f.secrets,
        ...open.created,
        ...closed.created,
        inlineTargetOf(f).database.id,
        inlineTargetOf(f).item.id,
        f.inlineRelation.property.id,
      ].filter((value) => closedText.includes(value.toLowerCase()));
      expect(leaked).toEqual([]);
      expect(closed.frames).toEqual([]);

      await setModules({ [key]: true });
      await drained();
      const reopened = await batchOf(f, { notified: true });
      expect(reopened.frames).toEqual(open.frames);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it(
    "tells a connected client nothing of a change to a proposal card that writes into it while it is off, and the same again once it is on",
    async () => {
      const f = fixtures.get(key);
      if (!f) throw new Error(`${key} was not seeded`);
      const cardOps = ["created", "updated", "closed"] as const;
      // The two cards are told about one after the other, so that a frame of the open card that arrives shows the
      // closed card's frames were decided before it.
      const announce = async () => {
        frames = [];
        await inTenant(async () => {
          for (const cardId of [f.card.cardId, f.openCard.cardId]) {
            for (const op of cardOps) {
              await publishRealtimeMessage(runtimePool, { type: "invalidation", scope: "inboxCards", op, cardId });
            }
          }
        });
        await drained();
        const opsOf = (cardId: string) =>
          frames.filter((frame) => frame.scope === "inboxCards" && frame.cardId === cardId).map((frame) => frame.op);
        return { closedCard: opsOf(f.card.cardId), openCard: opsOf(f.openCard.cardId), text: JSON.stringify(frames) };
      };

      await setModules(ALL_ON);
      await drained();
      const open = await announce();
      expect(open.closedCard).toEqual([...cardOps]);
      expect(open.openCard).toEqual([...cardOps]);

      await setModules({ [key]: false });
      await drained();
      const closed = await announce();
      // The card of an open database is told about as before, so that the silence is the app module's doing.
      expect(closed.openCard).toEqual([...cardOps]);
      expect(closed.closedCard).toEqual([]);
      expect(closed.text.toLowerCase()).not.toContain(f.card.cardId.toLowerCase());

      await setModules({ [key]: true });
      await drained();
      const reopened = await announce();
      expect(reopened.closedCard).toEqual([...cardOps]);
      expect(reopened.openCard).toEqual([...cardOps]);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it(
    "opens no page of it and sends no invalidation for an edit of one while it is off, and does both again once it is on",
    async () => {
      const f = fixtures.get(key);
      if (!f) throw new Error(`${key} was not seeded`);
      await setModules(ALL_ON);
      const pages = await docPagesOf(f);
      await drained();
      const everyPage = pages.map((page) => page.name);
      const open = await docBatchOf(f, pages, everyPage);
      expect(open.documents).toEqual([...everyPage].sort());
      expect(open.invalidated).toEqual([...everyPage].sort());

      await setModules({ [key]: false });
      await drained();
      const closed = await docBatchOf(f, pages, ["control"]);
      // The page of the open item answers as before, so that nothing else being silent is the app module's doing.
      expect(closed.documents).toEqual(["control"]);
      expect(closed.invalidated).toEqual(["control"]);
      const closedIds = pages
        .filter((page) => page.name !== "control")
        .flatMap((page) => [page.docId, page.itemId])
        .concat([f.database.id, ...f.secrets]);
      expect(closedIds.filter((id) => closed.text.includes(id.toLowerCase()))).toEqual([]);
      expect(closed.frames.filter((text) => text.includes("<doc control>"))).not.toEqual([]);
      expect(closed.frames.filter((text) => /<(doc|item) (?!control)/.test(text))).toEqual([]);

      await setModules({ [key]: true });
      await drained();
      const reopened = await docBatchOf(f, pages, everyPage);
      expect(reopened.documents).toEqual(open.documents);
      expect(reopened.frames).toEqual(open.frames);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});
