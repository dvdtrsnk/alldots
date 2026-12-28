import type { Pool } from "pg";
import {
  setInvalidationHook,
  setInvalidationPublisher,
  setDocUpdateHook,
  setAgentRunEventHook,
  setAgentRunDeltaHook,
  setNotificationCreatedHook,
  setNotificationReadStateHook,
  setSessionRevokedHook,
  setSempThreadInvalidationHook,
  setInboxCardsInvalidationHook,
  toRecipients,
} from "@alldots/data";
import { publishAgentRunDelta, publishRealtimeMessage, type RealtimeMessage } from "./pgNotifyPublisher.js";
import { currentTenantScope, runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { logger } from "./logger.js";

/**
 * Runs `publish` in the tenant of the caller's scope, without the member of that scope. A publish follows the commit it
 * announces: a member who was removed or left in between no longer passes the membership check every database access of
 * their scope makes, and their last write would be neither announced nor logged. Outside a tenant scope `publish` runs
 * as it is.
 */
function publishWithoutMember(publish: () => Promise<void>): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant") return publish();
  return runDetachedAsSystem("realtime-publish", () => runInTenant(scope.tenantId, publish));
}

/**
 * Wires the data layer's in-process invalidation hooks to Postgres NOTIFY. Call once at startup in the process that
 * owns the write path.
 */
export function wireRealtimeHooks(pool: Pool): void {
  const publishMessage = (message: RealtimeMessage): Promise<void> =>
    publishWithoutMember(() => publishRealtimeMessage(pool, message));
  const agentRunPublishTails = new Map<string, { promise: Promise<void> }>();

  function enqueueAgentRunEvent(event: { agentRunId: string; eventId: string }): void {
    const entry = { promise: Promise.resolve() };
    const preceding = agentRunPublishTails.get(event.agentRunId)?.promise ?? Promise.resolve();
    entry.promise = preceding
      .then(() => publishMessage({ type: "agent_run_event", ...event }))
      .catch((err: unknown) => {
        logger.error({ err }, "Failed to publish agent_run_event realtime message");
      })
      .then(() => {
        if (agentRunPublishTails.get(event.agentRunId) === entry) agentRunPublishTails.delete(event.agentRunId);
      });
    agentRunPublishTails.set(event.agentRunId, entry);
  }

  setInvalidationHook((event) => {
    // Best-effort fan-out: a failed NOTIFY must not fail (or roll back) the write that triggered it.
    publishMessage({ type: "invalidation", ...toRecipients(event) }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish invalidation realtime message");
    });
  });
  // Awaited counterpart for a caller that acts on the outcome (the AI gateway's window ledger); it gets the failure and
  // logs it itself.
  setInvalidationPublisher((event) => publishMessage({ type: "invalidation", ...toRecipients(event) }));
  setDocUpdateHook((event) => {
    publishMessage({ type: "doc_update", ...event }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish doc_update realtime message");
    });
  });
  setNotificationCreatedHook((event) => {
    publishMessage({ type: "notification_created", ...event }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish notification_created realtime message");
    });
  });
  setNotificationReadStateHook((event) => {
    publishMessage({ type: "notification_read_state", ...event }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish notification_read_state realtime message");
    });
  });
  setSessionRevokedHook((event) => {
    publishMessage({ type: "session_revoked", ...event }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish session_revoked realtime message");
    });
  });
  setSempThreadInvalidationHook((event) => {
    const message = { type: "invalidation", scope: "sempThread", threadId: event.threadId } as const;
    runInTenant(event.tenantId, () => publishMessage(message)).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish sempThread invalidation realtime message");
    });
  });
  setInboxCardsInvalidationHook((event) => {
    publishMessage({ type: "invalidation", scope: "inboxCards", ...event }).catch((err: unknown) => {
      logger.error({ err }, "Failed to publish inboxCards invalidation realtime message");
    });
  });
  setAgentRunEventHook(enqueueAgentRunEvent);
  setAgentRunDeltaHook(async (event) => {
    // A typing update is best effort: its loss must not fail the write it announces.
    try {
      await publishWithoutMember(() => publishAgentRunDelta(pool, event.agentRunId, event.delta));
    } catch (err) {
      logger.error({ err, agentRunId: event.agentRunId }, "Failed to publish agent_run_delta realtime message");
    }
  });
}
