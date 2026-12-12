import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createAgentRun, finishAgentRun } from "../agentRuns/agentRunsStore.js";
import { setTenantAiBudget } from "../aiGateway/tenantAiBudgetsStore.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import {
  getNotificationById,
  listResolvedNotificationIds,
  listUnreadNotificationsForUser,
  markAllNotificationsRead,
  resolveNotificationsBySource,
  visitNotification,
} from "../notifications/notificationsStore.js";
import { patchNotificationPreferences } from "../notifications/notificationPreferencesStore.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { CORE_AGENT_RUN_ACTION_ID } from "../scheduler/actions.js";
import { createHeartbeat } from "../scheduler/schedulerStore.js";
import { seedSystem } from "../seed/seedSystem.js";
import { resolveAgentHeartbeatProblem, resolveAgentRunProblem } from "../semp/agentProblems.js";
import { resolveAgentReplyProblem } from "../semp/agentReplyProblems.js";
import { getSempStatusReport } from "../semp/sempStatusReport.js";
import { getSempStatusSummary } from "../semp/sempStatusSummary.js";
import { listSempThreads, parseSempThreadListCursor, type SempThreadListRow } from "../semp/sempThreadsListStore.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import {
  createRuntimeRolePool,
  createTestProjectItem,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { seedGuidanceWithDriftFinding } from "../testSupport/appModuleLeakGuidance.js";
import {
  failHeartbeat,
  failProjectRun,
  failReply,
  nameTestProject,
  raiseAtProject,
  raiseGuidanceDrift,
  raisedIdsOf,
  type RaisedAtHeartbeat,
  type RaisedAtProject,
  type RaisedAtReply,
  type RaisedScope,
} from "../testSupport/raisedProblemFixtures.js";

// A disabled app module hides its system project from the person's Semp status and threads list, and from the problems
// and notifications that a failed heartbeat, a failed reply in its tick thread, a failed run or a guidance drift
// finding of that project raise. The raise points keep writing: the rows are kept, and switching the app module on
// lists them again.

const SEEDING_TEST_TIMEOUT_MS = 240_000;
const CASE_TEST_TIMEOUT_MS = 120_000;

/** A Friday afternoon in Europe/Prague, outside any sleep window that would hold a push. */
const FAN_OUT_AT = new Date("2026-10-16T14:00:00+02:00");

/** The app modules the world seeds: each owns one database with a system project. */
const MODULES = ["books", "movies"] as const satisfies readonly AppModuleKey[];
type ModuleKey = (typeof MODULES)[number];

let admin: Pool;
let runtime: Pool;

interface ModuleWorld {
  key: ModuleKey;
  systemProjectId: string;
  projectName: string;
  /** A heartbeat of the system project, and a heartbeat of a visible project whose rule watches the database. */
  heartbeat: { id: string; name: string };
  watching: { id: string; name: string };
  raised: RaisedAtProject;
  raisedWatching: RaisedAtHeartbeat;
}

interface World {
  scope: RaisedScope;
  modules: Record<ModuleKey, ModuleWorld>;
  control: {
    projectItemId: string;
    heartbeat: { id: string; name: string };
    raised: RaisedAtProject;
    /** A reply that failed in an ordinary chat thread, which no app module hides. */
    chatReply: RaisedAtReply;
  };
}

const inTenant = <T>(world: World, fn: () => Promise<T>): Promise<T> => runInTenant(world.scope.tenantId, fn);

function setModules(world: World, modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> {
  return setAppModulesForTest(runtime, world.scope.tenantId, modules);
}

async function systemProjectOf(tenantId: string, key: ModuleKey): Promise<{ id: string; name: string }> {
  const { rows } = await admin.query<{ id: string; name: string }>(
    `SELECT p.id, p.properties ->> 'name' AS name
       FROM databases d JOIN items p ON p.id = d.owner_project_item_id
      WHERE d.tenant_id = $1 AND d.owner_module_id = $2`,
    [tenantId, key],
  );
  const [row] = rows;
  if (!row) throw new Error(`The ${key} database has no system project`);
  return row;
}

async function databaseIdOf(tenantId: string, key: ModuleKey): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = $2",
    [tenantId, key],
  );
  const [row] = rows;
  if (!row) throw new Error(`The ${key} database was not seeded`);
  return row.id;
}

/** A user's heartbeat that runs an agent, as the `heartbeat.create` tool writes one. */
function makeHeartbeatOf(
  scope: RaisedScope,
  input: { projectItemId: string; name: string; rule: unknown },
): Promise<{ id: string; name: string }> {
  return runInTenant(scope.tenantId, () =>
    withTransaction(runtime, async (client) => {
      const heartbeat = await createHeartbeat(client, {
        ...input,
        actionId: CORE_AGENT_RUN_ACTION_ID,
        actionConfig: { task: "Look around" },
        origin: "user",
      });
      return { id: heartbeat.id, name: input.name };
    }),
  );
}

/** A tenant with Books and Movies/TV on, and every raise point failed at each system project and at a control project. */
async function seedWorld(): Promise<World> {
  const tenantId = await createTestTenant(admin);
  const user = await createUser(admin, {
    tenantId,
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(tenantId, () => seedSystem(runtime));
  // A tenant without a budget row lists `aiBudgetMissing`, which would shift every count.
  await runAsSystem("app modules semp surfaces test budget", () =>
    withTransaction(runtime, (client) =>
      setTenantAiBudget(client, { tenantId, updatedBy: user.id, dailyCapUsd: null, monthlyCapUsd: null }),
    ),
  );
  await setAppModulesForTest(runtime, tenantId, { books: true, movies: true });
  const scope: RaisedScope = { tenantId, userId: user.id, adminPool: admin, pool: runtime };
  const makeHeartbeat = (input: { projectItemId: string; name: string; rule: unknown }) =>
    makeHeartbeatOf(scope, input);
  const controlProjectId = await runInTenant(tenantId, () => createTestProjectItem(runtime));
  await nameTestProject(scope, controlProjectId, "Control project");
  await seedGuidanceWithDriftFinding(scope, controlProjectId, "control");
  const controlHeartbeat = await makeHeartbeat({
    projectItemId: controlProjectId,
    name: "Control check",
    rule: { kind: "interval", minutes: 5 },
  });
  const modules = {} as Record<ModuleKey, ModuleWorld>;
  for (const key of MODULES) {
    const systemProject = await systemProjectOf(tenantId, key);
    await seedGuidanceWithDriftFinding(scope, systemProject.id, key);
    const heartbeat = await makeHeartbeat({
      projectItemId: systemProject.id,
      name: `Check ${key}`,
      rule: { kind: "interval", minutes: 5 },
    });
    const watching = await makeHeartbeat({
      projectItemId: controlProjectId,
      name: `Watch ${key}`,
      rule: { kind: "onItemEvent", databaseId: await databaseIdOf(tenantId, key), event: "create" },
    });
    modules[key] = {
      key,
      systemProjectId: systemProject.id,
      projectName: systemProject.name,
      heartbeat,
      watching,
      raised: await raiseAtProject(scope, { id: systemProject.id, heartbeatId: heartbeat.id }),
      raisedWatching: await failHeartbeat(scope, { id: watching.id, projectItemId: controlProjectId }),
    };
  }
  return {
    scope,
    modules,
    control: {
      projectItemId: controlProjectId,
      heartbeat: controlHeartbeat,
      raised: await raiseAtProject(scope, { id: controlProjectId, heartbeatId: controlHeartbeat.id }),
      chatReply: await failReply(scope),
    },
  };
}

/** What a control project and a chat thread raised, which stays listed whichever app module is off. */
function controlIdsOf(world: World) {
  return raisedIdsOf({ project: world.control.raised, replies: [world.control.chatReply] });
}

function idsOf(module: ModuleWorld) {
  return raisedIdsOf({ project: module.raised, heartbeats: [module.raisedWatching] });
}

/** What no reader may name of a module's system project while its app module is off. */
function namesOf(module: ModuleWorld): string[] {
  const ids = idsOf(module);
  return [
    module.systemProjectId,
    module.heartbeat.name,
    module.watching.name,
    ...ids.sources,
    ...ids.notifications,
    ...ids.activeProblems,
    ...ids.resolvedProblems,
  ];
}

const reportOf = (world: World) => inTenant(world, () => getSempStatusReport(runtime));

/** The count each reader of the problems gives: the report, its summary, the Overview and the profile. */
const PROBLEM_COUNTS = {
  "the status report": (world: World) => reportOf(world).then((report) => report.activeCount),
  "the status summary": (world: World) =>
    inTenant(world, () => getSempStatusSummary(runtime)).then((summary) => summary.activeCount),
  "the Overview": (world: World) =>
    inTenant(world, () => getOverviewSummary(runtime, { ownerUserId: world.scope.userId })).then(
      (overview) => overview.problemCount,
    ),
  "the profile": (world: World) =>
    inTenant(world, () => getProfileAccountSummary(runtime, { userId: world.scope.userId })).then(
      (profile) => profile.problemCount,
    ),
};

function listThreads(
  world: World,
  input: {
    kinds?: Array<SempThreadListRow["kind"]>;
    search?: string | null;
    cursor?: string | null;
    limit?: number;
  } = {},
) {
  return inTenant(world, () =>
    withTransaction(runtime, (client) =>
      listSempThreads(client, {
        kinds: input.kinds ?? ["chat", "item", "tick"],
        subjectInboxItemId: null,
        search: input.search ?? null,
        cursor: input.cursor === undefined || input.cursor === null ? null : parseSempThreadListCursor(input.cursor),
        limit: input.limit ?? 50,
        locale: "en",
      }),
    ),
  );
}

async function unreadIdsOf(world: World): Promise<string[]> {
  return inTenant(world, () =>
    withTransaction(runtime, (client) => listUnreadNotificationsForUser(client, world.scope.userId)),
  ).then((rows) => rows.map(({ id }) => id).sort());
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();
const without = (ids: readonly string[], hidden: readonly string[]): string[] =>
  ids.filter((id) => !hidden.includes(id));

async function rowCounts(world: World): Promise<{ problems: number; notifications: number }> {
  const { rows } = await admin.query<{ problems: string; notifications: string }>(
    `SELECT (SELECT count(*) FROM semp_problems WHERE tenant_id = $1) AS problems,
            (SELECT count(*) FROM notifications WHERE tenant_id = $1) AS notifications`,
    [world.scope.tenantId],
  );
  const [row] = rows;
  if (!row) throw new Error("The counts were not read");
  return { problems: Number(row.problems), notifications: Number(row.notifications) };
}

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  await resetDatabase(admin);
});

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

describe("the Semp status report of a disabled app module's system project", () => {
  let world: World;

  beforeAll(async () => {
    world = await seedWorld();
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(() => setModules(world, { books: true, movies: true }));

  it.each(MODULES)(
    "lists the problems, actions and project name of the %s system project only while the app module is on",
    async (key) => {
      const module = world.modules[key];
      const ids = idsOf(module);
      const open = await reportOf(world);

      const problem = (id: string) => open.problems.find((candidate) => candidate.id === id);
      expect(open.problems.map(({ id }) => id)).toEqual(expect.arrayContaining(ids.activeProblems));
      expect(problem(module.raised.heartbeat.problem.problemId)?.actions).toEqual(
        expect.arrayContaining([
          { kind: "retryRun", target: module.raised.heartbeat.runId },
          { kind: "openThread", target: module.raised.heartbeat.threadId },
        ]),
      );
      expect(problem(module.raised.run.problem.problemId)).toMatchObject({
        projectName: module.projectName,
        actions: expect.arrayContaining([{ kind: "retryRun", target: module.raised.run.runId }]),
      });
      expect(problem(module.raised.finding.problem.problemId)).toMatchObject({
        projectName: module.projectName,
        actions: [{ kind: "openProject", target: module.systemProjectId }],
      });
      // A reply that failed in the tick thread offers a retry and a way into the thread, which name the hidden thread.
      for (const heartbeat of [module.raised.heartbeat, module.raisedWatching]) {
        expect(problem(heartbeat.reply.problem.problemId)?.actions).toEqual([
          { kind: "retryPrompt", target: heartbeat.reply.messageId },
          { kind: "openChat", target: { threadId: heartbeat.threadId, messageId: heartbeat.reply.messageId } },
        ]);
      }
      expect(open.resolvedRecent.length).toBeGreaterThan(0);

      await setModules(world, { [key]: false });
      const closed = await reportOf(world);

      // Not the problems, their count, the actions that act on the project, a run or a thread, nor the project's name.
      expect(closed.problems.map(({ id }) => id)).toEqual(
        without(
          open.problems.map(({ id }) => id),
          ids.activeProblems,
        ),
      );
      expect(closed.activeCount).toBe(open.activeCount - ids.activeProblems.length);
      expect(closed.problems.map(({ projectName }) => projectName)).not.toContain(module.projectName);
      // A reply that failed in an ordinary chat thread is no app module's and stays listed, with its actions.
      expect(closed.problems.find(({ id }) => id === world.control.chatReply.problem.problemId)?.actions).toEqual([
        { kind: "retryPrompt", target: world.control.chatReply.messageId },
        {
          kind: "openChat",
          target: { threadId: world.control.chatReply.threadId, messageId: world.control.chatReply.messageId },
        },
      ]);
      const text = JSON.stringify(closed);
      expect(namesOf(module).filter((name) => text.includes(name))).toEqual([]);
      // What stays answers exactly as before, the other app module's and the control project's problems included.
      expect(closed.problems).toEqual(open.problems.filter(({ id }) => !ids.activeProblems.includes(id)));
      // The services' state follows the problems that are listed: the agents service stays in error because of the
      // control project's, and since when is that of the earliest of them.
      const listedAgentProblems = closed.problems.filter(({ category }) => category === "agents");
      expect(closed.services.map(({ key, state }) => [key, state])).toEqual(
        open.services.map(({ key, state }) => [key, state]),
      );
      expect(closed.services.find(({ key }) => key === "agents")?.since).toBe(
        listedAgentProblems.map(({ since }) => since).sort()[0],
      );
      expect(closed.services.filter(({ key }) => key !== "agents")).toEqual(
        open.services.filter(({ key }) => key !== "agents"),
      );
      expect(closed.resolvedRecent).toEqual(open.resolvedRecent.filter(({ id }) => !ids.resolvedProblems.includes(id)));
      expect(closed.resolvedRecent).toHaveLength(open.resolvedRecent.length - ids.resolvedProblems.length);

      await setModules(world, { [key]: true });
      expect(await reportOf(world)).toEqual(open);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it.each(Object.entries(PROBLEM_COUNTS))(
    "leaves the problems of a disabled app module out of the count of %s and counts them again once it is on",
    async (_reader, count) => {
      const module = world.modules.books;
      const open = await count(world);

      await setModules(world, { books: false });
      expect(await count(world)).toBe(open - idsOf(module).activeProblems.length);

      await setModules(world, { books: true });
      expect(await count(world)).toBe(open);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it.each(MODULES)(
    "leaves the runs of the %s system project and of its heartbeat out of the last activity of the agents service",
    async (key) => {
      const module = world.modules[key];
      const lastActivity = async () =>
        (await reportOf(world)).services.find((service) => service.key === "agents")?.lastActivityAt ?? null;
      const before = await lastActivity();
      expect(before).not.toBeNull();

      // Two runs that start after every run the world holds: one of the system project, one of the heartbeat of a
      // visible project whose rule watches the database.
      const startedAt: string[] = [];
      for (const input of [
        { projectItemId: module.systemProjectId, triggeredBy: "supervisor" as const },
        {
          projectItemId: world.control.projectItemId,
          heartbeatId: module.watching.id,
          triggeredBy: "heartbeat" as const,
        },
      ]) {
        const run = await inTenant(world, () => createAgentRun(runtime, { ...input, task: "Look around" }));
        await inTenant(world, () => finishAgentRun(runtime, run.id, "done", "Looked around"));
        startedAt.push(run.startedAt);
      }
      const latest = startedAt.sort().at(-1);
      expect(latest && before && latest > before).toBe(true);
      expect(await lastActivity()).toBe(latest);

      await setModules(world, { [key]: false });
      // The time of the latest run the person may be told of, which is what it was before these two runs started.
      expect(await lastActivity()).toBe(before);

      await setModules(world, { [key]: true });
      expect(await lastActivity()).toBe(latest);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it(
    "keeps every problem and notification stored while the app module is off",
    async () => {
      const before = await rowCounts(world);

      await setModules(world, { books: false });
      await reportOf(world);
      await inTenant(world, () =>
        withTransaction(runtime, (client) => markAllNotificationsRead(client, world.scope.userId)),
      );
      const closed = await rowCounts(world);
      await setModules(world, { books: true });

      expect(closed).toEqual(before);
      expect(await rowCounts(world)).toEqual(before);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});

describe("the Semp threads list of a disabled app module's system project", () => {
  let world: World;

  beforeAll(async () => {
    world = await seedWorld();
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(() => setModules(world, { books: true, movies: true }));

  const tickThreadIdsOf = (module: ModuleWorld) => [module.raised.heartbeat.threadId, module.raisedWatching.threadId];

  it.each(MODULES)(
    "lists the tick threads of the %s heartbeats, the system project's and the one that watches its database, only while the app module is on",
    async (key) => {
      const module = world.modules[key];
      const hiddenThreads = tickThreadIdsOf(module);
      const open = await listThreads(world);
      expect(open.rows.map(({ id }) => id)).toEqual(expect.arrayContaining(hiddenThreads));
      const named = open.rows.find((row) => row.id === module.raised.heartbeat.threadId);
      expect(named).toMatchObject({
        kind: "tick",
        title: module.heartbeat.name,
        heartbeat: { id: module.heartbeat.id, projectItemId: module.systemProjectId, projectName: module.projectName },
      });

      await setModules(world, { [key]: false });
      const closed = await listThreads(world);

      expect(closed.rows).toEqual(open.rows.filter(({ id }) => !hiddenThreads.includes(id)));
      const text = JSON.stringify(closed);
      expect(namesOf(module).filter((name) => text.includes(name))).toEqual([]);
      // The tick threads of the other app module and of the control project are still listed.
      const others = MODULES.filter((other) => other !== key).flatMap((other) => tickThreadIdsOf(world.modules[other]));
      expect(closed.rows.map(({ id }) => id)).toEqual(
        expect.arrayContaining([...others, world.control.raised.heartbeat.threadId]),
      );
      // A search by the name of the heartbeat finds nothing, and the page and its cursor cover the same threads.
      expect((await listThreads(world, { search: module.heartbeat.name })).rows).toEqual([]);
      expect((await listThreads(world, { search: module.watching.name })).rows).toEqual([]);
      expect((await listThreads(world, { kinds: ["tick"] })).rows.map(({ id }) => id)).toEqual(
        closed.rows.filter((row) => row.kind === "tick").map(({ id }) => id),
      );
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof listThreads>> = await listThreads(world, { limit: 2, cursor });
        paged.push(...page.rows.map(({ id }) => id));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(paged).toEqual(closed.rows.map(({ id }) => id));

      await setModules(world, { [key]: true });
      expect(await listThreads(world)).toEqual(open);
      expect((await listThreads(world, { search: module.heartbeat.name })).rows.map(({ id }) => id)).toEqual([
        module.raised.heartbeat.threadId,
      ]);
    },
    CASE_TEST_TIMEOUT_MS,
  );
});

describe("the notifications and pushes of a disabled app module's system project", () => {
  let world: World;
  let sendWebPush: ReturnType<typeof vi.fn<PushSenders["sendWebPush"]>>;
  let senders: PushSenders & { now: () => Date };

  beforeAll(async () => {
    world = await seedWorld();
    sendWebPush = vi.fn<PushSenders["sendWebPush"]>().mockResolvedValue({ outcome: "delivered" });
    senders = { sendWebPush, sendApns: vi.fn(), now: () => FAN_OUT_AT };
    await inTenant(world, () =>
      withTransaction(runtime, async (client) => {
        // The problems are warnings; the default level pushes critical problems only.
        await patchNotificationPreferences(client, world.scope.userId, { problemsLevel: "all" });
        await upsertWebPushSubscription(client, {
          userId: world.scope.userId,
          sessionId: null,
          endpoint: `https://push.example/${randomUUID()}`,
          p256dh: "p256dh-key",
          authSecret: "auth-secret",
        });
      }),
    );
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(() => setModules(world, { books: true, movies: true }));

  const fanOut = (notificationId: string) =>
    inTenant(world, () => handleNotificationFanoutTask(runtime, { notificationId }, senders));

  async function deliveryCount(): Promise<number> {
    const { rows } = await admin.query<{ count: string }>("SELECT count(*) FROM push_deliveries WHERE tenant_id = $1", [
      world.scope.tenantId,
    ]);
    return Number(rows[0]?.count);
  }

  it.each(MODULES)(
    "leaves every notification of the %s system project out of the unread list, by id, in a visit and in mark-all-read, and shows them again once the app module is on",
    async (key) => {
      const module = world.modules[key];
      const hidden = idsOf(module).notifications;
      const open = await unreadIdsOf(world);
      expect(open).toEqual(expect.arrayContaining(hidden));
      const byId = (id: string) =>
        inTenant(world, () => withTransaction(runtime, (client) => getNotificationById(client, id)));
      expect(await Promise.all(hidden.map(async (id) => (await byId(id)) !== null))).toEqual(hidden.map(() => true));

      await setModules(world, { [key]: false });

      expect(await unreadIdsOf(world)).toEqual(without(open, hidden));
      expect(await Promise.all(hidden.map(byId))).toEqual(hidden.map(() => null));
      const visited = await Promise.all(
        hidden.map((id) =>
          inTenant(world, () =>
            withTransaction(runtime, (client) => visitNotification(client, world.scope.userId, id)),
          ),
        ),
      );
      expect(visited).toEqual(hidden.map(() => null));
      // A mark-all-read reads what the person sees and leaves the rest unread.
      await inTenant(world, () =>
        withTransaction(runtime, (client) => markAllNotificationsRead(client, world.scope.userId)),
      );
      const { rows: stillUnread } = await admin.query<{ id: string }>(
        "SELECT id FROM notifications WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL",
        [world.scope.tenantId, hidden],
      );
      expect(sorted(stillUnread.map(({ id }) => id))).toEqual(sorted(hidden));

      await setModules(world, { [key]: true });
      expect(await unreadIdsOf(world)).toEqual(expect.arrayContaining(hidden));
      // The control rows were read by the mark-all-read of the closed state; restore them for the next module.
      await admin.query("UPDATE notifications SET read_at = NULL WHERE tenant_id = $1", [world.scope.tenantId]);
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it(
    "sends no push for the problems of a disabled app module's system project and claims no delivery, and still pushes the other ones",
    async () => {
      const books = idsOf(world.modules.books);
      const movies = idsOf(world.modules.movies);
      const control = controlIdsOf(world);

      await setModules(world, { books: false });
      for (const id of books.notifications) await fanOut(id);
      expect(sendWebPush).not.toHaveBeenCalled();
      expect(await deliveryCount()).toBe(0);

      for (const id of [...movies.problemNotifications, ...control.problemNotifications]) await fanOut(id);
      expect(sendWebPush.mock.calls.map(([, payload]) => payload.notificationId).sort()).toEqual(
        sorted([...movies.problemNotifications, ...control.problemNotifications]),
      );

      sendWebPush.mockClear();
      await setModules(world, { books: true });
      for (const id of books.notifications) await fanOut(id);
      expect(sendWebPush.mock.calls.map(([, payload]) => payload.notificationId).sort()).toEqual(
        sorted(books.problemNotifications),
      );
    },
    CASE_TEST_TIMEOUT_MS,
  );
});

describe("what a disabled app module's system project raises while the app module is off", () => {
  let world: World;

  beforeAll(async () => {
    world = await seedWorld();
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(() => setModules(world, { books: true, movies: true }));

  it(
    "stores what is raised while the app module is off and lists it once the app module is on",
    async () => {
      const module = world.modules.books;
      const before = await reportOf(world);
      await setModules(world, { books: false });

      // A fire that was queued before the switch finishes: its failure, a run's failure and a finding are stored.
      const lateHeartbeat = await makeHeartbeatOf(world.scope, {
        projectItemId: module.systemProjectId,
        name: "Late check",
        rule: { kind: "interval", minutes: 5 },
      });
      const late = {
        heartbeat: await failHeartbeat(world.scope, { id: lateHeartbeat.id, projectItemId: module.systemProjectId }),
        run: await failProjectRun(world.scope, module.systemProjectId),
        finding: await raiseGuidanceDrift(world.scope, module.systemProjectId, { dismiss: false }),
      };
      const raisedWhileOff = [
        late.heartbeat.heartbeatErrorId,
        late.heartbeat.runErrorId,
        late.heartbeat.reply.problem.notificationId,
        late.run.runErrorId,
        late.run.problem.notificationId,
        late.finding.driftId,
        late.finding.problem.notificationId,
      ];

      expect((await unreadIdsOf(world)).filter((id) => raisedWhileOff.includes(id))).toEqual([]);
      const closed = await reportOf(world);
      expect(closed.problems.map(({ id }) => id)).not.toContain(late.run.problem.problemId);
      expect(closed.problems.map(({ id }) => id)).not.toContain(late.finding.problem.problemId);
      expect(closed.problems.map(({ id }) => id)).not.toContain(late.heartbeat.reply.problem.problemId);
      expect(closed.problems).toEqual(before.problems.filter(({ id }) => !idsOf(module).activeProblems.includes(id)));

      await setModules(world, { books: true });
      const open = await reportOf(world);
      expect(open.problems.map(({ id }) => id)).toEqual(
        expect.arrayContaining([
          late.run.problem.problemId,
          late.finding.problem.problemId,
          late.heartbeat.problem.problemId,
          late.heartbeat.reply.problem.problemId,
        ]),
      );
      expect(await unreadIdsOf(world)).toEqual(expect.arrayContaining(raisedWhileOff));
    },
    CASE_TEST_TIMEOUT_MS,
  );

  const resolveBySource = (sourceTable: string, sourceId: string) =>
    inTenant(world, () =>
      withTransaction(runtime, (client) => resolveNotificationsBySource(client, { sourceTable, sourceId })),
    );
  const resolvedNotificationIds = async () =>
    (
      await inTenant(world, () =>
        withTransaction(runtime, (client) =>
          listResolvedNotificationIds(client, world.scope.userId, "2000-01-01T00:00:00.000Z", 500),
        ),
      )
    ).map(({ id }) => id);

  it(
    "keeps a recovery that arrives while the app module is off, and lists the problem as resolved once it is on",
    async () => {
      const module = world.modules.books;
      const lateHeartbeat = await makeHeartbeatOf(world.scope, {
        projectItemId: module.systemProjectId,
        name: "Recovering check",
        rule: { kind: "interval", minutes: 5 },
      });
      const raised = {
        heartbeat: await failHeartbeat(world.scope, { id: lateHeartbeat.id, projectItemId: module.systemProjectId }),
        run: await failProjectRun(world.scope, module.systemProjectId),
      };
      const recovering = [raised.heartbeat.problem, raised.heartbeat.reply.problem, raised.run.problem];
      const problemIds = recovering.map(({ problemId }) => problemId);
      const notificationIds = recovering.map(({ notificationId }) => notificationId);
      const idsOfReport = (rows: ReadonlyArray<{ id: string }>) => rows.map(({ id }) => id);
      expect(idsOfReport((await reportOf(world)).problems)).toEqual(expect.arrayContaining(problemIds));

      await setModules(world, { books: false });
      // The tick of the heartbeat recovers, the reply is answered by a retry, a run of the retry chain succeeds, and
      // the notifications of the three problems are resolved with them.
      await inTenant(world, () =>
        withTransaction(runtime, async (client) => {
          expect(await resolveAgentHeartbeatProblem(client, lateHeartbeat.id)).toBe(true);
          expect(await resolveAgentReplyProblem(client, raised.heartbeat.reply.messageId)).toBe(true);
          expect(await resolveAgentRunProblem(client, raised.run.runId)).toBe(true);
          for (const problemId of problemIds) {
            expect(
              await resolveNotificationsBySource(client, { sourceTable: "semp_problems", sourceId: problemId }),
            ).toHaveLength(1);
          }
        }),
      );

      // Stored as resolved, and not told of: not among the active problems, the recently resolved ones or the resolved
      // notifications.
      const { rows: storedProblems } = await admin.query<{ resolution_kind: string | null }>(
        "SELECT resolution_kind FROM semp_problems WHERE tenant_id = $1 AND id = ANY($2::uuid[])",
        [world.scope.tenantId, problemIds],
      );
      expect(storedProblems.map(({ resolution_kind }) => resolution_kind)).toEqual(problemIds.map(() => "recovered"));
      const { rows: storedNotifications } = await admin.query<{ id: string }>(
        "SELECT id FROM notifications WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND resolved_at IS NOT NULL",
        [world.scope.tenantId, notificationIds],
      );
      expect(sorted(storedNotifications.map(({ id }) => id))).toEqual(sorted(notificationIds));
      const closed = await reportOf(world);
      expect(idsOfReport(closed.problems).filter((id) => problemIds.includes(id))).toEqual([]);
      expect(idsOfReport(closed.resolvedRecent).filter((id) => problemIds.includes(id))).toEqual([]);
      expect((await resolvedNotificationIds()).filter((id) => notificationIds.includes(id))).toEqual([]);

      await setModules(world, { books: true });
      const open = await reportOf(world);
      expect(idsOfReport(open.problems).filter((id) => problemIds.includes(id))).toEqual([]);
      expect(idsOfReport(open.resolvedRecent)).toEqual(expect.arrayContaining(problemIds));
      expect(await resolvedNotificationIds()).toEqual(expect.arrayContaining(notificationIds));
    },
    CASE_TEST_TIMEOUT_MS,
  );

  it(
    "keeps a resolved notification of the system project out of the resolved list while the app module is off",
    async () => {
      const ids = idsOf(world.modules.movies);
      for (const { sourceTable, sourceId } of ids.notificationSources) await resolveBySource(sourceTable, sourceId);
      expect(await resolvedNotificationIds()).toEqual(expect.arrayContaining(ids.notifications));

      await setModules(world, { movies: false });
      expect((await resolvedNotificationIds()).filter((id) => ids.notifications.includes(id))).toEqual([]);

      await setModules(world, { movies: true });
      expect(await resolvedNotificationIds()).toEqual(expect.arrayContaining(ids.notifications));
    },
    CASE_TEST_TIMEOUT_MS,
  );
});
