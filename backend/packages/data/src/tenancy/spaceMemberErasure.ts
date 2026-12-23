import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { getTenantOwnerUserId } from "../auth/usersStore.js";
import { eraseUserFromItems } from "../chokePoint/itemsStore.js";
import { detachUserFromSpaceEventBindings } from "../calendar/calendarBindingStore.js";
import { clearCredentialAccessActor } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { clearDocEditorUser } from "../docs/docsStore.js";
import { deleteUserIdempotentResponses } from "../idempotency/idempotentResponsesStore.js";
import { deleteUserMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { deleteUserProblems } from "../semp/sempProblemsStore.js";
import { deleteUserSyncChanges } from "../sync/syncChangeLog.js";
import { logger } from "./logger.js";
import { listSpacesOfUsers } from "./membershipsStore.js";
import { reassignSpaceInvitations } from "./spaceInvitations.js";
import { detachExportRequester } from "./tenantExportsStore.js";

async function eraseUserContentMarks(
  client: PoolClient,
  userId: string,
): Promise<{ itemAttribution: number; itemMemberValues: number; docEditors: number }> {
  const items = await eraseUserFromItems(client, userId);
  return {
    itemAttribution: items.attribution,
    itemMemberValues: items.memberValues,
    docEditors: await clearDocEditorUser(client, userId),
  };
}

async function affected(client: PoolClient, sql: string, params: readonly unknown[]): Promise<number> {
  const result = await client.query(sql, [...params]);
  return result.rowCount ?? 0;
}

/**
 * Frees every key a user's membership of a space holds, so that the purge of the user's own tenant can delete the
 * membership rows, and keeps the content the user wrote:
 * - rows that exist for the user alone (notifications with their push deliveries, notification and app preferences,
 *   personal property values, problems, stored responses of repeated requests, the user's part of the change log) are
 *   deleted;
 * - the user's attribution of items and pages (`created_by`, `last_edited_by`, `last_edited_by_user`) is cleared and
 *   their id is removed from every `member` value, so the content stays;
 * - rows that name the user as the actor or owner of content (agent runs, agent guidance, space invitations) name the
 *   space's active owner instead, and a decision or resolution by the user (approvals, drift findings) and a credential
 *   access of theirs name nobody; the event bindings of the user stay, ended and without a member;
 * - exports the user requested name the space's active owner and expire, so the expiry sweep deletes them with their
 *   files.
 * `mail_oauth_states` cascades with the membership. The payload of a decided approval request keeps the id of the actor
 * it was made for, and an item recorded as the result of a request, a run's step or a write keeps the ids it had.
 *
 * Runs from the purge, in system scope, one transaction per space in that space's scope. A space that is being deleted
 * is left to its own purge.
 */
export async function detachUsersFromSpaces(pool: Pool, userIds: readonly string[]): Promise<void> {
  for (const [spaceId, memberUserIds] of await listSpacesOfUsers(pool, userIds)) {
    await runInTenant(spaceId, () =>
      withTransaction(pool, async (client) => {
        const { rowCount } = await client.query(
          "SELECT 1 FROM tenants WHERE id = $1 AND status <> 'deleting' FOR NO KEY UPDATE",
          [spaceId],
        );
        if (rowCount === 0) return;
        const ownerUserId = await getTenantOwnerUserId(client);
        if (ownerUserId === null) throw new Error("A space of a purged user has no active owner");
        for (const userId of memberUserIds) {
          const counts = {
            pushDeliveries: await affected(
              client,
              "DELETE FROM push_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE user_id = $1)",
              [userId],
            ),
            notifications: await affected(client, "DELETE FROM notifications WHERE user_id = $1", [userId]),
            notificationPreferences: await affected(client, "DELETE FROM notification_preferences WHERE user_id = $1", [
              userId,
            ]),
            appPreferences: await affected(client, "DELETE FROM app_preferences WHERE user_id = $1", [userId]),
            memberPropertyValues: await deleteUserMemberValues(client, userId),
            problems: await deleteUserProblems(client, userId),
            exports: await detachExportRequester(client, userId, ownerUserId),
            idempotentResponses: await deleteUserIdempotentResponses(client, userId),
            syncChanges: await deleteUserSyncChanges(client, userId),
            credentialAccesses: await clearCredentialAccessActor(client, userId),
            agentRuns: await affected(client, "UPDATE agent_runs SET actor_user_id = $2 WHERE actor_user_id = $1", [
              userId,
              ownerUserId,
            ]),
            agentGuidance: await affected(
              client,
              "UPDATE project_agent_guidance SET owner_user_id = $2 WHERE owner_user_id = $1",
              [userId, ownerUserId],
            ),
            approvals: await affected(client, "UPDATE approval_requests SET decided_by = NULL WHERE decided_by = $1", [
              userId,
            ]),
            driftFindings: await affected(
              client,
              "UPDATE agent_guidance_drift_findings SET resolved_by = NULL WHERE resolved_by = $1",
              [userId],
            ),
            ...(await eraseUserContentMarks(client, userId)),
            invitations: await reassignSpaceInvitations(client, spaceId, userId, ownerUserId),
            eventBindings: await detachUserFromSpaceEventBindings(client, spaceId, userId),
          };
          logger.info({ spaceId, step: "spaceMember", counts }, "tenant_purge_step");
        }
      }),
    );
  }
}
