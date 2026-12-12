import { randomUUID } from "node:crypto";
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
  NotFoundError,
  seedSystem,
  withTransaction,
  type AppModuleKey,
  type ChokePoint,
  type CollectionMetadataResolver,
  type DatabaseRow,
  type ItemRow,
  type ViewRow,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor } from "@alldots/shared";
import { createGenericOperationGateway } from "../genericOperationGateway.js";

// What an agent run, an external `/mcp` client and the signed-in person are told about a database of a disabled app
// module, through the generic operation gateway the AgentTool, MCP and REST composition roots call. The switches are written by the production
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
const NOT_FOUND = { status: 404, code: "not_found" };
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };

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
let booksView: ViewRow;

const gateway = () => createGenericOperationGateway(pool, metadataResolver);

/** `/mcp` on the user's own token: no run credential, so no project, and the external-client marker. */
const external = (): AuthenticatedActor => ({ userId, externalClient: true });

/** A REST session of the signed-in person, as `restActor` makes it. */
const person = (): AuthenticatedActor => ({ userId, restSession: true });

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
    booksView = await chokePoint.createView({ databaseId: books.id, type: "table", name: "Shelf" });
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

  it("is refused item.get, item.count and database.facets of a closed database, is told database.get finds no such database, and is served them once its app module is on", async () => {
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
        expect(refusal, name).toMatchObject(name === "database.get" ? NOT_FOUND : FORBIDDEN);
        expect(
          JSON.stringify({ message: String(refusal), details: Reflect.get(Object(refusal), "details") }),
          name,
        ).not.toContain("Dune");
      }

      await setModules({ books: true });
      for (const [name, call] of Object.entries(calls)) await expect(call(), name).resolves.toBeDefined();
    });
  });

  it("is refused page.get of the page of a closed database, in both formats, and served it once its app module is on", async () => {
    await inTenantZero(async () => {
      const calls = {
        summary: () => gateway().invoke("page.get", actor(), ALL_CAPABILITIES, { itemId: dune.id }),
        markdown: () =>
          gateway().invoke("page.get", actor(), ALL_CAPABILITIES, { itemId: dune.id, format: "markdown" }),
      };

      for (const [format, call] of Object.entries(calls)) await expect(call(), format).rejects.toMatchObject(FORBIDDEN);

      await setModules({ books: true });
      for (const [format, call] of Object.entries(calls)) await expect(call(), format).resolves.toBeDefined();
    });
  });

  it("is refused page.get of a page below an item of a closed database, and given its page trail with the ancestor once its app module is on", async () => {
    await inTenantZero(async () => {
      const pageOf = () => gateway().invoke("page.get", actor(), ALL_CAPABILITIES, { itemId: leaf.id });
      const noteEntry = { itemId: note.id, title: "Open note", databaseKey: null };
      const leafEntry = { itemId: leaf.id, title: "Open leaf", databaseKey: null };

      // The page hangs under an item of the closed database, so it is closed with it and no trail is given at all.
      const refusal = await pageOf().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refusal).toMatchObject(FORBIDDEN);
      expect(
        JSON.stringify({ message: String(refusal), details: Reflect.get(Object(refusal), "details") }),
      ).not.toContain("Dune");

      await setModules({ books: true });
      const page = await pageOf();
      if (!("breadcrumbs" in page)) throw new Error("Expected the summary format");
      expect(page.breadcrumbs).toEqual([
        { itemId: dune.id, title: "Dune", databaseKey: "books" },
        noteEntry,
        leafEntry,
      ]);
    });
  });
});

describe("the signed-in person", () => {
  /** What a call that must be refused as a missing item answers, with the id it named masked so two refusals compare. */
  async function refusalShapeOf(call: () => Promise<unknown>, id: string): Promise<string> {
    const error = await call().then(
      () => undefined,
      (rejection: unknown) => rejection,
    );
    if (!(error instanceof NotFoundError)) throw new Error("Expected a NotFoundError");
    return JSON.stringify({
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
    }).replaceAll(id, "<id>");
  }

  it("is told of no closed database by database.list, and of each once its app module is on", async () => {
    await inTenantZero(async () => {
      const listed = async () =>
        (await gateway().invoke("database.list", person(), ALL_CAPABILITIES, { limit: 200 })).items.map(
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

  it("is refused item.get, database.get, item.count and database.facets of a closed database as a missing object, and served once its app module is on", async () => {
    await inTenantZero(async () => {
      const calls = {
        "item.get": {
          call: () => gateway().invoke("item.get", person(), ALL_CAPABILITIES, { itemId: dune.id }),
          details: { resource: "item", itemId: dune.id },
        },
        "database.get": {
          call: () => gateway().invoke("database.get", person(), ALL_CAPABILITIES, { databaseId: books.id }),
          details: { resource: "database", databaseId: books.id },
        },
        "item.count": {
          call: () =>
            gateway().invoke("item.count", person(), ALL_CAPABILITIES, {
              items: [{ databaseId: projectsDatabase.id }, { databaseId: books.id }],
            }),
          details: { resource: "database", databaseId: books.id },
        },
        "database.facets": {
          call: () =>
            gateway().invoke("database.facets", person(), ALL_CAPABILITIES, {
              databaseId: books.id,
              facets: ["status"],
            }),
          details: { resource: "database", databaseId: books.id },
        },
      };

      for (const [name, { call, details }] of Object.entries(calls)) {
        const refusal = await call().then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(refusal, name).toMatchObject({ ...NOT_FOUND, details });
        expect(
          JSON.stringify({ message: String(refusal), details: Reflect.get(Object(refusal), "details") }),
          name,
        ).not.toContain("Dune");
      }

      await setModules({ books: true });
      for (const [name, { call }] of Object.entries(calls)) await expect(call(), name).resolves.toBeDefined();
    });
  });

  it("is refused property.list, property.get, property.getByKey, view.get and view.query of a closed database as a missing object, and served once its app module is on", async () => {
    await inTenantZero(async () => {
      const [property] = await chokePoint.listProperties(books.id);
      if (!property) throw new Error("Books has no property");
      const outcomeOf = (call: () => Promise<unknown>) =>
        call().then(
          () => ({ answered: true }),
          (error: unknown) => ({
            status: Reflect.get(Object(error), "status"),
            message: Reflect.get(Object(error), "message"),
            details: Reflect.get(Object(error), "details"),
          }),
        );
      /** The answer about a closed object with its id masked, so it compares with the answer about a missing one. */
      const maskedAnswer = async (call: () => Promise<unknown>, id: string): Promise<string> =>
        JSON.stringify(await outcomeOf(call)).replaceAll(id, "<id>");
      const calls = {
        "property.list": (databaseId: string) =>
          gateway().invoke("property.list", person(), ALL_CAPABILITIES, { databaseId }),
        "property.get": (propertyId: string) =>
          gateway().invoke("property.get", person(), ALL_CAPABILITIES, { propertyId }),
        "property.getByKey": (databaseId: string) =>
          gateway().invoke("property.getByKey", person(), ALL_CAPABILITIES, { databaseId, key: property.key }),
        "view.get": (viewId: string) => gateway().invoke("view.get", person(), ALL_CAPABILITIES, { viewId }),
        "view.query": (viewId: string) => gateway().invoke("view.query", person(), ALL_CAPABILITIES, { viewId }),
      };
      const closedId = {
        "property.list": books.id,
        "property.get": property.id,
        "property.getByKey": books.id,
        "view.get": booksView.id,
        "view.query": booksView.id,
      };

      for (const [name, call] of Object.entries(calls) as [keyof typeof calls, (id: string) => Promise<unknown>][]) {
        const missingId = randomUUID();
        const closed = await maskedAnswer(() => call(closedId[name]), closedId[name]);
        const absent = await maskedAnswer(() => call(missingId), missingId);

        expect(JSON.parse(closed), name).toMatchObject({ status: NOT_FOUND.status });
        expect(closed, name).toBe(absent);
      }

      await setModules({ books: true });
      for (const [name, call] of Object.entries(calls) as [keyof typeof calls, (id: string) => Promise<unknown>][]) {
        await expect(call(closedId[name]), name).resolves.toBeDefined();
      }
    });
  });

  it("is refused page.get of the page of a closed database, in both formats, as a missing item, and served it once its app module is on", async () => {
    await inTenantZero(async () => {
      const calls = {
        summary: () => gateway().invoke("page.get", person(), ALL_CAPABILITIES, { itemId: dune.id }),
        markdown: () =>
          gateway().invoke("page.get", person(), ALL_CAPABILITIES, { itemId: dune.id, format: "markdown" }),
      };

      for (const [format, call] of Object.entries(calls)) {
        await expect(call(), format).rejects.toMatchObject({
          ...NOT_FOUND,
          details: { resource: "item", itemId: dune.id },
        });
      }

      await setModules({ books: true });
      for (const [format, call] of Object.entries(calls)) await expect(call(), format).resolves.toBeDefined();
    });
  });

  it("is refused page.replace, page.convertToBlock and page.restoreVersion of the page of a closed database exactly as for a missing item", async () => {
    await inTenantZero(async () => {
      // A restore answers for a page that has a document, so the Book gets one while its app module is on.
      await setModules({ books: true });
      await gateway().invoke("page.ensure", person(), ALL_CAPABILITIES, { itemId: dune.id });
      await setModules({ books: false });

      const calls = {
        // The etag is not the page's: a page that is not refused first answers a conflict that carries its etag.
        "page.replace": (itemId: string) =>
          gateway().invoke("page.replace", person(), ALL_CAPABILITIES, {
            itemId,
            markdown: "Text",
            expectedEtag: "stale",
          }),
        "page.convertToBlock": (itemId: string) =>
          gateway().invoke("page.convertToBlock", person(), ALL_CAPABILITIES, {
            parentItemId: itemId,
            blockId: randomUUID(),
            type: "text",
            confirmedPageCount: 1,
          }),
        "page.restoreVersion": (itemId: string) =>
          gateway().invoke("page.restoreVersion", person(), ALL_CAPABILITIES, {
            itemId,
            at: new Date().toISOString(),
          }),
      };

      for (const [operation, call] of Object.entries(calls)) {
        const absent = randomUUID();
        expect(await refusalShapeOf(() => call(dune.id), dune.id), operation).toBe(
          await refusalShapeOf(() => call(absent), absent),
        );
      }

      await setModules({ books: true });
      await expect(calls["page.restoreVersion"](dune.id)).resolves.toMatchObject({ itemId: dune.id });
    });
  });

  it("is refused page.insert into the page of a closed database exactly as for a missing item, writes nothing, and inserts once its app module is on", async () => {
    await inTenantZero(async () => {
      const inserted = "Inserted while asking";
      const insert = (itemId: string) =>
        gateway().invoke("page.insert", person(), ALL_CAPABILITIES, { itemId, placement: "end", markdown: inserted });
      const textOf = async (): Promise<string> => {
        const page = await gateway().invoke("page.get", person(), ALL_CAPABILITIES, {
          itemId: dune.id,
          format: "markdown",
        });
        if (!("markdown" in page)) throw new Error("Expected the markdown format");
        return page.markdown;
      };
      const absent = randomUUID();

      expect(await refusalShapeOf(() => insert(dune.id), dune.id)).toBe(
        await refusalShapeOf(() => insert(absent), absent),
      );

      await setModules({ books: true });
      expect(await textOf()).not.toContain(inserted);
      await expect(insert(dune.id)).resolves.toBeDefined();
      expect(await textOf()).toContain(inserted);
    });
  });

  it("is refused page.get of a page below an item of a closed database, and given its page trail with the ancestor once its app module is on", async () => {
    await inTenantZero(async () => {
      const pageOf = () => gateway().invoke("page.get", person(), ALL_CAPABILITIES, { itemId: leaf.id });
      const noteEntry = { itemId: note.id, title: "Open note", databaseKey: null };
      const leafEntry = { itemId: leaf.id, title: "Open leaf", databaseKey: null };

      // The page hangs under an item of the closed database, so it is closed with it and no trail is given at all.
      await expect(pageOf()).rejects.toMatchObject(NOT_FOUND);

      await setModules({ books: true });
      const page = await pageOf();
      if (!("breadcrumbs" in page)) throw new Error("Expected the summary format");
      expect(page.breadcrumbs).toEqual([
        { itemId: dune.id, title: "Dune", databaseKey: "books" },
        noteEntry,
        leafEntry,
      ]);
    });
  });
});

describe("an external client", () => {
  it("is told property.list, property.get, property.getByKey and view.get find no such database, property or view of a closed database, and is served them once its app module is on", async () => {
    await inTenantZero(async () => {
      const [property] = await chokePoint.listProperties(books.id);
      if (!property) throw new Error("Books has no property");
      const calls = {
        "property.list": () =>
          gateway().invoke("property.list", external(), ALL_CAPABILITIES, { databaseId: books.id }),
        "property.get": () =>
          gateway().invoke("property.get", external(), ALL_CAPABILITIES, { propertyId: property.id }),
        "property.getByKey": () =>
          gateway().invoke("property.getByKey", external(), ALL_CAPABILITIES, {
            databaseId: books.id,
            key: property.key,
          }),
        "view.get": () => gateway().invoke("view.get", external(), ALL_CAPABILITIES, { viewId: booksView.id }),
      };

      for (const [name, call] of Object.entries(calls)) await expect(call(), name).rejects.toMatchObject(NOT_FOUND);

      await setModules({ books: true });
      for (const [name, call] of Object.entries(calls)) await expect(call(), name).resolves.toBeDefined();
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
