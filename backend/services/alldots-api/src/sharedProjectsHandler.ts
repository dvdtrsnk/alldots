import type { Pool } from "pg";
import { bringIntoSharedProject, readReturnedPages, ValidationError } from "@alldots/data";
import {
  assertUuid,
  requireJsonObjectBody,
  requireStringField,
  requireUuidParam,
} from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";

const BRING_MAX_BODY_BYTES = 4 * 1024;

/**
 * `crossTenant`: the data layer works in the session user's personal tenant and in the project's space, with the
 * user's role there read in the same transaction.
 */
export function createSharedProjectRoutes(pool: Pool): RouteDefinition[] {
  return [
    {
      method: "GET",
      path: "/api/items/:id/returned-pages",
      handler: async (ctx) => {
        const id = requireUuidParam(ctx.params, "id").toLowerCase();
        return { status: 200, body: { pages: await readReturnedPages(pool, id) } };
      },
    },
    {
      method: "POST",
      path: "/api/shared-projects/:projectId/copies",
      crossTenant: true,
      maxBodyBytes: BRING_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const projectId = requireUuidParam(ctx.params, "projectId").toLowerCase();
        const body = requireJsonObjectBody(ctx.body);
        const itemId = assertUuid(requireStringField(body, "itemId"), "itemId").toLowerCase();
        const dryRun = body.dryRun ?? false;
        if (typeof dryRun !== "boolean") throw new ValidationError("'dryRun' must be a boolean", { field: "dryRun" });
        const answer = await bringIntoSharedProject(pool, ctx.identity.tenantId, {
          userId: ctx.identity.user.id,
          projectId,
          itemId,
          dryRun,
        });
        return { status: 200, body: answer };
      },
    },
  ];
}
