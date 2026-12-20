import type { Pool } from "pg";
import { currentTenantScope } from "@alldots/shared";
import { generateOpaqueToken } from "../auth/token.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError } from "../errors.js";
import {
  deleteMemberCalendarFeed,
  readMemberCalendarFeedCreatedAt,
  replaceMemberCalendarFeed,
} from "../tenancy/spaceCalendarFeedsStore.js";
import type { CustomRouteResult } from "../customRoute.js";
import { CALENDAR_FEED_PATH_PREFIX } from "./spaceCalendarFeed.js";

/** The link belongs to a member of a space, so the personal form of the routes is a 404. */
function requireSpaceMember(): { spaceId: string; userId: string } {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || scope.member === undefined) throw new NotFoundError("Not found");
  return { spaceId: scope.tenantId, userId: scope.member.userId };
}

/** `GET /api/calendar/feed-link`. */
export function createCalendarFeedLinkStatusRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<{ active: boolean; createdAt: string | null }>> => {
    const { spaceId, userId } = requireSpaceMember();
    const createdAt = await withTransaction(pool, (client) => readMemberCalendarFeedCreatedAt(client, spaceId, userId));
    return { status: 200, body: { active: createdAt !== null, createdAt: createdAt?.toISOString() ?? null } };
  };
}

/** `POST /api/calendar/feed-link`: the one answer that carries the token. */
export function createCalendarFeedLinkReplaceRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<{ path: string; createdAt: string }>> => {
    const { spaceId, userId } = requireSpaceMember();
    const { token, tokenHash } = generateOpaqueToken();
    const createdAt = await withTransaction(pool, (client) =>
      replaceMemberCalendarFeed(client, spaceId, userId, tokenHash),
    );
    return { status: 200, body: { path: `${CALENDAR_FEED_PATH_PREFIX}${token}`, createdAt: createdAt.toISOString() } };
  };
}

/** `DELETE /api/calendar/feed-link`, also when the member has no link. */
export function createCalendarFeedLinkRevokeRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<undefined>> => {
    const { spaceId, userId } = requireSpaceMember();
    await withTransaction(pool, (client) => deleteMemberCalendarFeed(client, spaceId, userId));
    return { status: 204, body: undefined };
  };
}
