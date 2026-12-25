import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { ConflictError, ValidationError } from "../errors.js";
import { isProjectSpace } from "../projectTransfer/transferStore.js";
import { beginTenantDeletion } from "./deleteAccount.js";
import {
  listSpaceMembers,
  lockSpaceForMembershipChange,
  lockSpaceMemberships,
  requireSpaceOwner,
} from "./membershipsStore.js";
import { notifyMembershipChange } from "./spaceNotifications.js";
import { getSpaceProfile } from "./spaceProfilesStore.js";

/**
 * Moves a space to `deleting` at the owner's request, in one transaction in the space's scope. `confirmName` must be
 * the space's name, trimmed; it is checked after the owner check, so a caller who is not the owner learns nothing from
 * it. After the commit every other active member is told in their personal tenant, by the name the space had. The
 * caller runs in a system scope and passes the user of its session.
 */
export async function deleteSpace(
  pool: Pool,
  input: { spaceId: string; actorUserId: string; confirmName: unknown },
): Promise<void> {
  const deleted = await runInTenant(input.spaceId, () =>
    withTransaction(pool, async (client) => {
      await lockSpaceForMembershipChange(client, input.spaceId);
      requireSpaceOwner(await lockSpaceMemberships(client, input.spaceId, [input.actorUserId]), input.actorUserId);
      // Deleting it would erase the only copy of the project.
      if (await isProjectSpace(client, input.spaceId)) {
        throw new ConflictError("A shared project is ended, not deleted", undefined, "project_shared");
      }
      const profile = await getSpaceProfile(client);
      if (typeof input.confirmName !== "string" || input.confirmName.trim() !== profile?.name) {
        throw new ValidationError("'name' must be the name of the space", { field: "name" });
      }
      await beginTenantDeletion(client, input.spaceId);
      const members = await listSpaceMembers(client, input.spaceId);
      return {
        spaceName: profile.name,
        otherMemberIds: members
          .filter((member) => member.state === "active" && member.userId !== input.actorUserId)
          .map((member) => member.userId),
      };
    }),
  );
  await notifyMembershipChange(pool, {
    spaceId: input.spaceId,
    userIds: deleted.otherMemberIds,
    change: { kind: "space_deleted" },
    spaceName: deleted.spaceName,
  });
}
