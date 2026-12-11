import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createPatchAppModulesRouteHandler } from "../appModules/appModulesRoutes.js";
import { setAppModules, type AppModulesPatch } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import {
  computeDestructiveResourceProjection,
  type DestructiveOperationCheck,
} from "../chokePoint/destructiveProjection.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { deleteRelationWithClient } from "../chokePoint/relationOps.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { INBOX_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { COMPANIES_MODULE_ID, FILES_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { searchItemGroups } from "../search/searchItemsQuery.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// Some items of open databases exist only for an app module: the system project that owns its database, and a Files or
// Inbox item whose live links all lead to its databases. While the app module is off they answer, for every reader, as
// items that do not exist, and a write the actor requests against one is refused with 403 `app_module_disabled`. The
// switches go through the production route (`PATCH /api/app-modules`), except where a test keeps the switch
// transaction open; a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false };
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;
const PAGE_LIMIT = 2;

/** The writers that ask for a write on someone's behalf: never the system writer. */
type RequestingWriter = WriterIdentity & { writerKind: "user" | "agent" };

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
let projects: DatabaseRow;
let files: DatabaseRow;
let inbox: DatabaseRow;
let companies: DatabaseRow;
let filesProjects: PropertyRow;
let filesRecipe: PropertyRow;
let filesBook: PropertyRow;
let inboxRecipe: PropertyRow;
let projectCompany: PropertyRow;
let agentProjectItemId: string;
let person: RequestingWriter;
let agentRun: RequestingWriter;
let externalClient: RequestingWriter;

let booksProject: ItemRow;
let moviesProject: ItemRow;
let recipesProject: ItemRow;
let home: ItemRow;
let garden: ItemRow;
let acme: ItemRow;
let soup: ItemRow;
let dune: ItemRow;
let file: Record<FileKey, ItemRow>;
let inboxOnlyRecipe: ItemRow;
let inboxCapturedWithRecipe: ItemRow;
let inboxPlain: ItemRow;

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

function ownerProject(database: DatabaseRow): string {
  if (database.ownerProjectItemId === null) throw new Error(`Database ${database.id} has no owner project`);
  return database.ownerProjectItemId;
}

async function itemById(itemId: string): Promise<ItemRow> {
  const item = await inTenant(() => cp.findItem(itemId));
  if (!item) throw new Error(`Item ${itemId} is missing`);
  return item;
}

async function propertyOf(database: DatabaseRow, key: string): Promise<PropertyRow> {
  const property = await inTenant(() => cp.getPropertyByKey(database.id, key));
  if (!property) throw new Error(`${database.id} has no ${key} property`);
  return property;
}

/** The fixtures are written as the system writer, which is never refused: that is also what these tests rely on. */
const newItem = (database: DatabaseRow, properties: Record<string, unknown>): Promise<ItemRow> =>
  inTenant(() => cp.createItem({ databaseId: database.id, properties }));

const link = (property: PropertyRow, caller: ItemRow, target: ItemRow) =>
  inTenant(() =>
    cp.createRelation({ relationPropertyId: property.id, callerItemId: caller.id, targetItemId: target.id }),
  );

function nameOf(item: ItemRow): string {
  const name = item.properties.name;
  if (typeof name !== "string") throw new Error(`Item ${item.id} has no name`);
  return name;
}

function textOf(item: ItemRow): string {
  const text = item.properties.text;
  if (typeof text !== "string") throw new Error(`Item ${item.id} has no text`);
  return text;
}

const idsOf = (items: readonly { id: string }[]): string[] => items.map((item) => item.id).sort();

async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function refusalOf(call: () => Promise<unknown>): Promise<ForbiddenError> {
  const outcome = await errorOf(call);
  if (!(outcome instanceof ForbiddenError)) throw new Error("Expected a ForbiddenError");
  return outcome;
}

async function notFoundOf(call: () => Promise<unknown>): Promise<NotFoundError> {
  const outcome = await errorOf(call);
  if (!(outcome instanceof NotFoundError)) throw new Error("Expected a NotFoundError");
  return outcome;
}

/** The refusal as text, so a refusal about one item compares with the answer about another that does not exist. */
function shapeOf(error: NotFoundError, id: string): string {
  return JSON.stringify({
    status: error.status,
    code: error.code,
    message: error.message,
    details: error.details,
  }).replaceAll(id, "<id>");
}

interface StoredItem {
  id: string;
  properties: unknown;
  deleted_at: Date | null;
  version: string;
}

interface StoredEdge {
  relation_definition_id: string;
  item_a: string;
  item_b: string;
}

/** Everything a refused write could change in the tenant: items and relation edges. */
async function snapshot(): Promise<{ items: StoredItem[]; edges: StoredEdge[] }> {
  const items = await adminPool.query<StoredItem>(
    "SELECT id, properties, deleted_at, version::text AS version FROM items WHERE tenant_id = $1 ORDER BY id",
    [tenantId],
  );
  const edges = await adminPool.query<StoredEdge>(
    "SELECT relation_definition_id, item_a, item_b FROM item_relations WHERE tenant_id = $1 ORDER BY relation_definition_id, item_a, item_b",
    [tenantId],
  );
  return { items: items.rows, edges: edges.rows };
}

interface ReaderCase {
  name: string;
  reader: () => DatabaseReader;
}

const READERS: ReaderCase[] = [
  { name: "the person", reader: () => PERSON_READER },
  { name: "an agent project", reader: () => agentProjectItemId },
  { name: "an external client", reader: () => ({ externalClient: true }) },
];

interface WriterCase {
  name: string;
  writer: () => RequestingWriter;
}

const WRITERS: WriterCase[] = [
  { name: "a person", writer: () => person },
  { name: "an agent run", writer: () => agentRun },
  { name: "an external client", writer: () => externalClient },
];

/** One page of items per call, followed through `nextCursor` until the last. */
async function walkPages(
  read: (cursor: string | undefined) => Promise<{ items: ItemRow[]; nextCursor: string | null }>,
): Promise<ItemRow[]> {
  const items: ItemRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const answer = await read(cursor);
    expect(answer.items.length).toBeLessThanOrEqual(PAGE_LIMIT);
    items.push(...answer.items);
    if (answer.nextCursor === null) return items;
    cursor = answer.nextCursor;
  }
  throw new Error("The pages did not end");
}

async function countOf(databaseId: string, reader: DatabaseReader | undefined): Promise<number> {
  const [entry] = await inTenant(() => cp.countItemsBatch([{ databaseId }], { resolver: metadataResolver }, reader));
  if (!entry) throw new Error("The count has no entry");
  return entry.count;
}

/**
 * What a reader is shown of a database in every listing that filters items: the plain list, its cursor pages, the
 * query with its total, the count and a filtered view. They agree with each other, and the list is returned.
 */
const everythingViews = new Map<string, string>();

/** A filtered view over the whole database, made once. */
async function everythingViewOf(database: DatabaseRow): Promise<string> {
  const known = everythingViews.get(database.id);
  if (known) return known;
  const view = await inTenant(() =>
    cp.createView({ databaseId: database.id, type: "table", name: "Everything", config: {} }),
  );
  everythingViews.set(database.id, view.id);
  return view.id;
}

async function visibleItems(database: DatabaseRow, reader: DatabaseReader | undefined): Promise<ItemRow[]> {
  const listed = (await inTenant(() => cp.listItems(database.id, { limit: 100, ...(reader ? { reader } : {}) }))).items;
  const paged = await walkPages((cursor) =>
    inTenant(() => cp.listItems(database.id, { limit: PAGE_LIMIT, cursor, ...(reader ? { reader } : {}) })),
  );
  const queried = await walkPages((cursor) =>
    inTenant(() => cp.queryDatabaseItems(database.id, { limit: PAGE_LIMIT, cursor }, undefined, reader)),
  );
  const total = (await inTenant(() => cp.queryDatabaseItems(database.id, { includeCount: true }, undefined, reader)))
    .totalCount;
  const viewId = await everythingViewOf(database);
  const viewed = await walkPages((cursor) =>
    inTenant(() => cp.queryViewItems(viewId, { limit: PAGE_LIMIT, cursor }, undefined, reader)),
  );
  const expected = idsOf(listed);
  expect(idsOf(paged)).toEqual(expected);
  expect(idsOf(queried)).toEqual(expected);
  expect(idsOf(viewed)).toEqual(expected);
  expect(total).toBe(listed.length);
  expect(await countOf(database.id, reader)).toBe(listed.length);
  return listed;
}

async function visibleFileNames(reader: DatabaseReader | undefined): Promise<string[]> {
  return (await visibleItems(files, reader)).map(nameOf).sort();
}

type FileKey =
  | "onlyRecipe"
  | "recipeAndProject"
  | "noEdges"
  | "onlyBook"
  | "bookAndRecipe"
  | "recipeAndTrashedProject"
  | "trashedRecipeOnly"
  | "onBooksProject";

const FILE_NAMES: Record<FileKey, string> = {
  onlyRecipe: "Only recipe",
  recipeAndProject: "Recipe and project",
  noEdges: "No edges",
  onlyBook: "Only book",
  bookAndRecipe: "Book and recipe",
  recipeAndTrashedProject: "Recipe and trashed project",
  trashedRecipeOnly: "Trashed recipe only",
  onBooksProject: "On Books project",
};

/** The hidden ones are typed `png`, so a facet over the type tells them from the visible ones. */
const HIDDEN_WHILE_OFF: readonly FileKey[] = ["onlyRecipe", "onlyBook", "bookAndRecipe", "recipeAndTrashedProject"];

const namesOfFiles = (...keys: FileKey[]): string[] => keys.map((key) => FILE_NAMES[key]).sort();

/** Every Files item the fixture has, as a reader without app module restrictions sees them. */
const ALL_FILES = namesOfFiles(
  "onlyRecipe",
  "recipeAndProject",
  "noEdges",
  "onlyBook",
  "bookAndRecipe",
  "recipeAndTrashedProject",
  "trashedRecipeOnly",
  "onBooksProject",
);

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
  projects = await systemDatabase(PROJECTS_MODULE_ID);
  files = await systemDatabase(FILES_MODULE_ID);
  inbox = await systemDatabase(INBOX_MODULE_ID);
  companies = await systemDatabase(COMPANIES_MODULE_ID);

  // The schemas of Files, Inbox, Books and Recipes are locked; the admin pool unlocks them so the relation properties
  // below are created through the choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [files.id, inbox.id, books.id, recipes.id],
  ]);
  const createRelationProperty = async (source: DatabaseRow, target: DatabaseRow, key: string) =>
    (
      await inTenant(() =>
        cp.createRelationProperty({
          sourceDatabaseId: source.id,
          key,
          name: key,
          targetDatabaseId: target.id,
          cardinality: "many_to_many",
        }),
      )
    ).property;
  filesRecipe = await createRelationProperty(files, recipes, "recipe");
  filesBook = await createRelationProperty(files, books, "book");
  inboxRecipe = await createRelationProperty(inbox, recipes, "recipe");
  filesProjects = await propertyOf(files, "projects");
  projectCompany = await propertyOf(projects, "company");

  booksProject = await itemById(ownerProject(books));
  moviesProject = await itemById(ownerProject(movies));
  recipesProject = await itemById(ownerProject(recipes));
  home = await newItem(projects, { name: "Home" });
  acme = await newItem(companies, { name: "Acme" });
  soup = await newItem(recipes, { name: "Soup" });
  dune = await newItem(books, { name: "Dune" });
  garden = await newItem(projects, { name: "Garden" });
  // A Files item linked to a Project is also linked to the Project's Company, so `home` has none.
  await link(projectCompany, booksProject, acme);
  await link(projectCompany, garden, acme);

  const oldProject = await newItem(projects, { name: "Old project" });
  const trashedRecipe = await newItem(recipes, { name: "Burnt stew" });
  const newFile = (key: FileKey) =>
    newItem(files, { name: FILE_NAMES[key], type: HIDDEN_WHILE_OFF.includes(key) ? "png" : "pdf" });
  file = {
    onlyRecipe: await newFile("onlyRecipe"),
    recipeAndProject: await newFile("recipeAndProject"),
    noEdges: await newFile("noEdges"),
    onlyBook: await newFile("onlyBook"),
    bookAndRecipe: await newFile("bookAndRecipe"),
    recipeAndTrashedProject: await newFile("recipeAndTrashedProject"),
    trashedRecipeOnly: await newFile("trashedRecipeOnly"),
    onBooksProject: await newFile("onBooksProject"),
  };
  await link(filesRecipe, file.onlyRecipe, soup);
  await link(filesRecipe, file.recipeAndProject, soup);
  await link(filesProjects, file.recipeAndProject, home);
  await link(filesBook, file.onlyBook, dune);
  await link(filesBook, file.bookAndRecipe, dune);
  await link(filesRecipe, file.bookAndRecipe, soup);
  await link(filesRecipe, file.recipeAndTrashedProject, soup);
  await link(filesProjects, file.recipeAndTrashedProject, oldProject);
  await link(filesRecipe, file.trashedRecipeOnly, trashedRecipe);
  await link(filesProjects, file.onBooksProject, booksProject);
  await inTenant(() => cp.softDeleteItem(projects.id, oldProject.id));
  await inTenant(() => cp.softDeleteItem(recipes.id, trashedRecipe.id));

  // A captured Inbox item is linked to the Journal day of its date, an item of an open database, so it stays visible
  // whatever else it links to. The Inbox item that only links to a Recipe lost that link.
  const capture = (text: string) => newItem(inbox, { date: "2026-03-02", time: "09:30", text, captureChannel: "app" });
  inboxOnlyRecipe = await capture("Only recipe note");
  inboxCapturedWithRecipe = await capture("Captured recipe note");
  inboxPlain = await capture("Plain note");
  await link(inboxRecipe, inboxOnlyRecipe, soup);
  await link(inboxRecipe, inboxCapturedWithRecipe, soup);
  const journalDay = await propertyOf(inbox, "journalDay");
  const dayEdges = await inTenant(() => cp.listItemRelations(inboxOnlyRecipe.id, journalDay.id));
  const dayEdge = dayEdges?.length === 1 ? dayEdges[0] : undefined;
  if (!dayEdge || !("targetItemId" in dayEdge)) throw new Error("Expected one journalDay edge");
  const dayId = dayEdge.targetItemId;
  await inTransaction((client) =>
    deleteRelationWithClient(
      client,
      { relationPropertyId: journalDay.id, callerItemId: inboxOnlyRecipe.id, targetItemId: dayId },
      { ownerProcess: INBOX_MODULE_ID },
    ),
  );

  agentProjectItemId = await inTenant(() => createTestProjectItem(dataPool));
  const run = await inTenant(() =>
    createAgentRun(dataPool, { projectItemId: agentProjectItemId, triggeredBy: "user", task: "satellites" }),
  );
  person = { writerKind: "user" };
  agentRun = { writerKind: "agent", agentRunId: run.id, agentProjectItemId, onBehalfOfUserId: userId };
  externalClient = { writerKind: "agent", externalClient: true, onBehalfOfUserId: userId };
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
});

describe.each(READERS)("the system projects for $name", ({ reader: readerOf }) => {
  const projectIds = async () => idsOf(await visibleItems(projects, readerOf()));

  it("are absent from the Projects collection, its count and its pages while their app module is off", async () => {
    const shown = await projectIds();

    expect(shown).toContain(home.id);
    for (const hidden of [booksProject, moviesProject, recipesProject]) expect(shown).not.toContain(hidden.id);
  });

  it("show once their own app module is on, and no other", async () => {
    await setModules({ books: true });
    const shown = await projectIds();

    expect(shown).toContain(booksProject.id);
    expect(shown).not.toContain(moviesProject.id);
    expect(shown).not.toContain(recipesProject.id);

    await setModules({ books: false, recipes: true });
    const other = await projectIds();
    expect(other).toContain(recipesProject.id);
    expect(other).not.toContain(booksProject.id);
  });

  it("answer item.get as an item that does not exist, and answer it once the app module is on", async () => {
    const missing = randomUUID();
    const reads = [
      (id: string) => cp.findItem(id, undefined, readerOf()),
      (id: string) => cp.getItem(projects.id, id, undefined, readerOf()),
    ];

    for (const read of reads) {
      expect(await inTenant(() => read(booksProject.id))).toBeNull();
      expect(await inTenant(() => read(missing))).toBeNull();
    }
    await setModules({ books: true });
    for (const read of reads)
      expect(await inTenant(() => read(booksProject.id))).toMatchObject({ id: booksProject.id });
  });
});

describe("the system projects without a reader", () => {
  it("stay in every listing of the system, which no switch restricts", async () => {
    const shown = idsOf(await visibleItems(projects, undefined));

    expect(shown).toEqual(expect.arrayContaining([booksProject.id, moviesProject.id, recipesProject.id, home.id]));
    expect(await inTenant(() => cp.findItem(booksProject.id))).toMatchObject({ id: booksProject.id });
  });
});

/** The values of a facet that some item has; `null` stands for the items without one. */
const valuesOf = (facet: { values: { value: unknown }[] } | undefined) =>
  (facet?.values ?? []).map((value) => value.value).filter((value) => value !== null);

describe.each(READERS)("the Files items linked only to a disabled app module for $name", ({ reader: readerOf }) => {
  it("are hidden while the app module is off, and the other Files items stay", async () => {
    expect(await visibleFileNames(readerOf())).toEqual(
      namesOfFiles("recipeAndProject", "noEdges", "trashedRecipeOnly", "onBooksProject"),
    );
  });

  it("show again once their own app module is on", async () => {
    await setModules({ recipes: true });
    expect(await visibleFileNames(readerOf())).toEqual(
      namesOfFiles(
        "onlyRecipe",
        "recipeAndProject",
        "noEdges",
        "bookAndRecipe",
        "recipeAndTrashedProject",
        "trashedRecipeOnly",
        "onBooksProject",
      ),
    );

    await setModules({ books: true });
    expect(await visibleFileNames(readerOf())).toEqual(ALL_FILES);
  });

  it("answer item.get as items that do not exist, and answer it once the app module is on", async () => {
    const hidden = [file.onlyRecipe, file.onlyBook, file.bookAndRecipe, file.recipeAndTrashedProject];
    const visible = [file.recipeAndProject, file.noEdges, file.trashedRecipeOnly, file.onBooksProject];

    for (const item of hidden) {
      expect(await inTenant(() => cp.findItem(item.id, undefined, readerOf()))).toBeNull();
      expect(await inTenant(() => cp.getItem(files.id, item.id, undefined, readerOf()))).toBeNull();
    }
    for (const item of visible) {
      expect(await inTenant(() => cp.findItem(item.id, undefined, readerOf()))).toMatchObject({ id: item.id });
    }
    await setModules({ recipes: true, books: true });
    for (const item of hidden) {
      expect(await inTenant(() => cp.findItem(item.id, undefined, readerOf()))).toMatchObject({ id: item.id });
    }
  });

  it("are left out of the facets, and so are the targets of a relation, or of a path of two, that are hidden", async () => {
    const facets = () =>
      inTenant(() =>
        cp.getDatabaseFacets(
          { databaseId: files.id, facets: ["type", "projects", { path: ["projects", "company"] }] },
          undefined,
          readerOf(),
        ),
      );
    const [type, targets, companyPath] = await facets();

    expect(type).toMatchObject({ property: "type", all: 4 });
    expect(type?.values.filter((value) => value.count > 0)).toEqual([
      expect.objectContaining({ value: "pdf", count: 4 }),
    ]);
    expect(valuesOf(targets)).toEqual([home.id]);
    expect(valuesOf(companyPath)).toEqual([]);

    await setModules({ recipes: true, books: true });
    const [openType, openTargets, openCompanyPath] = await facets();
    expect(openType).toMatchObject({ all: 8 });
    expect(openType?.values.filter((value) => value.count > 0)).toEqual([
      expect.objectContaining({ value: "pdf", count: 4 }),
      expect.objectContaining({ value: "png", count: 4 }),
    ]);
    expect(valuesOf(openTargets).sort()).toEqual([booksProject.id, home.id].sort());
    expect(valuesOf(openCompanyPath)).toEqual([acme.id]);
  });

  it("leave the count of a grouping by a relation, and of a filter, to the visible items", async () => {
    const count = (entry: { filter?: unknown; groupBy?: string }) =>
      inTenant(() =>
        cp.countItemsBatch([{ databaseId: files.id, ...entry }], { resolver: metadataResolver }, readerOf()),
      );
    const png = { type: "equals", property: "type", value: "png" };

    expect((await count({ filter: png }))[0]?.count).toBe(0);
    const grouped = (await count({ groupBy: "projects" }))[0];
    expect(grouped?.count).toBe(4);
    expect(JSON.stringify(grouped?.groups)).not.toContain(booksProject.id);

    await setModules({ recipes: true, books: true });
    expect((await count({ filter: png }))[0]?.count).toBe(4);
  });
});

describe("the Files items for a reader that follows relations", () => {
  /** Files has more relation properties than one expansion may select, so the relations are named. */
  const expansionOf = (...keys: string[]) => ({
    relations: Object.fromEntries(keys.map((key) => [key, []])),
    resolver: metadataResolver,
  });
  const expansion = expansionOf("projects");

  function relationTargets(item: ItemRow | null, property: string): string[] {
    if (item === null || !("relations" in item) || typeof item.relations !== "object" || item.relations === null) {
      throw new Error("Expected an item with relations");
    }
    const entries = Object.entries(item.relations).find(([key]) => key === property)?.[1];
    if (!Array.isArray(entries)) return [];
    return entries.map((entry: unknown) =>
      typeof entry === "object" && entry !== null && "id" in entry && typeof entry.id === "string" ? entry.id : "?",
    );
  }

  async function listedTargets(itemId: string, reader: DatabaseReader, propertyKey?: string): Promise<string[]> {
    const entries = (await inTenant(() => cp.listItemRelations(itemId, undefined, reader))) ?? [];
    return entries.flatMap((entry) =>
      "targetItemId" in entry && (propertyKey === undefined || entry.propertyKey === propertyKey)
        ? [entry.targetItemId]
        : [],
    );
  }

  it.each(READERS)(
    "leaves out the relation to a Recipe of an item that is also linked to a Project, for $name",
    async ({ reader }) => {
      const expanded = (...keys: string[]) =>
        inTenant(() => cp.findItem(file.recipeAndProject.id, expansionOf(...keys), reader()));

      expect(await listedTargets(file.recipeAndProject.id, reader())).toEqual([home.id]);
      expect(relationTargets(await expanded("projects"), "projects")).toEqual([home.id]);
      expect(JSON.stringify(await expanded("projects"))).not.toContain(soup.id);

      await setModules({ recipes: true });
      expect((await listedTargets(file.recipeAndProject.id, reader())).sort()).toEqual([home.id, soup.id].sort());
      expect(relationTargets(await expanded("projects", "recipe"), "recipe")).toEqual([soup.id]);
    },
  );

  it.each(READERS)(
    "omits a target that is a system project of a disabled app module, from relation.list and the expansion, for $name",
    async ({ reader }) => {
      const listed = () => listedTargets(file.onBooksProject.id, reader(), "projects");
      const expanded = async () =>
        relationTargets(await inTenant(() => cp.findItem(file.onBooksProject.id, expansion, reader())), "projects");
      const queried = async () => {
        const page = await inTenant(() => cp.queryDatabaseItems(files.id, {}, expansion, reader()));
        return relationTargets(page.items.find((item) => item.id === file.onBooksProject.id) ?? null, "projects");
      };

      expect(await listed()).toEqual([]);
      expect(await expanded()).toEqual([]);
      expect(await queried()).toEqual([]);

      await setModules({ books: true });
      expect(await listed()).toEqual([booksProject.id]);
      expect(await expanded()).toEqual([booksProject.id]);
      expect(await queried()).toEqual([booksProject.id]);
    },
  );

  it.each(READERS)(
    "leaves a hidden system project out of the related collections and relation targets of a Company, for $name",
    async ({ reader }) => {
      const projectRow = async () =>
        (await inTenant(() => cp.listRelatedCollections(acme.id, metadataResolver, reader())))?.find(
          (row) => row.databaseId === projects.id,
        );
      const targets = () => listedTargets(acme.id, reader(), "projects");
      const expanded = async () =>
        relationTargets(await inTenant(() => cp.findItem(acme.id, expansion, reader())), "projects");

      expect((await projectRow())?.count).toBe(1);
      expect(await targets()).toEqual([garden.id]);
      expect(await expanded()).toEqual([garden.id]);

      await setModules({ books: true });
      expect((await projectRow())?.count).toBe(2);
      expect((await targets()).sort()).toEqual([booksProject.id, garden.id].sort());
      expect((await expanded()).sort()).toEqual([booksProject.id, garden.id].sort());
    },
  );

  it.each(READERS)(
    "answers item.related of a hidden item as of one that does not exist, for $name",
    async ({ reader }) => {
      expect(
        await inTenant(() => cp.listRelatedCollections(file.onlyRecipe.id, metadataResolver, reader())),
      ).toBeNull();
      expect(await inTenant(() => cp.listRelatedCollections(randomUUID(), metadataResolver, reader()))).toBeNull();
      expect(await inTenant(() => cp.listItemRelations(file.onlyRecipe.id, undefined, reader()))).toBeNull();

      await setModules({ recipes: true });
      expect(await inTenant(() => cp.listItemRelations(file.onlyRecipe.id, undefined, reader()))).not.toBeNull();
    },
  );
});

describe.each(READERS)("the Inbox items linked only to a disabled app module for $name", ({ reader: readerOf }) => {
  const visibleTexts = async () => (await visibleItems(inbox, readerOf())).map(textOf).sort();

  it("are hidden while the app module is off, unless they are also linked to the Journal day of their capture", async () => {
    expect(await visibleTexts()).toEqual(["Captured recipe note", "Plain note"]);

    await setModules({ recipes: true });
    expect(await visibleTexts()).toEqual(["Captured recipe note", "Only recipe note", "Plain note"]);
  });

  it("answer item.get as an item that does not exist, and answer it once the app module is on", async () => {
    expect(await inTenant(() => cp.findItem(inboxOnlyRecipe.id, undefined, readerOf()))).toBeNull();
    expect(await inTenant(() => cp.findItem(inboxCapturedWithRecipe.id, undefined, readerOf()))).not.toBeNull();
    expect(await inTenant(() => cp.findItem(inboxPlain.id, undefined, readerOf()))).not.toBeNull();

    await setModules({ recipes: true });
    expect(await inTenant(() => cp.findItem(inboxOnlyRecipe.id, undefined, readerOf()))).not.toBeNull();
  });
});

describe("the page of a hidden item", () => {
  const docs = () => createDocStore(dataPool);

  const pageOperations: { name: string; run: (itemId: string, reader: DatabaseReader) => Promise<unknown> }[] = [
    { name: "its summary", run: (id, reader) => docs().getPageSummary(id, "en", undefined, reader) },
    { name: "its markdown", run: (id, reader) => docs().readPageMarkdown(id, reader) },
    { name: "a new page", run: (id, reader) => docs().ensurePage(id, reader) },
  ];

  describe.each(READERS)("for $name", ({ reader }) => {
    it.each(pageOperations)(
      "is refused $name as the page of an item that does not exist, and served once the app module is on",
      async ({ run }) => {
        const refusal = await notFoundOf(() => inTenant(() => run(file.onlyRecipe.id, reader())));

        expect(refusal).toMatchObject({ status: 404, details: { resource: "item", itemId: file.onlyRecipe.id } });
        await expect(inTenant(() => run(file.recipeAndProject.id, reader()))).resolves.toBeDefined();

        await setModules({ recipes: true });
        await expect(inTenant(() => run(file.onlyRecipe.id, reader()))).resolves.toBeDefined();
      },
    );

    it("answers a new page of a hidden item exactly as for an item that does not exist", async () => {
      const missing = randomUUID();
      const refusal = await notFoundOf(() => inTenant(() => docs().ensurePage(file.onlyRecipe.id, reader())));
      const absent = await notFoundOf(() => inTenant(() => docs().ensurePage(missing, reader())));

      expect(shapeOf(refusal, file.onlyRecipe.id)).toBe(shapeOf(absent, missing));
    });
  });

  it("is not refused to the system", async () => {
    await expect(inTenant(() => docs().getPageSummary(file.onlyRecipe.id, "en"))).resolves.toBeDefined();
  });
});

describe("the global search", () => {
  it("lists a hidden Files item neither among its results nor in its total, and lists it once the app module is on", async () => {
    const hiddenFile = await newItem(files, { name: "Zanzibar recipe scan", type: "pdf" });
    const openFile = await newItem(files, { name: "Zanzibar loose scan", type: "pdf" });
    await link(filesRecipe, hiddenFile, soup);
    const search = async () => {
      const output = await inTenant(() =>
        searchItemGroups(dataPool, { q: "zanzibar", scope: ["file"], perGroupLimit: 10 }),
      );
      const group = output.groups.find((candidate) => candidate.type === "file");
      if (!group || !("items" in group)) throw new Error("Expected a file group");
      return { total: group.total, ids: group.items.map((item) => ("itemId" in item ? item.itemId : "?")).sort() };
    };

    expect(await search()).toEqual({ total: 1, ids: [openFile.id] });

    await setModules({ recipes: true });
    expect(await search()).toEqual({ total: 2, ids: [hiddenFile.id, openFile.id].sort() });
  });
});

describe("a curated view", () => {
  it.each(READERS)("leaves the hidden members out of its page and count for $name", async ({ reader }) => {
    const curated = await inTenant(() =>
      cp.createView({ type: "list", name: "Mixed members", config: { membership: "manual" } }),
    );
    for (const item of [home, booksProject, file.onlyRecipe, file.noEdges]) {
      await inTenant(() => cp.addViewItem({ viewId: curated.id, itemId: item.id, actor: { type: "user" } }));
    }
    const read = () => inTenant(() => cp.queryViewItems(curated.id, { includeCount: true }, undefined, reader()));

    const closed = await read();
    expect(idsOf(closed.items)).toEqual([home.id, file.noEdges.id].sort());
    expect(closed.totalCount).toBe(2);

    await setModules({ books: true, recipes: true });
    const open = await read();
    expect(idsOf(open.items)).toEqual([home.id, booksProject.id, file.onlyRecipe.id, file.noEdges.id].sort());
    expect(open.totalCount).toBe(4);
  });
});

describe.each(WRITERS)("$name asking for a write to a hidden item", ({ writer }) => {
  const update = (item: ItemRow, name: string) =>
    inTenant(() =>
      cp.updateItem(
        { databaseId: item.databaseId, itemId: item.id, propertiesPatch: { name } },
        undefined,
        undefined,
        writer(),
      ),
    );

  interface HiddenWrite {
    name: string;
    /** Makes the rows the write acts on as the system writer, and answers the write. */
    prepare: () => Promise<() => Promise<unknown>>;
  }

  const hiddenWrites: HiddenWrite[] = [
    {
      name: "patching a Files item linked only to a Recipe",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan one", type: "pdf" });
        await link(filesRecipe, item, soup);
        return () => update(item, "Renamed scan");
      },
    },
    {
      name: "patching the system project of a Book database",
      prepare: async () => () => update(booksProject, "Renamed project"),
    },
    {
      name: "deleting a Files item linked only to a Recipe",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan two", type: "pdf" });
        await link(filesRecipe, item, soup);
        return () => inTenant(() => cp.softDeleteItem(files.id, item.id, undefined, writer()));
      },
    },
    {
      name: "restoring a trashed Files item linked only to a Recipe",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan three", type: "pdf" });
        await link(filesRecipe, item, soup);
        await inTenant(() => cp.softDeleteItem(files.id, item.id));
        return () => inTenant(() => cp.restoreItem(files.id, item.id, undefined, writer()));
      },
    },
    {
      name: "putting a relation from a Files item linked only to a Recipe",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan four", type: "pdf" });
        await link(filesRecipe, item, soup);
        return () =>
          inTenant(() =>
            cp.createRelation(
              { relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: home.id },
              writer(),
            ),
          );
      },
    },
    {
      name: "putting a relation from a visible Files item to the system project of a Book database",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan five", type: "pdf" });
        return () =>
          inTenant(() =>
            cp.createRelation(
              { relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: booksProject.id },
              writer(),
            ),
          );
      },
    },
    {
      name: "deleting the relation of a visible Files item to the system project of a Book database",
      prepare: async () => {
        const item = await newItem(files, { name: "Scan six", type: "pdf" });
        await link(filesProjects, item, booksProject);
        return () =>
          inTenant(() =>
            cp.deleteRelation(
              { relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: booksProject.id },
              writer(),
            ),
          );
      },
    },
  ];

  it.each(hiddenWrites)(
    "is refused $name while its app module is off, and changes nothing, then the call succeeds once it is on",
    async ({ prepare }) => {
      const write = await prepare();
      const before = await snapshot();

      const refusal = await refusalOf(write);
      expect(refusal).toMatchObject(APP_MODULE_DISABLED);
      expect(await snapshot()).toEqual(before);

      await setModules({ books: true, recipes: true });
      await expect(write()).resolves.toBeDefined();
      expect(await snapshot()).not.toEqual(before);
    },
  );

  it("is refused an idempotent replay of a create that returns a hidden Files item", async () => {
    const input = {
      databaseId: files.id,
      properties: { name: "Replayed scan", type: "pdf" },
      idempotencyKey: randomUUID(),
    };
    const created = await inTenant(() => cp.createItem(input, undefined, undefined, writer()));
    await link(filesRecipe, created, soup);

    await expect(inTenant(() => cp.createItem(input, undefined, undefined, writer()))).rejects.toMatchObject(
      APP_MODULE_DISABLED,
    );

    await setModules({ recipes: true });
    await expect(inTenant(() => cp.createItem(input, undefined, undefined, writer()))).resolves.toMatchObject({
      id: created.id,
    });
  });

  it("is not refused a write to a Files item that stays visible, with a link to a Recipe or without any", async () => {
    const linked = await newItem(files, { name: "Linked scan", type: "pdf" });
    await link(filesRecipe, linked, soup);
    await link(filesProjects, linked, home);
    const loose = await newItem(files, { name: "Loose scan", type: "pdf" });

    await expect(update(linked, "Linked scan, renamed")).resolves.toMatchObject({
      properties: { name: "Linked scan, renamed" },
    });
    await expect(update(loose, "Loose scan, renamed")).resolves.toMatchObject({
      properties: { name: "Loose scan, renamed" },
    });
    await expect(update(home, "Home, renamed")).resolves.toMatchObject({ properties: { name: "Home, renamed" } });
  });
});

describe("the system writer and what an allowed write causes", () => {
  it("does not refuse the system writer a write to a hidden item while the app module is off", async () => {
    const item = await newItem(files, { name: "Scan seven", type: "pdf" });
    await link(filesRecipe, item, soup);

    await expect(
      inTenant(() => cp.updateItem({ databaseId: files.id, itemId: item.id, propertiesPatch: { name: "Scan 7" } })),
    ).resolves.toMatchObject({ properties: { name: "Scan 7" } });
    await expect(inTenant(() => cp.softDeleteItem(files.id, item.id))).resolves.toBeDefined();
    await expect(inTenant(() => cp.restoreItem(files.id, item.id))).resolves.toBeDefined();
    await expect(
      inTenant(() =>
        cp.createRelation({ relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: home.id }),
      ),
    ).resolves.toBeDefined();
  });
});

interface ProjectedRequest {
  name: string;
  /** Makes the rows the request acts on as the system writer, and answers the check the gateway projects. */
  prepare: () => Promise<DestructiveOperationCheck>;
}

const PROJECTED_REQUESTS: ProjectedRequest[] = [
  {
    name: "an item.patch of a Files item linked only to a Recipe",
    prepare: async () => {
      const item = await newItem(files, { name: "Scan nine", type: "pdf" });
      await link(filesRecipe, item, soup);
      return { operation: "item.patch", input: { itemId: item.id, properties: { name: "Renamed" } } };
    },
  },
  {
    name: "an item.delete of a Files item linked only to a Recipe by an agent project",
    prepare: async () => {
      const item = await newItem(files, { name: "Scan twelve", type: "pdf" });
      await link(filesRecipe, item, soup);
      return { operation: "item.delete", input: { itemId: item.id }, agentProjectItemId };
    },
  },
  {
    name: "a relation.put from a Files item linked only to a Recipe",
    prepare: async () => {
      const item = await newItem(files, { name: "Scan ten", type: "pdf" });
      await link(filesRecipe, item, soup);
      return {
        operation: "relation.put",
        input: { relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: home.id },
      };
    },
  },
  {
    name: "a relation.delete of the edge of a visible Files item to the system project of a Book database by an agent project",
    prepare: async () => {
      const item = await newItem(files, { name: "Scan eleven", type: "pdf" });
      await link(filesProjects, item, booksProject);
      return {
        operation: "relation.delete",
        input: { relationPropertyId: filesProjects.id, callerItemId: item.id, targetItemId: booksProject.id },
        agentProjectItemId,
      };
    },
  },
];

describe("the approval projection of a request for a hidden item", () => {
  it.each(PROJECTED_REQUESTS)(
    "refuses $name with app_module_disabled while its app module is off, and projects it once it is on",
    async ({ prepare }) => {
      const check = await prepare();

      await expect(
        inTransaction((client) => computeDestructiveResourceProjection(client, check)),
      ).rejects.toMatchObject(APP_MODULE_DISABLED);

      await setModules({ books: true, recipes: true });
      await expect(
        inTransaction((client) => computeDestructiveResourceProjection(client, check)),
      ).resolves.toMatchObject({ snapshot: { sha256: expect.any(String) } });
    },
  );
});

/** Whether a backend is waiting for a lock that a transaction of the backend `blockerPid` holds. */
async function someoneWaitsFor(blockerPid: number): Promise<boolean> {
  const { rows } = await adminPool.query<{ waiting: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
    [blockerPid],
  );
  return rows[0]?.waiting === true;
}

/** Polls until a backend waits for a lock of `blockerPid`; `false` once `patienceMs` ran out. */
async function waitUntilBlockedBy(blockerPid: number, patienceMs: number): Promise<boolean> {
  const deadline = Date.now() + patienceMs;
  while (Date.now() < deadline) {
    if (await someoneWaitsFor(blockerPid)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

interface HeldTransaction {
  /** The Postgres backend of the open transaction. */
  pid: number;
  /** Lets the transaction commit. */
  release: () => void;
  /** Settles when the transaction ended; rejects with what the transaction threw. */
  done: Promise<void>;
}

/** Opens a transaction in the tenant, runs `work` and keeps the transaction open until `release()`. */
async function holdTransaction(work: (client: PoolClient) => Promise<unknown>): Promise<HeldTransaction> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let hold: (pid: number) => void = () => {};
  const held = new Promise<number>((resolve) => {
    hold = resolve;
  });
  const done = inTransaction(async (client) => {
    await work(client);
    const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    hold(rows[0]?.pid ?? 0);
    await gate;
  });
  const pid = await Promise.race([held, done]);
  if (typeof pid !== "number") throw new Error("The transaction ended before it could be held");
  return { pid, release, done };
}

describe("the switch rows a write to a satellite holds", () => {
  it("makes a PATCH disabling the app module wait for a write that passed the guard, then refuses the next write", async () => {
    await setModules({ recipes: true });
    const item = await newItem(files, { name: "Held scan", type: "pdf" });
    await link(filesRecipe, item, soup);
    // The production update on the held connection: the guard has passed once it returns.
    const write = await holdTransaction((client) =>
      updateItemWithClient(
        client,
        { databaseId: files.id, itemId: item.id, propertiesPatch: { name: "Held scan, renamed" } },
        { writer: person },
      ),
    );
    const patch = setModules({ recipes: false });

    try {
      expect(await waitUntilBlockedBy(write.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      write.release();
    }
    await Promise.all([write.done, patch]);

    expect((await itemById(item.id)).properties).toMatchObject({ name: "Held scan, renamed" });
    await expect(
      inTenant(() =>
        cp.updateItem(
          { databaseId: files.id, itemId: item.id, propertiesPatch: { name: "Late" } },
          undefined,
          undefined,
          person,
        ),
      ),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("makes a write wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    await setModules({ recipes: true });
    const item = await newItem(files, { name: "Waiting scan", type: "pdf" });
    await link(filesRecipe, item, soup);
    const disabling = await holdTransaction((client) => setAppModules(client, { recipes: false }));
    const before = await snapshot();
    const outcome = errorOf(() =>
      inTenant(() =>
        cp.updateItem(
          { databaseId: files.id, itemId: item.id, propertiesPatch: { name: "Late" } },
          undefined,
          undefined,
          person,
        ),
      ),
    );

    try {
      expect(await waitUntilBlockedBy(disabling.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      disabling.release();
    }
    await disabling.done;

    expect(await outcome).toMatchObject(APP_MODULE_DISABLED);
    expect(await snapshot()).toEqual(before);
  });
});
