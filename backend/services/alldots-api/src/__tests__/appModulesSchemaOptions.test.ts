import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import {
  allAppModules,
  createRuntimeRolePool,
  getTenantZeroId,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  APP_MODULES_WITH_DATABASES,
  createChokePoint,
  createUser,
  createViewTypeRegistry,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  mintMcpRunCredential,
  seedSystem,
  withTransaction,
  type AppModuleKey,
  type AppModuleWithDatabases,
  type ChokePoint,
  type DatabaseRow,
  type PasswordResetMailer,
  type PropertyRow,
} from "@alldots/data";
import { createDispatcher } from "../app.js";

// The options of the databases an Inbox item type may target, as the schema routes tell them over REST on the person's
// session and the property tools over `/mcp` on a person's own token (an external client) and on an agent run's
// credential: the option of a database a disabled app module owns is left out, and told again, unchanged, once the app
// module is on. An option route that names such an option is refused 403 `app_module_disabled` on the person's session
// (the option operations are REST only). The switches are written by the production route, `PATCH /api/app-modules`;
// a new tenant starts with every app module off.

type DatabaseAppModuleKey = AppModuleWithDatabases["key"];

const PASSWORD = "s3cret-password";
const TARGET_KEY = "targetDatabase";
const ALL_ON = allAppModules(true);
// An app module that owns no database has no option of the Inbox `targetDatabase` select.
const MODULE_KEYS: readonly DatabaseAppModuleKey[] = APP_MODULES_WITH_DATABASES.map(({ key }) => key);
const OPTION_LABELS: Record<DatabaseAppModuleKey, string> = {
  books: "Books",
  movies: "Movies",
  recipes: "Recipes",
  transcripts: "Transcripts",
};
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

const optionsSchema = z.array(z.looseObject({ key: z.string() }));
const propertyWithConfigOptionsSchema = z.looseObject({
  key: z.string(),
  config: z.looseObject({ options: optionsSchema.optional() }),
});
const propertyWithOptionsSchema = z.looseObject({ key: z.string(), options: optionsSchema.optional() });
const schemaBodySchema = z.looseObject({
  databases: z.array(z.looseObject({ databaseId: z.string(), properties: z.array(propertyWithOptionsSchema) })),
});
const restErrorBodySchema = z.object({
  error: z.object({ code: z.string(), details: z.looseObject({ key: z.string().optional() }).optional() }),
});
const rpcBodySchema = z.object({
  result: z.object({ content: z.array(z.object({ text: z.string() })) }).optional(),
  error: z.unknown().optional(),
});

const keysOf = (options: z.infer<typeof optionsSchema> | undefined): string[] =>
  (options ?? []).map((option) => option.key);

describe("the options of the Inbox item type targets over REST and /mcp", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let cp: ChokePoint;
  let server: Server;
  let baseUrl: string;
  let userId: string;
  let humanHeaders: Record<string, string>;
  let runHeaders: Record<string, string>;
  let inboxTypes: DatabaseRow;
  let targetProperty: PropertyRow;

  const inTenantZero = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(getTenantZeroId(), fn);

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    cp = createChokePoint(runtimePool);
    await resetDatabase(adminPool);
    await inTenantZero(() => seedSystem(runtimePool, createViewTypeRegistry()));
    const email = `${randomUUID()}@example.com`;
    const user = await createUser(adminPool, {
      tenantId: getTenantZeroId(),
      email,
      passwordHash: await hashPassword(PASSWORD),
    });
    userId = user.id;
    const { token } = await inTenantZero(() =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    humanHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const databases = await inTenantZero(() => cp.listDatabases());
    const found = databases.find((database) => database.ownerModuleId === "inboxItemTypes" && database.system);
    if (!found?.ownerProjectItemId) throw new Error("The Inbox item types database is not seeded");
    inboxTypes = found;
    const property = (await inTenantZero(() => cp.listProperties(inboxTypes.id))).find(
      (candidate) => candidate.key === TARGET_KEY,
    );
    if (property === undefined) throw new Error("The Inbox item types have no targetDatabase property");
    targetProperty = property;

    // The Alldots project owns the Inbox item types, so its run credential reads them.
    const alldotsProjectItemId = found.ownerProjectItemId;
    const minted = await inTenantZero(() =>
      withTransaction(runtimePool, (client) =>
        mintMcpRunCredential(client, {
          projectItemId: alldotsProjectItemId,
          capabilities: ["core.database.read", "core.schema.read"],
          userId,
        }),
      ),
    );
    runHeaders = { Authorization: `Bearer ${minted.token}`, "Content-Type": "application/json" };

    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    // The seeded options already name Recipes and Transcripts (an Inbox type may target Recipes, and Transcripts is a
    // select option no Inbox type may target), and neither stores a label. The options of Books and Movies are added
    // through the production route, so the rule is shown not to be one of the seeded options alone: a database becomes
    // a target the same way.
    for (const label of ["Books", "Movies"]) {
      const answer = await rest("POST", `/api/properties/${targetProperty.id}/options`, { label });
      expect(answer.status).toBe(201);
    }
    // Every option of an app module then has a stored label, so a label can be taken by one. The options of Recipes and
    // Transcripts are written while their app modules are on: a write that names one is refused while it is off.
    await setModules({ recipes: true, transcripts: true });
    for (const key of ["recipes", "transcripts"] as const) {
      const labelled = await rest("PATCH", `/api/properties/${targetProperty.id}/options/${key}`, {
        label: OPTION_LABELS[key],
      });
      expect(labelled.status).toBe(200);
    }
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  async function rest(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: humanHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  }

  /** The production write of the switches. */
  async function setModules(modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> {
    expect((await rest("PATCH", "/api/app-modules", { modules })).status).toBe(200);
  }

  /** The status and the text of an answer, for routes that answer no JSON body. */
  async function send(method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: humanHeaders,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  }

  async function okBody(method: string, path: string, body?: unknown): Promise<unknown> {
    const answer = await rest(method, path, body);
    expect(answer.status).toBe(200);
    return answer.body;
  }

  async function toolBody(headers: Record<string, string>, tool: string, args: unknown): Promise<unknown> {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    expect(response.status).toBe(200);
    const parsed = rpcBodySchema.parse(await response.json());
    expect(parsed.error).toBeUndefined();
    const text = parsed.result?.content[0]?.text;
    if (text === undefined) throw new Error("The tool answered no text");
    return JSON.parse(text);
  }

  /** The option keys of `targetDatabase` among `properties` that carry them in `config.options`. */
  const rawTargetKeys = (properties: unknown): string[] => {
    const target = z
      .array(propertyWithConfigOptionsSchema)
      .parse(properties)
      .find((property) => property.key === TARGET_KEY);
    return keysOf(target?.config.options);
  };

  const rawPropertyKeys = (property: unknown): string[] =>
    keysOf(propertyWithConfigOptionsSchema.parse(property).config.options);

  const resolvedTargetKeys = (properties: unknown): string[] => {
    const target = z
      .array(propertyWithOptionsSchema)
      .parse(properties)
      .find((property) => property.key === TARGET_KEY);
    return keysOf(target?.options);
  };

  const CHANNELS: { name: string; optionKeys: () => Promise<string[]> }[] = [
    {
      name: "GET /api/schema",
      optionKeys: async () => {
        const schema = schemaBodySchema.parse(await okBody("GET", "/api/schema"));
        const database = schema.databases.find((candidate) => candidate.databaseId === inboxTypes.id);
        return resolvedTargetKeys(database?.properties);
      },
    },
    {
      name: "GET /api/databases/:id/properties",
      optionKeys: async () => {
        const body = z
          .object({ properties: z.array(propertyWithOptionsSchema) })
          .parse(await okBody("GET", `/api/databases/${inboxTypes.id}/properties`));
        return resolvedTargetKeys(body.properties);
      },
    },
    {
      name: "GET /api/properties?databaseId=",
      optionKeys: async () => {
        const body = z
          .object({ properties: z.array(z.unknown()) })
          .parse(await okBody("GET", `/api/properties?databaseId=${inboxTypes.id}`));
        return rawTargetKeys(body.properties);
      },
    },
    {
      name: "GET /api/properties/:id",
      optionKeys: async () => rawPropertyKeys(await okBody("GET", `/api/properties/${targetProperty.id}`)),
    },
    {
      name: "the config of the answer of PATCH /api/properties/:id",
      optionKeys: async () =>
        rawPropertyKeys(await okBody("PATCH", `/api/properties/${targetProperty.id}`, { name: "Target database" })),
    },
    {
      name: "the options of the answer of PATCH /api/properties/:id",
      optionKeys: async () =>
        resolvedTargetKeys([
          await okBody("PATCH", `/api/properties/${targetProperty.id}`, { name: "Target database" }),
        ]),
    },
    ...[
      { who: "an external client", headers: () => humanHeaders },
      { who: "an agent run's credential", headers: () => runHeaders },
    ].flatMap(({ who, headers }) => [
      {
        name: `alldots.property.list over /mcp for ${who}`,
        optionKeys: async () =>
          rawTargetKeys(await toolBody(headers(), "alldots.property.list", { databaseId: inboxTypes.id })),
      },
      {
        name: `alldots.property.get over /mcp for ${who}`,
        optionKeys: async () =>
          rawPropertyKeys(await toolBody(headers(), "alldots.property.get", { propertyId: targetProperty.id })),
      },
      {
        name: `alldots.property.getByKey over /mcp for ${who}`,
        optionKeys: async () =>
          rawTargetKeys(
            await toolBody(headers(), "alldots.property.getByKey", { databaseId: inboxTypes.id, key: TARGET_KEY }),
          ),
      },
    ]),
  ];

  describe.each(MODULE_KEYS)("the option of %s", (moduleKey) => {
    it.each(CHANNELS)(
      "is left out of $name while the app module is off, and told again, unchanged, once it is on",
      async ({ optionKeys }) => {
        await setModules(ALL_ON);
        const open = await optionKeys();
        expect(open).toContain(moduleKey);

        await setModules({ [moduleKey]: false });
        const closed = await optionKeys();

        expect(closed).toEqual(open.filter((key) => key !== moduleKey));

        await setModules({ [moduleKey]: true });
        expect(await optionKeys()).toEqual(open);
      },
    );
  });

  describe("the option routes", () => {
    /** The options of `targetDatabase` the person is told, in full. */
    const toldOptions = async (): Promise<unknown> =>
      propertyWithConfigOptionsSchema.parse(await okBody("GET", `/api/properties/${targetProperty.id}`)).config.options;

    const WRITES: {
      name: string;
      call: (key: DatabaseAppModuleKey) => Promise<{ status: number; text: string }>;
      statusWhenOn: number;
    }[] = [
      {
        name: "POST /api/properties/:id/options with the label of the option",
        call: (key) => send("POST", `/api/properties/${targetProperty.id}/options`, { label: OPTION_LABELS[key] }),
        // The label is still taken.
        statusWhenOn: 409,
      },
      {
        name: "PATCH /api/properties/:id/options/:key of another option with the label of the option",
        call: (key) =>
          send("PATCH", `/api/properties/${targetProperty.id}/options/tasks`, { label: OPTION_LABELS[key] }),
        // The label is still taken.
        statusWhenOn: 409,
      },
      {
        name: "PATCH /api/properties/:id/options/:key",
        call: (key) => send("PATCH", `/api/properties/${targetProperty.id}/options/${key}`, { color: "#336699" }),
        statusWhenOn: 200,
      },
      {
        name: "DELETE /api/properties/:id/options/:key",
        call: (key) => send("DELETE", `/api/properties/${targetProperty.id}/options/${key}`),
        statusWhenOn: 204,
      },
    ];

    describe.each(MODULE_KEYS)("the option of %s", (moduleKey) => {
      it.each(WRITES)(
        "answers 403 app_module_disabled to $name while the app module is off, writes nothing, and serves it once it is on",
        async ({ call, statusWhenOn }) => {
          await setModules(ALL_ON);
          const before = await toldOptions();

          await setModules({ [moduleKey]: false });
          const refused = await call(moduleKey);

          expect(refused.status).toBe(403);
          const refusal = restErrorBodySchema.parse(JSON.parse(refused.text)).error;
          expect(refusal.code).toBe("app_module_disabled");
          // The refusal does not name the option.
          expect(refusal.details?.key).toBeUndefined();
          await setModules({ [moduleKey]: true });
          expect(await toldOptions()).toEqual(before);

          const served = await call(moduleKey);
          expect(served.status).toBe(statusWhenOn);
          if (statusWhenOn === 409) {
            const conflict = restErrorBodySchema.parse(JSON.parse(served.text)).error;
            expect(conflict.code).toBe("option_label_exists");
            expect(conflict.details?.key).toBe(moduleKey);
          }
          if (statusWhenOn === 204) {
            // Put it back with the key and label it had, for the tests that follow.
            const restored = await rest("POST", `/api/properties/${targetProperty.id}/options`, {
              label: OPTION_LABELS[moduleKey],
            });
            expect(restored.status).toBe(201);
          }
        },
      );
    });
  });
});
