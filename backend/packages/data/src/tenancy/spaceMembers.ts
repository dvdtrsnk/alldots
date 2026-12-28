import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { endMemberSourceBindings } from "../calendar/calendarBindingStore.js";
import { takeOverAfterCommittedChange } from "../calendar/calendarSourceTakeover.js";
import { enqueueSharedCompanionsLeft } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { disconnectSpaceMcpServers } from "../mcp/mcpServerSpaceDisconnect.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import {
  endMembership,
  getActiveSpaceMembership,
  listSpaceMembers,
  lockSpaceForMembershipChange,
  lockSpaceMemberships,
  requireSpaceOwner,
  setMembershipRole,
  type SpaceMemberRow,
  type SpaceMembership,
} from "./membershipsStore.js";
import { assertNoReturnRunning, assertNoTransferRunning } from "../projectTransfer/transferRefusals.js";
import { unassignFormerMember } from "../tasks/unassignFormerMember.js";
import { handOverSpaceAgents } from "./spaceAgentHandover.js";
import { notifyMembershipChange } from "./spaceNotifications.js";
import { getSpaceProjectItemId } from "./spaceProfilesStore.js";
import { endSpaceExports } from "./tenantExportsStore.js";

/** The roles the owner hands out; `owner` changes hands only through `transferSpaceOwnership`. */
export const GRANTABLE_SPACE_ROLES = ["editor", "viewer"] as const;

export type GrantableSpaceRole = (typeof GRANTABLE_SPACE_ROLES)[number];

export function parseGrantableSpaceRole(value: unknown): GrantableSpaceRole {
  const role = GRANTABLE_SPACE_ROLES.find((candidate) => candidate === value);
  if (role === undefined) throw new ValidationError("'role' must be 'editor' or 'viewer'", { field: "role" });
  return role;
}

/** Every caller of the functions below runs in a system scope and passes the user of its session as the actor. */
export interface SpaceMemberAction {
  spaceId: string;
  actorUserId: string;
  memberUserId: string;
}

/** The `active` membership of another member; the owner's row is not one a role change or a removal may reach. */
function requireActiveNonOwner(memberships: ReadonlyMap<string, SpaceMembership>, userId: string): void {
  const membership = memberships.get(userId);
  if (membership?.state !== "active") throw new NotFoundError("Not found");
  if (membership.role === "owner") {
    throw new ConflictError("The owner of the space is not changed this way", undefined, "space_member_is_owner");
  }
}

/**
 * Members of every state, for any active member of the space. In the space of a shared project a member who is not the
 * owner gets an address only for an active member without a name.
 */
export async function listMembersOfSpace(pool: Pool, spaceId: string, actorUserId: string): Promise<SpaceMemberRow[]> {
  const actor = await getActiveSpaceMembership(pool, spaceId, actorUserId);
  if (!actor) throw new NotFoundError("Not found");
  const members = await listSpaceMembers(pool, spaceId);
  if (actor.role === "owner") return members;
  if ((await runInTenant(spaceId, () => getSpaceProjectItemId(pool))) === null) return members;
  return members.map((member) => ({
    ...member,
    email: member.state === "active" && member.displayName === null ? member.email : null,
  }));
}

export async function changeSpaceMemberRole(pool: Pool, action: SpaceMemberAction & { role: unknown }): Promise<void> {
  const role = parseGrantableSpaceRole(action.role);
  await withTransaction(pool, async (client) => {
    await lockSpaceForMembershipChange(client, action.spaceId);
    const memberships = await lockSpaceMemberships(client, action.spaceId, [action.actorUserId, action.memberUserId]);
    requireSpaceOwner(memberships, action.actorUserId);
    requireActiveNonOwner(memberships, action.memberUserId);
    await assertNoReturnRunning(client, action.spaceId);
    await setMembershipRole(client, action.spaceId, action.memberUserId, role);
    // A viewer changes no shared content, so no event follows their calendar as its source of truth any more; their
    // observer and attendee bindings write nothing and stay. No companion of theirs is refreshed there either.
    if (role === "viewer") {
      await endMemberSourceBindings(client, action.spaceId, action.memberUserId);
      await enqueueSharedCompanionsLeft(client, action.spaceId, action.memberUserId);
    }
  });
  await notifyMembershipChange(pool, {
    spaceId: action.spaceId,
    userIds: [action.memberUserId],
    change: { kind: "space_role_changed", role },
  });
  // A member who may write now may take over an Event without a source of truth.
  if (role === "editor") await takeOverAfterCommittedChange(pool, action.memberUserId, action.spaceId);
}

/** One transaction in the space's scope, repeated when it deadlocks (`removeSpaceMember`). */
function withEndingMembership(pool: Pool, spaceId: string, work: (client: PoolClient) => Promise<void>): Promise<void> {
  return runInTenant(spaceId, () => retryingTransientConflicts(() => withTransaction(pool, work)));
}

/**
 * A write of another member that names the one who goes may hold a task this has to change, while it waits for the
 * membership this holds: the deadlock is retried.
 */
export async function removeSpaceMember(pool: Pool, action: SpaceMemberAction): Promise<void> {
  await withEndingMembership(pool, action.spaceId, async (client) => {
    await lockSpaceForMembershipChange(client, action.spaceId);
    const memberships = await lockSpaceMemberships(client, action.spaceId, [action.actorUserId, action.memberUserId]);
    requireSpaceOwner(memberships, action.actorUserId);
    requireActiveNonOwner(memberships, action.memberUserId);
    await assertNoReturnRunning(client, action.spaceId);
    await endMembership(client, action.spaceId, action.memberUserId, "removed");
    await unassignFormerMember(client, action.memberUserId);
  });
  await notifyMembershipChange(pool, {
    spaceId: action.spaceId,
    userIds: [action.memberUserId],
    change: { kind: "space_member_removed" },
  });
}

/**
 * The owner becomes an `editor` and the chosen active member the owner, who also takes over the space's agents
 * (`handOverSpaceAgents`), the space's MCP servers lose their credentials and tool permissions
 * (`disconnectSpaceMcpServers`) and the exports of the space end (`endSpaceExports`), in one transaction of the space.
 */
export async function transferSpaceOwnership(
  pool: Pool,
  action: { spaceId: string; actorUserId: string; newOwnerUserId: string },
): Promise<void> {
  await runInTenant(action.spaceId, () =>
    withTransaction(pool, async (client) => {
      await lockSpaceForMembershipChange(client, action.spaceId);
      const memberships = await lockSpaceMemberships(client, action.spaceId, [
        action.actorUserId,
        action.newOwnerUserId,
      ]);
      requireSpaceOwner(memberships, action.actorUserId);
      requireActiveNonOwner(memberships, action.newOwnerUserId);
      await assertNoTransferRunning(client, action.spaceId);
      // The one-active-owner index admits no second owner, so the previous owner steps down first.
      await setMembershipRole(client, action.spaceId, action.actorUserId, "editor");
      await setMembershipRole(client, action.spaceId, action.newOwnerUserId, "owner");
      await enqueueSharedCompanionsLeft(client, action.spaceId, action.actorUserId);
      await handOverSpaceAgents(client, { fromUserId: action.actorUserId, toUserId: action.newOwnerUserId });
      await disconnectSpaceMcpServers(client);
      // A request for an export holds its owner's membership, so it committed before the locks above or is refused.
      await endSpaceExports(client);
    }),
  );
  await notifyMembershipChange(pool, {
    spaceId: action.spaceId,
    userIds: [action.newOwnerUserId],
    change: { kind: "space_role_changed", role: "owner" },
  });
  await takeOverAfterCommittedChange(pool, action.newOwnerUserId, action.spaceId);
}

export async function leaveSpace(pool: Pool, spaceId: string, userId: string): Promise<void> {
  await withEndingMembership(pool, spaceId, async (client) => {
    await lockSpaceForMembershipChange(client, spaceId);
    const membership = (await lockSpaceMemberships(client, spaceId, [userId])).get(userId);
    if (membership?.state !== "active") throw new NotFoundError("Not found");
    if (membership.role === "owner") {
      throw new ConflictError(
        "The owner cannot leave the space without transferring ownership",
        undefined,
        "space_owner_cannot_leave",
      );
    }
    await endMembership(client, spaceId, userId, "left");
    await unassignFormerMember(client, userId);
  });
}
