import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { beginTenantDeletion } from "./deleteAccount.js";
import { lockSpaceForMembershipChange, lockSpaceMemberships, requireSpaceOwner } from "./membershipsStore.js";
import { getSpaceProfile } from "./spaceProfilesStore.js";

/**
 * Moves a space to `deleting` at the owner's request, in one transaction in the space's scope. `confirmName` must be
 * the space's name, trimmed; it is checked after the owner check, so a caller who is not the owner learns nothing from
 * it. The caller runs in a system scope and passes the user of its session.
 */
export async function deleteSpace(
  pool: Pool,
  input: { spaceId: string; actorUserId: string; confirmName: unknown },
): Promise<void> {
  await runInTenant(input.spaceId, () =>
    withTransaction(pool, async (client) => {
      await lockSpaceForMembershipChange(client, input.spaceId);
      requireSpaceOwner(await lockSpaceMemberships(client, input.spaceId, [input.actorUserId]), input.actorUserId);
      const profile = await getSpaceProfile(client);
      if (typeof input.confirmName !== "string" || input.confirmName.trim() !== profile?.name) {
        throw new ValidationError("'name' must be the name of the space", { field: "name" });
      }
      await beginTenantDeletion(client, input.spaceId);
    }),
  );
}
