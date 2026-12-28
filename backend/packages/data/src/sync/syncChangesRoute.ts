import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { requestUrl, type CustomRouteResult, type RouteUrl, type RouteUser } from "../customRoute.js";
import { readSyncChangesSince, type SyncChangesAnswer } from "./syncChangeLog.js";

/** A cursor is a time in microseconds since the epoch, in decimal: a positive `bigint`. */
export const SYNC_CURSOR_PATTERN = /^[1-9][0-9]{0,17}$/;

/**
 * `GET /api/sync/changes?since=<cursor>`: what the caller's sync socket would have been told since `since`, so a
 * client that reconnects reads again only what changed (`readSyncChangesSince`). Without `since` it answers only the
 * current cursor, with `reset`. In a space's form it reads the space's log: the changes for every member and those
 * addressed to the caller. Tenant and user come only from the session, and a cursor is only a time, so the cursor a
 * caller sends never reaches another tenant's changes.
 */
export function createSyncChangesRouteHandler(pool: Pool) {
  return async (ctx: RouteUser & RouteUrl): Promise<CustomRouteResult<SyncChangesAnswer>> => {
    const since = requestUrl(ctx.req).searchParams.get("since");
    if (since !== null && !SYNC_CURSOR_PATTERN.test(since)) {
      throw new ValidationError("'since' must be a cursor this route answered", { field: "since" });
    }
    const body = await withTransaction(pool, (client) => readSyncChangesSince(client, ctx.identity.user.id, since));
    return { status: 200, body };
  };
}
