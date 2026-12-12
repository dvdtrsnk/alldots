import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket, type RawData } from "ws";
import {
  createChokePoint,
  createUser,
  getDatabaseByModuleId,
  provisionTenant,
  setNotificationCreatedHook,
  setNotificationReadStateHook,
  withTransaction,
  writeNotification,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createSyncServer, type SyncServer } from "../syncServer.js";
import { wireRealtimeHooks } from "../wireHooks.js";

type Frame = Record<string, unknown>;

let adminPool: Pool;
let runtimePool: Pool;
let tenantId: string;
let userId: string;
let bookId: string;

let syncServer: SyncServer | undefined;
let httpServer: Server | undefined;
let socket: WebSocket | undefined;
let frames: Frame[];

const messageText = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.isBuffer(data) ? data.toString("utf8") : Buffer.from(data).toString("utf8");
};

function isFrame(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The notification frames received so far, by the id of the notification they carry. */
const notificationFrameIds = (): unknown[] =>
  frames.flatMap((frame) => {
    const notification = frame.notification;
    return frame.type === "notification" && isFrame(notification) ? [notification.id] : [];
  });

async function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitUntil: condition never became true");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Lets a frame that was going to arrive arrive, where no later frame can show that it would not. */
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

/** A notification the production writer stores; a Book's `automation_error` names the Book as its source. */
function writeTestNotification(input: {
  kind: "automation_error" | "heartbeat_error";
  sourceId: string;
}): Promise<string> {
  const sourceTable = input.kind === "automation_error" ? "item_automation" : "project_heartbeats";
  return runInTenant(tenantId, () =>
    withTransaction(runtimePool, (client) =>
      writeNotification(client, {
        userId,
        kind: input.kind,
        titleParams: { name: "Daily digest" },
        linkHref: null,
        sourceTable,
        sourceId: input.sourceId,
        transitionInstance: randomUUID(),
      }),
    ),
  );
}

beforeAll(async () => {
  adminPool = getTestPool();
  runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await provisionTenant(runtimePool, tenantId);
  const user = await runAsSystem("closed notification frames user", () =>
    createUser(adminPool, { email: `${randomUUID()}@example.test`, passwordHash: "unused", locale: "en", tenantId }),
  );
  userId = user.id;
  await setAppModulesForTest(runtimePool, tenantId, { books: true });
  const books = await runInTenant(tenantId, () =>
    withTransaction(runtimePool, (client) => getDatabaseByModuleId(client, "books")),
  );
  if (!books) throw new Error("The Books database was not provisioned");
  bookId = (
    await runInTenant(tenantId, () =>
      createChokePoint(runtimePool).createItem({ databaseId: books.id, properties: { name: "Dune" } }),
    )
  ).id;
});

afterAll(async () => {
  await runtimePool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  frames = [];
  await setAppModulesForTest(runtimePool, tenantId, { books: false });
  syncServer = await createSyncServer(runtimePool, {
    authenticate: async () => ({ tenantId, userId, sessionId: randomUUID() }),
    revalidateSession: async () => true,
    heartbeatIntervalMs: 30_000,
  });
  const server = syncServer;
  httpServer = createServer();
  httpServer.on("upgrade", (req, upgraded, head) => server.handleUpgrade(req, upgraded, head));
  await new Promise<void>((resolve) => httpServer!.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  socket = new WebSocket(`ws://127.0.0.1:${address.port}/sync`);
  socket.on("message", (data) => {
    const frame: unknown = JSON.parse(messageText(data));
    if (!isFrame(frame)) throw new Error("The server sent a text frame that is not an object");
    frames.push(frame);
  });
  await new Promise<void>((resolve, reject) => {
    socket!.once("open", () => resolve());
    socket!.once("error", reject);
  });
  wireRealtimeHooks(runtimePool);
});

afterEach(async () => {
  setNotificationCreatedHook(() => {});
  setNotificationReadStateHook(() => {});
  socket?.close();
  await syncServer?.close();
  await new Promise<void>((resolve) => (httpServer ? httpServer.close(() => resolve()) : resolve()));
  syncServer = undefined;
  httpServer = undefined;
  socket = undefined;
});

describe("the realtime frames of the notifications of a disabled app module", () => {
  it("withholds the notification of a Book while Books is off and sends it once Books is on", async () => {
    const hidden = await writeTestNotification({ kind: "automation_error", sourceId: bookId });
    const control = await writeTestNotification({ kind: "heartbeat_error", sourceId: randomUUID() });

    await waitUntil(() => notificationFrameIds().includes(control));
    await settle();
    expect(notificationFrameIds()).not.toContain(hidden);

    await setAppModulesForTest(runtimePool, tenantId, { books: true });
    const shown = await writeTestNotification({ kind: "automation_error", sourceId: bookId });
    await waitUntil(() => notificationFrameIds().includes(shown));
  });
});
