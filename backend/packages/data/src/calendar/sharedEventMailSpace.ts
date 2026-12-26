// Work in the space of a meeting reached by mail, done from the owner's personal tenant: what both the jobs and the
// guest writes of such a meeting share.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { getActiveSpaceMembership, type MembershipRole } from "../tenancy/membershipsStore.js";
import { getTenantStatus } from "../tenancy/tenantsStore.js";
import type { MailAttendee } from "./eventCalendarFactsStore.js";
import type { SharedGuest } from "./sharedEventMailStore.js";

const ANSWER_OF_INVITATION: Readonly<Record<SharedGuest["invitation"]["status"], string>> = {
  pending: "needsAction",
  accepted: "accepted",
  tentative: "tentative",
  declined: "declined",
};

/** The guests as the space reads them: name, address and answer, and the person of the space each one is. */
export function guestAttendees(
  guests: readonly SharedGuest[],
  copies: ReadonlyMap<string, string> = new Map(),
): MailAttendee[] {
  return guests.map(({ personId, name, invitation }) => ({
    name,
    email: invitation.email,
    status: ANSWER_OF_INVITATION[invitation.status],
    personId: copies.get(personId) ?? personId,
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
 * `work` in one transaction of the space, as the user, with the role that transaction holds; `null`, with nothing done,
 * when the space is not `active` or the user is no active member of it. Called from any scope with no transaction open.
 */
export async function inSharedSpace<T>(
  pool: Pool,
  spaceId: string,
  userId: string,
  work: (client: PoolClient, role: MembershipRole) => Promise<T>,
): Promise<T | null> {
  const role = await readSharedSpaceRole(pool, spaceId, userId);
  if (role === null) return null;
  return runDetachedAsSystem("shared-event-mail", () =>
    runInSpace(spaceId, { userId, role }, () =>
      // Read again under the transaction's lock: the role or the space's state may have changed since.
      withTransaction(pool, async (client) => {
        const held = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
        return held === null ? null : work(client, held.role);
      }),
    ),
  );
}
