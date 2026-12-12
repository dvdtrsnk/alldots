import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  createTenantZeroUser,
  getTestPool,
  inTenantZero,
  resetDatabase,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import {
  createAgentRun,
  createChokePoint,
  createViewTypeRegistry,
  getDatabaseByModuleId,
  seedSystem,
  withTransaction,
  type Actor,
  type AppModuleKey,
  type ChokePoint,
  type CollectionMetadataResolver,
  type DatabaseRow,
  type ItemRow,
} from "@alldots/data";
import { CAPABILITY_IDS, type AuthenticatedActor, type GenericOperationName } from "@alldots/shared";
import { createGenericOperationGateway } from "../genericOperationGateway.js";

// What an agent run, an external `/mcp` client and the signed-in person are told when they ask to add an item to a
// curated view, remove one or move one, and the item lies in a database of a disabled app module or is a satellite of
// it, through the generic operation gateway the AgentTool, MCP and REST composition roots share: the write is refused
// with 403 `app_module_disabled` and the members of the view are unchanged. The switches are written by the production
// route; a new tenant starts with every app module off.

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
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };

let pool: Pool;
let chokePoint: ChokePoint;
let books: DatabaseRow;
let people: DatabaseRow;
let dune: ItemRow;
let booksProject: ItemRow;
let alice: ItemRow;
let bob: ItemRow;
let userId: string;
let agent: AuthenticatedActor;
let counter = 0;

const gateway = () => createGenericOperationGateway(pool, metadataResolver);

/** `/mcp` on the user's own token: no run credential, so no project, and the external-client marker. */
const external = (): AuthenticatedActor => ({ userId, externalClient: true });

/** A REST session of the signed-in person, as `restActor` makes it. */
const person = (): AuthenticatedActor => ({ userId, restSession: true });

const ACTORS = [
  { requester: "an agent run", actor: (): AuthenticatedActor => agent },
  { requester: "an external client", actor: external },
  { requester: "the signed-in person", actor: person },
];

const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  inTenantZero(() => setAppModulesForTest(pool, modules));

async function systemDatabase(moduleId: string): Promise<DatabaseRow> {
  const database = await inTenantZero(() => withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)));
  if (!database) throw new Error(`System database ${moduleId} is missing`);
  return database;
}

/** The identity a view is written under: an agent run's project, or the person. An agent run may write only its own views. */
function writerOf(actor: AuthenticatedActor): Actor {
  return actor.agentProjectItemId !== undefined
    ? { type: "ai_agent", agentProjectItemId: actor.agentProjectItemId }
    : { type: "user" };
}

/** A curated view owned by `writer` that holds `members` in that order, added as the system writer. */
async function curatedView(writer: Actor, ...members: ItemRow[]): Promise<string> {
  return inTenantZero(async () => {
    const view = await chokePoint.createView(
      { type: "list", name: `Curated ${(counter += 1)}`, config: { membership: "manual" } },
      writer,
    );
    for (const member of members) {
      await chokePoint.addViewItem({ viewId: view.id, itemId: member.id, actor: writer });
    }
    return view.id;
  });
}

const membersOf = (viewId: string) =>
  inTenantZero(async () =>
    (await chokePoint.listViewItems(viewId)).map(({ itemId, position }) => ({ itemId, position })),
  );

async function errorOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (error: unknown) => error,
  );
}

beforeAll(async () => {
  pool = getTestPool();
  chokePoint = createChokePoint(pool);
  await resetDatabase(pool);
  await inTenantZero(() => seedSystem(pool, createViewTypeRegistry()));
  userId = (await createTenantZeroUser(pool)).id;
  books = await systemDatabase("books");
  people = await systemDatabase("people");
  const projects = await systemDatabase("projects");
  await inTenantZero(async () => {
    const projectItemId = (await chokePoint.createItem({ databaseId: projects.id, properties: {} })).id;
    const run = await createAgentRun(pool, { projectItemId, triggeredBy: "user", task: "curated view membership" });
    agent = { userId: run.actorUserId, runId: run.id, agentProjectItemId: projectItemId };
    dune = await chokePoint.createItem({ databaseId: books.id, properties: { name: "Dune" } });
    alice = await chokePoint.createItem({ databaseId: people.id, properties: { name: "Alice" } });
    bob = await chokePoint.createItem({ databaseId: people.id, properties: { name: "Bob" } });
    const projectOfBooks = books.ownerProjectItemId;
    if (projectOfBooks === null) throw new Error("The Books database has no owner project");
    const found = await chokePoint.findItem(projectOfBooks);
    if (!found) throw new Error("The Books project is missing");
    booksProject = found;
  });
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await setModules(ALL_OFF);
});

afterAll(async () => {
  await pool?.end();
});

const invoke = (operation: GenericOperationName, actor: AuthenticatedActor, input: unknown) =>
  inTenantZero(() => gateway().invoke(operation, actor, ALL_CAPABILITIES, input));

interface WriteCase {
  name: string;
  /** Whether the item is already a member of the view when the write is asked for. */
  member: boolean;
  call: (actor: AuthenticatedActor, viewId: string, item: ItemRow) => Promise<unknown>;
}

const WRITES: WriteCase[] = [
  {
    name: "viewItem.add",
    member: false,
    call: (actor, viewId, item) => invoke("viewItem.add", actor, { viewId, itemId: item.id }),
  },
  {
    name: "viewItem.remove",
    member: true,
    call: (actor, viewId, item) => invoke("viewItem.remove", actor, { viewId, itemId: item.id }),
  },
  {
    name: "viewItem.reorder",
    member: true,
    call: (actor, viewId, item) => invoke("viewItem.reorder", actor, { viewId, itemId: item.id, position: 0 }),
  },
];

const CLOSED_TARGETS = [
  { name: "an item of the closed database", item: () => dune },
  { name: "the system project of the closed database", item: () => booksProject },
];

describe.each(ACTORS)("$requester asking for a membership write", ({ actor }) => {
  describe.each(WRITES)("$name", (write) => {
    it.each(CLOSED_TARGETS)(
      "is refused $name with app_module_disabled, changes nothing, and is served once the app module is on",
      async ({ item }) => {
        const target = item();
        const viewId = await curatedView(writerOf(actor()), bob, ...(write.member ? [target] : []));
        const before = await membersOf(viewId);

        const refusal = await errorOf(() => write.call(actor(), viewId, target));

        expect(refusal).toMatchObject(APP_MODULE_DISABLED);
        expect(await membersOf(viewId)).toEqual(before);

        await setModules({ books: true });
        await expect(write.call(actor(), viewId, target)).resolves.toBeDefined();
        expect(await membersOf(viewId)).not.toEqual(before);
      },
    );

    it("is served an item of an open database while every app module is off", async () => {
      const viewId = await curatedView(writerOf(actor()), bob, ...(write.member ? [alice] : []));
      const before = await membersOf(viewId);

      await expect(write.call(actor(), viewId, alice)).resolves.toBeDefined();

      expect(await membersOf(viewId)).not.toEqual(before);
    });
  });
});
