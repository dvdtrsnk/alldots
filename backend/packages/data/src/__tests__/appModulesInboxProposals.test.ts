import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { createItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { NotFoundError } from "../errors.js";
import {
  createInboxProposalGetTool,
  createInboxProposalReviseTool,
  createInboxProposalSplitTool,
} from "../inbox/inboxAgentTools.js";
import { listInboxCards } from "../inbox/inboxCardsStore.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import {
  createConfirmProposalRouteHandler,
  createInboxCardsCountRouteHandler,
  createInboxCardsRouteHandler,
  createInboxTypesRouteHandler,
  createRecomputeProposalRouteHandler,
  createReviseProposalRouteHandler,
} from "../inbox/inboxRouteHandlers.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import {
  createAlldotsTickAction,
  type AlldotsTickActionConfig,
  type ComputeAlldotsProposalFn,
} from "../inbox/inboxTickAction.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { recomputeProposalWithClient } from "../inbox/proposalActions.js";
import { assertProposalTargetsOpen, listClosedProposalIds } from "../inbox/proposalClosedTargets.js";
import { splitInboxSourceWithClient } from "../inbox/proposalSplit.js";
import { reviseProposalFromThreadWithClient } from "../inbox/proposalThreadRevision.js";
import { loadInboxCardThreadContext } from "../inbox/threadCardContext.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { createInboxCardThread, type InboxCardThread } from "../testSupport/inboxCardThreadFixtures.js";
import { createRecipeInboxItem } from "../testSupport/recipeInboxFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import type { ItemRow } from "../types.js";

// A pending proposal that targets a database of a disabled app module is left out of the Inbox cards, their count and
// the Overview, and confirming, recomputing, revising or splitting it, or revising a proposal to such a target, is
// refused with 403 `app_module_disabled` over REST and in the `inbox.proposal.*` tools. Inbox types that target such
// a database are left out of `/api/inbox-types`. Nothing is changed: with the app module on again the proposal is
// listed, counted and confirmed as before. Every switch goes through the production route, in tenants of their own
// on the runtime role; a new tenant starts with every app module off. The Inbox badge of the clients is
// `GET /api/inbox/cards/count`.

const SEEDING_HOOK_TIMEOUT_MS = 90_000;
const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;
const LINK = "https://recipes.example.com/goulash";
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };
const NOT_FOUND = { error: true, result: "Proposal not found" };

interface TenantFixture {
  tenantId: string;
  userId: string;
  config: AlldotsTickActionConfig;
  recipesDatabaseId: string;
  tasksDatabaseId: string;
}

const refusalSchema = z.object({ status: z.number(), error: z.string(), message: z.string() });
const sourceSchema = z.object({ envelope: z.object({ target: z.string() }) });
const revisedSchema = z.object({ proposalId: z.string(), revised: z.literal(true) });
const splitSchema = z.object({ siblingProposalIds: z.array(z.string()), split: z.literal(true) });

let adminPool: Pool;
let dataPool: Pool;
let storageDir: string;
let storage: LocalFsBlobStorageWriter;
let tenant: TenantFixture;
let otherTenant: TenantFixture;
/** Items of tenant `tenant` that envelopes name: a Recipe and a Task. */
let recipeItemId: string;
let taskItemId: string;
/** What hangs under them in open databases: a page under each, and an inline database of the Recipe with an item. */
let recipePageId: string;
let taskPageId: string;
let recipeInlineDatabaseId: string;
let recipeInlineItemId: string;

async function seedTenant(): Promise<TenantFixture> {
  const tenantId = await createTestTenant(adminPool);
  // The tick writes its texts in the language of the tenant's user.
  const user = await createUser(adminPool, {
    tenantId,
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(tenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
  return runInTenant(tenantId, () =>
    withTransaction(dataPool, async (client) => {
      const id = async (moduleId: string) => {
        const database = await databasesStore.getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
        return database.id;
      };
      return {
        tenantId,
        userId: user.id,
        config: {
          inboxDatabaseId: await id("inbox"),
          inboxItemTypesDatabaseId: await id("inboxItemTypes"),
          processingProposalsDatabaseId: await id("processingProposals"),
        },
        recipesDatabaseId: await id(RECIPES_MODULE_ID),
        tasksDatabaseId: await id("tasks"),
      };
    }),
  );
}

/** A subpage of the item `hostId` in the open Pages database, made by the production subpage write. */
async function pageUnder(client: PoolClient, hostId: string): Promise<string> {
  const created = await createSubpageWithClient(client, { parent: { itemId: hostId }, title: "Notes" }, "user");
  const id = created.pages[0]?.pageItemId;
  if (!id) throw new Error("The page was not created");
  return id;
}

function inTenant<T>(t: TenantFixture, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(t.tenantId, () => withTransaction(dataPool, fn));
}

const setModules = (t: TenantFixture, patch: Partial<Record<AppModuleKey, boolean>>) =>
  setAppModulesForTest(dataPool, t.tenantId, patch);

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  storageDir = await mkdtemp(join(tmpdir(), "alldots-app-modules-proposals-"));
  storage = new LocalFsBlobStorageWriter(storageDir);
  tenant = await seedTenant();
  otherTenant = await seedTenant();
  await setModules(tenant, { recipes: true });
  [recipeItemId, taskItemId] = await inTenant(tenant, async (client): Promise<[string, string]> => [
    (await createItemWithClient(client, { databaseId: tenant.recipesDatabaseId, properties: { name: "Soup" } })).id,
    (await createItemWithClient(client, { databaseId: tenant.tasksDatabaseId, properties: { name: "Errand" } })).id,
  ]);
  [recipePageId, taskPageId] = await inTenant(tenant, async (client): Promise<[string, string]> => [
    await pageUnder(client, recipeItemId),
    await pageUnder(client, taskItemId),
  ]);
  [recipeInlineDatabaseId, recipeInlineItemId] = await inTenant(tenant, async (client): Promise<[string, string]> => {
    const inline = await databasesStore.createDatabase(client, { name: "Notes", parentItemId: recipeItemId });
    await propertiesStore.createProperty(client, { databaseId: inline.id, key: "name", name: "Name", type: "title" });
    const item = await createItemWithClient(client, { databaseId: inline.id, properties: { name: "Margin note" } });
    return [inline.id, item.id];
  });
}, SEEDING_HOOK_TIMEOUT_MS);

beforeEach(async () => {
  await setModules(tenant, ALL_OFF);
  await setModules(otherTenant, ALL_OFF);
});

afterAll(async () => {
  try {
    await rm(storageDir, { recursive: true, force: true });
  } finally {
    await dataPool?.end();
    await adminPool?.end();
  }
});

const recipeProposal: ComputeAlldotsProposalFn = () => Promise.resolve({ properties: { name: "Beef goulash" } });
const taskProposal: ComputeAlldotsProposalFn = () => Promise.resolve({ properties: { name: "Buy milk" } });

/** Runs the tick for `itemId` and returns the cards it wrote. */
async function tickWrote(t: TenantFixture, itemId: string, compute: ComputeAlldotsProposalFn): Promise<ItemRow[]> {
  const cardsOf = () =>
    inTenant(t, (client) => itemsStore.getAllItemsInDatabase(client, t.config.processingProposalsDatabaseId));
  const before = new Set((await cardsOf()).map((card) => card.id));
  const tick = createAlldotsTickAction(dataPool, compute);
  await runInTenant(t.tenantId, () => tick(t.config, { heartbeatId: "hb", projectItemId: randomUUID(), itemId }));
  return (await cardsOf()).filter((card) => !before.has(card.id));
}

/** A pending proposal into Recipes that the tick computed for an Inbox item typed to Recipes. Switches `recipes` on. */
async function recipeCard(t: TenantFixture): Promise<string> {
  await setModules(t, { recipes: true });
  const fixture = await createRecipeInboxItem(dataPool, storage, t.tenantId, { text: LINK });
  const [card, ...rest] = await tickWrote(t, fixture.itemId, recipeProposal);
  if (!card || rest.length > 0 || card.properties.status !== "proposed") throw new Error("Expected one proposed card");
  return card.id;
}

/** A pending proposal into Tasks that the tick computed for an Inbox item typed to Tasks. */
async function taskCard(t: TenantFixture): Promise<string> {
  const type = await inTenant(t, (client) =>
    createInboxTypeWithClient(client, {
      inboxItemTypesDatabaseId: t.config.inboxItemTypesDatabaseId,
      name: "Errand",
      emoji: "📌",
      status: "active",
      processingMethod: "database",
      targetDatabase: "tasks",
    }),
  );
  const item = await inTenant(t, (client) =>
    createInboxItemWithClient(client, {
      inboxDatabaseId: t.config.inboxDatabaseId,
      date: "2026-11-15",
      time: "12:30",
      text: "Buy milk",
      type: type.id,
    }),
  );
  const [card, ...rest] = await tickWrote(t, item.id, taskProposal);
  if (!card || rest.length > 0 || card.properties.status !== "proposed") throw new Error("Expected one proposed card");
  return card.id;
}

/** A card written as the tick writes one, with the stored envelope `proposal`. */
async function writeCard(t: TenantFixture, status: string, proposal: unknown): Promise<string> {
  const card = await inTenant(t, (client) =>
    createItemWithClient(
      client,
      {
        databaseId: t.config.processingProposalsDatabaseId,
        properties: { kind: "inbox", status, proposal, ...(proposal === null ? {} : { aiProposal: proposal }) },
      },
      { allowedSystemKeys: ["kind", "status", "proposal", "aiProposal"] },
    ),
  );
  return card.id;
}

const readCard = (t: TenantFixture, cardId: string) =>
  inTenant(t, async (client) => {
    const card = await itemsStore.getItemById(client, t.config.processingProposalsDatabaseId, cardId);
    if (!card) throw new Error(`Card ${cardId} is missing`);
    return card;
  });

const countItemsIn = (t: TenantFixture, databaseId: string) =>
  inTenant(t, async (client) => (await itemsStore.getAllItemsInDatabase(client, databaseId)).length);

const identityOf = (t: TenantFixture) => ({ user: { id: t.userId, locale: "en" } });

/** What every surface of the Inbox answers for the tenant: the cards, their `total`, the count and the Overview. */
async function surfaces(t: TenantFixture) {
  const cards = await runInTenant(t.tenantId, () =>
    createInboxCardsRouteHandler(dataPool)({ identity: identityOf(t) }),
  );
  const count = await runInTenant(t.tenantId, () =>
    createInboxCardsCountRouteHandler(dataPool)({ identity: identityOf(t) }),
  );
  const body = z.object({ cards: z.array(z.object({ cardId: z.string() })), total: z.number() }).parse(cards.body);
  const overview = await runInTenant(t.tenantId, () => getOverviewSummary(dataPool, { ownerUserId: t.userId }));
  const store = await inTenant(t, async (client) => ({
    list: await listInboxCards(client, { ownerUserId: t.userId, locale: "en" }),
    count: await countOpenInboxCards(client, { ownerUserId: t.userId }),
  }));
  expect(count.body).toEqual({ total: body.total });
  expect(overview.inboxPending).toBe(body.total);
  expect(store.count).toBe(body.total);
  expect(store.list.total).toBe(body.total);
  expect(store.list.cards.map((card) => card.cardId)).toEqual(body.cards.map((card) => card.cardId));
  return { ids: body.cards.map((card) => card.cardId).sort(), total: body.total };
}

const confirmRoute = (t: TenantFixture, id: string, body: Record<string, unknown> = {}) =>
  runInTenant(t.tenantId, () =>
    createConfirmProposalRouteHandler(dataPool)({ params: { id }, body, identity: identityOf(t) }),
  );
const recomputeRoute = (t: TenantFixture, id: string) =>
  runInTenant(t.tenantId, () =>
    createRecomputeProposalRouteHandler(dataPool)({ params: { id }, body: {}, identity: identityOf(t) }),
  );
const reviseWithRoute = (t: TenantFixture, id: string, body: Record<string, unknown>) =>
  runInTenant(t.tenantId, () =>
    createReviseProposalRouteHandler(dataPool)({ params: { id }, body, identity: identityOf(t) }),
  );
const reviseRoute = (t: TenantFixture, id: string, target: string, name: string) =>
  reviseWithRoute(t, id, { entityKind: "database", target, properties: { name } });

const callTool = <T>(
  t: TenantFixture,
  tool: (runId: string, args: unknown) => Promise<T>,
  runId: string,
  args: unknown,
) => runInTenant(t.tenantId, () => tool(runId, args));

/** A card of the tenant's item thread whose envelope names `target`; recipes is switched on to write it. */
async function thread(t: TenantFixture, target: string) {
  await setModules(t, { recipes: true });
  return createInboxCardThread(dataPool, t.tenantId, { target, properties: { name: "Stew" } });
}

describe("Inbox types", () => {
  async function typeIds(t: TenantFixture): Promise<string[]> {
    const answer = await runInTenant(t.tenantId, () =>
      createInboxTypesRouteHandler(dataPool)({ identity: { user: { locale: "en" } } }),
    );
    return z
      .object({ types: z.array(z.object({ id: z.string() })) })
      .parse(answer.body)
      .types.map((type) => type.id);
  }

  async function createType(t: TenantFixture, name: string, target: "tasks" | typeof RECIPES_MODULE_ID | null) {
    const type = await inTenant(t, (client) =>
      createInboxTypeWithClient(client, {
        inboxItemTypesDatabaseId: t.config.inboxItemTypesDatabaseId,
        name,
        emoji: "📌",
        status: "active",
        processingMethod: target === null ? "pageContent" : "database",
        ...(target === null ? {} : { targetDatabase: target }),
      }),
    );
    return type.id;
  }

  it.each([
    ["off", false],
    ["on", true],
  ])(
    "lists a type that targets Recipes only while recipes is %s, and every other type always",
    async (_state, enabled) => {
      const recipeType = await createType(tenant, "Recipe", RECIPES_MODULE_ID);
      const taskType = await createType(tenant, "Errand", "tasks");
      const noTargetType = await createType(tenant, "Note", null);
      await setModules(tenant, { recipes: enabled });

      const ids = await typeIds(tenant);

      expect(ids.includes(recipeType)).toBe(enabled);
      expect(ids).toEqual(expect.arrayContaining([taskType, noTargetType]));
    },
  );

  it("follows the switch of the tenant it reads, not another tenant's", async () => {
    const recipeType = await createType(tenant, "Recipe", RECIPES_MODULE_ID);
    const otherRecipeType = await createType(otherTenant, "Recipe", RECIPES_MODULE_ID);
    await setModules(otherTenant, { recipes: true });

    expect(await typeIds(tenant)).not.toContain(recipeType);
    expect(await typeIds(otherTenant)).toContain(otherRecipeType);
  });
});

describe("pending proposals in the cards, their count and the Overview", () => {
  it("leaves a pending recipe proposal out of all of them while recipes is off, lists and counts it again once on, and never changes it", async () => {
    const recipe = await recipeCard(tenant);
    const task = await taskCard(tenant);
    const stored = await readCard(tenant, recipe);
    const on = await surfaces(tenant);
    expect(on.ids).toEqual(expect.arrayContaining([recipe, task]));

    await setModules(tenant, { recipes: false });
    const off = await surfaces(tenant);

    expect(off.ids).toEqual(on.ids.filter((id) => id !== recipe));
    expect(off.total).toBe(on.total - 1);
    expect(await readCard(tenant, recipe)).toEqual(stored);

    await setModules(tenant, { recipes: true });

    expect(await surfaces(tenant)).toEqual(on);
    expect(await readCard(tenant, recipe)).toEqual(stored);
  });

  it("leaves a proposal into Tasks in all of them while recipes is off", async () => {
    const task = await taskCard(tenant);

    const { ids } = await surfaces(tenant);

    expect(ids).toContain(task);
  });

  it("follows the switch of the tenant it reads, not another tenant's", async () => {
    const recipe = await recipeCard(tenant);
    const otherRecipe = await recipeCard(otherTenant);
    await setModules(tenant, { recipes: false });

    expect((await surfaces(tenant)).ids).not.toContain(recipe);
    expect((await surfaces(otherTenant)).ids).toContain(otherRecipe);
  });

  /**
   * The surfaces with recipes on and off, before and after `write` adds a card. The cards of earlier tests stay in
   * the tenant, so a test compares the surfaces with themselves rather than with a fixed count.
   */
  async function surfacesAroundNewCard(write: () => Promise<string>) {
    await setModules(tenant, { recipes: true });
    const onBefore = await surfaces(tenant);
    await setModules(tenant, { recipes: false });
    const offBefore = await surfaces(tenant);
    const card = await write();
    const off = await surfaces(tenant);
    await setModules(tenant, { recipes: true });
    const on = await surfaces(tenant);
    return { card, onBefore, offBefore, off, on };
  }

  const stepsOf = (...steps: Array<Record<string, unknown>>) =>
    steps.map((step, index) => ({ ref: `step${index}`, properties: { name: `Step ${index}` }, ...step }));
  const tasksEnvelope = (extra: Record<string, unknown> = {}) => ({
    entityKind: "database",
    target: tenant.tasksDatabaseId,
    properties: { name: "Plan" },
    ...extra,
  });

  it.each([
    {
      name: "a database envelope into Recipes",
      envelope: () => ({ entityKind: "database", target: tenant.recipesDatabaseId, properties: { name: "Stew" } }),
      hidden: true,
    },
    { name: "a database envelope into Tasks", envelope: () => tasksEnvelope(), hidden: false },
    {
      name: "page content of a Recipe",
      envelope: () => ({
        entityKind: "pageContent",
        target: recipeItemId,
        properties: { markdown: "More", placement: "end" },
      }),
      hidden: true,
    },
    {
      name: "page content of a Task",
      envelope: () => ({
        entityKind: "pageContent",
        target: taskItemId,
        properties: { markdown: "More", placement: "end" },
      }),
      hidden: false,
    },
    {
      name: "a database envelope into Recipes written with an upper-case id",
      envelope: () => ({
        entityKind: "database",
        target: tenant.recipesDatabaseId.toUpperCase(),
        properties: { name: "Stew" },
      }),
      hidden: true,
    },
    {
      name: "page content of a Recipe written with an upper-case id",
      envelope: () => ({
        entityKind: "pageContent",
        target: recipeItemId.toUpperCase(),
        properties: { markdown: "More", placement: "end" },
      }),
      hidden: true,
    },
    {
      name: "a page under a Recipe",
      envelope: () => ({
        entityKind: "pageContent",
        target: recipePageId,
        properties: { markdown: "More", placement: "end" },
      }),
      hidden: true,
    },
    {
      name: "a page under a Task",
      envelope: () => ({
        entityKind: "pageContent",
        target: taskPageId,
        properties: { markdown: "More", placement: "end" },
      }),
      hidden: false,
    },
    {
      name: "a database envelope into an inline database of a Recipe",
      envelope: () => ({ entityKind: "database", target: recipeInlineDatabaseId, properties: { name: "Note" } }),
      hidden: true,
    },
    {
      name: "a multi-step envelope that creates into Recipes",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "create", databaseKey: RECIPES_MODULE_ID, role: "secondary" },
          ),
        }),
      hidden: true,
    },
    {
      name: "a multi-step envelope that updates a Recipe",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "update", itemId: recipeItemId, role: "secondary" },
          ),
        }),
      hidden: true,
    },
    {
      name: "a multi-step envelope that updates a Recipe by an upper-case id",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "update", itemId: recipeItemId.toUpperCase(), role: "secondary" },
          ),
        }),
      hidden: true,
    },
    {
      name: "a multi-step envelope that updates an item of an inline database of a Recipe",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "update", itemId: recipeInlineItemId, role: "secondary" },
          ),
        }),
      hidden: true,
    },
    {
      name: "a multi-step envelope whose step into Recipes is disabled",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "create", databaseKey: RECIPES_MODULE_ID, role: "secondary", enabled: false },
          ),
        }),
      hidden: false,
    },
    {
      name: "a multi-step envelope whose step into Recipes is optional and referred to by no step",
      envelope: () =>
        tasksEnvelope({
          operations: stepsOf(
            { op: "create", databaseKey: "tasks", role: "primary" },
            { op: "create", databaseKey: RECIPES_MODULE_ID, role: "secondary", optional: true },
          ),
        }),
      hidden: false,
    },
    { name: "a card with no envelope", envelope: () => null, hidden: false },
  ])("with $name, a card is left out while recipes is off: $hidden", async ({ envelope, hidden }) => {
    const { card, onBefore, offBefore, off, on } = await surfacesAroundNewCard(() =>
      writeCard(tenant, "proposed", envelope()),
    );

    expect(on.ids).toEqual([...onBefore.ids, card].sort());
    expect(on.total).toBe(onBefore.total + 1);
    expect(off.ids).toEqual(hidden ? offBefore.ids : [...offBefore.ids, card].sort());
    expect(off.total).toBe(offBefore.total + (hidden ? 0 : 1));
  });

  it.each([
    ["proposed", true],
    ["needsClarification", true],
    ["invalid", true],
    ["computing", false],
  ])(
    "leaves out a %s card that targets Recipes from the list, and from the count only when it is counted",
    async (status, counted) => {
      const { card, onBefore, offBefore, off, on } = await surfacesAroundNewCard(() =>
        writeCard(tenant, status, {
          entityKind: "database",
          target: tenant.recipesDatabaseId,
          properties: { name: "Stew" },
        }),
      );

      expect(on.ids).toEqual([...onBefore.ids, card].sort());
      expect(on.total).toBe(onBefore.total + (counted ? 1 : 0));
      expect(off.ids).toEqual(offBefore.ids);
      expect(off.total).toBe(offBefore.total);
    },
  );

  it("takes a stored envelope that cannot be read, or has no known kind, to target nothing instead of failing", async () => {
    const closed = new Set([tenant.recipesDatabaseId]);
    const proposals = [
      {
        id: "readable",
        proposal: { entityKind: "database", target: tenant.recipesDatabaseId, properties: { name: "A" } },
      },
      { id: "malformed", proposal: { broken: true } },
      { id: "unknown kind", proposal: { entityKind: "futureKind", target: tenant.recipesDatabaseId, properties: {} } },
      { id: "none", proposal: null },
    ];

    const ids = await inTenant(tenant, (client) =>
      listClosedProposalIds(
        client,
        proposals.map((proposal) => ({ ...proposal, kind: "inbox" })),
        closed,
      ),
    );

    expect([...ids]).toEqual(["readable"]);
  });
});

describe("actions on a pending proposal that targets a closed database", () => {
  /** A refusal changes nothing: the card, the Recipes database and the open cards stay as they were. */
  async function expectRefusedWithoutChange(t: TenantFixture, cardId: string, act: () => Promise<unknown>) {
    const card = await readCard(t, cardId);
    const recipes = await countItemsIn(t, t.recipesDatabaseId);
    const surface = await surfaces(t);

    await expect(act()).rejects.toMatchObject(APP_MODULE_DISABLED);

    expect(await readCard(t, cardId)).toEqual(card);
    expect(await countItemsIn(t, t.recipesDatabaseId)).toBe(recipes);
    expect(await surfaces(t)).toEqual(surface);
  }

  it("refuses to confirm it, and creates the Recipe once recipes is on", async () => {
    const card = await recipeCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, card, () => confirmRoute(tenant, card));

    await setModules(tenant, { recipes: true });
    const recipes = await countItemsIn(tenant, tenant.recipesDatabaseId);
    const answer = await confirmRoute(tenant, card);

    expect(answer.status).toBe(200);
    expect((await readCard(tenant, card)).properties.status).toBe("confirmed");
    expect(await countItemsIn(tenant, tenant.recipesDatabaseId)).toBe(recipes + 1);
  });

  it("refuses to confirm it before it checks the version, so a version the card no longer has is answered with the refusal", async () => {
    const card = await recipeCard(tenant);
    const otherVersion = String(Number((await readCard(tenant, card)).version) + 1);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, card, () => confirmRoute(tenant, card, { ifVersion: otherVersion }));
  });

  it("refuses to recompute it, and queues the tick once recipes is on", async () => {
    const card = await recipeCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, card, () => recomputeRoute(tenant, card));

    await setModules(tenant, { recipes: true });
    await recomputeRoute(tenant, card);

    expect((await readCard(tenant, card)).properties.status).toBe("computing");
  });

  it("refuses to revise it, also to another open target, and revises it once recipes is on", async () => {
    const card = await recipeCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, card, () => reviseRoute(tenant, card, tenant.recipesDatabaseId, "Stew"));
    await expectRefusedWithoutChange(tenant, card, () => reviseRoute(tenant, card, tenant.tasksDatabaseId, "Stew"));

    await setModules(tenant, { recipes: true });
    await reviseRoute(tenant, card, tenant.recipesDatabaseId, "Stew");

    expect(await readCard(tenant, card)).toMatchObject({ properties: { proposal: { properties: { name: "Stew" } } } });
  });

  it("refuses to confirm a card that was confirmed while recipes was on", async () => {
    const card = await recipeCard(tenant);
    await confirmRoute(tenant, card);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, card, () => confirmRoute(tenant, card));
  });

  it("refuses to revise another proposal to a target in Recipes, and revises it once recipes is on", async () => {
    const task = await taskCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, task, () => reviseRoute(tenant, task, tenant.recipesDatabaseId, "Stew"));

    await setModules(tenant, { recipes: true });
    await reviseRoute(tenant, task, tenant.recipesDatabaseId, "Stew");

    expect(await readCard(tenant, task)).toMatchObject({
      properties: { proposal: { target: tenant.recipesDatabaseId } },
    });
  });

  it("refuses to revise a proposal to a Recipe's page content written with an upper-case id before it validates it", async () => {
    const task = await taskCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, task, () =>
      reviseWithRoute(tenant, task, {
        entityKind: "pageContent",
        target: recipeItemId.toUpperCase(),
        properties: { markdown: "More", placement: "end" },
      }),
    );
  });

  it.each([
    {
      name: "the page under a Recipe",
      envelope: () => ({
        entityKind: "pageContent",
        target: recipePageId,
        properties: { markdown: "More", placement: "end" },
      }),
    },
    {
      name: "Recipes written with an upper-case id",
      envelope: () => ({
        entityKind: "database",
        target: tenant.recipesDatabaseId.toUpperCase(),
        properties: { name: "Stew" },
      }),
    },
    {
      name: "an inline database of a Recipe",
      envelope: () => ({ entityKind: "database", target: recipeInlineDatabaseId, properties: { name: "Note" } }),
    },
  ])("refuses to revise a proposal into Tasks to $name, and revises it once recipes is on", async ({ envelope }) => {
    const task = await taskCard(tenant);
    await setModules(tenant, { recipes: false });

    await expectRefusedWithoutChange(tenant, task, () => reviseWithRoute(tenant, task, envelope()));

    await setModules(tenant, { recipes: true });
    await reviseWithRoute(tenant, task, envelope());

    expect(await readCard(tenant, task)).toMatchObject({ properties: { proposal: { target: envelope().target } } });
  });

  it("confirms, recomputes and revises a proposal into Tasks as before while recipes is off", async () => {
    const confirmed = await taskCard(tenant);
    const recomputed = await taskCard(tenant);
    const revised = await taskCard(tenant);
    await setModules(tenant, { recipes: false });
    const tasks = await countItemsIn(tenant, tenant.tasksDatabaseId);

    expect((await confirmRoute(tenant, confirmed)).status).toBe(200);
    await recomputeRoute(tenant, recomputed);
    await reviseRoute(tenant, revised, tenant.tasksDatabaseId, "Buy oat milk");

    expect((await readCard(tenant, confirmed)).properties.status).toBe("confirmed");
    expect(await countItemsIn(tenant, tenant.tasksDatabaseId)).toBe(tasks + 1);
    expect((await readCard(tenant, recomputed)).properties.status).toBe("computing");
    expect(await readCard(tenant, revised)).toMatchObject({
      properties: { proposal: { properties: { name: "Buy oat milk" } } },
    });
  });
});

describe("the switch row an action on a proposal holds", () => {
  interface HeldTransaction {
    pid: number;
    release: () => void;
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
    const done = inTenant(tenant, async (client) => {
      await work(client);
      const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      hold(rows[0]?.pid ?? 0);
      await gate;
    });
    const pid = await Promise.race([held, done]);
    if (typeof pid !== "number") throw new Error("The transaction ended before it could be held");
    return { pid, release, done };
  }

  async function waitUntilBlockedBy(blockerPid: number): Promise<boolean> {
    const deadline = Date.now() + LOCK_PATIENCE_MS;
    while (Date.now() < deadline) {
      const { rows } = await adminPool.query<{ waiting: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
        [blockerPid],
      );
      if (rows[0]?.waiting === true) return true;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return false;
  }

  it("makes a PATCH disabling the app module wait for a recompute that passed the check, which then completes", async () => {
    const card = await recipeCard(tenant);
    const recompute = await holdTransaction((client) =>
      recomputeProposalWithClient(
        client,
        { processingProposalsDatabaseId: tenant.config.processingProposalsDatabaseId },
        card,
        {},
      ),
    );
    const patch = setModules(tenant, { recipes: false });

    try {
      expect(await waitUntilBlockedBy(recompute.pid)).toBe(true);
    } finally {
      recompute.release();
    }
    await Promise.all([recompute.done, patch]);

    expect((await readCard(tenant, card)).properties.status).toBe("computing");
  });

  it("makes a recompute wait for a PATCH disabling the app module, then refuses it and changes nothing", async () => {
    const card = await recipeCard(tenant);
    const stored = await readCard(tenant, card);
    const disabling = await holdTransaction((client) => setAppModules(client, { recipes: false }));
    const outcome = recomputeRoute(tenant, card).then(
      () => undefined,
      (error: unknown) => error,
    );

    try {
      expect(await waitUntilBlockedBy(disabling.pid)).toBe(true);
    } finally {
      disabling.release();
    }
    await disabling.done;

    expect(await outcome).toMatchObject(APP_MODULE_DISABLED);
    expect(await readCard(tenant, card)).toEqual(stored);
  });

  it.each([
    {
      reader: "inbox.proposal.get",
      read: (fixture: InboxCardThread): Promise<unknown> =>
        callTool(tenant, createInboxProposalGetTool(dataPool), fixture.runId, { proposalId: fixture.cardId }),
      closed: NOT_FOUND,
    },
    {
      reader: "the card context of an item thread",
      read: (fixture: InboxCardThread): Promise<unknown> =>
        inTenant(tenant, (client) => loadInboxCardThreadContext(client, fixture.sourceId)),
      closed: null,
    },
  ])(
    "makes $reader wait for a PATCH disabling the app module, then answer as for a closed card",
    async ({ read, closed }) => {
      const fixture = await thread(tenant, tenant.recipesDatabaseId);
      const disabling = await holdTransaction((client) => setAppModules(client, { recipes: false }));
      const outcome = read(fixture);

      try {
        expect(await waitUntilBlockedBy(disabling.pid)).toBe(true);
      } finally {
        disabling.release();
      }
      await disabling.done;

      expect(await outcome).toEqual(closed);
    },
  );

  it("is taken by the check of a stored envelope alone", async () => {
    const card = await recipeCard(tenant);
    const stored = await readCard(tenant, card);
    const check = await holdTransaction((client) => assertProposalTargetsOpen(client, stored));
    const patch = setModules(tenant, { recipes: false });

    try {
      expect(await waitUntilBlockedBy(check.pid)).toBe(true);
    } finally {
      check.release();
    }

    await Promise.all([check.done, patch]);
  });
});

describe("the inbox.proposal tools", () => {
  it.each([
    { name: "Recipes", target: () => tenant.recipesDatabaseId },
    { name: "Recipes, written with an upper-case id", target: () => tenant.recipesDatabaseId.toUpperCase() },
    { name: "an inline database of a Recipe", target: () => recipeInlineDatabaseId },
  ])(
    "answers inbox.proposal.get for a proposal that targets $name as for a missing proposal while recipes is off, and with its envelope once on",
    async ({ target }) => {
      const fixture = await thread(tenant, target());
      const get = createInboxProposalGetTool(dataPool);
      await setModules(tenant, { recipes: false });

      const off = await callTool(tenant, get, fixture.runId, { proposalId: fixture.cardId });
      const missing = await callTool(tenant, get, fixture.runId, { proposalId: randomUUID() });

      expect(off).toEqual(NOT_FOUND);
      expect(off).toEqual(missing);

      await setModules(tenant, { recipes: true });
      const on = await callTool(tenant, get, fixture.runId, { proposalId: fixture.cardId });

      expect(on.error).toBe(false);
      expect(sourceSchema.parse(JSON.parse(on.result))).toMatchObject({ envelope: { target: target() } });
    },
  );

  it("answers inbox.proposal.get for a proposal into Tasks while recipes is off", async () => {
    const fixture = await thread(tenant, tenant.tasksDatabaseId);
    await setModules(tenant, { recipes: false });

    const answer = await callTool(tenant, createInboxProposalGetTool(dataPool), fixture.runId, {
      proposalId: fixture.cardId,
    });

    expect(answer.error).toBe(false);
  });

  it.each([
    { name: "a proposal that targets Recipes to a target in Tasks", from: "recipes", to: "tasks" },
    { name: "a proposal into Tasks to a target in Recipes", from: "tasks", to: "recipes" },
  ] as const)(
    "refuses inbox.proposal.revise of $name while recipes is off, and revises it once on",
    async ({ from, to }) => {
      const databaseOf = { recipes: tenant.recipesDatabaseId, tasks: tenant.tasksDatabaseId };
      const fixture = await thread(tenant, databaseOf[from]);
      await setModules(tenant, { recipes: false });
      const stored = await readCard(tenant, fixture.cardId);
      const args = {
        proposalId: fixture.cardId,
        entityKind: "database",
        target: databaseOf[to],
        ifVersion: stored.version,
        properties: { name: "Stew" },
      };
      const revise = createInboxProposalReviseTool(dataPool);

      const refused = await callTool(tenant, revise, fixture.runId, args);

      expect(refused.error).toBe(true);
      expect(refusalSchema.parse(JSON.parse(refused.result))).toMatchObject({
        status: 403,
        error: "app_module_disabled",
      });
      expect(await readCard(tenant, fixture.cardId)).toEqual(stored);

      await setModules(tenant, { recipes: true });
      const revised = await callTool(tenant, revise, fixture.runId, args);

      expect(revised.error).toBe(false);
      expect(revisedSchema.parse(JSON.parse(revised.result))).toMatchObject({ proposalId: fixture.cardId });
    },
  );

  it.each([
    { name: "a proposal that targets Recipes", from: "recipes", sibling: "tasks" },
    { name: "a proposal into Tasks with a new card that targets Recipes", from: "tasks", sibling: "recipes" },
  ] as const)(
    "refuses inbox.proposal.split of $name while recipes is off, and splits it once on",
    async ({ from, sibling }) => {
      const databaseOf = { recipes: tenant.recipesDatabaseId, tasks: tenant.tasksDatabaseId };
      const fixture = await thread(tenant, databaseOf[from]);
      await setModules(tenant, { recipes: false });
      const stored = await readCard(tenant, fixture.cardId);
      const cardCount = await countItemsIn(tenant, tenant.config.processingProposalsDatabaseId);
      const args = {
        proposalId: fixture.cardId,
        ifVersion: stored.version,
        cards: [
          { entityKind: "database", target: tenant.tasksDatabaseId, properties: { name: "First" } },
          { entityKind: "database", target: databaseOf[sibling], properties: { name: "Second" } },
        ],
      };
      const split = createInboxProposalSplitTool(dataPool);

      const refused = await callTool(tenant, split, fixture.runId, args);

      expect(refused.error).toBe(true);
      expect(refusalSchema.parse(JSON.parse(refused.result))).toMatchObject({
        status: 403,
        error: "app_module_disabled",
      });
      expect(await readCard(tenant, fixture.cardId)).toEqual(stored);
      expect(await countItemsIn(tenant, tenant.config.processingProposalsDatabaseId)).toBe(cardCount);

      await setModules(tenant, { recipes: true });
      const done = await callTool(tenant, split, fixture.runId, args);

      expect(done.error).toBe(false);
      expect(splitSchema.parse(JSON.parse(done.result)).siblingProposalIds).toHaveLength(1);
      expect(await countItemsIn(tenant, tenant.config.processingProposalsDatabaseId)).toBe(cardCount + 1);
    },
  );

  it("refuses inbox.proposal.split of a proposal that targets Recipes before it validates the new cards", async () => {
    const fixture = await thread(tenant, tenant.recipesDatabaseId);
    await setModules(tenant, { recipes: false });
    const stored = await readCard(tenant, fixture.cardId);

    const refused = await callTool(tenant, createInboxProposalSplitTool(dataPool), fixture.runId, {
      proposalId: fixture.cardId,
      ifVersion: stored.version,
      cards: [
        { entityKind: "database", target: tenant.tasksDatabaseId, properties: { name: "First" } },
        { entityKind: "database", target: randomUUID(), properties: { name: "Second" } },
      ],
    });

    expect(refused.error).toBe(true);
    expect(refusalSchema.parse(JSON.parse(refused.result))).toMatchObject({
      status: 403,
      error: "app_module_disabled",
    });
    expect(await readCard(tenant, fixture.cardId)).toEqual(stored);
  });

  describe("a closed card of another item's thread", () => {
    /** Two item threads of the tenant: `own`, the thread that acts, and `foreign`, whose card targets Recipes. */
    async function threadsWithClosedForeignCard() {
      const own = await thread(tenant, tenant.tasksDatabaseId);
      const foreign = await thread(tenant, tenant.recipesDatabaseId);
      await setModules(tenant, { recipes: false });
      return { own, foreign };
    }

    const twoCardsInTasks = () => [
      { entityKind: "database" as const, target: tenant.tasksDatabaseId, properties: { name: "First" } },
      { entityKind: "database" as const, target: tenant.tasksDatabaseId, properties: { name: "Second" } },
    ];

    it.each([
      {
        tool: "inbox.proposal.revise",
        call: (runId: string, proposalId: string) =>
          callTool(tenant, createInboxProposalReviseTool(dataPool), runId, {
            proposalId,
            ifVersion: "1",
            entityKind: "database",
            target: tenant.tasksDatabaseId,
            properties: { name: "Stew" },
          }),
      },
      {
        tool: "inbox.proposal.split",
        call: (runId: string, proposalId: string) =>
          callTool(tenant, createInboxProposalSplitTool(dataPool), runId, {
            proposalId,
            ifVersion: "1",
            cards: twoCardsInTasks(),
          }),
      },
    ])("answers $tool as for an unknown id", async ({ call }) => {
      const { own, foreign } = await threadsWithClosedForeignCard();

      const answer = await call(own.runId, foreign.cardId);

      expect(answer).toEqual(NOT_FOUND);
      expect(answer).toEqual(await call(own.runId, randomUUID()));
    });

    type ThreadAction = (client: PoolClient, own: InboxCardThread, foreign: InboxCardThread) => Promise<unknown>;
    const actions: Array<{ action: string; run: ThreadAction }> = [
      {
        action: "the thread revision",
        run: (client, own, foreign) =>
          reviseProposalFromThreadWithClient(client, tenant.config, {
            proposalId: foreign.cardId,
            subjectItemId: own.sourceId,
            threadId: own.threadId,
            messageId: own.messageId,
            properties: { name: "Stew" },
          }),
      },
      {
        action: "the split",
        run: (client, own, foreign) =>
          splitInboxSourceWithClient(client, tenant.config, {
            proposalId: foreign.cardId,
            subjectItemId: own.sourceId,
            threadId: own.threadId,
            messageId: own.messageId,
            cards: twoCardsInTasks(),
          }),
      },
    ];

    it.each(actions)("is proved to belong to the thread before $action refuses it", async ({ run }) => {
      const { own, foreign } = await threadsWithClosedForeignCard();

      await expect(inTenant(tenant, (client) => run(client, own, foreign))).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});

describe("the card context of an item thread", () => {
  const contextOf = (fixture: InboxCardThread) =>
    inTenant(tenant, (client) => loadInboxCardThreadContext(client, fixture.sourceId));

  it("is left out for an open card that targets Recipes while recipes is off, and given again once on", async () => {
    const fixture = await thread(tenant, tenant.recipesDatabaseId);
    const stored = await readCard(tenant, fixture.cardId);
    await setModules(tenant, { recipes: false });

    expect(await contextOf(fixture)).toBeNull();

    await setModules(tenant, { recipes: true });

    expect(await contextOf(fixture)).toMatchObject({
      card: "open",
      proposalId: fixture.cardId,
      version: stored.version,
      envelope: { target: tenant.recipesDatabaseId },
    });
  });

  it("is left out for a card confirmed into Recipes while recipes is off, and given again once on", async () => {
    const fixture = await thread(tenant, tenant.recipesDatabaseId);
    expect((await confirmRoute(tenant, fixture.cardId)).status).toBe(200);
    await setModules(tenant, { recipes: false });

    expect(await contextOf(fixture)).toBeNull();

    await setModules(tenant, { recipes: true });

    expect(await contextOf(fixture)).toMatchObject({ card: "confirmed", createdItems: [{ label: "Stew" }] });
  });

  it("is given for a card into Tasks while recipes is off", async () => {
    const fixture = await thread(tenant, tenant.tasksDatabaseId);
    await setModules(tenant, { recipes: false });

    expect(await contextOf(fixture)).toMatchObject({ card: "open", proposalId: fixture.cardId });
  });
});
