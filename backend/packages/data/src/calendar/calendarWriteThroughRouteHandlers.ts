import type { Pool } from "pg";
import { z } from "zod";
import { currentTenantScope, runDetachedAsSystem } from "@alldots/shared";
import type { CustomRouteResult, RouteBody } from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { countMemberSourceOfTruthEvents } from "./calendarBindingStore.js";
import { getCalendarWriteThrough, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";

interface WriteThroughBody {
  writeThrough: boolean;
  connectedEvents: number;
}

const bodySchema = z.strictObject({ writeThrough: z.boolean() });

/** The switch belongs to a member of a space, so the personal form of the routes is a 404. */
function requireSpaceMember(): { spaceId: string; userId: string } {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || scope.member === undefined) throw new NotFoundError("Not found");
  return { spaceId: scope.tenantId, userId: scope.member.userId };
}

/** `GET /api/calendar/write-through`. */
export function createCalendarWriteThroughStatusRouteHandler(pool: Pool) {
  return async (): Promise<CustomRouteResult<WriteThroughBody>> => {
    const { spaceId, userId } = requireSpaceMember();
    const body = await withTransaction(pool, async (client) => ({
      writeThrough: await getCalendarWriteThrough(client, spaceId, userId),
      connectedEvents: await countMemberSourceOfTruthEvents(client, spaceId, userId),
    }));
    return { status: 200, body };
  };
}

/**
 * `PUT /api/calendar/write-through` with `{ writeThrough }`. The membership row is written outside the member's scope:
 * a scope's transactions share-lock that row, and two of them updating it would wait for each other. The update itself
 * requires an `active` owner or editor.
 */
export function createCalendarWriteThroughSetRouteHandler(pool: Pool) {
  return async (ctx: RouteBody): Promise<CustomRouteResult<WriteThroughBody>> => {
    const { spaceId, userId } = requireSpaceMember();
    const parsed = bodySchema.safeParse(ctx.body);
    if (!parsed.success)
      throw new ValidationError("The body must be { writeThrough: boolean }", { field: "writeThrough" });
    const { writeThrough } = parsed.data;
    await runDetachedAsSystem("calendar-write-through", () =>
      withTransaction(pool, (client) => setCalendarWriteThrough(client, spaceId, userId, writeThrough)),
    );
    const connectedEvents = await countMemberSourceOfTruthEvents(pool, spaceId, userId);
    return { status: 200, body: { writeThrough, connectedEvents } };
  };
}
