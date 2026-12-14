import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import {
  APP_MODULES_WITH_DATABASES,
  type AppModuleKey,
  type AppModuleWithDatabases,
} from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { computeDestructiveResourceProjection } from "../chokePoint/destructiveProjection.js";
import { getProperty } from "../chokePoint/propertiesStore.js";
import { assertReaderPropertyOptionWrite } from "../chokePoint/readerObjectAccess.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { ForbiddenError, OptionLabelExistsError, ValidationError } from "../errors.js";
import { RECOGNITION_TARGETS } from "../inbox/inboxRecognition.js";
import { INBOX_TYPE_TARGET_DATABASES } from "../inbox/inboxTypeTargets.js";
import { listOpenRecognitionTargets } from "../inbox/proposalOperations.js";
import { generatePermissionManifest } from "../manifest/permissionManifest.js";
import { generateSchemaProjection, type GenerateSchemaProjectionOptions } from "../manifest/schemaProjection.js";
import { INBOX_ITEM_TYPES_MODULE_ID, INBOX_TYPE_TARGET_DATABASE_KEY } from "../seed/inboxPipelineKeys.js";
import { RECIPES_MODULE_ID } from "../seed/recipesModuleKeys.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { seedSystem } from "../seed/seedSystem.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import {
  allAppModules,
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import type { DatabaseRow, PropertyRow } from "../types.js";

// The databases an Inbox item type may target are the options of its `targetDatabase` select. A reader the closed
// databases are hidden from (the signed-in person, an agent's project, an external `/mcp` client) is not told the
// option of a database a disabled app module owns, on any channel that describes the schema, and is told it again,
// unchanged, once the app module is on. A write the person requests that names such an option is refused 403
// `app_module_disabled`. Nothing is deleted: the stored property keeps every option. Only that one property is
// touched: an option with the same key in any other select is told as it is. Every switch goes through the production
// path; a new tenant starts with every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const NOW = new Date("2026-12-11T10:00:00Z");
const ALL_ON = allAppModules(true);
const ALL_OFF = allAppModules(false);
/** The app modules whose database is an option of the `targetDatabase` select; an app module that owns none is not one. */
type OptionModuleKey = AppModuleWithDatabases["key"];
const MODULE_KEYS: readonly OptionModuleKey[] = APP_MODULES_WITH_DATABASES.map(({ key }) => key);
const OPTION_LABELS: Record<OptionModuleKey, string> = {
  books: "Books",
  movies: "Movies",
  recipes: "Recipes",
  transcripts: "Transcripts",
};
const EXTERNAL: DatabaseReader = { externalClient: true };

const storedOptionsSchema = z.array(z.looseObject({ key: z.string() }));
const propertyWithOptionsSchema = z.looseObject({ config: z.looseObject({ options: storedOptionsSchema }) });

let adminPool: Pool;
let dataPool: Pool;
let cp: ChokePoint;
let tenantId: string;
let otherTenantId: string;
let inboxTypes: DatabaseRow;
let otherInboxTypes: DatabaseRow;
let targetProperty: PropertyRow;
/** A select of the Inbox item types that is not `targetDatabase`. */
let statusProperty: PropertyRow;
/** A database of the person's own whose selects hold options keyed like the app modules. */
let shelf: DatabaseRow;
let shelfTarget: PropertyRow;
let shelfCategory: PropertyRow;
/** The Alldots project: it owns the Inbox item types, so its agent reads them. */
let alldotsProjectItemId: string;

function inTenant<T>(fn: () => Promise<T>, tenant = tenantId): Promise<T> {
  return runInTenant(tenant, fn);
}

function inTransaction<T>(fn: (client: PoolClient) => Promise<T>, tenant = tenantId): Promise<T> {
  return inTenant(() => withTransaction(dataPool, fn), tenant);
}

const setModules = (modules: Partial<Record<AppModuleKey, boolean>>, tenant = tenantId): Promise<void> =>
  setAppModulesForTest(dataPool, tenant, modules);

/** One property of one database a channel tells a reader about. */
interface Subject {
  databaseId: string;
  property: PropertyRow;
}

const inboxSubject = (): Subject => ({ databaseId: inboxTypes.id, property: targetProperty });

/** What a channel tells a reader of a property and of the properties next to it. */
interface Told {
  options: { key: string }[];
  others: unknown;
}

const isOption = (value: unknown): value is { key: string } =>
  typeof value === "object" && value !== null && "key" in value && typeof value.key === "string";

/** The properties next to `subject`, without the Inbox item types' `targetDatabase`, whose options depend on the switches. */
const othersOf = <T extends { key: string }>(properties: T[], subject: Subject): T[] =>
  properties.filter(
    (property) => property.key !== subject.property.key && property.key !== INBOX_TYPE_TARGET_DATABASE_KEY,
  );

function toldByProperties(properties: PropertyRow[], subject: Subject): Told {
  const target = properties.find((property) => property.key === subject.property.key);
  if (target === undefined) throw new Error(`The answer has no ${subject.property.key} property`);
  const options = target.config.options;
  if (!Array.isArray(options)) throw new Error(`The ${subject.property.key} property has no options`);
  return { options: options.filter(isOption), others: othersOf(properties, subject) };
}

async function toldBySchema(
  options: GenerateSchemaProjectionOptions,
  subject: Subject,
  tenant = tenantId,
): Promise<Told> {
  const projection = await inTransaction(
    (client) => generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { ...options, now: NOW }),
    tenant,
  );
  const database = projection.databases.find((candidate) => candidate.databaseId === subject.databaseId);
  if (database === undefined) throw new Error("The schema does not list the database");
  const target = database.properties.find((property) => property.key === subject.property.key);
  if (target === undefined) throw new Error(`The schema has no ${subject.property.key} property`);
  return { options: target.options ?? [], others: othersOf(database.properties, subject) };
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

/** Every channel that describes `subject()` to a reader, and the permission manifest of the project that owns it. */
function channelsOf(subject: () => Subject): { name: string; read: () => Promise<Told> }[] {
  return [
    ...READERS.flatMap(({ who, reader, schema }) => [
      { name: `the schema projection for ${who}`, read: () => toldBySchema(schema(), subject()) },
      {
        name: `property.list for ${who}`,
        read: async () =>
          toldByProperties(await inTenant(() => cp.listProperties(subject().databaseId, reader())), subject()),
      },
      {
        name: `property.get for ${who}`,
        read: async () => {
          const property = await inTenant(() => cp.getProperty(subject().property.id, reader()));
          if (property === null) throw new Error("The property was not answered");
          return toldByProperties([property], subject());
        },
      },
      {
        name: `property.getByKey for ${who}`,
        read: async () =>
          toldByProperties(
            await inTenant(() =>
              cp.findPropertiesByKey(subject().databaseId, subject().property.key, undefined, reader()),
            ),
            subject(),
          ),
      },
      {
        name: `the answer of a rename of the property for ${who}`,
        read: async () => {
          const { property } = await inTenant(() =>
            cp.updateProperty(subject().property.id, { name: subject().property.name ?? "" }, undefined, reader()),
          );
          return toldByProperties([property], subject());
        },
      },
      {
        name: `the answer of a rename of the property with its database for ${who}`,
        read: async () => {
          const { property } = await inTenant(() =>
            cp.updatePropertyWithDatabase(
              subject().property.id,
              { name: subject().property.name ?? "" },
              undefined,
              reader(),
            ),
          );
          return toldByProperties([property], subject());
        },
      },
    ]),
    {
      name: "the permission manifest of the project that owns the database",
      read: async () => {
        const manifest = await inTransaction((client) =>
          generatePermissionManifest(client, alldotsProjectItemId, {
            moduleRegistry: new ModuleRegistry(() => new Set()),
          }),
        );
        const database = manifest.databases.find((candidate) => candidate.databaseId === subject().databaseId);
        const target = database?.properties.find((property) => property.key === subject().property.key);
        if (database === undefined || target === undefined) throw new Error("The manifest has no such property");
        return { options: target.options ?? [], others: othersOf(database.properties, subject()) };
      },
    },
  ];
}

const CHANNELS = channelsOf(inboxSubject);

/** Selects whose options are keyed like an app module without being the option of a database it owns. */
const LOOKALIKES: { name: string; subject: () => Subject }[] = [
  {
    name: "the status select of the Inbox item types",
    subject: () => ({ databaseId: inboxTypes.id, property: statusProperty }),
  },
  {
    name: "a select keyed targetDatabase of a database of the person's own",
    subject: () => ({ databaseId: shelf.id, property: shelfTarget }),
  },
  {
    name: "another select of a database of the person's own",
    subject: () => ({ databaseId: shelf.id, property: shelfCategory }),
  },
];

const LOOKALIKE_CHANNELS = LOOKALIKES.flatMap(({ name, subject }) =>
  channelsOf(subject).map((channel) => ({ name: `${channel.name}, ${name}`, read: channel.read })),
);

async function storedOptions(): Promise<z.infer<typeof storedOptionsSchema>> {
  const stored = await inTransaction((client) => getProperty(client, targetProperty.id));
  return propertyWithOptionsSchema.parse(stored).config.options;
}

/** Seeds a tenant with one user, as the others of this file are. */
async function seedTenant(): Promise<string> {
  const id = await createTestTenant(adminPool);
  await createUser(adminPool, { tenantId: id, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await runInTenant(id, () => seedSystem(dataPool, createViewTypeRegistry()));
  return id;
}

async function inboxTypesOf(tenant: string): Promise<DatabaseRow> {
  const database = await inTransaction((client) => getDatabaseByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID), tenant);
  if (!database?.ownerProjectItemId) throw new Error("The Inbox item types database is not seeded");
  return database;
}

async function propertyOf(databaseId: string, key: string, tenant = tenantId): Promise<PropertyRow> {
  const property = (await inTenant(() => cp.listProperties(databaseId), tenant)).find(
    (candidate) => candidate.key === key,
  );
  if (property === undefined) throw new Error(`The database has no ${key} property`);
  return property;
}

beforeAll(async () => {
  adminPool = getTestPool();
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  await resetDatabase(adminPool);
  tenantId = await seedTenant();
  otherTenantId = await seedTenant();
  cp = createChokePoint(dataPool);
  inboxTypes = await inboxTypesOf(tenantId);
  otherInboxTypes = await inboxTypesOf(otherTenantId);
  if (!inboxTypes.ownerProjectItemId) throw new Error("The Inbox item types database has no project");
  alldotsProjectItemId = inboxTypes.ownerProjectItemId;
  targetProperty = await propertyOf(inboxTypes.id, INBOX_TYPE_TARGET_DATABASE_KEY);
  statusProperty = await propertyOf(inboxTypes.id, "status");
  // The seeded options already name Recipes and Transcripts (an Inbox type may target Recipes, and Transcripts is a
  // select option no Inbox type may target), and neither stores a label. The options of Books and Movies are added through
  // the production option write, so the rule is shown not to be one of the seeded options alone: a database becomes a
  // target the same way. Every option of an app module then has a stored label, so a label can be taken by one.
  for (const label of ["Books", "Movies"]) await inTenant(() => cp.addPropertyOption(targetProperty.id, { label }));
  for (const [optionKey, label] of [
    [RECIPES_MODULE_ID, OPTION_LABELS.recipes],
    [TRANSCRIPTS_MODULE_ID, OPTION_LABELS.transcripts],
  ] as const) {
    await inTenant(() => cp.updatePropertyOption(targetProperty.id, optionKey, { label }, "en"));
  }
  // Options keyed like the app modules where they name no database: another select of the Inbox item types, and two
  // selects of a database of the person's own, one of them keyed like the Inbox item types' select.
  for (const key of MODULE_KEYS) {
    await inTenant(() => cp.addPropertyOption(statusProperty.id, { label: OPTION_LABELS[key] }));
  }
  shelf = await inTenant(() => cp.createDatabase({ name: "Shelf", ownerProjectItemId: alldotsProjectItemId }));
  const shelfOptions = [
    ...MODULE_KEYS.map((key) => ({ key, label: OPTION_LABELS[key] })),
    { key: "other", label: "Other" },
  ];
  const createShelfSelect = (key: string, name: string) =>
    inTenant(() =>
      cp.createProperty({ databaseId: shelf.id, key, name, type: "select", config: { options: shelfOptions } }),
    );
  shelfTarget = await createShelfSelect(INBOX_TYPE_TARGET_DATABASE_KEY, "Target");
  shelfCategory = await createShelfSelect("category", "Category");
}, SEEDING_TEST_TIMEOUT_MS);

afterAll(async () => {
  await dataPool?.end();
});

describe("the options of the databases an Inbox item type may target", () => {
  it("lists every app module of the catalog among the stored options", async () => {
    const keys = (await storedOptions()).map((option) => option.key);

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
    "is not changed in $name by the switch of an app module that owns no database",
    async ({ read }) => {
      await setModules(ALL_ON);
      const open = await read();

      await setModules({ finance: false });

      expect(await read()).toEqual(open);
    },
  );

  it.each(CHANNELS)(
    "is left out of $name for every app module that is off, and for no other target",
    async ({ read }) => {
      await setModules(ALL_ON);
      const open = await read();

      await setModules(ALL_OFF);
      const closed = await read();

      expect(closed.options).toEqual(open.options.filter((option) => !MODULE_KEYS.some((key) => key === option.key)));
      expect(closed.options.length).toBeGreaterThan(0);
      expect(closed.others).toEqual(open.others);
    },
  );

  it("keeps every option in the stored property while an app module is off", async () => {
    await setModules(ALL_OFF);

    const keys = (await storedOptions()).map((option) => option.key);

    for (const key of MODULE_KEYS) expect(keys, key).toContain(key);
  });

  it.each(LOOKALIKE_CHANNELS)(
    "tells $name its options as they are with every app module off, whatever their keys",
    async ({ read }) => {
      await setModules(ALL_ON);
      const open = await read();
      expect(open.options.map((option) => option.key)).toEqual(expect.arrayContaining([...MODULE_KEYS]));

      await setModules(ALL_OFF);

      expect(await read()).toEqual(open);
    },
  );

  describe("with two tenants", () => {
    /** The option keys the person of `tenant` is told on two of the channels. */
    const toldKeys = async (tenant: string, databaseId: string): Promise<{ schema: string[]; list: string[] }> => {
      const subject: Subject = {
        databaseId,
        property: await propertyOf(databaseId, INBOX_TYPE_TARGET_DATABASE_KEY, tenant),
      };
      const schema = await toldBySchema({ person: true }, subject, tenant);
      const list = toldByProperties(
        await inTenant(() => cp.listProperties(databaseId, PERSON_READER), tenant),
        subject,
      );
      return { schema: schema.options.map((option) => option.key), list: list.options.map((option) => option.key) };
    };

    it.each([
      { state: "on in the first tenant only", first: true },
      { state: "on in the second tenant only", first: false },
    ])("follows the switch of the tenant it reads, not another tenant's, with recipes $state", async ({ first }) => {
      await setModules({ recipes: first }, tenantId);
      await setModules({ recipes: !first }, otherTenantId);

      const told = [
        { enabled: first, ...(await toldKeys(tenantId, inboxTypes.id)) },
        { enabled: !first, ...(await toldKeys(otherTenantId, otherInboxTypes.id)) },
      ];

      for (const { enabled, schema, list } of told) {
        expect(schema.includes(RECIPES_MODULE_ID)).toBe(enabled);
        expect(list.includes(RECIPES_MODULE_ID)).toBe(enabled);
      }
    });
  });
});

describe("a write that names the option of a database of a disabled app module", () => {
  const attempt = (write: () => Promise<unknown>): Promise<{ value?: unknown; error?: unknown }> =>
    write().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );

  /**
   * The writes the person can request on an option (the option routes are REST only), as the person's reader. The
   * add names the option by its label, which the option stores.
   */
  const WRITES: {
    name: string;
    write: (key: OptionModuleKey) => Promise<unknown>;
    whenOn: (key: OptionModuleKey, outcome: { value?: unknown; error?: unknown }) => Promise<void>;
  }[] = [
    {
      name: "adding an option with the label of the option",
      write: (key) =>
        inTenant(() =>
          cp.addPropertyOption(targetProperty.id, { label: OPTION_LABELS[key] }, undefined, PERSON_READER),
        ),
      whenOn: (key, { error }) => {
        // The label is still taken.
        expect(error).toBeInstanceOf(OptionLabelExistsError);
        expect(error).toMatchObject({ details: { key } });
        return Promise.resolve();
      },
    },
    {
      name: "renaming another option to the label of the option",
      write: (key) =>
        inTenant(() =>
          cp.updatePropertyOption(
            targetProperty.id,
            "tasks",
            { label: OPTION_LABELS[key] },
            "en",
            undefined,
            PERSON_READER,
          ),
        ),
      whenOn: (key, { error }) => {
        // The label is still taken.
        expect(error).toBeInstanceOf(OptionLabelExistsError);
        expect(error).toMatchObject({ details: { key } });
        return Promise.resolve();
      },
    },
    {
      name: "changing the color of the option",
      write: (key) =>
        inTenant(() =>
          cp.updatePropertyOption(targetProperty.id, key, { color: "#336699" }, "en", undefined, PERSON_READER),
        ),
      whenOn: (key, { value, error }) => {
        expect(error).toBeUndefined();
        expect(value).toMatchObject({ key, color: "#336699" });
        return Promise.resolve();
      },
    },
    {
      name: "removing the option",
      write: (key) => inTenant(() => cp.removePropertyOption(targetProperty.id, key, undefined, PERSON_READER)),
      whenOn: async (key, { error }) => {
        expect(error).toBeUndefined();
        expect((await storedOptions()).map((option) => option.key)).not.toContain(key);
        // Put it back with the key and label it had, for the tests that follow.
        await inTenant(() =>
          cp.addPropertyOption(targetProperty.id, { label: OPTION_LABELS[key] }, undefined, PERSON_READER),
        );
      },
    },
  ];

  describe.each(MODULE_KEYS)("the option of %s", (moduleKey) => {
    it.each(WRITES)(
      "refuses $name with 403 app_module_disabled while the app module is off, writes nothing, and allows it once it is on",
      async ({ write, whenOn }) => {
        await setModules({ ...ALL_ON, [moduleKey]: false });
        const before = await storedOptions();

        const refused = await attempt(() => write(moduleKey));

        expect(refused.value).toBeUndefined();
        expect(refused.error).toBeInstanceOf(ForbiddenError);
        expect(refused.error).toMatchObject({ code: "app_module_disabled" });
        expect(await storedOptions()).toEqual(before);

        await setModules({ [moduleKey]: true });
        await whenOn(moduleKey, await attempt(() => write(moduleKey)));
      },
    );
  });

  it.each([
    {
      name: "adding an option with the label of a visible option",
      write: (label: string) =>
        inTenant(() => cp.addPropertyOption(targetProperty.id, { label }, undefined, PERSON_READER)),
    },
    {
      name: "renaming another option to the label of a visible option",
      write: (label: string) =>
        inTenant(() => cp.updatePropertyOption(targetProperty.id, "tasks", { label }, "en", undefined, PERSON_READER)),
    },
  ])("still answers $name with option_label_exists and its key while every app module is off", async ({ write }) => {
    await setModules(ALL_OFF);
    const before = await storedOptions();
    const visible = await inTenant(() =>
      cp.addPropertyOption(targetProperty.id, { label: "Scratch" }, undefined, PERSON_READER),
    );
    try {
      const refused = await attempt(() => write("Scratch"));

      expect(refused.value).toBeUndefined();
      expect(refused.error).toBeInstanceOf(OptionLabelExistsError);
      expect(refused.error).toMatchObject({ code: "option_label_exists", details: { key: visible.key } });
    } finally {
      await inTenant(() => cp.removePropertyOption(targetProperty.id, visible.key, undefined, PERSON_READER));
    }
    await setModules(ALL_ON);

    expect(await storedOptions()).toEqual(before);
  });

  it("still lets the person write the other options with every app module off, and keeps the options of the app modules as stored", async () => {
    await setModules(ALL_ON);
    const before = await storedOptions();

    await setModules(ALL_OFF);
    const added = await inTenant(() =>
      cp.addPropertyOption(targetProperty.id, { label: "Scratch" }, undefined, PERSON_READER),
    );
    await inTenant(() =>
      cp.updatePropertyOption(targetProperty.id, "tasks", { color: "#336699" }, "en", undefined, PERSON_READER),
    );
    await inTenant(() => cp.removePropertyOption(targetProperty.id, added.key, undefined, PERSON_READER));
    await setModules(ALL_ON);

    expect(await storedOptions()).toEqual(
      before.map((option) => (option.key === "tasks" ? { ...option, color: "#336699" } : option)),
    );
  });
});

describe("the switch rows the check of an option write takes", () => {
  /** Whether no transaction holds a switch row of the tenant: all of them can be locked at once without waiting. */
  async function switchesAreFree(): Promise<boolean> {
    const client = await adminPool.connect();
    try {
      await client.query("BEGIN");
      try {
        await client.query("SELECT 1 FROM tenant_app_modules WHERE tenant_id = $1 FOR UPDATE NOWAIT", [tenantId]);
        return true;
      } catch (error) {
        // 55P03: another transaction holds a row. Anything else is a failure of the test.
        if (error instanceof Error && Reflect.get(error, "code") === "55P03") return false;
        throw error;
      } finally {
        await client.query("ROLLBACK");
      }
    } finally {
      client.release();
    }
  }

  // Only the select `targetDatabase` of the Inbox item types lists databases, so only a write that names one of its
  // options has to see the switches as they are when it commits. A select that merely looks like it names no database,
  // takes no switch row and makes the `PATCH /api/app-modules` of nobody wait.
  const LISTS_DATABASES = "the select targetDatabase of the Inbox item types";
  const LOOKS_LIKE_IT = "a select keyed targetDatabase of a database of the person's own";
  it.each<{
    name: string;
    property: () => PropertyRow;
    state: "on" | "off";
    holds: boolean;
    refuses: boolean;
  }>([
    { name: LISTS_DATABASES, property: () => targetProperty, state: "on", holds: true, refuses: false },
    { name: LISTS_DATABASES, property: () => targetProperty, state: "off", holds: true, refuses: true },
    { name: LOOKS_LIKE_IT, property: () => shelfTarget, state: "on", holds: false, refuses: false },
    { name: LOOKS_LIKE_IT, property: () => shelfTarget, state: "off", holds: false, refuses: false },
    {
      name: "another select of the Inbox item types",
      property: () => statusProperty,
      state: "off",
      holds: false,
      refuses: false,
    },
    {
      name: "another select of a database of the person's own",
      property: () => shelfCategory,
      state: "off",
      holds: false,
      refuses: false,
    },
  ])(
    "checks the write of an option of $name with the switch rows held: $holds, and the write refused: $refuses, with every app module $state",
    async ({ property, state, holds, refuses }) => {
      await setModules(state === "on" ? ALL_ON : ALL_OFF);
      expect(await switchesAreFree()).toBe(true);

      const outcome = await inTransaction(async (client) => {
        const refused = await assertReaderPropertyOptionWrite(client, PERSON_READER, property().id, "books").then(
          () => false,
          (error: unknown) => {
            if (error instanceof ForbiddenError && error.code === "app_module_disabled") return true;
            throw error;
          },
        );
        return { refused, held: !(await switchesAreFree()) };
      });

      expect(outcome).toEqual({ refused: refuses, held: holds });
      expect(await switchesAreFree()).toBe(true);
    },
  );
});

describe("the projection of a request to delete the property", () => {
  const project = () =>
    inTransaction((client) =>
      computeDestructiveResourceProjection(client, {
        operation: "property.delete",
        input: { propertyId: targetProperty.id },
      }),
    );

  it("reports the property without the option of a disabled app module, and hashes the stored property in every state", async () => {
    await setModules(ALL_ON);
    const open = await project();
    await setModules({ recipes: false });
    const closed = await project();

    const optionKeys = (resource: unknown) =>
      propertyWithOptionsSchema.parse(resource).config.options.map((option) => option.key);
    expect(optionKeys(open.currentResource)).toContain(RECIPES_MODULE_ID);
    expect(optionKeys(closed.currentResource)).toEqual(
      optionKeys(open.currentResource).filter((key) => key !== RECIPES_MODULE_ID),
    );
    // A switch of an app module does not make a pending request conflict.
    expect(closed.snapshot).toEqual(open.snapshot);
  });
});

describe("an Inbox item type write", () => {
  it("still accepts a type that targets the Recipes database while recipes is off", async () => {
    await setModules({ recipes: false });

    const type = await inTenant(() =>
      cp.createItem({
        databaseId: inboxTypes.id,
        properties: {
          name: `Type ${randomUUID()}`,
          emoji: "📌",
          status: "active",
          processingMethod: "database",
          targetDatabase: RECIPES_MODULE_ID,
        },
      }),
    );

    expect(type.properties.targetDatabase).toBe(RECIPES_MODULE_ID);
  });

  const typeProperties = (patch: Record<string, unknown>) => ({
    name: `Type ${randomUUID()}`,
    emoji: "📌",
    status: "active",
    ...patch,
  });

  // The write of a target that is none of the targets is refused with the list of the targets it accepts, which leaves
  // out the one of an app module that is off: the list is a channel that tells what the schema does not.
  describe.each([
    { state: "off", enabled: false },
    { state: "on", enabled: true },
  ])("that names no target while recipes is $state", ({ enabled }) => {
    const NO_TARGET = { processingMethod: "database", targetDatabase: "nonsense" };
    const WRITES: { name: string; write: () => Promise<unknown> }[] = [
      {
        name: "a create",
        write: () =>
          inTenant(() => cp.createItem({ databaseId: inboxTypes.id, properties: typeProperties(NO_TARGET) })),
      },
      {
        name: "an update",
        write: async () => {
          const type = await inTenant(() =>
            cp.createItem({
              databaseId: inboxTypes.id,
              properties: typeProperties({ processingMethod: "pageContent" }),
            }),
          );
          return inTenant(() =>
            cp.updateItem({ databaseId: inboxTypes.id, itemId: type.id, propertiesPatch: NO_TARGET }),
          );
        },
      },
    ];

    it.each(WRITES)("refuses $name with the targets of the app modules that are on", async ({ write }) => {
      await setModules({ recipes: enabled });

      const refused = await write().then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(refused).toBeInstanceOf(ValidationError);
      expect(refused).toMatchObject({
        message: `processingMethod 'database' requires 'targetDatabase' to be one of ${INBOX_TYPE_TARGET_DATABASES.filter(
          (target) => enabled || target !== RECIPES_MODULE_ID,
        ).join(", ")}`,
      });
    });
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
