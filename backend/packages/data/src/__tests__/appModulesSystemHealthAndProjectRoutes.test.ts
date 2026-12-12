import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { runInTenant, type GuidanceDriftContradiction } from "@alldots/shared";
import { setAppModules, type AppModulesPatch } from "../appModules/appModulesStore.js";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import type { CustomRouteResult } from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { HeartbeatEventTriggeredError, NotFoundError } from "../errors.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import {
  createProjectGuidanceDriftReadRouteHandler,
  createResolveGuidanceDriftFindingRouteHandler,
} from "../guidanceDrift/guidanceDriftFindingsRouteHandlers.js";
import { resolveGuidanceDriftFinding } from "../guidanceDrift/resolveGuidanceDriftFinding.js";
import { ensureItemAutomation, markItemAutomationError } from "../library/itemAutomationStore.js";
import { generatePermissionManifest } from "../manifest/permissionManifest.js";
import { createProjectAgentSummaryRouteHandler } from "../mcp/projectAgentSummaryRouteHandler.js";
import { getSystemHealthReport, type SystemHealthReport } from "../observability/systemHealthReport.js";
import {
  createProjectAgentGuidanceReadRouteHandler,
  createProjectAgentGuidanceSaveRouteHandler,
} from "../projectAgentGuidance/projectAgentGuidanceRouteHandlers.js";
import {
  loadGuidanceSections,
  requireProjectOpenToPerson,
  saveGuidanceSections,
} from "../projectAgentGuidance/projectAgentGuidanceSections.js";
import { seedSystemProjectAgentGuidance } from "../projectAgentGuidance/seedSystemProjectAgentGuidance.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { createProjectHeartbeatsRouteHandler } from "../scheduler/projectHeartbeatsRoute.js";
import { createHeartbeat, manualHeartbeatFireJobKey } from "../scheduler/schedulerStore.js";
import { createTriggerHeartbeatRouteHandler } from "../scheduler/triggerHeartbeatRoute.js";
import { seedSystem } from "../seed/seedSystem.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "../seed/libraryModuleKeys.js";
import { PEOPLE_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { actWhileHeld } from "../testSupport/lockWaitFixtures.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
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

/**
 * Two failed Books items, one failed Movies/TV item and one failed People item, which no app module owns. Books and
 * Movies/TV are switched on first unless `neverSwitched` is set: the tenant then keeps the state of a new account.
 */
async function seedHealthWorld(options: { neverSwitched?: boolean } = {}): Promise<HealthWorld> {
  const tenant = await seedTenant();
  const world: HealthWorld = {
    tenant,
    booksDatabaseId: await databaseIdOf(tenant, BOOKS_MODULE_ID),
    moviesDatabaseId: await databaseIdOf(tenant, MOVIES_MODULE_ID),
    peopleDatabaseId: await databaseIdOf(tenant, PEOPLE_MODULE_ID),
  };
  if (!options.neverSwitched) await setModules(tenant, { books: true, movies: true });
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
    "leaves the databases of every app module out for a tenant that never switched one on",
    async () => {
      const world = await seedHealthWorld({ neverSwitched: true });

      const report = await healthOf(world.tenant);

      expect(countsOf(report)).toEqual({ [world.peopleDatabaseId]: 1 });
      expect(JSON.stringify(report)).not.toContain(world.booksDatabaseId);
      expect(JSON.stringify(report)).not.toContain(world.moviesDatabaseId);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "reads the switches of the tenant that asks: an app module that is off for one tenant leaves the other tenant's report as it was",
    async () => {
      const off = await seedHealthWorld();
      const on = await seedHealthWorld();
      await setModules(off.tenant, { books: false });

      expect(countsOf(await healthOf(off.tenant))).toEqual({
        [off.moviesDatabaseId]: 1,
        [off.peopleDatabaseId]: 1,
      });
      expect(countsOf(await healthOf(on.tenant))).toEqual({
        [on.booksDatabaseId]: 2,
        [on.moviesDatabaseId]: 1,
        [on.peopleDatabaseId]: 1,
      });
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
  call(world: ProjectWorld, projectItemId: string): Promise<CustomRouteResult>;
}

const guidanceSectionsOf = (text: string) => ({
  purpose: text,
  allowed: "Read",
  notAllowed: "Write",
  generalInstructions: "Be careful",
});

const identityOf = (world: ProjectWorld) => ({ user: { id: world.tenant.userId, locale: "en" } });

const GUIDANCE_READ: ProjectRoute = {
  name: "GET /api/projects/:id/agent-guidance",
  call: (world, id) =>
    createProjectAgentGuidanceReadRouteHandler(runtime)({
      params: { id },
      body: undefined,
      identity: identityOf(world),
    }),
};

/**
 * Saves the guidance with the version stored, as the person's screen does after it read it. The version is read from
 * the table, so the save route is the only route this asks.
 */
const GUIDANCE_SAVE: ProjectRoute = {
  name: "PUT /api/projects/:id/agent-guidance",
  async call(world, id) {
    const stored = await guidanceRow(id);
    const answer = await createProjectAgentGuidanceSaveRouteHandler(runtime)({
      params: { id },
      identity: identityOf(world),
      body: {
        sections: guidanceSectionsOf("Changed by the person"),
        expectedUpdatedAt: stored?.updated_at.toISOString() ?? null,
      },
    });
    const { body } = answer;
    if (!("updatedAt" in body)) return answer;
    // Two saves never share a version, so the answer names it as "saved" and the rest of it can be compared.
    return { status: answer.status, body: { ...body, updatedAt: body.updatedAt === null ? null : "saved" } };
  },
};

const SUMMARY: ProjectRoute = {
  name: "GET /api/projects/:id/agent-summary",
  call: (_world, id) => createProjectAgentSummaryRouteHandler(runtime)({ params: { id } }),
};

const HEARTBEATS: ProjectRoute = {
  name: "GET /api/projects/:id/heartbeats",
  call: (world, id) => createProjectHeartbeatsRouteHandler(runtime)({ params: { id }, identity: identityOf(world) }),
};

const DRIFT_READ: ProjectRoute = {
  name: "GET /api/projects/:id/agent-guidance/drift",
  call: (_world, id) => createProjectGuidanceDriftReadRouteHandler(runtime)({ params: { id } }),
};

const PROJECT_ROUTES: ProjectRoute[] = [GUIDANCE_READ, GUIDANCE_SAVE, SUMMARY, HEARTBEATS, DRIFT_READ];

function route(world: ProjectWorld, projectItemId: string, handler: ProjectRoute): Promise<CustomRouteResult> {
  return runInTenant(world.tenant.id, () => handler.call(world, projectItemId));
}

/** The rejection the route answers with, as the error name and message the REST layer maps from. */
async function refusalOf(call: () => Promise<unknown>): Promise<{ name: string; message: string }> {
  try {
    await call();
  } catch (error) {
    if (error instanceof Error) return { name: error.name, message: error.message };
    throw error;
  }
  throw new Error("The route answered instead of refusing");
}

const heartbeatListSchema = z.object({ rows: z.array(z.object({ id: z.uuid() })) });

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
      expect(await route(world, world.booksProject, handler)).toEqual(enabled);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it.each(PROJECT_ROUTES)(
    "$name answers a project of another app module and an ordinary project as before while one app module is off",
    async (handler) => {
      const world = await seedProjectWorld();
      await userHeartbeat(world.tenant, world.moviesProject);
      await userHeartbeat(world.tenant, world.ordinaryProject);
      const movies = await route(world, world.moviesProject, handler);
      const ordinary = await route(world, world.ordinaryProject, handler);
      await setModules(world.tenant, { books: false });

      expect(await route(world, world.moviesProject, handler)).toEqual(movies);
      expect(await route(world, world.ordinaryProject, handler)).toEqual(ordinary);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "tells the guidance and the heartbeats of the system project only while its app module is on",
    async () => {
      const world = await seedProjectWorld();
      const heartbeatId = await userHeartbeat(world.tenant, world.booksProject);
      const guidanceOf = () =>
        runInTenant(world.tenant.id, () =>
          createProjectAgentGuidanceReadRouteHandler(runtime)({
            params: { id: world.booksProject },
            body: undefined,
            identity: identityOf(world),
          }),
        );
      const heartbeatIdsOf = async () =>
        heartbeatListSchema.parse((await route(world, world.booksProject, HEARTBEATS)).body).rows.map((row) => row.id);
      expect((await guidanceOf()).body.sections.purpose).toContain("books");
      expect(await heartbeatIdsOf()).toEqual([heartbeatId]);

      await setModules(world.tenant, { books: false });

      await expect(guidanceOf()).rejects.toBeInstanceOf(NotFoundError);
      await expect(heartbeatIdsOf()).rejects.toBeInstanceOf(NotFoundError);
      await setModules(world.tenant, { books: true });
      expect(await heartbeatIdsOf()).toEqual([heartbeatId]);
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

      await expect(route(world, world.booksProject, GUIDANCE_SAVE)).rejects.toBeInstanceOf(NotFoundError);

      expect(await guidanceRow(world.booksProject)).toEqual(stored);
      await setModules(world.tenant, { books: true });
      expect(await route(world, world.booksProject, GUIDANCE_SAVE)).toMatchObject({ status: 200 });
      expect(await guidanceRow(world.booksProject)).not.toEqual(stored);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The drift findings of a project, which the guidance screen reads and resolves

const BEHAVIOR_PAYLOAD: GuidanceDriftContradiction = {
  kind: "behavior",
  subject: { mcpTool: "search", databaseId: null },
  claim: "The agent keeps calling search",
  evidence: { runIds: ["one", "two", "three"], count: 3 },
  suggestedAllowedLine: "Searching is allowed",
  suggestedNotAllowedLine: "Do not search",
  severity: "warning",
};

/** An active drift finding of the project, through the production write of the findings. */
function seedDriftFinding(tenant: Tenant, projectItemId: string): Promise<string> {
  return runInTenant(tenant.id, () =>
    withTransaction(runtime, async (client) => {
      const { finding } = await agentGuidanceDriftFindingsStore.upsertActive(client, {
        projectItemId,
        fingerprint: randomUUID(),
        payload: BEHAVIOR_PAYLOAD,
        seenAt: new Date(),
      });
      return finding.id;
    }),
  );
}

async function findingStatus(findingId: string): Promise<string | undefined> {
  const { rows } = await admin.query<{ status: string }>(
    "SELECT status FROM agent_guidance_drift_findings WHERE id = $1",
    [findingId],
  );
  return rows[0]?.status;
}

/** Resolves the finding with the guidance version stored, as the person's screen does after it read it. */
const resolveFinding = (
  world: ProjectWorld,
  findingId: string,
  choice: "allow" | "forbid" | "dismiss",
  projectItemId: string,
) =>
  runInTenant(world.tenant.id, async () => {
    const stored = await guidanceRow(projectItemId);
    return createResolveGuidanceDriftFindingRouteHandler(runtime)({
      params: { id: findingId },
      body: { choice, expectedGuidanceUpdatedAt: stored?.updated_at.toISOString() ?? null },
      identity: identityOf(world),
    });
  });

describe("the drift findings of the system project of a disabled app module", () => {
  it(
    "lists no finding for the project while its app module is off, and lists the finding again once it is on",
    async () => {
      const world = await seedProjectWorld();
      const findingId = await seedDriftFinding(world.tenant, world.booksProject);
      const listed = async () =>
        z
          .object({ findings: z.array(z.object({ id: z.uuid() })) })
          .parse((await route(world, world.booksProject, DRIFT_READ)).body)
          .findings.map((finding) => finding.id);
      expect(await listed()).toEqual([findingId]);

      await setModules(world.tenant, { books: false });

      await expect(listed()).rejects.toBeInstanceOf(NotFoundError);
      await setModules(world.tenant, { books: true });
      expect(await listed()).toEqual([findingId]);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it.each(["allow", "forbid", "dismiss"] as const)(
    "answers the choice %s for a finding of the project as for an unknown finding, and changes neither the finding nor the guidance",
    async (choice) => {
      const world = await seedProjectWorld();
      const findingId = await seedDriftFinding(world.tenant, world.booksProject);
      const unknown = await refusalOf(() => resolveFinding(world, randomUUID(), choice, world.booksProject));
      expect(unknown).toEqual({ name: NotFoundError.name, message: "Guidance drift finding not found" });
      const guidance = await guidanceRow(world.booksProject);
      await setModules(world.tenant, { books: false });

      expect(await refusalOf(() => resolveFinding(world, findingId, choice, world.booksProject))).toEqual(unknown);

      expect(await findingStatus(findingId)).toBe("active");
      expect(await guidanceRow(world.booksProject)).toEqual(guidance);
      await setModules(world.tenant, { books: true });
      expect(await resolveFinding(world, findingId, choice, world.booksProject)).toMatchObject({ status: 200 });
      expect(await findingStatus(findingId)).not.toBe("active");
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "resolves a finding of a project of another app module while one app module is off",
    async () => {
      const world = await seedProjectWorld();
      const findingId = await seedDriftFinding(world.tenant, world.moviesProject);
      await setModules(world.tenant, { books: false });

      expect(await resolveFinding(world, findingId, "allow", world.moviesProject)).toMatchObject({ status: 200 });

      expect(await findingStatus(findingId)).toBe("resolved");
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The heartbeat trigger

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
    "answers an event-triggered heartbeat of the system project of a disabled app module as an unknown id, not as an event-triggered one",
    async () => {
      const world = await seedProjectWorld();
      const booksDatabaseId = await databaseIdOf(world.tenant, BOOKS_MODULE_ID);
      const watching = await userHeartbeat(world.tenant, world.booksProject, {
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
    "answers an event-triggered heartbeat of an ordinary project that watches a closed database as before",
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

      // The project is no system project of the app module, so the answer is the one an event-triggered heartbeat
      // always gets; the agent tool, which hides every heartbeat that watches a closed database, answers not found.
      await expect(trigger(world, watching)).rejects.toBeInstanceOf(HeartbeatEventTriggeredError);
      expect(await manualFireJobs(watching)).toBe(0);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The permission manifest every agent run of a project receives

describe("the permission manifest of a project", () => {
  const manifestOf = (world: ProjectWorld, projectItemId: string) =>
    runInTenant(world.tenant.id, () =>
      withTransaction(runtime, (client) => generatePermissionManifest(client, projectItemId)),
    );
  const heartbeatIdsOf = async (world: ProjectWorld, projectItemId: string) =>
    (await manifestOf(world, projectItemId)).heartbeats.map((heartbeat) => heartbeat.id).sort();

  it(
    "lists the heartbeats of a project, and leaves out those of a disabled app module",
    async () => {
      const world = await seedProjectWorld();
      const booksDatabaseId = await databaseIdOf(world.tenant, BOOKS_MODULE_ID);
      const daily = await userHeartbeat(world.tenant, world.ordinaryProject);
      const watching = await userHeartbeat(world.tenant, world.ordinaryProject, {
        kind: "onItemEvent",
        databaseId: booksDatabaseId,
        event: "create",
      });
      const ownedBySystemProject = await userHeartbeat(world.tenant, world.booksProject);
      expect(await heartbeatIdsOf(world, world.ordinaryProject)).toEqual([daily, watching].sort());
      // The system project has heartbeats of its own too, which the seed made.
      expect(await heartbeatIdsOf(world, world.booksProject)).toContain(ownedBySystemProject);

      await setModules(world.tenant, { books: false });

      // What the heartbeat tools of the run answer: the heartbeat that watches the closed database is not there.
      expect(await heartbeatIdsOf(world, world.ordinaryProject)).toEqual([daily]);
      expect(await heartbeatIdsOf(world, world.booksProject)).toEqual([]);
      expect(JSON.stringify(await manifestOf(world, world.ordinaryProject))).not.toContain(booksDatabaseId);

      await setModules(world.tenant, { books: true });
      expect(await heartbeatIdsOf(world, world.ordinaryProject)).toEqual([daily, watching].sort());
      expect(await heartbeatIdsOf(world, world.booksProject)).toContain(ownedBySystemProject);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// The switch rows the gates hold

describe("the switch rows the routes keyed by a project id hold", () => {
  let world: ProjectWorld;

  beforeAll(async () => {
    world = await seedProjectWorld();
  }, SEEDING_TEST_TIMEOUT_MS);

  const inTransaction =
    (isolation: "read committed" | "repeatable_read" | "serializable") =>
    <R>(fn: (client: PoolClient) => Promise<R>): Promise<R> =>
      runInTenant(world.tenant.id, () =>
        withTransaction(runtime, fn, isolation === "read committed" ? undefined : { isolation }),
      );

  /** Switches Books on again, as the earlier test of the describe left it off. */
  const startWithBooksOn = () => setModules(world.tenant, { books: true });

  it(
    "makes a PATCH disabling the app module wait for a transaction that resolved the project for the summary and the heartbeats list, and the next one finds it closed",
    async () => {
      await startWithBooksOn();

      const { waited, outcome } = await actWhileHeld(
        admin,
        inTransaction("read committed"),
        async (client) => {
          expect(await findProjectVisibleToPerson(client, world.booksProject)).not.toBeNull();
        },
        () => setModules(world.tenant, { books: false }),
      );

      expect(waited).toBe(true);
      expect(outcome.status).toBe("fulfilled");
      expect(
        await inTransaction("read committed")((client) => findProjectVisibleToPerson(client, world.booksProject)),
      ).toBe(null);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "makes a PATCH disabling the app module wait for a transaction that read the guidance, and the next read finds the project closed",
    async () => {
      await startWithBooksOn();

      const { waited, outcome } = await actWhileHeld(
        admin,
        inTransaction("read committed"),
        (client) => loadGuidanceSections(client, world.booksProject),
        () => setModules(world.tenant, { books: false }),
      );

      expect(waited).toBe(true);
      expect(outcome.status).toBe("fulfilled");
      await expect(
        inTransaction("read committed")((client) => loadGuidanceSections(client, world.booksProject)),
      ).rejects.toBeInstanceOf(NotFoundError);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "makes a PATCH disabling the app module wait for a serializable guidance save, which stores the guidance, and the next save stores nothing",
    async () => {
      await startWithBooksOn();
      const save = async (client: PoolClient, purpose: string) => {
        const stored = await guidanceRow(world.booksProject);
        return saveGuidanceSections(client, {
          actorUserId: world.tenant.userId,
          projectItemId: world.booksProject,
          sections: guidanceSectionsOf(purpose),
          expectedUpdatedAt: stored?.updated_at.toISOString() ?? null,
        });
      };

      const { waited, outcome } = await actWhileHeld(
        admin,
        inTransaction("serializable"),
        (client) => save(client, "Held save"),
        () => setModules(world.tenant, { books: false }),
      );

      expect(waited).toBe(true);
      expect(outcome.status).toBe("fulfilled");
      const stored = await guidanceRow(world.booksProject);
      expect(stored?.markdown).toContain("Held save");
      await expect(inTransaction("serializable")((client) => save(client, "Late save"))).rejects.toBeInstanceOf(
        NotFoundError,
      );
      expect(await guidanceRow(world.booksProject)).toEqual(stored);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "makes a PATCH disabling the app module wait for a repeatable-read transaction that read the drift findings, and the next read finds the project closed",
    async () => {
      await startWithBooksOn();

      const { waited, outcome } = await actWhileHeld(
        admin,
        inTransaction("repeatable_read"),
        (client) => requireProjectOpenToPerson(client, world.booksProject),
        () => setModules(world.tenant, { books: false }),
      );

      expect(waited).toBe(true);
      expect(outcome.status).toBe("fulfilled");
      await expect(
        inTransaction("repeatable_read")((client) => requireProjectOpenToPerson(client, world.booksProject)),
      ).rejects.toBeInstanceOf(NotFoundError);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "makes a PATCH disabling the app module wait for a serializable resolution of a drift finding, and the next resolution finds nothing",
    async () => {
      await startWithBooksOn();
      const held = await seedDriftFinding(world.tenant, world.booksProject);
      const late = await seedDriftFinding(world.tenant, world.booksProject);
      const dismiss = async (client: PoolClient, findingId: string) => {
        const stored = await guidanceRow(world.booksProject);
        return resolveGuidanceDriftFinding(client, {
          findingId,
          actorUserId: world.tenant.userId,
          choice: "dismiss",
          expectedGuidanceUpdatedAt: stored?.updated_at.toISOString() ?? null,
        });
      };

      const { waited, outcome } = await actWhileHeld(
        admin,
        inTransaction("serializable"),
        (client) => dismiss(client, held),
        () => setModules(world.tenant, { books: false }),
      );

      expect(waited).toBe(true);
      expect(outcome.status).toBe("fulfilled");
      expect(await findingStatus(held)).toBe("dismissed");
      await expect(inTransaction("serializable")((client) => dismiss(client, late))).rejects.toBeInstanceOf(
        NotFoundError,
      );
      expect(await findingStatus(late)).toBe("active");
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  /**
   * Holds a `PATCH /api/app-modules` that has written the switch rows and not committed it, runs `act` until it waits
   * for those rows, and commits the PATCH then: the overlap the tests above do the other way round.
   */
  const duringPatch = (patch: AppModulesPatch, act: () => Promise<CustomRouteResult>) =>
    actWhileHeld(admin, inTransaction("read committed"), (client) => setAppModules(client, patch), act);

  const answerOf = (outcome: PromiseSettledResult<CustomRouteResult>): CustomRouteResult => {
    if (outcome.status !== "fulfilled") throw new Error("The request was refused instead of answered");
    return outcome.value;
  };

  const refusalReasonOf = (outcome: PromiseSettledResult<CustomRouteResult>): unknown => {
    if (outcome.status !== "rejected") throw new Error("The request was answered instead of refused");
    return outcome.reason;
  };

  it(
    "fails the repeatable-read drift read of an open project with a serialization failure when a PATCH commits during it, and the repeated read succeeds",
    async () => {
      await startWithBooksOn();

      const { waited, outcome } = await duringPatch({ recipes: true }, () =>
        route(world, world.ordinaryProject, DRIFT_READ),
      );

      expect(waited).toBe(true);
      // SQLSTATE 40001 is what `databaseErrorResponse` answers as 503 `transaction_conflict`.
      expect(refusalReasonOf(outcome)).toMatchObject({ code: "40001" });
      expect(await route(world, world.ordinaryProject, DRIFT_READ)).toMatchObject({ status: 200 });
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "answers a serializable guidance save 409 version_conflict with the version unchanged when a PATCH commits during it, and 404 when that PATCH switched its app module off",
    async () => {
      await startWithBooksOn();
      const stored = await guidanceRow(world.booksProject);
      const conflict = {
        status: 409,
        body: {
          error: {
            code: "version_conflict",
            details: { current: { updatedAt: stored?.updated_at.toISOString() } },
          },
        },
      };

      const unrelated = await duringPatch({ recipes: true }, () => route(world, world.booksProject, GUIDANCE_SAVE));

      expect(unrelated.waited).toBe(true);
      expect(answerOf(unrelated.outcome)).toMatchObject(conflict);
      expect(await guidanceRow(world.booksProject)).toEqual(stored);
      expect(await route(world, world.booksProject, GUIDANCE_SAVE)).toMatchObject({ status: 200 });

      const saved = await guidanceRow(world.booksProject);
      const closing = await duringPatch({ books: false }, () => route(world, world.booksProject, GUIDANCE_SAVE));

      expect(closing.waited).toBe(true);
      expect(refusalReasonOf(closing.outcome)).toBeInstanceOf(NotFoundError);
      expect(await guidanceRow(world.booksProject)).toEqual(saved);
    },
    SEEDING_TEST_TIMEOUT_MS,
  );

  it(
    "answers a serializable resolution of a drift finding 409 version_conflict with the finding and the guidance unchanged when a PATCH commits during it, and 404 when that PATCH switched its app module off",
    async () => {
      await startWithBooksOn();
      const findingId = await seedDriftFinding(world.tenant, world.booksProject);
      const stored = await guidanceRow(world.booksProject);
      const dismiss = () => resolveFinding(world, findingId, "dismiss", world.booksProject);

      const unrelated = await duringPatch({ recipes: true }, dismiss);

      expect(unrelated.waited).toBe(true);
      expect(answerOf(unrelated.outcome)).toMatchObject({
        status: 409,
        body: {
          error: {
            code: "version_conflict",
            details: { current: { updatedAt: stored?.updated_at.toISOString() } },
          },
        },
      });
      expect(await findingStatus(findingId)).toBe("active");
      expect(await guidanceRow(world.booksProject)).toEqual(stored);

      const closing = await duringPatch({ books: false }, dismiss);

      expect(closing.waited).toBe(true);
      expect(refusalReasonOf(closing.outcome)).toBeInstanceOf(NotFoundError);
      expect(await findingStatus(findingId)).toBe("active");
      await startWithBooksOn();
      expect(await dismiss()).toMatchObject({ status: 200 });
      expect(await findingStatus(findingId)).toBe("dismissed");
    },
    SEEDING_TEST_TIMEOUT_MS,
  );
});
