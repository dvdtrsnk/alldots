import type { Pool } from "pg";
import { inPlace, moveItemToProject, ValidationError, type MoveItemInput } from "@alldots/data";
import type { GenericApplicationPort } from "@alldots/shared";
import { dispatchGenericOperation, restActor } from "./adapter/genericBinding.js";
import { SPACE_HEADER, userOf } from "./adapter/movedItems.js";
import { requireJsonObjectBody, requireUuidParam } from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import { toShownItemEnvelope } from "./adapter/shownItems.js";

const MOVE_MAX_BODY_BYTES = 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseMove(body: unknown): Pick<MoveItemInput, "projectId" | "dryRun"> {
  const { projectId, dryRun, ...rest } = requireJsonObjectBody(body);
  const [unexpected] = Object.keys(rest);
  if (unexpected !== undefined) throw new ValidationError("Unexpected move field", { field: unexpected });
  if (projectId !== null && (typeof projectId !== "string" || !UUID.test(projectId))) {
    throw new ValidationError("'projectId' must be a uuid or null", { field: "projectId" });
  }
  if (dryRun !== undefined && typeof dryRun !== "boolean") {
    throw new ValidationError("'dryRun' must be a boolean", { field: "dryRun" });
  }
  return { projectId: projectId === null ? null : projectId.toLowerCase(), dryRun: dryRun === true };
}

/**
 * `crossTenant`: the data layer finds the item and the project among the session user's tenants. Also served under a
 * space's path, where the clients send it for an item of that space.
 */
export function createMoveItemRoutes(service: GenericApplicationPort, pool: Pool): RouteDefinition[] {
  return [
    {
      method: "POST",
      path: "/api/items/:id/move-to-project",
      crossTenant: true,
      space: "write",
      maxBodyBytes: MOVE_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const userId = ctx.identity.user.id;
        const itemId = requireUuidParam(ctx.params, "id").toLowerCase();
        const moved = await moveItemToProject(pool, { userId, itemId, ...parseMove(ctx.body) });
        if (moved.kind === "preview") {
          const { changesAudience, contents } = moved;
          return { status: 200, body: { preview: { changesAudience, contents } } };
        }
        if (moved.kind === "transfer") {
          return { status: 202, body: { transfer: { id: moved.transferId, state: "preparing" } } };
        }
        const { place } = moved;
        // The request's own tenant is the personal one, or the space its path names.
        const asked = ctx.identity.tenantId;
        const body = await inPlace(userOf(ctx.identity), place, async () => {
          const item = await dispatchGenericOperation(service, "item.get", restActor(userId), { itemId });
          return toShownItemEnvelope(pool, item);
        });
        const space = place.member === null ? "personal" : place.tenantId;
        return {
          status: 200,
          body: { item: body },
          ...(place.tenantId === asked ? {} : { headers: { [SPACE_HEADER]: space } }),
        };
      },
    },
  ];
}
