import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createBlob, tenantBlobStorageKey } from "../blobs/blobsStore.js";
import { isBlobHeldOnlyByHiddenItems } from "../blobs/closedBlobs.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { NotFoundError } from "../errors.js";
import { insertInboxAttachments } from "../inbox/inboxAttachmentsStore.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import { replaceCoverCandidates, listCoverCandidates } from "../library/coverCandidatesStore.js";
import { ensureItemAutomation, getItemAutomation, markItemAutomationError } from "../library/itemAutomationStore.js";
import {
  createLibraryAutomationRetryRouteHandler,
  locateLibraryItem,
} from "../library/libraryAutomationRouteHandlers.js";
import {
  createLibraryCoverCandidateSelectHandler,
  createLibraryCoverCandidatesListRouteHandler,
  createLibraryCoverCandidatesRefreshRouteHandler,
} from "../library/libraryCoverCandidateRouteHandlers.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { setInvalidationHook, type InvalidationEvent } from "../realtimeHook.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { INBOX_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { COMPANIES_MODULE_ID, FILES_MODULE_ID, PEOPLE_MODULE_ID, PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { computeDeleteImpact } from "../trash/deleteImpact.js";
import type { DatabaseRow, ItemRow } from "../types.js";

// What the person is told about a disabled app module by the reads that bypass the generic application service: the
// breadcrumb path of an item, the delete impact, the blob an item references and the Library routes. Every switch goes
// through the production path (`PATCH /api/app-modules`); a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const ALL_KEYS: readonly AppModuleKey[] = APP_MODULES.map(({ key }) => key);
const IMAGE_BYTES = Uint8Array.from([0xff, 0xd8, 0x01, 0xff, 0xd9]);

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
let storageRoot: string;
let books: DatabaseRow;
let movies: DatabaseRow;
let recipes: DatabaseRow;
let people: DatabaseRow;
let projects: DatabaseRow;
let files: DatabaseRow;
let booksProject: ItemRow;
let dune: ItemRow;
let heat: ItemRow;
let alice: ItemRow;
let home: ItemRow;
let acme: ItemRow;
let onlyRecipe: ItemRow;
let recipeAndProject: ItemRow;
let loose: ItemRow;
let memo: ItemRow;
let filesRecipeKey: string;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTenant(() => withTransaction(dataPool, fn));
}

/** Exactly these app modules are on afterwards, through the production write. */
function setModulesOn(on: readonly AppModuleKey[]): Promise<void> {
  return setAppModulesForTest(dataPool, tenantId, Object.fromEntries(ALL_KEYS.map((key) => [key, on.includes(key)])));
}

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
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

/** The refusal as text with the id replaced, so the answer about a hidden item compares with one about a missing one. */
function shapeOf(error: NotFoundError, id: string): string {
  return JSON.stringify({
    status: error.status,
    code: error.code,
    message: error.message,
    details: error.details,
  }).replaceAll(id, "<id>");
}

function newFile(properties: Record<string, unknown>): Promise<ItemRow> {
  return inTenant(() => cp.createItem({ databaseId: files.id, properties: { name: "A file", ...properties } }));
}

async function newBlob(): Promise<string> {
  const blob = await inTransaction(async (client) =>
    createBlob(client, {
      mimeType: "image/png",
      byteSize: IMAGE_BYTES.length,
      storageKey: await tenantBlobStorageKey(client, `blobs/${randomUUID()}`),
    }),
  );
  return blob.id;
}

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await inTenant(() => seedSystem(dataPool, createViewTypeRegistry()));
  cp = createChokePoint(dataPool);
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-bypass-routes-"));
  books = await systemDatabase(BOOKS_MODULE_ID);
  movies = await systemDatabase(MOVIES_MODULE_ID);
  recipes = await systemDatabase(RECIPES_MODULE_ID);
  people = await systemDatabase(PEOPLE_MODULE_ID);
  projects = await systemDatabase(PROJECTS_MODULE_ID);
  files = await systemDatabase(FILES_MODULE_ID);
  const companies = await systemDatabase(COMPANIES_MODULE_ID);

  // Items are written while every app module is on, which the write guard needs; each test starts with them off.
  await setModulesOn(ALL_KEYS);
  const bookProjectId = books.ownerProjectItemId;
  if (bookProjectId === null) throw new Error("Books has no owner project");
  const foundProject = await inTenant(() => cp.findItem(bookProjectId));
  if (!foundProject) throw new Error("The Books project is missing");
  booksProject = foundProject;
  dune = await inTenant(() => cp.createItem({ databaseId: books.id, properties: { name: "Dune" } }));
  heat = await inTenant(() => cp.createItem({ databaseId: movies.id, properties: { name: "Heat" } }));
  alice = await inTenant(() => cp.createItem({ databaseId: people.id, properties: { name: "Alice" } }));
  home = await inTenant(() => cp.createItem({ databaseId: projects.id, properties: { name: "Home" } }));
  acme = await inTenant(() => cp.createItem({ databaseId: companies.id, properties: { name: "Acme" } }));
  const soup = await inTenant(() => cp.createItem({ databaseId: recipes.id, properties: { name: "Soup" } }));

  const link = (propertyId: string, caller: ItemRow, target: ItemRow) =>
    inTenant(() =>
      cp.createRelation({ relationPropertyId: propertyId, callerItemId: caller.id, targetItemId: target.id }),
    );
  const relationOf = async (database: DatabaseRow, key: string): Promise<string> => {
    const property = await inTenant(() => cp.getPropertyByKey(database.id, key));
    if (!property) throw new Error(`${database.key ?? database.id} has no property ${key}`);
    return property.id;
  };
  // A Person that a Movie links by `watchedWith`, and the Company of two Projects, one of them the Books project.
  await link(await relationOf(movies, "watchedWith"), heat, alice);
  const projectCompany = await relationOf(projects, "company");
  await link(projectCompany, home, acme);
  await link(projectCompany, booksProject, acme);

  // The schema of Files is locked, so the admin pool unlocks it for the one relation the test adds.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [files.id, recipes.id],
  ]);
  const filesRecipe = await inTenant(() =>
    cp.createRelationProperty({
      sourceDatabaseId: files.id,
      key: "recipe",
      name: "Recipe",
      targetDatabaseId: recipes.id,
      cardinality: "many_to_many",
    }),
  );
  filesRecipeKey = filesRecipe.property.id;
  const filesProjects = await relationOf(files, "projects");
  onlyRecipe = await newFile({ name: "Only recipe", type: "pdf" });
  recipeAndProject = await newFile({ name: "Recipe and project", type: "pdf" });
  loose = await newFile({ name: "Loose", type: "pdf" });
  await link(filesRecipeKey, onlyRecipe, soup);
  await link(filesRecipeKey, recipeAndProject, soup);
  await link(filesProjects, recipeAndProject, home);
  // A user database with one relation into Movies/TV and one into Projects, small enough to be expanded whole.
  const notes = await inTenant(() => cp.createDatabase({ name: "Notes" }));
  await inTenant(() => cp.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" }));
  const noteRelation = (key: string, target: DatabaseRow) =>
    inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: notes.id,
        key,
        name: key,
        targetDatabaseId: target.id,
        cardinality: "many_to_many",
      }),
    );
  const noteMovie = await noteRelation("movie", movies);
  const noteProject = await noteRelation("project", projects);
  memo = await inTenant(() => cp.createItem({ databaseId: notes.id, properties: { name: "Memo" } }));
  await link(noteMovie.property.id, memo, heat);
  await link(noteProject.property.id, memo, home);
  await setModulesOn([]);
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  setInvalidationHook(() => {});
  await setModulesOn([]);
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true });
  await dataPool?.end();
});

describe("the breadcrumb path of an item", () => {
  const pathOf = (itemId: string) => inTenant(() => cp.getItemPath(itemId, undefined, PERSON_READER));
  const systemPathOf = (itemId: string) => inTenant(() => cp.getItemPath(itemId));
  const idsOf = (rows: ItemRow[]) => rows.map((row) => row.id);

  async function subpageOf(hostId: string): Promise<string> {
    const created = await inTenant(() =>
      createDocStore(dataPool).createSubpage({ parent: { itemId: hostId }, title: "Notes" }, "user"),
    );
    const subpage = created.pages[0];
    if (!subpage) throw new Error("Missing created subpage");
    return subpage.pageItemId;
  }

  it.each([
    { name: "a Book", item: () => dune, on: "books" },
    { name: "a Movie", item: () => heat, on: "movies" },
  ] as const)("answers the path of $name of a closed database as an item that does not exist", async ({ item, on }) => {
    const hidden = await notFoundOf(() => pathOf(item().id));

    // The refusal of an item that does not exist, as `item.get` gives it; an unknown id is an empty chain, which the
    // route turns into the same 404.
    expect(hidden).toMatchObject({ status: 404, message: `Item ${item().id} not found` });
    expect(hidden.details).toEqual({ resource: "item", itemId: item().id });
    expect(await inTenant(() => cp.getItemPath(randomUUID(), undefined, PERSON_READER))).toEqual([]);

    await setModulesOn([on]);
    expect(idsOf(await pathOf(item().id))).toEqual([item().id]);
  });

  it.each([
    { name: "the system project of a closed database", item: () => booksProject, on: "books" },
    { name: "a Files item that only links to a Recipe", item: () => onlyRecipe, on: "recipes" },
  ] as const)(
    "answers the path of $name, a satellite, as an empty chain, and serves it once the app module is on",
    async ({ item, on }) => {
      expect(await pathOf(item().id)).toEqual([]);

      await setModulesOn([on]);
      expect(idsOf(await pathOf(item().id))).toEqual([item().id]);
    },
  );

  it("serves the path of an item whose database is open and of a Files item that also links to an open item", async () => {
    expect(idsOf(await pathOf(alice.id))).toEqual([alice.id]);
    expect(idsOf(await pathOf(recipeAndProject.id))).toEqual([recipeAndProject.id]);
    expect(idsOf(await pathOf(loose.id))).toEqual([loose.id]);
  });

  it.each([
    { name: "an item of a closed database", host: () => dune, on: "books" },
    { name: "a satellite", host: () => onlyRecipe, on: "recipes" },
  ] as const)(
    "leaves $name out of the path of a page it hosts, and shows it with the app module on",
    async ({ host, on }) => {
      const page = await subpageOf(host().id);

      expect(idsOf(await pathOf(page))).toEqual([page]);
      // The system reads the whole chain, with the app module off as on.
      expect(idsOf(await systemPathOf(page))).toEqual([host().id, page]);

      await setModulesOn([on]);
      expect(idsOf(await pathOf(page))).toEqual([host().id, page]);
    },
  );

  it("keeps an open ancestor in the path of a page", async () => {
    const page = await subpageOf(home.id);

    expect(idsOf(await pathOf(page))).toEqual([home.id, page]);
  });

  it("leaves a relation into a closed database out of the expanded last item, as an item read does", async () => {
    const expansion = { relations: true, resolver: metadataResolver } as const;
    const relationKeysOf = async (): Promise<string[]> => {
      const last = (await inTenant(() => cp.getItemPath(memo.id, expansion, PERSON_READER))).at(-1);
      if (
        last === undefined ||
        !("relations" in last) ||
        typeof last.relations !== "object" ||
        last.relations === null
      ) {
        throw new Error("Expected an expanded item");
      }
      return Object.keys(last.relations).sort();
    };

    expect(await relationKeysOf()).toEqual(["project"]);

    await setModulesOn(["movies"]);
    expect(await relationKeysOf()).toEqual(["movie", "project"]);
  });
});

describe("the delete impact of an item", () => {
  const impactAs = (itemId: string, reader: typeof PERSON_READER | undefined) =>
    inTenant(() =>
      withTransaction(dataPool, (client) => computeDeleteImpact(client, itemId, metadataResolver, reader), {
        isolation: "repeatable_read",
      }),
    );
  const impactOf = (itemId: string) => impactAs(itemId, PERSON_READER);
  const relatedKeysOf = async (itemId: string): Promise<(string | null)[]> =>
    ((await impactOf(itemId))?.related ?? []).map((row) => row.databaseKey).sort();
  const relatedCount = async (itemId: string, databaseKey: string): Promise<number | undefined> =>
    (await impactOf(itemId))?.related.find((row) => row.databaseKey === databaseKey)?.count;

  it("reports no Movies/TV item for a Person linked to one while movies is off, and the item with movies on", async () => {
    expect(await relatedKeysOf(alice.id)).not.toContain(MOVIES_MODULE_ID);
    // The system sees every database, so the missing row is the person's reader and not an absent edge.
    expect((await impactAs(alice.id, undefined))?.related.map((row) => row.databaseKey)).toContain(MOVIES_MODULE_ID);

    await setModulesOn(["movies"]);
    expect(await relatedCount(alice.id, MOVIES_MODULE_ID)).toBe(1);
  });

  it("leaves the system project of a closed database out of the counts of a Company, and counts it with books on", async () => {
    expect(await relatedCount(acme.id, PROJECTS_MODULE_ID)).toBe(1);

    await setModulesOn(["books"]);
    expect(await relatedCount(acme.id, PROJECTS_MODULE_ID)).toBe(2);
  });

  /** The route answers 404 for a refusal of an item that does not exist and for `null` alike. */
  async function isMissing(itemId: string): Promise<boolean> {
    const outcome = await impactOf(itemId).then(
      (impact) => impact,
      (error: unknown) => error,
    );
    if (outcome === null) return true;
    return (
      outcome instanceof NotFoundError &&
      typeof outcome.details === "object" &&
      outcome.details !== null &&
      "resource" in outcome.details &&
      outcome.details.resource === "item"
    );
  }

  it.each([
    { name: "a Book", item: () => dune, on: "books" },
    { name: "the system project of a closed database", item: () => booksProject, on: "books" },
    { name: "a Files item that only links to a Recipe", item: () => onlyRecipe, on: "recipes" },
  ] as const)(
    "answers the impact of $name as an item that does not exist, and serves it with the app module on",
    async ({ item, on }) => {
      expect(await isMissing(item().id)).toBe(true);
      expect(await isMissing(randomUUID())).toBe(true);

      await setModulesOn([on]);
      expect(await isMissing(item().id)).toBe(false);
    },
  );

  it("serves the impact of an item of an open database whatever the switches say", async () => {
    expect(await impactOf(loose.id)).toMatchObject({ subtreeItemCount: 0 });
    expect(await impactOf(recipeAndProject.id)).not.toBeNull();
  });
});

describe("the blob an item references", () => {
  type Reference =
    | "book"
    | "movie"
    | "recipe"
    | "looseFile"
    | "trashedLooseFile"
    | "trashedBook"
    | "satelliteFile"
    | "projectFile"
    | "inboxAttachment"
    | "mailAttachment";

  async function reference(kind: Reference, blobId: string): Promise<void> {
    const image = { blobId };
    const patch = (database: DatabaseRow, item: ItemRow, propertiesPatch: Record<string, unknown>) =>
      inTenant(() => cp.updateItem({ databaseId: database.id, itemId: item.id, propertiesPatch }));
    const link = async (item: ItemRow, key: string, target: ItemRow) => {
      const property = await inTenant(() => cp.getPropertyByKey(files.id, key));
      if (!property) throw new Error(`Files has no property ${key}`);
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: property.id, callerItemId: item.id, targetItemId: target.id }),
      );
    };
    const soup = await inTenant(() => cp.createItem({ databaseId: recipes.id, properties: { name: "A recipe" } }));
    switch (kind) {
      case "book": {
        const book = await inTenant(() => cp.createItem({ databaseId: books.id, properties: { name: "A book" } }));
        await patch(books, book, { coverOverride: image, coverSource: "userPhoto" });
        return;
      }
      case "trashedBook": {
        const book = await inTenant(() => cp.createItem({ databaseId: books.id, properties: { name: "A book" } }));
        await patch(books, book, { coverOverride: image, coverSource: "userPhoto" });
        await inTenant(() => cp.softDeleteItem(books.id, book.id));
        return;
      }
      case "movie": {
        const movie = await inTenant(() => cp.createItem({ databaseId: movies.id, properties: { name: "A movie" } }));
        await patch(movies, movie, { coverOverride: image, coverSource: "userPhoto" });
        return;
      }
      case "recipe":
        await inTenant(() => cp.createItem({ databaseId: recipes.id, properties: { name: "A recipe", photo: image } }));
        return;
      case "looseFile":
        await newFile({ file: image });
        return;
      case "trashedLooseFile": {
        const file = await newFile({ file: image });
        await inTenant(() => cp.softDeleteItem(files.id, file.id));
        return;
      }
      case "satelliteFile":
        await link(await newFile({ file: image }), "recipe", soup);
        return;
      case "projectFile": {
        const file = await newFile({ file: image });
        await link(file, "recipe", soup);
        await link(file, "projects", home);
        return;
      }
      case "inboxAttachment": {
        const inbox = await systemDatabase(INBOX_MODULE_ID);
        await inTransaction(async (client) => {
          const card = await createInboxItemWithClient(client, {
            inboxDatabaseId: inbox.id,
            date: "2026-08-28",
            time: "09:00",
            text: "A photo",
          });
          await insertInboxAttachments(client, card.id, [{ blobId, source: "camera" }]);
        });
        return;
      }
      case "mailAttachment":
        // A mail message with its attachment needs a mailbox; the row is all that decides a blob reference.
        await inTransaction((client) =>
          client.query(
            `INSERT INTO mail_attachments (message_item_id, blob_id, filename, content_type, disposition, byte_size)
             VALUES ($1, $2, 'a.png', 'image/png', 'attachment', 5)`,
            [home.id, blobId],
          ),
        );
        return;
    }
  }

  // `on` lists the app modules that are switched on, the rest are off.
  const scenarios: { name: string; references: Reference[]; states: { on: AppModuleKey[]; held: boolean }[] }[] = [
    { name: "a blob no item references", references: [], states: [{ on: [], held: false }] },
    {
      name: "the cover of a Book",
      references: ["book"],
      states: [
        { on: [], held: true },
        { on: ["books"], held: false },
      ],
    },
    {
      name: "the cover of a Book in the trash",
      references: ["trashedBook"],
      states: [
        { on: [], held: true },
        { on: ["books"], held: false },
      ],
    },
    {
      name: "the cover of a Book and the poster of a Movie",
      references: ["book", "movie"],
      states: [
        { on: [], held: true },
        { on: ["books"], held: false },
        { on: ["movies"], held: false },
        { on: ["books", "movies"], held: false },
      ],
    },
    {
      name: "the photo of a Recipe and a Files item that links to nothing",
      references: ["recipe", "looseFile"],
      states: [
        { on: [], held: false },
        { on: ["recipes"], held: false },
      ],
    },
    {
      name: "the photo of a Recipe and a Files item in the trash",
      references: ["recipe", "trashedLooseFile"],
      states: [{ on: [], held: false }],
    },
    {
      name: "the photo of a Recipe and a Files item that also links to a Project",
      references: ["recipe", "projectFile"],
      states: [{ on: [], held: false }],
    },
    {
      name: "the photo of a Recipe and a Files item that only links to a Recipe",
      references: ["recipe", "satelliteFile"],
      states: [
        { on: [], held: true },
        { on: ["recipes"], held: false },
      ],
    },
    {
      name: "the photo of a Recipe and an Inbox attachment",
      references: ["recipe", "inboxAttachment"],
      states: [{ on: [], held: false }],
    },
    {
      name: "the photo of a Recipe and a mail attachment",
      references: ["recipe", "mailAttachment"],
      states: [{ on: [], held: false }],
    },
  ];

  it.each(scenarios)("is held by the app modules alone for $name: $references", async ({ references, states }) => {
    const blobId = await newBlob();
    await setModulesOn(ALL_KEYS);
    for (const kind of references) await reference(kind, blobId);

    for (const { on, held } of states) {
      await setModulesOn(on);
      expect(await inTransaction((client) => isBlobHeldOnlyByHiddenItems(client, blobId)), `on: ${on.join(",")}`).toBe(
        held,
      );
    }
  });

  it("matches the id of a reference written in capital letters", async () => {
    const blobId = await newBlob();
    await setModulesOn(ALL_KEYS);
    const book = await inTenant(() => cp.createItem({ databaseId: books.id, properties: { name: "A book" } }));
    await inTenant(() =>
      cp.updateItem({
        databaseId: books.id,
        itemId: book.id,
        propertiesPatch: { coverOverride: { blobId: blobId.toUpperCase() }, coverSource: "userPhoto" },
      }),
    );
    await setModulesOn([]);

    expect(await inTransaction((client) => isBlobHeldOnlyByHiddenItems(client, blobId))).toBe(true);
  });
});

describe("the Library routes", () => {
  const userId = randomUUID();
  const candidate = {
    source: "openLibrary",
    title: "Title",
    subtitle: "Author, 2001",
    imageUrl: "https://covers.example.test/1.jpg",
  } as const;

  interface Recorded {
    downloads: string[];
    events: InvalidationEvent[];
  }

  /** What a route must leave alone when it answers 404. */
  async function stateOf(item: ItemRow): Promise<unknown> {
    const { rows: jobs } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM graphile_worker.jobs WHERE task_identifier = $1 AND key = $2",
      [CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS, `library-metadata:${item.id}`],
    );
    const stored = await inTenant(() => cp.findItem(item.id));
    const blobs = await inTenant(() => dataPool.query<{ n: number }>("SELECT count(*)::int AS n FROM blobs"));
    return {
      item:
        stored === null
          ? null
          : { properties: stored.properties, version: stored.version, updatedAt: stored.updatedAt },
      automation: await inTransaction((client) => getItemAutomation(client, item.id)),
      candidates: await inTransaction((client) => listCoverCandidates(client, item.id)),
      jobs: jobs[0]?.n,
      blobs: blobs.rows[0]?.n,
    };
  }

  /** A Book or a Movie with a manual cover, a failed automation and stored candidates, made with its app module on. */
  async function libraryItem(moduleKey: "books" | "movies"): Promise<ItemRow> {
    await setModulesOn([moduleKey]);
    const database = moduleKey === "books" ? books : movies;
    const item = await inTenant(() => cp.createItem({ databaseId: database.id, properties: { name: "Probe" } }));
    const blobId = await newBlob();
    await inTenant(() =>
      cp.updateItem({
        databaseId: database.id,
        itemId: item.id,
        propertiesPatch: { coverOverride: { blobId }, coverSource: "userPhoto" },
      }),
    );
    await inTransaction(async (client) => {
      await ensureItemAutomation(client, item.id);
      await markItemAutomationError(
        client,
        item.id,
        "failed",
        "providerFailed",
        moduleKey === "books" ? "openLibrary" : "tmdb",
      );
      await replaceCoverCandidates(client, item.id, [candidate]);
    });
    await setModulesOn([]);
    return item;
  }

  function routes(recorded: Recorded): { name: string; call: (id: string) => Promise<{ status: number }> }[] {
    const ctx = (id: string, extra: Record<string, string> = {}) => ({
      params: { id, ...extra },
      identity: { user: { id: userId } },
    });
    return [
      {
        name: "the cover candidates list",
        call: (id) => inTenant(() => createLibraryCoverCandidatesListRouteHandler(dataPool)(ctx(id))),
      },
      {
        name: "the cover candidates refresh",
        call: (id) => inTenant(() => createLibraryCoverCandidatesRefreshRouteHandler(dataPool)(ctx(id))),
      },
      {
        name: "the cover candidate select",
        call: (id) =>
          inTenant(() =>
            createLibraryCoverCandidateSelectHandler(dataPool, {
              storage: new LocalFsBlobStorageWriter(storageRoot),
              downloadCover: async (url) => {
                recorded.downloads.push(url);
                return { kind: "downloaded", cover: { bytes: IMAGE_BYTES, mimeType: "image/jpeg" } };
              },
            })(ctx(id, { index: "0" })),
          ),
      },
      {
        name: "the automation retry",
        call: (id) => inTenant(() => createLibraryAutomationRetryRouteHandler(dataPool)(ctx(id))),
      },
    ];
  }

  it.each(["books", "movies"] as const)(
    "answers every route with 404 for an item of %s while it is off, changes nothing and reaches no host",
    async (moduleKey) => {
      const item = await libraryItem(moduleKey);
      const missing = randomUUID();
      const recorded: Recorded = { downloads: [], events: [] };
      setInvalidationHook((event) => recorded.events.push(event));
      const before = await stateOf(item);

      for (const { name, call } of routes(recorded)) {
        const hidden = await notFoundOf(() => call(item.id));
        const absent = await notFoundOf(() => call(missing));
        expect(shapeOf(hidden, item.id), name).toBe(shapeOf(absent, missing));
        expect(hidden, name).toMatchObject({ status: 404, message: "Item not found" });
      }

      expect(await stateOf(item)).toEqual(before);
      expect(recorded).toEqual({ downloads: [], events: [] });
    },
  );

  it.each(["books", "movies"] as const)("answers every route as before once %s is on", async (moduleKey) => {
    const item = await libraryItem(moduleKey);
    const recorded: Recorded = { downloads: [], events: [] };
    setInvalidationHook((event) => recorded.events.push(event));
    await setModulesOn([moduleKey]);

    const answers = await Promise.all(
      routes(recorded).map(async ({ name, call }) => [name, (await call(item.id)).status] as const),
    );

    expect(answers).toEqual([
      ["the cover candidates list", 200],
      ["the cover candidates refresh", 202],
      ["the cover candidate select", 200],
      ["the automation retry", 202],
    ]);
    expect(recorded.downloads).toEqual([candidate.imageUrl]);
  });

  it("answers a trashed item, an item of another database and a missing id with one 404", async () => {
    const item = await libraryItem("books");
    await setModulesOn(["books"]);
    await inTenant(() => cp.softDeleteItem(books.id, item.id));
    const lookup = (id: string) => inTransaction((client) => locateLibraryItem(client, id));

    const trashed = await notFoundOf(() => lookup(item.id));
    const other = await notFoundOf(() => lookup(alice.id));
    const missing = await notFoundOf(() => lookup(randomUUID()));

    expect(shapeOf(trashed, item.id)).toBe(shapeOf(missing, "-"));
    expect(shapeOf(other, alice.id)).toBe(shapeOf(missing, "-"));
  });
});
