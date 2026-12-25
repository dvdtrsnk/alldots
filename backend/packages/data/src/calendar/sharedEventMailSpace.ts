// Work in the space of a meeting reached by mail, done from the owner's personal tenant: what both the jobs and the
// guest writes of such a meeting share.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { getActiveSpaceMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getTenantStatus } from "../tenancy/tenantsStore.js";
import type { CalendarParticipant } from "./eventCalendarFactsStore.js";
import type { SharedGuest } from "./sharedEventMailStore.js";

const ANSWER_OF_INVITATION: Readonly<Record<SharedGuest["invitation"]["status"], string>> = {
  pending: "needsAction",
  accepted: "accepted",
  tentative: "tentative",
  declined: "declined",
};

/** The guests as the space reads them: name, address and answer. */
export function guestAttendees(guests: readonly SharedGuest[]): CalendarParticipant[] {
  return guests.map(({ name, invitation }) => ({
    name,
    email: invitation.email,
    status: ANSWER_OF_INVITATION[invitation.status],
  }));
}

/** The user's role in an `active` space, `null` when the space or their membership is not. Called from any scope. */
export function readSharedSpaceRole(pool: Pool, spaceId: string, userId: string): Promise<MembershipRole | null> {
  return runDetachedAsSystem("shared-event-mail", async () => {
    if ((await getTenantStatus(pool, spaceId)) !== "active") return null;
    return (await getActiveSpaceMembership(pool, spaceId, userId))?.role ?? null;
  });
}

/**
 * `work` in one transaction of the space, as the user; `null`, with nothing done, when the space is not `active` or the
 * user is no active member of it. Called from any scope with no transaction open.
 */
export async function inSharedSpace<T>(
  pool: Pool,
  spaceId: string,
  userId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  const role = await readSharedSpaceRole(pool, spaceId, userId);
  if (role === null) return null;
  return runDetachedAsSystem("shared-event-mail", () =>
    runInSpace(spaceId, { userId, role }, () => withTransaction(pool, work)),
  );
}
