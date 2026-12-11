import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  seedSystem,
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
let personWatchedKey: string;

async function call(method: string, path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

async function ok<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
  const answer = await call(method, path, body);
  expect(answer.status, `${method} ${path}`).toBe(200);
  return schema.parse(answer.body);
}

/** The production write of the switches. */
async function setModules(modules: Partial<typeof ALL_OFF>): Promise<void> {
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
  expect(
    (await call("PUT", `/api/items/${alice.itemId}/relations/${personWatchedKey}/${heat.itemId}`, {})).status,
  ).toBe(200);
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

  it("counts the open databases of a batch that names none closed, as before", async () => {
    const answer = await call("POST", "/api/items/count", { items: [{ databaseId: alice.databaseId }] });

    expect(answer.status).toBe(200);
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

  it("lists no Movies/TV target when GET /api/items/<person>/relations names the relation, and lists it with movies on", async () => {
    const targets = async () =>
      (
        await ok(relationsBody, "GET", `/api/items/${alice.itemId}/relations?propertyKey=${personWatchedKey}`)
      ).relations.map((relation) => relation.targetItemId);

    expect(await targets()).toEqual([]);

    await setModules({ movies: true });
    expect(await targets()).toEqual([heat.itemId]);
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
