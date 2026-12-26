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
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { EVENTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getEventSource, listEventBindings, type BindingRole, type SpaceEventBinding } from "./calendarBindingStore.js";
import { listCalendarLocks } from "./calendarLockRead.js";
import { getEventCalendarFacts, type CalendarLock } from "./eventCalendarFactsStore.js";
import { EVENT_SERIES_ID_PROPERTY_KEY, parseOccurrenceId } from "./eventOccurrenceId.js";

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

/** The series master an Event id stands for: the id of an occurrence item or of a virtual occurrence names its series. */
async function boundMasterIdOfEventParam(pool: Pool, params: Record<string, string>): Promise<string> {
  const id = eventIdParam(params);
  const occurrence = parseOccurrenceId(id);
  return withTransaction(pool, async (client) => {
    const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
    const item = events === null ? null : await getItemById(client, events.id, occurrence?.seriesId ?? id);
    if (item === null) throw new NotFoundError("Not found");
    const seriesId = item.properties[EVENT_SERIES_ID_PROPERTY_KEY];
    return typeof seriesId === "string" ? seriesId : item.id;
  });
}

export interface EventBindingsBody {
  bindings: Array<{ id: string; role: BindingRole; state: SpaceEventBinding["state"]; userId: string | null }>;
  /** Of the active `sourceOfTruth` binding; `false` when the Event has none. */
  privateDetails: boolean;
  /** The switch of the active `sourceOfTruth` binding's member; `false` when the Event has none. */
  writeThrough: boolean;
  /** Whether the reader may change the Event's calendar fields. */
  canChange: boolean;
  /** Why the calendar decides about the Event; `null` for an open one. */
  lock: CalendarLock | null;
}

/**
 * `GET /api/events/:id/bindings`, in a space only: every binding of the space Event (the series master for an
 * occurrence), with `privateDetails` and the member's switch `writeThrough` of its active `sourceOfTruth` binding, and
 * what the reader may do: `canChange` and the Event's `lock`. An Event without bindings answers an empty list; the
 * personal form answers 404.
 */
export function createEventBindingsRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUser): Promise<CustomRouteResult<EventBindingsBody>> => {
    const scope = currentTenantScope();
    if (scope?.kind !== "tenant" || scope.member === undefined) throw new NotFoundError("Not found");
    const masterId = await boundMasterIdOfEventParam(pool, ctx.params);
    const bindings = await listEventBindings(pool, scope.tenantId, masterId);
    const source = await getEventSource(pool, scope.tenantId, masterId);
    // Nothing of the Event is written to a `mirror`, so it closes the Event to nobody and has no switch.
    const writer = source?.role === "sourceOfTruth" ? source : null;
    const writeThrough = writer?.userId != null && (await getCalendarWriteThrough(pool, scope.tenantId, writer.userId));
    const { lock, locked } = await withTransaction(pool, async (client) => ({
      lock: (await getEventCalendarFacts(client, scope.tenantId, masterId))?.lock ?? null,
      locked: (await listCalendarLocks(client, scope.tenantId, ctx.identity.user.id, [masterId])).has(masterId),
    }));
    // An open Event: its own member, or anybody while there is no source or its member's switch is on.
    const open = writer === null || writer.userId === ctx.identity.user.id || writeThrough;
    return {
      status: 200,
      body: {
        bindings: bindings.map(({ id, role, state, userId }) => ({ id, role, state, userId })),
        privateDetails: source?.privateDetails ?? false,
        writeThrough,
        canChange: scope.member.role !== "viewer" && (lock === null ? open : !locked),
        lock,
      },
    };
  };
}
