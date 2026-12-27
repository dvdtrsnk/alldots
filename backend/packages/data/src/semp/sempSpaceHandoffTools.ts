// The tools with which a Semp chat hands a task to the agent of a project in a space its person owns, and reads what
// became of it. The record is in the person's personal tenant and the run in the space, so a start is three
// transactions in a row: record, run, the run's id on the record.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { AGENT_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { errorName, runDetachedAsSystem, runInSpace } from "@alldots/shared";
import {
  createAgentRun,
  getAgentRunsOfHandoffs,
  type AgentRunErrorCode,
  type AgentRunRow,
} from "../agentRuns/agentRunsStore.js";
import { listAppModuleSatelliteIds } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getAllItemsInDatabase, lockItemTrashEpoch } from "../chokePoint/itemsStore.js";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { ForbiddenError, NotFoundError } from "../errors.js";
import { CORE_AGENT_RUN_ACTION_ID, resolveAgentRunLane } from "../scheduler/actions.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getActiveSpaceMembership, listActiveSpaceMemberships } from "../tenancy/membershipsStore.js";
import { getSpaceProfile } from "../tenancy/spaceProfilesStore.js";
import type { ItemRow } from "../types.js";
import { logger } from "./logger.js";
import {
  deleteStartingSpaceHandoff,
  findSpaceHandoffCaller,
  getSpaceHandoffOfThread,
  insertSpaceHandoff,
  listSpaceHandoffsOfThread,
  markSpaceHandoffRunning,
  type SpaceHandoffRow,
  type SpaceHandoffState,
} from "./sempSpaceHandoffsStore.js";

const SPACE_HANDOFF_TASK_MAX_LENGTH = 4000;

const SPACE_HANDOFF_LIST_LIMIT = 10;

export const spaceProjectListArgsSchema = z.object({}).strict();

export const spaceAgentRunStartArgsSchema = z
  .object({
    spaceId: z.string().uuid(),
    projectItemId: z.string().uuid(),
    task: z
      .string()
      .trim()
      .min(1)
      .max(SPACE_HANDOFF_TASK_MAX_LENGTH)
      .describe(
        "What the project's agent is to do, complete in itself. The members of the shared project can read it.",
      ),
  })
  .strict();
type SpaceAgentRunStartArgs = z.infer<typeof spaceAgentRunStartArgsSchema>;

export const spaceAgentRunGetArgsSchema = z.object({ handoffId: z.string().uuid().optional() }).strict();

export interface SpaceHandoffToolResult {
  error: boolean;
  result: string;
}

export type SpaceHandoffTool = (currentRunId: string, args: unknown) => Promise<SpaceHandoffToolResult>;

const NOT_A_CHAT: SpaceHandoffToolResult = {
  error: true,
  result: "Shared projects are reached only from a Semp chat",
};

/** One text for a space that is unknown or not the person's own and for a project that is unknown or trashed. */
const PROJECT_REFUSED: SpaceHandoffToolResult = {
  error: true,
  result: "Project not found among the shared projects the user owns",
};

function invalidArguments(error: z.ZodError): SpaceHandoffToolResult {
  return { error: true, result: `Invalid arguments: ${error.message}` };
}

/**
 * `work` in a transaction of the space, during which the person stays its active owner. `null` when they are not, as for
 * a tenant that is no active space.
 */
async function inOwnedSpace<T>(
  pool: Pool,
  spaceId: string,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  try {
    return await runDetachedAsSystem("semp-space-handoff", () =>
      runInSpace(spaceId, { userId, role: "owner", ownerOnly: true }, () =>
        withTransaction(pool, async (client) =>
          (await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" })) === null ? null : work(client),
        ),
      ),
    );
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) return null;
    throw error;
  }
}

function projectNameOf(project: ItemRow | null): string | null {
  return typeof project?.properties.name === "string" ? project.properties.name : null;
}

async function listOpenProjects(client: PoolClient): Promise<{ id: string; name: string | null }[]> {
  const database = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  if (!database) throw new Error("The space has no projects database");
  const live = (await getAllItemsInDatabase(client, database.id)).filter((project) => project.deletedAt === null);
  const hidden = await listAppModuleSatelliteIds(
    client,
    live.map((project) => project.id),
  );
  return live
    .filter((project) => !hidden.has(project.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((project) => ({ id: project.id, name: projectNameOf(project) }));
}

/** `space.project.list`: the live projects of every active space the person owns. */
export function createSpaceProjectListTool(pool: Pool): SpaceHandoffTool {
  return async function spaceProjectList(currentRunId, rawArgs) {
    const parsed = spaceProjectListArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return invalidArguments(parsed.error);
    const caller = await findSpaceHandoffCaller(pool, currentRunId);
    if (!caller) return NOT_A_CHAT;

    const memberships = await runDetachedAsSystem("semp-space-handoff", () =>
      listActiveSpaceMemberships(pool, caller.userId),
    );
    const spaces = [];
    for (const { tenantId: spaceId, role } of memberships) {
      if (role !== "owner") continue;
      const space = await inOwnedSpace(pool, spaceId, caller.userId, async (client) => ({
        id: spaceId,
        name: (await getSpaceProfile(client))?.name ?? null,
        projects: await listOpenProjects(client),
      }));
      if (space !== null) spaces.push(space);
    }
    return { error: false, result: JSON.stringify({ spaces }) };
  };
}

/** The run's id, `null` when the person may not start one in this project. */
function startRunInSpace(
  pool: Pool,
  userId: string,
  handoffId: string,
  { spaceId, projectItemId, task }: SpaceAgentRunStartArgs,
): Promise<string | null> {
  // An ownership transfer locks the memberships of the old and the new owner in user id order, while this transaction
  // holds the owner's before the others, so the two can deadlock.
  return retryingTransientConflicts(() =>
    inOwnedSpace(pool, spaceId, userId, async (client) => {
      const project = await findProjectVisibleToPerson(client, projectItemId);
      if (!project || (await lockItemTrashEpoch(client, project.databaseId, project.id)) !== null) return null;
      const run = await createAgentRun(client, {
        projectItemId: project.id,
        triggeredBy: "user",
        unit: "invocation",
        threadId: null,
        task,
        userId,
        handoffId,
      });
      await enqueueJob(
        client,
        AGENT_TASK_NAMES.AGENT_RUN,
        { agentRunId: run.id },
        { maxAttempts: 1, queueName: resolveAgentRunLane(CORE_AGENT_RUN_ACTION_ID) },
      );
      return run.id;
    }),
  );
}

/**
 * After a start that threw: a lost connection can hide a commit, so the run of the hand-off is returned when the space
 * holds one. Without one the record is removed, and so it is when the person no longer owns the space, because a run
 * there would be reported to its new owner. The record stays when the space could not be read, since a run may exist and
 * report to it. The start's own error is the one to report, so a failure here is logged.
 */
async function recoverStart(pool: Pool, userId: string, handoffId: string, spaceId: string): Promise<string | null> {
  try {
    const runs = await inOwnedSpace(pool, spaceId, userId, (client) => getAgentRunsOfHandoffs(client, [handoffId]));
    const run = runs?.get(handoffId);
    if (run) return run.id;
    await withTransaction(pool, (client) => deleteStartingSpaceHandoff(client, handoffId));
  } catch (error) {
    logger.error({ handoffId, errorName: errorName(error) }, "Could not settle a space hand-off whose start failed");
  }
  return null;
}

/**
 * `space.agentRun.start`: one run in a project of a space the person owns. The hand-off is recorded before the run, so
 * a run that ends at once finds it.
 */
export function createSpaceAgentRunStartTool(pool: Pool): SpaceHandoffTool {
  return async function spaceAgentRunStart(currentRunId, rawArgs) {
    const parsed = spaceAgentRunStartArgsSchema.safeParse(rawArgs);
    if (!parsed.success) return invalidArguments(parsed.error);
    const { spaceId, projectItemId } = parsed.data;
    const recorded = await withTransaction(pool, async (client) => {
      const caller = await findSpaceHandoffCaller(client, currentRunId);
      if (!caller) return null;
      const { threadId, userId } = caller;
      return {
        userId,
        handoffId: await insertSpaceHandoff(client, { threadId, spaceTenantId: spaceId, projectItemId }),
      };
    });
    if (!recorded) return NOT_A_CHAT;
    const { userId, handoffId } = recorded;

    let agentRunId: string | null;
    try {
      agentRunId = await startRunInSpace(pool, userId, handoffId, parsed.data);
    } catch (error) {
      agentRunId = await recoverStart(pool, userId, handoffId, spaceId);
      if (agentRunId === null) throw error;
    }
    if (agentRunId === null) {
      await withTransaction(pool, (client) => deleteStartingSpaceHandoff(client, handoffId));
      return PROJECT_REFUSED;
    }

    const runId = agentRunId;
    try {
      await withTransaction(pool, (client) => markSpaceHandoffRunning(client, handoffId, runId));
    } catch (error) {
      // The run is queued and its report stores the id too. An error here would make Semp start the task again.
      logger.error(
        { handoffId, agentRunId: runId, errorName: errorName(error) },
        "Could not store the run of a space hand-off",
      );
    }
    return { error: false, result: JSON.stringify({ handoffId }) };
  };
}

interface SpaceHandoffEntry {
  handoffId: string;
  spaceId: string;
  projectItemId: string;
  /** `null` when the project has no name or is not visible in the space. */
  projectName: string | null;
  state: SpaceHandoffState;
  createdAt: string;
  finishedAt: string | null;
  result?: string | null;
  errorCode?: AgentRunErrorCode | null;
}

function entryOf(
  handoff: SpaceHandoffRow,
  run: AgentRunRow | undefined,
  projectName: string | null,
): SpaceHandoffEntry {
  return {
    handoffId: handoff.id,
    spaceId: handoff.spaceTenantId,
    projectItemId: handoff.projectItemId,
    projectName,
    state: run?.status ?? handoff.state,
    createdAt: handoff.createdAt,
    finishedAt: run?.finishedAt ?? handoff.finishedAt,
    ...(run?.status === "done" ? { result: run.result } : {}),
    ...(run?.status === "error" ? { errorCode: run.errorCode } : {}),
  };
}

/** The hand-offs as their spaces hold them, in the given order, without those of a space the person no longer owns. */
async function readInTheirSpaces(
  pool: Pool,
  userId: string,
  handoffs: SpaceHandoffRow[],
): Promise<SpaceHandoffEntry[]> {
  const entries = new Map<string, SpaceHandoffEntry>();
  for (const spaceId of new Set(handoffs.map((handoff) => handoff.spaceTenantId))) {
    const ofSpace = handoffs.filter((handoff) => handoff.spaceTenantId === spaceId);
    await inOwnedSpace(pool, spaceId, userId, async (client) => {
      const runs = await getAgentRunsOfHandoffs(
        client,
        ofSpace.map((handoff) => handoff.id),
      );
      for (const handoff of ofSpace) {
        const project = await findProjectVisibleToPerson(client, handoff.projectItemId);
        entries.set(handoff.id, entryOf(handoff, runs.get(handoff.id), projectNameOf(project)));
      }
    });
  }
  return handoffs.flatMap((handoff) => entries.get(handoff.id) ?? []);
}

/** `space.agentRun.get`: one hand-off of the calling chat, or its latest ones, newest first. */
export function createSpaceAgentRunGetTool(pool: Pool): SpaceHandoffTool {
  return async function spaceAgentRunGet(currentRunId, rawArgs) {
    const parsed = spaceAgentRunGetArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return invalidArguments(parsed.error);
    const caller = await findSpaceHandoffCaller(pool, currentRunId);
    if (!caller) return NOT_A_CHAT;

    const { handoffId } = parsed.data;
    if (handoffId === undefined) {
      const latest = await listSpaceHandoffsOfThread(pool, caller.threadId, SPACE_HANDOFF_LIST_LIMIT);
      return {
        error: false,
        result: JSON.stringify({ handoffs: await readInTheirSpaces(pool, caller.userId, latest) }),
      };
    }
    const handoff = await getSpaceHandoffOfThread(pool, caller.threadId, handoffId);
    const [entry] = handoff ? await readInTheirSpaces(pool, caller.userId, [handoff]) : [];
    return entry
      ? { error: false, result: JSON.stringify(entry) }
      : { error: true, result: `Hand-off ${handoffId} not found in this chat` };
  };
}
