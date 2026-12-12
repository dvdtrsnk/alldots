import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import {
  GOULASH_ANSWER,
  createRecipeInboxItem,
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  htmlPage,
  resetDatabase,
  routedFetch,
  scriptedGateway,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import {
  LocalFsBlobStorageWriter,
  createAlldotsTickAction,
  createChokePoint,
  createViewTypeRegistry,
  getDatabaseByModuleId,
  proposalEnvelopeSchema,
  RECOGNITION_TARGETS,
  seedSystem,
  withTransaction,
  type AlldotsTickActionConfig,
  type RecipeProposalPorts,
} from "@alldots/data";
import { runInTenant } from "@alldots/shared";
import type { AresClient } from "../aresClient.js";
import { createProposalComputation } from "../proposalComputation.js";

// The Inbox proposal computation of a tenant with an app module off: the target catalog the model reads, the types and
// targets it may choose, and an item typed to the database of the app module. Every switch goes through the
// production route; a new tenant starts with every app module off.

const SEEDING_HOOK_TIMEOUT_MS = 90_000;
const PAGE_URL = "https://recipes.example.com/goulash";
const RECIPES = "recipes";
const knowsNoCompany: AresClient = {
  async lookupCompanyByIco() {
    return null;
  },
};
const catalogEntrySchema = z.array(
  z.object({
    module: z.string(),
    relations: z.array(z.object({ key: z.string(), name: z.string(), targetDatabaseId: z.string() })),
  }),
);
const typeCatalogSchema = z.array(z.object({ id: z.string() }));
const candidateTargetsSchema = z
  .object({
    properties: z.object({
      candidates: z.object({
        items: z.object({ properties: z.object({ targetDatabaseKey: z.object({ enum: z.array(z.string()) }) }) }),
      }),
    }),
  })
  .transform((schema) => schema.properties.candidates.items.properties.targetDatabaseKey.enum);

let adminPool: Pool;
let dataPool: Pool;
let storageDir: string;
let storage: LocalFsBlobStorageWriter;
let tenantId: string;
let config: AlldotsTickActionConfig;
let recipesDatabaseId: string;
let tasksDatabaseId: string;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  storageDir = await mkdtemp(join(tmpdir(), "alldots-app-modules-computation-"));
  storage = new LocalFsBlobStorageWriter(storageDir);
  tenantId = await createTestTenant(adminPool);
  await runInTenant(tenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
  const ids = await runInTenant(tenantId, () =>
    withTransaction(dataPool, async (client) => {
      const id = async (moduleId: string) => {
        const database = await getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
        return database.id;
      };
      return {
        config: {
          inboxDatabaseId: await id("inbox"),
          inboxItemTypesDatabaseId: await id("inboxItemTypes"),
          processingProposalsDatabaseId: await id("processingProposals"),
        },
        recipesDatabaseId: await id(RECIPES),
        tasksDatabaseId: await id("tasks"),
      };
    }),
  );
  config = ids.config;
  recipesDatabaseId = ids.recipesDatabaseId;
  tasksDatabaseId = ids.tasksDatabaseId;
}, SEEDING_HOOK_TIMEOUT_MS);

beforeEach(() => setAppModulesForTest(dataPool, tenantId, { books: false, movies: false, recipes: false }));

afterAll(async () => {
  try {
    await rm(storageDir, { recursive: true, force: true });
  } finally {
    await dataPool?.end();
    await adminPool?.end();
  }
});

const enableRecipes = (enabled: boolean) => setAppModulesForTest(dataPool, tenantId, { recipes: enabled });

interface Card {
  id: string;
  properties: Record<string, unknown>;
}

const cards = (): Promise<Card[]> =>
  runInTenant(tenantId, () =>
    withTransaction(dataPool, async (client) => {
      const { rows } = await client.query<Card>("SELECT id, properties FROM items WHERE database_id = $1", [
        config.processingProposalsDatabaseId,
      ]);
      return rows;
    }),
  );

function computationWith(
  gateway: ReturnType<typeof scriptedGateway>,
  recipe?: Pick<RecipeProposalPorts, "fetch">,
): ReturnType<typeof createProposalComputation> {
  return createProposalComputation({
    pool: dataPool,
    gateway,
    openBlob: () => Promise.resolve(null),
    aresClient: knowsNoCompany,
    ...(recipe ? { recipe: { photoStorage: storage, ...recipe } } : {}),
  });
}

/** Runs the tick for `itemId` and returns the cards it wrote. */
async function tickWrote(itemId: string, compute: ReturnType<typeof computationWith>): Promise<Card[]> {
  const before = new Set((await cards()).map((card) => card.id));
  const tick = createAlldotsTickAction(dataPool, compute);
  await runInTenant(tenantId, () => tick(config, { heartbeatId: "hb", projectItemId: randomUUID(), itemId }));
  return (await cards()).filter((card) => !before.has(card.id));
}

/** An Inbox item with no type, as a capture leaves it. */
async function captureUntyped(text: string): Promise<string> {
  const item = await runInTenant(tenantId, () =>
    createChokePoint(dataPool).createItem({
      databaseId: config.inboxDatabaseId,
      properties: { text, date: "2026-11-15", time: "12:30" },
    }),
  );
  return item.id;
}

async function createRecipeType(): Promise<string> {
  const type = await runInTenant(tenantId, () =>
    createChokePoint(dataPool).createItem({
      databaseId: config.inboxItemTypesDatabaseId,
      properties: {
        name: "Recipe",
        emoji: "🍲",
        status: "active",
        processingMethod: "database",
        targetDatabase: RECIPES,
      },
    }),
  );
  return type.id;
}

/** The one JSON line of the model's user message that starts with `label`. */
function jsonLine(gateway: ReturnType<typeof scriptedGateway>, label: string): unknown {
  const message = z.string().parse(gateway.calls[0]?.messages[0]?.content);
  const prefix = `${label} (JSON): `;
  const line = message.split("\n").find((candidate) => candidate.startsWith(prefix));
  if (line === undefined) throw new Error(`The request has no '${label}' line`);
  return JSON.parse(line.slice(prefix.length));
}

describe("what the model reads while recipes is off", () => {
  it.each([
    ["off", false],
    ["on", true],
  ])("lists the Recipes database and the Recipe type only while recipes is %s", async (_state, enabled) => {
    const recipeTypeId = await createRecipeType();
    await enableRecipes(enabled);
    const itemId = await captureUntyped(`Dinner ${PAGE_URL}`);
    const gateway = scriptedGateway(() => ({ properties: { name: "Beef goulash" } }));

    await tickWrote(itemId, computationWith(gateway));

    expect(gateway.calls).toHaveLength(1);
    const modules = catalogEntrySchema.parse(jsonLine(gateway, "Writable target catalog")).map((entry) => entry.module);
    const typeIds = typeCatalogSchema.parse(jsonLine(gateway, "Active type catalog")).map((entry) => entry.id);
    expect(modules).toContain("tasks");
    expect(modules.includes(RECIPES)).toBe(enabled);
    expect(typeIds.includes(recipeTypeId)).toBe(enabled);
  });

  describe("a relation property of Tasks that points into Recipes", () => {
    const RELATION_KEY = "dinner";

    // The schema of Tasks is locked, so the admin pool unlocks it; the property is made while recipes is on, as a
    // person would, and each test then sets the switch it reads under.
    beforeAll(async () => {
      await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [tasksDatabaseId]);
      await enableRecipes(true);
      await runInTenant(tenantId, () =>
        createChokePoint(dataPool).createRelationProperty({
          sourceDatabaseId: tasksDatabaseId,
          key: RELATION_KEY,
          name: "Dinner",
          targetDatabaseId: recipesDatabaseId,
          cardinality: "many_to_many",
        }),
      );
    }, SEEDING_HOOK_TIMEOUT_MS);

    it.each([
      ["off", false],
      ["on", true],
    ])("is part of the catalog the model reads only while recipes is %s", async (_state, enabled) => {
      await enableRecipes(enabled);
      const itemId = await captureUntyped(`Dinner ${PAGE_URL}`);
      const gateway = scriptedGateway(() => ({ properties: { name: "Beef goulash" } }));

      await tickWrote(itemId, computationWith(gateway));

      expect(gateway.calls).toHaveLength(1);
      const catalog = catalogEntrySchema.parse(jsonLine(gateway, "Writable target catalog"));
      const tasks = catalog.find((entry) => entry.module === "tasks");
      expect(tasks?.relations.map((relation) => relation.key).includes(RELATION_KEY)).toBe(enabled);
      expect(JSON.stringify(catalog).includes(recipesDatabaseId)).toBe(enabled);
    });
  });
});

describe("the direct targets the model is told it may name", () => {
  it.each([
    ["off", false],
    ["on", true],
  ])("leave out the Recipes database from the response schema only while recipes is %s", async (_state, enabled) => {
    await enableRecipes(enabled);
    const itemId = await captureUntyped(`Dinner ${PAGE_URL}`);
    const gateway = scriptedGateway(() => ({ properties: { name: "Beef goulash" } }));

    await tickWrote(itemId, computationWith(gateway));

    expect(gateway.calls).toHaveLength(1);
    const targets = candidateTargetsSchema.parse(gateway.calls[0]?.responseSchema);
    expect(targets).toEqual(RECOGNITION_TARGETS.filter((target) => enabled || target !== RECIPES));
  });
});

describe("what the model may choose while recipes is off", () => {
  describe.each([
    ["a Recipe type", (typeId: string) => ({ typeId })],
    ["the Recipes database as a direct target", () => ({ targetDatabaseKey: RECIPES })],
  ])("when it picks %s", (_label, pick) => {
    it.each([
      ["off", false],
      ["on", true],
    ])("recognizes it only while recipes is %s", async (_state, enabled) => {
      const recipeTypeId = await createRecipeType();
      await enableRecipes(enabled);
      const itemId = await captureUntyped(`Dinner ${PAGE_URL}`);
      const gateway = scriptedGateway(() => ({
        properties: { name: "Beef goulash" },
        candidates: [{ ...pick(recipeTypeId), confidence: 0.95 }],
      }));

      const [card, ...rest] = await tickWrote(itemId, computationWith(gateway));

      expect(rest).toEqual([]);
      if (enabled) {
        expect(card?.properties.status).toBe("proposed");
        expect(proposalEnvelopeSchema.parse(card?.properties.proposal)).toMatchObject({ target: recipesDatabaseId });
      } else {
        expect(card?.properties.status).toBe("needsClarification");
        expect(card?.properties.proposal ?? null).toBeNull();
      }
    });
  });
});

describe("an item typed to Recipes", () => {
  it("makes no gateway call and no page request and writes no proposal while recipes is off, and proposes the recipe once on", async () => {
    const fixture = await createRecipeInboxItem(dataPool, storage, tenantId, { text: `Dinner ${PAGE_URL}` });
    const gateway = scriptedGateway(() => GOULASH_ANSWER);
    const pages = routedFetch({ [PAGE_URL]: () => htmlPage("<h1>Goulash</h1><p>Beef, onions.</p>") });
    const compute = computationWith(gateway, { fetch: pages.fetch });

    const whileOff = await tickWrote(fixture.itemId, compute);

    expect(gateway.calls).toEqual([]);
    expect(pages.requested).toEqual([]);
    expect(whileOff).toEqual([]);

    await enableRecipes(true);
    const [card, ...rest] = await tickWrote(fixture.itemId, compute);

    expect(rest).toEqual([]);
    expect(pages.requested).toEqual([PAGE_URL]);
    expect(gateway.calls).toHaveLength(1);
    expect(card?.properties.status).toBe("proposed");
    expect(proposalEnvelopeSchema.parse(card?.properties.proposal)).toMatchObject({
      target: recipesDatabaseId,
      properties: { name: "Beef goulash", sourceUrl: PAGE_URL },
    });
  });
});
