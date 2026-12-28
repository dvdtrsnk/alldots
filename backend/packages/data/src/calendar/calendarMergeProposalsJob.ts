// The task `calendarMergeProposals`, which a batch of the calendar sync queues for the personal Events it created. A pass
// looks the UIDs of its new events up once, before its batches. A space Event that was attached, or a space the member
// joined, after that has a pairing job of its own, which can run before the batch commits the copy and find none. So this
// job looks the UIDs up again: it pairs each created copy of a space Event as that job does, and proposes merges
// (`eventMergeProposals.ts`) for the Events that are still personal then.
//
// With `pairsOnly` it only looks the UIDs up (`enqueueCalendarCopyLookup`): the provider may have got something the
// member sent, without which a copy stays personal.
import type { Pool } from "pg";
import { z } from "zod";
import { runDetachedAsSystem } from "@alldots/shared";
import { getTenantUserId } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { takeOverSpaceEventSource } from "./calendarSourceTakeover.js";
import { listUidsOfPersonalEvents, proposeMergesOfPersonalEvents } from "./eventMergeProposals.js";
import { listSpaceEventsInEverySpace } from "./sync/boundEventPairing.js";
import { pairMember, readSpaceEventAsMember, type SpaceEventTarget } from "./sync/spaceEventPairingJob.js";

const payloadSchema = z.strictObject({
  eventItemIds: z.array(z.uuid()).min(1),
  pairsOnly: z.literal(true).optional(),
});

/**
 * Pairs the member's copies of the space Events that have the UID of one of the personal Events, space by space in the
 * order of `listSpaceEventsInEverySpace`: a copy that cannot be paired as a whole with one space's Event may be paired
 * with the next one's, else it stays personal. A plan another pairing changed meanwhile is a conflict, which the queue
 * retries. A retry no longer finds a copy that was paired, so a takeover that failed after it is left to the member's
 * next pass.
 */
async function pairCopiesByUid(pool: Pool, userId: string, eventItemIds: readonly string[]): Promise<void> {
  const uids = await inPersonalTenantOf(pool, userId, (client) => listUidsOfPersonalEvents(client, eventItemIds));
  for (const { spaceId, eventId } of await listSpaceEventsInEverySpace(pool, userId, uids)) {
    const membership = await runDetachedAsSystem("calendar-merge-proposals", () =>
      getActiveSpaceMembership(pool, spaceId, userId),
    );
    if (membership === null) continue;
    const member = { userId, role: membership.role };
    let target: SpaceEventTarget | null;
    try {
      target = await readSpaceEventAsMember(pool, spaceId, member, eventId);
    } catch (error) {
      // The member left the space after the membership was read.
      if (error instanceof NotFoundError) continue;
      throw error;
    }
    if (target === null) continue;
    await pairMember(pool, spaceId, target, member);
    await takeOverSpaceEventSource(pool, spaceId, eventId);
  }
}

/** Runs in the personal tenant's scope. A repeated run pairs and proposes nothing more. */
export async function handleCalendarMergeProposalsTask(pool: Pool, payload: unknown): Promise<void> {
  const { eventItemIds, pairsOnly } = payloadSchema.parse(payload);
  const userId = await withTransaction(pool, (client) => getTenantUserId(client));
  if (userId === null) return;
  await pairCopiesByUid(pool, userId, eventItemIds);
  if (pairsOnly !== true) await proposeMergesOfPersonalEvents(pool, userId, eventItemIds);
}
