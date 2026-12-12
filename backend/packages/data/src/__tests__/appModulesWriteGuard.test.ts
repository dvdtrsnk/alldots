import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { assertItemHostAppModuleOpen } from "../chokePoint/databaseGuards.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import {
  computeDestructiveResourceProjection,
  type DestructiveOperationCheck,
} from "../chokePoint/destructiveProjection.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { itemDeleteWithClient } from "../chokePoint/itemTrash.js";
import { insertValueLink } from "../chokePoint/valueLinksStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { withTransaction } from "../db/pool.js";
import { createDocStore } from "../docs/docStore.js";
import { ForbiddenError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, ItemRow, PropertyRow } from "../types.js";

// A write the actor requested against a database of a disabled app module is refused with 403 `app_module_disabled`
// and changes nothing, for a person, an agent run and an external `/mcp` client; the system writer and what a hook,
// link rule or cascade writes as a consequence are not refused. A switch goes through the production route
// (`PATCH /api/app-modules`), except where a test keeps the switch transaction open and calls the store inside it;
// a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
const ALL_ON: Record<AppModuleKey, boolean> = { books: true, movies: true, recipes: true, transcripts: true };
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;
const SECRET = "Unpublished manuscript xyz";

/** The writers that ask for a write on someone's behalf, as the link operations take them: never the system writer. */
type RequestingWriter = WriterIdentity & { writerKind: "user" | "agent" };

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let userId: string;
let books: DatabaseRow;
let movies: DatabaseRow;
let recipes: DatabaseRow;
let people: DatabaseRow;
let notes: DatabaseRow;
let watched: PropertyRow;
let favorite: PropertyRow;
let watchedWith: PropertyRow;
let notesBook: PropertyRow;
let agentProjectItemId: string;
let person: RequestingWriter;
let agentRun: RequestingWriter;
let externalClient: RequestingWriter;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTenant(() => withTransaction(dataPool, fn));
}

const setModules = (modules: Partial<Record<AppModuleKey, boolean>>) =>
  inTenant(() => setAppModulesForTest(dataPool, modules));

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

/** The fixtures are written as the system writer, which is never refused: that is also what these tests rely on. */
const newItem = (database: DatabaseRow, name: string): Promise<ItemRow> =>
  inTenant(() => cp.createItem({ databaseId: database.id, properties: { name } }));

async function trashedBook(name: string): Promise<ItemRow> {
  const book = await newItem(books, name);
  await inTenant(() => cp.softDeleteItem(books.id, book.id));
  return book;
}

interface StoredItem {
  id: string;
  database_id: string;
  properties: unknown;
  deleted_at: Date | null;
  version: string;
}

interface StoredEdge {
  relation_definition_id: string;
  item_a: string;
  item_b: string;
  metadata: unknown;
}

interface StoredLink {
  item_id: string;
  property_key: string;
  state: string;
}

/** Everything a write of this issue could change in the tenant: items, relation edges and value links. */
async function snapshot(): Promise<{ items: StoredItem[]; edges: StoredEdge[]; links: StoredLink[] }> {
  const items = await adminPool.query<StoredItem>(
    "SELECT id, database_id, properties, deleted_at, version::text AS version FROM items WHERE tenant_id = $1 ORDER BY id",
    [tenantId],
  );
  const edges = await adminPool.query<StoredEdge>(
    "SELECT relation_definition_id, item_a, item_b, metadata FROM item_relations WHERE tenant_id = $1 ORDER BY relation_definition_id, item_a, item_b",
    [tenantId],
  );
  const links = await adminPool.query<StoredLink>(
    "SELECT item_id, property_key, state FROM value_links WHERE tenant_id = $1 ORDER BY item_id, property_key",
    [tenantId],
  );
  return { items: items.rows, edges: edges.rows, links: links.rows };
}

async function refusalOf(call: () => Promise<unknown>): Promise<ForbiddenError> {
  const outcome = await call().then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof ForbiddenError)) throw new Error("Expected a ForbiddenError");
  return outcome;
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
  notes = await inTenant(() => cp.createDatabase({ name: "Notes" }));
  await inTenant(() => cp.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" }));

  // The schemas of People, Movies/TV and Books are locked; the admin pool unlocks them so the relation properties
  // below are created through the choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [people.id, movies.id, books.id],
  ]);
  // From People into Movies/TV, so the closed database is the target of the edge.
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
  // The same direction, single-valued, for the writes that replace the one target.
  favorite = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: people.id,
        key: "favorite",
        name: "Favorite",
        targetDatabaseId: movies.id,
        cardinality: "one_to_one",
      }),
    )
  ).property;
  // The seeded relation from Movies/TV into People, so the closed database is the caller of the edge.
  const seeded = await inTenant(() => cp.getPropertyByKey(movies.id, "watchedWith"));
  if (!seeded) throw new Error("Movies/TV has no watchedWith relation");
  watchedWith = seeded;
  notesBook = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: notes.id,
        key: "book",
        name: "Book",
        targetDatabaseId: books.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;

  agentProjectItemId = await inTenant(() => createTestProjectItem(dataPool));
  const run = await inTenant(() =>
    createAgentRun(dataPool, { projectItemId: agentProjectItemId, triggeredBy: "user", task: "write guard" }),
  );
  person = { writerKind: "user" };
  agentRun = {
    writerKind: "agent",
    agentRunId: run.id,
    agentProjectItemId,
    onBehalfOfUserId: userId,
  };
  externalClient = { writerKind: "agent", externalClient: true, onBehalfOfUserId: userId };
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
});

type WriterCase = { name: string; writer: () => RequestingWriter };

const WRITERS: WriterCase[] = [
  { name: "a person", writer: () => person },
  { name: "an agent run", writer: () => agentRun },
  { name: "an external client", writer: () => externalClient },
];

interface RequestedWrite {
  name: string;
  /** Makes the rows the write acts on as the system writer, and answers the write itself. */
  prepare: () => Promise<(writer: WriterIdentity) => Promise<unknown>>;
}

const REQUESTED_WRITES: RequestedWrite[] = [
  ...[
    { name: "Books", database: () => books },
    { name: "Movies/TV", database: () => movies },
    { name: "Recipes", database: () => recipes },
  ].map(({ name, database }) => ({
    name: `creating an item in ${name}`,
    prepare: async () => (writer: WriterIdentity) =>
      inTenant(() =>
        cp.createItem({ databaseId: database().id, properties: { name: SECRET } }, undefined, undefined, writer),
      ),
  })),
  {
    // The Person's own database is open and its relation points into Movies/TV: the initial relation is what is
    // refused, and the Person is not stored.
    name: "creating a Person with an initial relation to a Movies/TV item",
    prepare: async () => {
      const heat = await newItem(movies, "Heat");
      return (writer) =>
        inTenant(() =>
          cp.createItemWithRelations(
            {
              databaseId: people.id,
              properties: { name: SECRET },
              relations: [{ kind: "resolved", relationPropertyId: watched.id, targetItemIds: [heat.id] }],
            },
            undefined,
            undefined,
            writer,
          ),
        );
    },
  },
  {
    name: "patching a Book",
    prepare: async () => {
      const book = await newItem(books, "Dune");
      return (writer) =>
        inTenant(() =>
          cp.updateItem(
            { databaseId: books.id, itemId: book.id, propertiesPatch: { name: SECRET } },
            undefined,
            undefined,
            writer,
          ),
        );
    },
  },
  {
    name: "deleting a Book",
    prepare: async () => {
      const book = await newItem(books, "Dune");
      return (writer) => inTenant(() => cp.softDeleteItem(books.id, book.id, undefined, writer));
    },
  },
  {
    name: "restoring a Book",
    prepare: async () => {
      const book = await trashedBook("Dune");
      return (writer) => inTenant(() => cp.restoreItem(books.id, book.id, undefined, writer));
    },
  },
  {
    name: "putting a relation from a Person to a Movies/TV item",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      return (writer) =>
        inTenant(() =>
          cp.createRelation({ relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id }, writer),
        );
    },
  },
  {
    name: "putting a watchedWith relation from a Movies/TV item to a Person",
    prepare: async () => {
      const [heat, alice] = [await newItem(movies, "Heat"), await newItem(people, "Alice")];
      return (writer) =>
        inTenant(() =>
          cp.createRelation(
            { relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id },
            writer,
          ),
        );
    },
  },
  {
    name: "setting a relation from a Person to a Movies/TV item",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      return (writer) =>
        inTenant(() =>
          cp.setRelation({ relationPropertyId: favorite.id, callerItemId: alice.id, targetItemId: heat.id }, writer),
        );
    },
  },
  {
    name: "changing the metadata of a watchedWith edge",
    prepare: async () => {
      const [heat, alice] = [await newItem(movies, "Heat"), await newItem(people, "Alice")];
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id }),
      );
      return (writer) =>
        inTenant(() =>
          cp.updateRelation(
            {
              relationPropertyId: watchedWith.id,
              callerItemId: heat.id,
              targetItemId: alice.id,
              metadata: { rating: 3 },
            },
            writer,
          ),
        );
    },
  },
  {
    name: "deleting a relation from a Person to a Movies/TV item",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id }),
      );
      return (writer) =>
        inTenant(() =>
          cp.deleteRelation({ relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id }, writer),
        );
    },
  },
];

describe.each(WRITERS)("$name asking for a write", ({ writer }) => {
  it.each(REQUESTED_WRITES)(
    "is refused $name while its app module is off, and changes nothing, then the call succeeds once it is on",
    async ({ prepare }) => {
      const write = await prepare();
      const before = await snapshot();

      const refusal = await refusalOf(() => write(writer()));
      expect(refusal).toMatchObject(APP_MODULE_DISABLED);
      expect(JSON.stringify({ message: refusal.message, details: refusal.details })).not.toContain(SECRET);
      expect(await snapshot()).toEqual(before);

      await setModules(ALL_ON);
      await expect(write(writer())).resolves.toBeDefined();
      expect(await snapshot()).not.toEqual(before);
    },
  );

  it("is refused a write to a database of an app module that is off while another app module is on", async () => {
    await setModules({ movies: true });
    const book = await newItem(books, "Dune");

    await expect(
      inTenant(() =>
        cp.createItem({ databaseId: movies.id, properties: { name: "Heat" } }, undefined, undefined, writer()),
      ),
    ).resolves.toMatchObject({ databaseId: movies.id });
    await expect(
      inTenant(() =>
        cp.updateItem(
          { databaseId: books.id, itemId: book.id, propertiesPatch: { name: "Dune II" } },
          undefined,
          undefined,
          writer(),
        ),
      ),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("writes a database that belongs to no app module as before, while every app module is off", async () => {
    const note = await inTenant(() =>
      cp.createItem({ databaseId: notes.id, properties: { name: "Open note" } }, undefined, undefined, writer()),
    );
    await expect(
      inTenant(() =>
        cp.updateItem(
          { databaseId: notes.id, itemId: note.id, propertiesPatch: { name: "Renamed" } },
          undefined,
          undefined,
          writer(),
        ),
      ),
    ).resolves.toMatchObject({ properties: { name: "Renamed" } });
    await expect(inTenant(() => cp.softDeleteItem(notes.id, note.id, undefined, writer()))).resolves.toBeDefined();
    await expect(inTenant(() => cp.restoreItem(notes.id, note.id, undefined, writer()))).resolves.toBeDefined();
  });

  it("is still told that an archived database is archived", async () => {
    const archived = await inTenant(() => cp.createDatabase({ name: "Old notes" }));
    await inTenant(() => cp.createProperty({ databaseId: archived.id, key: "name", name: "Name", type: "title" }));
    await inTenant(() => cp.archiveDatabase(archived.id));

    await expect(
      inTenant(() =>
        cp.createItem({ databaseId: archived.id, properties: { name: "Late" } }, undefined, undefined, writer()),
      ),
    ).rejects.toMatchObject({ status: 403, code: "database_archived" });
  });

  it("is refused an idempotent replay of a create once the app module is off", async () => {
    await setModules({ books: true });
    const input = { databaseId: books.id, properties: { name: "Dune" }, idempotencyKey: randomUUID() };
    await inTenant(() => cp.createItem(input, undefined, undefined, writer()));
    await setModules({ books: false });

    await expect(inTenant(() => cp.createItem(input, undefined, undefined, writer()))).rejects.toMatchObject(
      APP_MODULE_DISABLED,
    );
  });

  it("is refused a link unlink and a link relink of a Book, and the unlink succeeds once the app module is on", async () => {
    const book = await newItem(books, "Dune");
    // A broken link, so the unlink is the idempotent no-op that asks no agent for approval.
    await inTransaction((client) =>
      insertValueLink(client, {
        itemId: book.id,
        propertyKey: "name",
        ruleKey: "test",
        state: "broken",
        brokenBy: "user",
        brokenAt: new Date("2026-01-01T00:00:00Z"),
        sources: [],
      }),
    );
    const input = { itemId: book.id, propertyKey: "name" };
    const before = await snapshot();

    await expect(inTenant(() => cp.unlinkValue(input, writer()))).rejects.toMatchObject(APP_MODULE_DISABLED);
    await expect(inTenant(() => cp.relinkValue(input, undefined, writer()))).rejects.toMatchObject(APP_MODULE_DISABLED);
    expect(await snapshot()).toEqual(before);

    await setModules({ books: true });
    await expect(inTenant(() => cp.unlinkValue(input, writer()))).resolves.toMatchObject(input);
    // The link has no source that is alive, so a relink that passed the guard ends in the link's own conflict.
    await expect(inTenant(() => cp.relinkValue(input, undefined, writer()))).rejects.toMatchObject({
      status: 409,
      code: "value_link_conflict",
    });
  });
});

describe("a relink of a link on a relation into a closed database", () => {
  it("is refused when the target database of the relation is closed, and changes the edges once it is open", async () => {
    // Notes is open; Books is the target. The link holder inherits the book of a source note.
    await setModules({ books: true });
    const [holder, source, book] = [
      await newItem(notes, "Holder"),
      await newItem(notes, "Source"),
      await newItem(books, "Dune"),
    ];
    await inTenant(() =>
      cp.createRelation({ relationPropertyId: notesBook.id, callerItemId: source.id, targetItemId: book.id }),
    );
    await inTransaction((client) =>
      insertValueLink(client, {
        itemId: holder.id,
        propertyKey: "book",
        ruleKey: "test",
        state: "broken",
        brokenBy: "user",
        brokenAt: new Date("2026-01-01T00:00:00Z"),
        sources: [{ kind: "item", sourceItemId: source.id, sourcePropertyKey: "book" }],
      }),
    );
    await setModules({ books: false });
    const before = await snapshot();

    await expect(
      inTenant(() => cp.relinkValue({ itemId: holder.id, propertyKey: "book" }, undefined, person)),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
    expect(await snapshot()).toEqual(before);

    await setModules({ books: true });
    await inTenant(() => cp.relinkValue({ itemId: holder.id, propertyKey: "book" }, undefined, person));
    const holderEdges = (await snapshot()).edges.filter(
      (edge) => edge.item_a === holder.id || edge.item_b === holder.id,
    );
    expect(holderEdges).toHaveLength(1);
  });
});

interface ProjectedRequest {
  name: string;
  /** Makes the rows the request acts on as the system writer, and answers the check the gateway projects. */
  prepare: () => Promise<DestructiveOperationCheck>;
}

const PROJECTED_REQUESTS: ProjectedRequest[] = [
  {
    name: "an item.patch of a Book",
    prepare: async () => {
      const book = await newItem(books, "Dune");
      return { operation: "item.patch", input: { itemId: book.id, properties: { name: SECRET } } };
    },
  },
  {
    name: "a relation.put from a Person to a Movies/TV item",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      return {
        operation: "relation.put",
        input: { relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id },
      };
    },
  },
  {
    name: "a relation.put of a watchedWith edge from a Movies/TV item to a Person",
    prepare: async () => {
      const [heat, alice] = [await newItem(movies, "Heat"), await newItem(people, "Alice")];
      return {
        operation: "relation.put",
        input: { relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id },
      };
    },
  },
  {
    name: "a relation.set from a Person to a Movies/TV item",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      return {
        operation: "relation.set",
        input: { relationPropertyId: favorite.id, callerItemId: alice.id, targetItemId: heat.id },
      };
    },
  },
  {
    // With a project the writer's access check would answer `forbidden`, so the code shows who refused.
    name: "an item.delete of a Book by an agent project",
    prepare: async () => {
      const book = await newItem(books, "Dune");
      return { operation: "item.delete", input: { itemId: book.id }, agentProjectItemId };
    },
  },
  {
    name: "a relation.delete between a Person and a Movies/TV item by an agent project",
    prepare: async () => {
      const [alice, heat] = [await newItem(people, "Alice"), await newItem(movies, "Heat")];
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id }),
      );
      return {
        operation: "relation.delete",
        input: { relationPropertyId: watched.id, callerItemId: alice.id, targetItemId: heat.id },
        agentProjectItemId,
      };
    },
  },
  {
    name: "a link.unlink of an active link of a Book by an agent project",
    prepare: async () => {
      const book = await newItem(books, "Dune");
      await inTransaction((client) =>
        insertValueLink(client, { itemId: book.id, propertyKey: "name", ruleKey: "test", sources: [] }),
      );
      return { operation: "link.unlink", input: { itemId: book.id, propertyKey: "name" }, agentProjectItemId };
    },
  },
];

describe("the approval projection of a request for a closed database", () => {
  // The gateway projects an agent run's request in a transaction of its own, after the write's own guard has passed
  // in another, so the projection has to answer for a closed database itself. Without its check an item.patch or a
  // relation.put would be stored for approval, and the access check would refuse the others with `forbidden`.
  it.each(PROJECTED_REQUESTS)(
    "refuses $name with app_module_disabled while its app module is off, and projects it once it is on",
    async ({ prepare }) => {
      const check = await prepare();

      await expect(
        inTransaction((client) => computeDestructiveResourceProjection(client, check)),
      ).rejects.toMatchObject(APP_MODULE_DISABLED);

      await setModules(ALL_ON);
      await expect(
        inTransaction((client) => computeDestructiveResourceProjection(client, check)),
      ).resolves.toMatchObject({ snapshot: { sha256: expect.any(String) } });
    },
  );
});

describe("the system writer and what an allowed write causes", () => {
  it("does not refuse the system writer while every app module is off", async () => {
    const book = await newItem(books, "Dune");
    const heat = await newItem(movies, "Heat");
    const alice = await newItem(people, "Alice");

    await expect(
      inTenant(() => cp.updateItem({ databaseId: books.id, itemId: book.id, propertiesPatch: { name: "Dune II" } })),
    ).resolves.toMatchObject({ properties: { name: "Dune II" } });
    await expect(
      inTenant(() =>
        cp.createRelation({ relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id }),
      ),
    ).resolves.toBeDefined();
    await expect(inTenant(() => cp.softDeleteItem(books.id, book.id))).resolves.toBeDefined();
    await expect(inTenant(() => cp.restoreItem(books.id, book.id))).resolves.toBeDefined();
  });

  it.each([{ moviesOn: true }, { moviesOn: false }])(
    "deletes a Person linked by watchedWith and removes its edges when permanently purged, movies on: $moviesOn",
    async ({ moviesOn }) => {
      await setModules({ movies: moviesOn });
      const [heat, alice] = [await newItem(movies, "Heat"), await newItem(people, "Alice")];
      await inTenant(() =>
        cp.createRelation({ relationPropertyId: watchedWith.id, callerItemId: heat.id, targetItemId: alice.id }),
      );
      const edgesOf = async () =>
        (await snapshot()).edges.filter((edge) => edge.item_a === alice.id || edge.item_b === alice.id);
      expect(await edgesOf()).toHaveLength(1);

      await expect(inTenant(() => cp.softDeleteItem(people.id, alice.id, undefined, person))).resolves.toMatchObject({
        id: alice.id,
        deletedAt: expect.any(String),
      });
      // The Trash keeps the edges of a trashed item.
      expect(await edgesOf()).toHaveLength(1);

      const purged = await inTenant(() => cp.purgeExpiredTrashSubtree(alice.id, new Date(Date.now() + 60_000)));
      expect(purged.purgedItemIds).toEqual([alice.id]);
      expect(await edgesOf()).toEqual([]);
      expect((await snapshot()).items.map((item) => item.id)).toContain(heat.id);
    },
  );
});

describe("the tenant of the write", () => {
  it("is not opened by the switch of another tenant", async () => {
    const otherTenant = await createTestTenant(adminPool);
    await runInTenant(otherTenant, () => seedSystem(dataPool, createViewTypeRegistry()));
    const otherBooks = await runInTenant(otherTenant, () =>
      withTransaction(dataPool, async (client) => {
        const database = await getDatabaseByModuleId(client, BOOKS_MODULE_ID);
        if (!database) throw new Error("The other tenant has no Books database");
        return database;
      }),
    );
    const write = (tenant: string, databaseId: string) =>
      runInTenant(tenant, () =>
        cp.createItem({ databaseId, properties: { name: "Dune" } }, undefined, undefined, person),
      );

    await runInTenant(otherTenant, () => setAppModulesForTest(dataPool, { books: true }));

    await expect(write(tenantId, books.id)).rejects.toMatchObject(APP_MODULE_DISABLED);
    await expect(write(otherTenant, otherBooks.id)).resolves.toMatchObject({ databaseId: otherBooks.id });

    await setModules({ books: true });
    await runInTenant(otherTenant, () => setAppModulesForTest(dataPool, { books: false }));
    await expect(write(tenantId, books.id)).resolves.toMatchObject({ databaseId: books.id });
    await expect(write(otherTenant, otherBooks.id)).rejects.toMatchObject(APP_MODULE_DISABLED);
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
  const done = inTenant(() =>
    withTransaction(dataPool, async (client) => {
      await work(client);
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
    }),
  );
  const pid = await Promise.race([held, done]);
  if (typeof pid !== "number") throw new Error("The transaction ended before it could be held");
  return { pid, release, done };
}

describe("the switch row a write holds", () => {
  it("makes a PATCH disabling the app module wait for a write that passed the guard, then completes after the write committed", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    // The production update on the held connection: the guard has passed once it returns.
    const write = await holdTransaction((client) =>
      updateItemWithClient(
        client,
        { databaseId: books.id, itemId: book.id, propertiesPatch: { name: "Dune II" } },
        { writer: person },
      ),
    );
    const patch = setModules({ books: false });

    try {
      expect(await waitUntilBlockedBy(write.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      write.release();
    }
    await Promise.all([write.done, patch]);

    expect((await snapshot()).items.find((item) => item.id === book.id)?.properties).toMatchObject({
      name: "Dune II",
    });
    await expect(
      inTenant(() =>
        cp.updateItem(
          { databaseId: books.id, itemId: book.id, propertiesPatch: { name: "Late" } },
          undefined,
          undefined,
          person,
        ),
      ),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("makes a write wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    const disabling = await holdTransaction((client) => setAppModules(client, { books: false }));
    const before = await snapshot();
    const write = inTenant(() =>
      cp.updateItem(
        { databaseId: books.id, itemId: book.id, propertiesPatch: { name: "Dune II" } },
        undefined,
        undefined,
        person,
      ),
    );
    const outcome = write.then(
      () => undefined,
      (error: unknown) => error,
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

/**
 * A write the person requests to something that hangs under a Book: the trash of a subpage of it (an item of the Pages
 * database) and a new item of an inline database it owns. `prepare` makes a fresh target and answers the write.
 */
const HANGING_UNDER_A_BOOK = [
  {
    name: "a subpage of a Book",
    prepare: async (book: ItemRow): Promise<(client: PoolClient) => Promise<unknown>> => {
      const created = await inTenant(() =>
        createDocStore(dataPool).createSubpage({ parent: { itemId: book.id }, title: `Notes ${randomUUID()}` }, "user"),
      );
      const subpageId = created.pages[0]?.pageItemId;
      if (subpageId === undefined) throw new Error("The subpage was not created");
      const subpage = await inTenant(() => cp.findItem(subpageId));
      if (!subpage) throw new Error("The subpage was not found");
      return (client) =>
        itemDeleteWithClient(client, subpage.databaseId, subpage.id, {
          queueAffinity: createActionQueueAffinity(),
          writer: person,
        });
    },
  },
  {
    name: "an item of an inline database below a Book",
    prepare: async (book: ItemRow): Promise<(client: PoolClient) => Promise<unknown>> => {
      const inline = await inTenant(async () => {
        const database = await cp.createDatabase({ name: `Inline ${randomUUID()}`, parentItemId: book.id });
        await cp.createProperty({ databaseId: database.id, key: "name", name: "Name", type: "title" });
        return database;
      });
      return (client) =>
        createItemWithClient(
          client,
          { databaseId: inline.id, properties: { name: "Held" } },
          { writer: person, queueAffinity: createActionQueueAffinity() },
        );
    },
  },
] as const;

describe.each(HANGING_UNDER_A_BOOK)("the switch rows a write to $name holds", ({ prepare }) => {
  it("makes a PATCH disabling the app module wait for a write that passed the guard, and refuses the next write", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    const [held, later] = [await prepare(book), await prepare(book)];
    const write = await holdTransaction((client) => held(client));
    const patch = setModules({ books: false });

    try {
      expect(await waitUntilBlockedBy(write.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      write.release();
    }
    await Promise.all([write.done, patch]);

    await expect(inTransaction((client) => later(client))).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("makes a write wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    const write = await prepare(book);
    const disabling = await holdTransaction((client) => setAppModules(client, { books: false }));
    const before = await snapshot();
    const outcome = inTransaction((client) => write(client)).then(
      () => undefined,
      (error: unknown) => error,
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

/** How many databases hang under the item as inline databases, whatever their state. */
async function inlineDatabaseCountOf(hostItemId: string): Promise<number> {
  const { rows } = await adminPool.query<{ count: string }>(
    "SELECT count(*) AS count FROM databases WHERE tenant_id = $1 AND parent_item_id = $2",
    [tenantId, hostItemId],
  );
  return Number(rows[0]?.count);
}

// A database the person creates below an item (`database.create` with a `parentItemId`) is a write to what the item
// hides, though it writes no row of the item: the guard names the item the request gave and takes the switch rows.
describe("the switch rows a database created below a Book holds", () => {
  it("makes a PATCH disabling the app module wait for a request that passed the guard, and refuses the next one", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    const write = await holdTransaction((client) => assertItemHostAppModuleOpen(client, book.id));
    const patch = setModules({ books: false });

    try {
      expect(await waitUntilBlockedBy(write.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      write.release();
    }
    await Promise.all([write.done, patch]);

    await expect(
      inTenant(() => cp.createDatabase({ name: `Inline ${randomUUID()}`, parentItemId: book.id })),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
    expect(await inlineDatabaseCountOf(book.id)).toBe(0);
  });

  it("makes a request wait for a PATCH disabling the app module, then refuses it and creates nothing", async () => {
    await setModules({ books: true });
    const book = await newItem(books, "Dune");
    const disabling = await holdTransaction((client) => setAppModules(client, { books: false }));
    const outcome = inTenant(() => cp.createDatabase({ name: `Inline ${randomUUID()}`, parentItemId: book.id })).then(
      () => undefined,
      (error: unknown) => error,
    );

    try {
      expect(await waitUntilBlockedBy(disabling.pid, LOCK_PATIENCE_MS)).toBe(true);
    } finally {
      disabling.release();
    }
    await disabling.done;

    expect(await outcome).toMatchObject(APP_MODULE_DISABLED);
    expect(await inlineDatabaseCountOf(book.id)).toBe(0);
  });
});
