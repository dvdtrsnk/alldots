// Accepting a merge proposal pairs the personal Event into the space Event the way the pairing job pairs a copy that has
// the Event's UID (`sync/spaceEventPairingJob.ts`): the binding, the moved remote states, the member's answer to an
// invitation, their alert and travel time, and the removal of the personal Event, a series as a whole. The binding is
// stored as `merged`, for the copy is another event, and with `private_details` true, which it keeps when it becomes the
// source of truth. The proposal is deleted and its notification resolved in the transaction that pairs, so a refused
// pairing leaves it open.
import type { Pool } from "pg";
import { runDetachedAsSystem } from "@alldots/shared";
import { getItemById } from "../chokePoint/itemsStore.js";
import { ConflictError, NotFoundError } from "../errors.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { inPersonalTenantOf } from "../tenancy/userTenants.js";
import { takeOverAfterCommittedChange } from "./calendarSourceTakeover.js";
import { decideProposal, getOpenProposal, readSpaceSeriesAsMember } from "./eventMergeProposals.js";
import { isEventSeriesRow } from "./eventSeries.js";
import { takesPlaceOnDaysOf } from "./eventSeriesDays.js";
import { getEventRemoteState } from "./sync/calendarSyncStore.js";
import {
  CalendarAlreadyBoundError,
  pairMember,
  readCopy,
  readSpaceEventAsMember,
  type CopyRefusal,
  type CopySource,
} from "./sync/spaceEventPairingJob.js";

export interface AcceptMergeProposalResult {
  spaceId: string;
  /** The space Event the personal Event was paired into. */
  eventId: string;
}

function notMergeable(reason: CopyRefusal | "spaceEventGone"): ConflictError {
  return new ConflictError("The event cannot be merged into the space event", { reason }, "event_not_mergeable");
}

function activeMembership(pool: Pool, spaceId: string, userId: string) {
  return runDetachedAsSystem("calendar-merge-proposals", () => getActiveSpaceMembership(pool, spaceId, userId));
}

/**
 * Pairs the member's personal Event of an `open` proposal into its space Event. 404 when the proposal is not open or the
 * member is no longer active in the space; 409 `event_not_mergeable` with a `reason` (`spaceEventGone`, `linkedContent`
 * as `CopyRefusal` names it, `notPairable` for any other Event that cannot be paired as a whole, whose provider has not
 * got something the member sent, or whose calendar the member already follows the space Event through, when only one of the
 * two Events repeats, and when two series do not take place on the same days or their days are not known). The merge would
 * take the days that only the personal series has out of the member's calendar. A refusal changes nothing, but for the
 * member's own values in the space when only the transaction that pairs refuses, which `pairMember` stores before it.
 *
 * The days of the space series are read once, before the plan; those of the personal series when it plans and again in the
 * transaction that pairs, which holds the series and its live stored days. A change of the space series after that reading is a
 * change after the merge. When the space Event ended while the accept waited, the accept succeeds and the new binding ends
 * at once, so the member's next sync pass gives the Event back.
 */
export async function acceptMergeProposal(
  pool: Pool,
  userId: string,
  proposalId: string,
): Promise<AcceptMergeProposalResult> {
  const proposal = await inPersonalTenantOf(pool, userId, (client) => getOpenProposal(client, proposalId));
  if (proposal === null) throw new NotFoundError("Not found");
  const membership = await activeMembership(pool, proposal.spaceId, userId);
  if (membership === null) throw new NotFoundError("Not found");
  const member = { userId, role: membership.role };
  const target = await readSpaceEventAsMember(pool, proposal.spaceId, member, proposal.spaceEventId);
  if (target === null) throw notMergeable("spaceEventGone");
  const spaceSeries = target.repeats
    ? await readSpaceSeriesAsMember(pool, proposal.spaceId, member, target.eventId)
    : null;
  const source: CopySource = async (client, ids) => {
    const state = await getEventRemoteState(client, proposal.eventItemId);
    const copy =
      state === null
        ? "notPairable"
        : await readCopy(client, ids, { spaceId: proposal.spaceId, userId, event: target }, state);
    const personal = await getItemById(client, ids.eventsDatabaseId, proposal.eventItemId);
    // Read again after the copy: a proposal decided meanwhile is not open, whatever became of its Event.
    if ((await getOpenProposal(client, proposal.id)) === null) throw new NotFoundError("Not found");
    if (typeof copy === "string") throw notMergeable(copy);
    if (personal === null || isEventSeriesRow(personal.properties) !== target.repeats) {
      throw notMergeable("notPairable");
    }
    if (target.repeats && !(await takesPlaceOnDaysOf(client, personal.id, spaceSeries))) {
      throw notMergeable("notPairable");
    }
    return [copy];
  };
  let paired: boolean;
  try {
    paired = await pairMember(pool, proposal.spaceId, target, member, {
      source,
      merged: true,
      beforePairing: (client) => decideProposal(client, proposal.id, "accept"),
    });
  } catch (error) {
    // Another pairing bound the calendar after this one planned, so the copy is what `readCopy` refuses by now.
    if (error instanceof CalendarAlreadyBoundError) throw notMergeable("notPairable");
    throw error;
  }
  if (!paired) {
    if ((await activeMembership(pool, proposal.spaceId, userId)) === null) throw new NotFoundError("Not found");
    throw notMergeable("spaceEventGone");
  }
  await takeOverAfterCommittedChange(pool, userId, proposal.spaceId);
  return { spaceId: proposal.spaceId, eventId: target.eventId };
}
