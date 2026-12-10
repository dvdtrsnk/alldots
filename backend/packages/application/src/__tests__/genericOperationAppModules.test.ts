import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { createTenantZeroUser, getTestPool, inTenantZero, resetDatabase } from "@alldots/data/testSupport";
import {
  allowItemsForTurn,
  clearForRun,
  createAgentRun,
  createChokePoint,
  createPatchAppModulesRouteHandler,
  createViewTypeRegistry,
  getDatabaseByModuleId,
  seedSystem,
  withTransaction,
  type AppModuleKey,
  type ChokePoint,
  type CollectionMetadataResolver,
  type DatabaseRow,
  type ItemRow,
  type PropertyRow,
  type ViewRow,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor } from "@alldots/shared";
import { createGenericOperationGateway } from "../genericOperationGateway.js";

// What an agent run and an external `/mcp` client are told about a database of a disabled app module, through the
// generic operation gateway the AgentTool and MCP composition roots call. The switches are written by the production
// route, `PATCH /api/app-modules`; a new tenant starts with every app module off.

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

const ALL_CAPABILITIES = new Set(CAPABILITY_IDS);
const FORBIDDEN = { status: 403, code: "forbidden" };
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false };

let pool: Pool;
let chokePoint: ChokePoint;
let books: DatabaseRow;
let movies: DatabaseRow;
let projectsDatabase: DatabaseRow;
let userId: string;
let agent: AuthenticatedActor;
let agentRunId: string;
let dune: ItemRow;
let note: ItemRow;
let leaf: ItemRow;
let watchDatabase: DatabaseRow;
let watchRelation: PropertyRow;
let watchView: ViewRow;

const gateway = () => createGenericOperationGateway(pool, metadataResolver);

/** `/mcp` on the user's own token: no run credential, so no project, and the external-client marker. */
const external = (): AuthenticatedActor => ({ userId, externalClient: true });

/** The production write of the switches: `PATCH /api/app-modules`. */
async function setModules(modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> {
  const answer = await inTenantZero(() => createPatchAppModulesRouteHandler(pool)({ body: { modules } }));
  expect(answer.status).toBe(200);
}

async function newUserDatabase(name: string, parentItemId: string): Promise<DatabaseRow> {
  const database = await chokePoint.createInlineDatabase({ name, parentItemId });
  await chokePoint.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" });
  return database;
}

beforeAll(async () => {
  pool = getTestPool();
  chokePoint = createChokePoint(pool);
  await resetDatabase(pool);
  await inTenantZero(() => seedSystem(pool, createViewTypeRegistry()));
  userId = (await createTenantZeroUser(pool)).id;
  const databases = await inTenantZero(async () => ({
    books: await withTransaction(pool, (client) => getDatabaseByModuleId(client, "books")),
    movies: await withTransaction(pool, (client) => getDatabaseByModuleId(client, "movies")),
    projects: await withTransaction(pool, (client) => getDatabaseByModuleId(client, "projects")),
  }));
  if (!databases.books || !databases.movies || !databases.projects) throw new Error("System databases are missing");
  books = databases.books;
  movies = databases.movies;
  projectsDatabase = databases.projects;
  await inTenantZero(async () => {
    const projectItemId = (await chokePoint.createItem({ databaseId: projectsDatabase.id, properties: {} })).id;
    const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "app modules" });
    agentRunId = run.id;
    agent = { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
    // A page two levels below a book: the book, a note in a database nested under it, a leaf in a database under the note.
    dune = await chokePoint.createItem({ databaseId: books.id, properties: { name: "Dune" } });
    const noteDatabase = await newUserDatabase("Reading notes", dune.id);
    note = await chokePoint.createItem({ databaseId: noteDatabase.id, properties: { name: "Open note" } });
    const leafDatabase = await newUserDatabase("Note details", note.id);
    leaf = await chokePoint.createItem({ databaseId: leafDatabase.id, properties: { name: "Open leaf" } });
    // An open database with a relation property into Movies/TV and a view that filters on it.
    watchDatabase = await newUserDatabase("Watch notes", leaf.id);
    watchRelation = (
      await chokePoint.createRelationProperty({
        sourceDatabaseId: watchDatabase.id,
        key: "movie",
        name: "Movie",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
      })
    ).property;
    watchView = await chokePoint.createView({
      databaseId: watchDatabase.id,
      type: "table",
      name: "Without a movie",
      config: { filter: { type: "relation_is_empty", property: "movie" } },
    });
  });
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await pool?.end();
});

describe.each([
  { reader: "an agent run", actor: (): AuthenticatedActor => agent },
  { reader: "an external client", actor: external },
])("$reader", ({ actor }) => {
  it("is told of no closed database by database.list, and of each once its app module is on", async () => {
    await inTenantZero(async () => {
      const listed = async () =>
        (await gateway().invoke("database.list", actor(), ALL_CAPABILITIES, { limit: 200 })).items.map(
          (database) => database.id,
        );

      const closed = await listed();
      expect(closed).not.toContain(books.id);
      expect(closed).not.toContain(movies.id);
      expect(closed).toContain(projectsDatabase.id);

      await setModules({ books: true });
      const open = await listed();
      expect(open).toContain(books.id);
      expect(open).not.toContain(movies.id);
    });
  });

  it("is refused item.get, database.get, item.count and database.facets of a closed database, and served once its app module is on", async () => {
    await inTenantZero(async () => {
      const calls = {
        "item.get": () => gateway().invoke("item.get", actor(), ALL_CAPABILITIES, { itemId: dune.id }),
        "database.get": () => gateway().invoke("database.get", actor(), ALL_CAPABILITIES, { databaseId: books.id }),
        "item.count": () =>
          gateway().invoke("item.count", actor(), ALL_CAPABILITIES, {
            items: [{ databaseId: projectsDatabase.id }, { databaseId: books.id }],
          }),
        "database.facets": () =>
          gateway().invoke("database.facets", actor(), ALL_CAPABILITIES, {
            databaseId: books.id,
            facets: ["status"],
          }),
      };

      for (const [name, call] of Object.entries(calls)) {
        const refusal = await call().then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(refusal, name).toMatchObject(FORBIDDEN);
        expect(
          JSON.stringify({ message: String(refusal), details: Reflect.get(Object(refusal), "details") }),
          name,
        ).not.toContain("Dune");
      }

      await setModules({ books: true });
      for (const [name, call] of Object.entries(calls)) await expect(call(), name).resolves.toBeDefined();
    });
  });

  it("is told of no relation property into a closed database by property.list, property.get and property.getByKey, and is refused the properties of a closed database", async () => {
    await inTenantZero(async () => {
      const listed = async () =>
        (await gateway().invoke("property.list", actor(), ALL_CAPABILITIES, { databaseId: watchDatabase.id })).map(
          (property) => property.key,
        );
      const byId = () => gateway().invoke("property.get", actor(), ALL_CAPABILITIES, { propertyId: watchRelation.id });
      const byKey = () =>
        gateway().invoke("property.getByKey", actor(), ALL_CAPABILITIES, {
          databaseId: watchDatabase.id,
          key: "movie",
        });
      const ofBooks = () => gateway().invoke("property.list", actor(), ALL_CAPABILITIES, { databaseId: books.id });

      expect(await listed()).toEqual(["name"]);
      await expect(byId()).rejects.toMatchObject({ status: 404 });
      expect(await byKey()).toEqual([]);
      await expect(ofBooks()).rejects.toMatchObject(FORBIDDEN);

      await setModules({ books: true, movies: true });
      expect((await listed()).sort()).toEqual(["movie", "name"]);
      expect((await byId()).key).toBe("movie");
      expect((await byKey()).map((property) => property.id)).toEqual([watchRelation.id]);
      expect((await ofBooks()).length).toBeGreaterThan(0);
    });
  });

  it("is refused view.get of a stored view that filters on a relation into a closed database, and served it once its app module is on", async () => {
    await inTenantZero(async () => {
      const read = () => gateway().invoke("view.get", actor(), ALL_CAPABILITIES, { viewId: watchView.id });

      await expect(read()).rejects.toMatchObject(FORBIDDEN);

      await setModules({ movies: true });
      expect((await read()).id).toBe(watchView.id);
    });
  });

  it("is given a page trail without an ancestor in a closed database, not even as a hidden one, and with it once its app module is on", async () => {
    await inTenantZero(async () => {
      const breadcrumbsOf = async () => {
        const page = await gateway().invoke("page.get", actor(), ALL_CAPABILITIES, { itemId: leaf.id });
        if (!("breadcrumbs" in page)) throw new Error("Expected the summary format");
        return page.breadcrumbs;
      };
      const noteEntry = { itemId: note.id, title: "Open note", databaseKey: null };
      const leafEntry = { itemId: leaf.id, title: "Open leaf", databaseKey: null };

      expect(await breadcrumbsOf()).toEqual([noteEntry, leafEntry]);

      await setModules({ books: true });
      expect(await breadcrumbsOf()).toEqual([
        { itemId: dune.id, title: "Dune", databaseKey: "books" },
        noteEntry,
        leafEntry,
      ]);
    });
  });
});

describe("a per-turn read allowance of an agent run", () => {
  it("does not open item.get of a book while its app module is off", async () => {
    await inTenantZero(async () => {
      const read = () => gateway().invoke("item.get", agent, ALL_CAPABILITIES, { itemId: dune.id });
      await withTransaction(pool, (client) => allowItemsForTurn(client, agentRunId, [dune.id]));
      try {
        await expect(read()).rejects.toMatchObject(FORBIDDEN);

        await setModules({ books: true });
        expect((await read()).id).toBe(dune.id);
      } finally {
        await withTransaction(pool, (client) => clearForRun(client, agentRunId));
      }
    });
  });
});
