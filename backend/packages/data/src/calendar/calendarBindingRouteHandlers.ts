import type { Pool } from "pg";
import { z } from "zod";
import { currentTenantScope } from "@alldots/shared";
import {
  requireUuidParam,
  type CustomRouteResult,
  type RouteBody,
  type RouteParams,
  type RouteUser,
} from "../customRoute.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { attachEventToSpace, type AttachEventToSpaceResult } from "./calendarBinding.js";
import { getCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { getSpaceEventBinding, type SpaceEventBinding } from "./calendarBindingStore.js";
import { parseOccurrenceId } from "./eventOccurrenceId.js";

const attachBodySchema = z.strictObject({
  spaceId: z.uuid(),
  projectId: z.uuid().nullable(),
  privateDetails: z.boolean(),
});

function parseAttachBody(body: unknown): z.infer<typeof attachBodySchema> {
  const parsed = attachBodySchema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.code === "unrecognized_keys" ? issue.keys[0] : issue?.path[0];
  throw new ValidationError("The body must be { spaceId, projectId, privateDetails }", {
    field: typeof field === "string" ? field : "body",
  });
}

/** An Event id, or the synthetic id of an occurrence of a series. */
function eventIdParam(params: Record<string, string>): string {
  const value = params.id;
  return parseOccurrenceId(value) === null ? requireUuidParam(params, "id") : (value ?? "");
}

/**
 * `POST /api/events/:id/attach-to-space` with `{ spaceId, projectId, privateDetails }`: attaches the Event, or the series
 * of an occurrence or exception, of the session user's account calendar to the space and answers 200
 * `{ spaceId, eventId }` with the space Event. See `attachEventToSpace` for the refusals.
 */
export function createAttachEventToSpaceRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<AttachEventToSpaceResult>> => {
    const body = parseAttachBody(ctx.body);
    const result = await attachEventToSpace(pool, {
      userId: ctx.identity.user.id,
      eventId: eventIdParam(ctx.params),
      spaceId: body.spaceId,
      projectId: body.projectId,
      privateDetails: body.privateDetails,
    });
    return { status: 200, body: result };
  };
}

/**
 * `GET /api/events/:id/binding`, in a space only: the binding of the space Event with the binding member's switch
 * `writeThrough`, 404 when it has none and for the personal form.
 */
export function createEventBindingRouteHandler(pool: Pool) {
  return async (ctx: RouteParams): Promise<CustomRouteResult<SpaceEventBinding & { writeThrough: boolean }>> => {
    const scope = currentTenantScope();
    if (scope?.kind !== "tenant" || scope.member === undefined) throw new NotFoundError("Not found");
    const binding = await getSpaceEventBinding(pool, scope.tenantId, requireUuidParam(ctx.params, "id"));
    if (binding === null) throw new NotFoundError("Not found");
    const writeThrough =
      binding.userId !== null && (await getCalendarWriteThrough(pool, scope.tenantId, binding.userId));
    return { status: 200, body: { ...binding, writeThrough } };
  };
}
