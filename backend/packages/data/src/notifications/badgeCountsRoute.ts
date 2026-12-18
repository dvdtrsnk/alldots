import type { Pool } from "pg";
import { loadBadgeCounts } from "./badgeCount.js";
import type { CustomRouteResult, RouteUser } from "../customRoute.js";

/** `GET /api/badge-counts`: a single-consumer read of the session user's counts over their personal tenant and their spaces. */
export function createBadgeCountsRouteHandler(pool: Pool) {
  return async (ctx: RouteUser): Promise<CustomRouteResult> => {
    const body = await loadBadgeCounts(pool, ctx.identity.user.id);
    return { status: 200, body };
  };
}
