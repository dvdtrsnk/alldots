import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import type { Actor } from "../chokePoint/authorization.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { assertReaderViewMemberWrite } from "../chokePoint/readerObjectAccess.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError } from "../errors.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { FILES_MODULE_ID, PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow, ViewRow } from "../types.js";

// The membership of a curated view (`view_items`) is written by the person, an agent run and an external `/mcp` client
// through `addViewItem`, `removeViewItem` and `reorderViewItem`. A request that names an item of a database a disabled
// app module owns, an item that hangs under one, or a satellite of it is refused with 403 `app_module_disabled` and
// changes nothing, whichever reader the caller is given; a request that names only items of open databases is answered
// as before, and a call without a reader is the system writer's and is never refused. What a curated view lists leaves
// the same items out for every reader. The switches go through the production route (`PATCH /api/app-modules`), except
// where a test keeps the switch transaction open; a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false };
const USER: Actor = { type: "user" };

const PERSON: DatabaseReader = PERSON_READER;
const EXTERNAL: DatabaseReader = { externalClient: true };

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let books: DatabaseRow;
let recipes: DatabaseRow;
let people: DatabaseRow;
let files: DatabaseRow;
let filesBook: PropertyRow;
let agentProjectItemId: string;
let dune: ItemRow;
let booksProject: ItemRow;
let scan: ItemRow;
let inlineRow: ItemRow;
let soup: ItemRow;
let alice: ItemRow;
let bob: ItemRow;
let counter = 0;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, tenantId, modules);
const uniqueName = (prefix: string): string => `${prefix} ${(counter += 1)}`;

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

/** Items are written as the system writer, which is never refused: the fixtures rely on that. */
const newItem = (database: DatabaseRow, properties: Record<string, unknown>): Promise<ItemRow> =>
  inTenant(() => cp.createItem({ databaseId: database.id, properties }));

/** A curated view that holds `members` in that order, added as the system writer. */
async function curatedView(...members: ItemRow[]): Promise<ViewRow> {
  const view = await inTenant(() =>
    cp.createView({ type: "list", name: uniqueName("Curated"), config: { membership: "manual" } }),
  );
  for (const member of members) {
    await inTenant(() => cp.addViewItem({ viewId: view.id, itemId: member.id, actor: USER }));
  }
  return view;
}

interface StoredMember {
  item_id: string;
  position: number;
}

/** The stored membership of the view, read around the application. */
async function storedMembers(view: ViewRow): Promise<StoredMember[]> {
  const { rows } = await adminPool.query<StoredMember>(
    "SELECT item_id, position FROM view_items WHERE view_id = $1 ORDER BY position, item_id",
    [view.id],
  );
  return rows;
}

const idsOf = (items: readonly { id: string }[]): string[] => items.map((item) => item.id).sort();

async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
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
  recipes = await systemDatabase(RECIPES_MODULE_ID);
  people = await systemDatabase(PEOPLE_MODULE_ID);
  files = await systemDatabase(FILES_MODULE_ID);
  agentProjectItemId = await inTenant(() => createTestProjectItem(dataPool));
  // The schema of Files is locked; the admin pool unlocks it so the relation property below is created through the
  // choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [files.id]);
  filesBook = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "book",
        name: "Book",
        targetDatabaseId: books.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;

  const bookProjectId = books.ownerProjectItemId;
  if (bookProjectId === null) throw new Error("The Books database has no owner project");
  const project = await inTenant(() => cp.findItem(bookProjectId));
  if (!project) throw new Error("The Books project is missing");
  booksProject = project;
  dune = await newItem(books, { name: "Dune" });
  soup = await newItem(recipes, { name: "Soup" });
  alice = await newItem(people, { name: "Alice" });
  bob = await newItem(people, { name: "Bob" });
  scan = await newItem(files, { name: "Scan of Dune", type: "png" });
  await inTenant(() =>
    cp.createRelation({ relationPropertyId: filesBook.id, callerItemId: scan.id, targetItemId: dune.id }),
  );
  // A database below an item is created while its app module is on; it is closed with the item once the app module is off.
  await setModules({ books: true });
  const inline = await inTenant(() => cp.createDatabase({ name: "Notes on Dune", parentItemId: dune.id }));
  await inTenant(() => cp.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" }));
  inlineRow = await newItem(inline, { name: "A note on Dune" });
  await setModules(ALL_OFF);
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
});

interface TargetCase {
  name: string;
  item: () => ItemRow;
}

/** What the Books app module hides while it is off: items it owns, what hangs under them, and its satellites. */
const CLOSED_TARGETS: TargetCase[] = [
  { name: "an item of the closed database", item: () => dune },
  { name: "the system project of the closed database", item: () => booksProject },
  { name: "a Files item linked only to the closed database", item: () => scan },
  {
    name: "an item of an inline database below an item of the closed database",
    item: () => inlineRow,
  },
];

interface WriteCase {
  name: string;
  /** Whether the item is already a member of the view when the write is asked for. */
  member: boolean;
  run: (view: ViewRow, item: ItemRow, reader: DatabaseReader | undefined) => Promise<unknown>;
}

const WRITES: WriteCase[] = [
  {
    name: "adding",
    member: false,
    run: (view, item, reader) =>
      inTenant(() => cp.addViewItem({ viewId: view.id, itemId: item.id, actor: USER, reader })),
  },
  {
    name: "removing",
    member: true,
    run: (view, item, reader) =>
      inTenant(() => cp.removeViewItem({ viewId: view.id, itemId: item.id, actor: USER, reader })),
  },
  {
    name: "reordering",
    member: true,
    run: (view, item, reader) =>
      inTenant(() => cp.reorderViewItem({ viewId: view.id, itemId: item.id, position: 0, actor: USER, reader })),
  },
];

// The person and an agent run carry the person's reader here (`schemaReaderOf`); an external client carries its own.
const REQUESTERS = [
  { name: "the signed-in person or an agent run", reader: PERSON },
  { name: "an external client", reader: EXTERNAL },
];

describe.each(REQUESTERS)("$name asking for a membership write", ({ reader }) => {
  describe.each(WRITES)("$name", (write) => {
    it.each(CLOSED_TARGETS)(
      "refuses $name with app_module_disabled, changes nothing, and answers it once the app module is on",
      async ({ item }) => {
        const target = item();
        const view = await curatedView(bob, ...(write.member ? [target] : []));
        const before = await storedMembers(view);

        const refusal = await errorOf(() => write.run(view, target, reader));

        expect(refusal).toBeInstanceOf(ForbiddenError);
        expect(refusal).toMatchObject(APP_MODULE_DISABLED);
        // The refusal names the item the request named, not the database it lies in.
        expect(Reflect.get(Object(refusal), "message")).toContain(target.id);
        expect(Reflect.get(Object(refusal), "message")).not.toContain(target.databaseId);
        expect(await storedMembers(view)).toEqual(before);

        await setModules({ books: true });
        await expect(write.run(view, target, reader)).resolves.not.toThrow();
        expect(await storedMembers(view)).not.toEqual(before);
      },
    );
  });

  describe.each(WRITES)("$name an item of an open database", (write) => {
    // Recipes is on and Books is off: the app module that is off decides nothing about an item of the one that is on.
    it.each([
      { name: "of an app module that is on", item: () => soup },
      { name: "of no app module", item: () => alice },
    ])("answers the item $name as before", async ({ item }) => {
      await setModules({ recipes: true });
      const target = item();
      const view = await curatedView(bob, ...(write.member ? [target] : []));
      const before = await storedMembers(view);

      await expect(write.run(view, target, reader)).resolves.not.toThrow();

      expect(await storedMembers(view)).not.toEqual(before);
    });
  });

  it("answers an id that names no item as not found, not as a refusal", async () => {
    const view = await curatedView(bob);

    await expect(
      inTenant(() => cp.addViewItem({ viewId: view.id, itemId: randomUUID(), actor: USER, reader })),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
    await expect(
      inTenant(() => cp.removeViewItem({ viewId: view.id, itemId: randomUUID(), actor: USER, reader })),
    ).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("a membership write without a reader", () => {
  it.each(WRITES)("is the system writer's: $name a hidden item is not refused", async (write) => {
    const view = await curatedView(bob, ...(write.member ? [dune] : []));
    const before = await storedMembers(view);

    await expect(write.run(view, dune, undefined)).resolves.not.toThrow();

    expect(await storedMembers(view)).not.toEqual(before);
  });
});

interface ReadCase {
  name: string;
  reader: () => DatabaseReader;
}

const READERS: ReadCase[] = [
  { name: "the signed-in person", reader: () => PERSON },
  { name: "an agent run's project", reader: () => agentProjectItemId },
  { name: "an external client", reader: () => EXTERNAL },
];

describe.each(READERS)("the members of a curated view read by $name", ({ reader }) => {
  it("leave out the items of a closed database and the satellites, live and in the trash, and show them again once the app module is on", async () => {
    await setModules({ books: true, recipes: true });
    const trashedBook = await newItem(books, { name: "Burnt Dune" });
    const trashedSoup = await newItem(recipes, { name: "Burnt soup" });
    const view = await curatedView(alice, soup, dune, booksProject, scan, inlineRow, trashedBook, trashedSoup);
    await inTenant(() => cp.softDeleteItem(books.id, trashedBook.id));
    await inTenant(() => cp.softDeleteItem(recipes.id, trashedSoup.id));
    const live = () => inTenant(() => cp.queryViewItems(view.id, { includeCount: true }, undefined, reader()));
    const trash = () =>
      inTenant(() => cp.queryViewItems(view.id, { includeCount: true, inTrash: true }, undefined, reader()));
    const hiddenWhileOff = [dune, booksProject, scan, inlineRow, trashedBook];

    const open = { live: await live(), trash: await trash() };
    expect(idsOf(open.live.items)).toEqual(idsOf([alice, soup, dune, booksProject, scan, inlineRow]));
    expect(open.live.totalCount).toBe(6);
    expect(idsOf(open.trash.items)).toEqual(idsOf([alice, soup, ...hiddenWhileOff, trashedSoup]));

    await setModules({ books: false });
    const closed = { live: await live(), trash: await trash() };
    expect(idsOf(closed.live.items)).toEqual(idsOf([alice, soup]));
    expect(closed.live.totalCount).toBe(2);
    expect(idsOf(closed.trash.items)).toEqual(idsOf([alice, soup, trashedSoup]));
    expect(closed.trash.totalCount).toBe(3);

    await setModules({ books: true });
    expect({ live: await live(), trash: await trash() }).toEqual(open);
  });
});

describe("the switch rows a membership write holds", () => {
  const member = (): Promise<ViewRow> => curatedView(bob);

  it("makes a PATCH disabling the app module wait for a request that passed the guard, and refuses the next one", async () => {
    await setModules({ books: true });
    const view = await member();

    const { waited, outcome } = await actWhileHeld(
      adminPool,
      inTransaction,
      (client) => assertReaderViewMemberWrite(client, PERSON, dune.id),
      () => setModules({ books: false }),
    );

    expect(waited).toBe(true);
    expect(outcome.status).toBe("fulfilled");
    await expect(
      inTenant(() => cp.addViewItem({ viewId: view.id, itemId: dune.id, actor: USER, reader: PERSON })),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("makes a request wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    await setModules({ books: true });
    const view = await member();
    const before = await storedMembers(view);

    const { waited, outcome } = await actWhileHeld(
      adminPool,
      inTransaction,
      (client) => setAppModules(client, { books: false }),
      () => inTenant(() => cp.addViewItem({ viewId: view.id, itemId: dune.id, actor: USER, reader: PERSON })),
    );

    expect(waited).toBe(true);
    expect(outcome).toMatchObject({ status: "rejected", reason: expect.objectContaining(APP_MODULE_DISABLED) });
    expect(await storedMembers(view)).toEqual(before);
  });
});
