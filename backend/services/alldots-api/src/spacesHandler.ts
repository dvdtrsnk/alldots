import type { Pool } from "pg";
import { listUserSpaces } from "@alldots/data";
import type { RouteDefinition } from "./adapter/routeTable.js";

/**
 * The route is `crossTenant`: the handler runs in system scope and the data layer enters one space at a time. The user
 * is the session's, never a request's.
 */
export function createSpaceRoutes(pool: Pool): RouteDefinition[] {
  return [
    {
      method: "GET",
      path: "/api/spaces",
      crossTenant: true,
      handler: async (ctx) => ({ status: 200, body: { spaces: await listUserSpaces(pool, ctx.identity.user.id) } }),
    },
  ];
}
