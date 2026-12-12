import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { closeIdleThreadSessions } from "@alldots/agent-runtime";
import { runInTenant } from "@alldots/shared";
import {
  createChokePoint,
  createPatchAppModulesRouteHandler,
  createUser,
  getDatabaseByModuleId,
  loadFullModuleRegistry,
  seedSystem,
  sendSempMessage,
  withTransaction,
  type DatabaseRow,
} from "@alldots/data";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import type { GatewayModel } from "../modelComposition.js";
import { createSempMessageTask } from "../sempMessageTask.js";
import { createInFlightAgentRuns } from "../inFlightAgentRuns.js";
import { systemPromptOf } from "./transcriptContext.js";

// The `Data schema` of a Semp prompt lists what the run's project may read. A disabled app module's databases, the
// relation properties of open databases that point into them and the options that name them are not part of it.

const SEEDING_TEST_TIMEOUT_MS = 180_000;

interface PromptDatabase {
  databaseId: string;
  key: string | null;
  name: string;
  properties: { key: string; type: string; options: string[] }[];
}

let admin: Pool;
let runtime: Pool;
let tenant: string;
let movies: DatabaseRow;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The production write of the switches: `PATCH /api/app-modules`. */
async function setModules(modules: Record<string, boolean>): Promise<void> {
  const answer = await runInTenant(tenant, () => createPatchAppModulesRouteHandler(runtime)({ body: { modules } }));
  expect(answer.status).toBe(200);
}

function dataSchemaOf(prompt: string): PromptDatabase[] {
  const line = prompt.split("\n").find((candidate) => candidate.startsWith("Data schema: "));
  if (line === undefined) throw new Error("The prompt has no data schema");
  const parsed: unknown = JSON.parse(line.slice("Data schema: ".length));
  if (!Array.isArray(parsed)) throw new Error("The data schema is not a list");
  return parsed.map((entry: unknown): PromptDatabase => {
    if (
      !isRecord(entry) ||
      typeof entry.databaseId !== "string" ||
      typeof entry.name !== "string" ||
      !Array.isArray(entry.properties)
    ) {
      throw new Error("A database entry is malformed");
    }
    const key = entry.key;
    if (typeof key !== "string" && key !== null) throw new Error("A database key is malformed");
    return {
      databaseId: entry.databaseId,
      key,
      name: entry.name,
      properties: entry.properties.map((property: unknown) => {
        if (!isRecord(property) || typeof property.key !== "string" || typeof property.type !== "string") {
          throw new Error("A property is malformed");
        }
        const options = Array.isArray(property.options) ? property.options : [];
        return {
          key: property.key,
          type: property.type,
          options: options.flatMap((option: unknown) =>
            isRecord(option) && typeof option.key === "string" ? [option.key] : [],
          ),
        };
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

  afterEach(async () => {
    await setModules({ books: false, movies: false, recipes: false });
  });

  afterAll(async () => {
    await closeIdleThreadSessions(runtime);
    await runtime?.end();
  });

  /**
   * A Semp conversation on a faux model: `chat` sends one message (into `threadId`, or a new thread) and runs the task,
   * and `prompts` collects the system prompt of every model call.
   */
  async function startConversation(turns: number) {
    const registry = await loadFullModuleRegistry();
    const faux = fauxProvider();
    const prompts: string[] = [];
    faux.setResponses(
      Array.from({ length: turns }, () => (context) => {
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
    const chat = async (text: string, threadId?: string): Promise<string> => {
      const sent = await runInTenant(tenant, () =>
        withTransaction(runtime, (client) =>
          sendSempMessage(client, { text, context: [], hasContext: false, ...(threadId ? { threadId } : {}) }),
        ),
      );
      await runInTenant(tenant, () =>
        task({ threadId: sent.threadId, assistantMessageId: sent.assistantMessageId }, { job: { id: text } }),
      );
      return sent.threadId;
    };
    return { prompts, chat };
  }

  const keys = (schema: PromptDatabase[]) => schema.map((database) => database.key);
  const peopleProperties = (schema: PromptDatabase[]) =>
    schema.find((database) => database.key === "people")?.properties.map((property) => property.key);

  it("leaves out the closed databases and the relation into them, and lists them once their app modules are on", async () => {
    const { prompts, chat } = await startConversation(2);

    await chat("with every app module off");
    await setModules({ books: true, movies: true });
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

  it("leaves out the option of a closed database from the Inbox item types, and lists it once its app module is on", async () => {
    const { prompts, chat } = await startConversation(2);
    const optionsOf = (schema: PromptDatabase[]) =>
      schema
        .find((database) => database.name === "Inbox item types")
        ?.properties.find((property) => property.key === "targetDatabase")?.options;

    await chat("with every app module off");
    await setModules({ recipes: true });
    await chat("with recipes on");

    const [closed, open] = prompts.map((prompt) => dataSchemaOf(prompt));
    if (closed === undefined || open === undefined) throw new Error("Expected two prompts");
    expect(optionsOf(closed)).toContain("tasks");
    expect(optionsOf(closed)).not.toContain("recipes");
    expect(optionsOf(open)).toContain("recipes");
    expect(optionsOf(open)?.filter((key) => key !== "recipes")).toEqual(optionsOf(closed));
  });

  it("rebuilds the session of a conversation that is still live when an app module is switched, and keeps it when nothing changed", async () => {
    const { prompts, chat } = await startConversation(4);
    // Every wake of a conversation opens one `agent_runs` row, so the rows of the thread count the sessions it has had.
    const sessionsOf = async (threadId: string): Promise<number> => {
      const { rows } = await admin.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM agent_runs WHERE thread_id = $1",
        [threadId],
      );
      return rows[0]?.count ?? 0;
    };

    const threadId = await chat("every app module is off");
    const sessions = [await sessionsOf(threadId)];
    await chat("nothing changed", threadId);
    sessions.push(await sessionsOf(threadId));
    await setModules({ books: true, movies: true });
    await chat("books and movies were switched on", threadId);
    sessions.push(await sessionsOf(threadId));
    await setModules({ books: false });
    await chat("books were switched off again", threadId);
    sessions.push(await sessionsOf(threadId));

    // The turn that changed nothing runs in the session of the first; each switch wakes a new one.
    expect(sessions).toEqual([1, 1, 2, 3]);
    // Every model call carries the prompt of the session it runs in.
    expect(prompts).toHaveLength(4);
    const schemas = prompts.map((prompt) => dataSchemaOf(prompt));
    expect(schemas.map((schema) => keys(schema).includes("books"))).toEqual([false, false, true, false]);
    expect(schemas.map((schema) => keys(schema).includes("movies"))).toEqual([false, false, true, true]);
    expect(schemas.map((schema) => peopleProperties(schema)?.includes("watched"))).toEqual([false, false, true, true]);
  });
});
