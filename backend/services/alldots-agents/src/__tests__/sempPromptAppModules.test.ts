import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { closeIdleThreadSessions } from "@alldots/agent-runtime";
import { runInTenant } from "@alldots/shared";
import {
  createChokePoint,
  createUser,
  getDatabaseByModuleId,
  loadFullModuleRegistry,
  seedSystem,
  sendSempMessage,
  withTransaction,
  type DatabaseRow,
} from "@alldots/data";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setTestAppModules,
} from "@alldots/data/testSupport";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import { systemPromptOf } from "./transcriptContext.js";

// The `Data schema` of a Semp prompt lists what the run's project may read. A disabled app module's databases, and the
// relation properties of open databases that point into them, are not part of it.

const SEEDING_TEST_TIMEOUT_MS = 180_000;

interface PromptDatabase {
  databaseId: string;
  key: string | null;
  properties: { key: string; type: string }[];
}

let admin: Pool;
let runtime: Pool;
let tenant: string;
let movies: DatabaseRow;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function dataSchemaOf(prompt: string): PromptDatabase[] {
  const line = prompt.split("\n").find((candidate) => candidate.startsWith("Data schema: "));
  if (line === undefined) throw new Error("The prompt has no data schema");
  const parsed: unknown = JSON.parse(line.slice("Data schema: ".length));
  if (!Array.isArray(parsed)) throw new Error("The data schema is not a list");
  return parsed.map((entry: unknown): PromptDatabase => {
    if (!isRecord(entry) || typeof entry.databaseId !== "string" || !Array.isArray(entry.properties)) {
      throw new Error("A database entry is malformed");
    }
    const key = entry.key;
    if (typeof key !== "string" && key !== null) throw new Error("A database key is malformed");
    return {
      databaseId: entry.databaseId,
      key,
      properties: entry.properties.map((property: unknown) => {
        if (!isRecord(property) || typeof property.key !== "string" || typeof property.type !== "string") {
          throw new Error("A property is malformed");
        }
        return { key: property.key, type: property.type };
      }),
    };
  });
}

describe("the Data schema of a Semp prompt and the app modules", () => {
  beforeAll(async () => {
    admin = getTestPool();
    await resetDatabase(admin);
    runtime = await createRuntimeRolePool(admin, "alldots_data");
    tenant = await createTestTenant(admin);
    await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    });
    await runInTenant(tenant, () => seedSystem(runtime));
    const database = await runInTenant(tenant, () =>
      withTransaction(runtime, (client) => getDatabaseByModuleId(client, "movies")),
    );
    if (!database) throw new Error("The movies database is missing");
    movies = database;
    // The schema of People is locked; the admin pool unlocks it so the relation into Movies/TV is created through the
    // choke point.
    const people = await runInTenant(tenant, () =>
      withTransaction(runtime, (client) => getDatabaseByModuleId(client, "people")),
    );
    if (!people) throw new Error("The people database is missing");
    await admin.query("UPDATE databases SET schema_locked = false WHERE id = $1", [people.id]);
    await runInTenant(tenant, () =>
      createChokePoint(runtime).createRelationProperty({
        sourceDatabaseId: people.id,
        key: "watched",
        name: "Watched",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
      }),
    );
  }, SEEDING_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await closeIdleThreadSessions(runtime);
    await runtime?.end();
  });

  it("leaves out the closed databases and the relation into them, and lists them once their app modules are on", async () => {
    const registry = await loadFullModuleRegistry();
    const faux = fauxProvider();
    const prompts: string[] = [];
    faux.setResponses(
      Array.from({ length: 2 }, () => (context) => {
        prompts.push(systemPromptOf(context) ?? "");
        return fauxAssistantMessage("answer");
      }),
    );
    const gateway: GatewayModel = {
      model: faux.getModel(),
      streamFn: (model, context, options) => faux.provider.streamSimple(model, context, options),
      isBudgetRefusal: () => false,
    };
    const task = createSempMessageTask(runtime, registry, gateway, createInFlightAgentRuns());
    const chat = async (text: string) => {
      const sent = await runInTenant(tenant, () =>
        withTransaction(runtime, (client) => sendSempMessage(client, { text, context: [], hasContext: false })),
      );
      await runInTenant(tenant, () =>
        task({ threadId: sent.threadId, assistantMessageId: sent.assistantMessageId }, { job: { id: text } }),
      );
    };
    const keys = (schema: PromptDatabase[]) => schema.map((database) => database.key);
    const peopleProperties = (schema: PromptDatabase[]) =>
      schema.find((database) => database.key === "people")?.properties.map((property) => property.key);

    await chat("with every app module off");
    await runInTenant(tenant, () => setTestAppModules(runtime, { books: true, movies: true }));
    await chat("with books and movies on");

    expect(prompts).toHaveLength(2);
    const [closed, open] = prompts.map((prompt) => dataSchemaOf(prompt));
    if (closed === undefined || open === undefined) throw new Error("Expected two prompts");
    expect(keys(closed)).toContain("people");
    for (const key of ["books", "movies", "recipes"]) expect(keys(closed), key).not.toContain(key);
    expect(peopleProperties(closed)).not.toContain("watched");
    expect(prompts[0]).not.toContain(movies.id);

    expect(keys(open)).toEqual(expect.arrayContaining(["people", "books", "movies"]));
    expect(keys(open)).not.toContain("recipes");
    expect(peopleProperties(open)).toContain("watched");
  });
});
