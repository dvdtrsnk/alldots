import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { assertReaderDatabaseAccess, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { allowItemsForTurn, clearForRun } from "../agentGrants/agentRunReadAllowancesStore.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";
import { appModuleClosedSql, listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, ValidationError } from "../errors.js";
import { generateSchemaProjection } from "../manifest/schemaProjection.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { HEALTH_RECORDS_MODULE_ID, PEOPLE_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setTestAppModules,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// A disabled app module closes its databases to an agent's project and to an external `/mcp` client. Every switch
// below goes through the production path (`PATCH /api/app-modules`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const FORBIDDEN = { status: 403, code: "forbidden" };
const HIDDEN_ROLLUP = { value: null, hidden: true };
const EXTERNAL: DatabaseReader = { externalClient: true };
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false };
/** How long a change that must wait for a lock is watched before the lock counts as held. */
const WAIT_MS = 300;
/** How long a change that must not wait is given; a lock that is not meant to exist would block it for good. */
const OPEN_WAIT_MS = 5_000;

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
const setModules = (modules: AppModulesPatch): Promise<void> => inTenant(() => setTestAppModules(dataPool, modules));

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

  // The schema of People is locked and holds no relation into Movies/TV or a rollup over one; the admin pool unlocks
  // it so the properties below are created through the choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [people.id]);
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
    { name: "every app module on", steps: [{ books: true, movies: true, recipes: true }], closed: [] },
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
      { name: "database.get", call: (reader) => inTenant(() => cp.getDatabase(books.id, reader)) },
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

describe("the switch row a guarded read holds", () => {
  /**
   * Runs `change` while a transaction that has done `read` is still open, and answers whether `change` finished
   * before `patienceMs` ran out. The transaction ends afterwards either way, so a failing test cannot leave it open.
   */
  async function changeDuringRead(
    read: (client: PoolClient) => Promise<unknown>,
    change: () => Promise<void>,
    patienceMs: number,
  ): Promise<"finished" | "waiting"> {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const reading = inTransaction(async (client) => {
      await read(client);
      taken();
      await gate;
    });
    await Promise.race([held, reading]);
    const changing = change();
    try {
      return await Promise.race([
        changing.then(() => "finished" as const),
        new Promise<"waiting">((resolve) => setTimeout(resolve, patienceMs, "waiting")),
      ]);
    } finally {
      release();
      await Promise.all([reading, changing]);
    }
  }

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

    const outcome = await changeDuringRead(read, () => setModules({ books: false }), WAIT_MS);

    expect(outcome).toBe("waiting");
    await expect(inTenant(() => cp.findItem(dune.id, undefined, agentProject))).rejects.toMatchObject(FORBIDDEN);
  });

  it.each([
    {
      name: "a transaction that read a database of no app module",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, agentProject, people.id, "read"),
      change: { books: false },
    },
    {
      name: "a transaction that read a database of another app module",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, agentProject, books.id, "read"),
      change: { movies: true },
    },
  ])("does not make a PATCH wait for $name", async ({ read, change }) => {
    await setModules({ books: true });

    expect(await changeDuringRead(read, () => setModules(change), OPEN_WAIT_MS)).toBe("finished");
  });
});
