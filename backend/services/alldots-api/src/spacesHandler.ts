import type { Pool } from "pg";
import { createSpace, listUserSpaces, RateLimitedError, readSpaceSummary } from "@alldots/data";
import { requireJsonObjectBody } from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import type { ClientIpThrottle } from "./clientIpThrottle.js";

/** `{ name }` only. */
const CREATE_SPACE_MAX_BODY_BYTES = 16 * 1024;

/**
 * Both routes are `crossTenant`: the handler runs in system scope and the data layer enters one space at a time. The
 * user is the session's, never a request's. A space is created by a personal account, whose
 * `POST /api/spaces` is counted under `spaceCreate` per user (429 `rate_limited` over the limit) before the name is read.
 */
export function createSpaceRoutes(pool: Pool, throttle: ClientIpThrottle): RouteDefinition[] {
  return [
    {
      method: "POST",
      path: "/api/spaces",
      crossTenant: true,
      maxBodyBytes: CREATE_SPACE_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const acquisition = throttle.tryAcquire("spaceCreate", ctx.identity.user.id);
        if (!acquisition.granted) throw new RateLimitedError(acquisition.retryAfterSeconds);
        const body = requireJsonObjectBody(ctx.body);
        const spaceId = await createSpace(pool, { ownerUserId: ctx.identity.user.id, name: body.name });
        return { status: 201, body: { space: await readSpaceSummary(pool, spaceId, "owner") } };
      },
    },
    {
      method: "GET",
      path: "/api/spaces",
      crossTenant: true,
      handler: async (ctx) => ({ status: 200, body: { spaces: await listUserSpaces(pool, ctx.identity.user.id) } }),
    },
  ];
}
