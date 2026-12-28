import type { Pool } from "pg";
import { requireUuidParam, type CustomRouteResult, type RouteParams, type RouteUser } from "../customRoute.js";
import { acceptMergeProposal, type AcceptMergeProposalResult } from "./eventMergeProposalAccept.js";
import { dismissMergeProposal, listMergeProposals, type MergeProposalView } from "./eventMergeProposals.js";

/**
 * `GET /api/events/:id/merge-proposals`, in the personal form only: the open proposals of the session user's Event with
 * the names read in each space as the member. An Event with none, and an id that is no Event of the user, answer an
 * empty list.
 */
export function createEventMergeProposalsRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<MergeProposalView[]>> => ({
    status: 200,
    body: await listMergeProposals(pool, ctx.identity.user.id, requireUuidParam(ctx.params, "id")),
  });
}

/** `POST /api/calendar/merge-proposals/:id/accept`: see `acceptMergeProposal` for the refusals. */
export function createAcceptEventMergeProposalRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<AcceptMergeProposalResult>> => ({
    status: 200,
    body: await acceptMergeProposal(pool, ctx.identity.user.id, requireUuidParam(ctx.params, "id")),
  });
}

/** `POST /api/calendar/merge-proposals/:id/dismiss`: 404 for a proposal that is not an open one of the session user. */
export function createDismissEventMergeProposalRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<{ id: string; state: "dismissed" }>> => {
    const id = requireUuidParam(ctx.params, "id");
    await dismissMergeProposal(pool, ctx.identity.user.id, id);
    return { status: 200, body: { id, state: "dismissed" } };
  };
}
