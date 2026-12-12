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
import { actWhileHeld, actWhileParked } from "../testSupport/lockWaitFixtures.js";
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
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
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
  run: (view: ViewRow, item: { id: string }, reader: DatabaseReader | undefined) => Promise<unknown>;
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
    // One member per page, following the cursors: the pages fill with readable members only and none shows a hidden one.
    const paged = async (): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 20; pages += 1) {
        const page = await inTenant(() =>
          cp.queryViewItems(view.id, { limit: 1, ...(cursor === undefined ? {} : { cursor }) }, undefined, reader()),
        );
        ids.push(...page.items.map((item) => item.id));
        if (page.nextCursor === null) return ids;
        cursor = page.nextCursor;
      }
      throw new Error("The curated view did not end after 20 pages");
    };
    const hiddenWhileOff = [dune, booksProject, scan, inlineRow, trashedBook];

    const open = { live: await live(), trash: await trash(), paged: await paged() };
    expect(idsOf(open.live.items)).toEqual(idsOf([alice, soup, dune, booksProject, scan, inlineRow]));
    expect(open.live.totalCount).toBe(6);
    expect(idsOf(open.trash.items)).toEqual(idsOf([alice, soup, ...hiddenWhileOff, trashedSoup]));
    expect(open.paged).toEqual([alice, soup, dune, booksProject, scan, inlineRow].map((item) => item.id));

    await setModules({ books: false });
    const closed = { live: await live(), trash: await trash(), paged: await paged() };
    expect(idsOf(closed.live.items)).toEqual(idsOf([alice, soup]));
    expect(closed.live.totalCount).toBe(2);
    expect(idsOf(closed.trash.items)).toEqual(idsOf([alice, soup, trashedSoup]));
    expect(closed.trash.totalCount).toBe(3);
    expect(closed.paged).toEqual([alice.id, soup.id]);

    await setModules({ books: true });
    expect({ live: await live(), trash: await trash(), paged: await paged() }).toEqual(open);
  });
});

describe("the switch rows a membership write holds", () => {
  const member = (): Promise<ViewRow> => curatedView(bob);

  it("makes a PATCH disabling the app module wait for the guard of a request, and refuses the next one", async () => {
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

  // The write itself is the third party: it is parked on a lock of the test after its guard passed, and the PATCH has
  // to wait for it. A guard that ran in a transaction of its own ahead of the write would have released the switch
  // rows by then and the PATCH would not wait.
  describe.each(WRITES)("a request of $name", (write) => {
    it("keeps the switch rows until the write commits: a PATCH disabling the app module waits for it, the write lands, and the next one is refused", async () => {
      await setModules({ books: true });
      const view = await curatedView(bob, ...(write.member ? [dune] : []));
      const before = await storedMembers(view);

      const { parkedSeen, waited, parked, outcome } = await actWhileParked(
        adminPool,
        inTransaction,
        // What the three writes queue for: the view row (add, reorder) and the member rows (remove).
        async (client) => {
          await client.query("SELECT id FROM views WHERE id = $1 FOR UPDATE", [view.id]);
          await client.query("SELECT item_id FROM view_items WHERE view_id = $1 FOR UPDATE", [view.id]);
        },
        () => write.run(view, dune, PERSON),
        () => setModules({ books: false }),
      );

      expect(parkedSeen).toBe(true);
      expect(waited).toBe(true);
      expect(parked.status).toBe("fulfilled");
      expect(outcome?.status).toBe("fulfilled");
      expect(await storedMembers(view)).not.toEqual(before);
      await expect(write.run(view, dune, PERSON)).rejects.toMatchObject(APP_MODULE_DISABLED);
    });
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

describe("the tenant of a membership write", () => {
  // A second tenant with its own Books database, a Book, a Book in its trash and a curated view of its own. Its switch
  // is its own: it neither opens nor closes the items of the first tenant, and the first tenant's requests cannot see
  // its items.
  let otherTenantId: string;
  let otherBook: ItemRow;
  let otherTrashedBook: ItemRow;
  let otherView: ViewRow;
  const inOtherTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(otherTenantId, fn);
  const setOtherModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
    setAppModulesForTest(dataPool, otherTenantId, modules);

  beforeAll(async () => {
    otherTenantId = await createTestTenant(adminPool);
    await createUser(adminPool, { tenantId: otherTenantId, email: `${randomUUID()}@example.test`, passwordHash: "x" });
    await inOtherTenant(() => seedSystem(dataPool, createViewTypeRegistry()));
    const otherBooks = await inOtherTenant(() =>
      withTransaction(dataPool, async (client) => {
        const database = await getDatabaseByModuleId(client, BOOKS_MODULE_ID);
        if (!database) throw new Error("The other tenant has no Books database");
        return database;
      }),
    );
    otherBook = await inOtherTenant(() => cp.createItem({ databaseId: otherBooks.id, properties: { name: "Dune" } }));
    otherTrashedBook = await inOtherTenant(() =>
      cp.createItem({ databaseId: otherBooks.id, properties: { name: "Burnt Dune" } }),
    );
    otherView = await inOtherTenant(() =>
      cp.createView({ type: "list", name: "Curated of the other tenant", config: { membership: "manual" } }),
    );
    for (const member of [otherBook, otherTrashedBook]) {
      await inOtherTenant(() => cp.addViewItem({ viewId: otherView.id, itemId: member.id, actor: USER }));
    }
    await inOtherTenant(() => cp.softDeleteItem(otherBooks.id, otherTrashedBook.id));
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await setOtherModules(ALL_OFF);
  });

  /** The members of every curated view of the other tenant, read around the application. */
  const otherMembers = async (): Promise<StoredMember[]> => {
    const { rows } = await adminPool.query<StoredMember>(
      "SELECT item_id, position FROM view_items WHERE tenant_id = $1 ORDER BY view_id, position, item_id",
      [otherTenantId],
    );
    return rows;
  };

  it.each([
    { name: "books on here and off there", here: true, there: false },
    { name: "books off here and on there", here: false, there: true },
  ])("is decided by the switch of its own tenant: $name", async ({ here, there }) => {
    await setModules({ books: here });
    await setOtherModules({ books: there });
    const view = await curatedView(bob);

    const ownAnswer = await errorOf(() =>
      inTenant(() => cp.addViewItem({ viewId: view.id, itemId: dune.id, actor: USER, reader: PERSON })),
    );
    const otherAnswer = await errorOf(() =>
      inOtherTenant(() => cp.addViewItem({ viewId: otherView.id, itemId: otherBook.id, actor: USER, reader: PERSON })),
    );

    if (here) expect(ownAnswer).toBeUndefined();
    else expect(ownAnswer).toMatchObject(APP_MODULE_DISABLED);
    if (there) expect(otherAnswer).toBeUndefined();
    else expect(otherAnswer).toMatchObject(APP_MODULE_DISABLED);
  });

  describe.each(REQUESTERS)("$name naming an item of the other tenant", ({ reader }) => {
    const foreign = [
      { name: "a Book", item: () => otherBook },
      { name: "a Book in the trash", item: () => otherTrashedBook },
    ];

    /** What a request answers, with the id it names left out of the message. */
    const answerOf = async (write: WriteCase, view: ViewRow, itemId: string): Promise<unknown> => {
      const error = await errorOf(() => write.run(view, { id: itemId }, reader));
      if (!(error instanceof Error)) return { error: "none" };
      return {
        name: error.constructor.name,
        status: Reflect.get(error, "status"),
        code: Reflect.get(error, "code"),
        message: error.message.replaceAll(itemId, "<id>"),
      };
    };

    describe.each(WRITES)("$name", (write) => {
      it.each([
        { name: "while its app module is on there", there: true },
        { name: "while its app module is off there", there: false },
      ])("answers $name exactly as an id that names no item, and changes nothing there", async ({ there }) => {
        await setOtherModules({ books: there });
        const view = await curatedView(bob);
        const before = { here: await storedMembers(view), there: await otherMembers() };
        const unknown = await answerOf(write, view, randomUUID());

        for (const { name, item } of foreign) {
          expect(await answerOf(write, view, item().id), name).toEqual(unknown);
        }

        // The answer to an unknown id is a refusal of the operation itself, never the one of the app module.
        expect(unknown).toHaveProperty("status");
        expect(unknown).not.toMatchObject({ code: APP_MODULE_DISABLED.code });
        expect({ here: await storedMembers(view), there: await otherMembers() }).toEqual(before);
      });
    });
  });
});
