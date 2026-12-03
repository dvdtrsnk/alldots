import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import type { CustomRouteResult, RouteParams, RouteUser } from "../customRoute.js";
import { ensureEventPage } from "./eventPages.js";

/**
 * `POST /api/events/pages/:ref`: `{ eventId }` of the page of the event the calendar names `ref`, made the first time
 * it is asked for: 201 when this request made it, 200 when it existed. See `ensureEventPage` for what `ref` may be.
 */
export function createEnsureEventPageRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<{ eventId: string }>> => {
    const userId = ctx.identity.user.id;
    const { eventId, created } = await withTransaction(pool, (client) =>
      ensureEventPage(client, ctx.params.ref ?? "", {
        writer: { writerKind: "user" },
        actingUserId: userId,
        humanWriterUserId: userId,
      }),
    );
    return { status: created ? 201 : 200, body: { eventId } };
  };
}
