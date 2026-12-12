import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getProperty } from "../chokePoint/propertiesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { RECOGNITION_TARGETS } from "../inbox/inboxRecognition.js";
import { listOpenRecognitionTargets } from "../inbox/proposalOperations.js";
import { INBOX_TYPE_TARGET_DATABASES } from "../inbox/inboxTypeTargets.js";
import { generatePermissionManifest } from "../manifest/permissionManifest.js";
import { generateSchemaProjection, type GenerateSchemaProjectionOptions } from "../manifest/schemaProjection.js";
import { INBOX_ITEM_TYPES_MODULE_ID, INBOX_TYPE_TARGET_DATABASE_KEY } from "../seed/inboxPipelineKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import type { DatabaseRow, PropertyRow } from "../types.js";

// The databases an Inbox item type may target are the options of its `targetDatabase` select. A reader the closed
// databases are hidden from (the signed-in person, an agent's project, an external `/mcp` client) is not told the
// option of a database a disabled app module owns, on any channel that describes the schema, and is told it again,
// unchanged, once the app module is on. Nothing is deleted: the stored property keeps every option. Every switch goes
// through the production path; a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const NOW = new Date("2026-12-11T10:00:00Z");
const ALL_ON: Record<AppModuleKey, boolean> = { books: true, movies: true, recipes: true };
const MODULE_KEYS: readonly AppModuleKey[] = APP_MODULES.map(({ key }) => key);
const EXTERNAL: DatabaseReader = { externalClient: true };

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let inboxTypes: DatabaseRow;
let targetProperty: PropertyRow;
/** The Alldots project: it owns the Inbox item types, so its agent reads them. */
let alldotsProjectItemId: string;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenantId, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return inTenant(() => withTransaction(dataPool, fn));
}

const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, tenantId, modules);

/** What a channel tells a reader of the Inbox item types' `targetDatabase` and of the properties next to it. */
interface Told {
  options: { key: string }[];
  others: unknown;
}

const isOption = (value: unknown): value is { key: string } =>
  typeof value === "object" && value !== null && "key" in value && typeof value.key === "string";

function toldByProperties(properties: PropertyRow[]): Told {
  const target = properties.find((property) => property.key === INBOX_TYPE_TARGET_DATABASE_KEY);
  if (target === undefined) throw new Error("The answer has no targetDatabase property");
  const options = target.config.options;
  if (!Array.isArray(options)) throw new Error("The targetDatabase property has no options");
  return { options: options.filter(isOption), others: properties.filter((property) => property !== target) };
}

async function toldBySchema(options: GenerateSchemaProjectionOptions): Promise<Told> {
  const projection = await inTransaction((client) =>
    generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { ...options, now: NOW }),
  );
  const database = projection.databases.find((candidate) => candidate.databaseId === inboxTypes.id);
  if (database === undefined) throw new Error("The schema does not list the Inbox item types");
  const target = database.properties.find((property) => property.key === INBOX_TYPE_TARGET_DATABASE_KEY);
  if (target === undefined) throw new Error("The schema has no targetDatabase property");
  return {
    options: target.options ?? [],
    others: database.properties.filter((property) => property !== target),
  };
}

/** The three readers a closed database is hidden from; the project of the agent is known once the tenant is seeded. */
const READERS: { who: string; reader: () => DatabaseReader; schema: () => GenerateSchemaProjectionOptions }[] = [
  { who: "the signed-in person", reader: () => PERSON_READER, schema: () => ({ person: true }) },
  {
    who: "an agent's project",
    reader: () => alldotsProjectItemId,
    schema: () => ({ agentProjectItemId: alldotsProjectItemId }),
  },
  { who: "an external client", reader: () => EXTERNAL, schema: () => ({ externalClient: true }) },
];

const CHANNELS: { name: string; read: () => Promise<Told> }[] = [
  ...READERS.flatMap(({ who, reader, schema }) => [
    { name: `the schema projection for ${who}`, read: () => toldBySchema(schema()) },
    {
      name: `property.list for ${who}`,
      read: async () => toldByProperties(await inTenant(() => cp.listProperties(inboxTypes.id, reader()))),
    },
    {
      name: `property.get for ${who}`,
      read: async () => {
        const property = await inTenant(() => cp.getProperty(targetProperty.id, reader()));
        if (property === null) throw new Error("The property was not answered");
        return toldByProperties([property]);
      },
    },
    {
      name: `property.getByKey for ${who}`,
      read: async () =>
        toldByProperties(
          await inTenant(() =>
            cp.findPropertiesByKey(inboxTypes.id, INBOX_TYPE_TARGET_DATABASE_KEY, undefined, reader()),
          ),
        ),
    },
    {
      name: `the answer of a rename of the property for ${who}`,
      read: async () => {
        const { property } = await inTenant(() =>
          cp.updateProperty(targetProperty.id, { name: "Target database" }, undefined, reader()),
        );
        return toldByProperties([property]);
      },
    },
    {
      name: `the answer of a rename of the property with its database for ${who}`,
      read: async () => {
        const { property } = await inTenant(() =>
          cp.updatePropertyWithDatabase(targetProperty.id, { name: "Target database" }, undefined, reader()),
        );
        return toldByProperties([property]);
      },
    },
  ]),
  {
    name: "the permission manifest of the project that owns the Inbox item types",
    read: async () => {
      const manifest = await inTransaction((client) =>
        generatePermissionManifest(client, alldotsProjectItemId, {
          moduleRegistry: new ModuleRegistry(() => new Set()),
        }),
      );
      const database = manifest.databases.find((candidate) => candidate.databaseId === inboxTypes.id);
      const target = database?.properties.find((property) => property.key === INBOX_TYPE_TARGET_DATABASE_KEY);
      if (database === undefined || target === undefined) throw new Error("The manifest has no targetDatabase");
      return { options: target.options ?? [], others: database.properties.filter((property) => property !== target) };
    },
  },
];

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await createTestTenant(adminPool);
  await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await inTenant(() => seedSystem(dataPool, createViewTypeRegistry()));
  cp = createChokePoint(dataPool);
  const database = await inTransaction((client) => getDatabaseByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID));
  if (!database?.ownerProjectItemId) throw new Error("The Inbox item types database is not seeded");
  inboxTypes = database;
  alldotsProjectItemId = database.ownerProjectItemId;
  const property = (await inTenant(() => cp.listProperties(inboxTypes.id))).find(
    (candidate) => candidate.key === INBOX_TYPE_TARGET_DATABASE_KEY,
  );
  if (property === undefined) throw new Error("The Inbox item types have no targetDatabase property");
  targetProperty = property;
  // Recipes is the only wave 1 app module an Inbox type may target. The options of the other two are added through
  // the production option write, so the rule is shown not to be one of Recipes alone: a database becomes a target the
  // same way.
  for (const label of ["Books", "Movies"]) await inTenant(() => cp.addPropertyOption(targetProperty.id, { label }));
}, SEEDING_TEST_TIMEOUT_MS);

afterAll(async () => {
  await dataPool?.end();
});

describe("the options of the databases an Inbox item type may target", () => {
  it("lists every app module of the catalog among the stored options", async () => {
    const stored = await inTransaction((client) => getProperty(client, targetProperty.id));
    const keys = toldByProperties(stored === null ? [] : [stored]).options.map((option) => option.key);

    for (const key of MODULE_KEYS) expect(keys, key).toContain(key);
  });

  describe.each(MODULE_KEYS)("the option of %s", (moduleKey) => {
    it.each(CHANNELS)(
      "is left out of $name while the app module is off, and told again, unchanged, once it is on",
      async ({ read }) => {
        await setModules(ALL_ON);
        const open = await read();
        expect(open.options.map((option) => option.key)).toContain(moduleKey);

        await setModules({ [moduleKey]: false });
        const closed = await read();

        expect(closed.options).toEqual(open.options.filter((option) => option.key !== moduleKey));
        expect(closed.others).toEqual(open.others);

        await setModules({ [moduleKey]: true });
        expect(await read()).toEqual(open);
      },
    );
  });

  it.each(CHANNELS)(
    "is left out of $name for every app module that is off, and for no other target",
    async ({ read }) => {
      await setModules(ALL_ON);
      const open = await read();

      await setModules({ books: false, movies: false, recipes: false });
      const closed = await read();

      expect(closed.options).toEqual(open.options.filter((option) => !MODULE_KEYS.some((key) => key === option.key)));
      expect(closed.options.length).toBeGreaterThan(0);
      expect(closed.others).toEqual(open.others);
    },
  );

  it("keeps every option in the stored property while an app module is off", async () => {
    await setModules({ books: false, movies: false, recipes: false });

    const stored = await inTransaction((client) => getProperty(client, targetProperty.id));
    const keys = toldByProperties(stored === null ? [] : [stored]).options.map((option) => option.key);

    for (const key of MODULE_KEYS) expect(keys, key).toContain(key);
  });
});

describe("the targets an Inbox item type write names", () => {
  const writeTypeTargeting = (targetDatabase: string) =>
    inTenant(() =>
      cp.createItem({
        databaseId: inboxTypes.id,
        properties: {
          name: `Type ${randomUUID()}`,
          emoji: "📌",
          status: "active",
          processingMethod: "database",
          targetDatabase,
        },
      }),
    );

  it.each([
    { state: "off", enabled: false },
    { state: "on", enabled: true },
  ])(
    "lists the targets of the refusal without the one of the Recipes database only while recipes is $state",
    async ({ enabled }) => {
      await setModules({ recipes: enabled });
      // `transcripts` is a stored option but no target of a database type.
      const refusal = await writeTypeTargeting("transcripts").then(
        () => undefined,
        (error: unknown) => error,
      );

      const expected = INBOX_TYPE_TARGET_DATABASES.filter((target) => enabled || target !== RECIPES_MODULE_ID);
      expect(refusal).toBeInstanceOf(ValidationError);
      expect(refusal).toMatchObject({
        message: `processingMethod 'database' requires 'targetDatabase' to be one of ${expected.join(", ")}`,
      });
    },
  );

  it("still accepts a type that targets the Recipes database while recipes is off", async () => {
    await setModules({ recipes: false });

    const type = await writeTypeTargeting(RECIPES_MODULE_ID);

    expect(type.properties.targetDatabase).toBe(RECIPES_MODULE_ID);
  });
});

describe("the direct targets the model may name when it recognizes an Inbox item", () => {
  it.each([
    { state: "off", enabled: false },
    { state: "on", enabled: true },
  ])("leave out the Recipes database only while recipes is $state", async ({ enabled }) => {
    await setModules({ recipes: enabled });

    const targets = await inTransaction((client) => listOpenRecognitionTargets(client));

    expect(targets).toEqual(RECOGNITION_TARGETS.filter((target) => enabled || target !== RECIPES_MODULE_ID));
  });
});
