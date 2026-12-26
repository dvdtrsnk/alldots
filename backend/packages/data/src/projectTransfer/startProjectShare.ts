import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, UnauthorizedError } from "../errors.js";
import { listProjectAncestorIds, listProjectDescendantIds, lockProjectTree } from "../projects/projectTree.js";
import { listSystemProjectIds } from "../projects/projectTreeGuard.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { insertSpaceOwnerMembership } from "../tenancy/membershipsStore.js";
import { insertHeldInvitations } from "../tenancy/spaceInvitations.js";
import type { GrantableSpaceRole } from "../tenancy/spaceMembers.js";
import { readEventsInTheWay } from "./parts/eventKinds.js";
import { projectNotShareable } from "./parts/part.js";
import { readProjectSet } from "./projectSet.js";
import { TRANSFER_PARTS } from "./transferParts.js";
import { createTenant, getUserTenantBinding, lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import { insertShareTransfer, listPreparingTransfers, type ProjectTransfer } from "./transferStore.js";

export interface StartProjectShareInput {
  userId: string;
  projectId: string;
  /** Written with the share and told once the project has moved; already validated. */
  invitations?: readonly { email: string; role: GrantableSpaceRole }[];
  /** The owner's own switch of writing other members' changes into their calendar, set once the project moved. */
  calendarWriteThrough?: boolean;
}

/**
 * Starts the move of the user's project into a space of its own and returns the transfer; the job of the transfer does
 * the rest. The project itself is not changed. One transaction in the scope of the user's personal tenant writes the
 * space (`provisioning`, so nobody sees it), its owner's membership, the transfer, the invitations, which stay unseen
 * until the project moved, and the job. The caller is in a system
 * scope or already in that tenant's.
 *
 * A share of the project that is still `preparing` is returned as it is, so a repeated call writes nothing. The
 * tenant's project tree lock is held to the end, so of two calls at once the second sees what the first wrote.
 *
 * Refused, with nothing written:
 * - an unknown user or one whose account is not `active`: `UnauthorizedError`;
 * - a project that is missing, in the trash or not in this tenant's Projects database: `NotFoundError`;
 * - a system project, or one with an Event that stands in the way (`readEventsInTheWay`): `ConflictError`
 *   `project_not_shareable`;
 * - a project that is coming back from its space, or with a `preparing` transfer of a project above or below it:
 *   `ConflictError` `project_transfer_running`.
 */
export async function startProjectShare(pool: Pool, input: StartProjectShareInput): Promise<ProjectTransfer> {
  const binding = await getUserTenantBinding(pool, input.userId);
  if (!binding) throw new UnauthorizedError();
  const personalTenantId = binding.tenantId;
  return runInTenant(personalTenantId, () =>
    retryingTransientConflicts(() =>
      withTransaction(pool, async (client) => {
        const locked = await lockUserTenantBinding(client, input.userId);
        if (locked?.status !== "active") throw new UnauthorizedError();
        await lockProjectTree(client);
        const projectId = await requireShareableProject(client, input.projectId);

        const relatives = [
          ...(await listProjectAncestorIds(client, projectId)),
          ...(await listProjectDescendantIds(client, projectId)),
        ];
        const preparing = await listPreparingTransfers(client, [projectId, ...relatives]);
        const own = preparing.find((transfer) => transfer.projectItemId === projectId);
        if (own?.direction === "share") return own;
        if (preparing.length > 0) {
          throw new ConflictError("The project is part of a transfer", { projectId }, "project_transfer_running");
        }

        await refuseEventsInTheWay(client, projectId);

        const spaceTenantId = await createTenant(client, "space", "provisioning");
        await insertSpaceOwnerMembership(client, spaceTenantId, input.userId);
        const transfer = await insertShareTransfer(client, {
          ownerUserId: input.userId,
          personalTenantId,
          spaceTenantId,
          projectItemId: projectId,
          calendarWriteThrough: input.calendarWriteThrough ?? true,
        });
        await insertHeldInvitations(client, spaceTenantId, input.userId, input.invitations ?? []);
        await enqueueProjectTransfer(client, transfer.id);
        return transfer;
      }),
    ),
  );
}

/** Refuses the project before anything is written when an Event of it stands in the way. */
async function refuseEventsInTheWay(client: PoolClient, projectId: string): Promise<void> {
  const set = await readProjectSet(client, projectId, TRANSFER_PARTS);
  if (!set) throw new NotFoundError("Project not found", { projectId });
  const blocked = await readEventsInTheWay(client, set.schema, set.itemIds);
  if (blocked) throw projectNotShareable(blocked);
}

/** The stored id of a live project of the tenant in scope that is not a system project. */
async function requireShareableProject(client: PoolClient, projectId: string): Promise<string> {
  const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  if (!projects) throw new Error("The tenant has no Projects database");
  const project = await itemsStore.getItemById(client, projects.id, projectId);
  if (!project || project.deletedAt) throw new NotFoundError("Project not found", { projectId });
  if ((await listSystemProjectIds(client, [project.id])).length > 0) {
    throw new ConflictError(
      "A system project cannot be shared",
      { reason: "systemProject", events: [] },
      "project_not_shareable",
    );
  }
  return project.id;
}
