import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { NotFoundError, UnauthorizedError } from "../errors.js";
import {
  listActiveSpaceMemberships,
  lockSpaceForMembershipChange,
  lockSpaceMemberships,
  requireSpaceOwner,
} from "../tenancy/membershipsStore.js";
import { resolveRevokedInvitationNotification } from "../tenancy/spaceNotifications.js";
import { getSpaceProjectItemId } from "../tenancy/spaceProfilesStore.js";
import { revokePendingSpaceInvitations } from "../tenancy/spaceInvitations.js";
import { getUserTenantBinding, lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { findUnfinishedReturn, insertReturnTransfer, type ProjectTransfer } from "./transferStore.js";

export interface StartProjectShareEndInput {
  userId: string;
  projectId: string;
  /** Whether the project goes to the owner's trash once it is back. */
  trash: boolean;
}

/**
 * Starts the return of a shared project to its owner and returns the transfer; the job of the transfer does the rest, and
 * members keep working until it moves the project. One transaction in the space's scope writes the transfer and the job
 * and revokes the open invitations. The caller is in a system scope.
 *
 * A return that has not finished is returned as it is, whatever `trash` says now, unless it has moved the project and
 * the project is shared again.
 *
 * Refused, with nothing written:
 * - an unknown user or one whose account is not `active`: `UnauthorizedError`;
 * - a project that is no space of the user's: `NotFoundError`;
 * - a member who is not the owner: 403 `space_owner_required`.
 */
export async function startProjectShareEnd(pool: Pool, input: StartProjectShareEndInput): Promise<ProjectTransfer> {
  const binding = await getUserTenantBinding(pool, input.userId);
  if (binding?.status !== "active") throw new UnauthorizedError();
  const running = await findUnfinishedReturn(pool, input.userId, input.projectId);
  if (running?.state === "preparing") return running;
  const spaceId = await findSpaceOfProject(pool, input.userId, input.projectId);
  if (spaceId === null) {
    if (running) return running;
    throw new NotFoundError("Project not found", { projectId: input.projectId });
  }

  const started = await runInTenant(spaceId, () =>
    retryingTransientConflicts(() =>
      withTransaction(pool, async (client) => {
        const locked = await lockUserTenantBinding(client, input.userId);
        if (locked?.status !== "active") throw new UnauthorizedError();
        await lockSpaceForMembershipChange(client, spaceId);
        requireSpaceOwner(await lockSpaceMemberships(client, spaceId, [input.userId]), input.userId);
        const own = await findUnfinishedReturn(client, input.userId, input.projectId);
        if (own?.spaceTenantId === spaceId) return { transfer: own, revoked: [] };
        const revoked = await revokePendingSpaceInvitations(client, spaceId);
        const transfer = await insertReturnTransfer(client, {
          ownerUserId: input.userId,
          personalTenantId: locked.tenantId,
          spaceTenantId: spaceId,
          projectItemId: input.projectId,
          trashAfter: input.trash,
        });
        await enqueueProjectTransfer(client, transfer.id);
        return { transfer, revoked };
      }),
    ),
  );
  // Outside the space's scope: each notification is in its invitee's own tenant.
  for (const { id, email } of started.revoked) resolveRevokedInvitationNotification(pool, id, email);
  return started.transfer;
}

async function findSpaceOfProject(pool: Pool, userId: string, projectId: string): Promise<string | null> {
  for (const { tenantId } of await listActiveSpaceMemberships(pool, userId)) {
    if ((await runInTenant(tenantId, () => getSpaceProjectItemId(pool))) === projectId.toLowerCase()) return tenantId;
  }
  return null;
}
