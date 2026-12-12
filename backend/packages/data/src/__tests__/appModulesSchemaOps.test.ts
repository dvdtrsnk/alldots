import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import type { DatabaseCreatePropertyInput } from "../chokePoint/databaseOps.js";
import { createDatabase, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { readSchemaState } from "../testSupport/schemaStateFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, PropertyRow, ViewRow } from "../types.js";

// The schema operations of the choke point (database, property, view and option reads and writes) for the readers it
// is given: a closed database answers a read as a database that does not exist, whoever reads, and refuses a write
// requested through a reader with 403 `app_module_disabled`, changing nothing. A call without a reader is the system
// writer's and is never refused. A switch goes through the production route (`PATCH /api/app-modules`), except where a
// test keeps the switch transaction open and calls the store inside it; a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
const SECRET = "Shelf note of a closed database";
/** How long a change that must wait for a lock is given to show up as blocked in Postgres. */
const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;

const PERSON: DatabaseReader = PERSON_READER;
const EXTERNAL: DatabaseReader = { externalClient: true };

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let books: DatabaseRow;
let movies: DatabaseRow;
let people: DatabaseRow;
let notes: DatabaseRow;
let shelfNote: PropertyRow;
let notesTopic: PropertyRow;
let status: PropertyRow;
let shelfView: ViewRow;
let notesView: ViewRow;
let agentProject: DatabaseReader;
let counter = 0;

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  inTenant(() => setAppModulesForTest(dataPool, modules));
const uniqueName = (prefix: string): string => `${prefix} ${(counter += 1)}`;
const uniqueKey = (prefix: string): string => `${prefix}${(counter += 1)}`;
const schemaState = () => readSchemaState(adminPool, tenantId);

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

/** A relation between People and Movies/TV, written as the system writer: the People side and the Movies/TV side. */
async function relationPair(): Promise<{ people: PropertyRow; movies: PropertyRow }> {
  const created = await inTenant(() =>
    cp.createRelationProperty({
      sourceDatabaseId: people.id,
      key: uniqueKey("saw"),
      name: "Saw",
      targetDatabaseId: movies.id,
      cardinality: "many_to_many",
      inverse: { key: uniqueKey("seenBy"), name: "Seen by", locked: false },
    }),
  );
  if (!created.inverseProperty) throw new Error("The relation has no inverse side");
  return { people: created.property, movies: created.inverseProperty };
}

/** A relation property of a database that is being created, pointing into `target`. */
const relationInto = (target: DatabaseRow): Extract<DatabaseCreatePropertyInput, { type: "relation" }> => ({
  key: uniqueKey("saw"),
  name: "Saw",
  type: "relation",
  targetDatabaseId: target.id,
  cardinality: "many_to_many",
});

/** A database that belongs to the Books app module without being a system database, so it can be archived. */
const booksOwnedDatabase = (): Promise<DatabaseRow> =>
  inTransaction((client) =>
    createDatabase(client, { name: uniqueName("Reading list"), ownerModuleId: BOOKS_MODULE_ID }),
  );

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
  people = await systemDatabase(PEOPLE_MODULE_ID);
  // The schemas of the system databases are locked; the admin pool unlocks them so the properties below are created
  // through the choke point.
  await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [books.id, movies.id, people.id],
  ]);
  shelfNote = await inTenant(() =>
    cp.createProperty({ databaseId: books.id, key: "shelfNote", name: SECRET, type: "text" }),
  );
  const seededStatus = await inTenant(() => cp.getPropertyByKey(books.id, "status"));
  if (!seededStatus) throw new Error("Books has no status property");
  status = seededStatus;
  shelfView = await inTenant(() => cp.createView({ databaseId: books.id, type: "table", name: SECRET }));
  notes = await inTenant(() => cp.createDatabase({ name: "Notes" }));
  await inTenant(() => cp.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" }));
  notesTopic = await inTenant(() =>
    cp.createProperty({ databaseId: notes.id, key: "topic", name: "Topic", type: "text" }),
  );
  notesView = await inTenant(() => cp.createView({ databaseId: notes.id, type: "table", name: "All notes" }));
  agentProject = await inTenant(() => createTestProjectItem(dataPool));
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
});

interface ReadCase {
  name: string;
  /** What a closed object answers: the not-found of the object the call names. */
  missing: { resource: string };
  read: (reader: DatabaseReader) => Promise<unknown>;
}

const READS: ReadCase[] = [
  {
    name: "getDatabase",
    missing: { resource: "database" },
    read: (reader) => inTenant(() => cp.getDatabase(books.id, reader)),
  },
  {
    name: "listProperties",
    missing: { resource: "database" },
    read: (reader) => inTenant(() => cp.listProperties(books.id, reader)),
  },
  {
    name: "getProperty",
    missing: { resource: "property" },
    read: (reader) => inTenant(() => cp.getProperty(shelfNote.id, reader)),
  },
  {
    name: "findPropertiesByKey",
    missing: { resource: "database" },
    read: (reader) => inTenant(() => cp.findPropertiesByKey(books.id, "shelfNote", undefined, reader)),
  },
  {
    name: "getView",
    missing: { resource: "view" },
    read: (reader) => inTenant(() => cp.getView(shelfView.id, reader)),
  },
];

describe.each([
  { reader: "the signed-in person", get: () => PERSON },
  { reader: "an external client", get: () => EXTERNAL },
  { reader: "an agent's project", get: () => agentProject },
])("the schema reads of $reader", ({ get }) => {
  it.each(READS)(
    "answers $name of a closed database as a missing object, and serves it once the app module is on",
    async ({ read, missing }) => {
      const refusal = await read(get()).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(NotFoundError);
      expect(refusal).toMatchObject({ status: 404, code: "not_found", details: missing });
      expect(String(Reflect.get(Object(refusal), "message"))).not.toContain(SECRET);

      await setModules({ books: true });
      await expect(read(get())).resolves.toBeTruthy();
    },
  );

  it("answers the reads of a database of no app module while every app module is off", async () => {
    const reader = get();
    await expect(inTenant(() => cp.getDatabase(notes.id, reader))).resolves.toMatchObject({ id: notes.id });
    await expect(inTenant(() => cp.listProperties(notes.id, reader))).resolves.toHaveLength(2);
    await expect(inTenant(() => cp.getProperty(notesTopic.id, reader))).resolves.toMatchObject({ id: notesTopic.id });
    await expect(inTenant(() => cp.findPropertiesByKey(notes.id, "topic", undefined, reader))).resolves.toHaveLength(1);
    await expect(inTenant(() => cp.getView(notesView.id, reader))).resolves.toMatchObject({ id: notesView.id });
  });
});

describe("the database read of a closed database", () => {
  it("is the answer a random database id gets", async () => {
    for (const reader of [PERSON, EXTERNAL, agentProject]) {
      const answerOf = async (databaseId: string) => {
        const error = await inTenant(() => cp.getDatabase(databaseId, reader)).then(
          () => undefined,
          (rejection: unknown) => rejection,
        );
        if (!(error instanceof NotFoundError)) throw new Error("Expected a NotFoundError");
        return JSON.stringify({ message: error.message, details: error.details }).replaceAll(databaseId, "<id>");
      };

      expect(await answerOf(books.id)).toBe(await answerOf(randomUUID()));
    }
  });
});

interface WriteCase {
  name: string;
  /** Makes the rows the write acts on as the system writer, which a disabled app module does not refuse. */
  prepare: () => Promise<(reader: DatabaseReader | undefined) => Promise<unknown>>;
}

const WRITES: WriteCase[] = [
  {
    name: "patchDatabase",
    prepare: async () => (reader) =>
      inTenant(() => cp.patchDatabase(books.id, { name: uniqueName("Shelf") }, undefined, undefined, reader)),
  },
  {
    name: "archiveDatabase",
    prepare: async () => {
      const database = await booksOwnedDatabase();
      return (reader) => inTenant(() => cp.archiveDatabase(database.id, undefined, reader));
    },
  },
  {
    name: "restoreDatabase",
    prepare: async () => {
      const database = await booksOwnedDatabase();
      await inTenant(() => cp.archiveDatabase(database.id));
      return (reader) => inTenant(() => cp.restoreDatabase(database.id, undefined, reader));
    },
  },
  {
    name: "createProperty",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.createProperty(
          { databaseId: books.id, key: uniqueKey("shelf"), name: "Shelf", type: "text" },
          undefined,
          reader,
        ),
      ),
  },
  {
    name: "createRelationProperty into the database",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.createRelationProperty(
          {
            sourceDatabaseId: people.id,
            key: uniqueKey("saw"),
            name: "Saw",
            targetDatabaseId: movies.id,
            cardinality: "many_to_many",
          },
          undefined,
          reader,
        ),
      ),
  },
  {
    name: "createRelationProperty in the database",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.createRelationProperty(
          {
            sourceDatabaseId: movies.id,
            key: uniqueKey("seenBy"),
            name: "Seen by",
            targetDatabaseId: people.id,
            cardinality: "many_to_many",
          },
          undefined,
          reader,
        ),
      ),
  },
  {
    name: "createDatabaseWithProperties with a relation property into the database",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.createDatabaseWithProperties(
          { name: uniqueName("Watch list") },
          "Name",
          [relationInto(movies)],
          undefined,
          reader,
        ),
      ),
  },
  {
    name: "updateProperty",
    prepare: async () => (reader) =>
      inTenant(() => cp.updateProperty(shelfNote.id, { name: uniqueName("Shelf note") }, undefined, reader)),
  },
  {
    name: "updateProperty of the property of an open database whose paired side is in the database",
    prepare: async () => {
      const pair = await relationPair();
      return (reader) =>
        inTenant(() => cp.updateProperty(pair.people.id, { name: uniqueName("Saw") }, undefined, reader));
    },
  },
  {
    name: "updatePropertyWithDatabase",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.updatePropertyWithDatabase(shelfNote.id, { name: uniqueName("Shelf note") }, undefined, reader),
      ),
  },
  {
    name: "deleteProperty",
    prepare: async () => {
      const property = await inTenant(() =>
        cp.createProperty({ databaseId: books.id, key: uniqueKey("temp"), name: "Temp", type: "text" }),
      );
      return (reader) => inTenant(() => cp.deleteProperty(property.id, undefined, reader));
    },
  },
  {
    name: "deleteProperty of the property of an open database whose paired side is in the database",
    prepare: async () => {
      const pair = await relationPair();
      return (reader) => inTenant(() => cp.deleteProperty(pair.people.id, undefined, reader));
    },
  },
  {
    name: "addPropertyOption",
    prepare: async () => (reader) =>
      inTenant(() => cp.addPropertyOption(status.id, { label: uniqueName("Reading") }, undefined, reader)),
  },
  {
    name: "updatePropertyOption",
    prepare: async () => {
      const option = await inTenant(() => cp.addPropertyOption(status.id, { label: uniqueName("Paused") }));
      return (reader) =>
        inTenant(() =>
          cp.updatePropertyOption(status.id, option.key, { label: uniqueName("Shelved") }, "en", undefined, reader),
        );
    },
  },
  {
    name: "removePropertyOption",
    prepare: async () => {
      const option = await inTenant(() => cp.addPropertyOption(status.id, { label: uniqueName("Dropped") }));
      return (reader) => inTenant(() => cp.removePropertyOption(status.id, option.key, undefined, reader));
    },
  },
  {
    name: "createView",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.createView(
          { databaseId: books.id, type: "table", name: uniqueName("Shelf view") },
          undefined,
          undefined,
          reader,
        ),
      ),
  },
  {
    name: "patchView",
    prepare: async () => (reader) =>
      inTenant(() =>
        cp.patchView({ id: shelfView.id, actor: { type: "user" }, name: uniqueName("Shelf view"), reader }),
      ),
  },
  {
    name: "deleteView",
    prepare: async () => {
      const view = await inTenant(() =>
        cp.createView({ databaseId: books.id, type: "table", name: uniqueName("Temp view") }),
      );
      return (reader) => inTenant(() => cp.deleteView({ id: view.id, actor: { type: "user" }, reader }));
    },
  },
];

describe.each([
  { reader: "the signed-in person", get: () => PERSON },
  { reader: "an external client", get: () => EXTERNAL },
])("the schema writes of $reader", ({ get }) => {
  it.each(WRITES)(
    "refuses $name on a closed database with app_module_disabled, changes nothing, and serves it once the app module is on",
    async ({ prepare }) => {
      const write = await prepare();
      const before = await schemaState();

      await expect(write(get())).rejects.toMatchObject(APP_MODULE_DISABLED);
      expect(await schemaState()).toEqual(before);

      await setModules({ books: true, movies: true });
      await write(get());
      expect(await schemaState()).not.toEqual(before);
    },
  );

  it("serves the schema writes of a database of no app module while every app module is off", async () => {
    const reader = get();
    await expect(
      inTenant(() => cp.patchDatabase(notes.id, { name: "Notes" }, undefined, undefined, reader)),
    ).resolves.toMatchObject({
      id: notes.id,
    });
    await expect(
      inTenant(() =>
        cp.createProperty(
          { databaseId: notes.id, key: uniqueKey("extra"), name: "Extra", type: "text" },
          undefined,
          reader,
        ),
      ),
    ).resolves.toMatchObject({ databaseId: notes.id });
    await expect(
      inTenant(() => cp.updateProperty(notesTopic.id, { name: uniqueName("Topic") }, undefined, reader)),
    ).resolves.toMatchObject({ property: { id: notesTopic.id } });
    await expect(
      inTenant(() =>
        cp.createView(
          { databaseId: notes.id, type: "table", name: uniqueName("Notes view") },
          undefined,
          undefined,
          reader,
        ),
      ),
    ).resolves.toMatchObject({ databaseId: notes.id });
  });
});

describe("a schema write to a database that does not exist", () => {
  // The person and an agent run carry the person's reader for these writes, which refuses a closed database and nothing
  // else: a database that does not exist is answered by the operation as it is without a reader.
  interface MissingCase {
    name: string;
    write: (reader: DatabaseReader | undefined, missingId: string) => Promise<unknown>;
  }

  const MISSING_WRITES: MissingCase[] = [
    {
      name: "createRelationProperty with a target that does not exist",
      write: (reader, missingId) =>
        inTenant(() =>
          cp.createRelationProperty(
            {
              sourceDatabaseId: notes.id,
              key: uniqueKey("ghost"),
              name: "Ghost",
              targetDatabaseId: missingId,
              cardinality: "many_to_many",
            },
            undefined,
            reader,
          ),
        ),
    },
    {
      name: "createRelationProperty with a source that does not exist",
      write: (reader, missingId) =>
        inTenant(() =>
          cp.createRelationProperty(
            {
              sourceDatabaseId: missingId,
              key: uniqueKey("ghost"),
              name: "Ghost",
              targetDatabaseId: notes.id,
              cardinality: "many_to_many",
            },
            undefined,
            reader,
          ),
        ),
    },
    {
      name: "createDatabaseWithProperties with a relation target that does not exist",
      write: (reader, missingId) =>
        inTenant(() =>
          cp.createDatabaseWithProperties(
            { name: uniqueName("Ghost list") },
            "Name",
            [{ ...relationInto(notes), targetDatabaseId: missingId }],
            undefined,
            reader,
          ),
        ),
    },
    {
      name: "createProperty",
      write: (reader, missingId) =>
        inTenant(() =>
          cp.createProperty(
            { databaseId: missingId, key: uniqueKey("ghost"), name: "Ghost", type: "text" },
            undefined,
            reader,
          ),
        ),
    },
    {
      name: "createView",
      write: (reader, missingId) =>
        inTenant(() =>
          cp.createView(
            { databaseId: missingId, type: "table", name: uniqueName("Ghost view") },
            undefined,
            undefined,
            reader,
          ),
        ),
    },
    {
      name: "patchDatabase",
      write: (reader, missingId) =>
        inTenant(() => cp.patchDatabase(missingId, { name: uniqueName("Ghost") }, undefined, undefined, reader)),
    },
    {
      name: "archiveDatabase",
      write: (reader, missingId) => inTenant(() => cp.archiveDatabase(missingId, undefined, reader)),
    },
    {
      name: "restoreDatabase",
      write: (reader, missingId) => inTenant(() => cp.restoreDatabase(missingId, undefined, reader)),
    },
  ];

  const answerOf = async (call: () => Promise<unknown>): Promise<string> => {
    const error = await call().then(
      () => undefined,
      (rejection: unknown) => rejection,
    );
    if (!(error instanceof Error)) throw new Error("Expected the write to fail");
    return JSON.stringify({
      name: error.name,
      status: Reflect.get(error, "status"),
      code: Reflect.get(error, "code"),
      message: error.message,
      details: Reflect.get(error, "details"),
    });
  };

  it.each(MISSING_WRITES)("answers $name for the person as it does without a reader", async ({ write }) => {
    const missingId = randomUUID();

    const withoutReader = await answerOf(() => write(undefined, missingId));

    expect(withoutReader).not.toContain("app_module_disabled");
    expect(await answerOf(() => write(PERSON, missingId))).toBe(withoutReader);
  });

  it("answers a relation property with a target that does not exist as a validation failure, and for an external client as a missing database", async () => {
    const missingId = randomUUID();
    const [creation] = MISSING_WRITES;

    await expect(creation?.write(PERSON, missingId)).rejects.toBeInstanceOf(ValidationError);
    await expect(creation?.write(PERSON, missingId)).rejects.toMatchObject({
      status: 400,
      code: "validation_failed",
      details: { field: "targetDatabaseId" },
    });
    await expect(creation?.write(EXTERNAL, missingId)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("the tenant of a schema operation", () => {
  it(
    "is not opened or closed by the switch of another tenant",
    async () => {
      const otherTenant = await createTestTenant(adminPool);
      await runInTenant(otherTenant, () => seedSystem(dataPool, createViewTypeRegistry()));
      const inOtherTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(otherTenant, fn);
      const otherBooks = await inOtherTenant(() =>
        withTransaction(dataPool, async (client) => {
          const database = await getDatabaseByModuleId(client, BOOKS_MODULE_ID);
          if (!database) throw new Error("The other tenant has no Books database");
          return database;
        }),
      );
      await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [otherBooks.id]);
      const otherShelfNote = await inOtherTenant(() =>
        cp.createProperty({ databaseId: otherBooks.id, key: "shelfNote", name: SECRET, type: "text" }),
      );
      const otherShelfView = await inOtherTenant(() =>
        cp.createView({ databaseId: otherBooks.id, type: "table", name: SECRET }),
      );

      interface Target {
        tenant: string;
        databaseId: string;
        propertyId: string;
        viewId: string;
      }
      const mine: Target = { tenant: tenantId, databaseId: books.id, propertyId: shelfNote.id, viewId: shelfView.id };
      const theirs: Target = {
        tenant: otherTenant,
        databaseId: otherBooks.id,
        propertyId: otherShelfNote.id,
        viewId: otherShelfView.id,
      };
      const WRITES_OF_TARGET: Array<(target: Target) => Promise<unknown>> = [
        ({ tenant, databaseId }) =>
          runInTenant(tenant, () =>
            cp.patchDatabase(databaseId, { name: uniqueName("Shelf") }, undefined, undefined, PERSON),
          ),
        ({ tenant, databaseId }) =>
          runInTenant(tenant, () =>
            cp.createProperty({ databaseId, key: uniqueKey("shelf"), name: "Shelf", type: "text" }, undefined, PERSON),
          ),
        ({ tenant, propertyId }) =>
          runInTenant(tenant, () =>
            cp.updateProperty(propertyId, { name: uniqueName("Shelf note") }, undefined, PERSON),
          ),
        ({ tenant, databaseId }) =>
          runInTenant(tenant, () =>
            cp.createView({ databaseId, type: "table", name: uniqueName("Shelf view") }, undefined, undefined, PERSON),
          ),
        ({ tenant, viewId }) =>
          runInTenant(tenant, () =>
            cp.patchView({ id: viewId, actor: { type: "user" }, name: uniqueName("Shelf view"), reader: PERSON }),
          ),
      ];
      const writesRefusedAndServed = async (refused: Target, served: Target): Promise<void> => {
        for (const write of WRITES_OF_TARGET) {
          await expect(write(refused)).rejects.toMatchObject(APP_MODULE_DISABLED);
          await expect(write(served)).resolves.toBeDefined();
        }
        await expect(
          runInTenant(refused.tenant, () => cp.getDatabase(refused.databaseId, PERSON)),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(
          runInTenant(served.tenant, () => cp.getDatabase(served.databaseId, PERSON)),
        ).resolves.toMatchObject({ id: served.databaseId });
      };

      await runInTenant(otherTenant, () => setAppModulesForTest(dataPool, { books: true }));
      await writesRefusedAndServed(mine, theirs);

      await setModules({ books: true });
      await runInTenant(otherTenant, () => setAppModulesForTest(dataPool, { books: false }));
      await writesRefusedAndServed(theirs, mine);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

describe("a call without a reader", () => {
  it.each(WRITES)("is never refused by the app module: $name", async ({ prepare }) => {
    const write = await prepare();
    const before = await schemaState();

    await write(undefined);

    expect(await schemaState()).not.toEqual(before);
  });
});

describe("a database of an app module that is on", () => {
  it("refuses a schema write that names a database of another app module that is off", async () => {
    await setModules({ books: true });

    await expect(
      inTenant(() =>
        cp.createRelationProperty(
          {
            sourceDatabaseId: books.id,
            key: uniqueKey("sawBy"),
            name: "Saw by",
            targetDatabaseId: movies.id,
            cardinality: "many_to_many",
          },
          undefined,
          PERSON,
        ),
      ),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });
});

/** Whether a backend is waiting for a lock that a transaction of the backend `blockerPid` holds. */
async function waitingFor(blockerPid: number): Promise<number | undefined> {
  const { rows } = await adminPool.query<{ pid: number }>(
    "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
    [blockerPid],
  );
  return rows[0]?.pid;
}

/** Polls until a backend waits for a lock of `blockerPid` and answers it; `undefined` once `patienceMs` ran out. */
async function waiterOf(blockerPid: number, patienceMs: number): Promise<number | undefined> {
  const deadline = Date.now() + patienceMs;
  while (Date.now() < deadline) {
    const pid = await waitingFor(blockerPid);
    if (pid !== undefined) return pid;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return undefined;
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

describe("the switch row a schema write holds", () => {
  it("makes a PATCH disabling the app module wait for a schema write that passed the guard, then completes after the write committed", async () => {
    await setModules({ books: true });
    // The write passes the guard, then waits for the database row this transaction holds.
    const holder = await holdTransaction((client) =>
      client.query("SELECT id FROM databases WHERE id = $1 FOR UPDATE", [books.id]),
    );
    const write = inTenant(() =>
      cp.patchDatabase(books.id, { name: "Written under the guard" }, undefined, undefined, PERSON),
    );
    const outcome = write.then(
      () => undefined,
      (error: unknown) => error,
    );

    let patch: Promise<void> | undefined;
    try {
      const writePid = await waiterOf(holder.pid, LOCK_PATIENCE_MS);
      expect(writePid).toBeDefined();
      patch = setModules({ books: false });
      expect(await waiterOf(writePid ?? 0, LOCK_PATIENCE_MS)).toBeDefined();
    } finally {
      holder.release();
    }
    await Promise.all([holder.done, patch]);

    expect(await outcome).toBeUndefined();
    expect((await inTenant(() => cp.getDatabase(books.id)))?.name).toBe("Written under the guard");
    await expect(
      inTenant(() => cp.patchDatabase(books.id, { name: "Late" }, undefined, undefined, PERSON)),
    ).rejects.toMatchObject(APP_MODULE_DISABLED);
  });

  it("makes a schema write wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    await setModules({ books: true });
    const disabling = await holdTransaction((client) => setAppModules(client, { books: false }));
    const before = await schemaState();
    const write = inTenant(() =>
      cp.createProperty(
        { databaseId: books.id, key: uniqueKey("late"), name: "Late", type: "text" },
        undefined,
        PERSON,
      ),
    );
    const outcome = write.then(
      () => undefined,
      (error: unknown) => error,
    );

    try {
      expect(await waiterOf(disabling.pid, LOCK_PATIENCE_MS)).toBeDefined();
    } finally {
      disabling.release();
    }
    await disabling.done;

    expect(await outcome).toMatchObject(APP_MODULE_DISABLED);
    expect(await schemaState()).toEqual(before);
  });
});
