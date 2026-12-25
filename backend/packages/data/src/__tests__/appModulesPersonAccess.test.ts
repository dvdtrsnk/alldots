import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { z } from "zod";
import {
  assertReaderDatabaseAccess,
  listUnreadableDatabaseIds,
  PERSON_READER,
  type DatabaseReader,
} from "../agentGrants/agentDatabaseAccess.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import type { AppModulesPatch } from "../appModules/appModulesStore.js";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { SYSTEM_WRITER, type WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { PAGES_MODULE_ID } from "../docs/pagesDatabase.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import { generateSchemaProjection } from "../manifest/schemaProjection.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { recomputeRollupCell } from "../rollup/recompute.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import {
  createTaskRecurrenceClearRouteHandler,
  createTaskRecurrenceSetRouteHandler,
} from "../tasks/taskRecurrenceRoutes.js";
import { HEALTH_RECORDS_MODULE_ID, PEOPLE_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  allAppModules,
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// A disabled app module closes its databases to the signed-in person: a closed database and what is in it answer as
// something that does not exist, and nothing that points into it shows through. Every switch goes through the
// production path (`PATCH /api/app-modules`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const FORBIDDEN = { status: 403, code: "forbidden" };
const HIDDEN_ROLLUP = { value: null, hidden: true };
const ALL_OFF = allAppModules(false);
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
/** How long a change that must not wait is given; a lock that is not meant to exist would block it for good. */
const OPEN_WAIT_MS = 5_000;
const POLL_MS = 20;
const PERSON: DatabaseReader = PERSON_READER;
/** The writer identity of a REST session, which carries no reader of its own. */
const USER_WRITER: WriterIdentity = { writerKind: "user" };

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
let userId: string;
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

async function databaseNow(): Promise<Date> {
  const { rows } = await adminPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
  return rows[0]!.now;
}

async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function notFoundOf(call: () => Promise<unknown>): Promise<NotFoundError> {
  const outcome = await errorOf(call);
  if (!(outcome instanceof NotFoundError)) throw new Error("Expected a NotFoundError");
  return outcome;
}

async function refusalOf(call: () => Promise<unknown>): Promise<ForbiddenError> {
  const outcome = await errorOf(call);
  if (!(outcome instanceof ForbiddenError)) throw new Error("Expected a ForbiddenError");
  return outcome;
}

/** The refusal as text, so a refusal about one object compares with the answer about another that does not exist. */
function shapeOf(error: NotFoundError, id: string): string {
  return JSON.stringify({
    status: error.status,
    code: error.code,
    message: error.message,
    details: error.details,
  }).replaceAll(id, "<id>");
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
  userId = (await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" }))
    .id;
  await inTenant(() => seedSystem(dataPool, createViewTypeRegistry()));
  cp = createChokePoint(dataPool);
  books = await systemDatabase(BOOKS_MODULE_ID);
  movies = await systemDatabase(MOVIES_MODULE_ID);
  recipes = await systemDatabase(RECIPES_MODULE_ID);
  people = await systemDatabase(PEOPLE_MODULE_ID);
  tasks = await systemDatabase(TASKS_MODULE_ID);
  health = await systemDatabase(HEALTH_RECORDS_MODULE_ID);
  notes = await inTenant(() => cp.createDatabase({ name: "Notes" }));

  // The schemas of People and Movies/TV are locked and hold no relation from People into Movies/TV or a rollup over
  // one; the admin pool unlocks them so the properties below are created through the choke point.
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
  const cast = (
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
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
});

describe("a database of a disabled app module", () => {
  const notFoundItem = (itemId: string) => ({ resource: "item", itemId });
  const notFoundDatabase = (databaseId: string) => ({ resource: "database", databaseId });
  const calls: { name: string; call: () => Promise<unknown>; details: () => object }[] = [
    {
      name: "item.get by id",
      call: () => cp.findItem(dune.id, undefined, PERSON),
      details: () => notFoundItem(dune.id),
    },
    {
      name: "item.get by database and id",
      call: () => cp.getItem(books.id, dune.id, undefined, PERSON),
      details: () => notFoundItem(dune.id),
    },
    { name: "database.get", call: () => cp.getDatabase(books.id, PERSON), details: () => notFoundDatabase(books.id) },
    {
      name: "database.query",
      call: () => cp.queryDatabaseItems(books.id, {}, undefined, PERSON),
      details: () => notFoundDatabase(books.id),
    },
    {
      name: "item.list",
      call: () => cp.listItems(books.id, { reader: PERSON }),
      details: () => notFoundDatabase(books.id),
    },
    {
      name: "item.count",
      call: () => cp.countItemsBatch([{ databaseId: books.id }], { resolver: metadataResolver }, PERSON),
      details: () => notFoundDatabase(books.id),
    },
    {
      name: "item.count with an open database first",
      call: () =>
        cp.countItemsBatch(
          [{ databaseId: people.id }, { databaseId: books.id }],
          { resolver: metadataResolver },
          PERSON,
        ),
      details: () => notFoundDatabase(books.id),
    },
    {
      name: "database.facets",
      call: () => cp.getDatabaseFacets({ databaseId: books.id, facets: ["status"] }, undefined, PERSON),
      details: () => notFoundDatabase(books.id),
    },
    {
      name: "relation.list of an item",
      call: () => cp.listItemRelations(dune.id, undefined, PERSON),
      details: () => notFoundItem(dune.id),
    },
    {
      name: "item.related of an item",
      call: () => cp.listRelatedCollections(dune.id, metadataResolver, PERSON),
      details: () => notFoundItem(dune.id),
    },
  ];

  it.each(calls)(
    "answers $name as for something that does not exist, naming no item content, and answers it once the app module is on",
    async ({ call, details }) => {
      const refusal = await notFoundOf(() => inTenant(call));
      expect(refusal).toMatchObject({ status: 404, code: "not_found", details: details() });
      expect(JSON.stringify({ message: refusal.message, details: refusal.details })).not.toContain("Dune");

      await setModules({ books: true });
      await expect(inTenant(call)).resolves.toBeDefined();
    },
  );

  it.each(["read", "write"] as const)(
    "is refused %s access by the point check as a database that does not exist, and allowed it when the app module is on",
    async (access) => {
      const check = (databaseId: string) =>
        inTransaction((client) => assertReaderDatabaseAccess(client, PERSON, databaseId, access));

      const missing = randomUUID();
      const refusal = await notFoundOf(() => check(books.id));
      const absent = await notFoundOf(() => check(missing));

      expect(shapeOf(refusal, books.id)).toBe(shapeOf(absent, missing));

      await setModules({ books: true });
      await expect(check(books.id)).resolves.toBeUndefined();
    },
  );

  it("leaves a database of another app module and a database of no app module open", async () => {
    await setModules({ movies: true });

    await expect(inTenant(() => cp.findItem(heat.id, undefined, PERSON))).resolves.toMatchObject({ id: heat.id });
    await expect(inTenant(() => cp.findItem(alice.id, undefined, PERSON))).resolves.toMatchObject({ id: alice.id });
    await expect(inTenant(() => cp.findItem(dune.id, undefined, PERSON))).rejects.toBeInstanceOf(NotFoundError);
  });

  it("does not refuse a sensitive database, which sensitivity does not close to the person", async () => {
    const reads: (() => Promise<unknown>)[] = [
      () => cp.findItem(diagnosis.id, undefined, PERSON),
      () => cp.getDatabase(health.id, PERSON),
      () => cp.queryDatabaseItems(health.id, {}, undefined, PERSON),
      () => cp.countItemsBatch([{ databaseId: health.id }], { resolver: metadataResolver }, PERSON),
      () => cp.listItemRelations(diagnosis.id, undefined, PERSON),
    ];

    for (const read of reads) await expect(inTenant(read)).resolves.toBeDefined();
    expect(await inTransaction((client) => listUnreadableDatabaseIds(client, PERSON))).not.toContain(health.id);
    await expect(
      inTransaction((client) => assertReaderDatabaseAccess(client, PERSON, health.id, "write")),
    ).resolves.toBeUndefined();
  });
});

describe("the page of an item", () => {
  const docs = () => createDocStore(dataPool);

  const pageReads: { name: string; read: () => Promise<unknown> }[] = [
    { name: "its summary", read: () => docs().getPageSummary(dune.id, "en", undefined, PERSON) },
    { name: "its markdown", read: () => docs().readPageMarkdown(dune.id, PERSON) },
    { name: "a new page", read: () => docs().ensurePage(dune.id, PERSON) },
  ];

  it.each(pageReads)(
    "is refused $name for a closed database as for a missing item, and served once the app module is on",
    async ({ read }) => {
      const refusal = await notFoundOf(() => inTenant(read));
      expect(refusal).toMatchObject({ details: { resource: "item", itemId: dune.id } });

      await setModules({ books: true });
      await expect(inTenant(read)).resolves.toBeDefined();
    },
  );

  it("is refused the subpage of a page of a closed database, naming the page the person asked for, not its host", async () => {
    const created = await inTenant(() => docs().createSubpage({ parent: { itemId: dune.id }, title: "Notes" }, "user"));
    const subpage = created.pages[0];
    if (!subpage) throw new Error("Missing created subpage");

    const refusal = await notFoundOf(() => inTenant(() => docs().readPageMarkdown(subpage.pageItemId, PERSON)));

    expect(refusal).toMatchObject({ status: 404, details: { resource: "item", itemId: subpage.pageItemId } });
    await setModules({ books: true });
    await expect(inTenant(() => docs().readPageMarkdown(subpage.pageItemId, PERSON))).resolves.toBeDefined();
  });

  it("is served for an item of an open database", async () => {
    await expect(inTenant(() => docs().getPageSummary(alice.id, "en", undefined, PERSON))).resolves.toBeDefined();
  });

  // A duplicate and a rename name a subpage of the closed item; the others name the item that holds the page. The
  // refusal comes before the content of the page or the arguments of the call are looked at: a replace names an etag
  // that is not the page's, a conversion a block that is not in it, and a restore needs a page that has a document.
  const pageOperations: {
    name: string;
    onSubpage: boolean;
    prepare?: (itemId: string) => Promise<unknown>;
    run: (itemId: string) => Promise<unknown>;
  }[] = [
    {
      name: "its changes",
      onSubpage: false,
      run: (id) => docs().listPageChanges(id, { since: new Date(0), by: "ai_agent", limit: 100 }, PERSON),
    },
    { name: "a new page", onSubpage: false, run: (id) => docs().ensurePage(id, PERSON) },
    {
      name: "a new subpage",
      onSubpage: false,
      run: (id) => docs().createSubpage({ parent: { itemId: id }, title: "Child" }, "user", PERSON),
    },
    {
      name: "an inserted Markdown",
      onSubpage: false,
      run: (id) => docs().insertPageMarkdown(id, { placement: "end", markdown: "Text", origin: "user" }, PERSON),
    },
    {
      name: "a duplicate",
      onSubpage: true,
      run: (id) => docs().duplicatePage(id, { origin: "user", locale: "en" }, PERSON),
    },
    {
      name: "a rename",
      onSubpage: true,
      run: (id) => docs().renamePage({ pageItemId: id, title: "Renamed" }, "user", PERSON),
    },
    {
      name: "a replaced Markdown",
      onSubpage: false,
      run: (id) =>
        docs().replacePageMarkdown(
          id,
          { markdown: "Text", expectedEtag: "stale", origin: "user", writer: USER_WRITER },
          PERSON,
        ),
    },
    {
      name: "a converted block",
      onSubpage: false,
      run: (id) =>
        docs().convertPageToBlock(
          { parentItemId: id, blockId: randomUUID(), type: "text", confirmedPageCount: 1 },
          { origin: "user", writer: USER_WRITER },
          PERSON,
        ),
    },
    {
      name: "a restored version",
      onSubpage: false,
      prepare: (id) => docs().ensurePage(id),
      run: async (id) => docs().restoreVersion(id, await databaseNow(), PERSON),
    },
  ];

  it.each(pageOperations)(
    "answers $name of a page of a closed database exactly as for an item that does not exist",
    async ({ onSubpage, prepare, run }) => {
      const created = await inTenant(() =>
        docs().createSubpage({ parent: { itemId: dune.id }, title: "Notes" }, "user"),
      );
      const subpage = created.pages[0];
      if (!subpage) throw new Error("Missing created subpage");
      const closedId = onSubpage ? subpage.pageItemId : dune.id;
      const missing = randomUUID();
      await inTenant(async () => prepare?.(closedId));

      const closed = await notFoundOf(() => inTenant(() => run(closedId)));
      const absent = await notFoundOf(() => inTenant(() => run(missing)));

      expect(closed).toMatchObject({ status: 404, code: "not_found" });
      expect(shapeOf(closed, closedId)).toBe(shapeOf(absent, missing));
    },
  );

  it("serves a replace, a conversion and a restore of the page once its app module is on", async () => {
    await setModules({ books: true });
    await inTenant(() => docs().ensurePage(dune.id));
    const { etag } = await inTenant(() => docs().readPageMarkdown(dune.id, PERSON));

    await expect(
      inTenant(() =>
        docs().replacePageMarkdown(
          dune.id,
          { markdown: "Text", expectedEtag: etag, origin: "user", writer: USER_WRITER },
          PERSON,
        ),
      ),
    ).resolves.toMatchObject({ etag: expect.any(String) });
    await expect(
      inTenant(async () => docs().restoreVersion(dune.id, await databaseNow(), PERSON)),
    ).resolves.toMatchObject({ itemId: dune.id });
    // The block is not in the page, which is the conversion's own refusal and not a missing page.
    await expect(
      inTenant(() =>
        docs().convertPageToBlock(
          { parentItemId: dune.id, blockId: randomUUID(), type: "text", confirmedPageCount: 1 },
          { origin: "user", writer: USER_WRITER },
          PERSON,
        ),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("is served when the page has no reachable host, which belongs to no closed database", async () => {
    const created = await inTenant(() =>
      docs().createSubpage({ parent: { itemId: dune.id }, title: "Orphan" }, "user"),
    );
    const orphan = created.pages[0];
    if (!orphan) throw new Error("Missing created subpage");
    // The API never reparents a page; this stands in for a parent that is gone.
    await adminPool.query(
      `UPDATE items SET properties = jsonb_set(properties, '{parentItemId}', to_jsonb($2::text)) WHERE id = $1`,
      [orphan.pageItemId, randomUUID()],
    );

    await expect(inTenant(() => docs().readPageMarkdown(orphan.pageItemId, PERSON))).resolves.toBeDefined();
    await expect(
      inTenant(() => docs().readPageMarkdown(orphan.pageItemId, { externalClient: true })),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("the related collections of an open item", () => {
  it("lists no collection of a closed database, and lists it once its app module is on", async () => {
    const collections = async () =>
      ((await inTenant(() => cp.listRelatedCollections(alice.id, metadataResolver, PERSON))) ?? []).map(
        (collection) => collection.databaseId,
      );

    expect(await collections()).not.toContain(movies.id);

    await setModules({ movies: true });
    expect(await collections()).toContain(movies.id);
  });
});

describe("the list of databases, the schema and the Overview", () => {
  const listed = async () => (await inTenant(() => cp.listDatabases(PERSON))).map((database) => database.id);
  const projected = () =>
    inTransaction((client) => generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { person: true }));
  const overviewDatabases = async () =>
    (await inTenant(() => getOverviewSummary(dataPool, { ownerUserId: userId }))).collections.map(
      (collection) => collection.databaseId,
    );

  it("lists no closed database in database.list, and lists each one once its app module is on", async () => {
    const closed = await listed();
    for (const database of [books, movies, recipes]) expect(closed, database.key ?? "").not.toContain(database.id);
    expect(closed).toEqual(expect.arrayContaining([people.id, tasks.id, notes.id, health.id]));

    await setModules({ books: true });
    const open = await listed();
    expect(open).toContain(books.id);
    expect(open).not.toContain(movies.id);

    await setModules({ books: true, movies: true, recipes: true, transcripts: true });
    expect(await listed()).toEqual(expect.arrayContaining([books.id, movies.id, recipes.id]));
  });

  it("leaves a closed database and the relation properties into it out of the schema projection", async () => {
    const peopleKeys = async () =>
      (await projected()).databases.find((database) => database.databaseId === people.id)?.properties.map((p) => p.key);

    const closed = await projected();
    const closedIds = closed.databases.map((database) => database.databaseId);
    for (const database of [books, movies, recipes]) expect(closedIds, database.key ?? "").not.toContain(database.id);
    expect(closedIds).toEqual(expect.arrayContaining([people.id, tasks.id, health.id]));
    const closedPeople = await peopleKeys();
    expect(closedPeople).not.toContain("watched");
    expect(closedPeople).toEqual(expect.arrayContaining(["projects", "companies", "records", "watchedCount"]));
    expect(JSON.stringify(closed)).not.toContain(movies.id);

    await setModules({ movies: true });
    const open = await projected();
    expect(open.databases.map((database) => database.databaseId)).toContain(movies.id);
    expect(await peopleKeys()).toContain("watched");
  });

  it("leaves nothing out of the schema projection for no reader", async () => {
    const everything = await inTransaction((client) =>
      generateSchemaProjection(client, new ModuleRegistry(() => new Set()), {}),
    );

    expect(everything.databases.map((database) => database.databaseId)).toEqual(
      expect.arrayContaining([books.id, movies.id, recipes.id]),
    );
  });

  it("lists no closed database among the Overview collections, and lists it once its app module is on", async () => {
    const closed = await overviewDatabases();
    for (const database of [books, movies, recipes]) expect(closed, database.key ?? "").not.toContain(database.id);
    expect(closed).toEqual(expect.arrayContaining([people.id, tasks.id, health.id]));

    await setModules({ recipes: true });
    const open = await overviewDatabases();
    expect(open).toContain(recipes.id);
    expect(open).not.toContain(books.id);
  });
});

describe("relation targets in a disabled app module", () => {
  const expansion = { relations: true as const, resolver: metadataResolver };
  const reads: { name: string; read: () => Promise<Record<string, unknown>> }[] = [
    {
      name: "item.get",
      read: async () => relationsOf(await inTenant(() => cp.findItem(memo.id, expansion, PERSON))),
    },
    {
      name: "database.query",
      read: async () => {
        const page = await inTenant(() => cp.queryDatabaseItems(notes.id, {}, expansion, PERSON));
        return relationsOf(page.items.find((item) => item.id === memo.id) ?? null);
      },
    },
  ];

  it.each(reads)(
    "omits the relation into Movies/TV from $name, and shows a target in a sensitive database in full",
    async ({ read }) => {
      const closed = await read();
      expect(closed).not.toHaveProperty("movie");
      expect(closed.record).toEqual([expect.objectContaining({ id: diagnosis.id, title: "Private diagnosis" })]);
      expect(JSON.stringify(closed)).not.toContain(heat.id);

      await setModules({ movies: true });
      const open = await read();
      expect(open.movie).toEqual([expect.objectContaining({ id: heat.id, title: "Heat", databaseKey: "movies" })]);
      expect(open.record).toEqual([expect.objectContaining({ id: diagnosis.id, title: "Private diagnosis" })]);
    },
  );

  it("answers a request for the relation by name as for a property that does not exist, and a nested one the same", async () => {
    const byName = () =>
      inTenant(() => cp.findItem(alice.id, { relations: { watched: [] }, resolver: metadataResolver }, PERSON));
    const nested = () =>
      inTenant(() =>
        cp.findItem(aliceTask.id, { relations: { people: ["watched"] }, resolver: metadataResolver }, PERSON),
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

  it("lists no edge into Movies/TV in relation.list, and lists the edge into a sensitive database in full", async () => {
    const entries = async (relationPropertyId?: string) => {
      const listed = await inTenant(() => cp.listItemRelations(alice.id, relationPropertyId, PERSON));
      if (listed === null) throw new Error("Expected the relations of an existing item");
      return listed;
    };

    const closed = await entries();
    expect(closed.map((entry) => entry.propertyKey)).toEqual(["records", "tasks"]);
    expect(closed.find((entry) => entry.propertyKey === "records")).toEqual(
      expect.objectContaining({ propertyKey: "records", targetItemId: diagnosis.id, targetDatabaseId: health.id }),
    );
    expect(JSON.stringify(closed)).not.toContain(heat.id);
    expect(await entries(watched.id)).toEqual([]);

    await setModules({ movies: true });
    expect(await entries(watched.id)).toEqual([
      expect.objectContaining({ propertyKey: "watched", targetItemId: heat.id, targetDatabaseId: movies.id }),
    ]);
  });
});

describe("filters, sorts, groupings and rollups over a disabled app module", () => {
  const aggregations: { name: string; call: () => Promise<unknown> }[] = [
    {
      name: "a relation_contains filter",
      call: () => cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, PERSON),
    },
    {
      name: "a relation_is_empty filter nested in not",
      call: () =>
        cp.queryDatabaseItems(
          people.id,
          { filter: { type: "not", node: { type: "relation_is_empty", property: "watched" } } },
          undefined,
          PERSON,
        ),
    },
    {
      name: "a filter on a rollup over the relation",
      call: () =>
        cp.queryDatabaseItems(
          people.id,
          { filter: { type: "gt", property: watchedCount.key, value: 0 } },
          undefined,
          PERSON,
        ),
    },
    {
      name: "a sort by a rollup over the relation",
      call: () =>
        cp.queryDatabaseItems(
          people.id,
          { sort: [{ property: watchedCount.key, direction: "desc" }] },
          undefined,
          PERSON,
        ),
    },
    {
      name: "a view whose stored filter reaches the relation",
      call: async () => {
        const view = await cp.createView({
          databaseId: people.id,
          type: "table",
          name: "Watched Heat",
          config: { filter: relationContains("watched", heat.id) },
        });
        return cp.queryViewItems(view.id, {}, undefined, PERSON);
      },
    },
    {
      name: "item.count with a filter on the relation",
      call: () =>
        cp.countItemsBatch(
          [{ databaseId: people.id, filter: relationContains("watched", heat.id) }],
          { resolver: metadataResolver },
          PERSON,
        ),
    },
    {
      name: "item.count grouped by the relation",
      call: () =>
        cp.countItemsBatch([{ databaseId: people.id, groupBy: "watched" }], { resolver: metadataResolver }, PERSON),
    },
    {
      name: "database.facets over the relation",
      call: () => cp.getDatabaseFacets({ databaseId: people.id, facets: ["watched"] }, undefined, PERSON),
    },
    {
      name: "database.facets filtered on the relation",
      call: () =>
        cp.getDatabaseFacets(
          { databaseId: people.id, facets: ["projects"], filter: relationContains("watched", heat.id) },
          undefined,
          PERSON,
        ),
    },
  ];

  it.each(aggregations)(
    "refuses $name, naming no item content, and answers it once the app module is on",
    async ({ call }) => {
      const refusal = await refusalOf(() => inTenant(call));
      expect(refusal).toMatchObject(FORBIDDEN);
      const text = JSON.stringify({ message: refusal.message, details: refusal.details });
      for (const content of ["Heat", heat.id, "Alice", alice.id, movies.id]) expect(text).not.toContain(content);
      expect(refusal.details).not.toHaveProperty("databaseId");

      await setModules({ movies: true });
      await expect(inTenant(call)).resolves.toBeDefined();
    },
  );

  it("names the closed database in the refusal of an external client, which the person is not told", async () => {
    const refusal = await refusalOf(() =>
      inTenant(() =>
        cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, {
          externalClient: true,
        }),
      ),
    );

    expect(refusal.details).toMatchObject({ databaseId: movies.id });
  });

  it("finds the people who watched a movie once its app module is on", async () => {
    await setModules({ movies: true });

    const page = await inTenant(() =>
      cp.queryDatabaseItems(people.id, { filter: relationContains("watched", heat.id) }, undefined, PERSON),
    );

    expect(ids(page)).toEqual([alice.id]);
  });

  it("reads a rollup over the relation as hidden, whether or not it has a value, and as its value once the app module is on", async () => {
    const computed = async () => {
      const page = await inTenant(() => cp.queryDatabaseItems(people.id, {}, undefined, PERSON));
      return [alice.id, bob.id].map((id) => page.items.find((item) => item.id === id)?.computed[watchedCount.key]);
    };

    expect(await computed()).toEqual([HIDDEN_ROLLUP, HIDDEN_ROLLUP]);
    expect((await inTenant(() => cp.findItem(alice.id, undefined, PERSON)))?.computed[watchedCount.key]).toEqual(
      HIDDEN_ROLLUP,
    );

    await setModules({ movies: true });
    expect(await computed()).toEqual([1, 0]);
  });

  it("leaves a filter on a relation into an open database unchanged", async () => {
    const page = await inTenant(() =>
      cp.queryDatabaseItems(
        people.id,
        { filter: { type: "relation_is_empty", property: "projects" } },
        undefined,
        PERSON,
      ),
    );

    expect(ids(page)).toEqual(expect.arrayContaining([alice.id, bob.id]));
  });
});

describe("the response to a person's write", () => {
  const rollupOf = (item: ItemRow | null) => item?.computed[watchedCount.key];

  /** A Person who watched Heat, with the rollup computed, so a response has a value to show or to hide. */
  async function watcher(name: string): Promise<ItemRow> {
    const person = await inTenant(() => cp.createItem({ databaseId: people.id, properties: { name } }));
    await inTenant(() =>
      cp.createRelation({ relationPropertyId: watched.id, callerItemId: person.id, targetItemId: heat.id }),
    );
    await inTenant(() => recomputeRollupCell(dataPool, watchedCount.id, person.id));
    return person;
  }

  const writes: { name: string; run: (person: ItemRow) => Promise<ItemRow | null> }[] = [
    {
      name: "an update",
      run: (person) =>
        cp.updateItem(
          { databaseId: people.id, itemId: person.id, propertiesPatch: { name: "Renamed" } },
          undefined,
          userId,
          USER_WRITER,
        ),
    },
    { name: "a delete", run: (person) => cp.softDeleteItem(people.id, person.id, undefined, USER_WRITER) },
    {
      name: "a restore",
      run: async (person) => {
        await cp.softDeleteItem(people.id, person.id);
        return cp.restoreItem(people.id, person.id, undefined, USER_WRITER);
      },
    },
  ];

  it.each(writes)(
    "hides the rollup over a closed database in the response of $name, and carries its value once the app module is on",
    async ({ run }) => {
      const closed = await watcher("Closed");
      expect(rollupOf(await inTenant(() => run(closed)))).toEqual(HIDDEN_ROLLUP);

      await setModules({ movies: true });
      const open = await watcher("Open");
      expect(rollupOf(await inTenant(() => run(open)))).toBe(1);
    },
  );

  it("hides the rollup in the response of a create, and in the one of a create with relations", async () => {
    const create = () =>
      cp.createItem({ databaseId: people.id, properties: { name: "Created" } }, undefined, userId, USER_WRITER);
    const createWithRelations = () =>
      cp.createItemWithRelations(
        {
          databaseId: people.id,
          properties: { name: "Created with a record" },
          relations: [{ kind: "resolved", relationPropertyId: records.id, targetItemIds: [diagnosis.id] }],
        },
        undefined,
        userId,
        USER_WRITER,
      );

    expect(rollupOf(await inTenant(create))).toEqual(HIDDEN_ROLLUP);
    expect(rollupOf(await inTenant(createWithRelations))).toEqual(HIDDEN_ROLLUP);

    await setModules({ movies: true });
    expect(rollupOf(await inTenant(create))).not.toEqual(HIDDEN_ROLLUP);
    expect(rollupOf(await inTenant(createWithRelations))).not.toEqual(HIDDEN_ROLLUP);
  });

  it("hides the rollup in the current item of a version conflict, and carries its value once the app module is on", async () => {
    const person = await watcher("Contended");
    const conflicting = async (): Promise<ItemRow["computed"]> => {
      const error = await errorOf(() =>
        inTenant(() =>
          cp.updateItem(
            { databaseId: people.id, itemId: person.id, propertiesPatch: { name: "Late" }, ifVersion: randomUUID() },
            undefined,
            userId,
            USER_WRITER,
          ),
        ),
      );
      if (!(error instanceof ConflictError)) throw new Error("Expected a ConflictError");
      return z.object({ current: z.object({ computed: z.record(z.string(), z.unknown()) }) }).parse(error.details)
        .current.computed;
    };

    expect((await conflicting())[watchedCount.key]).toEqual(HIDDEN_ROLLUP);

    await setModules({ movies: true });
    expect((await conflicting())[watchedCount.key]).toBe(1);
  });

  it("does not hide the rollup from the system, whose write response nobody reads", async () => {
    const person = await watcher("Systemic");
    const updated = await inTenant(() =>
      cp.updateItem(
        { databaseId: people.id, itemId: person.id, propertiesPatch: { name: "Renamed" } },
        undefined,
        undefined,
        SYSTEM_WRITER,
      ),
    );

    expect(rollupOf(updated)).toBe(1);
  });
});

describe("the properties and views of a database of a disabled app module", () => {
  const keysOf = (properties: PropertyRow[]) => properties.map((property) => property.key);

  it("answers property.list and property.getByKey of a closed database as for a database that does not exist", async () => {
    const missing = randomUUID();
    const reads = {
      list: (databaseId: string) => cp.listProperties(databaseId, PERSON),
      byKey: (databaseId: string) => cp.findPropertiesByKey(databaseId, "name", undefined, PERSON),
    };

    for (const [name, read] of Object.entries(reads)) {
      const closed = await notFoundOf(() => inTenant(() => read(books.id)));
      const absent = await notFoundOf(() => inTenant(() => read(missing)));

      expect(closed, name).toMatchObject({ status: 404, code: "not_found" });
      expect(shapeOf(closed, books.id), name).toBe(shapeOf(absent, missing));
    }

    await setModules({ books: true });
    expect(keysOf(await inTenant(() => cp.listProperties(books.id, PERSON)))).toContain("name");
    expect(await inTenant(() => cp.findPropertiesByKey(books.id, "name", undefined, PERSON))).toHaveLength(1);
  });

  it("answers property.get of a property of a closed database as for a property that does not exist", async () => {
    const [property] = await inTenant(() => cp.listProperties(books.id));
    if (!property) throw new Error("Books has no property");

    const refusal = await notFoundOf(() => inTenant(() => cp.getProperty(property.id, PERSON)));

    expect(refusal).toMatchObject({
      status: 404,
      message: `Property ${property.id} not found`,
      details: { resource: "property", propertyId: property.id },
    });
    expect(await inTenant(() => cp.getProperty(randomUUID(), PERSON))).toBeNull();

    await setModules({ books: true });
    await expect(inTenant(() => cp.getProperty(property.id, PERSON))).resolves.toMatchObject({ id: property.id });
  });

  it("answers view.get of a view of a closed database as for a view that does not exist", async () => {
    const view = await inTenant(() => cp.createView({ databaseId: books.id, type: "table", name: "All books" }));

    const refusal = await notFoundOf(() => inTenant(() => cp.getView(view.id, PERSON)));

    expect(refusal).toMatchObject({
      status: 404,
      message: `View ${view.id} not found`,
      details: { resource: "view", viewId: view.id },
    });
    expect(await inTenant(() => cp.getView(randomUUID(), PERSON))).toBeNull();

    await setModules({ books: true });
    await expect(inTenant(() => cp.getView(view.id, PERSON))).resolves.toMatchObject({ id: view.id });
  });

  it("answers view.query of a view of a closed database as for a view that does not exist", async () => {
    const view = await inTenant(() => cp.createView({ databaseId: books.id, type: "table", name: "All books" }));
    const missing = randomUUID();

    const closed = await notFoundOf(() => inTenant(() => cp.queryViewItems(view.id, {}, undefined, PERSON)));
    const absent = await notFoundOf(() => inTenant(() => cp.queryViewItems(missing, {}, undefined, PERSON)));

    expect(closed).toMatchObject({ status: 404, code: "not_found" });
    expect(shapeOf(closed, view.id)).toBe(shapeOf(absent, missing));
    expect(JSON.stringify(closed)).not.toContain(books.id);

    await setModules({ books: true });
    await expect(inTenant(() => cp.queryViewItems(view.id, {}, undefined, PERSON))).resolves.toBeDefined();
  });

  it.each([
    { reader: "the person", value: PERSON },
    { reader: "an external client", value: { externalClient: true } satisfies DatabaseReader },
  ])(
    "leaves the relation property into a closed database out of what $reader lists, and lists it once the app module is on",
    async ({ value }) => {
      const listed = async () => keysOf(await inTenant(() => cp.listProperties(people.id, value)));
      const byKey = () => inTenant(() => cp.findPropertiesByKey(people.id, "watched", "relation", value));
      const byId = () => inTenant(() => cp.getProperty(watched.id, value));

      expect(await listed()).not.toContain("watched");
      expect(await listed()).toEqual(expect.arrayContaining(["name", "records", "watchedCount"]));
      expect(await byKey()).toEqual([]);
      expect(await byId()).toBeNull();

      await setModules({ movies: true });
      expect(await listed()).toContain("watched");
      expect(await byKey()).toEqual([expect.objectContaining({ id: watched.id })]);
      expect(await byId()).toMatchObject({ id: watched.id });
    },
  );

  it("leaves nothing out of what no reader lists", async () => {
    expect(keysOf(await inTenant(() => cp.listProperties(people.id)))).toContain("watched");
    expect(await inTenant(() => cp.getProperty(watched.id))).toMatchObject({ id: watched.id });
  });
});

describe("a curated view", () => {
  it("leaves the members in a disabled app module out of its page and count", async () => {
    const curated = await inTenant(() =>
      cp.createView({ type: "list", name: "Mixed", config: { membership: "manual" } }),
    );
    for (const item of [alice, dune]) {
      await inTenant(() => cp.addViewItem({ viewId: curated.id, itemId: item.id, actor: { type: "user" } }));
    }
    const read = () => inTenant(() => cp.queryViewItems(curated.id, { includeCount: true }, undefined, PERSON));

    const closed = await read();
    expect(ids(closed)).toEqual([alice.id]);
    expect(closed.totalCount).toBe(1);

    await setModules({ books: true });
    const open = await read();
    expect(ids(open).sort()).toEqual([alice.id, dune.id].sort());
    expect(open.totalCount).toBe(2);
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
): Promise<"finished" | "waiting" | "neither"> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold: (pid: number) => void = () => {};
  const held = new Promise<number>((resolve) => {
    hold = resolve;
  });
  const reading = inTenant(() =>
    withTransaction(dataPool, async (client) => {
      await read(client);
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
    }),
  );
  const pid = await Promise.race([held, reading]);
  if (typeof pid !== "number") throw new Error("The reading transaction ended before it could be held");
  const changing = change();
  const giveUp = { set: false };
  try {
    return await Promise.race([
      changing.then(() => "finished" as const),
      waitUntilBlockedBy(pid, patienceMs, giveUp).then((blocked) =>
        blocked ? ("waiting" as const) : ("neither" as const),
      ),
    ]);
  } finally {
    giveUp.set = true;
    release();
    await Promise.all([reading, changing]);
  }
}

describe("the switch rows a guarded read holds", () => {
  it("makes a PATCH disabling the app module wait for a transaction that passed the point check for a Book", async () => {
    await setModules({ books: true });

    const outcome = await changeDuringRead(
      (client) => assertReaderDatabaseAccess(client, PERSON, books.id, "read"),
      () => setModules({ books: false }),
      LOCK_PATIENCE_MS,
    );

    expect(outcome).toBe("waiting");
    await expect(inTenant(() => cp.findItem(dune.id, undefined, PERSON))).rejects.toBeInstanceOf(NotFoundError);
  });

  it.each([
    {
      name: "a transaction that read a database of no app module",
      read: (client: PoolClient) => assertReaderDatabaseAccess(client, PERSON, people.id, "read"),
    },
    {
      // The listings decide from the state they read; only the point check holds the switch.
      name: "a transaction that listed the databases the person may not read",
      read: (client: PoolClient) => listUnreadableDatabaseIds(client, PERSON),
    },
    {
      name: "a transaction that read the list of closed databases without a lock",
      read: (client: PoolClient) => listClosedAppModuleDatabaseIds(client, { lock: "" }),
    },
  ])("does not make a PATCH wait for $name", async ({ read }) => {
    await setModules({ books: true });

    expect(await changeDuringRead(read, () => setModules({ books: false }), OPEN_WAIT_MS)).toBe("finished");
  });
});

describe("the switches of two tenants", () => {
  it("opens the databases of the tenant that switched an app module on, and no other tenant's", async () => {
    const otherTenantId = await createTestTenant(adminPool);
    await runInTenant(otherTenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
    const otherBooks = await runInTenant(otherTenantId, () =>
      withTransaction(dataPool, (client) => getDatabaseByModuleId(client, BOOKS_MODULE_ID)),
    );
    if (!otherBooks) throw new Error("The other tenant has no Books database");
    const otherCp = createChokePoint(dataPool);
    const listedByOther = async () =>
      (await runInTenant(otherTenantId, () => otherCp.listDatabases(PERSON))).map((database) => database.id);
    await setModules({ books: true });

    expect(await listedByOther()).not.toContain(otherBooks.id);
    expect(await inTenant(() => cp.listDatabases(PERSON))).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: books.id })]),
    );

    const answer = await runInTenant(otherTenantId, () =>
      createPatchAppModulesRouteHandler(dataPool)({ body: { modules: { books: true } } }),
    );
    expect(answer.status).toBe(200);
    expect(await listedByOther()).toContain(otherBooks.id);
  });
});

describe("the item in the answer of a write of a relation, a repetition or a page title", () => {
  const answered = z.object({ computed: z.record(z.string(), z.unknown()) });
  /** The computed values the write answers: those of the current item of a conflict, else of the item written. */
  const answerOf = async (call: () => Promise<unknown>, isRefused: boolean): Promise<ItemRow["computed"]> => {
    if (!isRefused) return z.object({ item: answered }).parse(await inTenant(call)).item.computed;
    const error = await errorOf(() => inTenant(call));
    if (!(error instanceof ConflictError)) throw new Error("Expected a ConflictError");
    return z.object({ current: answered }).parse(error.details).current.computed;
  };
  const taskRequest = (id: string) => ({ params: { id }, identity: { user: { id: userId } } });
  const setRepetition = (ifVersion?: string) =>
    createTaskRecurrenceSetRouteHandler(dataPool)({
      ...taskRequest(aliceTask.id),
      body: { preset: "daily", date: "2026-05-04", ...(ifVersion === undefined ? {} : { ifVersion }) },
    });
  const endRepetition = (query: string) =>
    createTaskRecurrenceClearRouteHandler(dataPool)({
      ...taskRequest(aliceTask.id),
      body: undefined,
      req: { url: `/api/tasks/${aliceTask.id}/recurrence${query}` },
    });
  const onTask = (write: () => Promise<unknown>) => async () => ({
    databaseId: tasks.id,
    itemId: aliceTask.id,
    write,
  });
  const writes: {
    name: string;
    /** Whether the write expects another state of the item, so that the item comes in the conflict. */
    isRefused: boolean;
    /** The item to write to, the database it lies in and the write. */
    prepare: () => Promise<{ databaseId: string; itemId: string; write: () => Promise<unknown> }>;
  }[] = [
    {
      name: "a refused target of a relation",
      isRefused: true,
      prepare: async () => {
        const closest = await inTenant(() =>
          cp.createRelationProperty({
            sourceDatabaseId: notes.id,
            key: "closest",
            name: "Closest",
            targetDatabaseId: people.id,
            cardinality: "one_to_one",
          }),
        );
        const item = await inTenant(() => cp.createItem({ databaseId: notes.id, properties: { name: "Related" } }));
        const input = { relationPropertyId: closest.property.id, callerItemId: item.id };
        await inTenant(() => cp.setRelation({ ...input, targetItemId: alice.id }, USER_WRITER));
        return {
          databaseId: notes.id,
          itemId: item.id,
          write: () => cp.setRelation({ ...input, targetItemId: null, expectedTargetItemId: bob.id }, USER_WRITER),
        };
      },
    },
    { name: "a refused repetition", isRefused: true, prepare: onTask(() => setRepetition(randomUUID())) },
    {
      name: "a refused end of a repetition",
      isRefused: true,
      prepare: onTask(() => endRepetition(`?ifVersion=${randomUUID()}`)),
    },
    { name: "a repetition", isRefused: false, prepare: onTask(() => setRepetition()) },
    {
      name: "the end of a repetition",
      isRefused: false,
      prepare: async () => {
        await inTenant(() => setRepetition());
        return onTask(() => endRepetition(""))();
      },
    },
    {
      name: "a refused title of a page",
      isRefused: true,
      prepare: async () => {
        const docs = createDocStore(dataPool);
        const created = await inTenant(() =>
          docs.createSubpage({ parent: { itemId: memo.id }, title: "Subpage" }, "user"),
        );
        const pageItemId = created.pages[0]?.pageItemId ?? "";
        return {
          databaseId: (await systemDatabase(PAGES_MODULE_ID)).id,
          itemId: pageItemId,
          write: () => docs.renamePage({ pageItemId, title: "Late", ifVersion: randomUUID() }, "user", PERSON),
        };
      },
    },
  ];

  it.each(writes)(
    "hides a rollup over a closed database for $name, and carries its value once the app module is on",
    async ({ isRefused, prepare }) => {
      const { databaseId, itemId, write } = await prepare();
      const key = `films${randomUUID().slice(0, 8)}`;
      await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [databaseId]);
      const { property: films } = await inTenant(() =>
        cp.createRelationProperty({
          sourceDatabaseId: databaseId,
          key,
          name: "Films",
          targetDatabaseId: movies.id,
          cardinality: "many_to_many",
        }),
      );
      const count = await inTenant(() =>
        cp.createProperty({
          databaseId,
          key: `${key}Count`,
          name: "Film count",
          type: "rollup",
          config: { relationPropertyKey: key, aggregation: "count" },
        }),
      );
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: films.id, callerItemId: itemId, targetItemId: heat.id }),
      );
      await inTenant(() => recomputeRollupCell(dataPool, count.id, itemId));

      expect((await answerOf(write, isRefused))[count.key]).toEqual(HIDDEN_ROLLUP);

      await setModules({ movies: true });
      expect((await answerOf(write, isRefused))[count.key]).toBe(1);
    },
  );
});
