import type { PoolClient } from "pg";
import type { SempRecordedChange } from "@alldots/shared";
import { getAgentRun } from "../agentRuns/agentRunsStore.js";
import { insertApprovalOutcomeSystemMessage } from "../semp/sempMessagesStore.js";
import type { ApprovalRequest } from "./approvalRequestsStore.js";

export async function postApprovalOutcomeMessage(
  client: PoolClient,
  request: ApprovalRequest,
  outcome: "executed" | "rejected" | "conflict",
  /** What the executed operation wrote, shown on the message with its revert. */
  written?: { changes: SempRecordedChange[]; spaceId: string | null },
): Promise<void> {
  const run = await getAgentRun(client, request.agentRunId);
  if (!run?.threadId) return;
  await insertApprovalOutcomeSystemMessage(
    client,
    run.threadId,
    request.id,
    `approval.outcome.${outcome}`,
    request.description?.params ?? {},
    (written?.changes ?? []).map((change) =>
      written?.spaceId == null ? change : { ...change, spaceId: written.spaceId },
    ),
  );
}
