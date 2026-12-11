import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  getTenantZeroId,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  insertValueLink,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  mintMcpRunCredential,
  seedSystem,
  withTransaction,
  type ChokePoint,
  type DatabaseRow,
  type ItemRow,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// A write requested against a database of a disabled app module is refused with 403 `app_module_disabled` over REST,
// over `/mcp` on a person's own token (an external client) and over `/mcp` on an agent run's credential, and changes
// nothing; with the app module on the same calls are served. The switch is written by the production route,
// `PATCH /api/app-modules`; a new tenant starts with every app module off.

const PASSWORD = "s3cret-password";
const SECRET = "Unpublished manuscript xyz";
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

const restErrorBody = z.object({ error: z.object({ code: z.string() }) });
const rpcBody = z.object({
  result: z.object({ content: z.array(z.object({ text: z.string() })) }).optional(),
  error: z
    .object({ code: z.number(), message: z.string(), data: z.record(z.string(), z.unknown()).optional() })
    .optional(),
});

interface StoredRow {
  id: string;
  properties: unknown;
  deleted_at: Date | null;
}

interface StoredEdge {
  item_a: string;
  item_b: string;
}

interface StoredLink {
  item_id: string;
  property_key: string;
  state: string;
}

interface Fixture {
  book: ItemRow;
  trashedBook: ItemRow;
  /** A Book whose `name` carries an active value link, so unlinking it ends a link. */
  linkedBook: ItemRow;
  movie: ItemRow;
  person: ItemRow;
  /** A Movies/TV item and a Person that a `watchedWith` edge already joins. */
  watchedMovie: ItemRow;
  watchedPerson: ItemRow;
}

describe("requested writes to a disabled app module over REST and /mcp", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let cp: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let userId: string;
  let humanHeaders: Record<string, string>;
  let runHeaders: Record<string, string>;
  let books: DatabaseRow;
  let movies: DatabaseRow;
  let watchedWithId: string;

  const inTenantZero = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(getTenantZeroId(), fn);

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    cp = createChokePoint(runtimePool);
    await resetDatabase(adminPool);
    await inTenantZero(() => seedSystem(runtimePool, createViewTypeRegistry()));
    const email = `${randomUUID()}@example.com`;
    const user = await createUser(adminPool, {
      tenantId: getTenantZeroId(),
      email,
      passwordHash: await hashPassword(PASSWORD),
    });
    userId = user.id;
    const { token } = await inTenantZero(() =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    humanHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const databases = await inTenantZero(() => cp.listDatabases());
    const databaseOf = (moduleId: string): DatabaseRow => {
      const match = databases.find((database) => database.ownerModuleId === moduleId);
      if (!match) throw new Error(`Missing system database ${moduleId}`);
      return match;
    };
    books = databaseOf("books");
    movies = databaseOf("movies");
    const watchedWith = await inTenantZero(() => cp.getPropertyByKey(movies.id, "watchedWith"));
    if (!watchedWith) throw new Error("Movies/TV has no watchedWith relation");
    watchedWithId = watchedWith.id;

    const projectItemId = await inTenantZero(() => createTestProjectItem(runtimePool));
    const minted = await inTenantZero(() =>
      withTransaction(runtimePool, (client) =>
        mintMcpRunCredential(client, {
          projectItemId,
          capabilities: ["core.item.read", "core.item.write", "core.database.read"],
          userId,
        }),
      ),
    );
    runHeaders = { Authorization: `Bearer ${minted.token}`, "Content-Type": "application/json" };

    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterEach(async () => {
    await setModules({ books: false, movies: false });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  /** The production write of the switches. */
  async function setModules(modules: Record<string, boolean>): Promise<void> {
    const response = await fetch(`${baseUrl}/api/app-modules`, {
      method: "PATCH",
      headers: humanHeaders,
      body: JSON.stringify({ modules }),
    });
    expect(response.status).toBe(200);
  }

  /** Rows are written as the system writer, which a disabled app module does not refuse. */
  async function fixture(): Promise<Fixture> {
    return inTenantZero(async () => {
      const book = await cp.createItem({ databaseId: books.id, properties: { name: "Dune" } });
      const trashedBook = await cp.createItem({ databaseId: books.id, properties: { name: "Emma" } });
      await cp.softDeleteItem(books.id, trashedBook.id);
      const movie = await cp.createItem({ databaseId: movies.id, properties: { name: "Heat" } });
      const people = (await cp.listDatabases()).find((database) => database.ownerModuleId === "people");
      if (!people) throw new Error("Missing People database");
      const person = await cp.createItem({ databaseId: people.id, properties: { name: "Alice" } });
      const linkedBook = await cp.createItem({ databaseId: books.id, properties: { name: "Emma" } });
      await withTransaction(runtimePool, (client) =>
        insertValueLink(client, { itemId: linkedBook.id, propertyKey: "name", ruleKey: "test", sources: [] }),
      );
      const watchedMovie = await cp.createItem({ databaseId: movies.id, properties: { name: "Alien" } });
      const watchedPerson = await cp.createItem({ databaseId: people.id, properties: { name: "Bob" } });
      await cp.createRelation({
        relationPropertyId: watchedWithId,
        callerItemId: watchedMovie.id,
        targetItemId: watchedPerson.id,
      });
      return { book, trashedBook, linkedBook, movie, person, watchedMovie, watchedPerson };
    });
  }

  async function snapshot(): Promise<{ items: StoredRow[]; edges: StoredEdge[]; links: StoredLink[] }> {
    const items = await adminPool.query<StoredRow>(
      "SELECT id, properties, deleted_at FROM items WHERE tenant_id = $1 ORDER BY id",
      [getTenantZeroId()],
    );
    const edges = await adminPool.query<StoredEdge>(
      "SELECT item_a, item_b FROM item_relations WHERE tenant_id = $1 ORDER BY item_a, item_b",
      [getTenantZeroId()],
    );
    const links = await adminPool.query<StoredLink>(
      "SELECT item_id, property_key, state FROM value_links WHERE tenant_id = $1 ORDER BY item_id, property_key",
      [getTenantZeroId()],
    );
    return { items: items.rows, edges: edges.rows, links: links.rows };
  }

  async function approvalRequestCount(): Promise<number> {
    const { rows } = await adminPool.query<{ count: string }>(
      "SELECT count(*) AS count FROM approval_requests WHERE tenant_id = $1",
      [getTenantZeroId()],
    );
    return Number(rows[0]?.count);
  }

  interface RestCall {
    name: string;
    request: (fx: Fixture) => { method: string; path: string; body?: unknown };
    status: number;
  }

  const REST_CALLS: RestCall[] = [
    {
      name: "creating a Book",
      request: () => ({
        method: "POST",
        path: `/api/databases/${books.id}/items`,
        body: { properties: { name: SECRET } },
      }),
      status: 201,
    },
    {
      name: "patching a Book",
      request: ({ book }) => ({
        method: "PATCH",
        path: `/api/items/${book.id}`,
        body: { properties: { name: SECRET }, ifVersion: book.version },
      }),
      status: 200,
    },
    {
      name: "deleting a Book",
      request: ({ book }) => ({ method: "DELETE", path: `/api/items/${book.id}` }),
      status: 200,
    },
    {
      name: "restoring a Book",
      request: ({ trashedBook }) => ({ method: "POST", path: `/api/items/${trashedBook.id}/restore` }),
      status: 200,
    },
    {
      name: "putting a watchedWith relation between a Person and a Movies/TV item",
      request: ({ movie, person }) => ({
        method: "PUT",
        path: `/api/items/${movie.id}/relations/watchedWith/${person.id}`,
      }),
      status: 200,
    },
  ];

  it.each(REST_CALLS)(
    "answers 403 app_module_disabled to $name while the app module is off, changes nothing, and serves it once it is on",
    async ({ request, status }) => {
      const fx = await fixture();
      const before = await snapshot();
      const send = () => {
        const { method, path, body } = request(fx);
        return fetch(`${baseUrl}${path}`, {
          method,
          headers: humanHeaders,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      };

      const refused = await send();
      const text = await refused.text();
      expect(refused.status).toBe(403);
      expect(restErrorBody.parse(JSON.parse(text)).error.code).toBe("app_module_disabled");
      expect(text).not.toContain(SECRET);
      expect(await snapshot()).toEqual(before);

      await setModules({ books: true, movies: true });
      expect((await send()).status).toBe(status);
      expect(await snapshot()).not.toEqual(before);
    },
  );

  it("deletes a Person linked by watchedWith while movies is off", async () => {
    const fx = await fixture();
    await inTenantZero(() =>
      cp.createRelation({ relationPropertyId: watchedWithId, callerItemId: fx.movie.id, targetItemId: fx.person.id }),
    );

    const response = await fetch(`${baseUrl}/api/items/${fx.person.id}`, { method: "DELETE", headers: humanHeaders });

    expect(response.status).toBe(200);
    expect((await inTenantZero(() => cp.findItem(fx.person.id)))?.deletedAt).not.toBeNull();
  });

  interface McpCall {
    name: string;
    tool: string;
    args: (fx: Fixture) => unknown;
    /** What the run credential's call ends in once the app module is on; a delete waits for approval. */
    runCredentialOutcome: "result" | "approval_required";
  }

  const MCP_CALLS: McpCall[] = [
    {
      name: "creating a Book",
      tool: "alldots.item.create",
      args: () => ({ databaseId: books.id, properties: { name: SECRET } }),
      runCredentialOutcome: "result",
    },
    {
      name: "patching a Book",
      tool: "alldots.item.patch",
      args: ({ book }) => ({ itemId: book.id, properties: { name: SECRET }, ifVersion: book.version }),
      runCredentialOutcome: "result",
    },
    {
      name: "deleting a Book",
      tool: "alldots.item.delete",
      args: ({ book }) => ({ itemId: book.id }),
      runCredentialOutcome: "approval_required",
    },
    {
      name: "restoring a Book",
      tool: "alldots.item.restore",
      args: ({ trashedBook }) => ({ itemId: trashedBook.id }),
      runCredentialOutcome: "result",
    },
    {
      name: "putting a watchedWith relation",
      tool: "alldots.relation.put",
      args: ({ movie, person }) => ({
        relationPropertyId: watchedWithId,
        callerItemId: movie.id,
        targetItemId: person.id,
      }),
      runCredentialOutcome: "result",
    },
    {
      // Always held for approval under a run, so the approval projection answers the closed database.
      name: "deleting a watchedWith relation",
      tool: "alldots.relation.delete",
      args: ({ watchedMovie, watchedPerson }) => ({
        relationPropertyId: watchedWithId,
        callerItemId: watchedMovie.id,
        targetItemId: watchedPerson.id,
      }),
      runCredentialOutcome: "approval_required",
    },
    {
      // Ending an active link asks a run for approval once the write is allowed.
      name: "unlinking an active link of a Book",
      tool: "alldots.link.unlink",
      args: ({ linkedBook }) => ({ itemId: linkedBook.id, propertyKey: "name" }),
      runCredentialOutcome: "approval_required",
    },
  ];

  async function callTool(headers: Record<string, string>, tool: string, args: unknown) {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    expect(response.status).toBe(200);
    return rpcBody.parse(await response.json());
  }

  describe.each([
    { actor: "an external client on a person's token", headers: () => humanHeaders, runCredential: false },
    { actor: "an agent run's credential", headers: () => runHeaders, runCredential: true },
  ])("$actor", ({ headers, runCredential }) => {
    it.each(MCP_CALLS)(
      "is refused $name with app_module_disabled while the app module is off, changes nothing, and is served once it is on",
      async ({ tool, args, runCredentialOutcome }) => {
        const fx = await fixture();
        const before = await snapshot();
        const requestsBefore = await approvalRequestCount();

        const refused = await callTool(headers(), tool, args(fx));
        expect(refused.result).toBeUndefined();
        expect(refused.error).toMatchObject({ code: -32000, data: { code: "app_module_disabled" } });
        expect(JSON.stringify(refused)).not.toContain(SECRET);
        expect(await snapshot()).toEqual(before);
        expect(await approvalRequestCount()).toBe(requestsBefore);

        await setModules({ books: true, movies: true });
        const served = await callTool(headers(), tool, args(fx));
        if (runCredential && runCredentialOutcome === "approval_required") {
          expect(served.error).toMatchObject({ code: -32001, data: { approvalRequestId: expect.any(String) } });
          expect(await approvalRequestCount()).toBe(requestsBefore + 1);
        } else {
          expect(served.error).toBeUndefined();
          expect(served.result).toBeDefined();
          expect(await snapshot()).not.toEqual(before);
        }
      },
    );
  });
});
