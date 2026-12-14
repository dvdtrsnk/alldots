import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import {
  assertReaderDatabaseAccess,
  listUnreadableDatabaseIds,
  type DatabaseReader,
} from "../agentGrants/agentDatabaseAccess.js";
import { allowItemsForTurn, clearForRun } from "../agentGrants/agentRunReadAllowancesStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { APP_MODULES } from "../appModules/appModuleCatalog.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";
import { appModuleClosedSql, listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import { generateSchemaProjection } from "../manifest/schemaProjection.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { HEALTH_RECORDS_MODULE_ID, PEOPLE_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  allAppModules,
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// A disabled app module closes its databases to an agent's project and to an external `/mcp` client. Every switch
// below goes through the production path (`PATCH /api/app-modules`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const FORBIDDEN = { status: 403, code: "forbidden" };
const NOT_FOUND = { status: 404, code: "not_found" };
const HIDDEN_ROLLUP = { value: null, hidden: true };
const EXTERNAL: DatabaseReader = { externalClient: true };
const ALL_OFF = allAppModules(false);
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
/** How long a change that must not wait is given; a lock that is not meant to exist would block it for good. */
const OPEN_WAIT_MS = 5_000;
const POLL_MS = 20;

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

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let books: DatabaseRow;
let movies: DatabaseRow;
let recipes: DatabaseRow;
let people: DatabaseRow;
let tasks: DatabaseRow;
let health: DatabaseRow;
let notes: DatabaseRow;
let watched: PropertyRow;
let records: PropertyRow;
let cast: PropertyRow;
let watchedCount: PropertyRow;
let memo: ItemRow;
let alice: ItemRow;
let bob: ItemRow;
let dune: ItemRow;
let heat: ItemRow;
let diagnosis: ItemRow;
let aliceTask: ItemRow;
let agentProject: string;
let agentRunId: string;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTenant(() => withTransaction(dataPool, fn));
}

/** The production write of the switches: `PATCH /api/app-modules`. */
async function setModules(modules: AppModulesPatch): Promise<void> {
  const answer = await inTenant(() => createPatchAppModulesRouteHandler(dataPool)({ body: { modules } }));
  expect(answer.status).toBe(200);
}

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

/** The options the application layer passes next to the reader of `countItemsBatch` and `getDatabaseFacets`. */
function projectOption(reader: DatabaseReader): { agentProjectItemId?: string } {
  return typeof reader === "string" ? { agentProjectItemId: reader } : {};
}

async function refusalOf(call: () => Promise<unknown>): Promise<ForbiddenError> {
  const outcome = await call().then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof ForbiddenError)) throw new Error("Expected a ForbiddenError");
  return outcome;
}

/** The refusal as text, so a refusal about one database compares with a refusal about another. */
function refusalShape(refusal: ForbiddenError, databaseId: string): string {
  return JSON.stringify({
    status: refusal.status,
    code: refusal.code,
    message: refusal.message,
    details: refusal.details,
  }).replaceAll(databaseId, "<database>");
}

/** The not-found as text, so the answer about one database compares with the answer about another. */
function missingShape(answer: unknown, databaseId: string): string {
  if (!(answer instanceof NotFoundError)) throw new Error("Expected a NotFoundError");
  return JSON.stringify({
    status: answer.status,
    code: answer.code,
    message: answer.message,
    details: answer.details,
  }).replaceAll(databaseId, "<database>");
}

function expectNamesNoContent(refusal: ForbiddenError, contents: readonly string[]): void {
  const text = JSON.stringify({ message: refusal.message, details: refusal.details });
  for (const content of contents) expect(text).not.toContain(content);
}

const relationContains = (property: string, value: string) => ({ type: "relation_contains", property, value });

/** The `relations` an expanded read carries; a read without them is a failed test. */
function relationsOf(item: ItemRow | null): Record<string, unknown> {
  if (item === null || !("relations" in item) || typeof item.relations !== "object" || item.relations === null) {
    throw new Error("Expected an item with relations");
  }
  return Object.fromEntries(Object.entries(item.relations));
}

function ids(page: { items: ItemRow[] }): string[] {
  return page.items.map((item) => item.id);
}

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await inTenant(() => seedSystem(dataPool, createViewTypeRegistry()));
  cp = createChokePoint(dataPool);
  books = await systemDatabase(BOOKS_MODULE_ID);
  movies = await systemDatabase(MOVIES_MODULE_ID);
  recipes = await systemDatabase(RECIPES_MODULE_ID);
  people = await systemDatabase(PEOPLE_MODULE_ID);
  tasks = await systemDatabase(TASKS_MODULE_ID);
  health = await systemDatabase(HEALTH_RECORDS_MODULE_ID);
  notes = await inTenant(() => cp.createDatabase({ name: "Notes" }));

  // The schemas of People and Movies/TV are locked and hold no relation between them or a rollup over one; the admin
  // pool unlocks them so the properties below are created through the choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [people.id, movies.id],
  ]);
  watched = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: people.id,
        key: "watched",
        name: "Watched",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  records = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: people.id,
        key: "records",
        name: "Records",
        targetDatabaseId: health.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  // The other way round, from Movies/TV into People: a Person's related collections list Movies/TV through it.
  cast = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: movies.id,
        key: "cast",
        name: "Cast",
        targetDatabaseId: people.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  watchedCount = await inTenant(() =>
    cp.createProperty({
      databaseId: people.id,
      key: "watchedCount",
      name: "Watched count",
      type: "rollup",
      config: { relationPropertyKey: "watched", aggregation: "count" },
    }),
  );

  // People has more relation properties than one expansion may name or select (five), so a record that is read with
  // every relation is a Notes item with two.
  const memoMovie = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: notes.id,
        key: "movie",
        name: "Movie",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  const memoRecord = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: notes.id,
        key: "record",
        name: "Record",
        targetDatabaseId: health.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  alice = await inTenant(() => cp.createItem({ databaseId: people.id, properties: { name: "Alice" } }));
  bob = await inTenant(() => cp.createItem({ databaseId: people.id, properties: { name: "Bob" } }));
  dune = await inTenant(() => cp.createItem({ databaseId: books.id, properties: { name: "Dune" } }));
  heat = await inTenant(() => cp.createItem({ databaseId: movies.id, properties: { name: "Heat" } }));
  diagnosis = await inTenant(() => cp.createItem({ databaseId: health.id, properties: { name: "Private diagnosis" } }));
  aliceTask = await inTenant(() => cp.createItem({ databaseId: tasks.id, properties: {} }));
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id }),
  );
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: records.id, callerItemId: alice.id, targetItemId: diagnosis.id }),
  );
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: cast.id, callerItemId: heat.id, targetItemId: alice.id }),
  );
  await inTenant(() => cp.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" }));
  memo = await inTenant(() => cp.createItem({ databaseId: notes.id, properties: { name: "Memo" } }));
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: memoMovie.id, callerItemId: memo.id, targetItemId: heat.id }),
  );
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: memoRecord.id, callerItemId: memo.id, targetItemId: diagnosis.id }),
  );
  const tasksPeople = (await inTenant(() => cp.listProperties(tasks.id))).find((property) => property.key === "people");
  if (!tasksPeople) throw new Error("Tasks has no people relation");
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: tasksPeople.id, callerItemId: aliceTask.id, targetItemId: alice.id }),
  );
  await inTenant(() => recomputeRollupCell(dataPool, watchedCount.id, alice.id));
  await inTenant(() => recomputeRollupCell(dataPool, watchedCount.id, bob.id));

  agentProject = await inTenant(() => createTestProjectItem(dataPool));
  agentRunId = (
    await inTenant(() => createAgentRun(dataPool, { projectItemId: agentProject, triggeredBy: "user", task: "closed" }))
  ).id;
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
  await inTransaction((client) => clearForRun(client, agentRunId));
});

afterAll(async () => {
  await dataPool?.end();
});

describe("which databases are closed", () => {
  const closedKeys = async (): Promise<string[]> => {
    const closed = await inTransaction((client) => listClosedAppModuleDatabaseIds(client, { lock: "" }));
    const appModuleDatabases: [string, DatabaseRow][] = [
      ["books", books],
      ["movies", movies],
      ["recipes", recipes],
    ];
    return appModuleDatabases.flatMap(([key, database]) => (closed.has(database.id) ? [key] : []));
  };

  it.each([
    { name: "a new tenant", steps: [], closed: ["books", "movies", "recipes"] },
    { name: "books on", steps: [{ books: true }], closed: ["movies", "recipes"] },
    { name: "movies and recipes on", steps: [{ movies: true, recipes: true }], closed: ["books"] },
    { name: "every app module on", steps: [allAppModules(true)], closed: [] },
    {
      name: "every app module but finance on, which owns no database",
      steps: [{ books: true, movies: true, recipes: true, transcripts: true }],
      closed: [],
    },
    {
      name: "only finance on, which owns no database",
      steps: [{ finance: true }],
      closed: ["books", "movies", "recipes"],
    },
    {
      name: "books switched on and off again",
      steps: [{ books: true }, { books: false }],
      closed: ["books", "movies", "recipes"],
    },
  ])("lists the databases of the app modules that are off: $name", async ({ steps, closed }) => {
    for (const step of steps) await setModules(step);

    expect(await closedKeys()).toEqual(closed);
  });

  it("counts an app module whose row is missing as off", async () => {
    await setModules({ books: true });
    // The seed gives every app module a row; only the admin pool can build a tenant without one.
    await adminPool.query("DELETE FROM tenant_app_modules WHERE tenant_id = $1 AND module_key = 'books'", [tenantId]);

    expect(await closedKeys()).toContain("books");
  });

  it("never closes a database that belongs to no app module", async () => {
    const closed = await inTransaction((client) => listClosedAppModuleDatabaseIds(client, { lock: "" }));
    const ownedByNoAppModule = (
      await inTransaction((client) =>
        client.query<{ id: string }>(
          "SELECT id FROM databases WHERE owner_module_id IS NULL OR owner_module_id <> ALL($1::text[])",
          [APP_MODULES.flatMap(({ databaseModuleIds }) => databaseModuleIds)],
        ),
      )
    ).rows.map((row) => row.id);

    expect(ownedByNoAppModule).toEqual(expect.arrayContaining([people.id, tasks.id, health.id, notes.id]));
    for (const id of ownedByNoAppModule) expect(closed.has(id), id).toBe(false);
  });

  it("is a boolean expression a query can use for any database alias", async () => {
    const { rows } = await inTransaction((client) =>
      client.query<{ id: string }>(
        `SELECT db.id FROM databases db WHERE ${appModuleClosedSql("db", "")} AND db.id = ANY($1::uuid[])`,
        [[books.id, people.id]],
      ),
    );

    expect(rows.map((row) => row.id)).toEqual([books.id]);
  });
});

describe.each([
  { reader: "an agent's project", get: (): DatabaseReader => agentProject },
  { reader: "an external client", get: (): DatabaseReader => EXTERNAL },
])("$reader", ({ get }) => {
  describe("a database of a disabled app module", () => {
    const calls: { name: string; call: (reader: DatabaseReader) => Promise<unknown> }[] = [
      { name: "item.get by id", call: (reader) => inTenant(() => cp.findItem(dune.id, undefined, reader)) },
      {
        name: "item.get by database and id",
        call: (reader) => inTenant(() => cp.getItem(books.id, dune.id, undefined, reader)),
      },
      {
        name: "database.query",
        call: (reader) => inTenant(() => cp.queryDatabaseItems(books.id, {}, undefined, reader)),
      },
      { name: "item.list", call: (reader) => inTenant(() => cp.listItems(books.id, { reader })) },
      {
        name: "item.count",
        call: (reader) =>
          inTenant(() =>
            cp.countItemsBatch(
              [{ databaseId: books.id }],
              { resolver: metadataResolver, ...projectOption(reader) },
              reader,
            ),
          ),
      },
      {
        name: "item.count with an open database first",
        call: (reader) =>
          inTenant(() =>
            cp.countItemsBatch(
              [{ databaseId: people.id }, { databaseId: books.id }],
              { resolver: metadataResolver, ...projectOption(reader) },
              reader,
            ),
          ),
      },
      {
        name: "database.facets",
        call: (reader) =>
          inTenant(() =>
            cp.getDatabaseFacets({ databaseId: books.id, facets: ["status"] }, projectOption(reader), reader),
          ),
      },
      {
        name: "view.query of a view of the database",
        call: async (reader) => {
          const view = await inTenant(() => cp.createView({ databaseId: books.id, type: "table", name: "All books" }));
          return inTenant(() => cp.queryViewItems(view.id, {}, undefined, reader));
        },
      },
      {
        name: "relation.list of an item",
        call: (reader) => inTenant(() => cp.listItemRelations(dune.id, undefined, reader)),
      },
      {
        name: "item.related of an item",
        call: (reader) => inTenant(() => cp.listRelatedCollections(dune.id, metadataResolver, reader)),
      },
    ];

    it.each(calls)(
      "refuses $name, naming no item content, and answers it again once the app module is on",
      async ({ call }) => {
        const reader = get();

        const refusal = await refusalOf(() => call(reader));
        expect(refusal).toMatchObject(FORBIDDEN);
        expectNamesNoContent(refusal, ["Dune", dune.id]);

        await setModules({ books: true });
        await expect(call(reader)).resolves.toBeDefined();
      },
    );

    it("answers database.get of a closed database as for a database that does not exist, and answers it again once the app module is on", async () => {
      const reader = get();
      const unknownId = randomUUID();
      const answerOf = (databaseId: string) =>
        inTenant(() => cp.getDatabase(databaseId, reader)).then(
          () => undefined,
          (error: unknown) => error,
        );

      const closed = await answerOf(books.id);
      const unknown = await answerOf(unknownId);

      expect(closed).toMatchObject(NOT_FOUND);
      expect(missingShape(closed, books.id)).toBe(missingShape(unknown, unknownId));
      await setModules({ books: true });
      await expect(inTenant(() => cp.getDatabase(books.id, reader))).resolves.toMatchObject({ id: books.id });
    });

    it.each(["read", "write"] as const)(
      "is refused %s access by the point check, and allowed it when the app module is on",
      async (access) => {
        const reader = get();
        const check = () => inTransaction((client) => assertReaderDatabaseAccess(client, reader, books.id, access));

        await expect(check()).rejects.toMatchObject(FORBIDDEN);
        await setModules({ books: true });
        await expect(check()).resolves.toBeUndefined();
      },
    );

    it("is refused exactly as a sensitive database the reader may not read is refused", async () => {
      const reader = get();

      const closed = await refusalOf(() => inTenant(() => cp.findItem(dune.id, undefined, reader)));
      const sensitive = await refusalOf(() => inTenant(() => cp.findItem(diagnosis.id, undefined, reader)));

      expect(refusalShape(closed, books.id)).toBe(refusalShape(sensitive, health.id));
    });

    it("leaves a database of another app module and a database of no app module open", async () => {
      const reader = get();
      await setModules({ movies: true });

      await expect(inTenant(() => cp.findItem(heat.id, undefined, reader))).resolves.toMatchObject({ id: heat.id });
      await expect(inTenant(() => cp.findItem(alice.id, undefined, reader))).resolves.toMatchObject({ id: alice.id });
      await expect(inTenant(() => cp.findItem(dune.id, undefined, reader))).rejects.toMatchObject(FORBIDDEN);
    });
  });

  describe("the related collections of an open item", () => {
    it("lists no collection of a closed database, and lists it once its app module is on", async () => {
      const reader = get();
      const collections = async () =>
        ((await inTenant(() => cp.listRelatedCollections(alice.id, metadataResolver, reader))) ?? []).map(
          (collection) => collection.databaseId,
        );

      expect(await collections()).not.toContain(movies.id);

      await setModules({ movies: true });
      expect(await collections()).toContain(movies.id);
    });
  });

  describe("the list of databases and the schema", () => {
    it("lists no closed database in database.list, and lists each one once its app module is on", async () => {
      const reader = get();
      const listed = async () => (await inTenant(() => cp.listDatabases(reader))).map((database) => database.id);

      const closed = await listed();
      for (const database of [books, movies, recipes, health])
        expect(closed, database.key ?? "").not.toContain(database.id);
      expect(closed).toEqual(expect.arrayContaining([people.id, tasks.id, notes.id]));

      await setModules({ books: true });
      const open = await listed();
      expect(open).toContain(books.id);
      expect(open).not.toContain(movies.id);
    });

    it("leaves a closed database and the relation properties into it out of the schema projection", async () => {
      const reader = get();
      const projected = async () =>
        inTransaction((client) =>
          generateSchemaProjection(client, new ModuleRegistry(() => new Set()), {
            ...(typeof reader === "string" ? { agentProjectItemId: reader } : { externalClient: true as const }),
          }),
        );
      const peopleKeys = async () =>
        (await projected()).databases
          .find((database) => database.databaseId === people.id)
          ?.properties.map((p) => p.key);

      const closed = await projected();
      const closedIds = closed.databases.map((database) => database.databaseId);
      for (const database of [books, movies, recipes]) expect(closedIds, database.key ?? "").not.toContain(database.id);
      expect(closedIds).toEqual(expect.arrayContaining([people.id, tasks.id]));
      const closedPeople = await peopleKeys();
      expect(closedPeople).not.toContain("watched");
      expect(closedPeople).toEqual(expect.arrayContaining(["projects", "companies", "watchedCount"]));
      expect(JSON.stringify(closed)).not.toContain(movies.id);

      await setModules({ movies: true });
      const open = await projected();
      expect(open.databases.map((database) => database.databaseId)).toContain(movies.id);
      expect(await peopleKeys()).toContain("watched");
    });
  });

  describe("relation targets in a disabled app module", () => {
    const expansion = { relations: true as const, resolver: metadataResolver };
    const reads: { name: string; read: (reader: DatabaseReader) => Promise<Record<string, unknown>> }[] = [
      {
        name: "item.get",
        read: async (reader) => relationsOf(await inTenant(() => cp.findItem(memo.id, expansion, reader))),
      },
      {
        name: "database.query",
        read: async (reader) => {
          const page = await inTenant(() => cp.queryDatabaseItems(notes.id, {}, expansion, reader));
          return relationsOf(page.items.find((item) => item.id === memo.id) ?? null);
        },
      },
    ];

    it.each(reads)(
      "omits the relation into Movies/TV from $name, even as a hidden target, and keeps a sensitive target hidden",
      async ({ read }) => {
        const reader = get();

        const closed = await read(reader);
        expect(closed).not.toHaveProperty("movie");
        expect(closed.record).toEqual([{ id: diagnosis.id, hidden: true }]);
        expect(JSON.stringify(closed)).not.toContain(heat.id);

        await setModules({ movies: true });
        const open = await read(reader);
        expect(open.movie).toEqual([expect.objectContaining({ id: heat.id, title: "Heat", databaseKey: "movies" })]);
        expect(open.record).toEqual([{ id: diagnosis.id, hidden: true }]);
      },
    );

    it("answers a request for the relation by name as for a property that does not exist, and a nested one the same", async () => {
      const reader = get();
      const byName = () =>
        inTenant(() => cp.findItem(alice.id, { relations: { watched: [] }, resolver: metadataResolver }, reader));
      const nested = () =>
        inTenant(() =>
          cp.findItem(aliceTask.id, { relations: { people: ["watched"] }, resolver: metadataResolver }, reader),
        );

      await expect(byName()).rejects.toBeInstanceOf(ValidationError);
      await expect(nested()).rejects.toBeInstanceOf(ValidationError);

      await setModules({ movies: true });
      expect(relationsOf(await byName()).watched).toHaveLength(1);
      expect(relationsOf(await nested()).people).toEqual([
        expect.objectContaining({
          id: alice.id,
          properties: { watched: [expect.objectContaining({ id: heat.id, title: "Heat" })] },
        }),
      ]);
    });

    it("lists no edge into Movies/TV in relation.list, and still lists a hidden one into a sensitive database", async () => {
      const reader = get();
      const entries = async (relationPropertyId?: string) => {
        const listed = await inTenant(() => cp.listItemRelations(alice.id, relationPropertyId, reader));
        if (listed === null) throw new Error("Expected the relations of an existing item");
        return listed;
      };

      const closed = await entries();
      expect(closed.map((entry) => entry.propertyKey)).toEqual(["records", "tasks"]);
      expect(closed.find((entry) => entry.propertyKey === "records")).toEqual({
        relationPropertyId: records.id,
        propertyKey: "records",
        targetItemId: diagnosis.id,
        hidden: true,
      });
      expect(JSON.stringify(closed)).not.toContain(heat.id);
      expect(await entries(watched.id)).toEqual([]);

      await setModules({ movies: true });
      expect(await entries(watched.id)).toEqual([
        expect.objectContaining({ propertyKey: "watched", targetItemId: heat.id, targetDatabaseId: movies.id }),
      ]);
    });
  });

  describe("filters, sorts, groupings and rollups over a disabled app module", () => {
    const aggregations: { name: string; call: (reader: DatabaseReader) => Promise<unknown> }[] = [
      {
        name: "a relation_contains filter",
        call: (reader) =>
          inTenant(() =>
            cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, reader),
          ),
      },
      {
        name: "a relation_is_empty filter nested in not",
        call: (reader) =>
          inTenant(() =>
            cp.queryDatabaseItems(
              people.id,
              { filter: { type: "not", node: { type: "relation_is_empty", property: "watched" } } },
              undefined,
              reader,
            ),
          ),
      },
      {
        name: "a filter on a rollup over the relation",
        call: (reader) =>
          inTenant(() =>
            cp.queryDatabaseItems(
              people.id,
              { filter: { type: "gt", property: watchedCount.key, value: 0 } },
              undefined,
              reader,
            ),
          ),
      },
      {
        name: "a sort by a rollup over the relation",
        call: (reader) =>
          inTenant(() =>
            cp.queryDatabaseItems(
              people.id,
              { sort: [{ property: watchedCount.key, direction: "desc" }] },
              undefined,
              reader,
            ),
          ),
      },
      {
        name: "a view whose stored filter reaches the relation",
        call: async (reader) => {
          const view = await inTenant(() =>
            cp.createView({
              databaseId: people.id,
              type: "table",
              name: "Watched Heat",
              config: { filter: relationContains("watched", heat.id) },
            }),
          );
          return inTenant(() => cp.queryViewItems(view.id, {}, undefined, reader));
        },
      },
      {
        name: "item.count with a filter on the relation",
        call: (reader) =>
          inTenant(() =>
            cp.countItemsBatch(
              [{ databaseId: people.id, filter: relationContains("watched", heat.id) }],
              { resolver: metadataResolver, ...projectOption(reader) },
              reader,
            ),
          ),
      },
      {
        name: "item.count grouped by the relation",
        call: (reader) =>
          inTenant(() =>
            cp.countItemsBatch(
              [{ databaseId: people.id, groupBy: "watched" }],
              { resolver: metadataResolver, ...projectOption(reader) },
              reader,
            ),
          ),
      },
      {
        name: "database.facets over the relation",
        call: (reader) =>
          inTenant(() =>
            cp.getDatabaseFacets({ databaseId: people.id, facets: ["watched"] }, projectOption(reader), reader),
          ),
      },
      {
        name: "database.facets filtered on the relation",
        call: (reader) =>
          inTenant(() =>
            cp.getDatabaseFacets(
              { databaseId: people.id, facets: ["projects"], filter: relationContains("watched", heat.id) },
              projectOption(reader),
              reader,
            ),
          ),
      },
    ];

    it.each(aggregations)(
      "refuses $name, naming no item content, and answers it once the app module is on",
      async ({ call }) => {
        const reader = get();

        const refusal = await refusalOf(() => call(reader));
        expect(refusal).toMatchObject(FORBIDDEN);
        expectNamesNoContent(refusal, ["Heat", heat.id, "Alice", alice.id]);

        await setModules({ movies: true });
        await expect(call(reader)).resolves.toBeDefined();
      },
    );

    it("words the refusal for any reader, naming neither an agent's project nor an external client", async () => {
      const reader = get();

      const refusal = await refusalOf(() =>
        inTenant(() =>
          cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, reader),
        ),
      );

      expect(refusal.message).toContain("watched");
      expect(refusal.message).not.toMatch(/project|agent|external client/i);
    });

    it("finds the people who watched a movie once its app module is on", async () => {
      const reader = get();
      await setModules({ movies: true });

      const page = await inTenant(() =>
        cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, reader),
      );

      expect(ids(page)).toEqual([alice.id]);
    });

    it("reads a rollup over the relation as hidden, whether or not it has a value, and as its value once the app module is on", async () => {
      const reader = get();
      const computed = async () => {
        const page = await inTenant(() => cp.queryDatabaseItems(people.id, {}, undefined, reader));
        return [alice.id, bob.id].map((id) => page.items.find((item) => item.id === id)?.computed[watchedCount.key]);
      };

      expect(await computed()).toEqual([HIDDEN_ROLLUP, HIDDEN_ROLLUP]);
      expect((await inTenant(() => cp.findItem(alice.id, undefined, reader)))?.computed[watchedCount.key]).toEqual(
        HIDDEN_ROLLUP,
      );

      await setModules({ movies: true });
      expect(await computed()).toEqual([1, 0]);
    });

    it("leaves a filter on a relation into an open database unchanged", async () => {
      const reader = get();
      const page = await inTenant(() =>
        cp.queryDatabaseItems(
          people.id,
          { filter: { type: "relation_is_empty", property: "projects" } },
          undefined,
          reader,
        ),
      );

      expect(ids(page)).toEqual(expect.arrayContaining([alice.id, bob.id]));
    });
  });
});

describe("the property and view reads of an external client", () => {
  it("answers the properties of a closed database as for a database or property that does not exist, and answers them once the app module is on", async () => {
    const [property] = await inTenant(() => cp.listProperties(books.id));
    if (!property) throw new Error("Books has no property");
    const reads = [
      () => inTenant(() => cp.listProperties(books.id, EXTERNAL)),
      () => inTenant(() => cp.getProperty(property.id, EXTERNAL)),
      () => inTenant(() => cp.findPropertiesByKey(books.id, property.key, undefined, EXTERNAL)),
    ];

    for (const read of reads) await expect(read()).rejects.toMatchObject(NOT_FOUND);

    await setModules({ books: true });
    for (const read of reads) await expect(read()).resolves.toBeDefined();
  });

  it("answers the view of a closed database as for a view that does not exist, and answers it once the app module is on", async () => {
    const view = await inTenant(() => cp.createView({ databaseId: books.id, type: "table", name: "Shelf" }));

    await expect(inTenant(() => cp.getView(view.id, EXTERNAL))).rejects.toMatchObject(NOT_FOUND);

    await setModules({ books: true });
    await expect(inTenant(() => cp.getView(view.id, EXTERNAL))).resolves.toMatchObject({ id: view.id });
  });
});

describe("view.get of a stored view of an open database", () => {
  it.each([
    { reader: "an agent's project", get: (): DatabaseReader => agentProject },
    { reader: "an external client", get: (): DatabaseReader => EXTERNAL },
  ])(
    "returns a view whose filter names a property that no longer exists to $reader while every app module is off",
    async ({ get }) => {
      // A deleted property leaves the stored filter behind. Reading the definition must not compile it, or the client
      // could not read the view back to repair it.
      const nickname = await inTenant(() =>
        cp.createProperty({ databaseId: notes.id, key: "nickname", name: "Nickname", type: "text" }),
      );
      const stale = await inTenant(() =>
        cp.createView({
          databaseId: notes.id,
          type: "table",
          name: "By nickname",
          config: { filter: { type: "equals", property: "nickname", value: "x" } },
        }),
      );
      await inTenant(() => cp.deleteProperty(nickname.id));

      await expect(inTenant(() => cp.getView(stale.id, get()))).resolves.toMatchObject({ id: stale.id });
    },
  );
});

describe("a curated view", () => {
  it.each([
    { name: "an agent's project", get: (): DatabaseReader => agentProject },
    { name: "an external client", get: (): DatabaseReader => EXTERNAL },
  ])("leaves the members in a disabled app module out of its page and count for $name", async ({ get }) => {
    const reader = get();
    const curated = await inTenant(() =>
      cp.createView({ type: "list", name: "Mixed", config: { membership: "manual" } }),
    );
    for (const item of [alice, dune]) {
      await inTenant(() => cp.addViewItem({ viewId: curated.id, itemId: item.id, actor: { type: "user" } }));
    }
    const read = () => inTenant(() => cp.queryViewItems(curated.id, { includeCount: true }, undefined, reader));

    const closed = await read();
    expect(ids(closed)).toEqual([alice.id]);
    expect(closed.totalCount).toBe(1);

    await setModules({ books: true });
    const open = await read();
    expect(ids(open).sort()).toEqual([alice.id, dune.id].sort());
    expect(open.totalCount).toBe(2);
  });
});

describe("a per-turn read allowance", () => {
  const allow = (itemIds: string[]) => inTransaction((client) => allowItemsForTurn(client, agentRunId, itemIds));
  const read = (item: ItemRow) => inTenant(() => cp.findItem(item.id, undefined, agentProject, agentRunId));

  it("opens an item of a sensitive database the project may not read", async () => {
    await allow([diagnosis.id]);

    await expect(read(diagnosis)).resolves.toMatchObject({ id: diagnosis.id });
  });

  it("does not open an item of a disabled app module, and the item reads again once the app module is on", async () => {
    await allow([dune.id]);

    await expect(read(dune)).rejects.toMatchObject(FORBIDDEN);

    await setModules({ books: true });
    await expect(read(dune)).resolves.toMatchObject({ id: dune.id });
  });
});

/** Whether a backend is waiting for a lock that a transaction of the backend `blockerPid` holds. */
async function someoneWaitsFor(blockerPid: number): Promise<boolean> {
  const { rows } = await adminPool.query<{ waiting: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
    [blockerPid],
  );
  return rows[0]?.waiting === true;
}

/** Polls until a backend waits for a lock of `blockerPid`; `false` once `patienceMs` ran out or `giveUp` is set. */
async function waitUntilBlockedBy(blockerPid: number, patienceMs: number, giveUp: { set: boolean }): Promise<boolean> {
  const deadline = Date.now() + patienceMs;
  while (Date.now() < deadline && !giveUp.set) {
    if (await someoneWaitsFor(blockerPid)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

/** Whether the switch rows of `keys` can be locked at once: no transaction holds any of them. */
async function switchesAreFree(keys: readonly string[]): Promise<boolean> {
  const client = await adminPool.connect();
  try {
    await client.query("BEGIN");
    try {
      await client.query(
        "SELECT 1 FROM tenant_app_modules WHERE tenant_id = $1 AND module_key = ANY($2::text[]) FOR UPDATE NOWAIT",
        [tenantId, keys],
      );
      return true;
    } catch (error) {
      // 55P03: another transaction holds one of the rows. Anything else is a failure of the test.
      if (error instanceof Error && Reflect.get(error, "code") === "55P03") return false;
      throw error;
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    client.release();
  }
}

interface HeldRead {
  /** The Postgres backend of the open transaction. */
  pid: number;
  /** Lets the transaction run `afterRelease` and commit. */
  release: () => void;
  /** Settles when the transaction ended. */
  done: Promise<void>;
}

/**
 * Opens a transaction in `tenant`, does `read` and keeps the transaction open until `release()`, then does
 * `afterRelease` and commits.
 */
async function holdRead(
  read: (client: PoolClient) => Promise<unknown>,
  options: { afterRelease?: (client: PoolClient) => Promise<unknown>; tenant?: string } = {},
): Promise<HeldRead> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold: (pid: number) => void = () => {};
  const held = new Promise<number>((resolve) => {
    hold = resolve;
  });
  const done = runInTenant(options.tenant ?? tenantId, () =>
    withTransaction(dataPool, async (client) => {
      await read(client);
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
      await options.afterRelease?.(client);
    }),
  );
  const pid = await Promise.race([held, done]);
  if (typeof pid !== "number") throw new Error("The reading transaction ended before it could be held");
  return { pid, release, done };
}

/**
 * Runs `change` while a transaction that has done `read` is still open. Answers "waiting" once a backend waits for a
 * lock that transaction holds, "finished" when `change` completed first and "neither" when `patienceMs` ran out. The
 * transaction ends afterwards either way, so a failing test cannot leave it open. A change that is only slow is
 * not "waiting": the wait is seen in Postgres, not inferred from a delay.
 */
async function changeDuringRead(
  read: (client: PoolClient) => Promise<unknown>,
  change: () => Promise<void>,
  patienceMs: number,
  tenant?: string,
): Promise<"finished" | "waiting" | "neither"> {
  const held = await holdRead(read, { tenant });
  const changing = change();
  const giveUp = { set: false };
  try {
    return await Promise.race([
      changing.then(() => "finished" as const),
      waitUntilBlockedBy(held.pid, patienceMs, giveUp).then((blocked) =>
        blocked ? ("waiting" as const) : ("neither" as const),
      ),
    ]);
  } finally {
    giveUp.set = true;
    held.release();
    await Promise.all([held.done, changing]);
  }
}

describe("the switch rows a guarded read holds", () => {
  it.each([
    {
      name: "an agent's point check",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, agentProject, books.id, "read"),
    },
    {
      name: "an external client's point check",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, EXTERNAL, books.id, "read"),
    },
    {
      name: "the list of closed databases read with a lock",
      read: (client: PoolClient) => listClosedAppModuleDatabaseIds(client, { lock: " FOR SHARE" }),
    },
  ])("makes a PATCH disabling the app module wait for a transaction that passed $name", async ({ read }) => {
    await setModules({ books: true });

    const outcome = await changeDuringRead(read, () => setModules({ books: false }), LOCK_PATIENCE_MS);

    expect(outcome).toBe("waiting");
    await expect(inTenant(() => cp.findItem(dune.id, undefined, agentProject))).rejects.toMatchObject(FORBIDDEN);
  });

  it.each([
    {
      name: "a transaction that read a database of no app module",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, agentProject, people.id, "read"),
    },
    {
      // The listings and aggregation lists decide from the state they read; only the point check holds the switch.
      name: "a transaction that read the list of closed databases without a lock",
      read: (client: PoolClient) => listClosedAppModuleDatabaseIds(client, { lock: "" }),
    },
    {
      name: "a transaction that listed the databases the project may not read",
      read: (client: PoolClient) => listUnreadableDatabaseIds(client, agentProject),
    },
  ])("does not make a PATCH wait for $name", async ({ read }) => {
    await setModules({ books: true });

    expect(await changeDuringRead(read, () => setModules({ books: false }), OPEN_WAIT_MS)).toBe("finished");
  });

  it("makes a PATCH wait for a transaction that checked a database of another app module, which holds every switch", async () => {
    await setModules({ books: true });

    const outcome = await changeDuringRead(
      (client) => assertReaderDatabaseAccess(client, agentProject, books.id, "read"),
      () => setModules({ movies: true }),
      LOCK_PATIENCE_MS,
    );

    expect(outcome).toBe("waiting");
  });

  it("does not deadlock a PATCH naming two app modules with a transaction that checks their databases in the opposite order", async () => {
    await setModules({ books: true, movies: true });
    // The reader takes the databases in the order the PATCH takes its rows backwards: Movies/TV first, then Books.
    const held = await holdRead((client) => assertReaderDatabaseAccess(client, agentProject, movies.id, "read"), {
      afterRelease: (client) => assertReaderDatabaseAccess(client, agentProject, books.id, "read"),
    });
    const changing = setModules({ books: false, movies: false });
    try {
      expect(await waitUntilBlockedBy(held.pid, LOCK_PATIENCE_MS, { set: false })).toBe(true);
    } finally {
      held.release();
      // A deadlock makes Postgres abort one of the two, and that one rejects here.
      await Promise.all([held.done, changing]);
    }

    await expect(inTenant(() => cp.findItem(dune.id, undefined, agentProject))).rejects.toMatchObject(FORBIDDEN);
    await expect(inTenant(() => cp.findItem(heat.id, undefined, agentProject))).rejects.toMatchObject(FORBIDDEN);
  });

  it("locks the switches in key order when the list locks, so it holds no later switch while it waits for the first", async () => {
    const [firstKey, ...laterKeys] = APP_MODULES.map(({ key }) => key).sort();
    // The scan of `databases` follows the heap, not the keys. A write that changes nothing still stores a new row
    // version, behind the others, so a list that took each switch as its scan reached a database would take a later
    // switch before the first. Raw SQL: no operation rewrites a row without changing it.
    await adminPool.query("UPDATE databases SET name = name WHERE id = $1", [books.id]);
    // A PATCH naming several keys holds the first row before it asks for the next.
    const patch = await holdRead((client) =>
      client.query("SELECT 1 FROM tenant_app_modules WHERE module_key = $1 FOR UPDATE", [firstKey]),
    );
    const listing = inTransaction((client) => listClosedAppModuleDatabaseIds(client, { lock: " FOR SHARE" }));
    try {
      expect(await waitUntilBlockedBy(patch.pid, LOCK_PATIENCE_MS, { set: false })).toBe(true);
      expect(await switchesAreFree(laterKeys)).toBe(true);
    } finally {
      patch.release();
      await Promise.all([patch.done, listing]);
    }
  });
});

describe("the switches of two tenants", () => {
  let tenantB: string;
  let booksB: DatabaseRow;
  let projectB: string;

  const inTenantB = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantB, fn);
  const checkIn = (tenant: string, reader: DatabaseReader, databaseId: string) =>
    runInTenant(tenant, () =>
      withTransaction(dataPool, (client) => assertReaderDatabaseAccess(client, reader, databaseId, "read")),
    );
  async function setModulesB(modules: AppModulesPatch): Promise<void> {
    const answer = await inTenantB(() => createPatchAppModulesRouteHandler(dataPool)({ body: { modules } }));
    expect(answer.status).toBe(200);
  }

  beforeAll(async () => {
    tenantB = await createTestTenant(adminPool);
    await createUser(adminPool, { tenantId: tenantB, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
    await inTenantB(() => seedSystem(dataPool, createViewTypeRegistry()));
    const database = await inTenantB(() =>
      withTransaction(dataPool, (client) => getDatabaseByModuleId(client, BOOKS_MODULE_ID)),
    );
    if (!database) throw new Error("The books database of the second tenant is missing");
    booksB = database;
    projectB = await inTenantB(() => createTestProjectItem(dataPool));
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await setModulesB(ALL_OFF);
  });

  it("opens the databases of the tenant that switched an app module on, and no other tenant's", async () => {
    await setModulesB({ books: true });

    await expect(checkIn(tenantB, projectB, booksB.id)).resolves.toBeUndefined();
    await expect(checkIn(tenantB, EXTERNAL, booksB.id)).resolves.toBeUndefined();
    await expect(checkIn(tenantId, agentProject, books.id)).rejects.toMatchObject(FORBIDDEN);
    await expect(checkIn(tenantId, EXTERNAL, books.id)).rejects.toMatchObject(FORBIDDEN);

    await setModulesB(ALL_OFF);
    await setModules({ books: true });
    await expect(checkIn(tenantId, agentProject, books.id)).resolves.toBeUndefined();
    await expect(checkIn(tenantB, projectB, booksB.id)).rejects.toMatchObject(FORBIDDEN);
    await expect(checkIn(tenantB, EXTERNAL, booksB.id)).rejects.toMatchObject(FORBIDDEN);
  });

  it("lists the closed and the unreadable databases of each tenant by its own switches", async () => {
    await setModulesB({ books: true });

    const closed = (tenant: string) =>
      runInTenant(tenant, () =>
        withTransaction(dataPool, (client) => listClosedAppModuleDatabaseIds(client, { lock: "" })),
      );
    const unreadable = (tenant: string, reader: DatabaseReader) =>
      runInTenant(tenant, () => withTransaction(dataPool, (client) => listUnreadableDatabaseIds(client, reader)));

    const [closedA, closedB] = [await closed(tenantId), await closed(tenantB)];
    expect(closedA.has(books.id)).toBe(true);
    expect(closedB.has(booksB.id)).toBe(false);
    expect(closedB.size).toBe(closedA.size - 1);
    for (const database of [books, movies, recipes]) expect(closedB.has(database.id), database.key ?? "").toBe(false);

    expect((await unreadable(tenantId, agentProject)).has(books.id)).toBe(true);
    expect((await unreadable(tenantId, EXTERNAL)).has(books.id)).toBe(true);
    expect((await unreadable(tenantB, projectB)).has(booksB.id)).toBe(false);
    expect((await unreadable(tenantB, EXTERNAL)).has(booksB.id)).toBe(false);
  });

  it("reads each tenant's own switch for a pool that sees every tenant", async () => {
    await setModulesB({ books: true });

    // The superuser pool bypasses row-level security, so only the tenant correlation of the expression separates the
    // two rows of `books`.
    const { rows } = await adminPool.query<{ id: string; closed: boolean }>(
      `SELECT d.id, ${appModuleClosedSql("d", "")} AS closed FROM databases d WHERE d.id = ANY($1::uuid[])`,
      [[books.id, booksB.id]],
    );

    expect(Object.fromEntries(rows.map((row) => [row.id, row.closed]))).toEqual({
      [books.id]: true,
      [booksB.id]: false,
    });
  });

  it("makes a PATCH of one tenant neither wait for a transaction of the other nor change the other's switch", async () => {
    await setModulesB({ books: true });
    await setModules({ books: true });

    const outcome = await changeDuringRead(
      (client) => assertReaderDatabaseAccess(client, projectB, booksB.id, "read"),
      () => setModules({ books: false }),
      OPEN_WAIT_MS,
      tenantB,
    );

    expect(outcome).toBe("finished");
    await expect(checkIn(tenantB, projectB, booksB.id)).resolves.toBeUndefined();
    await expect(checkIn(tenantId, agentProject, books.id)).rejects.toMatchObject(FORBIDDEN);
  });
});
