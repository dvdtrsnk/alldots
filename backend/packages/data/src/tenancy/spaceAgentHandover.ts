import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { reassignAgentRunActor } from "../agentRuns/agentRunsStore.js";
import { getApprovalRequestSourceKind } from "../mcp/approvalRequestsQueue.js";
import { listEveryPendingApprovalRequest, reassignApprovalRequestActor } from "../mcp/approvalRequestsStore.js";
import { approvalNotificationBody } from "../notifications/approvalNotificationBody.js";
import { approvalNotificationLinkHref } from "../notifications/approvalNotificationLink.js";
import { resolveNotificationsBySource } from "../notifications/notificationsStore.js";
import { writeNotification } from "../notifications/notify.js";
import { reassignGuidanceOwner } from "../projectAgentGuidanceStore.js";
import { enqueueBadgeRefresh } from "../push/badgeRefreshEnqueue.js";
import { reassignAgentProblems } from "../semp/sempProblemsStore.js";

/**
 * Moves what the previous owner of the space holds for its agents to the new owner: the runs with the requests they
 * wait on, the instructions, the active agent problems and the notifications of pending approvals. Runs in the space's
 * scope, in the transaction that changed the two roles.
 */
export async function handOverSpaceAgents(
  client: PoolClient,
  input: { fromUserId: string; toUserId: string },
): Promise<void> {
  // Requests before runs, the order in which the replay of an approved operation locks them.
  await reassignApprovalRequestActor(client, input);
  await reassignAgentRunActor(client, input);
  await reassignGuidanceOwner(client, input);
  // After the runs: a failing run holds its row while it names the owner of its problem.
  await reassignAgentProblems(client, input);
  // A new transition per transfer, so a user who owned the space before is notified again.
  const transferId = randomUUID();
  for (const request of await listEveryPendingApprovalRequest(client)) {
    await resolveNotificationsBySource(client, { sourceTable: "approval_requests", sourceId: request.id });
    await writeNotification(client, {
      userId: input.toUserId,
      kind: "approval_pending",
      ...approvalNotificationBody(request),
      linkHref: approvalNotificationLinkHref(
        await getApprovalRequestSourceKind(client, request.agentRunId),
        request.id,
      ),
      sourceTable: "approval_requests",
      sourceId: request.id,
      transitionInstance: `${request.id}:${transferId}`,
    });
  }
  await enqueueBadgeRefresh(client, input.fromUserId);
  await enqueueBadgeRefresh(client, input.toUserId);
}
