import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, getTenantZeroId, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  seedSystem,
  type ChokePoint,
  type DatabaseRow,
  type ItemRow,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// What the signed-in person is told about the satellites of a disabled app module over REST: the
// system project of its database and a Files item that only links to it. Agents and external clients reach the same
// choke point reads and writes over `/mcp`, which the data-level test covers for every reader. The switches are written by the production
// route, `PATCH /api/app-modules`; a new tenant starts with every app module off.

const PASSWORD = "s3cret-password";
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

const queryBody = z.object({
  items: z.array(z.object({ id: z.string() })),
  nextCursor: z.string().nullable(),
  totalCount: z.number().optional(),
});
const countBody = z.object({ counts: z.array(z.object({ databaseId: z.string(), count: z.number() })) });
const relationsBody = z.object({ relations: z.array(z.object({ propertyKey: z.string(), targetItemId: z.string() })) });
const errorBody = z.object({ error: z.object({ code: z.string() }) });

interface Answer {
  status: number;
  body: unknown;
}

describe("the satellites of a disabled app module over REST", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let cp: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let humanHeaders: Record<string, string>;
  let projects: DatabaseRow;
  let files: DatabaseRow;
  let booksProject: ItemRow;
  let home: ItemRow;
  let onlyRecipe: ItemRow;
  let recipeAndProject: ItemRow;
  let noEdges: ItemRow;
  let onBooksProject: ItemRow;
  let booksEvent: ItemRow;

  const inTenantZero = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(getTenantZeroId(), fn);

  async function call(headers: Record<string, string>, method: string, path: string, body?: unknown): Promise<Answer> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }

  /** The production write of the switches. */
  async function setModules(modules: Record<string, boolean>): Promise<void> {
    expect((await call(humanHeaders, "PATCH", "/api/app-modules", { modules })).status).toBe(200);
  }

  /** The answer with the id of what was asked for replaced, so an answer about a hidden id compares with a missing one. */
  const shapeOf = (answer: Answer, id: string): string => JSON.stringify(answer).replaceAll(id, "<id>");

  async function queriedIds(headers: Record<string, string>, database: DatabaseRow): Promise<string[]> {
    const answer = await call(headers, "POST", `/api/databases/${database.id}/query`, { includeCount: true });
    expect(answer.status).toBe(200);
    const page = queryBody.parse(answer.body);
    expect(page.totalCount).toBe(page.items.length);
    return page.items.map((item) => item.id).sort();
  }

  async function countedItems(headers: Record<string, string>, database: DatabaseRow): Promise<number | undefined> {
    const answer = await call(headers, "POST", "/api/items/count", { items: [{ databaseId: database.id }] });
    expect(answer.status).toBe(200);
    return countBody.parse(answer.body).counts[0]?.count;
  }

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    cp = createChokePoint(runtimePool);
    await resetDatabase(adminPool);
    await inTenantZero(() => seedSystem(runtimePool, createViewTypeRegistry()));
    const email = `${randomUUID()}@example.com`;
    await createUser(adminPool, {
      tenantId: getTenantZeroId(),
      email,
      passwordHash: await hashPassword(PASSWORD),
    });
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
    const books = databaseOf("books");
    const recipes = databaseOf("recipes");
    projects = databaseOf("projects");
    files = databaseOf("files");

    // The schema of Files is locked, so the admin pool unlocks it for the one relation the test adds.
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
      [files.id, recipes.id],
    ]);
    const filesRecipe = await inTenantZero(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "recipe",
        name: "Recipe",
        targetDatabaseId: recipes.id,
        cardinality: "many_to_many",
      }),
    );
    const filesProjects = await inTenantZero(() => cp.getPropertyByKey(files.id, "projects"));
    if (!filesProjects) throw new Error("Files has no projects relation");
    const bookProjectId = books.ownerProjectItemId;
    if (bookProjectId === null) throw new Error("Books has no owner project");

    const found = await inTenantZero(() => cp.findItem(bookProjectId));
    if (!found) throw new Error("The Books project is missing");
    booksProject = found;
    home = await inTenantZero(() => cp.createItem({ databaseId: projects.id, properties: { name: "Home" } }));
    const soup = await inTenantZero(() => cp.createItem({ databaseId: recipes.id, properties: { name: "Soup" } }));
    const newFile = (name: string) =>
      inTenantZero(() => cp.createItem({ databaseId: files.id, properties: { name, type: "pdf" } }));
    onlyRecipe = await newFile("Only recipe");
    recipeAndProject = await newFile("Recipe and project");
    noEdges = await newFile("No edges");
    const link = (relationPropertyId: string, caller: ItemRow, target: ItemRow) =>
      inTenantZero(() => cp.createRelation({ relationPropertyId, callerItemId: caller.id, targetItemId: target.id }));
    await link(filesRecipe.property.id, onlyRecipe, soup);
    await link(filesRecipe.property.id, recipeAndProject, soup);
    await link(filesProjects.id, recipeAndProject, home);

    // A visible Event whose project is the Books project, and the Company of that project: what `include=links,derived`
    // derives for the Event leads through the system project.
    const acme = await inTenantZero(() =>
      cp.createItem({ databaseId: databaseOf("companies").id, properties: { name: "Acme" } }),
    );
    const projectCompany = await inTenantZero(() => cp.getPropertyByKey(projects.id, "company"));
    const eventsProject = await inTenantZero(() => cp.getPropertyByKey(databaseOf("events").id, "project"));
    if (!projectCompany || !eventsProject) throw new Error("Projects or Events lack a relation property");
    booksEvent = await inTenantZero(() =>
      cp.createItem({ databaseId: databaseOf("events").id, properties: { name: "Books meeting", date: "2026-03-02" } }),
    );
    await link(projectCompany.id, booksProject, acme);
    await link(eventsProject.id, booksEvent, booksProject);
    // A Files item that stays visible with the Books project as its only project, which the link rule gives the
    // Company of that project: the Books project is the source of its `companies` link.
    onBooksProject = await newFile("On the Books project");
    await link(filesProjects.id, onBooksProject, booksProject);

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
    await setModules({ books: false, recipes: false });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  it("answers GET /api/items/<books project> as an item that does not exist and leaves it out of the project pickers, then serves it with books on", async () => {
    const reader = { headers: humanHeaders };
    const missing = randomUUID();

    const hidden = await call(reader.headers, "GET", `/api/items/${booksProject.id}`);
    const absent = await call(reader.headers, "GET", `/api/items/${missing}`);
    expect(hidden.status).toBe(404);
    expect(shapeOf(hidden, booksProject.id)).toBe(shapeOf(absent, missing));

    const shown = await queriedIds(reader.headers, projects);
    expect(shown).toContain(home.id);
    expect(shown).not.toContain(booksProject.id);
    expect(await countedItems(reader.headers, projects)).toBe(shown.length);

    await setModules({ books: true });
    expect((await call(reader.headers, "GET", `/api/items/${booksProject.id}`)).status).toBe(200);
    const open = await queriedIds(reader.headers, projects);
    expect(open).toContain(booksProject.id);
    expect(await countedItems(reader.headers, projects)).toBe(open.length);
  });

  it("hides the Files item that only links to a Recipe, keeps the others and agrees in its count, then shows it with recipes on", async () => {
    const reader = { headers: humanHeaders };

    const hidden = await call(reader.headers, "GET", `/api/items/${onlyRecipe.id}`);
    expect(hidden.status).toBe(404);
    expect(await queriedIds(reader.headers, files)).toEqual(
      [onBooksProject.id, recipeAndProject.id, noEdges.id].sort(),
    );
    expect(await countedItems(reader.headers, files)).toBe(3);
    const listed = await call(reader.headers, "GET", `/api/items/${recipeAndProject.id}/relations`);
    expect(
      relationsBody.parse(listed.body).relations.map((relation) => [relation.propertyKey, relation.targetItemId]),
    ).toEqual([["projects", home.id]]);

    await setModules({ recipes: true });
    expect((await call(reader.headers, "GET", `/api/items/${onlyRecipe.id}`)).status).toBe(200);
    expect(await queriedIds(reader.headers, files)).toEqual(
      [onlyRecipe.id, onBooksProject.id, recipeAndProject.id, noEdges.id].sort(),
    );
    expect(await countedItems(reader.headers, files)).toBe(4);
    const open = await call(reader.headers, "GET", `/api/items/${recipeAndProject.id}/relations`);
    expect(
      relationsBody
        .parse(open.body)
        .relations.map((relation) => relation.propertyKey)
        .sort(),
    ).toEqual(["projects", "recipe"]);
  });

  it("refuses a PATCH of a hidden satellite with 403 app_module_disabled and changes nothing, and serves it once the app module is on", async () => {
    const patch = (item: ItemRow, name: string) =>
      call(humanHeaders, "PATCH", `/api/items/${item.id}`, { properties: { name }, ifVersion: item.version });
    const nameOf = async (id: string) => (await inTenantZero(() => cp.findItem(id)))?.properties.name;

    for (const target of [onlyRecipe, booksProject]) {
      const refused = await patch(target, "Renamed");
      expect(refused.status).toBe(403);
      expect(errorBody.parse(refused.body).error.code).toBe("app_module_disabled");
    }
    expect(await nameOf(onlyRecipe.id)).toBe("Only recipe");

    expect((await patch(noEdges, "No edges, renamed")).status).toBe(200);
    expect((await patch(recipeAndProject, "Recipe and project, renamed")).status).toBe(200);

    await setModules({ recipes: true });
    expect((await patch(onlyRecipe, "Only recipe, renamed")).status).toBe(200);
    expect(await nameOf(onlyRecipe.id)).toBe("Only recipe, renamed");
  });

  it("leaves the system project out of the links and derived values of a visible item, and shows it with books on", async () => {
    const reads = [
      { name: "an Event of the Books project", item: () => booksEvent, include: "links,derived" },
      { name: "a Files item on the Books project", item: () => onBooksProject, include: "links" },
    ];
    const read = async (item: ItemRow, include: string) => {
      const answer = await call(humanHeaders, "GET", `/api/items/${item.id}?include=${include}`);
      expect(answer.status).toBe(200);
      return JSON.stringify(answer.body);
    };

    for (const { name, item, include } of reads) {
      expect(await read(item(), include), name).not.toContain(booksProject.id);
    }

    await setModules({ books: true });
    for (const { name, item, include } of reads) {
      expect(await read(item(), include), name).toContain(booksProject.id);
    }
  });
});
