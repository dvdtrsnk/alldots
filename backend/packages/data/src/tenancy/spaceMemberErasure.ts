import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { getTenantOwnerUserId } from "../auth/usersStore.js";
import { eraseUserFromItems } from "../chokePoint/itemsStore.js";
import { detachUserFromSpaceEventBindings, endMemberSpaceEventBindings } from "../calendar/calendarBindingStore.js";
import { clearMailInviter } from "../calendar/eventCalendarFactsStore.js";
import { deleteSyncRecordsOfUser } from "../calendar/sync/boundEventSyncRecordStore.js";
import { clearCredentialAccessActor } from "../credentials/externalCredentialsStore.js";
import { withTransaction } from "../db/pool.js";
import { clearDocEditorUser } from "../docs/docsStore.js";
import { deleteUserIdempotentResponses } from "../idempotency/idempotentResponsesStore.js";
import { deleteUserMemberValues } from "../personalValues/memberPropertyValuesStore.js";
import { deleteUserProblems } from "../semp/sempProblemsStore.js";
import { eraseSharedMailOfUsers } from "../mail/sharedMail/eraseSharedMail.js";
import { deleteUserSyncChanges } from "../sync/syncChangeLog.js";
import { deleteMemberTaskHabits } from "../tasks/taskHabitStore.js";
import { logger } from "./logger.js";
import { eraseHealthOfDeletedAccount } from "../projectTransfer/sharedHealthRecords/lifecycle.js";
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
 * Deletes the notifications of other members whose title names the user as the one who assigned a task. The lock keeps
 * a push job of a recipient from adding a delivery between the two deletes.
 */
async function deleteAssignedNotifications(
  client: PoolClient,
  userId: string,
): Promise<{ assignedPushDeliveries: number; assignedNotifications: number }> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM notifications WHERE kind = 'task_assigned' AND payload ->> 'assignerUserId' = $1 ORDER BY id FOR UPDATE",
    [userId],
  );
  const { pushDeliveries, notifications } = await deleteWithPushDeliveries(
    client,
    rows.map((row) => row.id),
  );
  return { assignedPushDeliveries: pushDeliveries, assignedNotifications: notifications };
}

/** The caller holds the row locks of the notifications. */
async function deleteWithPushDeliveries(
  client: PoolClient,
  ids: readonly string[],
): Promise<{ pushDeliveries: number; notifications: number }> {
  return {
    pushDeliveries: await affected(client, "DELETE FROM push_deliveries WHERE notification_id = ANY($1::uuid[])", [
      ids,
    ]),
    notifications: await affected(client, "DELETE FROM notifications WHERE id = ANY($1::uuid[])", [ids]),
  };
}

/**
 * Deletes, in every other personal tenant that is not being deleted, the notifications that name one of the users:
 * that they accepted an invitation, or that they sent one. No membership or invitation is needed to find them, as both
 * may be gone, so every such tenant is visited, one transaction each in its own scope. A failing tenant does not stop
 * the others; the failures are thrown together afterwards. `checkpoint` runs between two tenants and throws to stop.
 * The caller runs in system scope.
 */
export async function deleteNotificationsNamingUsers(
  pool: Pool,
  input: { ownTenantId: string; userIds: readonly string[]; checkpoint: () => void },
): Promise<void> {
  if (input.userIds.length === 0) return;
  const { rows: tenants } = await pool.query<{ id: string }>(
    "SELECT id FROM tenants WHERE kind = 'personal' AND status <> 'deleting' AND id <> $1 ORDER BY id",
    [input.ownTenantId],
  );
  const acceptances = input.userIds.map((userId) => `accepted:${userId}`);
  const errors: unknown[] = [];
  for (const { id: tenantId } of tenants) {
    input.checkpoint();
    try {
      const counts = await runInTenant(tenantId, () =>
        withTransaction(pool, async (client) => {
          // The lock keeps a push job of the recipient from adding a delivery between the two deletes.
          const { rows } = await client.query<{ id: string }>(
            `SELECT id FROM notifications
              WHERE tenant_id = app_tenant_default()
                AND ((kind = 'project_invitation_accepted' AND transition_instance = ANY($1::text[]))
                  OR (kind = 'space_invitation' AND payload ->> 'inviterUserId' = ANY($2::text[])))
              ORDER BY id FOR UPDATE`,
            [acceptances, input.userIds],
          );
          return deleteWithPushDeliveries(
            client,
            rows.map((row) => row.id),
          );
        }),
      );
      if (counts.notifications > 0) logger.info({ tenantId, step: "namingNotifications", counts }, "tenant_purge_step");
    } catch (err) {
      logger.error({ tenantId, errorName: errorName(err) }, "Failed to delete notifications that name a purged user");
      errors.push(err);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `Notifications that name a purged user stay in ${errors.length} tenants`);
  }
}

/**
 * Frees every key a user's membership of a space holds, so that the purge of the user's own tenant can delete the
 * membership rows, and keeps the content the user wrote:
 * - rows that exist for the user alone (notifications with their push deliveries, notification and app preferences,
 *   personal property values, habits, problems, stored responses of repeated requests, the user's part of the change log) are
 *   deleted;
 * - the `task_assigned` notifications of other members that name the user as the assigner are deleted with their push
 *   deliveries; the assignment stays, and nobody is told;
 * - the user's attribution of items and pages (`created_by`, `last_edited_by`, `last_edited_by_user`) and of a
 *   project's instructions and heartbeats (who wrote or emptied them last) is cleared and their id is removed from every
 *   `member` value, so the content stays;
 * - the mail the user added to projects is taken out, and what only they had added is erased
 *   (`mail/sharedMail/eraseSharedMail.ts`);
 * - rows that name the user as the actor or owner of content (agent runs, agent guidance, space invitations) name the
 *   space's active owner instead, and a decision or resolution by the user (approvals, drift findings) and a credential
 *   access of theirs name nobody; the event bindings of the user stay, ended and without a member, and a meeting whose
 *   guests they invited by mail stays locked without an inviter;
 * - exports the user requested name the space's active owner and expire, so the expiry sweep deletes them with their
 *   files.
 * `mail_oauth_states` cascades with the membership.
 *
 * The id alone stays in: the payload of a decided approval request; items (a changed one with its former values), views
 * and page summaries recorded as the result of a request, of a run's step or of another member's stored response; the
 * arguments of an approval request or of a run's step that name the member; the saved filters of a view
 * (`views.config`); the values of a `member` property that was deleted before the purge; and a queued job of the space
 * that names the member, until it has run or is pruned.
 * Text that a member or an agent wrote is content and stays as written.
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
        await eraseSharedMailOfUsers(client, memberUserIds);
        for (const userId of memberUserIds) {
          await eraseHealthOfDeletedAccount(client, userId);
          const counts = {
            pushDeliveries: await affected(
              client,
              "DELETE FROM push_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE user_id = $1)",
              [userId],
            ),
            notifications: await affected(client, "DELETE FROM notifications WHERE user_id = $1", [userId]),
            ...(await deleteAssignedNotifications(client, userId)),
            notificationPreferences: await affected(client, "DELETE FROM notification_preferences WHERE user_id = $1", [
              userId,
            ]),
            appPreferences: await affected(client, "DELETE FROM app_preferences WHERE user_id = $1", [userId]),
            memberPropertyValues: await deleteUserMemberValues(client, userId),
            taskHabits: await deleteMemberTaskHabits(client, spaceId, userId),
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
            guidanceWriters: await affected(
              client,
              "UPDATE project_agent_guidance SET updated_by = NULL WHERE updated_by = $1",
              [userId],
            ),
            guidanceClearers: await affected(
              client,
              "UPDATE project_agent_guidance_versions SET cleared_by = NULL WHERE cleared_by = $1",
              [userId],
            ),
            heartbeatWriters: await affected(
              client,
              "UPDATE project_heartbeats SET updated_by = NULL WHERE updated_by = $1",
              [userId],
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
            // A sync holds the binding before it writes a record, so the bindings end before the records go.
            endedEventBindings: await endMemberSpaceEventBindings(client, spaceId, userId),
            eventSyncRecords: await deleteSyncRecordsOfUser(client, spaceId, userId),
            eventBindings: await detachUserFromSpaceEventBindings(client, spaceId, userId),
            mailInviters: await clearMailInviter(client, userId),
          };
          logger.info({ spaceId, step: "spaceMember", counts }, "tenant_purge_step");
        }
      }),
    );
  }
}
