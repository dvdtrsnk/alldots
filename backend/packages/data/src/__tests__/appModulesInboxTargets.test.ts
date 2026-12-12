import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { getRelationDefinitionByKey } from "../inbox/inboxSourceFingerprint.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import {
  createAlldotsTickAction,
  type AlldotsTickActionConfig,
  type ComputeAlldotsProposalFn,
  type ProposalComputationInput,
  type ProposalComputationResult,
} from "../inbox/inboxTickAction.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { listWritableProposalTargets } from "../inbox/proposalOperations.js";
import { proposalEnvelopeSchema } from "../inbox/proposalEnvelope.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { createRecipeInboxItem } from "../testSupport/recipeInboxFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import type { ItemRow } from "../types.js";

// The Inbox neither offers nor computes into the databases of a disabled app module: the writable target catalog,
// the types recognition chooses from, and an item typed to such a database. Every switch goes through the production
// route, in tenants of their own on the runtime role; a new tenant starts with every app module off.

const SEEDING_HOOK_TIMEOUT_MS = 90_000;
const LINK = "https://recipes.example.com/goulash";
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false };

let adminPool: Pool;
let dataPool: Pool;
let storageDir: string;
let storage: LocalFsBlobStorageWriter;
let tenantId: string;
let otherTenantId: string;
let tickConfig: AlldotsTickActionConfig;

async function seedTenant(): Promise<string> {
  const id = await createTestTenant(adminPool);
  // The tick writes its texts in the language of the tenant's user.
  await createUser(adminPool, {
    tenantId: id,
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(id, () => seedSystem(dataPool, createViewTypeRegistry()));
  return id;
}

function inTenant<T>(fn: (client: PoolClient) => Promise<T>, tenant = tenantId): Promise<T> {
  return runInTenant(tenant, () => withTransaction(dataPool, fn));
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  storageDir = await mkdtemp(join(tmpdir(), "alldots-app-modules-inbox-"));
  storage = new LocalFsBlobStorageWriter(storageDir);
  tenantId = await seedTenant();
  otherTenantId = await seedTenant();
  tickConfig = await inTenant(async (client) => {
    const id = async (moduleId: string) => {
      const database = await databasesStore.getDatabaseByModuleId(client, moduleId);
      if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
      return database.id;
    };
    return {
      inboxDatabaseId: await id("inbox"),
      inboxItemTypesDatabaseId: await id("inboxItemTypes"),
      processingProposalsDatabaseId: await id("processingProposals"),
    };
  });
}, SEEDING_HOOK_TIMEOUT_MS);

beforeEach(() => setAppModulesForTest(dataPool, tenantId, ALL_OFF));

afterAll(async () => {
  try {
    await rm(storageDir, { recursive: true, force: true });
  } finally {
    await dataPool?.end();
    await adminPool?.end();
  }
});

const enableRecipes = (enabled: boolean) => setAppModulesForTest(dataPool, tenantId, { recipes: enabled });

async function targetModuleIds(tenant = tenantId): Promise<string[]> {
  const targets = await inTenant((client) => listWritableProposalTargets(client), tenant);
  return targets.map((target) => target.moduleId).sort();
}

const cards = () =>
  inTenant((client) => itemsStore.getAllItemsInDatabase(client, tickConfig.processingProposalsDatabaseId));

/** Runs the tick for `itemId` and returns the cards it wrote. */
async function tickWrote(itemId: string, compute: ComputeAlldotsProposalFn): Promise<ItemRow[]> {
  const before = new Set((await cards()).map((card) => card.id));
  const tick = createAlldotsTickAction(dataPool, compute);
  await runInTenant(tenantId, () => tick(tickConfig, { heartbeatId: "hb", projectItemId: randomUUID(), itemId }));
  return (await cards()).filter((card) => !before.has(card.id));
}

async function createType(name: string, targetDatabase: "tasks" | typeof RECIPES_MODULE_ID): Promise<ItemRow> {
  return inTenant((client) =>
    createInboxTypeWithClient(client, {
      inboxItemTypesDatabaseId: tickConfig.inboxItemTypesDatabaseId,
      name,
      emoji: "📌",
      status: "active",
      processingMethod: "database",
      targetDatabase,
    }),
  );
}

async function captureItem(options: { text: string; type?: string }): Promise<string> {
  const item = await inTenant((client) =>
    createInboxItemWithClient(client, {
      inboxDatabaseId: tickConfig.inboxDatabaseId,
      date: "2026-11-15",
      time: "12:30",
      ...options,
    }),
  );
  return item.id;
}

async function databaseIdOf(moduleId: string): Promise<string> {
  const database = await inTenant((client) => databasesStore.getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
  return database.id;
}

async function typeEdgeTargets(itemId: string): Promise<string[]> {
  return inTenant(async (client) => {
    const definition = await getRelationDefinitionByKey(client, tickConfig.inboxDatabaseId, "type");
    if (!definition) throw new Error("The Inbox database has no 'type' relation");
    const edges = await relationsStore.listRelationsForItem(client, definition.id, itemId);
    return edges.map((edge) => relationsStore.otherSide(edge, itemId));
  });
}

describe("the writable proposal targets", () => {
  describe.each(APP_MODULES.map(({ key, databaseModuleIds }) => ({ key, moduleId: databaseModuleIds[0] })))(
    "of $key",
    ({ key, moduleId }) => {
      it("leaves out its database while the app module is off and lists it, with every other target unchanged, once on", async () => {
        const off = await targetModuleIds();
        await setAppModulesForTest(dataPool, tenantId, { [key]: true });
        const on = await targetModuleIds();

        expect(off).not.toContain(moduleId);
        expect(on).toEqual([...off, moduleId].sort());
      });
    },
  );

  it("follows the switch of the tenant it reads, not another tenant's", async () => {
    await enableRecipes(true);

    expect(await targetModuleIds(tenantId)).toContain(RECIPES_MODULE_ID);
    expect(await targetModuleIds(otherTenantId)).not.toContain(RECIPES_MODULE_ID);
  });
});

describe("recognition", () => {
  it.each([
    ["off", false],
    ["on", true],
  ])("offers the Recipe type among the active types only while recipes is %s", async (_state, enabled) => {
    const recipeType = await createType("Recipe", RECIPES_MODULE_ID);
    const taskType = await createType("Errand", "tasks");
    await enableRecipes(enabled);
    const itemId = await captureItem({ text: LINK });
    const offered: Array<string[] | undefined> = [];

    await tickWrote(itemId, (input) => {
      offered.push(input.activeTypes?.map((type) => type.id));
      return Promise.resolve({ properties: {} });
    });

    expect(offered).toHaveLength(1);
    expect(offered[0]).toContain(taskType.id);
    expect(offered[0]?.includes(recipeType.id)).toBe(enabled);
  });

  it.each([
    ["off", false],
    ["on", true],
  ])("lets the model choose the Recipe type only while recipes is %s", async (_state, enabled) => {
    const recipeType = await createType("Recipe", RECIPES_MODULE_ID);
    await enableRecipes(enabled);
    const recipesDatabaseId = await databaseIdOf(RECIPES_MODULE_ID);
    const itemId = await captureItem({ text: LINK });
    // A model that picks the Recipe type whether or not it was offered.
    const compute = (input: ProposalComputationInput): Promise<ProposalComputationResult> => {
      const candidate = { typeId: recipeType.id, confidence: 0.95 };
      const type = input.activeTypes?.find((active) => active.id === recipeType.id) ?? null;
      return Promise.resolve({
        properties: { name: "Beef goulash" },
        candidates: [candidate],
        recognitionBinding: {
          candidate,
          type,
          targetModuleId: RECIPES_MODULE_ID,
          targetDatabaseId: recipesDatabaseId,
        },
      });
    };

    const [card, ...rest] = await tickWrote(itemId, compute);

    expect(rest).toEqual([]);
    if (enabled) {
      expect(card?.properties.status).toBe("proposed");
      expect(card?.properties.recognizedTypeId).toBe(recipeType.id);
      expect(proposalEnvelopeSchema.parse(card?.properties.proposal)).toMatchObject({ target: recipesDatabaseId });
    } else {
      expect(card?.properties.status).toBe("needsClarification");
      expect(card?.properties.recognizedTypeId ?? null).toBeNull();
      expect(card?.properties.proposal ?? null).toBeNull();
      expect(JSON.stringify(card?.properties.typeCandidates)).not.toContain(recipeType.id);
    }
  });

  it.each([
    ["off", false],
    ["on", true],
  ])(
    "lets the model name the Recipes database as a direct target only while recipes is %s",
    async (_state, enabled) => {
      await enableRecipes(enabled);
      const recipesDatabaseId = await databaseIdOf(RECIPES_MODULE_ID);
      const itemId = await captureItem({ text: LINK });
      // A model that names the Recipes database whether or not it was told it may; the writable targets of a closed
      // database are empty, so the computation binds the candidate to no database id.
      const compute = (): Promise<ProposalComputationResult> => {
        const candidate = { targetDatabaseKey: RECIPES_MODULE_ID, confidence: 0.95 } as const;
        return Promise.resolve({
          properties: { name: "Beef goulash" },
          candidates: [candidate],
          recognitionBinding: {
            candidate,
            type: null,
            targetModuleId: RECIPES_MODULE_ID,
            targetDatabaseId: enabled ? recipesDatabaseId : null,
          },
        });
      };

      const [card, ...rest] = await tickWrote(itemId, compute);

      expect(rest).toEqual([]);
      if (enabled) {
        expect(card?.properties.status).toBe("proposed");
        expect(proposalEnvelopeSchema.parse(card?.properties.proposal)).toMatchObject({ target: recipesDatabaseId });
      } else {
        expect(card?.properties.status).toBe("needsClarification");
        expect(card?.properties.proposal ?? null).toBeNull();
      }
    },
  );
});

describe("an item that is typed", () => {
  it("is computed for nothing while recipes is off, keeps its type and writes no card, and is computed once recipes is on", async () => {
    const fixture = await createRecipeInboxItem(dataPool, storage, tenantId, { text: LINK });
    const compute = vi.fn<ComputeAlldotsProposalFn>(() => Promise.resolve({ properties: { name: "Beef goulash" } }));

    const whileOff = await tickWrote(fixture.itemId, compute);

    expect(whileOff).toEqual([]);
    expect(compute).not.toHaveBeenCalled();
    expect(await typeEdgeTargets(fixture.itemId)).toEqual([fixture.typeId]);

    await enableRecipes(true);
    const [card, ...rest] = await tickWrote(fixture.itemId, compute);

    expect(rest).toEqual([]);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(compute.mock.calls[0]?.[0]).toMatchObject({ targetModuleId: RECIPES_MODULE_ID });
    expect(card?.properties.status).toBe("proposed");
    expect(proposalEnvelopeSchema.parse(card?.properties.proposal)).toMatchObject({
      target: fixture.recipesDatabaseId,
    });
  });

  it("keeps the card it already has in step with its source while recipes is off, without computing", async () => {
    await enableRecipes(true);
    const fixture = await createRecipeInboxItem(dataPool, storage, tenantId, { text: LINK });
    const compute = vi.fn<ComputeAlldotsProposalFn>(() => Promise.resolve({ properties: { name: "Beef goulash" } }));
    const [proposed] = await tickWrote(fixture.itemId, compute);
    expect(proposed?.properties.status).toBe("proposed");
    expect(compute).toHaveBeenCalledTimes(1);
    await enableRecipes(false);
    const chokePoint = createChokePoint(dataPool);
    // The status of the card it already has after one more tick; the tick writes no new card.
    const statusAfterTick = async () => {
      expect(await tickWrote(fixture.itemId, compute)).toEqual([]);
      return (await cards()).find((card) => card.id === proposed?.id)?.properties.status;
    };

    await runInTenant(tenantId, () => chokePoint.softDeleteItem(tickConfig.inboxDatabaseId, fixture.itemId));
    expect(await statusAfterTick()).toBe("invalid");

    await runInTenant(tenantId, () => chokePoint.restoreItem(tickConfig.inboxDatabaseId, fixture.itemId));
    expect(await statusAfterTick()).toBe("proposed");
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("is computed as before while recipes is off when it targets another database", async () => {
    const taskType = await createType("Errand", "tasks");
    const itemId = await captureItem({ text: "Buy milk", type: taskType.id });
    const compute = vi.fn<ComputeAlldotsProposalFn>(() => Promise.resolve({ properties: { name: "Buy milk" } }));

    const [card, ...rest] = await tickWrote(itemId, compute);

    expect(rest).toEqual([]);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(card?.properties.status).toBe("proposed");
  });
});
