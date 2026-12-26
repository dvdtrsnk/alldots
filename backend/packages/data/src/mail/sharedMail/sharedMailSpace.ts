// How the work of one member on the mail a space keeps enters that space, from a personal request or a job of the
// member's personal tenant.
import type { Pool } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { getActiveSpaceMembership, type MembershipRole } from "../../tenancy/membershipsStore.js";

/** `null` when the user is no `active` member of an `active` space. */
export async function readKeeperRole(pool: Pool, spaceId: string, userId: string): Promise<MembershipRole | null> {
  return (await getActiveSpaceMembership(pool, spaceId, userId))?.role ?? null;
}

export function mayKeepMail(role: MembershipRole | null): role is "owner" | "editor" {
  return role === "owner" || role === "editor";
}

/** Every transaction of `work` reads the membership again and holds it. */
export function inKeptSpace<T>(
  spaceId: string,
  userId: string,
  role: MembershipRole,
  work: () => Promise<T>,
): Promise<T> {
  return runDetachedAsSystem("shared-project-mail", () => runInSpace(spaceId, { userId, role }, work));
}
