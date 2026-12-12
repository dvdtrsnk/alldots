import "../domainWriteHooks.js";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { readJobPayloadsByIdentifier } from "@alldots/queue/testSupport";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { createUser } from "../auth/usersStore.js";
import { APP_MODULES, type AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { getItemAutomation } from "../library/itemAutomationStore.js";
import {
  LIBRARY_METADATA_RETRY_SWEEP_ACTION_ID,
  LIBRARY_METADATA_TRIGGER_ACTION_ID,
  createLibraryMetadataRetrySweepAction,
  createLibraryMetadataTriggerAction,
} from "../library/libraryMetadataActions.js";
import type { LibraryMetadataFetcher } from "../library/libraryMetadataJob.js";
import { LocalFsBlobStorageWriter } from "../mail/blobStorage.js";
import {
  createHeartbeatHistoryTool,
  createHeartbeatListTool,
  createHeartbeatTriggerTool,
  type HeartbeatAgentToolResult,
} from "../scheduler/heartbeatAgentTools.js";
import { buildHeartbeatToolApprovalDescription } from "../scheduler/heartbeatApprovalDescription.js";
import {
  createHeartbeatCreateTool,
  createHeartbeatSetEnabledTool,
  createHeartbeatUpdateTool,
} from "../scheduler/heartbeatWriteAgentTools.js";
import { createActionRegistry } from "../scheduler/actions.js";
import {
  createHeartbeat,
  manualHeartbeatFireJobKey,
  triggerOnItemEventHeartbeats,
  type HeartbeatOrigin,
} from "../scheduler/schedulerStore.js";
import { handleHeartbeatSweepTask } from "../scheduler/sweep.js";
import { seedSystem } from "../seed/seedSystem.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createSempChatThread } from "../sempThreads/sempThreadsStore.js";
import { setAppModulesForTest } from "../testSupport/appModuleFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";
import { createCoreTaskList } from "../worker.js";

// A disabled app module starts no new work and hides its heartbeats from agents; work that started before stays.
// Every switch below goes through the production path (`PATCH /api/app-modules`); a new tenant has every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const DAILY_RULE = { kind: "dailyTime", at: "09:00" } as const;
const UNKNOWN_DATABASE = "'rule.databaseId' does not reference an existing database";
const ALL_OFF: Record<AppModuleKey, boolean> = Object.fromEntries(APP_MODULES.map(({ key }) => [key, false])) as Record<
  AppModuleKey,
  boolean
>;
const COVER_BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

let admin: Pool;
let runtime: Pool;
let tenantId: string;
let storageRoot: string;

const fireJobSchema = z.object({
  tenantId: z.string().nullable(),
  payload: z.object({
    heartbeatId: z.string(),
    occurrenceId: z.string().optional(),
    generation: z.number().optional(),
    itemId: z.string().optional(),
  }),
});
const idRow = z.object({ id: z.string() });

function inTenant<T>(fn: () => Promise<T>, scope = tenantId): Promise<T> {
  return runInTenant(scope, fn);
}

function setModules(modules: Partial<Record<AppModuleKey, boolean>>, scope = tenantId): Promise<void> {
  return setAppModulesForTest(runtime, scope, modules);
}

async function seedTenant(): Promise<string> {
  const id = await createTestTenant(admin);
  await createUser(admin, { tenantId: id, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await runInTenant(id, () => seedSystem(runtime));
  return id;
}

async function databaseId(moduleId: string, scope = tenantId): Promise<string> {
  return inTenant(async () => {
    const { rows } = await runtime.query("SELECT id FROM databases WHERE owner_module_id = $1", [moduleId]);
    return idRow.parse(rows[0]).id;
  }, scope);
}

async function projectOf(moduleId: string, scope = tenantId): Promise<string> {
  return inTenant(async () => {
    const { rows } = await runtime.query(
      "SELECT owner_project_item_id AS id FROM databases WHERE owner_module_id = $1",
      [moduleId],
    );
    return idRow.parse(rows[0]).id;
  }, scope);
}

/** The seeded daily retry heartbeat (`core.libraryMetadataRetrySweep`) of an app module's database. */
async function retryHeartbeatOf(moduleId: string, scope = tenantId): Promise<string> {
  const library = await databaseId(moduleId, scope);
  return inTenant(async () => {
    const { rows } = await runtime.query(
      "SELECT id FROM project_heartbeats WHERE action_id = $1 AND action_config ->> 'databaseId' = $2",
      [LIBRARY_METADATA_RETRY_SWEEP_ACTION_ID, library],
    );
    expect(rows).toHaveLength(1);
    return idRow.parse(rows[0]).id;
  }, scope);
}

/** The seeded `onItemEvent` heartbeat (`core.libraryMetadataTrigger`) of an app module's database. */
async function triggerHeartbeatOf(moduleId: string, scope = tenantId): Promise<string> {
  const library = await databaseId(moduleId, scope);
  return inTenant(async () => {
    const { rows } = await runtime.query(
      "SELECT id FROM project_heartbeats WHERE action_id = $1 AND action_config ->> 'databaseId' = $2",
      [LIBRARY_METADATA_TRIGGER_ACTION_ID, library],
    );
    expect(rows).toHaveLength(1);
    return idRow.parse(rows[0]).id;
  }, scope);
}

/** A heartbeat of an ordinary project (one that owns no database), of the `system` origin unless `origin` says so. */
function newHeartbeat(
  projectItemId: string,
  name: string,
  rule: unknown = DAILY_RULE,
  actionId = "core.agentRun",
  origin: HeartbeatOrigin = "system",
): Promise<string> {
  return inTenant(async () => {
    const heartbeat = await withTransaction(runtime, (client) =>
      createHeartbeat(client, { projectItemId, name, rule, actionId, origin }),
    );
    return heartbeat.id;
  });
}

interface HeartbeatState {
  enabled: boolean;
  next_fire_at: Date | null;
  last_fired_at: Date | null;
  last_error: string | null;
}

async function stateOf(heartbeatId: string): Promise<HeartbeatState> {
  const { rows } = await admin.query<HeartbeatState>(
    "SELECT enabled, next_fire_at, last_fired_at, last_error FROM project_heartbeats WHERE id = $1",
    [heartbeatId],
  );
  const state = rows[0];
  if (!state) throw new Error(`Heartbeat ${heartbeatId} is missing`);
  return state;
}

async function ruleOf(heartbeatId: string): Promise<unknown> {
  const { rows } = await admin.query<{ rule: unknown }>("SELECT rule FROM project_heartbeats WHERE id = $1", [
    heartbeatId,
  ]);
  return rows[0]?.rule;
}

/** The sweep selects by `next_fire_at`, and a test cannot wait for 04:00, so the due time is moved with SQL. */
async function makeDue(heartbeatId: string): Promise<void> {
  await admin.query("UPDATE project_heartbeats SET next_fire_at = now() - interval '1 minute' WHERE id = $1", [
    heartbeatId,
  ]);
}

async function occurrencesOf(heartbeatId: string): Promise<Array<{ id: string; status: string }>> {
  const { rows } = await admin.query<{ id: string; status: string }>(
    "SELECT id, status FROM heartbeat_occurrences WHERE heartbeat_id = $1",
    [heartbeatId],
  );
  return rows;
}

/** The fire jobs the queue holds for a heartbeat, from both fire tasks. */
async function fireJobsOf(heartbeatId: string): Promise<Array<z.infer<typeof fireJobSchema>>> {
  const jobs = [
    ...(await readJobPayloadsByIdentifier(admin, CORE_TASK_NAMES.HEARTBEAT_FIRE_CORE)),
    ...(await readJobPayloadsByIdentifier(admin, "heartbeatFireAgent")),
  ].map((payload) => fireJobSchema.parse(payload));
  return jobs.filter((job) => job.payload.heartbeatId === heartbeatId);
}

function sweep(): Promise<void> {
  return runAsSystem("test", () => handleHeartbeatSweepTask(runtime));
}

async function newRun(projectItemId: string, kind: "project" | "chat"): Promise<string> {
  return inTenant(async () => {
    const threadId = kind === "chat" ? await withTransaction(runtime, createSempChatThread) : undefined;
    const run = await createAgentRun(runtime, {
      projectItemId,
      triggeredBy: "user",
      task: "look at the heartbeats",
      ...(threadId ? { threadId } : {}),
    });
    return run.id;
  });
}

function listedIds(outcome: HeartbeatAgentToolResult): string[] {
  expect(outcome.error).toBe(false);
  return z
    .array(idRow.loose())
    .parse(JSON.parse(outcome.result))
    .map((entry) => entry.id);
}

const list = (runId: string) => inTenant(() => createHeartbeatListTool(runtime)(runId, {}));
const history = (runId: string, heartbeatId: string) =>
  inTenant(() => createHeartbeatHistoryTool(runtime)(runId, { heartbeatId }));
const trigger = (runId: string, heartbeatId: string) =>
  inTenant(() => createHeartbeatTriggerTool(runtime)(runId, { heartbeatId }));
const create = (runId: string, args: { projectItemId: string; rule: unknown }) =>
  inTenant(() => createHeartbeatCreateTool(runtime)(runId, { name: "Watch", task: "Look at what changed", ...args }));

async function manualFireJobs(heartbeatId: string): Promise<number> {
  const { rows } = await admin.query("SELECT 1 FROM graphile_worker._private_jobs WHERE key = $1", [
    manualHeartbeatFireJobKey(heartbeatId),
  ]);
  return rows.length;
}

async function heartbeatCount(): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM project_heartbeats WHERE tenant_id = $1",
    [tenantId],
  );
  return rows[0]?.n ?? -1;
}

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(admin);
  tenantId = await seedTenant();
  storageRoot = await mkdtemp(join(tmpdir(), "alldots-app-modules-heartbeats-"));
}, SEEDING_TEST_TIMEOUT_MS);

afterEach(async () => {
  await rm(storageRoot, { recursive: true, force: true });
});

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

describe("the sweep", () => {
  it("does not fire the heartbeat of a disabled app module and fires the one of an enabled app module", async () => {
    await setModules({ movies: true });
    const books = await retryHeartbeatOf("books");
    const movies = await retryHeartbeatOf("movies");
    await makeDue(books);
    await makeDue(movies);
    const booksBefore = await stateOf(books);

    await sweep();

    expect(await occurrencesOf(books)).toEqual([]);
    expect(await fireJobsOf(books)).toEqual([]);
    expect(await stateOf(books)).toEqual(booksBefore);
    const moviesOccurrences = await occurrencesOf(movies);
    expect(moviesOccurrences).toHaveLength(1);
    expect(await fireJobsOf(movies)).toEqual([
      { tenantId, payload: { heartbeatId: movies, occurrenceId: moviesOccurrences[0]!.id, generation: 1 } },
    ]);
    expect((await stateOf(movies)).next_fire_at!.getTime()).toBeGreaterThan(Date.now());
  });

  it("fires the heartbeat at its next sweep once its app module is enabled again", async () => {
    const books = await retryHeartbeatOf("books");
    await makeDue(books);
    const dueAt = (await stateOf(books)).next_fire_at!;
    await sweep();
    expect(await occurrencesOf(books)).toEqual([]);

    await setModules({ books: true });
    await sweep();

    const occurrences = await occurrencesOf(books);
    expect(occurrences).toHaveLength(1);
    expect(await fireJobsOf(books)).toHaveLength(1);
    const { rows } = await admin.query<{ scheduled_for: Date }>(
      "SELECT scheduled_for FROM heartbeat_occurrences WHERE id = $1",
      [occurrences[0]!.id],
    );
    expect(rows[0]!.scheduled_for).toEqual(dueAt);
    expect((await stateOf(books)).next_fire_at!.getTime()).toBeGreaterThan(Date.now());
  });

  it("does not fire any heartbeat of the system project of a disabled app module, a user's included", async () => {
    const booksProject = await projectOf("books");
    const userHeartbeat = await newHeartbeat(booksProject, "Check the shelf");
    await makeDue(userHeartbeat);
    const ordinary = await newHeartbeat(await inTenant(() => createTestProjectItem(runtime)), "Ordinary");
    await makeDue(ordinary);

    await sweep();

    expect(await occurrencesOf(userHeartbeat)).toEqual([]);
    expect(await fireJobsOf(userHeartbeat)).toEqual([]);
    expect(await occurrencesOf(ordinary)).toHaveLength(1);

    await setModules({ books: true });
    await sweep();

    expect(await occurrencesOf(userHeartbeat)).toHaveLength(1);
  });

  it("reads the switches of the tenant whose heartbeat it fires", async () => {
    const other = await seedTenant();
    await setModules({ movies: true });
    await setModules({ books: true }, other);
    const heartbeats = {
      own: { books: await retryHeartbeatOf("books"), movies: await retryHeartbeatOf("movies") },
      other: { books: await retryHeartbeatOf("books", other), movies: await retryHeartbeatOf("movies", other) },
    };
    for (const id of [...Object.values(heartbeats.own), ...Object.values(heartbeats.other)]) await makeDue(id);

    await sweep();

    expect(await occurrencesOf(heartbeats.own.books)).toEqual([]);
    expect(await occurrencesOf(heartbeats.own.movies)).toHaveLength(1);
    expect(await occurrencesOf(heartbeats.other.books)).toHaveLength(1);
    expect(await occurrencesOf(heartbeats.other.movies)).toEqual([]);
  });
});

describe("an onItemEvent heartbeat", () => {
  /** The heartbeats the item write of `moduleId`'s database would fire: their ids in the jobs it enqueues. */
  async function firedByCreateIn(databaseOfWrite: string): Promise<string[]> {
    const before = new Set((await allFireJobs()).map((job) => job.key));
    await inTenant(() =>
      withTransaction(runtime, (client) =>
        triggerOnItemEventHeartbeats(client, databaseOfWrite, "create", randomUUID()),
      ),
    );
    return (await allFireJobs()).filter((job) => !before.has(job.key)).map((job) => job.heartbeatId);
  }

  async function allFireJobs(): Promise<Array<{ key: string; heartbeatId: string }>> {
    const { rows } = await admin.query<{ key: string; payload: unknown }>(
      `SELECT jobs.key, jobs.payload FROM graphile_worker._private_jobs jobs
         JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
        WHERE tasks.identifier = ANY($1::text[])`,
      [[CORE_TASK_NAMES.HEARTBEAT_FIRE_CORE, "heartbeatFireAgent"]],
    );
    return rows.map((row) => ({ key: row.key, heartbeatId: fireJobSchema.parse(row.payload).payload.heartbeatId }));
  }

  it("is not fired by a write into a closed database, whichever project it is in, and is fired once the app module is on", async () => {
    const booksDatabase = await databaseId("books");
    const trigger = await triggerHeartbeatOf("books");
    const userProject = await inTenant(() => createTestProjectItem(runtime));
    const userHeartbeat = await newHeartbeat(userProject, "On a new book", {
      kind: "onItemEvent",
      databaseId: booksDatabase,
      event: "create",
    });

    expect(await firedByCreateIn(booksDatabase)).toEqual([]);

    await setModules({ books: true });
    expect((await firedByCreateIn(booksDatabase)).sort()).toEqual([trigger, userHeartbeat].sort());
  });

  it("is not fired in the system project of a disabled app module either, although it names an open database", async () => {
    const people = await databaseId(PEOPLE_MODULE_ID);
    const heartbeat = await newHeartbeat(await projectOf("books"), "On a new person", {
      kind: "onItemEvent",
      databaseId: people,
      event: "create",
    });

    expect(await firedByCreateIn(people)).not.toContain(heartbeat);

    await setModules({ books: true });
    expect(await firedByCreateIn(people)).toContain(heartbeat);
  });

  it("is still fired by a write into an open database while every app module is off", async () => {
    const people = await databaseId(PEOPLE_MODULE_ID);
    const project = await inTenant(() => createTestProjectItem(runtime));
    const heartbeat = await newHeartbeat(project, "On a new person", {
      kind: "onItemEvent",
      databaseId: people,
      event: "create",
    });

    expect(await firedByCreateIn(people)).toContain(heartbeat);
  });
});

describe("heartbeat agent tools", () => {
  interface Fixture {
    booksProject: string;
    moviesProject: string;
    userProject: string;
    booksRetry: string;
    booksTrigger: string;
    moviesRetry: string;
    moviesTrigger: string;
    /** In an ordinary project, named after the database of Books. */
    watchingBooks: string;
    chatRun: string;
    booksRun: string;
    moviesRun: string;
    userRun: string;
  }
  let fixture: Fixture;

  beforeEach(async () => {
    const userProject = await inTenant(() => createTestProjectItem(runtime));
    const booksProject = await projectOf("books");
    const moviesProject = await projectOf("movies");
    // The tool writes the heartbeat through its production path, which needs the app module on while it is written.
    await setModules({ books: true, movies: true });
    const userRun = await newRun(userProject, "project");
    const created = await create(userRun, {
      projectItemId: userProject,
      rule: { kind: "onItemEvent", databaseId: await databaseId("books"), event: "create" },
    });
    expect(created.error).toBe(false);
    await setModules(ALL_OFF);
    fixture = {
      booksProject,
      moviesProject,
      userProject,
      booksRetry: await retryHeartbeatOf("books"),
      booksTrigger: await triggerHeartbeatOf("books"),
      moviesRetry: await retryHeartbeatOf("movies"),
      moviesTrigger: await triggerHeartbeatOf("movies"),
      watchingBooks: z.object({ heartbeatId: z.string() }).parse(JSON.parse(created.result)).heartbeatId,
      chatRun: await newRun(userProject, "chat"),
      booksRun: await newRun(booksProject, "project"),
      moviesRun: await newRun(moviesProject, "project"),
      userRun,
    };
  }, SEEDING_TEST_TIMEOUT_MS);

  describe("heartbeat.list", () => {
    it("leaves the heartbeats of a disabled app module out of a chat run's tenant listing", async () => {
      await setModules({ movies: true });
      const ordinary = await newHeartbeat(fixture.userProject, "Ordinary");

      const listed = listedIds(await list(fixture.chatRun));

      expect(listed).toEqual(expect.arrayContaining([fixture.moviesRetry, ordinary]));
      for (const hidden of [fixture.booksRetry, fixture.booksTrigger, fixture.watchingBooks]) {
        expect(listed).not.toContain(hidden);
      }
    });

    it("leaves out a heartbeat whose rule names a disabled app module's database in upper case", async () => {
      const upperCase = (await databaseId("books")).toUpperCase();
      const watching = await newHeartbeat(fixture.userProject, "Watching the shelf", {
        kind: "onItemEvent",
        databaseId: upperCase,
        event: "create",
      });
      // The rule schema keeps the id as written, which is what the test is about.
      expect(await ruleOf(watching)).toMatchObject({ databaseId: upperCase });

      expect(listedIds(await list(fixture.chatRun))).not.toContain(watching);
      expect(listedIds(await list(fixture.userRun))).not.toContain(watching);
      expect(await history(fixture.chatRun, watching)).toEqual({
        error: true,
        result: `Heartbeat ${watching} not found`,
      });

      await setModules({ books: true });

      expect(listedIds(await list(fixture.chatRun))).toContain(watching);
    });

    it("lists them again once the app module is on", async () => {
      await setModules({ books: true });

      expect(listedIds(await list(fixture.chatRun))).toEqual(
        expect.arrayContaining([fixture.booksRetry, fixture.booksTrigger, fixture.watchingBooks]),
      );
    });

    it.each([
      { name: "books", run: "booksRun", on: "books", visible: ["booksRetry", "booksTrigger"] },
      { name: "movies", run: "moviesRun", on: "movies", visible: ["moviesRetry", "moviesTrigger"] },
    ] as const)(
      "leaves the heartbeats of a run in the $name project out while the app module is off",
      async ({ run, on, visible }) => {
        expect(listedIds(await list(fixture[run]))).toEqual([]);

        await setModules({ [on]: true });

        expect(listedIds(await list(fixture[run])).sort()).toEqual(visible.map((key) => fixture[key]).sort());
      },
    );

    it("lists the heartbeats of an ordinary project's own run, the one naming a closed database apart", async () => {
      const ordinary = await newHeartbeat(fixture.userProject, "Ordinary");

      expect(listedIds(await list(fixture.userRun))).toEqual([ordinary]);

      await setModules({ books: true });
      expect(listedIds(await list(fixture.userRun)).sort()).toEqual([fixture.watchingBooks, ordinary].sort());
    });
  });

  describe("heartbeat.history", () => {
    it.each([
      { name: "a chat run", run: "chatRun", hidden: ["booksRetry", "booksTrigger", "watchingBooks"] },
      { name: "a run in the project of the app module", run: "booksRun", hidden: ["booksRetry", "booksTrigger"] },
    ] as const)(
      "refuses $name the history of a disabled app module's heartbeat as one that does not exist",
      async ({ run, hidden }) => {
        const unknownId = randomUUID();
        for (const key of hidden) {
          expect(await history(fixture[run], fixture[key])).toEqual({
            error: true,
            result: `Heartbeat ${fixture[key]} not found`,
          });
        }
        expect(await history(fixture[run], unknownId)).toEqual({
          error: true,
          result: `Heartbeat ${unknownId} not found`,
        });

        await setModules({ books: true });

        for (const key of hidden)
          expect(await history(fixture[run], fixture[key])).toEqual({ error: false, result: "[]" });
      },
    );
  });

  describe("heartbeat.trigger", () => {
    it("refuses a disabled app module's heartbeat as one that does not exist and enqueues nothing", async () => {
      const unknownId = randomUUID();

      const refused = await trigger(fixture.booksRun, fixture.booksRetry);
      const unknown = await trigger(fixture.booksRun, unknownId);

      expect(refused).toEqual({ error: true, result: `Heartbeat ${fixture.booksRetry} not found` });
      expect(unknown).toEqual({ error: true, result: `Heartbeat ${unknownId} not found` });
      expect(await manualFireJobs(fixture.booksRetry)).toBe(0);
    });

    it("triggers it once the app module is on, and triggers an enabled app module's heartbeat while another is off", async () => {
      await setModules({ movies: true });
      expect(await trigger(fixture.moviesRun, fixture.moviesRetry)).toEqual({
        error: false,
        result: JSON.stringify({ heartbeatId: fixture.moviesRetry }),
      });
      expect(await manualFireJobs(fixture.moviesRetry)).toBe(1);

      await setModules({ books: true });

      expect(await trigger(fixture.booksRun, fixture.booksRetry)).toEqual({
        error: false,
        result: JSON.stringify({ heartbeatId: fixture.booksRetry }),
      });
      expect(await manualFireJobs(fixture.booksRetry)).toBe(1);
    });
  });

  describe("heartbeat.create", () => {
    it("refuses an onItemEvent rule on a disabled app module's database as one on an unknown database", async () => {
      const recipes = await databaseId("recipes");
      const before = await heartbeatCount();
      const rule = (id: string) => ({ kind: "onItemEvent", databaseId: id, event: "create" });

      const refused = await create(fixture.userRun, { projectItemId: fixture.userProject, rule: rule(recipes) });
      const refusedInUpperCase = await create(fixture.userRun, {
        projectItemId: fixture.userProject,
        rule: rule(recipes.toUpperCase()),
      });
      const unknown = await create(fixture.userRun, { projectItemId: fixture.userProject, rule: rule(randomUUID()) });

      expect(unknown).toEqual({ error: true, result: UNKNOWN_DATABASE });
      expect(refused).toEqual(unknown);
      expect(refusedInUpperCase).toEqual(unknown);
      expect(await heartbeatCount()).toBe(before);

      await setModules({ recipes: true });

      const created = await create(fixture.userRun, { projectItemId: fixture.userProject, rule: rule(recipes) });
      expect(created.error).toBe(false);
      expect(await heartbeatCount()).toBe(before + 1);
    });
  });

  describe("heartbeat.update and heartbeat.setEnabled", () => {
    const update = (runId: string, heartbeatId: string, args: Record<string, unknown>) =>
      inTenant(() => createHeartbeatUpdateTool(runtime)(runId, { heartbeatId, ...args }));
    const setEnabled = (runId: string, heartbeatId: string, enabled: boolean) =>
      inTenant(() => createHeartbeatSetEnabledTool(runtime)(runId, { heartbeatId, enabled }));

    it.each([
      { name: "a rename", change: { name: "Renamed" } },
      { name: "a new task", change: { task: "Another task" } },
      { name: "a new rule", change: { rule: { kind: "dailyTime", at: "10:00" } } },
    ])(
      "refuses $name of a user's heartbeat on a disabled app module's database as for an unknown one",
      async ({ change }) => {
        const refused = await update(fixture.chatRun, fixture.watchingBooks, change);

        expect(refused).toEqual({ error: true, result: `Heartbeat ${fixture.watchingBooks} not found` });
        expect((await stateOf(fixture.watchingBooks)).enabled).toBe(true);

        await setModules({ books: true });

        expect((await update(fixture.chatRun, fixture.watchingBooks, change)).error).toBe(false);
      },
    );

    it("refuses to switch such a heartbeat off, and switches it off once the app module is on", async () => {
      const refused = await setEnabled(fixture.chatRun, fixture.watchingBooks, false);

      expect(refused).toEqual({ error: true, result: `Heartbeat ${fixture.watchingBooks} not found` });
      expect((await stateOf(fixture.watchingBooks)).enabled).toBe(true);

      await setModules({ books: true });

      expect((await setEnabled(fixture.chatRun, fixture.watchingBooks, false)).error).toBe(false);
      expect((await stateOf(fixture.watchingBooks)).enabled).toBe(false);
    });

    it("refuses to move an automation onto a disabled app module's database as onto an unknown one", async () => {
      // `update` and `setEnabled` act on user automations only.
      const ordinary = await newHeartbeat(fixture.userProject, "Ordinary", DAILY_RULE, "core.agentRun", "user");
      const moved = { rule: { kind: "onItemEvent", databaseId: await databaseId("recipes"), event: "create" } };
      const unknown = { rule: { kind: "onItemEvent", databaseId: randomUUID(), event: "create" } };

      const refused = await update(fixture.userRun, ordinary, moved);

      expect(await update(fixture.userRun, ordinary, unknown)).toEqual({ error: true, result: UNKNOWN_DATABASE });
      expect(refused).toEqual({ error: true, result: UNKNOWN_DATABASE });
      expect(await ruleOf(ordinary)).toEqual(DAILY_RULE);

      await setModules({ recipes: true });

      expect((await update(fixture.userRun, ordinary, moved)).error).toBe(false);
    });

    it("refuses the approval request for a change to such a heartbeat", async () => {
      const describeUpdate = () =>
        inTenant(() =>
          withTransaction(runtime, (client) =>
            buildHeartbeatToolApprovalDescription(client, {
              agentRunId: fixture.chatRun,
              toolName: "heartbeat.setEnabled",
              args: { heartbeatId: fixture.watchingBooks, enabled: false },
            }),
          ),
        );

      await expect(describeUpdate()).rejects.toBeInstanceOf(NotFoundError);

      await setModules({ books: true });

      await expect(describeUpdate()).resolves.toMatchObject({ key: "approval.heartbeatSetEnabled" });
    });
  });
});

describe("work that started before the app module was disabled", () => {
  function registry() {
    const actions = createActionRegistry();
    actions.set(LIBRARY_METADATA_TRIGGER_ACTION_ID, createLibraryMetadataTriggerAction(runtime));
    actions.set(LIBRARY_METADATA_RETRY_SWEEP_ACTION_ID, createLibraryMetadataRetrySweepAction(runtime));
    return actions;
  }

  /** One worker pass over the queue; `only` names the tasks it may run, so a job of another task stays queued. */
  async function runQueue(fetcher: LibraryMetadataFetcher, only?: readonly string[]): Promise<void> {
    const taskList = createCoreTaskList(
      runtime,
      registry(),
      fetcher,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new LocalFsBlobStorageWriter(storageRoot),
    );
    await runOnce({
      pgPool: runtime,
      taskList: only ? Object.fromEntries(only.map((name) => [name, taskList[name]!])) : taskList,
    });
  }

  const FOUND: LibraryMetadataFetcher = async () => ({
    status: "found",
    source: "openLibrary",
    author: "Frank Herbert",
    cover: { mimeType: "image/jpeg", bytes: COVER_BYTES },
  });

  /** A Book created while books is on, which queues the heartbeat fire of the seeded trigger heartbeat. */
  async function createBook(): Promise<{ id: string; databaseId: string; trigger: string }> {
    await setModules({ books: true });
    const books = await databaseId("books");
    const book = await inTenant(() =>
      createChokePoint(runtime).createItem({ databaseId: books, properties: { name: "Dune" } }),
    );
    return { id: book.id, databaseId: books, trigger: await triggerHeartbeatOf("books") };
  }

  async function metadataJobsOf(itemId: string): Promise<number> {
    const { rows } = await admin.query("SELECT 1 FROM graphile_worker.jobs WHERE key = $1", [
      `library-metadata:${itemId}`,
    ]);
    return rows.length;
  }

  async function expectMetadataStored(book: { id: string; databaseId: string }): Promise<void> {
    const stored = await inTenant(() =>
      withTransaction(runtime, (client) => getItemById(client, book.databaseId, book.id)),
    );
    expect(stored?.properties).toMatchObject({
      name: "Dune",
      author: "Frank Herbert",
      cover: { blobId: expect.any(String) },
    });
    expect(
      await inTenant(() => withTransaction(runtime, (client) => getItemAutomation(client, book.id))),
    ).toMatchObject({
      status: "done",
      source: "openLibrary",
    });
    expect(await metadataJobsOf(book.id)).toBe(0);
  }

  it("completes a heartbeat fire queued for a Book before the app module was disabled and stores the result", async () => {
    const book = await createBook();
    expect(await fireJobsOf(book.trigger)).toEqual([
      { tenantId, payload: { heartbeatId: book.trigger, itemId: book.id } },
    ]);
    expect(await metadataJobsOf(book.id)).toBe(0);
    await setModules({ books: false });

    await runQueue(FOUND);

    expect(await fireJobsOf(book.trigger)).toEqual([]);
    await expectMetadataStored(book);
  });

  it("completes a metadata job queued for a Book before the app module was disabled and stores the result", async () => {
    const book = await createBook();
    await runQueue(async () => {
      throw new Error("the metadata job must stay queued until the app module is off");
    }, [CORE_TASK_NAMES.HEARTBEAT_FIRE_CORE]);
    expect(await fireJobsOf(book.trigger)).toEqual([]);
    expect(await metadataJobsOf(book.id)).toBe(1);
    await setModules({ books: false });

    await runQueue(FOUND);

    await expectMetadataStored(book);
  });

  it("does not cancel an occurrence the sweep queued before the app module was disabled", async () => {
    await setModules({ books: true });
    const retry = await retryHeartbeatOf("books");
    await makeDue(retry);
    await sweep();
    const [occurrence] = await occurrencesOf(retry);
    expect(occurrence).toMatchObject({ status: "queued" });
    await setModules({ books: false });

    await runQueue(async () => ({}));

    expect(await occurrencesOf(retry)).toEqual([{ id: occurrence!.id, status: "succeeded" }]);
    expect((await stateOf(retry)).last_fired_at).not.toBeNull();
  });
});
