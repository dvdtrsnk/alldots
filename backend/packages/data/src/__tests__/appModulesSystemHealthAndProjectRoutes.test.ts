import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { HeartbeatEventTriggeredError, NotFoundError } from "../errors.js";
import { ensureItemAutomation, markItemAutomationError } from "../library/itemAutomationStore.js";
import { createProjectAgentSummaryRouteHandler } from "../mcp/projectAgentSummaryRouteHandler.js";
import { getSystemHealthReport, type SystemHealthReport } from "../observability/systemHealthReport.js";
import {
  createProjectAgentGuidanceReadRouteHandler,
  createProjectAgentGuidanceSaveRouteHandler,
} from "../projectAgentGuidance/projectAgentGuidanceRouteHandlers.js";
import { seedSystemProjectAgentGuidance } from "../projectAgentGuidance/seedSystemProjectAgentGuidance.js";
import { createProjectHeartbeatsRouteHandler } from "../scheduler/projectHeartbeatsRoute.js";
import { createHeartbeat, manualHeartbeatFireJobKey } from "../scheduler/schedulerStore.js";
import { createTriggerHeartbeatRouteHandler } from "../scheduler/triggerHeartbeatRoute.js";
import { seedSystem } from "../seed/seedSystem.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
  withTenantTransaction,
} from "../testSupport/testDb.js";

// A disabled app module leaves its databases out of the system health report and answers the routes keyed by the id of
// its system project as a project that does not exist. Every switch goes through the production path
// (`PATCH /api/app-modules`); a new tenant has every app module off.

const SEEDING_TEST_TIMEOUT_MS = 180_000;
const DAILY_RULE = { kind: "dailyTime", at: "09:00" } as const;

let admin: Pool;
let runtime: Pool;

interface Tenant {
  id: string;
  userId: string;
}

async function seedTenant(): Promise<Tenant> {
  const id = await createTestTenant(admin);
  const user = await createUser(admin, { tenantId: id, email: `${randomUUID()}@example.test`, passwordHash: "unused" });
  await runInTenant(id, async () => {
    await seedSystem(runtime);
    await withTransaction(runtime, (client) => seedSystemProjectAgentGuidance(client, user.id));
  });
  return { id, userId: user.id };
}

function setModules(tenant: Tenant, modules: { books?: boolean; movies?: boolean; recipes?: boolean }): Promise<void> {
  return setAppModulesForTest(runtime, tenant.id, modules);
}

async function databaseIdOf(tenant: Tenant, moduleId: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2",
    [tenant.id, moduleId],
  );
  const row = rows[0];
  if (!row) throw new Error(`The ${moduleId} database was not seeded`);
  return row.id;
}

/** The system project that owns the database of an app module. */
async function systemProjectOf(tenant: Tenant, moduleId: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT owner_project_item_id AS id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2",
    [tenant.id, moduleId],
  );
  const row = rows[0];
  if (!row) throw new Error(`The ${moduleId} database has no system project`);
  return row.id;
}

// ---------------------------------------------------------------------------------------------------------------
// System health

/** An item of the database that failed its automation, through the production writes of the automation row. */
async function itemWithAutomationError(tenant: Tenant, databaseId: string): Promise<string> {
  return runInTenant(tenant.id, async () => {
    const item = await createChokePoint(runtime).createItem({
      databaseId,
      properties: { name: `Failing ${randomUUID().slice(0, 8)}` },
    });
    await withTransaction(runtime, async (client) => {
      await ensureItemAutomation(client, item.id);
      await markItemAutomationError(client, item.id, "boom", "providerFailed");
    });
    return item.id;
  });
}

const healthOf = (tenant: Tenant): Promise<SystemHealthReport> =>
  runInTenant(tenant.id, () => getSystemHealthReport(runtime));

interface HealthWorld {
  tenant: Tenant;
  booksDatabaseId: string;
  moviesDatabaseId: string;
  peopleDatabaseId: string;
}

/** Two failed Books items, one failed Movies/TV item and one failed People item, which no app module owns. */
async function seedHealthWorld(): Promise<HealthWorld> {
  const tenant = await seedTenant();
  const world: HealthWorld = {
    tenant,
    booksDatabaseId: await databaseIdOf(tenant, BOOKS_MODULE_ID),
    moviesDatabaseId: await databaseIdOf(tenant, MOVIES_MODULE_ID),
    peopleDatabaseId: await databaseIdOf(tenant, PEOPLE_MODULE_ID),
  };
  await setModules(tenant, { books: true, movies: true });
  await itemWithAutomationError(tenant, world.booksDatabaseId);
  await itemWithAutomationError(tenant, world.booksDatabaseId);
  await itemWithAutomationError(tenant, world.moviesDatabaseId);
  await itemWithAutomationError(tenant, world.peopleDatabaseId);
  return world;
}

const countsOf = (report: SystemHealthReport): Record<string, number> =>
  Object.fromEntries(
    report.itemAutomationErrorsByDatabase.map(({ databaseId, errorCount }) => [databaseId, errorCount]),
  );

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  await resetDatabase(admin);
});

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

describe("GET /api/system-health", () => {
  it(
    "lists the databases of an enabled app module with their error counts, and leaves a disabled one out of every list and count",
    async () => {
      const world = await seedHealthWorld();

      const enabled = await healthOf(world.tenant);
      expect(countsOf(enabled)).toEqual({
        [world.booksDatabaseId]: 2,
        [world.moviesDatabaseId]: 1,
        [world.peopleDatabaseId]: 1,
      });

      await setModules(world.tenant, { books: false });
      const withoutBooks = await healthOf(world.tenant);
      expect(countsOf(withoutBooks)).toEqual({ [world.moviesDatabaseId]: 1, [world.peopleDatabaseId]: 1 });
      expect(JSON.stringify(withoutBooks)).not.toContain(world.booksDatabaseId);

      await setModules(world.tenant, { movies: false });
      expect(countsOf(await healthOf(world.tenant))).toEqual({ [world.peopleDatabaseId]: 1 });

      await setModules(world.tenant, { books: true, movies: true });
      expect(await healthOf(world.tenant)).toEqual({ ...enabled, generatedAt: expect.any(String) });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "leaves a new tenant's databases of every app module out: every app module starts off",
    async () => {
      const world = await seedHealthWorld();
      await setModules(world.tenant, { books: false, movies: false });

      const report = await healthOf(world.tenant);

      expect(countsOf(report)).toEqual({ [world.peopleDatabaseId]: 1 });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "reads the switches of the tenant that asks, on a pool that bypasses row-level security as well",
    async () => {
      const off = await seedHealthWorld();
      const on = await seedHealthWorld();
      await setModules(off.tenant, { books: false });

      const onThePrivilegedPool = (tenant: Tenant) =>
        runInTenant(tenant.id, () =>
          withTenantTransaction(admin, tenant.id, (client) => getSystemHealthReport(client)),
        );
      const offReport = await onThePrivilegedPool(off.tenant);
      const onReport = await onThePrivilegedPool(on.tenant);

      expect(countsOf(offReport)).toEqual({ [off.moviesDatabaseId]: 1, [off.peopleDatabaseId]: 1 });
      expect(countsOf(onReport)).toEqual({
        [on.booksDatabaseId]: 2,
        [on.moviesDatabaseId]: 1,
        [on.peopleDatabaseId]: 1,
      });
      expect(countsOf(await healthOf(off.tenant))).toEqual(countsOf(offReport));
      expect(countsOf(await healthOf(on.tenant))).toEqual(countsOf(onReport));
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The routes keyed by a project id

interface ProjectWorld {
  tenant: Tenant;
  /** The system project that owns the Books database, and one that owns the Movies/TV database. */
  booksProject: string;
  moviesProject: string;
  /** A project that owns no database. */
  ordinaryProject: string;
}

async function seedProjectWorld(): Promise<ProjectWorld> {
  const tenant = await seedTenant();
  await setModules(tenant, { books: true, movies: true });
  return {
    tenant,
    booksProject: await systemProjectOf(tenant, BOOKS_MODULE_ID),
    moviesProject: await systemProjectOf(tenant, MOVIES_MODULE_ID),
    ordinaryProject: await runInTenant(tenant.id, () => createTestProjectItem(runtime)),
  };
}

/** A user-made heartbeat, the kind the project's agent screen lists. */
function userHeartbeat(tenant: Tenant, projectItemId: string, rule: unknown = DAILY_RULE): Promise<string> {
  return runInTenant(tenant.id, async () => {
    const heartbeat = await withTransaction(runtime, (client) =>
      createHeartbeat(client, {
        projectItemId,
        name: `Check ${randomUUID().slice(0, 8)}`,
        rule,
        actionId: "core.agentRun",
        origin: "user",
      }),
    );
    return heartbeat.id;
  });
}

async function manualFireJobs(heartbeatId: string): Promise<number> {
  const { rows } = await admin.query("SELECT 1 FROM graphile_worker._private_jobs WHERE key = $1", [
    manualHeartbeatFireJobKey(heartbeatId),
  ]);
  return rows.length;
}

interface GuidanceRow {
  markdown: string;
  updated_at: Date;
  owner_user_id: string;
}

async function guidanceRow(projectItemId: string): Promise<GuidanceRow | undefined> {
  const { rows } = await admin.query<GuidanceRow>(
    "SELECT markdown, updated_at, owner_user_id FROM project_agent_guidance WHERE project_item_id = $1",
    [projectItemId],
  );
  return rows[0];
}

interface ProjectRoute {
  name: string;
  /** What the route answers for the project, in the tenant's scope and as the person. */
  call(world: ProjectWorld, projectItemId: string): Promise<unknown>;
}

const guidanceSectionsOf = (text: string) => ({
  purpose: text,
  allowed: "Read",
  notAllowed: "Write",
  generalInstructions: "Be careful",
});

/**
 * Saves the guidance with the version stored, as the person's screen does after it read it. The version is read from
 * the table, so the save route is the only route this asks.
 */
async function saveGuidance(world: ProjectWorld, projectItemId: string): Promise<unknown> {
  const stored = await guidanceRow(projectItemId);
  return createProjectAgentGuidanceSaveRouteHandler(runtime)({
    params: { id: projectItemId },
    identity: { user: { id: world.tenant.userId } },
    body: {
      sections: guidanceSectionsOf("Changed by the person"),
      expectedUpdatedAt: stored?.updated_at.toISOString() ?? null,
    },
  });
}

const PROJECT_ROUTES: ProjectRoute[] = [
  {
    name: "GET /api/projects/:id/agent-guidance",
    call: (world, id) =>
      createProjectAgentGuidanceReadRouteHandler(runtime)({
        params: { id },
        body: undefined,
        identity: { user: { id: world.tenant.userId } },
      }),
  },
  {
    name: "PUT /api/projects/:id/agent-guidance",
    call: (world, id) => saveGuidance(world, id),
  },
  {
    name: "GET /api/projects/:id/agent-summary",
    call: (_world, id) => createProjectAgentSummaryRouteHandler(runtime)({ params: { id } }),
  },
  {
    name: "GET /api/projects/:id/heartbeats",
    call: (_world, id) =>
      createProjectHeartbeatsRouteHandler(runtime)({ params: { id }, identity: { user: { locale: "en" } } }),
  },
];

function route(world: ProjectWorld, projectItemId: string, handler: ProjectRoute): Promise<unknown> {
  return runInTenant(world.tenant.id, () => handler.call(world, projectItemId));
}

/** The rejection the route answers with, as the error name, status and message the REST layer maps from. */
async function refusalOf(call: () => Promise<unknown>): Promise<{ name: string; message: string }> {
  try {
    await call();
  } catch (error) {
    if (error instanceof Error) return { name: error.name, message: error.message };
    throw error;
  }
  throw new Error("The route answered instead of refusing");
}

describe("the routes keyed by the id of a system project", () => {
  it.each(PROJECT_ROUTES)(
    "$name answers as for a missing project while the app module of the project is off, and as before once it is on",
    async (handler) => {
      const world = await seedProjectWorld();
      await userHeartbeat(world.tenant, world.booksProject);
      const missing = await refusalOf(() => route(world, randomUUID(), handler));
      expect(missing).toEqual({ name: NotFoundError.name, message: "Project not found" });
      const enabled = await route(world, world.booksProject, handler);
      expect(enabled).toMatchObject({ status: 200 });

      await setModules(world.tenant, { books: false });
      expect(await refusalOf(() => route(world, world.booksProject, handler))).toEqual(missing);

      await setModules(world.tenant, { books: true });
      const again = await route(world, world.booksProject, handler);
      // Only the version a save wrote differs between the two answers of the saving route.
      expect(again).toMatchObject({ status: 200 });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it.each(PROJECT_ROUTES)(
    "$name answers a project of another app module and an ordinary project as before while one app module is off",
    async (handler) => {
      const world = await seedProjectWorld();
      await userHeartbeat(world.tenant, world.moviesProject);
      await userHeartbeat(world.tenant, world.ordinaryProject);
      await setModules(world.tenant, { books: false });

      expect(await route(world, world.moviesProject, handler)).toMatchObject({ status: 200 });
      expect(await route(world, world.ordinaryProject, handler)).toMatchObject({ status: 200 });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "tells the guidance and the heartbeats of the system project only while its app module is on",
    async () => {
      const world = await seedProjectWorld();
      const heartbeatId = await userHeartbeat(world.tenant, world.booksProject);
      const guidanceOf = async () =>
        (await route(world, world.booksProject, PROJECT_ROUTES[0]!)) as { body: { sections: { purpose: string } } };
      const heartbeatsOf = async () =>
        (await route(world, world.booksProject, PROJECT_ROUTES[3]!)) as { body: { rows: { id: string }[] } };
      expect((await guidanceOf()).body.sections.purpose).toContain("books");
      expect((await heartbeatsOf()).body.rows.map((row) => row.id)).toEqual([heartbeatId]);

      await setModules(world.tenant, { books: false });

      await expect(guidanceOf()).rejects.toBeInstanceOf(NotFoundError);
      await expect(heartbeatsOf()).rejects.toBeInstanceOf(NotFoundError);
      await setModules(world.tenant, { books: true });
      expect((await heartbeatsOf()).body.rows.map((row) => row.id)).toEqual([heartbeatId]);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "stores no guidance for the system project of a disabled app module",
    async () => {
      const world = await seedProjectWorld();
      const stored = await guidanceRow(world.booksProject);
      expect(stored).toBeDefined();
      await setModules(world.tenant, { books: false });

      await expect(route(world, world.booksProject, PROJECT_ROUTES[1]!)).rejects.toBeInstanceOf(NotFoundError);

      expect(await guidanceRow(world.booksProject)).toEqual(stored);
      await setModules(world.tenant, { books: true });
      expect(await route(world, world.booksProject, PROJECT_ROUTES[1]!)).toMatchObject({ status: 200 });
      expect(await guidanceRow(world.booksProject)).not.toEqual(stored);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

describe("POST /api/heartbeats/:id/trigger", () => {
  const trigger = (world: ProjectWorld, heartbeatId: string): Promise<unknown> =>
    runInTenant(world.tenant.id, () =>
      createTriggerHeartbeatRouteHandler(runtime)({
        params: { id: heartbeatId },
        body: undefined,
        identity: { user: { id: world.tenant.userId } },
      }),
    );

  it(
    "answers a heartbeat of the system project of a disabled app module as an unknown id and enqueues nothing",
    async () => {
      const world = await seedProjectWorld();
      const heartbeatId = await userHeartbeat(world.tenant, world.booksProject);
      const unknownId = randomUUID();
      const unknown = await refusalOf(() => trigger(world, unknownId));
      await setModules(world.tenant, { books: false });

      const refused = await refusalOf(() => trigger(world, heartbeatId));

      expect(refused).toEqual({
        name: NotFoundError.name,
        message: unknown.message.replace(unknownId, heartbeatId),
      });
      expect(await manualFireJobs(heartbeatId)).toBe(0);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "enqueues the manual fire once the app module is on, and for an ordinary project and another app module while one is off",
    async () => {
      const world = await seedProjectWorld();
      const books = await userHeartbeat(world.tenant, world.booksProject);
      const movies = await userHeartbeat(world.tenant, world.moviesProject);
      const ordinary = await userHeartbeat(world.tenant, world.ordinaryProject);
      await setModules(world.tenant, { books: false });

      for (const heartbeatId of [movies, ordinary]) {
        expect(await trigger(world, heartbeatId)).toEqual({
          status: 202,
          body: { jobKey: manualHeartbeatFireJobKey(heartbeatId), activeRun: null },
        });
        expect(await manualFireJobs(heartbeatId)).toBe(1);
      }
      expect(await manualFireJobs(books)).toBe(0);

      await setModules(world.tenant, { books: true });
      expect(await trigger(world, books)).toEqual({
        status: 202,
        body: { jobKey: manualHeartbeatFireJobKey(books), activeRun: null },
      });
      expect(await manualFireJobs(books)).toBe(1);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "answers a heartbeat that watches a closed database as an unknown id, as the agent tool does",
    async () => {
      const world = await seedProjectWorld();
      const booksDatabaseId = await databaseIdOf(world.tenant, BOOKS_MODULE_ID);
      const watching = await userHeartbeat(world.tenant, world.ordinaryProject, {
        kind: "onItemEvent",
        databaseId: booksDatabaseId,
        event: "create",
      });
      await expect(trigger(world, watching)).rejects.toBeInstanceOf(HeartbeatEventTriggeredError);

      await setModules(world.tenant, { books: false });

      await expect(trigger(world, watching)).rejects.toBeInstanceOf(NotFoundError);
      expect(await manualFireJobs(watching)).toBe(0);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});
