import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider, type Context } from "@earendil-works/pi-ai";
import { closeIdleThreadSessions } from "@alldots/agent-runtime";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import {
  createAgentRun,
  createChokePoint,
  createDocStore,
  createItemWithClient,
  createUser,
  ensurePagesDatabase,
  getDatabaseByModuleId,
  loadFullModuleRegistry,
  PAGES_MODULE_ID,
  seedSystem,
  sendSempMessage,
  withTransaction,
  type AppModulesPatch,
  type ItemRow,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import type { ModuleRegistry } from "@alldots/module-registry";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { openTurnReadAllowances } from "../sempTurnReadAllowances.js";

// A Semp message keeps its refs, but a ref to an item a disabled app module hides is read by nobody: the turn that
// carries it and the replay of an earlier turn's history give the agent nothing of the item, and no allowance opens it.

let admin: Pool;
let runtime: Pool;
let tenant: string;
let registry: ModuleRegistry;
let borscht: ItemRow;
let borschtStep: string;
let home: ItemRow;
let scanOfBorscht: ItemRow;
let scanOfBorschtAndHome: ItemRow;
/** The system project that owns the Book database, a satellite while books is off. */
let booksProject: ItemRow;
/** A Pages subpage and an item of an inline database below each of the satellites and the open Files item. */
interface Hanging {
  page: ItemRow;
  inlineItem: ItemRow;
}
let underBooksProject: Hanging;
let underScanOfBorscht: Hanging;
let underScanOfBorschtAndHome: Hanging;
/** A pending proposal card of the open Processing proposals database whose envelope creates a Recipe. */
let recipeCard: ItemRow;
/** Another tenant, with a Recipe of its own. */
let otherTenant: string;
let lentils: ItemRow;

const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn);
const setModules = (modules: AppModulesPatch) => setAppModulesForTest(runtime, tenant, modules);

function gatewayOf(faux: ReturnType<typeof fauxProvider>): GatewayModel {
  return {
    model: faux.getModel(),
    streamFn: (model, context, options) => faux.provider.streamSimple(model, context, options),
    isBudgetRefusal: () => false,
  };
}

const itemRef = (item: ItemRow): SempMessageRef => ({ kind: "item", itemId: item.id, databaseId: item.databaseId });

/** The refs of a message that attach the Recipe: the item and a block of its page. */
const recipeRefs = (): SempMessageRef[] => [
  itemRef(borscht),
  { kind: "block", itemId: borscht.id, blockId: borschtStep },
];

/** Everything of the Recipe a model could be told. */
const RECIPE_TRACES = ["Borscht", "Simmer the beets slowly"];

async function totalAllowanceCount(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM agent_run_read_allowances WHERE tenant_id = $1",
    [tenant],
  );
  return rows[0]?.n ?? 0;
}

/** What the model was given in one call, as text, and how many allowance rows existed while it was called. */
interface ModelCall {
  prompt: string;
  allowances: number;
}

/** A model that answers every call with "ok" and records what it was given. */
function recordingModel(calls: ModelCall[]) {
  const faux = fauxProvider();
  const answer = async (context: Context) => {
    calls.push({ prompt: JSON.stringify(context.messages), allowances: await totalAllowanceCount() });
    return fauxAssistantMessage("ok");
  };
  faux.setResponses(Array.from({ length: 8 }, () => answer));
  return faux;
}

async function runTurn(
  task: ReturnType<typeof createSempMessageTask>,
  text: string,
  context: SempMessageRef[],
  threadId?: string,
): Promise<string> {
  const turn = await inTenant(() =>
    withTransaction(runtime, (client) =>
      sendSempMessage(client, { text, context, hasContext: context.length > 0, ...(threadId ? { threadId } : {}) }),
    ),
  );
  await inTenant(() =>
    task({ threadId: turn.threadId, assistantMessageId: turn.assistantMessageId }, { job: { id: randomUUID() } }),
  );
  const { rows } = await inTenant(() =>
    runtime.query<{ status: string }>("SELECT status FROM semp_messages WHERE id = $1", [turn.assistantMessageId]),
  );
  expect(rows[0]?.status).toBe("done");
  return turn.threadId;
}

beforeAll(async () => {
  admin = getTestPool();
  await resetDatabase(admin);
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  tenant = await createTestTenant(admin);
  await createUser(admin, { tenantId: tenant, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await inTenant(() => seedSystem(runtime));
  registry = await loadFullModuleRegistry();
  const database = (moduleId: string) =>
    inTenant(() => withTransaction(runtime, (client) => getDatabaseByModuleId(client, moduleId)));
  const [recipes, projects, files, books] = await Promise.all([
    database("recipes"),
    database("projects"),
    database("files"),
    database("books"),
  ]);
  if (!recipes || !projects || !files || !books) throw new Error("System databases are missing");
  const cp = createChokePoint(runtime);
  const newItem = (databaseId: string, properties: Record<string, unknown>) =>
    inTenant(() => cp.createItem({ databaseId, properties }));
  borscht = await newItem(recipes.id, { name: "Borscht" });
  home = await newItem(projects.id, { name: "Home" });
  scanOfBorscht = await newItem(files.id, { name: "Borscht scan", type: "png" });
  scanOfBorschtAndHome = await newItem(files.id, { name: "Borscht and home scan", type: "pdf" });
  // The schemas of Files and Recipes are locked; a relation property from Files to Recipes links a scan to a Recipe.
  await admin.query("UPDATE databases SET schema_locked = false WHERE id = ANY($1::uuid[])", [[files.id, recipes.id]]);
  const filesRecipe = (
    await inTenant(() =>
      cp.createRelationProperty({
        sourceDatabaseId: files.id,
        key: "recipe",
        name: "recipe",
        targetDatabaseId: recipes.id,
        cardinality: "many_to_many",
      }),
    )
  ).property;
  const filesProjects = await inTenant(() => cp.getPropertyByKey(files.id, "projects"));
  if (!filesProjects) throw new Error("Files has no projects property");
  for (const [property, caller, target] of [
    [filesRecipe, scanOfBorscht, borscht],
    [filesRecipe, scanOfBorschtAndHome, borscht],
    [filesProjects, scanOfBorschtAndHome, home],
  ] as const) {
    await inTenant(() =>
      cp.createRelation({ relationPropertyId: property.id, callerItemId: caller.id, targetItemId: target.id }),
    );
  }
  const booksProjectId = books.ownerProjectItemId;
  const owner = booksProjectId === null ? null : await inTenant(() => cp.findItem(booksProjectId));
  if (!owner) throw new Error("The Book database has no owner project");
  booksProject = owner;
  // What a page below an item and an item of an inline database it owns are written through, as the page operations do.
  const pages = await inTenant(() => withTransaction(runtime, (client) => ensurePagesDatabase(client)));
  const hangUnder = async (host: ItemRow, name: string): Promise<Hanging> => {
    const page = await inTenant(() =>
      withTransaction(runtime, (client) =>
        createItemWithClient(
          client,
          { databaseId: pages.id, properties: { title: `${name} page`, parentItemId: host.id } },
          { allowedSystemKeys: ["title", "parentItemId"], systemOwnerProcess: PAGES_MODULE_ID },
        ),
      ),
    );
    // The tenant starts with every app module off and `database.create` refuses a host they hide, so the database is
    // made through the one that asks no one.
    const inline = await inTenant(() => cp.createInlineDatabase({ name: `Notes of ${name}`, parentItemId: host.id }));
    await inTenant(() => cp.createProperty({ databaseId: inline.id, key: "name", name: "Name", type: "title" }));
    return { page, inlineItem: await newItem(inline.id, { name: `${name} note` }) };
  };
  underBooksProject = await hangUnder(booksProject, "Book plans");
  underScanOfBorscht = await hangUnder(scanOfBorscht, "Scan");
  underScanOfBorschtAndHome = await hangUnder(scanOfBorschtAndHome, "Shared scan");
  const proposals = await database("processingProposals");
  if (!proposals) throw new Error("The Processing proposals database is missing");
  const envelope = { entityKind: "database", target: recipes.id, properties: { name: "Beef goulash" } };
  recipeCard = await inTenant(() =>
    withTransaction(runtime, (client) =>
      createItemWithClient(
        client,
        {
          databaseId: proposals.id,
          properties: { kind: "inbox", status: "proposed", proposal: envelope, aiProposal: envelope },
        },
        { allowedSystemKeys: ["kind", "status", "proposal", "aiProposal"] },
      ),
    ),
  );
  otherTenant = await createTestTenant(admin);
  await createUser(admin, { tenantId: otherTenant, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await runInTenant(otherTenant, () => seedSystem(runtime));
  const otherRecipes = await runInTenant(otherTenant, () =>
    withTransaction(runtime, (client) => getDatabaseByModuleId(client, "recipes")),
  );
  if (!otherRecipes) throw new Error("The other tenant has no Recipes database");
  lentils = await runInTenant(otherTenant, () =>
    cp.createItem({ databaseId: otherRecipes.id, properties: { name: "Lentils" } }),
  );
  borschtStep = randomUUID();
  await inTenant(() =>
    createDocStore(runtime).putBlock(
      borscht.id,
      { id: borschtStep, flavour: "paragraph", fields: { text: "Simmer the beets slowly" } },
      "user",
    ),
  );
}, 180_000);

afterAll(async () => {
  await closeIdleThreadSessions(runtime);
  await runtime?.end();
  await admin?.end();
});

describe("a Semp turn with a reference to a Recipe", () => {
  it("gives the agent nothing of the Recipe and opens no allowance while recipes is off, in the turn that carries the ref and in the replay of an earlier turn, and gives it again once recipes is on", async () => {
    await setModules({ recipes: true });
    const calls: ModelCall[] = [];
    const task = createSempMessageTask(runtime, registry, gatewayOf(recordingModel(calls)), createInFlightAgentRuns());

    const threadId = await runTurn(task, "Look at the recipe", recipeRefs());
    const [attachedWhileOn] = calls;
    for (const trace of RECIPE_TRACES) expect(attachedWhileOn?.prompt).toContain(trace);
    expect(attachedWhileOn?.allowances).toBe(1);

    // The next wake replays the first turn: its refs are read again, and the Recipe is closed now.
    await setModules({ recipes: false });
    await runTurn(task, "And now?", [], threadId);
    const replayedWhileOff = calls[1];
    for (const trace of RECIPE_TRACES) expect(replayedWhileOff?.prompt).not.toContain(trace);
    expect(replayedWhileOff?.prompt).not.toContain(borscht.id);
    expect(replayedWhileOff?.prompt).toContain("item: no longer exists or is unavailable.");
    expect(replayedWhileOff?.prompt).toContain("block: no longer exists or is unavailable.");

    await runTurn(task, "Look at it again", recipeRefs(), threadId);
    const attachedWhileOff = calls[2];
    for (const trace of RECIPE_TRACES) expect(attachedWhileOff?.prompt).not.toContain(trace);
    expect(attachedWhileOff?.prompt).not.toContain(borscht.id);
    expect(attachedWhileOff?.allowances).toBe(0);

    await setModules({ recipes: true });
    await runTurn(task, "Back again", [], threadId);
    const replayedWhileOn = calls[3];
    for (const trace of RECIPE_TRACES) expect(replayedWhileOn?.prompt).toContain(trace);
    expect(await totalAllowanceCount()).toBe(0);
  });
});

describe("the per-turn read allowances of the refs of a message", () => {
  /** One allowance row per item the message attaches that no disabled app module hides. */
  async function allowedItemIds(refs: readonly SempMessageRef[], tenantId = tenant): Promise<string[]> {
    const projectItemId = await runInTenant(tenantId, () => createTestProjectItem(runtime));
    const run = await runInTenant(tenantId, () =>
      createAgentRun(runtime, { projectItemId, triggeredBy: "user", task: "attach items" }),
    );
    await runInTenant(tenantId, () =>
      withTransaction(runtime, (client) => openTurnReadAllowances(client, run.id, refs)),
    );
    const { rows } = await admin.query<{ item_id: string }>(
      "SELECT item_id FROM agent_run_read_allowances WHERE tenant_id = $1 AND agent_run_id = $2 ORDER BY item_id",
      [tenantId, run.id],
    );
    return rows.map((row) => row.item_id);
  }

  const KINDS = [
    { kind: "an item ref", ref: (item: ItemRow): SempMessageRef => itemRef(item) },
    {
      kind: "a block ref",
      ref: (item: ItemRow): SempMessageRef => ({ kind: "block", itemId: item.id, blockId: randomUUID() }),
    },
    {
      kind: "a transcript segment ref",
      ref: (item: ItemRow): SempMessageRef => ({ kind: "transcriptSegment", itemId: item.id, startsAt: 1, endsAt: 2 }),
    },
  ];

  describe.each(KINDS)("for $kind", ({ ref }) => {
    it.each([
      { name: "a Recipe", module: "recipes" as const, item: () => borscht },
      { name: "a Files item linked only to a Recipe", module: "recipes" as const, item: () => scanOfBorscht },
      { name: "a proposal card that creates a Recipe", module: "recipes" as const, item: () => recipeCard },
      { name: "the system project of the Book database", module: "books" as const, item: () => booksProject },
      {
        name: "a page below the system project of the Book database",
        module: "books" as const,
        item: () => underBooksProject.page,
      },
      {
        name: "an inline-database item below the system project of the Book database",
        module: "books" as const,
        item: () => underBooksProject.inlineItem,
      },
      {
        name: "a page below a Files item linked only to a Recipe",
        module: "recipes" as const,
        item: () => underScanOfBorscht.page,
      },
      {
        name: "an inline-database item below a Files item linked only to a Recipe",
        module: "recipes" as const,
        item: () => underScanOfBorscht.inlineItem,
      },
    ])(
      "opens no allowance for $name while its app module is off and opens it once it is on",
      async ({ module, item }) => {
        await setModules({ [module]: false });
        await expect(allowedItemIds([ref(item())])).resolves.toEqual([]);

        await setModules({ [module]: true });
        await expect(allowedItemIds([ref(item())])).resolves.toEqual([item().id]);
      },
    );

    it.each([
      { name: "a Project", item: () => home },
      { name: "a Files item that is also linked to a Project", item: () => scanOfBorschtAndHome },
      {
        name: "a page below a Files item that is also linked to a Project",
        item: () => underScanOfBorschtAndHome.page,
      },
      {
        name: "an inline-database item below a Files item that is also linked to a Project",
        item: () => underScanOfBorschtAndHome.inlineItem,
      },
    ])("opens the allowance for $name while every app module is off", async ({ item }) => {
      await setModules({ books: false, movies: false, recipes: false });

      await expect(allowedItemIds([ref(item())])).resolves.toEqual([item().id]);
    });
  });

  it("opens the allowances of the open refs of a message that also names a Recipe", async () => {
    await setModules({ recipes: false });

    await expect(allowedItemIds([itemRef(borscht), itemRef(home), itemRef(scanOfBorscht)])).resolves.toEqual([home.id]);
  });

  it.each([
    { own: true, other: false },
    { own: false, other: true },
  ])(
    "opens the allowance of a Recipe as the switch of its own tenant says (recipes on: $own), whatever the switch of another tenant says (recipes on: $other)",
    async ({ own, other }) => {
      await setModules({ recipes: own });
      await setAppModulesForTest(runtime, otherTenant, { recipes: other });

      await expect(allowedItemIds([itemRef(borscht)])).resolves.toEqual(own ? [borscht.id] : []);
      await expect(allowedItemIds([itemRef(lentils)], otherTenant)).resolves.toEqual(other ? [lentils.id] : []);
    },
  );
});
