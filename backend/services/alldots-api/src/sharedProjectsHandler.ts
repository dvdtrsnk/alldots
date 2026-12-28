import type { Pool } from "pg";
import {
  bringIntoSharedProject,
  listOwnSharedCopies,
  listOwnSharedProjectPlaces,
  listPersonalProjectLinks,
  readReturnedPages,
  setSharedProjectPlace,
  ValidationError,
  type PlaceChange,
} from "@alldots/data";
import {
  assertUuid,
  requireJsonObjectBody,
  requireStringField,
  requireUuidParam,
} from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";

const BRING_MAX_BODY_BYTES = 4 * 1024;
const PLACE_MAX_BODY_BYTES = 16 * 1024;
/** More than the options a person's areas have. */
const MAX_PLACE_AREAS = 100;

function parsePlaceChange(body: Record<string, unknown>): PlaceChange {
  const change: PlaceChange = {};
  const { areas, parentProjectId } = body;
  if (areas !== undefined) {
    if (
      !Array.isArray(areas) ||
      areas.length > MAX_PLACE_AREAS ||
      !areas.every((area): area is string => typeof area === "string")
    ) {
      throw new ValidationError("'areas' must be a list of area keys", { field: "areas" });
    }
    change.areas = areas;
  }
  if (parentProjectId !== undefined) {
    if (parentProjectId !== null && typeof parentProjectId !== "string") {
      throw new ValidationError("'parentProjectId' must be a project id or null", { field: "parentProjectId" });
    }
    change.parentProjectId =
      parentProjectId === null ? null : assertUuid(parentProjectId, "parentProjectId").toLowerCase();
  }
  return change;
}

function parseSubprojects(searchParams: URLSearchParams): boolean {
  const values = searchParams.getAll("subprojects");
  if (values.length === 0) return false;
  if (values.length === 1 && (values[0] === "true" || values[0] === "false")) return values[0] === "true";
  throw new ValidationError("Query parameter 'subprojects' must be exactly one true or false", {
    field: "subprojects",
  });
}

/**
 * `crossTenant`: the data layer works in the session user's personal tenant and in the project's space, with the
 * user's role there read in the same transaction.
 */
export function createSharedProjectRoutes(pool: Pool): RouteDefinition[] {
  const person = (identity: { user: { id: string }; tenantId: string }) => ({
    userId: identity.user.id,
    personalTenantId: identity.tenantId,
  });
  return [
    {
      method: "GET",
      path: "/api/shared-projects/places",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { places: await listOwnSharedProjectPlaces(pool, person(ctx.identity)) },
      }),
    },
    {
      method: "PUT",
      path: "/api/shared-projects/:projectId/place",
      crossTenant: true,
      maxBodyBytes: PLACE_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const projectId = requireUuidParam(ctx.params, "projectId").toLowerCase();
        const change = parsePlaceChange(requireJsonObjectBody(ctx.body));
        const place = await setSharedProjectPlace(pool, person(ctx.identity), projectId, change);
        return { status: 200, body: { place } };
      },
    },
    {
      method: "GET",
      path: "/api/shared-projects/copies",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { copies: await listOwnSharedCopies(pool, person(ctx.identity)) },
      }),
    },
    {
      method: "GET",
      path: "/api/projects/:projectId/personal-links",
      crossTenant: true,
      handler: async (ctx) => {
        const projectId = requireUuidParam(ctx.params, "projectId").toLowerCase();
        const subprojects = parseSubprojects(new URL(ctx.req.url ?? "/", "http://localhost").searchParams);
        const links = await listPersonalProjectLinks(pool, person(ctx.identity), projectId, { subprojects });
        return { status: 200, body: { links } };
      },
    },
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
