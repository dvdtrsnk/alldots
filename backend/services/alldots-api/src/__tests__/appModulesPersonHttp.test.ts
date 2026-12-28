import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import {
  TRANSCRIPTION_ASR_TEXT,
  TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS,
  UNRELATED_COMPUTED_KEY,
  UNRELATED_COMPUTED_VALUE,
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  transcriptionCheckpointKeysOf,
  writeTranscriptionCheckpoints,
} from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  recomputeRollupCell,
  seedSystem,
  withTransaction,
  type ChokePoint,
} from "@alldots/data";
import { runInTenant } from "@alldots/shared";
import { createDispatcher } from "../app.js";

// What the signed-in person is told about a database of a disabled app module over HTTP. The switches are written by
// the production route, `PATCH /api/app-modules`; a new tenant starts with every app module off.

const PASSWORD = "s3cret-password";
const SEEDING_HOOK_TIMEOUT_MS = 180_000;
const ALL_OFF = { books: false, movies: false, recipes: false };

const moduleRegistry = await loadFullModuleRegistry();

const databaseBody = z.object({ id: z.string(), key: z.string().nullable() });
const databasesBody = z.object({ databases: z.array(databaseBody) });
const schemaBody = z.object({
  databases: z.array(
    z.object({
      databaseId: z.string(),
      key: z.string().nullable(),
      properties: z.array(z.object({ key: z.string() })),
    }),
  ),
});
const overviewBody = z.object({
  collections: z.array(z.object({ databaseId: z.string(), ownerModuleId: z.string() })),
});
const itemBody = z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) });
const queryBody = z.object({ items: z.array(itemBody) });
const relationsBody = z.object({ relations: z.array(z.object({ propertyKey: z.string(), targetItemId: z.string() })) });
const relatedBody = z.array(z.object({ databaseId: z.string(), databaseKey: z.string().nullable() }));
const propertiesBody = z.object({ properties: z.array(z.object({ id: z.string(), key: z.string() })) });
const computedBody = z.object({ computed: z.record(z.string(), z.unknown()) });
const HIDDEN_ROLLUP = { value: null, hidden: true };

interface Answer {
  status: number;
  body: unknown;
}

let admin: Pool;
let runtime: Pool;
let server: Server;
let base: string;
let storageDir: string;
let chokePoint: ChokePoint;
let tenantId: string;
let headers: { Authorization: string };
let dunes: { databaseId: string; itemId: string };
let heat: { databaseId: string; itemId: string };
let alice: { databaseId: string; itemId: string };
let diagnosis: { databaseId: string; itemId: string };
let memo: { databaseId: string; itemId: string };
let curatedViewId: string;
let booksViewId: string;
let booksPropertyId: string;
let watchedPropertyId: string;
let dunesSubpageId: string;
let personWatchedKey: string;

async function call(method: string, path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

/** `PUT /api/items/:id/page.md`, the one route whose body is Markdown and whose precondition is an `If-Match` etag. */
async function replaceMarkdown(itemId: string, ifMatch: string): Promise<Answer> {
  const response = await fetch(`${base}/api/items/${itemId}/page.md`, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "text/markdown", "If-Match": `"${ifMatch}"` },
    body: "Replaced text",
  });
  return { status: response.status, body: await response.json() };
}

async function ok<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
  const answer = await call(method, path, body);
  expect(answer.status, `${method} ${path}`).toBe(200);
  return schema.parse(answer.body);
}

/** The production write of the switches. */
async function setModules(modules: Partial<typeof ALL_OFF & { transcripts: boolean }>): Promise<void> {
  expect((await call("PATCH", "/api/app-modules", { modules })).status).toBe(200);
}

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, fn);
}

async function databaseOf(moduleId: string): Promise<{ id: string; key: string | null }> {
  const found = (await ok(databasesBody, "GET", "/api/databases?limit=200")).databases.find(
    (database) => database.key === moduleId,
  );
  if (!found) throw new Error(`${moduleId} is not listed`);
  return found;
}

/** The answer with the id of what was asked for replaced, so an answer about a closed id compares with a missing one. */
function shapeOf(answer: Answer, id: string): string {
  return JSON.stringify(answer).replaceAll(id, "<id>");
}

const listedKeys = async (): Promise<(string | null)[]> =>
  (await ok(databasesBody, "GET", "/api/databases?limit=200")).databases.map((database) => database.key);

async function createRecord(moduleId: string, properties: Record<string, unknown>) {
  const database = await chokePointDatabase(moduleId);
  const item = await inTenant(() => chokePoint.createItem({ databaseId: database, properties }));
  return { databaseId: database, itemId: item.id };
}

async function chokePointDatabase(moduleId: string): Promise<string> {
  const database = (await inTenant(() => chokePoint.listDatabases())).find((entry) => entry.key === moduleId);
  if (!database) throw new Error(`${moduleId} is missing`);
  return database.id;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  storageDir = join(tmpdir(), `alldots-person-${randomUUID()}`);
  server = createServer(
    await createDispatcher(runtime, {
      moduleRegistry,
      passwordResetMailer: { async sendPasswordResetEmail() {} },
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      blobStorage: new LocalFsBlobStorageWriter(storageDir),
      maxFileSizeBytes: 1048576,
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
  base = `http://127.0.0.1:${address.port}`;

  tenantId = await createTestTenant(admin);
  const email = `${randomUUID()}@example.com`;
  await createUser(admin, { tenantId, email, passwordHash: await hashPassword(PASSWORD), locale: "en" });
  const loggedIn = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, platform: "ios" }),
  });
  expect(loggedIn.status).toBe(200);
  headers = { Authorization: `Bearer ${z.object({ token: z.string() }).parse(await loggedIn.json()).token}` };
  await inTenant(() => seedSystem(runtime, createViewTypeRegistry()));
  chokePoint = createChokePoint(runtime);

  // Everything is written while its app module is on, through the choke point or the production routes.
  await setModules({ books: true, movies: true, recipes: true });
  dunes = await createRecord("books", { name: "Dune" });
  heat = await createRecord("movies", { name: "Heat" });
  alice = await createRecord("people", { name: "Alice" });
  diagnosis = await createRecord("healthRecords", { name: "Private diagnosis" });

  // A Person's own relation into Movies/TV: the seeded `watchedWith` runs from Movies/TV to People only, and the
  // schema of People is locked, so the admin pool unlocks it for the one property the test adds.
  await admin.query("UPDATE databases SET schema_locked = false WHERE id = $1", [alice.databaseId]);
  personWatchedKey = "watched";
  const created = await call("POST", `/api/databases/${alice.databaseId}/properties`, {
    key: personWatchedKey,
    name: "Watched",
    type: "relation",
    targetDatabaseId: heat.databaseId,
    cardinality: "many_to_many",
    locked: false,
  });
  expect(created.status).toBe(201);
  watchedPropertyId =
    (await inTenant(() => chokePoint.listProperties(alice.databaseId))).find(
      (property) => property.key === personWatchedKey,
    )?.id ?? "";
  expect(watchedPropertyId).not.toBe("");
  // A rollup over that relation: its value is Alice's count of watched movies, hidden while movies is off.
  const watchedCount = await inTenant(() =>
    chokePoint.createProperty({
      databaseId: alice.databaseId,
      key: "watchedCount",
      name: "Watched count",
      type: "rollup",
      config: { relationPropertyKey: personWatchedKey, aggregation: "count" },
    }),
  );
  expect(
    (await call("PUT", `/api/items/${alice.itemId}/relations/${personWatchedKey}/${heat.itemId}`, {})).status,
  ).toBe(200);
  await inTenant(() => recomputeRollupCell(runtime, watchedCount.id, alice.itemId));
  expect((await call("PUT", `/api/items/${heat.itemId}/relations/watchedWith/${alice.itemId}`, {})).status).toBe(200);

  // A record of a user database with a relation into Movies/TV and one into a sensitive database, read with every
  // relation: People has more relation properties than one expansion may name.
  const notes = await inTenant(() => chokePoint.createDatabase({ name: "Notes" }));
  await inTenant(() => chokePoint.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" }));
  for (const [key, target] of [
    ["movie", heat.databaseId],
    ["record", diagnosis.databaseId],
  ] as const) {
    await inTenant(() =>
      chokePoint.createRelationProperty({
        sourceDatabaseId: notes.id,
        key,
        name: key,
        targetDatabaseId: target,
        cardinality: "many_to_many",
      }),
    );
  }
  memo = {
    databaseId: notes.id,
    itemId: (await inTenant(() => chokePoint.createItem({ databaseId: notes.id, properties: { name: "Memo" } }))).id,
  };
  for (const [key, targetItemId] of [
    ["movie", heat.itemId],
    ["record", diagnosis.itemId],
  ] as const) {
    expect((await call("PUT", `/api/items/${memo.itemId}/relations/${key}/${targetItemId}`, {})).status).toBe(200);
  }

  const curated = await inTenant(() =>
    chokePoint.createView({ type: "list", name: "Shelf and people", config: { membership: "manual" } }),
  );
  curatedViewId = curated.id;
  booksViewId = (
    await inTenant(() => chokePoint.createView({ databaseId: dunes.databaseId, type: "table", name: "All books" }))
  ).id;
  booksPropertyId = (await inTenant(() => chokePoint.listProperties(dunes.databaseId)))[0]?.id ?? "";
  expect(booksPropertyId).not.toBe("");
  const subpage = await call("POST", `/api/items/${dunes.itemId}/page/subpages`, { title: "Notes" });
  expect(subpage.status).toBe(201);
  dunesSubpageId = z.object({ pages: z.array(z.object({ pageItemId: z.string() })).min(1) }).parse(subpage.body)
    .pages[0]!.pageItemId;
  for (const itemId of [alice.itemId, dunes.itemId]) {
    await inTenant(() => chokePoint.addViewItem({ viewId: curatedViewId, itemId, actor: { type: "user" } }));
  }
  await setModules(ALL_OFF);
}, SEEDING_HOOK_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  await rm(storageDir, { recursive: true, force: true });
  await runtime?.end();
});

describe("with recipes off", () => {
  it("has no Recipes database in /api/databases, /api/schema and /api/overview, and has it with recipes on", async () => {
    const present = async () => ({
      databases: (await listedKeys()).includes("recipes"),
      schema: (await ok(schemaBody, "GET", "/api/schema")).databases.some((database) => database.key === "recipes"),
      overview: (await ok(overviewBody, "GET", "/api/overview")).collections.some(
        (collection) => collection.ownerModuleId === "recipes",
      ),
    });

    expect(await present()).toEqual({ databases: false, schema: false, overview: false });

    await setModules({ recipes: true });
    expect(await present()).toEqual({ databases: true, schema: true, overview: true });
  });

  it("answers GET /api/databases/<recipes> as for a database that does not exist", async () => {
    await setModules({ recipes: true });
    const recipesId = (await databaseOf("recipes")).id;
    await setModules({ recipes: false });
    const missing = randomUUID();

    const closed = await call("GET", `/api/databases/${recipesId}`);
    const absent = await call("GET", `/api/databases/${missing}`);

    expect(closed.status).toBe(404);
    expect(shapeOf(closed, recipesId)).toBe(shapeOf(absent, missing));
  });
});

describe("with books off", () => {
  it("answers GET /api/items/<book> exactly as for an item that does not exist, and serves it with books on", async () => {
    const missing = randomUUID();

    const closed = await call("GET", `/api/items/${dunes.itemId}`);
    const absent = await call("GET", `/api/items/${missing}`);

    expect(closed.status).toBe(404);
    expect(shapeOf(closed, dunes.itemId)).toBe(shapeOf(absent, missing));
    expect(JSON.stringify(closed)).not.toContain("Dune");

    await setModules({ books: true });
    const open = await call("GET", `/api/items/${dunes.itemId}`);
    expect(open.status).toBe(200);
    expect(itemBody.parse(open.body)).toMatchObject({ id: dunes.itemId, properties: { name: "Dune" } });
  });

  it.each([
    {
      name: "POST /api/databases/<books>/query",
      path: (id: string) => `/api/databases/${id}/query`,
      body: () => ({}),
    },
    {
      name: "POST /api/databases/<books>/facets",
      path: (id: string) => `/api/databases/${id}/facets`,
      body: () => ({ facets: ["status"] }),
    },
  ])("answers $name as for a database that does not exist, and serves it with books on", async ({ path, body }) => {
    const missing = randomUUID();

    const closed = await call("POST", path(dunes.databaseId), body());
    const absent = await call("POST", path(missing), body());

    expect(closed.status).toBe(404);
    expect(shapeOf(closed, dunes.databaseId)).toBe(shapeOf(absent, missing));

    await setModules({ books: true });
    expect((await call("POST", path(dunes.databaseId), body())).status).toBe(200);
  });

  it("answers POST /api/items/count naming the closed database as for a database that does not exist", async () => {
    const missing = randomUUID();
    const count = (databaseId: string) => call("POST", "/api/items/count", { items: [{ databaseId }] });

    const closed = await count(dunes.databaseId);
    const absent = await count(missing);

    expect(closed.status).toBe(404);
    expect(shapeOf(closed, dunes.databaseId)).toBe(shapeOf(absent, missing));

    await setModules({ books: true });
    expect((await count(dunes.databaseId)).status).toBe(200);
  });

  it("counts the open databases of a batch that names none closed", async () => {
    const answer = await call("POST", "/api/items/count", { items: [{ databaseId: alice.databaseId }] });

    expect(answer.status).toBe(200);
  });

  it.each([
    {
      name: "GET /api/properties?databaseId=<books>",
      call: (ids: { database: string }) => call("GET", `/api/properties?databaseId=${ids.database}`),
      closedId: () => dunes.databaseId,
    },
    {
      name: "GET /api/databases/<books>/properties",
      call: (ids: { database: string }) => call("GET", `/api/databases/${ids.database}/properties`),
      closedId: () => dunes.databaseId,
    },
  ])(
    "answers $name as for a database that does not exist, and serves it with books on",
    async ({ call: ask, closedId }) => {
      const missing = randomUUID();

      const closed = await ask({ database: closedId() });
      const absent = await ask({ database: missing });

      expect(closed.status).toBe(404);
      expect(shapeOf(closed, closedId())).toBe(shapeOf(absent, missing));

      await setModules({ books: true });
      expect((await ask({ database: closedId() })).status).toBe(200);
    },
  );

  it.each([
    {
      name: "GET /api/properties/<id>",
      method: "GET",
      path: (id: string) => `/api/properties/${id}`,
      id: () => booksPropertyId,
    },
    { name: "GET /api/views/<id>", method: "GET", path: (id: string) => `/api/views/${id}`, id: () => booksViewId },
    {
      name: "POST /api/views/<id>/query",
      method: "POST",
      path: (id: string) => `/api/views/${id}/query`,
      id: () => booksViewId,
    },
  ])(
    "answers $name of an object of Books as for one that does not exist, and serves it with books on",
    async ({ method, path, id }) => {
      const missing = randomUUID();
      const ask = (objectId: string) => call(method, path(objectId), method === "POST" ? {} : undefined);

      const closed = await ask(id());
      const absent = await ask(missing);

      expect(closed.status).toBe(404);
      expect(shapeOf(closed, id())).toBe(shapeOf(absent, missing));

      await setModules({ books: true });
      expect((await ask(id())).status).toBe(200);
    },
  );

  it("answers the page routes of a Book exactly as for an item that does not exist, and serves them with books on", async () => {
    const missing = randomUUID();
    // Read when the route is called: a page keeps no history from before it was created, so a `since`
    // taken before the fixtures finished would be answered 410 instead of 200.
    const since = () => encodeURIComponent(new Date().toISOString());
    const routes = [
      {
        name: "changes",
        method: "GET",
        path: (id: string) => `/api/items/${id}/page/changes?since=${since()}`,
        open: 200,
      },
      { name: "ensure", method: "PUT", path: (id: string) => `/api/items/${id}/page`, open: 200 },
      {
        name: "subpages",
        method: "POST",
        path: (id: string) => `/api/items/${id}/page/subpages`,
        body: { title: "More" },
        open: 201,
      },
      {
        name: "insert",
        method: "POST",
        path: (id: string) => `/api/items/${id}/page/insert`,
        body: { placement: "end", markdown: "More text" },
        open: 200,
      },
    ];
    const onSubpage = [
      { name: "duplicate", method: "POST", path: (id: string) => `/api/items/${id}/page/duplicate` },
      {
        name: "title",
        method: "PATCH",
        path: (id: string) => `/api/items/${id}/page/title`,
        body: { title: "Renamed" },
      },
    ];

    for (const { name, method, path, body } of routes) {
      const closed = await call(method, path(dunes.itemId), body);
      const absent = await call(method, path(missing), body);
      expect(closed.status, name).toBe(404);
      expect(shapeOf(closed, dunes.itemId), name).toBe(shapeOf(absent, missing));
    }
    for (const { name, method, path, body } of onSubpage) {
      const closed = await call(method, path(dunesSubpageId), body);
      const absent = await call(method, path(missing), body);
      expect(closed.status, name).toBe(404);
      expect(shapeOf(closed, dunesSubpageId), name).toBe(shapeOf(absent, missing));
    }

    await setModules({ books: true });
    for (const { name, method, path, body, open } of routes) {
      expect((await call(method, path(dunes.itemId), body)).status, name).toBe(open);
    }
  });

  it("answers the replace, convert and restore routes of a Book exactly as for an item that does not exist, whatever etag, block or version they name", async () => {
    const missing = randomUUID();
    // Each names what a page that is not refused first would answer a conflict, a validation or a success for: an etag
    // that is not the page's, a block that is not in it, and the present.
    const routes = [
      { name: "replace", run: (id: string) => replaceMarkdown(id, "stale"), open: 409 },
      {
        name: "convert",
        run: (id: string) =>
          call("POST", `/api/items/${id}/page/convert`, { blockId: randomUUID(), type: "text", confirmedPageCount: 1 }),
        open: 400,
      },
      {
        name: "restore",
        run: (id: string) => call("POST", `/api/items/${id}/page/restore`, { at: new Date().toISOString() }),
        open: 200,
      },
    ];

    for (const { name, run } of routes) {
      const closed = await run(dunes.itemId);
      const absent = await run(missing);
      expect(closed.status, name).toBe(404);
      expect(shapeOf(closed, dunes.itemId), name).toBe(shapeOf(absent, missing));
    }

    await setModules({ books: true });
    for (const { name, run, open } of routes) expect((await run(dunes.itemId)).status, name).toBe(open);
  });

  it("answers GET /api/items/<book>/relations, /related and the page as for an item that does not exist", async () => {
    const missing = randomUUID();
    for (const suffix of ["/relations", "/related", "/page"]) {
      const closed = await call("GET", `/api/items/${dunes.itemId}${suffix}`);
      const absent = await call("GET", `/api/items/${missing}${suffix}`);

      expect(closed.status, suffix).toBe(404);
      expect(shapeOf(closed, dunes.itemId), suffix).toBe(shapeOf(absent, missing));
    }
  });
});

describe("with movies off", () => {
  const peopleProperties = async () =>
    (await ok(schemaBody, "GET", "/api/schema")).databases
      .find((database) => database.databaseId === alice.databaseId)
      ?.properties.map((property) => property.key);

  it("gives a Person no relation property into Movies/TV in /api/schema, and gives it with movies on", async () => {
    expect(await peopleProperties()).not.toContain(personWatchedKey);
    expect(await peopleProperties()).toEqual(expect.arrayContaining(["name", "projects"]));

    await setModules({ movies: true });
    expect(await peopleProperties()).toContain(personWatchedKey);
  });

  it("gives an item no relation into Movies/TV in GET /api/items/<id>?include=relations, and keeps one into an open database", async () => {
    const relationsOf = async () => {
      const answer = await call("GET", `/api/items/${memo.itemId}?include=relations`);
      expect(answer.status).toBe(200);
      return z.object({ relations: z.record(z.string(), z.unknown()) }).parse(answer.body).relations;
    };

    const closed = await relationsOf();
    expect(closed).not.toHaveProperty("movie");
    expect(closed.record).toEqual([expect.objectContaining({ id: diagnosis.itemId, title: "Private diagnosis" })]);
    expect(JSON.stringify(closed)).not.toContain(heat.itemId);

    await setModules({ movies: true });
    const open = await relationsOf();
    expect(open.movie).toEqual([expect.objectContaining({ id: heat.itemId, title: "Heat" })]);
    expect(open.record).toEqual([expect.objectContaining({ id: diagnosis.itemId, title: "Private diagnosis" })]);
  });

  it("lists no Movies/TV target in GET /api/items/<person>/relations, and lists it with movies on", async () => {
    const targets = async () =>
      (await ok(relationsBody, "GET", `/api/items/${alice.itemId}/relations`)).relations.map(
        (relation) => relation.targetItemId,
      );

    expect(await targets()).not.toContain(heat.itemId);

    await setModules({ movies: true });
    expect(await targets()).toContain(heat.itemId);
  });

  it("answers GET /api/items/<person>/relations naming the relation as for a property that does not exist, and lists it with movies on", async () => {
    const named = (propertyKey: string) =>
      call("GET", `/api/items/${alice.itemId}/relations?propertyKey=${propertyKey}`);

    const closed = await named(personWatchedKey);
    const absent = await named("nosuch");

    expect(closed.status).toBe(404);
    expect(shapeOf(closed, personWatchedKey)).toBe(shapeOf(absent, "nosuch"));

    await setModules({ movies: true });
    expect(
      relationsBody.parse((await named(personWatchedKey)).body).relations.map((relation) => relation.targetItemId),
    ).toEqual([heat.itemId]);
  });

  it("still finds the closed relation for a write of it, so the write check answers it and a read of the person does not turn it into a missing property", async () => {
    const edge = `/api/items/${alice.itemId}/relations/${personWatchedKey}/${heat.itemId}`;
    const errorCodeOf = (answer: Answer) =>
      z.object({ error: z.object({ code: z.string() }) }).parse(answer.body).error.code;

    // A lookup that left the relation out for the person would answer 404 `not_found` before the write is looked at.
    for (const [method, body] of [
      ["PUT", {}],
      ["DELETE", undefined],
    ] as const) {
      const refused = await call(method, edge, body);
      expect(refused.status, method).toBe(403);
      expect(errorCodeOf(refused), method).toBe("app_module_disabled");
    }

    await setModules({ movies: true });
    expect((await call("PUT", edge, {})).status).toBe(200);
  });

  it("leaves the relation property into Movies/TV out of GET /api/properties, GET /api/databases/<person>/properties and GET /api/properties/<id>, and lists it with movies on", async () => {
    const listed = async () =>
      (await ok(propertiesBody, "GET", `/api/properties?databaseId=${alice.databaseId}`)).properties.map(
        (property) => property.key,
      );
    const catalog = async () =>
      (await ok(propertiesBody, "GET", `/api/databases/${alice.databaseId}/properties`)).properties.map(
        (property) => property.key,
      );
    const byId = (propertyId: string) => call("GET", `/api/properties/${propertyId}`);

    expect(await listed()).not.toContain(personWatchedKey);
    expect(await listed()).toContain("watchedCount");
    expect(await catalog()).not.toContain(personWatchedKey);
    const missing = randomUUID();
    const closed = await byId(watchedPropertyId);
    const absent = await byId(missing);
    expect(closed.status).toBe(404);
    expect(shapeOf(closed, watchedPropertyId)).toBe(shapeOf(absent, missing));

    await setModules({ movies: true });
    expect(await listed()).toContain(personWatchedKey);
    expect(await catalog()).toContain(personWatchedKey);
    expect((await byId(watchedPropertyId)).status).toBe(200);
  });

  it("hides the rollup over Movies/TV in the response of a PATCH, and carries its value with movies on", async () => {
    const patched = async () => {
      const { version } = z
        .object({ version: z.string() })
        .parse((await call("GET", `/api/items/${alice.itemId}`)).body);
      const answer = await call("PATCH", `/api/items/${alice.itemId}`, {
        properties: { name: "Alice" },
        ifVersion: version,
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return computedBody.parse(answer.body).computed.watchedCount;
    };

    expect(await patched()).toEqual(HIDDEN_ROLLUP);

    await setModules({ movies: true });
    expect(await patched()).toBe(1);
  });

  it("lists no Movies/TV collection in GET /api/items/<person>/related, and lists it with movies on", async () => {
    const collections = async () =>
      (await ok(relatedBody, "GET", `/api/items/${alice.itemId}/related`)).map((collection) => collection.databaseKey);

    expect(await collections()).not.toContain("movies");

    await setModules({ movies: true });
    expect(await collections()).toContain("movies");
  });

  it("refuses a filter on the closed relation without naming what it would find, and serves it with movies on", async () => {
    const query = (filter: unknown) =>
      call("POST", `/api/databases/${alice.databaseId}/query`, { filter, includeCount: true });
    const filter = { type: "relation_contains", property: personWatchedKey, value: heat.itemId };

    const closed = await query(filter);

    expect(closed.status).toBe(403);
    expect(JSON.stringify(closed)).not.toContain("Heat");
    expect(JSON.stringify(closed)).not.toContain(heat.databaseId);

    await setModules({ movies: true });
    const open = await query(filter);
    expect(open.status).toBe(200);
    expect(queryBody.parse(open.body).items.map((item) => item.id)).toEqual([alice.itemId]);
  });
});

describe("a curated view", () => {
  it("returns without the Book while books is off, and with it once books is on", async () => {
    const members = async () =>
      (await ok(queryBody, "POST", `/api/views/${curatedViewId}/query`, { includeCount: true })).items.map(
        (item) => item.id,
      );

    expect(await members()).toEqual([alice.itemId]);

    await setModules({ books: true });
    expect((await members()).sort()).toEqual([alice.itemId, dunes.itemId].sort());
  });

  // The membership of a view that was filled while books was on is the person's own data: it stays, but a request that
  // names a Book is refused like a write to the Book.
  it.each([
    {
      name: "PUT",
      path: (viewId: string, itemId: string) => `/api/views/${viewId}/items/${itemId}`,
      body: {},
      members: "adds",
    },
    {
      name: "PATCH",
      path: (viewId: string, itemId: string) => `/api/views/${viewId}/items/${itemId}`,
      body: { position: 0 },
      members: "moves",
    },
    {
      name: "DELETE",
      path: (viewId: string, itemId: string) => `/api/views/${viewId}/items/${itemId}`,
      body: undefined,
      members: "removes",
    },
  ])(
    "answers $name /api/views/<view>/items/<book> with 403 app_module_disabled, changes the members of none, and $members the Book once books is on",
    async ({ name, path, body }) => {
      const view = await inTenant(() =>
        chokePoint.createView({ type: "list", name: `Membership ${name}`, config: { membership: "manual" } }),
      );
      const members = () => inTenant(() => chokePoint.listViewItems(view.id));
      for (const itemId of name === "PUT" ? [alice.itemId] : [alice.itemId, dunes.itemId]) {
        await inTenant(() => chokePoint.addViewItem({ viewId: view.id, itemId, actor: { type: "user" } }));
      }
      const before = await members();

      const refused = await call(name, path(view.id, dunes.itemId), body);

      expect(refused.status).toBe(403);
      expect(z.object({ error: z.object({ code: z.string() }) }).parse(refused.body).error.code).toBe(
        "app_module_disabled",
      );
      expect(await members()).toEqual(before);

      await setModules({ books: true });
      expect((await call(name, path(view.id, dunes.itemId), body)).status).toBe(200);
      expect(await members()).not.toEqual(before);
    },
  );
});

describe("a property write on a closed database", () => {
  // The reads a write route makes to name the database in its answer are not what refuses the write: it is refused by
  // the write path with 403 `app_module_disabled`, not answered as a missing database, and it changes nothing.
  it("is refused with 403 app_module_disabled, not answered as a missing database, and is served once the app module is on", async () => {
    await admin.query("UPDATE databases SET schema_locked = false WHERE id = $1", [dunes.databaseId]);
    await setModules({ books: true });
    const created = await call("POST", `/api/databases/${dunes.databaseId}/properties`, {
      key: "shelfNote",
      name: "Shelf note",
      type: "text",
    });
    expect(created.status).toBe(201);
    const propertyId = z.object({ id: z.string() }).parse(created.body).id;
    await setModules({ books: false });
    const errorCodeOf = (answer: Answer) =>
      z.object({ error: z.object({ code: z.string() }) }).parse(answer.body).error.code;

    const deleted = await call("DELETE", `/api/properties/${propertyId}`);
    const another = await call("POST", `/api/databases/${dunes.databaseId}/properties`, {
      key: "shelfMood",
      name: "Shelf mood",
      type: "text",
    });

    expect(deleted.status).toBe(403);
    expect(errorCodeOf(deleted)).toBe("app_module_disabled");
    expect(another.status).toBe(403);
    expect(errorCodeOf(another)).toBe("app_module_disabled");
    await setModules({ books: true });
    const listed = (await ok(propertiesBody, "GET", `/api/properties?databaseId=${dunes.databaseId}`)).properties;
    expect(listed.some((property) => property.id === propertyId)).toBe(true);
    expect(listed.some((property) => property.key === "shelfMood")).toBe(false);
    // Served once the app module is on; the properties are removed again so the next test starts from the same schema.
    expect((await call("DELETE", `/api/properties/${propertyId}`)).status).toBe(200);
    const mood = await call("POST", `/api/databases/${dunes.databaseId}/properties`, {
      key: "shelfMood",
      name: "Shelf mood",
      type: "text",
    });
    expect(mood.status).toBe(201);
    expect((await call("DELETE", `/api/properties/${z.object({ id: z.string() }).parse(mood.body).id}`)).status).toBe(
      200,
    );
  });
});

describe("a sensitive database", () => {
  it("is read by the person while every app module is off", async () => {
    expect(await listedKeys()).toContain("healthRecords");
    const item = await call("GET", `/api/items/${diagnosis.itemId}`);
    expect(item.status).toBe(200);
    expect(itemBody.parse(item.body).properties).toMatchObject({ name: "Private diagnosis" });
    const page = await ok(queryBody, "POST", `/api/databases/${diagnosis.databaseId}/query`, {});
    expect(page.items.map((entry) => entry.id)).toEqual([diagnosis.itemId]);
    const schema = await ok(schemaBody, "GET", "/api/schema");
    expect(schema.databases.map((database) => database.databaseId)).toContain(diagnosis.databaseId);
    expect((await call("POST", "/api/items/count", { items: [{ databaseId: diagnosis.databaseId }] })).status).toBe(
      200,
    );
  });
});

describe("switching an app module on again", () => {
  it("serves every database and item that was closed, as before it was switched off", async () => {
    const closedKeys = await listedKeys();
    for (const key of ["books", "movies", "recipes"]) expect(closedKeys).not.toContain(key);

    await setModules({ books: true, movies: true, recipes: true });

    const openKeys = await listedKeys();
    for (const key of ["books", "movies", "recipes"]) expect(openKeys).toContain(key);
    expect((await call("GET", `/api/items/${dunes.itemId}`)).status).toBe(200);
    expect((await call("GET", `/api/items/${heat.itemId}`)).status).toBe(200);
  });
});

describe("the transcription checkpoints of a Files item", () => {
  // The Files item of a recording keeps what the pipeline stored in `computed`, among it the text of the transcript. It
  // is an item of an open database that no relation edge ties to the transcript, so it stays listed while Transcripts is
  // off, and the answers below that carry it leave the checkpoints out.
  const fileBody = z.object({ id: z.string(), computed: z.record(z.string(), z.unknown()) });
  const filesPageBody = z.object({ items: z.array(fileBody) });
  const trashPageBody = z.object({ items: z.array(z.object({ item: fileBody })) });

  async function uploadRecording(bytes: string): Promise<Answer> {
    const response = await fetch(`${base}/api/files`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "text/plain", "X-Filename": "standup.txt" },
      body: bytes,
      duplex: "half",
    });
    return { status: response.status, body: await response.json() };
  }

  async function transcribedFile(bytes: string): Promise<string> {
    const uploaded = await uploadRecording(bytes);
    expect(uploaded.status).toBe(201);
    const { id } = fileBody.parse(uploaded.body);
    const filesDatabaseId = await chokePointDatabase("files");
    await inTenant(() =>
      withTransaction(runtime, (client) => writeTranscriptionCheckpoints(client, filesDatabaseId, id)),
    );
    return id;
  }

  it("are served with the item while transcripts is on, and left out of every answer while it is off", async () => {
    await setModules({ transcripts: true });
    const bytes = `A transcribed recording ${randomUUID()}`;
    const fileId = await transcribedFile(bytes);
    const trashedId = await transcribedFile(`A trashed recording ${randomUUID()}`);
    expect((await call("DELETE", `/api/items/${trashedId}`)).status).toBe(200);
    const filesDatabaseId = await chokePointDatabase("files");

    /** The `computed` of the Files item in each answer that carries it, with the item itself still served. */
    const answers = async (): Promise<Record<string, z.infer<typeof fileBody>["computed"]>> => {
      const read = await ok(fileBody, "GET", `/api/items/${fileId}`);
      const queried = await ok(filesPageBody, "POST", `/api/databases/${filesDatabaseId}/query`, {});
      const reused = await uploadRecording(bytes);
      expect(reused.status).toBe(200);
      const trash = await ok(trashPageBody, "GET", "/api/trash/items?limit=200");
      const found = (entry: { id: string }, id: string) => entry.id === id;
      const listed = queried.items.find((entry) => found(entry, fileId));
      const trashed = trash.items.find(({ item }) => found(item, trashedId));
      if (!listed || !trashed) throw new Error("The Files item or the trashed one is not listed");
      return {
        "GET /api/items/:id": read.computed,
        "POST /api/databases/:id/query": listed.computed,
        "POST /api/files with the same bytes": fileBody.parse(reused.body).computed,
        "GET /api/trash/items": trashed.item.computed,
      };
    };

    const opened = await answers();
    for (const [name, computed] of Object.entries(opened)) {
      expect(transcriptionCheckpointKeysOf(computed), name).toEqual(TRANSCRIPTION_CHECKPOINT_COMPUTED_KEYS);
      expect(JSON.stringify(computed), name).toContain(TRANSCRIPTION_ASR_TEXT);
    }

    await setModules({ transcripts: false });
    const closed = await answers();
    for (const [name, computed] of Object.entries(closed)) {
      expect(transcriptionCheckpointKeysOf(computed), name).toEqual([]);
      expect(computed, name).toEqual({ [UNRELATED_COMPUTED_KEY]: UNRELATED_COMPUTED_VALUE });
    }

    await setModules({ transcripts: true });
    expect(await answers()).toEqual(opened);
  });
});
