import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  createTenantZeroUser,
  getTenantZeroId,
  getTestPool,
  inTenantZero,
  readSchemaState,
  resetDatabase,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import {
  ApprovalRequiredError,
  createAgentRun,
  createChokePoint,
  createViewTypeRegistry,
  decideAndEnqueueApprovalRequest,
  getApprovalRequest,
  getDatabaseByModuleId,
  isGenericOperationApprovalRequestPayload,
  seedSystem,
  withTransaction,
  type AppModuleKey,
  type Actor,
  type ChokePoint,
  type CollectionMetadataResolver,
  type DatabaseRow,
  type PropertyRow,
  type ViewRow,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor, type GenericOperationName } from "@alldots/shared";
import { createGenericOperationGateway, replayApprovedGenericOperation } from "../genericOperationGateway.js";

// What an agent run, an external `/mcp` client and the signed-in person are told by the schema operations of a
// database of a disabled app module, through the generic operation gateway the AgentTool, MCP and REST composition
// roots share: the reads answer as for a database that does not exist, a requested write is refused with 403
// `app_module_disabled` and changes nothing. The switches are written by the production route; a new tenant starts
// with every app module off.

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
const SEEDING_TEST_TIMEOUT_MS = 120_000;
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
const SECRET = "Shelf note of a closed database";
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };

let pool: Pool;
let chokePoint: ChokePoint;
let books: DatabaseRow;
let movies: DatabaseRow;
let people: DatabaseRow;
let notes: DatabaseRow;
let userId: string;
let agent: AuthenticatedActor;
let shelfNote: PropertyRow;
let notesProperty: PropertyRow;
let shelfView: ViewRow;
let notesView: ViewRow;
let counter = 0;

const gateway = () => createGenericOperationGateway(pool, metadataResolver);

/** `/mcp` on the user's own token: no run credential, so no project, and the external-client marker. */
const external = (): AuthenticatedActor => ({ userId, externalClient: true });

/** A REST session of the signed-in person, as `restActor` makes it. */
const person = (): AuthenticatedActor => ({ userId, restSession: true });

const ACTORS = [
  { reader: "an agent run", actor: (): AuthenticatedActor => agent },
  { reader: "an external client", actor: external },
  { reader: "the signed-in person", actor: person },
];

const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  inTenantZero(() => setAppModulesForTest(pool, modules));

const uniqueKey = (prefix: string): string => `${prefix}${(counter += 1)}`;

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTenantZero(() => withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

interface Shape {
  name: string;
  status: unknown;
  code: unknown;
  message: string;
  details: unknown;
}

type Answer = { ok: unknown } | { error: Shape };

async function attempt(call: () => Promise<unknown>): Promise<Answer> {
  try {
    return { ok: await call() };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      error: {
        name: error.name,
        status: Reflect.get(error, "status"),
        code: Reflect.get(error, "code"),
        message: error.message,
        details: Reflect.get(error, "details"),
      },
    };
  }
}

/** The answer with the ids it names replaced, so an answer about a closed object compares with one about a missing one. */
function masked(answer: Answer, ...ids: string[]): string {
  return ids.reduce((text, id) => text.replaceAll(id, "<id>"), JSON.stringify(answer));
}

const invoke = (operation: GenericOperationName, actor: AuthenticatedActor, input: unknown) =>
  gateway().invoke(operation, actor, ALL_CAPABILITIES, input);

async function approvalRequestCount(): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    "SELECT count(*) AS count FROM approval_requests WHERE tenant_id = $1",
    [getTenantZeroId()],
  );
  return Number(rows[0]?.count);
}

beforeAll(async () => {
  pool = getTestPool();
  chokePoint = createChokePoint(pool);
  await resetDatabase(pool);
  await inTenantZero(() => seedSystem(pool, createViewTypeRegistry()));
  userId = (await createTenantZeroUser(pool)).id;
  books = await systemDatabase("books");
  movies = await systemDatabase("movies");
  people = await systemDatabase("people");
  const projects = await systemDatabase("projects");
  // The schemas of the system databases are locked; the admin pool unlocks them so the properties below are created
  // through the choke point.
  await pool.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [
    [books.id, movies.id, people.id],
  ]);
  await inTenantZero(async () => {
    const projectItemId = (await chokePoint.createItem({ databaseId: projects.id, properties: {} })).id;
    const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "schema operations" });
    agent = { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
    shelfNote = await chokePoint.createProperty({ databaseId: books.id, key: "shelfNote", name: SECRET, type: "text" });
    shelfView = await chokePoint.createView({ databaseId: books.id, type: "table", name: SECRET });
    notes = await chokePoint.createDatabase({ name: "Notes" });
    await chokePoint.createProperty({ databaseId: notes.id, key: "name", name: "Name", type: "title" });
    notesProperty = await chokePoint.createProperty({
      databaseId: notes.id,
      key: "topic",
      name: "Topic",
      type: "text",
    });
    notesView = await chokePoint.createView({ databaseId: notes.id, type: "table", name: "All notes" });
  });
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await pool?.end();
});

interface Target {
  databaseId: string;
  propertyId: string;
  viewId: string;
}

interface ReadCase {
  operation: GenericOperationName;
  input: (target: Target) => unknown;
}

const READS: ReadCase[] = [
  { operation: "database.get", input: ({ databaseId }) => ({ databaseId }) },
  { operation: "property.list", input: ({ databaseId }) => ({ databaseId }) },
  { operation: "property.get", input: ({ propertyId }) => ({ propertyId }) },
  { operation: "property.getByKey", input: ({ databaseId }) => ({ databaseId, key: "shelfNote" }) },
  { operation: "view.get", input: ({ viewId }) => ({ viewId }) },
];

describe.each(ACTORS)("the schema reads of $reader", ({ actor }) => {
  it.each(READS)(
    "answers $operation of a closed database as for a database that does not exist, and as before once its app module is on",
    async ({ operation, input }) => {
      await inTenantZero(async () => {
        const closedTarget = { databaseId: books.id, propertyId: shelfNote.id, viewId: shelfView.id };
        const missingTarget = { databaseId: randomUUID(), propertyId: randomUUID(), viewId: randomUUID() };

        const closed = await attempt(() => invoke(operation, actor(), input(closedTarget)));
        const missing = await attempt(() => invoke(operation, actor(), input(missingTarget)));

        expect(masked(closed, ...Object.values(closedTarget))).toBe(masked(missing, ...Object.values(missingTarget)));
        expect(JSON.stringify(closed)).not.toContain(SECRET);

        await setModules({ books: true });
        const open = await attempt(() => invoke(operation, actor(), input(closedTarget)));
        expect(open).toHaveProperty("ok");
        expect(JSON.stringify(open)).toContain(operation === "database.get" ? books.id : SECRET);
      });
    },
  );

  // A relation property of an open database that points into a closed one does not exist for the reader, as it is
  // not in the schema.
  it("lists no relation property that points into a closed database, and lists it once its app module is on", async () => {
    await inTenantZero(async () => {
      const pointing = (
        await chokePoint.createRelationProperty({
          sourceDatabaseId: people.id,
          key: uniqueKey("saw"),
          name: "Saw",
          targetDatabaseId: movies.id,
          cardinality: "many_to_many",
        })
      ).property;
      const listed = async () => (await invoke("property.list", actor(), { databaseId: people.id })) as PropertyRow[];

      expect((await listed()).map((property) => property.id)).not.toContain(pointing.id);
      await expect(invoke("property.get", actor(), { propertyId: pointing.id })).rejects.toMatchObject({
        status: 404,
      });

      await setModules({ movies: true });
      expect((await listed()).map((property) => property.id)).toContain(pointing.id);
    });
  });

  // `view.list` lists the curated views, which belong to no database, so it names no view of a closed database.
  it("lists no view of a closed database in view.list", async () => {
    await inTenantZero(async () => {
      const listed = (await invoke("view.list", actor(), { limit: 200 })) as { items: ViewRow[] };

      expect(listed.items.map((view) => view.id)).not.toContain(shelfView.id);
      expect(listed.items.every((view) => view.databaseId === null)).toBe(true);
    });
  });

  it("is served the schema operations of a database that no app module owns while every app module is off", async () => {
    await inTenantZero(async () => {
      await expect(invoke("database.get", actor(), { databaseId: notes.id })).resolves.toMatchObject({ id: notes.id });
      const listed = (await invoke("property.list", actor(), { databaseId: notes.id })) as PropertyRow[];
      expect(listed.map((property) => property.id)).toContain(notesProperty.id);
      await expect(invoke("property.get", actor(), { propertyId: notesProperty.id })).resolves.toMatchObject({
        id: notesProperty.id,
      });
      await expect(invoke("property.getByKey", actor(), { databaseId: notes.id, key: "topic" })).resolves.toHaveLength(
        1,
      );
      await expect(invoke("view.get", actor(), { viewId: notesView.id })).resolves.toMatchObject({ id: notesView.id });
    });
  });
});

type Served = "result" | "forbidden";

interface WriteCase {
  name: string;
  operation: GenericOperationName;
  /**
   * Makes the rows the write acts on as the system writer, which a disabled app module does not refuse, and answers
   * the input. `writer` owns a view it makes, as an agent run may write only a view it created.
   */
  prepare: (writer: Actor) => Promise<unknown>;
  /**
   * What the call ends in once the app module is on: the answer, or the refusal the operation always gave (a system
   * database is never archived). An agent run's destructive operation waits for approval instead of an answer.
   */
  served: Served;
}

const WRITES: WriteCase[] = [
  {
    name: "patching the database",
    operation: "database.patch",
    prepare: async () => ({ databaseId: books.id, patch: { name: uniqueKey("Shelf") } }),
    served: "result",
  },
  {
    // A system database is never archived: the app module's refusal comes first, and is the operation's own after.
    name: "archiving the system database",
    operation: "database.archive",
    prepare: async () => ({ databaseId: books.id }),
    served: "forbidden",
  },
  {
    name: "archiving a database of the app module",
    operation: "database.archive",
    prepare: async () => ({ databaseId: (await readingList()).id }),
    served: "result",
  },
  {
    name: "restoring an archived database of the app module",
    operation: "database.restore",
    prepare: async () => {
      const archived = await readingList();
      await inTenantZero(() => chokePoint.archiveDatabase(archived.id));
      return { databaseId: archived.id };
    },
    served: "result",
  },
  {
    name: "creating a property",
    operation: "property.create",
    prepare: async () => ({ databaseId: books.id, key: uniqueKey("shelf"), name: "Shelf", type: "text" }),
    served: "result",
  },
  {
    name: "creating a relation property into the database",
    operation: "property.create",
    prepare: async () => ({
      databaseId: people.id,
      key: uniqueKey("saw"),
      name: "Saw",
      type: "relation",
      targetDatabaseId: movies.id,
      cardinality: "many_to_many",
      locked: false,
    }),
    served: "result",
  },
  {
    name: "creating a relation property in the database",
    operation: "property.create",
    prepare: async () => ({
      databaseId: movies.id,
      key: uniqueKey("seenBy"),
      name: "Seen by",
      type: "relation",
      targetDatabaseId: people.id,
      cardinality: "many_to_many",
      locked: false,
    }),
    served: "result",
  },
  {
    name: "patching a property",
    operation: "property.patch",
    prepare: async () => ({
      propertyId: (
        await inTenantZero(() =>
          chokePoint.createProperty({ databaseId: books.id, key: uniqueKey("temp"), name: "Temp", type: "text" }),
        )
      ).id,
      patch: { name: uniqueKey("Shelf note ") },
    }),
    served: "result",
  },
  {
    name: "patching the property of an open database whose paired side is in the database",
    operation: "property.patch",
    prepare: async () => ({ propertyId: (await relationPair()).people.id, patch: { name: uniqueKey("Seen ") } }),
    served: "result",
  },
  {
    name: "deleting a property",
    operation: "property.delete",
    prepare: async () => ({
      propertyId: (
        await inTenantZero(() =>
          chokePoint.createProperty({ databaseId: books.id, key: uniqueKey("temp"), name: "Temp", type: "text" }),
        )
      ).id,
    }),
    served: "result",
  },
  {
    name: "deleting the property of an open database whose paired side is in the database",
    operation: "property.delete",
    prepare: async () => ({ propertyId: (await relationPair()).people.id }),
    served: "result",
  },
  {
    name: "creating a view",
    operation: "view.create",
    prepare: async () => ({ databaseId: books.id, type: "table", name: uniqueKey("Shelf view ") }),
    served: "result",
  },
  {
    name: "patching a view",
    operation: "view.patch",
    prepare: async (writer) => ({
      viewId: (
        await inTenantZero(() =>
          chokePoint.createView({ databaseId: books.id, type: "table", name: uniqueKey("Temp ") }, writer),
        )
      ).id,
      patch: { name: uniqueKey("Shelf view ") },
    }),
    served: "result",
  },
  {
    name: "deleting a view",
    operation: "view.delete",
    prepare: async (writer) => ({
      viewId: (
        await inTenantZero(() =>
          chokePoint.createView({ databaseId: books.id, type: "table", name: uniqueKey("Temp ") }, writer),
        )
      ).id,
    }),
    served: "result",
  },
];

/** A database the Books app module owns that is not a system database, so it can be archived. */
const readingList = (): Promise<DatabaseRow> =>
  inTenantZero(() => chokePoint.createDatabase({ name: uniqueKey("Reading list "), ownerModuleId: "books" }));

/** The identity a view is written under: an agent run's project, or the person. */
function writerOf(actor: AuthenticatedActor): Actor {
  return actor.agentProjectItemId !== undefined
    ? { type: "ai_agent", agentProjectItemId: actor.agentProjectItemId }
    : { type: "user" };
}

/** A relation between People and Movies/TV, written as the system writer: the People side and the Movies/TV side. */
async function relationPair(): Promise<{ people: PropertyRow; movies: PropertyRow }> {
  const created = await inTenantZero(() =>
    chokePoint.createRelationProperty({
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

describe.each(ACTORS)("the schema writes of $reader", ({ actor }) => {
  it.each(WRITES)(
    "is refused $name of a closed database with app_module_disabled, changes nothing, and is served once its app module is on",
    async ({ operation, prepare, served }) => {
      const input = await prepare(writerOf(actor()));
      const before = await readSchemaState(pool, getTenantZeroId());
      const requestsBefore = await approvalRequestCount();

      const refused = await attempt(() => inTenantZero(() => invoke(operation, actor(), input)));
      expect(refused).toMatchObject({ error: APP_MODULE_DISABLED });
      expect(JSON.stringify(refused)).not.toContain(SECRET);
      expect(await readSchemaState(pool, getTenantZeroId())).toEqual(before);
      expect(await approvalRequestCount()).toBe(requestsBefore);

      await setModules({ books: true, movies: true });
      const outcome = await attempt(() => inTenantZero(() => invoke(operation, actor(), input)));
      const waitsForApproval =
        actor() === agent && ["database.archive", "property.delete", "view.delete"].includes(operation);
      if (served === "forbidden") {
        expect(outcome).toMatchObject({ error: { status: 403, code: "forbidden" } });
      } else if (waitsForApproval) {
        expect(outcome).toMatchObject({ error: { name: ApprovalRequiredError.name } });
        expect(await approvalRequestCount()).toBe(requestsBefore + 1);
      } else {
        expect(outcome).toHaveProperty("ok");
        expect(await readSchemaState(pool, getTenantZeroId())).not.toEqual(before);
      }
    },
  );

  it("is served the schema writes of a database that no app module owns while every app module is off", async () => {
    await inTenantZero(async () => {
      await expect(
        invoke("database.patch", actor(), { databaseId: notes.id, patch: { name: "Notes" } }),
      ).resolves.toMatchObject({
        id: notes.id,
      });
      await expect(
        invoke("property.create", actor(), {
          databaseId: notes.id,
          key: uniqueKey("extra"),
          name: "Extra",
          type: "text",
        }),
      ).resolves.toMatchObject({ databaseId: notes.id });
      await expect(
        invoke("property.patch", actor(), { propertyId: notesProperty.id, patch: { name: uniqueKey("Topic ") } }),
      ).resolves.toMatchObject({ id: notesProperty.id });
      const created = (await invoke("view.create", actor(), {
        databaseId: notes.id,
        type: "table",
        name: uniqueKey("Notes view "),
      })) as ViewRow;
      expect(created.databaseId).toBe(notes.id);
      await expect(
        invoke("view.patch", actor(), { viewId: created.id, patch: { name: uniqueKey("Notes view ") } }),
      ).resolves.toMatchObject({ id: created.id });
    });
  });
});

describe("database.create with a relation property into a closed database", () => {
  const withRelationInto = (target: DatabaseRow) => ({
    name: uniqueKey("Watch list "),
    properties: [
      {
        key: uniqueKey("saw"),
        name: "Saw",
        type: "relation",
        targetDatabaseId: target.id,
        cardinality: "many_to_many",
      },
    ],
  });

  it("is refused to the person with app_module_disabled, creates nothing, and is served once the app module is on", async () => {
    const input = withRelationInto(movies);
    const before = await readSchemaState(pool, getTenantZeroId());

    const refused = await attempt(() => inTenantZero(() => invoke("database.create", person(), input)));
    expect(refused).toMatchObject({ error: APP_MODULE_DISABLED });
    expect(await readSchemaState(pool, getTenantZeroId())).toEqual(before);

    await setModules({ movies: true });
    expect(await attempt(() => inTenantZero(() => invoke("database.create", person(), input)))).toHaveProperty("ok");
    expect(await readSchemaState(pool, getTenantZeroId())).not.toEqual(before);
  });

  it("is served a relation into a database that no app module owns while every app module is off", async () => {
    await expect(
      inTenantZero(() => invoke("database.create", person(), withRelationInto(notes))),
    ).resolves.toMatchObject({ id: expect.any(String) });
  });
});

describe("a relation property whose target database does not exist", () => {
  const relationTo = (targetDatabaseId: string) => ({
    databaseId: notes.id,
    key: uniqueKey("ghost"),
    name: "Ghost",
    type: "relation",
    targetDatabaseId,
    cardinality: "many_to_many",
    locked: false,
  });

  // The person and an agent run carry a reader that refuses a closed database only, so a database that does not exist
  // is answered by the creation itself, as it was before the reader was passed; an external client's reader decides it.
  it.each([
    { reader: "the signed-in person", actor: person, expected: { status: 400, code: "validation_failed" } },
    {
      reader: "an agent run",
      actor: (): AuthenticatedActor => agent,
      expected: { status: 400, code: "validation_failed" },
    },
    { reader: "an external client", actor: external, expected: { status: 404, code: "not_found" } },
  ])("answers $reader with $expected.code", async ({ actor, expected }) => {
    const attempted = await attempt(() =>
      inTenantZero(() => invoke("property.create", actor(), relationTo(randomUUID()))),
    );

    expect(attempted).toMatchObject({ error: expected });
  });

  it("names the target as the invalid field when the person creates the relation", async () => {
    const attempted = await attempt(() =>
      inTenantZero(() => invoke("property.create", person(), relationTo(randomUUID()))),
    );

    expect(attempted).toMatchObject({ error: { details: { field: "targetDatabaseId" } } });
  });
});

describe("the replay of an approved database.archive of an agent run", () => {
  /** Raises the request while the app module is on and approves it as the run's owner. */
  async function approvedArchiveOf(database: DatabaseRow): Promise<string> {
    await setModules({ books: true });
    let approvalRequestId: string | undefined;
    try {
      await inTenantZero(() => invoke("database.archive", agent, { databaseId: database.id }));
    } catch (error) {
      if (!(error instanceof ApprovalRequiredError)) throw error;
      approvalRequestId = error.details.approvalRequestId;
    }
    if (approvalRequestId === undefined) throw new Error("Expected database.archive to require approval");
    const id = approvalRequestId;
    await inTenantZero(() =>
      withTransaction(pool, (client) =>
        decideAndEnqueueApprovalRequest(client, {
          approvalRequestId: id,
          decision: "approved",
          decidedByUserId: agent.userId,
        }),
      ),
    );
    return id;
  }

  async function replay(approvalRequestId: string) {
    return inTenantZero(async () => {
      const request = await getApprovalRequest(pool, approvalRequestId);
      if (!request || !isGenericOperationApprovalRequestPayload(request.payload)) {
        throw new Error("Expected a generic-operation approval request");
      }
      const outcome = await replayApprovedGenericOperation(pool, { ...request, payload: request.payload });
      const settled = await getApprovalRequest(pool, approvalRequestId);
      return { outcome, executionStatus: settled?.executionStatus };
    });
  }

  it("ends the request as a conflict and archives nothing once the app module was switched off after the approval", async () => {
    const approvalRequestId = await approvedArchiveOf(await readingList());
    await setModules(ALL_OFF);
    const before = await readSchemaState(pool, getTenantZeroId());

    expect(await replay(approvalRequestId)).toMatchObject({ outcome: { error: true }, executionStatus: "conflict" });
    expect(await readSchemaState(pool, getTenantZeroId())).toEqual(before);
  });

  it("archives the database when the app module is still on", async () => {
    const approvalRequestId = await approvedArchiveOf(await readingList());
    const before = await readSchemaState(pool, getTenantZeroId());

    expect(await replay(approvalRequestId)).toMatchObject({ outcome: { error: false }, executionStatus: "succeeded" });
    expect(await readSchemaState(pool, getTenantZeroId())).not.toEqual(before);
  });
});
