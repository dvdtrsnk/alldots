// The task `sempSpaceHandoffReport`, which the end of a run that a Semp chat handed to a space queues there. It reads
// the outcome in the space and tells the chat in the personal tenant of the run's actor, one transaction each.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import { getAgentRunsOfHandoffs, type AgentRunRow } from "../agentRuns/agentRunsStore.js";
import { withTransaction } from "../db/pool.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { getSpaceProfile } from "../tenancy/spaceProfilesStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { insertHandoffOutcomeSystemMessage, type HandoffOutcomeParams } from "./sempMessagesStore.js";
import { closeSpaceHandoff, lockThreadOfOpenSpaceHandoff } from "./sempSpaceHandoffsStore.js";

const payloadSchema = z.strictObject({ handoffId: z.uuid() });

const REPORTED_RESULT_MAX_LENGTH = 2000;

/** Cut by code points, so a surrogate pair is never split. */
function reportedResult(result: string | null): string {
  return Array.from(result ?? "")
    .slice(0, REPORTED_RESULT_MAX_LENGTH)
    .join("");
}

interface FinishedHandoff {
  run: AgentRunRow;
  params: HandoffOutcomeParams;
}

/** `null` while the space holds no ended run of the hand-off. */
async function readFinishedHandoff(
  client: PoolClient,
  spaceId: string,
  handoffId: string,
): Promise<FinishedHandoff | null> {
  const run = (await getAgentRunsOfHandoffs(client, [handoffId])).get(handoffId);
  if (!run || run.status === "running" || run.projectItemId === null) return null;
  const project = await findProjectVisibleToPerson(client, run.projectItemId);
  return {
    run,
    params: {
      spaceId,
      spaceName: (await getSpaceProfile(client))?.name ?? null,
      projectItemId: run.projectItemId,
      projectName: typeof project?.properties.name === "string" ? project.properties.name : null,
      agentRunId: run.id,
      ...(run.status === "done"
        ? { result: reportedResult(run.result) }
        : { errorCode: run.errorCode ?? ("internal" as const) }),
    },
  };
}

/**
 * Runs in the space's scope. Whom to tell comes from the run's row, never from the payload. A personal tenant that does
 * not hold the hand-off, because its thread was deleted or the space has another owner since, is told nothing, and a
 * hand-off that is closed already gets no second message.
 */
export async function handleSempSpaceHandoffReportTask(pool: Pool, payload: unknown): Promise<void> {
  const { handoffId } = payloadSchema.parse(payload);
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") throw new Error("A space hand-off report requires a tenant scope");
  const spaceId = scope.tenantId;
  const finished = await withTransaction(pool, (client) => readFinishedHandoff(client, spaceId, handoffId));
  if (finished === null) return;
  const { run, params } = finished;
  const state = run.status === "done" ? "done" : "error";
  await inPersonalTenantOf(pool, run.actorUserId, async (client) => {
    const threadId = await lockThreadOfOpenSpaceHandoff(client, handoffId, spaceId);
    if (threadId === null || !(await closeSpaceHandoff(client, { handoffId, agentRunId: run.id, state }))) return;
    await insertHandoffOutcomeSystemMessage(client, threadId, state, params);
  });
}
