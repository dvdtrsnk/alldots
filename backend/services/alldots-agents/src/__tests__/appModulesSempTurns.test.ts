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
  createUser,
  getDatabaseByModuleId,
  loadFullModuleRegistry,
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
  const [recipes, projects, files] = await Promise.all([database("recipes"), database("projects"), database("files")]);
  if (!recipes || !projects || !files) throw new Error("System databases are missing");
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
  async function allowedItemIds(refs: readonly SempMessageRef[]): Promise<string[]> {
    const projectItemId = await inTenant(() => createTestProjectItem(runtime));
    const run = await inTenant(() =>
      createAgentRun(runtime, { projectItemId, triggeredBy: "user", task: "attach items" }),
    );
    await inTenant(() => withTransaction(runtime, (client) => openTurnReadAllowances(client, run.id, refs)));
    const { rows } = await admin.query<{ item_id: string }>(
      "SELECT item_id FROM agent_run_read_allowances WHERE tenant_id = $1 AND agent_run_id = $2 ORDER BY item_id",
      [tenant, run.id],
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
      { name: "a Recipe", item: () => borscht },
      { name: "a Files item linked only to a Recipe", item: () => scanOfBorscht },
    ])("opens no allowance for $name while recipes is off and opens it once recipes is on", async ({ item }) => {
      await setModules({ recipes: false });
      await expect(allowedItemIds([ref(item())])).resolves.toEqual([]);

      await setModules({ recipes: true });
      await expect(allowedItemIds([ref(item())])).resolves.toEqual([item().id]);
    });

    it.each([
      { name: "a Project", item: () => home },
      { name: "a Files item that is also linked to a Project", item: () => scanOfBorschtAndHome },
    ])("opens the allowance for $name while every app module is off", async ({ item }) => {
      await setModules({ books: false, movies: false, recipes: false });

      await expect(allowedItemIds([ref(item())])).resolves.toEqual([item().id]);
    });
  });

  it("opens the allowances of the open refs of a message that also names a Recipe", async () => {
    await setModules({ recipes: false });

    await expect(allowedItemIds([itemRef(borscht), itemRef(home), itemRef(scanOfBorscht)])).resolves.toEqual([home.id]);
  });
});
