import { randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import {
  createGenericApplicationService,
  createGenericOperationGateway,
  type GenericOperationGateway,
} from "@alldots/application";
import {
  createChokePoint,
  createUser,
  hashPassword,
  login,
  withTransaction,
  type CollectionMetadataResolver,
} from "@alldots/data";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { CAPABILITY_IDS, runAsSystem, runInTenant, type GenericApplicationPort } from "@alldots/shared";
import {
  createPageInsertRequestListener,
  createPageMarkdownRequestListener,
  createPageReplaceRequestListener,
} from "../pageMarkdownHandler.js";

const PASSWORD = "s3cret-password";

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

/** Raises a real PostgreSQL serialization failure. */
async function raiseSerializationFailure(client: PoolClient): Promise<never> {
  await client.query("DO $$ BEGIN RAISE EXCEPTION 'injected' USING ERRCODE = 'serialization_failure'; END $$");
  throw new Error("The injected error was not raised");
}

/** Runs the write in a transaction of its own whose first attempt fails with a serialization failure. */
type FailingFirstAttempt = <T>(write: () => Promise<T>) => Promise<T>;

interface WriteCase {
  name: string;
  path: (host: string) => string;
  request: (etag: string) => { method: string; headers: Record<string, string>; body: string };
  build: (pool: Pool, service: GenericApplicationPort, gateway: GenericOperationGateway) => RequestListener;
  conflicting: (real: GenericApplicationPort, failingFirstAttempt: FailingFirstAttempt) => GenericApplicationPort;
}

const cases: WriteCase[] = [
  {
    name: "POST /api/items/:id/page/insert",
    path: (host) => `/api/items/${host}/page/insert`,
    request: () => ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ placement: "end", markdown: "Inserted text" }),
    }),
    build: (pool, service, gateway) => createPageInsertRequestListener(pool, service, gateway, new Set(CAPABILITY_IDS)),
    conflicting: (real, failingFirstAttempt) => ({
      ...real,
      insertPage: (actor, input) => failingFirstAttempt(() => real.insertPage(actor, input)),
    }),
  },
  {
    name: "PUT /api/items/:id/page.md",
    path: (host) => `/api/items/${host}/page.md`,
    request: (etag) => ({
      method: "PUT",
      headers: { "Content-Type": "text/markdown; charset=utf-8", "If-Match": etag },
      body: "Replaced text",
    }),
    build: (pool, service, gateway) =>
      createPageReplaceRequestListener(pool, service, gateway, new Set(CAPABILITY_IDS)),
    conflicting: (real, failingFirstAttempt) => ({
      ...real,
      replacePage: (actor, input) => failingFirstAttempt(() => real.replacePage(actor, input)),
    }),
  },
];

describe("a page write that hits a transient transaction conflict", () => {
  let admin: Pool;
  let runtime: Pool;
  let tenantId: string;
  let authorization: string;
  let server: Server | undefined;

  beforeAll(async () => {
    admin = getTestPool();
    runtime = await createRuntimeRolePool(admin, "alldots_data");
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenantId = await createTestTenant(admin);
    const email = `${randomUUID()}@example.com`;
    const { token } = await runAsSystem("page write conflict test sign-in", async () => {
      await createUser(admin, { email, passwordHash: await hashPassword(PASSWORD), tenantId });
      return login(admin, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" });
    });
    authorization = `Bearer ${token}`;
  });

  afterEach(async () => {
    const closing = server;
    server = undefined;
    if (closing !== undefined) await new Promise<void>((resolve) => closing.close(() => resolve()));
  });

  afterAll(async () => {
    await runtime?.end();
    await admin?.end();
  });

  it.each(cases)("$name reruns the transaction and answers the write's result", async (writeCase) => {
    const host = await runInTenant(tenantId, async () => {
      const chokePoint = createChokePoint(runtime);
      const database = await chokePoint.createDatabase({ name: `Pages of ${randomUUID()}` });
      return (await chokePoint.createItem({ databaseId: database.id, properties: {} })).id;
    });
    let attempts = 0;
    const failingFirstAttempt: FailingFirstAttempt = (write) =>
      withTransaction(runtime, async (client) => {
        attempts++;
        if (attempts === 1) await raiseSerializationFailure(client);
        return write();
      });
    const real = createGenericApplicationService(runtime, metadataResolver);
    const gateway = createGenericOperationGateway(runtime, metadataResolver);
    const reader = createPageMarkdownRequestListener(runtime, real);
    const writer = writeCase.build(runtime, writeCase.conflicting(real, failingFirstAttempt), gateway);
    const listening = createServer((req, res) => (req.method === "GET" ? reader(req, res) : writer(req, res)));
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
    const address = listening.address();
    if (address === null || typeof address === "string") throw new Error("Expected a TCP address");
    const url = `http://127.0.0.1:${address.port}${writeCase.path(host)}`;
    const etag = (
      await fetch(`http://127.0.0.1:${address.port}/api/items/${host}/page.md`, {
        headers: { Authorization: authorization },
      })
    ).headers.get("etag");
    if (etag === null) throw new Error("The page read answered no ETag");
    const { method, headers, body } = writeCase.request(etag);

    const response = await fetch(url, { method, headers: { Authorization: authorization, ...headers }, body });

    expect(response.status, await response.text()).toBe(200);
    expect(attempts).toBe(2);
  });
});
