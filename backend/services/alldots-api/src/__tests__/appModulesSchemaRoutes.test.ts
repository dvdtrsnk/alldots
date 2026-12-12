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
  readSchemaState,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  mintMcpRunCredential,
  seedSystem,
  withTransaction,
  type Actor,
  type ChokePoint,
  type DatabaseRow,
  type PasswordResetMailer,
  type PropertyRow,
  type ViewRow,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// The schema routes of a database of a disabled app module over REST on the person's session, and the schema tools
// over `/mcp` on a person's own token (an external client) and on an agent run's credential: a read answers as for a
// database that does not exist, a requested write is refused with 403 `app_module_disabled` (a REST `PATCH` of the
// database answers no database body) and changes nothing; with the app module on the same calls are served. The switch
// is written by the production route, `PATCH /api/app-modules`; a new tenant starts with every app module off.

const PASSWORD = "s3cret-password";
const SECRET = "Shelf note of a closed database";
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

/** What a case acts on; a case fills the fields its request names. */
interface Target {
  databaseId: string;
  propertyId?: string;
  viewId?: string;
  optionKey?: string;
}

interface RestRequest {
  method: string;
  path: string;
  body?: unknown;
}

interface Answer {
  status: number;
  text: string;
}

describe("the schema of a disabled app module over REST and /mcp", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let cp: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let userId: string;
  let humanHeaders: Record<string, string>;
  let runHeaders: Record<string, string>;
  let agentProjectItemId: string;
  let books: DatabaseRow;
  let movies: DatabaseRow;
  let people: DatabaseRow;
  let notes: DatabaseRow;
  let shelfNote: PropertyRow;
  let shelfView: ViewRow;
  let counter = 0;

  const inTenantZero = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(getTenantZeroId(), fn);
  const unique = (prefix: string): string => `${prefix}${(counter += 1)}`;
  const schemaState = () => readSchemaState(adminPool, getTenantZeroId());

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
      const match = databases.find((database) => database.ownerModuleId === moduleId && database.system);
      if (!match) throw new Error(`Missing system database ${moduleId}`);
      return match;
    };
    books = databaseOf("books");
    movies = databaseOf("movies");
    people = databaseOf("people");
    // The schemas of the system databases are locked; the admin pool unlocks them so the schema writes below are served
    // once the app module is on.
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
      [books.id, movies.id, people.id],
    ]);
    await inTenantZero(async () => {
      shelfNote = await cp.createProperty({ databaseId: books.id, key: "shelfNote", name: SECRET, type: "text" });
      shelfView = await cp.createView({ databaseId: books.id, type: "table", name: SECRET });
      notes = await cp.createDatabase({ name: "Notes" });
      await cp.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" });
    });

    agentProjectItemId = await inTenantZero(() => createTestProjectItem(runtimePool));
    const minted = await inTenantZero(() =>
      withTransaction(runtimePool, (client) =>
        mintMcpRunCredential(client, {
          projectItemId: agentProjectItemId,
          capabilities: [
            "core.database.read",
            "core.database.write",
            "core.schema.read",
            "core.schema.write",
            "core.view.read",
            "core.view.write",
          ],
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

  async function approvalRequestCount(): Promise<number> {
    const { rows } = await adminPool.query<{ count: string }>(
      "SELECT count(*) AS count FROM approval_requests WHERE tenant_id = $1",
      [getTenantZeroId()],
    );
    return Number(rows[0]?.count);
  }

  async function sendRest({ method, path, body }: RestRequest): Promise<Answer> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: humanHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  }

  async function callTool(headers: Record<string, string>, tool: string, args: unknown) {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    expect(response.status).toBe(200);
    return rpcBody.parse(await response.json());
  }

  /** The answer with the ids it names replaced, so an answer about a closed object compares with one about a missing one. */
  const masked = (text: string, ids: string[]): string =>
    ids.reduce((result, id) => result.replaceAll(id, "<id>"), text);

  // ---- the rows the calls act on, written as the system writer, which a disabled app module does not refuse ----

  /** A database the Books app module owns that is not a system database, so it can be archived. */
  const readingList = (): Promise<DatabaseRow> =>
    inTenantZero(() => cp.createDatabase({ name: unique("Reading list "), ownerModuleId: "books" }));

  const textProperty = (databaseId: string): Promise<PropertyRow> =>
    inTenantZero(() => cp.createProperty({ databaseId, key: unique("temp"), name: "Temp", type: "text" }));

  /** A relation between People and Movies/TV: the People side and the Movies/TV side. */
  async function relationPair(): Promise<{ people: PropertyRow; movies: PropertyRow }> {
    const created = await inTenantZero(() =>
      cp.createRelationProperty({
        sourceDatabaseId: people.id,
        key: unique("saw"),
        name: "Saw",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
        inverse: { key: unique("seenBy"), name: "Seen by", locked: false },
      }),
    );
    if (!created.inverseProperty) throw new Error("The relation has no inverse side");
    return { people: created.property, movies: created.inverseProperty };
  }

  const viewOf = (databaseId: string, writer: Actor): Promise<ViewRow> =>
    inTenantZero(() => cp.createView({ databaseId, type: "table", name: unique("Temp ") }, writer));

  /** A select property of Books with one option, which the option routes act on. */
  async function selectWithOption(): Promise<Target> {
    const property = await inTenantZero(() =>
      cp.createProperty({ databaseId: books.id, key: unique("status"), name: "Status", type: "select" }),
    );
    const option = await inTenantZero(() => cp.addPropertyOption(property.id, { label: "Unread" }));
    return { databaseId: books.id, propertyId: property.id, optionKey: option.key };
  }

  // ---- reads ----

  interface ReadCase {
    name: string;
    rest?: (target: Target) => RestRequest;
    tool?: { name: string; args: (target: Target) => unknown };
    /** What the answer of the open database holds. */
    holds: (target: Target) => string;
  }

  const READS: ReadCase[] = [
    {
      name: "the database",
      rest: ({ databaseId }) => ({ method: "GET", path: `/api/databases/${databaseId}` }),
      tool: { name: "alldots.database.get", args: ({ databaseId }) => ({ databaseId }) },
      holds: ({ databaseId }) => databaseId,
    },
    {
      name: "the property catalog of the database",
      rest: ({ databaseId }) => ({ method: "GET", path: `/api/databases/${databaseId}/properties` }),
      holds: () => SECRET,
    },
    {
      name: "the properties of the database",
      rest: ({ databaseId }) => ({ method: "GET", path: `/api/properties?databaseId=${databaseId}` }),
      tool: { name: "alldots.property.list", args: ({ databaseId }) => ({ databaseId }) },
      holds: () => SECRET,
    },
    {
      name: "a property",
      rest: ({ propertyId }) => ({ method: "GET", path: `/api/properties/${propertyId}` }),
      tool: { name: "alldots.property.get", args: ({ propertyId }) => ({ propertyId }) },
      holds: () => SECRET,
    },
    {
      name: "a property by its key",
      tool: { name: "alldots.property.getByKey", args: ({ databaseId }) => ({ databaseId, key: "shelfNote" }) },
      holds: () => SECRET,
    },
    {
      name: "a view",
      rest: ({ viewId }) => ({ method: "GET", path: `/api/views/${viewId}` }),
      tool: { name: "alldots.view.get", args: ({ viewId }) => ({ viewId }) },
      holds: () => SECRET,
    },
  ];

  const closedTarget = (): Target => ({ databaseId: books.id, propertyId: shelfNote.id, viewId: shelfView.id });
  const missingTarget = (): Target => ({
    databaseId: randomUUID(),
    propertyId: randomUUID(),
    viewId: randomUUID(),
  });
  const idsOf = (target: Target): string[] =>
    [target.databaseId, target.propertyId, target.viewId].filter((id): id is string => id !== undefined);

  const REST_READS = READS.flatMap(({ name, rest, holds }) => (rest ? [{ name, rest, holds }] : []));
  const TOOL_READS = READS.flatMap(({ name, tool, holds }) => (tool ? [{ name, tool, holds }] : []));

  describe("REST on the person's session", () => {
    it.each(REST_READS)(
      "answers a read of $name of a closed database as for a database that does not exist, and as before once the app module is on",
      async ({ rest, holds }) => {
        const closedIds = closedTarget();
        const missingIds = missingTarget();
        const closed = await sendRest(rest(closedIds));
        const missing = await sendRest(rest(missingIds));

        expect(closed.status).toBe(404);
        expect(masked(closed.text, idsOf(closedIds))).toBe(masked(missing.text, idsOf(missingIds)));
        expect(closed.text).not.toContain(SECRET);

        await setModules({ books: true });
        const open = await sendRest(rest(closedTarget()));
        expect(open.status).toBe(200);
        expect(open.text).toContain(holds(closedTarget()));
      },
    );
  });

  describe.each([
    { actor: "an external client on a person's token", headers: () => humanHeaders },
    { actor: "an agent run's credential", headers: () => runHeaders },
  ])("/mcp as $actor", ({ headers }) => {
    it.each(TOOL_READS)(
      "answers a read of $name of a closed database as for a database that does not exist, and as before once the app module is on",
      async ({ tool, holds }) => {
        const closedIds = closedTarget();
        const missingIds = missingTarget();
        const closed = await callTool(headers(), tool.name, tool.args(closedIds));
        const missing = await callTool(headers(), tool.name, tool.args(missingIds));

        expect(closed.result).toBeUndefined();
        expect(closed.error).toBeDefined();
        expect(masked(JSON.stringify(closed), idsOf(closedIds))).toBe(
          masked(JSON.stringify(missing), idsOf(missingIds)),
        );
        expect(JSON.stringify(closed)).not.toContain(SECRET);

        await setModules({ books: true });
        const open = await callTool(headers(), tool.name, tool.args(closedTarget()));
        expect(open.error).toBeUndefined();
        expect(open.result?.content[0]?.text).toContain(holds(closedTarget()));
      },
    );
  });

  // ---- requested writes ----

  interface WriteCase {
    name: string;
    /** `writer` owns a view it makes, as an agent run may write only a view it created. */
    prepare: (writer: Actor) => Promise<Target>;
    rest: (target: Target) => RestRequest;
    restStatus: number;
    /** Absent for a route `/mcp` does not expose. */
    tool?: {
      name: string;
      args: (target: Target) => unknown;
      /** What a run credential's call ends in once the app module is on; a destructive call waits for approval. */
      runOutcome: "result" | "approval_required";
    };
  }

  const WRITES: WriteCase[] = [
    {
      name: "patching the database",
      prepare: async () => ({ databaseId: books.id }),
      rest: ({ databaseId }) => ({
        method: "PATCH",
        path: `/api/databases/${databaseId}`,
        body: { name: unique("Shelf") },
      }),
      restStatus: 200,
      tool: {
        name: "alldots.database.patch",
        args: ({ databaseId }) => ({ databaseId, patch: { name: unique("Shelf") } }),
        runOutcome: "result",
      },
    },
    {
      name: "archiving a database of the app module",
      prepare: async () => ({ databaseId: (await readingList()).id }),
      rest: ({ databaseId }) => ({ method: "DELETE", path: `/api/databases/${databaseId}` }),
      restStatus: 200,
      tool: {
        name: "alldots.database.archive",
        args: ({ databaseId }) => ({ databaseId }),
        runOutcome: "approval_required",
      },
    },
    {
      name: "restoring an archived database of the app module",
      prepare: async () => {
        const archived = await readingList();
        await inTenantZero(() => cp.archiveDatabase(archived.id));
        return { databaseId: archived.id };
      },
      rest: ({ databaseId }) => ({ method: "POST", path: `/api/databases/${databaseId}/restore` }),
      restStatus: 200,
      tool: { name: "alldots.database.restore", args: ({ databaseId }) => ({ databaseId }), runOutcome: "result" },
    },
    {
      name: "creating a property",
      prepare: async () => ({ databaseId: books.id }),
      rest: ({ databaseId }) => ({
        method: "POST",
        path: `/api/databases/${databaseId}/properties`,
        body: { key: unique("shelf"), name: "Shelf", type: "text" },
      }),
      restStatus: 201,
      tool: {
        name: "alldots.property.create",
        args: ({ databaseId }) => ({ databaseId, key: unique("shelf"), name: "Shelf", type: "text" }),
        runOutcome: "result",
      },
    },
    {
      name: "creating a relation property into the database",
      prepare: async () => ({ databaseId: people.id }),
      rest: ({ databaseId }) => ({
        method: "POST",
        path: `/api/databases/${databaseId}/properties`,
        body: {
          key: unique("saw"),
          name: "Saw",
          type: "relation",
          targetDatabaseId: movies.id,
          cardinality: "many_to_many",
          locked: false,
        },
      }),
      restStatus: 201,
      tool: {
        name: "alldots.property.create",
        args: ({ databaseId }) => ({
          databaseId,
          key: unique("saw"),
          name: "Saw",
          type: "relation",
          targetDatabaseId: movies.id,
          cardinality: "many_to_many",
          locked: false,
        }),
        runOutcome: "result",
      },
    },
    {
      // Only the signed-in person creates a database with properties; `/mcp` is refused it, so the case has no tool.
      name: "creating a database with a relation property into the database",
      prepare: async () => ({ databaseId: movies.id }),
      rest: ({ databaseId }) => ({
        method: "POST",
        path: "/api/databases",
        body: {
          name: unique("Watch list "),
          properties: [
            {
              key: unique("saw"),
              name: "Saw",
              type: "relation",
              targetDatabaseId: databaseId,
              cardinality: "many_to_many",
            },
          ],
        },
      }),
      restStatus: 201,
    },
    {
      name: "patching a property",
      prepare: async () => ({ databaseId: books.id, propertyId: (await textProperty(books.id)).id }),
      rest: ({ propertyId }) => ({
        method: "PATCH",
        path: `/api/properties/${propertyId}`,
        body: { name: unique("Shelf note ") },
      }),
      restStatus: 200,
      tool: {
        name: "alldots.property.patch",
        args: ({ propertyId }) => ({ propertyId, patch: { name: unique("Shelf note ") } }),
        runOutcome: "result",
      },
    },
    {
      name: "patching the property of an open database whose paired side is in the database",
      prepare: async () => ({ databaseId: people.id, propertyId: (await relationPair()).people.id }),
      rest: ({ propertyId }) => ({
        method: "PATCH",
        path: `/api/properties/${propertyId}`,
        body: { name: unique("Seen ") },
      }),
      restStatus: 200,
      tool: {
        name: "alldots.property.patch",
        args: ({ propertyId }) => ({ propertyId, patch: { name: unique("Seen ") } }),
        runOutcome: "result",
      },
    },
    {
      name: "deleting a property",
      prepare: async () => ({ databaseId: books.id, propertyId: (await textProperty(books.id)).id }),
      rest: ({ propertyId }) => ({ method: "DELETE", path: `/api/properties/${propertyId}` }),
      restStatus: 200,
      tool: {
        name: "alldots.property.delete",
        args: ({ propertyId }) => ({ propertyId }),
        runOutcome: "approval_required",
      },
    },
    {
      name: "deleting the property of an open database whose paired side is in the database",
      prepare: async () => ({ databaseId: people.id, propertyId: (await relationPair()).people.id }),
      rest: ({ propertyId }) => ({ method: "DELETE", path: `/api/properties/${propertyId}` }),
      restStatus: 200,
      tool: {
        name: "alldots.property.delete",
        args: ({ propertyId }) => ({ propertyId }),
        runOutcome: "approval_required",
      },
    },
    {
      name: "adding an option to a property",
      prepare: async () => selectWithOption(),
      rest: ({ propertyId }) => ({
        method: "POST",
        path: `/api/properties/${propertyId}/options`,
        body: { label: "Reading" },
      }),
      restStatus: 201,
    },
    {
      name: "changing an option of a property",
      prepare: async () => selectWithOption(),
      rest: ({ propertyId, optionKey }) => ({
        method: "PATCH",
        path: `/api/properties/${propertyId}/options/${encodeURIComponent(optionKey ?? "")}`,
        body: { label: "Read" },
      }),
      restStatus: 200,
    },
    {
      name: "removing an option of a property",
      prepare: async () => selectWithOption(),
      rest: ({ propertyId, optionKey }) => ({
        method: "DELETE",
        path: `/api/properties/${propertyId}/options/${encodeURIComponent(optionKey ?? "")}`,
      }),
      restStatus: 204,
    },
    {
      name: "creating a view",
      prepare: async () => ({ databaseId: books.id }),
      rest: ({ databaseId }) => ({
        method: "POST",
        path: `/api/databases/${databaseId}/views`,
        body: { type: "table", name: unique("Shelf view ") },
      }),
      restStatus: 201,
      tool: {
        name: "alldots.view.create",
        args: ({ databaseId }) => ({ databaseId, type: "table", name: unique("Shelf view ") }),
        runOutcome: "result",
      },
    },
    {
      name: "patching a view",
      prepare: async (writer) => ({ databaseId: books.id, viewId: (await viewOf(books.id, writer)).id }),
      rest: ({ viewId }) => ({ method: "PATCH", path: `/api/views/${viewId}`, body: { name: unique("Shelf view ") } }),
      restStatus: 200,
      tool: {
        name: "alldots.view.patch",
        args: ({ viewId }) => ({ viewId, patch: { name: unique("Shelf view ") } }),
        runOutcome: "result",
      },
    },
    {
      name: "deleting a view",
      prepare: async (writer) => ({ databaseId: books.id, viewId: (await viewOf(books.id, writer)).id }),
      rest: ({ viewId }) => ({ method: "DELETE", path: `/api/views/${viewId}` }),
      restStatus: 200,
      tool: { name: "alldots.view.delete", args: ({ viewId }) => ({ viewId }), runOutcome: "approval_required" },
    },
  ];

  const TOOL_WRITES = WRITES.flatMap(({ name, prepare, tool }) => (tool ? [{ name, prepare, tool }] : []));

  describe("REST on the person's session", () => {
    it.each(WRITES)(
      "answers 403 app_module_disabled to $name while the app module is off, changes nothing, and serves it once it is on",
      async ({ prepare, rest, restStatus }) => {
        const target = await prepare({ type: "user" });
        const before = await schemaState();

        const refused = await sendRest(rest(target));
        expect(refused.status).toBe(403);
        const refusal = JSON.parse(refused.text) as unknown;
        expect(restErrorBody.parse(refusal).error.code).toBe("app_module_disabled");
        // The refusal carries no database, property or view body.
        expect(Object.keys(z.record(z.string(), z.unknown()).parse(refusal))).toEqual(["error"]);
        expect(refused.text).not.toContain(SECRET);
        expect(await schemaState()).toEqual(before);

        await setModules({ books: true, movies: true });
        expect((await sendRest(rest(target))).status).toBe(restStatus);
        expect(await schemaState()).not.toEqual(before);
      },
    );

    it("serves the schema routes of a database that no app module owns while every app module is off", async () => {
      const property = await inTenantZero(() =>
        cp.createProperty({ databaseId: notes.id, key: unique("topic"), name: "Topic", type: "text" }),
      );
      const view = await viewOf(notes.id, { type: "user" });

      expect((await sendRest({ method: "GET", path: `/api/databases/${notes.id}` })).status).toBe(200);
      expect(
        (await sendRest({ method: "PATCH", path: `/api/databases/${notes.id}`, body: { name: unique("Notes ") } }))
          .status,
      ).toBe(200);
      expect(
        (
          await sendRest({
            method: "POST",
            path: `/api/databases/${notes.id}/properties`,
            body: { key: unique("extra"), name: "Extra", type: "text" },
          })
        ).status,
      ).toBe(201);
      expect(
        (await sendRest({ method: "PATCH", path: `/api/properties/${property.id}`, body: { name: unique("Topic ") } }))
          .status,
      ).toBe(200);
      expect((await sendRest({ method: "DELETE", path: `/api/properties/${property.id}` })).status).toBe(200);
      expect(
        (
          await sendRest({
            method: "POST",
            path: `/api/databases/${notes.id}/views`,
            body: { type: "table", name: unique("Notes view ") },
          })
        ).status,
      ).toBe(201);
      expect(
        (await sendRest({ method: "PATCH", path: `/api/views/${view.id}`, body: { name: unique("Notes view ") } }))
          .status,
      ).toBe(200);
      expect((await sendRest({ method: "DELETE", path: `/api/views/${view.id}` })).status).toBe(200);
    });
  });

  describe.each([
    {
      actor: "an external client on a person's token",
      headers: () => humanHeaders,
      writer: (): Actor => ({ type: "user" }),
      runCredential: false,
    },
    {
      actor: "an agent run's credential",
      headers: () => runHeaders,
      writer: (): Actor => ({ type: "ai_agent", agentProjectItemId }),
      runCredential: true,
    },
  ])("/mcp as $actor", ({ headers, writer, runCredential }) => {
    it.each(TOOL_WRITES)(
      "is refused $name with app_module_disabled while the app module is off, changes nothing, and is served once it is on",
      async ({ prepare, tool: call }) => {
        const target = await prepare(writer());
        const before = await schemaState();
        const requestsBefore = await approvalRequestCount();

        const refused = await callTool(headers(), call.name, call.args(target));
        expect(refused.result).toBeUndefined();
        expect(refused.error).toMatchObject({ code: -32000, data: { code: "app_module_disabled" } });
        expect(JSON.stringify(refused)).not.toContain(SECRET);
        expect(await schemaState()).toEqual(before);
        expect(await approvalRequestCount()).toBe(requestsBefore);

        await setModules({ books: true, movies: true });
        const served = await callTool(headers(), call.name, call.args(target));
        if (runCredential && call.runOutcome === "approval_required") {
          expect(served.error).toMatchObject({ code: -32001, data: { approvalRequestId: expect.any(String) } });
          expect(await approvalRequestCount()).toBe(requestsBefore + 1);
        } else {
          expect(served.error).toBeUndefined();
          expect(served.result).toBeDefined();
          expect(await schemaState()).not.toEqual(before);
        }
      },
    );
  });
});
