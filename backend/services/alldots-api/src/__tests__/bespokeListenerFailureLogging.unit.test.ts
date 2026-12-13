import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { createGenericApplicationService, createGenericOperationGateway } from "@alldots/application";
import type { BlobStorageWriter, CollectionMetadataResolver } from "@alldots/data";
import { ModuleRegistry } from "@alldots/module-registry";
import { CAPABILITY_IDS } from "@alldots/shared";
import { createAgentRunRequestListener } from "../agentRunHandler.js";
import { createApprovalRequestsRequestListener } from "../approvalRequestsHandler.js";
import { createAuthRequestListener } from "../authHandler.js";
import { createBlobUploadRequestListener } from "../blobUploadHandler.js";
import { createGraphWebhookRequestListener } from "../graphWebhookHandler.js";
import { createHealthzRequestListener } from "../healthzHandler.js";
import { logger } from "../logger.js";
import { createMcpRequestListener } from "../mcp/mcpHandler.js";
import { createNotificationsRequestListener } from "../notificationsHandler.js";
import {
  createPageInsertRequestListener,
  createPageMarkdownRequestListener,
  createPageReplaceRequestListener,
} from "../pageMarkdownHandler.js";
import { createSchemaRequestListener } from "../schemaHandler.js";
import { createSetupRequestListener } from "../setupHandler.js";
import { loggedStrings } from "./loggedStrings.js";

const SENTINEL = "sentinel-row-content";
const ITEM_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_FAILURE = "Unexpected error handling request";

const metadataResolver: CollectionMetadataResolver = {
  resolve: () => ({
    icon: null,
    color: null,
    overviewOrder: null,
    switcherOrder: null,
    clientVisible: true,
    overviewHidden: false,
  }),
  collectionFilter: () => undefined,
  overviewHideable: () => false,
};

const unusedStorage: BlobStorageWriter = {
  writeStream: () => Promise.reject(new Error("unused")),
  delete: () => Promise.reject(new Error("unused")),
  readStream: () => {
    throw new Error("unused");
  },
};

interface ListenerCase {
  name: string;
  build: (pool: Pool) => RequestListener | Promise<RequestListener>;
  method: string;
  path: string;
  body?: unknown;
  message: string;
  status: number;
  /** Whether the listener logs the request's method and path next to the failure. */
  logsRequest: boolean;
}

const cases: ListenerCase[] = [
  {
    name: "auth",
    build: (pool) =>
      createAuthRequestListener(pool, {
        passwordResetMailer: { async sendPasswordResetEmail() {} },
        appBaseUrl: "http://localhost",
      }),
    method: "GET",
    path: "/api/auth/session",
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "agent runs",
    build: (pool) => createAgentRunRequestListener(pool),
    method: "POST",
    path: "/api/agent-runs/mcp-credentials",
    body: {},
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "approval requests",
    build: (pool) => createApprovalRequestsRequestListener(pool),
    method: "GET",
    path: "/api/approval-requests",
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "blob upload",
    build: (pool) => createBlobUploadRequestListener(pool, { storage: unusedStorage, maxFileSizeBytes: 1024 }),
    method: "POST",
    path: "/api/blobs",
    body: {},
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "notifications",
    build: (pool) => createNotificationsRequestListener(pool),
    method: "GET",
    path: "/api/notifications/unread",
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "schema",
    build: (pool) => createSchemaRequestListener(pool, new ModuleRegistry(() => new Set())),
    method: "GET",
    path: "/api/schema",
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "page markdown read",
    build: (pool) => createPageMarkdownRequestListener(pool, createGenericApplicationService(pool, metadataResolver)),
    method: "GET",
    path: `/api/items/${ITEM_ID}/page.md`,
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "page insert",
    build: (pool) =>
      createPageInsertRequestListener(
        pool,
        createGenericApplicationService(pool, metadataResolver),
        createGenericOperationGateway(pool, metadataResolver),
        new Set(CAPABILITY_IDS),
      ),
    method: "POST",
    path: `/api/items/${ITEM_ID}/page/insert`,
    body: { placement: "end", markdown: "text" },
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "page replace",
    build: (pool) =>
      createPageReplaceRequestListener(
        pool,
        createGenericApplicationService(pool, metadataResolver),
        createGenericOperationGateway(pool, metadataResolver),
        new Set(CAPABILITY_IDS),
      ),
    method: "PUT",
    path: `/api/items/${ITEM_ID}/page.md`,
    body: { markdown: "text" },
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "healthz",
    build: (pool) => createHealthzRequestListener(pool),
    method: "GET",
    path: "/healthz",
    message: "GET /healthz check failed",
    status: 503,
    logsRequest: false,
  },
  {
    name: "setup",
    build: (pool) => createSetupRequestListener(pool, { setupToken: "setup-token" }),
    method: "POST",
    path: "/api/setup",
    body: { email: "first@example.test", password: "first-password" },
    message: REQUEST_FAILURE,
    status: 500,
    logsRequest: true,
  },
  {
    name: "graph webhook",
    build: (pool) => createGraphWebhookRequestListener(pool, { trustProxy: false }),
    method: "POST",
    path: "/api/mail/graph/webhook",
    body: { value: [{ subscriptionId: "subscription", clientState: "state" }] },
    message: "Unexpected error handling Graph webhook request",
    status: 500,
    logsRequest: false,
  },
  {
    name: "mcp",
    build: (pool) =>
      createMcpRequestListener(
        pool,
        createGenericOperationGateway(pool, metadataResolver),
        new Set(CAPABILITY_IDS),
        new ModuleRegistry(() => new Set()),
      ),
    method: "POST",
    path: "/mcp",
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    message: "Unexpected error handling MCP request",
    status: 500,
    logsRequest: false,
  },
];

describe("a bespoke listener's unexpected failure", () => {
  let server: Server | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server !== undefined) {
      const closing = server;
      server = undefined;
      closing.closeAllConnections();
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    }
  });

  it.each(cases)(
    "is logged by its error name and code, not its message or properties ($name)",
    async ({ build, method, path, body, message, status, logsRequest }) => {
      const failure = Object.assign(new Error(`insert failed for ${SENTINEL}`), {
        code: "23505",
        detail: `Key (email)=(${SENTINEL}) already exists.`,
      });
      const pool = new Pool();
      vi.spyOn(pool, "connect").mockRejectedValue(failure);
      vi.spyOn(pool, "query").mockRejectedValue(failure);
      const errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      const listening = createServer(await build(pool));
      server = listening;
      await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
      const address = listening.address();
      if (address === null || typeof address === "string") throw new Error("Expected a TCP address");

      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method,
        headers: {
          Authorization: "Bearer unknown-session-token",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      await response.text();

      expect(response.status).toBe(status);
      expect(errorLog).toHaveBeenCalledWith(
        { errorName: "Error", errorCode: "23505", ...(logsRequest ? { method, path } : {}) },
        message,
      );
      expect(loggedStrings(errorLog.mock.calls).join("\n")).not.toContain(SENTINEL);
      await pool.end();
    },
  );
});
