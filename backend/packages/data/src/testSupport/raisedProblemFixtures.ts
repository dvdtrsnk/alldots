import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createAgentRun, finishAgentRunWithErrorNotification } from "../agentRuns/agentRunsStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { withTransaction } from "../db/pool.js";
import { agentGuidanceDriftFindingsStore } from "../guidanceDrift/agentGuidanceDriftFindingsStore.js";
import { resolveGuidanceDriftFinding } from "../guidanceDrift/resolveGuidanceDriftFinding.js";
import { writeNotification } from "../notifications/notify.js";
import { projectAgentGuidanceStore } from "../projectAgentGuidanceStore.js";
import { CORE_AGENT_RUN_ACTION_ID, coreAgentRunAction, createActionRegistry } from "../scheduler/actions.js";
import { createHeartbeatFireAgentTask } from "../scheduler/sweep.js";
import { agentHeartbeatProblemKey, agentRunProblemKey } from "../semp/agentProblemKeys.js";
import { createGuidanceProblemWriter } from "../semp/guidanceProblemWriter.js";
import { guidanceProblemKey } from "../semp/sourceProblemKeys.js";
import { behaviorDriftContradiction } from "./appModuleLeakGuidance.js";

// The raise points that tell the person of a failure at a project: a heartbeat whose fire failed, a run that failed, and
// a guidance drift finding, active or dismissed. Each is written through the code that raises it in production, so a
// test can switch an app module off and ask what the person is still told of its system project.

/** The tenant a fixture writes in; the admin pool only reads back the ids that the production writes made. */
export interface RaisedScope {
  tenantId: string;
  userId: string;
  adminPool: Pool;
  pool: Pool;
}

/** A Semp problem and the `semp_problem` notification that announced it. */
export interface RaisedProblem {
  problemId: string;
  notificationId: string;
}

/** A heartbeat whose final fire failed: its tick thread, the failed run, and what each of them raised. */
export interface RaisedAtHeartbeat {
  heartbeatId: string;
  threadId: string;
  /** The `heartbeat_error` notification of the failed fire. */
  heartbeatErrorId: string;
  runId: string;
  /** The `agent_run_error` notification of the failed run. */
  runErrorId: string;
  problem: RaisedProblem;
}

/** A failed run of a project that no heartbeat started. */
export interface RaisedAtRun {
  runId: string;
  /** The `agent_run_error` notification of the failed run. */
  runErrorId: string;
  problem: RaisedProblem;
}

/** A guidance drift finding with the notification and problem raised for it. */
export interface RaisedAtFinding {
  findingId: string;
  /** The `agent_guidance_drift` notification. */
  driftId: string;
  problem: RaisedProblem;
  /** The `agent_guidance_drift_resolved` notification of a dismissed finding; `null` while it is active. */
  resolutionId: string | null;
}

export interface RaisedAtProject {
  heartbeat: RaisedAtHeartbeat;
  run: RaisedAtRun;
  finding: RaisedAtFinding;
  /** A finding the person dismissed: its problem is resolved and its notifications stay. */
  dismissed: RaisedAtFinding;
}

const INJECTED_FAILURE = "The agent run failed on purpose";

function inTenantOf<T>(scope: RaisedScope, fn: () => Promise<T>): Promise<T> {
  return runInTenant(scope.tenantId, fn);
}

function onlyRow<T>(rows: readonly T[], what: string): T {
  const [row] = rows;
  if (row === undefined || rows.length !== 1) throw new Error(`Expected one ${what}, found ${rows.length}`);
  return row;
}

async function notificationIdOf(
  scope: RaisedScope,
  notification: { kind: string; sourceTable: string; sourceId: string },
): Promise<string> {
  const { rows } = await scope.adminPool.query<{ id: string }>(
    `SELECT id FROM notifications
      WHERE tenant_id = $1 AND kind = $2 AND source_table = $3 AND source_id = $4`,
    [scope.tenantId, notification.kind, notification.sourceTable, notification.sourceId],
  );
  return onlyRow(rows, `${notification.kind} notification of ${notification.sourceId}`).id;
}

/** The latest problem of `dedupeKey`, resolved or not, and the notification that announced it. */
async function problemOf(scope: RaisedScope, dedupeKey: string): Promise<RaisedProblem> {
  const { rows } = await scope.adminPool.query<{ id: string }>(
    `SELECT id FROM semp_problems WHERE tenant_id = $1 AND dedupe_key = $2 ORDER BY first_seen_at DESC, id DESC LIMIT 1`,
    [scope.tenantId, dedupeKey],
  );
  const problemId = onlyRow(rows, `problem of ${dedupeKey}`).id;
  const notificationId = await notificationIdOf(scope, {
    kind: "semp_problem",
    sourceTable: "semp_problems",
    sourceId: problemId,
  });
  return { problemId, notificationId };
}

/**
 * Names a project that `createTestProjectItem` made, which has no name: the notification of a resolved drift finding
 * names its project and is not written for an unnamed one.
 */
export async function nameTestProject(scope: RaisedScope, projectItemId: string, name: string): Promise<void> {
  const { rows } = await scope.adminPool.query<{ database_id: string }>(
    "SELECT database_id FROM items WHERE tenant_id = $1 AND id = $2",
    [scope.tenantId, projectItemId],
  );
  const { database_id: databaseId } = onlyRow(rows, `project ${projectItemId}`);
  await inTenantOf(scope, () =>
    createChokePoint(scope.pool).updateItem({ databaseId, itemId: projectItemId, propertiesPatch: { name } }),
  );
}

/**
 * Fails the final attempt of the heartbeat's fire, as the sweep's fire job does when the agent run it starts fails: the
 * run, its tick thread, the `agent_run_error` and `heartbeat_error` notifications and the heartbeat's problem. The
 * heartbeat's action is `core.agentRun`. Runs whether or not the heartbeat's app module is on, as a job queued before
 * the switch does.
 */
export async function failHeartbeat(
  scope: RaisedScope,
  heartbeat: { id: string; projectItemId: string },
): Promise<RaisedAtHeartbeat> {
  const registry = createActionRegistry();
  registry.set(
    CORE_AGENT_RUN_ACTION_ID,
    coreAgentRunAction(scope.pool, async () => {
      throw new Error(INJECTED_FAILURE);
    }),
  );
  const fire = createHeartbeatFireAgentTask(scope.pool, registry);
  const helpers = { job: { id: randomUUID(), attempts: 1, max_attempts: 1 } } as Parameters<typeof fire>[1];
  const failure = await inTenantOf(scope, async () => {
    await fire({ heartbeatId: heartbeat.id, itemId: heartbeat.projectItemId }, helpers);
  }).then(
    () => null,
    (error: unknown) => error,
  );
  if (!(failure instanceof Error) || failure.message !== INJECTED_FAILURE) {
    throw new Error("The fire of the heartbeat did not fail as injected", { cause: failure });
  }
  const { rows: runs } = await scope.adminPool.query<{ id: string }>(
    "SELECT id FROM agent_runs WHERE tenant_id = $1 AND heartbeat_id = $2 ORDER BY started_at DESC, id DESC LIMIT 1",
    [scope.tenantId, heartbeat.id],
  );
  const runId = onlyRow(runs, `run of heartbeat ${heartbeat.id}`).id;
  const { rows: threads } = await scope.adminPool.query<{ id: string }>(
    "SELECT id FROM semp_threads WHERE tenant_id = $1 AND kind = 'tick' AND heartbeat_id = $2",
    [scope.tenantId, heartbeat.id],
  );
  return {
    heartbeatId: heartbeat.id,
    threadId: onlyRow(threads, `tick thread of heartbeat ${heartbeat.id}`).id,
    heartbeatErrorId: await notificationIdOf(scope, {
      kind: "heartbeat_error",
      sourceTable: "project_heartbeats",
      sourceId: heartbeat.id,
    }),
    runId,
    runErrorId: await notificationIdOf(scope, { kind: "agent_run_error", sourceTable: "agent_runs", sourceId: runId }),
    problem: await problemOf(scope, agentHeartbeatProblemKey(heartbeat.id)),
  };
}

/** A run of the project that a supervisor started, closed as failed: the `agent_run_error` and the run's problem. */
export async function failProjectRun(scope: RaisedScope, projectItemId: string): Promise<RaisedAtRun> {
  const run = await inTenantOf(scope, () =>
    createAgentRun(scope.pool, { projectItemId, triggeredBy: "supervisor", task: "Look around" }),
  );
  const closed = await inTenantOf(scope, () => finishAgentRunWithErrorNotification(scope.pool, run.id, "internal"));
  if (!closed) throw new Error(`The run ${run.id} was not closed as failed`);
  return {
    runId: run.id,
    runErrorId: await notificationIdOf(scope, { kind: "agent_run_error", sourceTable: "agent_runs", sourceId: run.id }),
    problem: await problemOf(scope, agentRunProblemKey(run.id)),
  };
}

/**
 * A drift finding for the project with the notification and the problem that the drift check raises for a finding that
 * became active. With `dismiss` the person dismisses it afterwards, as `POST /api/agent-guidance-drift/:id/resolve`
 * does, which resolves the problem and writes the `agent_guidance_drift_resolved` notification. The project needs
 * guidance owned by `scope.userId`, and its app module must be on for the dismissal.
 */
export async function raiseGuidanceDrift(
  scope: RaisedScope,
  projectItemId: string,
  options: { dismiss: boolean },
): Promise<RaisedAtFinding> {
  const fingerprint = randomUUID();
  const seenAt = new Date();
  const claim = `Raised drift ${fingerprint.slice(0, 8)}`;
  const { userId } = scope;
  const finding = await inTenantOf(scope, () =>
    withTransaction(scope.pool, async (client) => {
      const { finding: stored } = await agentGuidanceDriftFindingsStore.upsertActive(client, {
        projectItemId,
        fingerprint,
        payload: behaviorDriftContradiction(claim),
        seenAt,
      });
      const occurrenceKey = `${fingerprint}:${seenAt.toISOString()}`;
      await writeNotification(client, {
        userId,
        kind: "agent_guidance_drift",
        linkHref: `/projects/${projectItemId}/agent-guidance`,
        sourceTable: "agent_guidance_drift_findings",
        sourceId: stored.id,
        transitionInstance: occurrenceKey,
        payload: { projectItemId, fingerprint, kind: "behavior", claim, severity: "warning" },
      });
      await createGuidanceProblemWriter().raise(client, {
        userId,
        projectItemId,
        fingerprint,
        findingId: stored.id,
        occurrenceKey,
      });
      return stored;
    }),
  );
  if (options.dismiss) {
    await inTenantOf(scope, () =>
      withTransaction(scope.pool, async (client) => {
        const guidance = await projectAgentGuidanceStore.load(client, projectItemId);
        if (guidance === null) throw new Error(`The project ${projectItemId} has no guidance to dismiss a finding of`);
        await resolveGuidanceDriftFinding(client, {
          findingId: finding.id,
          actorUserId: userId,
          choice: "dismiss",
          expectedGuidanceUpdatedAt: guidance.updatedAt,
        });
      }),
    );
  }
  const source = { sourceTable: "agent_guidance_drift_findings", sourceId: finding.id };
  return {
    findingId: finding.id,
    driftId: await notificationIdOf(scope, { kind: "agent_guidance_drift", ...source }),
    problem: await problemOf(scope, guidanceProblemKey(projectItemId, fingerprint)),
    resolutionId: options.dismiss
      ? await notificationIdOf(scope, { kind: "agent_guidance_drift_resolved", ...source })
      : null,
  };
}

/**
 * Every raise point at one project: the failed fire of its heartbeat, a failed run of its own, an active drift finding
 * and a dismissed one. The heartbeat is the project's, its action is `core.agentRun`, and the project needs guidance
 * owned by `scope.userId`.
 */
export async function raiseAtProject(
  scope: RaisedScope,
  project: { id: string; heartbeatId: string },
): Promise<RaisedAtProject> {
  return {
    heartbeat: await failHeartbeat(scope, { id: project.heartbeatId, projectItemId: project.id }),
    run: await failProjectRun(scope, project.id),
    finding: await raiseGuidanceDrift(scope, project.id, { dismiss: false }),
    dismissed: await raiseGuidanceDrift(scope, project.id, { dismiss: true }),
  };
}

/** The ids of what was raised at a project and at heartbeats that fail elsewhere, as the lists a reader shows. */
export function raisedIdsOf(raised: { project: RaisedAtProject; heartbeats?: readonly RaisedAtHeartbeat[] }): {
  /** The active problems: the failing heartbeats', the run's and the active finding's. */
  activeProblems: string[];
  /** The problem of the dismissed finding. */
  resolvedProblems: string[];
  /** Every notification written, including the ones announcing a problem. */
  notifications: string[];
  /** The notifications that announce a problem, the only ones of these that are pushed. */
  problemNotifications: string[];
  /** The runs, threads and heartbeats that no reader may name. */
  sources: string[];
} {
  const { project, heartbeats = [] } = raised;
  const failing = [project.heartbeat, ...heartbeats];
  const problems = [...failing.map((heartbeat) => heartbeat.problem), project.run.problem, project.finding.problem];
  return {
    activeProblems: problems.map(({ problemId }) => problemId),
    resolvedProblems: [project.dismissed.problem.problemId],
    notifications: [
      ...failing.flatMap((heartbeat) => [heartbeat.heartbeatErrorId, heartbeat.runErrorId]),
      project.run.runErrorId,
      project.finding.driftId,
      project.dismissed.driftId,
      ...(project.dismissed.resolutionId === null ? [] : [project.dismissed.resolutionId]),
      ...problems.map(({ notificationId }) => notificationId),
      project.dismissed.problem.notificationId,
    ],
    problemNotifications: [...problems, project.dismissed.problem].map(({ notificationId }) => notificationId),
    sources: [
      ...failing.flatMap((heartbeat) => [heartbeat.threadId, heartbeat.runId]),
      project.run.runId,
      project.finding.findingId,
    ],
  };
}
