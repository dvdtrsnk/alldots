// A request that comes after its item moved between the user's personal tenant and a space: a read is told where the
// item is, a write follows it. Only a session user is asked about, and only their own tenants are searched.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import {
  adaptItemValues,
  canPoint,
  CardinalityViolationError,
  removePointers,
  ConflictError,
  createChokePoint,
  PERSON_READER,
  ValidationError,
  ChokePointError,
  findActionItemTask,
  getItemsByIdsIncludingDeleted,
  inPlace,
  isEndedProjectSpace,
  itemsHeldIn,
  listPlaces,
  listStoredResponses,
  locateMovedItems,
  MovedCreateError,
  NotFoundError,
  personalPlace,
  projectPersonalValues,
  completeTaskInMovedEvent,
  readTaskHostEvents,
  readRequestTranslation,
  renameColumns,
  removePointerEdge,
  resolveSpaceIdentity,
  runWithAdoptedResponses,
  saveFollowedAreas,
  translateText,
  translateValue,
  withTransaction,
  writeOwnPersonalValues,
  writePointerEdge,
  type AuthenticatedIdentity,
  type MovedItemUser,
  type PointerEdgeRequest,
  type RequestTranslation,
  type TenantPlace,
  type TranslationSource,
} from "@alldots/data";
import { conflictAsShown, toShownItemEnvelope } from "./shownItems.js";
import { toRelationEnvelope } from "./relationEnvelope.js";
import { logger } from "../logger.js";
import { isThread, setPointer, spaceAccessOf, settlingPointers } from "./movedPointers.js";

/** The header of an answer another tenant than the asked one gave: the space's id, or `personal`. */
export const SPACE_HEADER = "X-Alldots-Space";

type SpaceAccess = Awaited<ReturnType<typeof resolveSpaceIdentity>>;

/**
 * What each writing route that names an item does when the item is not in the tenant asked: `follows` it, or `stays`
 * because what it names never leaves its owner's personal tenant or is no item at all, or because the route looks for
 * the item among the user's tenants itself. A test fails for a writing route that is in neither list.
 */
export const FOLLOWING_ROUTES: ReadonlySet<string> = new Set([
  "PUT /api/tasks/:id/recurrence",
  "DELETE /api/tasks/:id/recurrence",
  "POST /api/tasks/:id/recurrence/skip",
  "PATCH /api/tasks/series/:seriesId",
  "PUT /api/tasks/series/:seriesId/habit",
  "DELETE /api/tasks/series/:seriesId/habit",
  "POST /api/tasks/series/:seriesId/occurrences/:date",
  "PUT /api/tasks/:id/host-events/:eventId",
  "PUT /api/tasks/:id/completed-in-event/:eventId",
  "DELETE /api/tasks/:id/host-events/:eventId",
  "DELETE /api/tasks/:id/host-events",
  "PUT /api/tasks/:id/day-time/:day",
  "POST /api/transcriptions",
  "POST /api/transcriptions/:id/rerun",
  "DELETE /api/transcripts/:id",
  "PUT /api/transcripts/:id/action-items/:actionItemId/state",
  "POST /api/transcripts/:id/action-items/:actionItemId/task",
  "DELETE /api/transcripts/:id/action-items/:actionItemId/task",
  "PUT /api/transcripts/:id/speakers/:speaker",
  "PUT /api/events/:id/people",
  "POST /api/events/:id/people/:personId/invite",
  "POST /api/calendar/items/:id/duplicate",
  "POST /api/events/series/:seriesId/occurrences/:date",
  "POST /api/events/series/:seriesId/end",
  "POST /api/events/series/:seriesId/split",
  "POST /api/calendar/invitations/:id/respond",
  "POST /api/calendar/events/:id/attendance/respond",
  "POST /api/calendar/events/:id/attendance/invitees",
  "PATCH /api/projects/:id/database-grants",
  "POST /api/projects/:id/heartbeats",
  "PUT /api/projects/:id/agent-guidance",
  "POST /api/properties/:id/options",
  "PATCH /api/properties/:id/options/:key",
  "DELETE /api/properties/:id/options/:key",
  "POST /api/databases",
  "POST /api/databases/:id/items",
  "PATCH /api/items/:id",
  "PUT /api/items/:id/personal",
  "DELETE /api/items/:id",
  "POST /api/items/:id/restore",
  "POST /api/items/:id/links/:propertyKey/unlink",
  "POST /api/items/:id/links/:propertyKey/relink",
  "PUT /api/items/:id/relations/:propertyKey",
  "PUT /api/items/:id/relations/:propertyKey/:targetItemId",
  "DELETE /api/items/:id/relations/:propertyKey/:targetItemId",
  "PUT /api/items/:id/page",
  "POST /api/items/:id/page/subpages",
  "POST /api/items/:id/page/duplicate",
  "PATCH /api/items/:id/page/title",
  "POST /api/items/:id/page/convert",
  "POST /api/items/:id/page/restore",
  "PUT /api/views/:id/items/:itemId",
  "PATCH /api/views/:id/items/:itemId",
  "DELETE /api/views/:id/items/:itemId",
  "PATCH /api/databases/:id",
  "DELETE /api/databases/:id",
  "POST /api/databases/:id/restore",
  "POST /api/databases/:id/properties",
  "PATCH /api/properties/:id",
  "DELETE /api/properties/:id",
  "POST /api/databases/:id/views",
  "PATCH /api/views/:id",
  "DELETE /api/views/:id",
  "POST /api/trash/restore",
]);
export const STAYING_ROUTES: ReadonlySet<string> = new Set([
  // Writes nothing; each of its entries is followed as its own route.
  "POST /api/batch-read",
  "PUT /api/shared-projects/:projectId/place",
  "POST /api/items/:id/move-to-project",
  "PATCH /api/heartbeats/:id",
  "POST /api/heartbeats/:id/trigger",
  "POST /api/agent-guidance-drift/:id/resolve",
  "POST /api/push-subscriptions",
  "POST /api/push-subscriptions/:id/revoke",
  "PATCH /api/notification-preferences",
  "PATCH /api/app-preferences",
  "PATCH /api/app-modules",
  "PUT /api/journal/periods/:type/:period/doc",
  // Names a message, not an item; it finds the tenant of each entry of the reply itself.
  "POST /api/semp/messages/:messageId/revert",
  "POST /api/events/:id/attach-to-space",
  "POST /api/calendar/merge-proposals/:id/accept",
  "POST /api/calendar/merge-proposals/:id/dismiss",
  "POST /api/events/pages/:ref",
  "POST /api/mcp-servers/:id/copy-to-space",
  "POST /api/items/:id/automation/retry",
  "POST /api/items/:id/cover-candidates/refresh",
  "POST /api/items/:id/cover-candidates/:index/select",
  "POST /api/mail/mailboxes",
  "PUT /api/mail/mailboxes/:id/password",
  "POST /api/mail/threads/:threadId/read",
  "POST /api/mail/threads/:threadId/tasks",
  "POST /api/mail/threads/:threadId/flag",
  "POST /api/mail/threads/:threadId/archive",
  "POST /api/mail/threads/:threadId/trash",
  "POST /api/mail/threads/:threadId/restore",
  "PUT /api/mail/threads/:threadId/space-project",
  "DELETE /api/mail/threads/:threadId/space-project",
  "DELETE /api/mail/threads/:threadId/project",
  "POST /api/mail/threads/:threadId/space-tasks",
  "POST /api/mail/drafts",
  "PATCH /api/mail/drafts/:id",
  "DELETE /api/mail/drafts/:id",
  "POST /api/mail/drafts/:id/attachments",
  "DELETE /api/mail/drafts/:id/attachments/:fileItemId",
  "POST /api/mail/drafts/:id/send",
  "POST /api/mail/mailboxes/oauth/start",
  "POST /api/mail/mailboxes/oauth/complete",
  "POST /api/mail/mailboxes/:id/reauthorize",
  "POST /api/mail/messages/:emailId/attachments/:attachmentId/save",
  "POST /api/mail/messages/:emailId/attachments/:attachmentId/copy-to-space",
  "PUT /api/mail/projects/:projectId/signals",
  "POST /api/mail/projects/:projectId/signals/preview",
  "POST /api/mail/projects/:projectId/signals/apply",
  "POST /api/mail/mailboxes/:id/history-index/claim",
  "POST /api/mail/mailboxes/:id/history-index/release",
  "POST /api/mail/mailboxes/:id/history-index",
  "DELETE /api/mail/mailboxes/:id",
  "POST /api/proposals/:id/confirm",
  "POST /api/proposals/:id/reject",
  "POST /api/proposals/:id/reopen",
  "POST /api/proposals/:id/revise",
  "PATCH /api/proposals/:id/values",
  "POST /api/proposals/:id/reset-overrides",
  "POST /api/proposals/:id/recompute",
  "PUT /api/inbox/items/:id/type",
  "PATCH /api/inbox/items/:id",
  "DELETE /api/inbox/items/:id",
  "POST /api/inbox/items",
  "POST /api/calendar/feed-link",
  "DELETE /api/calendar/feed-link",
  "PUT /api/calendar/write-through",
  "POST /api/accounts/:id/calendars/sync",
  "PUT /api/sleep/nights/:night",
  "POST /api/account/exports",
  "POST /api/account/delete",
  "PATCH /api/account/profile",
  "POST /api/spaces",
  "POST /api/shared-projects/:projectId/copies",
  "DELETE /api/spaces/:spaceId",
  "PATCH /api/spaces/:spaceId",
  "POST /api/spaces/:spaceId/invitations",
  "POST /api/spaces/:spaceId/invitations/:invitationId/revoke",
  "PATCH /api/spaces/:spaceId/members/:userId",
  "POST /api/spaces/:spaceId/members/:userId/remove",
  "POST /api/spaces/:spaceId/ownership",
  "POST /api/spaces/:spaceId/leave",
  "POST /api/space-invitations/:invitationId/accept",
  "POST /api/space-invitations/:invitationId/decline",
  "POST /api/projects/:id/sharing",
  "POST /api/projects/:id/sharing/end",
  "POST /api/semp/threads",
  "POST /api/semp/threads/:id/messages",
  "POST /api/semp/threads/:id/messages/:messageId/retry",
  "POST /api/semp/threads/:id/messages/:messageId/regenerate",
  "PUT /api/admin/accounts/:userId/ai-budget",
  "POST /api/admin/accounts/:userId/suspend",
  "POST /api/admin/accounts/:userId/reactivate",
  "POST /api/admin/accounts/:userId/delete",
  "PUT /api/admin/accounts/:userId/role",
  "POST /api/admin/invites",
  "POST /api/admin/invites/:id/revoke",
]);

/** The relation properties of a new item that name what it is put under. */
const CONTAINER_KEYS: ReadonlySet<string> = new Set(["project", "parent"]);

const CREATE_ROUTE = "POST /api/databases/:id/items";
const ACTION_ITEM_TASK_ROUTE = "POST /api/transcripts/:id/action-items/:actionItemId/task";
const PATCH_ROUTE = "PATCH /api/items/:id";
const PERSONAL_ROUTE = "PUT /api/items/:id/personal";
const HOST_PUT_ROUTE = "PUT /api/tasks/:id/host-events/:eventId";
const COMPLETE_ROUTE = "PUT /api/tasks/:id/completed-in-event/:eventId";
const VIEW_QUERY_ROUTE = "POST /api/views/:id/query";
const SERIES_ROUTE = "PATCH /api/tasks/series/:seriesId";
/** The fields of a series' template that each member of a space sets for themselves, on the series' task. */
const SERIES_PERSONAL_FIELDS: ReadonlySet<string> = new Set(["notifications", "alarm"]);

/** Reads whose answer is a list that a filter narrows: a moved item in the filter would answer an empty one. */
export const FILTERED_READS: ReadonlySet<string> = new Set([
  "POST /api/databases/:id/query",
  "POST /api/databases/:id/facets",
  "POST /api/views/:id/query",
  "GET /api/overview",
  "GET /api/calendar/timeline",
  "GET /api/calendar/agenda",
  "GET /api/transcript-summaries",
  "POST /api/items/count",
]);

const uuid = z.uuid();

/** The strings of a request's value that are ids as a whole; an id inside a longer string names nothing. */
function wholeIds(value: unknown): string[] {
  const ids: string[] = [];
  // Read in the value's own order, without recursion over a client's JSON.
  const pending: unknown[] = [value];
  for (let index = 0; index < pending.length; index++) {
    const next = pending[index];
    if (typeof next === "string") {
      if (uuid.safeParse(next).success) ids.push(next.toLowerCase());
    } else if (next !== null && typeof next === "object") {
      for (const inner of Object.values(next)) pending.push(inner);
    }
  }
  return ids;
}

export class ItemMovedError extends ChokePointError {
  constructor(itemId: string, place: TenantPlace) {
    super(410, "item_moved", "The item has moved", { itemId, spaceId: place.member ? place.tenantId : null });
    this.name = "ItemMovedError";
  }
}

export interface FollowedRequest {
  req: IncomingMessage;
  res: ServerResponse;
  /** `<METHOD> <path template>`. */
  route: string;
  params: Record<string, string>;
  body: unknown;
  session: AuthenticatedIdentity;
  /** The role the route needs in a space; a route without one is served in no space. */
  access: "read" | "write" | "owner" | undefined;
}

export interface RouteAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** A value that is one id as a whole, in the lowercase the database answers with; anything else as it is. */
function canonicalId(value: unknown): unknown {
  return typeof value === "string" && uuid.safeParse(value).success ? value.toLowerCase() : value;
}

/**
 * The request as everything here reads it: the ids of its path and of the links its body asks for in the lowercase
 * they are compared in. Other values of the body are the client's own and stay as sent.
 */
export function enteringRequest(request: FollowedRequest): FollowedRequest {
  const params = Object.fromEntries(
    Object.entries(request.params).map(([name, value]) => [name, String(canonicalId(value))]),
  );
  const body = request.body;
  if (!isRecord(body)) return { ...request, params };
  const relations = relationsSchema.safeParse(body.relations);
  return {
    ...request,
    params,
    body: {
      ...body,
      ...("targetItemId" in body ? { targetItemId: canonicalId(body.targetItemId) } : {}),
      ...("expectedTargetItemId" in body ? { expectedTargetItemId: canonicalId(body.expectedTargetItemId) } : {}),
      ...(relations.success
        ? { relations: relations.data.map((r) => ({ ...r, targetItemIds: r.targetItemIds.map(canonicalId) })) }
        : {}),
    },
  };
}

const relationsSchema = z.array(z.looseObject({ targetItemIds: z.array(z.unknown()) }));

/** Runs the route once, in the member's space or, without one, in the session's tenant. */
export type ExecuteRoute = (
  space: SpaceAccess | undefined,
  params: Record<string, string>,
  body: unknown,
) => Promise<RouteAnswer>;

export function userOf(session: AuthenticatedIdentity): MovedItemUser {
  return { userId: session.user.id, personalTenantId: session.tenantId };
}

/** The errors by which a route says that something the request names is not there. */
export function isRefusal(error: unknown): boolean {
  if (error instanceof ChokePointError) return error.code === "not_found" || error.code === "validation_failed";
  return error instanceof Error && "code" in error && error.code === "23503";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pathIds(params: Record<string, string>): string[] {
  return wholeIds(Object.values(params));
}

function queryIds(req: IncomingMessage): string[] {
  const values = [...new URL(req.url ?? "/", "http://localhost").searchParams.values()];
  return wholeIds(values.flatMap((value) => value.split(",")));
}

/** The ids of the filter a view's query reads from the view: the one it has stored, when the request sends none. */
async function storedFilterIds(pool: Pool, request: FollowedRequest, tenantId: string): Promise<string[]> {
  const viewId = request.params.id;
  if (request.route !== VIEW_QUERY_ROUTE || !viewId || !uuid.safeParse(viewId).success) return [];
  if (isRecord(request.body) && request.body.filter !== undefined) return [];
  const user = userOf(request.session);
  const place = (await listPlaces(pool, user)).find((candidate) => candidate.tenantId === tenantId);
  if (!place) return [];
  try {
    const view = await inPlace(user, place, () => createChokePoint(pool).getView(viewId, PERSON_READER));
    return wholeIds(view?.config.filter);
  } catch (error) {
    // A view the person cannot read is left to the route, which answers it as a view that does not exist.
    if (error instanceof ChokePointError && error.code === "not_found") return [];
    throw error;
  }
}

/** Refuses a read whose query or filter names an item that another tenant of the user holds. */
async function assertFilterNotMoved(pool: Pool, request: FollowedRequest, tenantId: string): Promise<void> {
  if (request.req.method !== "GET" && !FILTERED_READS.has(request.route)) return;
  // A query that names a space itself, as a mail view of a shared project, asks about that space.
  if (new URL(request.req.url ?? "/", "http://localhost").searchParams.has("spaceId")) return;
  const named = [
    ...wholeIds(request.body),
    ...queryIds(request.req),
    ...(await storedFilterIds(pool, request, tenantId)),
  ];
  if (named.length === 0) return;
  const moved = await locateMovedItems(pool, userOf(request.session), tenantId, named);
  const [first] = moved;
  if (first) throw new ItemMovedError(first[0], first[1]);
}

/**
 * The answer of a restore that names only what has moved, which its route would answer as not found without refusing;
 * `null` for any other request, after a filtered read that names a moved item was refused.
 */
export async function answerBeforeRoute(
  pool: Pool,
  request: FollowedRequest,
  tenantId: string,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  await assertFilterNotMoved(pool, request, tenantId);
  if (isKeyedCreate(request)) return finishingCreate(pool, request, tenantId, execute);
  if (request.route !== "POST /api/trash/restore") return null;
  const user = userOf(request.session);
  const named = wholeIds(request.body);
  const moved = await locateMovedItems(pool, user, tenantId, named, true);
  const [first] = moved.values();
  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === tenantId);
  if (!first || !requested || (await itemsHeldIn(pool, user, requested, named, true)).size > 0) return null;
  return follow(pool, request, { place: requested }, first, execute);
}

function isKeyedCreate(request: FollowedRequest): boolean {
  return request.route === CREATE_ROUTE && typeof request.req.headers["idempotency-key"] === "string";
}

/**
 * A keyed create is checked for links elsewhere before its route runs: a repeat replays the item without refusing, and
 * the pointers an earlier attempt did not write are written only here. `null` leaves the request to its route, as one
 * that is put under something elsewhere and follows it there.
 */
async function finishingCreate(
  pool: Pool,
  request: FollowedRequest,
  tenantId: string,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  const user = userOf(request.session);
  const containers = subjectIds(request.route, {}, request.body);
  if ((await locateMovedItems(pool, user, tenantId, containers)).size > 0) return null;
  const requested = (await listPlaces(pool, user)).find((place) => place.tenantId === tenantId);
  return requested ? createWithPointers(pool, request, requested, execute) : null;
}

/**
 * The answer of a request whose route refused it with `error` in the tenant `tenantId`, run again where its item is,
 * or `error` thrown when nothing of the user's explains the refusal.
 */
export async function answerElsewhere(
  pool: Pool,
  request: FollowedRequest,
  tenantId: string,
  error: unknown,
  execute: ExecuteRoute,
): Promise<RouteAnswer> {
  const user = userOf(request.session);
  if (error instanceof MovedCreateError) return answerMovedCreate(pool, request, error);
  if (!isRefusal(error)) throw error;

  const method = request.req.method ?? "";
  if (method === "GET" || FILTERED_READS.has(request.route)) {
    const named = [...pathIds(request.params), ...queryIds(request.req)];
    const [first] = await locateMovedItems(pool, user, tenantId, named, true);
    if (first) throw new ItemMovedError(first[0], first[1]);
    throw error;
  }
  if (!FOLLOWING_ROUTES.has(request.route)) throw error;

  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === tenantId);
  if (!requested) {
    // The return committed while the request was in the space.
    const answer = await answerFromEndedSpace(pool, request, tenantId, execute);
    if (answer) return answer;
    throw error;
  }
  const source: TranslationSource = { place: requested };

  const subjects = subjectIds(request.route, request.params, request.body);
  const moved = await locateMovedItems(pool, user, tenantId, subjects, true);
  const [subject] = moved.values();
  if (subject) return follow(pool, request, source, subject, execute);

  const answer = await linkElsewhere(pool, request, requested, execute);
  if (answer) return answer;
  throw error;
}

/** An option or column key in the path, said as the target has it. */
function translateOptionKey(
  request: FollowedRequest,
  translation: RequestTranslation,
  params: Record<string, string>,
): void {
  const { id, key } = request.params;
  if (!id || !key || !request.route.includes("/api/properties/")) return;
  let decoded: string;
  try {
    decoded = decodeURIComponent(key);
  } catch (error) {
    // Left as sent: the route refuses a key that is badly encoded.
    if (error instanceof URIError) return;
    throw error;
  }
  const renamed = translation.optionKeys.get(id.toLowerCase())?.get(decoded);
  if (renamed !== undefined) params.key = encodeURIComponent(renamed);
}

/** A request to the space of a project that has come back to the user, answered in their personal tenant. */
export async function answerFromEndedSpace(
  pool: Pool,
  request: FollowedRequest,
  spaceId: string,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  const user = userOf(request.session);
  if (!(await isEndedProjectSpace(pool, user.userId, spaceId))) return null;
  const source: TranslationSource = { endedSpaceId: spaceId };
  const personal = personalPlace(user);
  const translation = await readRequestTranslation(pool, user, source, personal);
  const named = wholeIds(translateValue([request.params, request.body], translation.ids)).concat(
    queryIds(request.req).map((id) => translation.ids.get(id) ?? id),
  );
  // The item may have gone on to another shared project since.
  const onward = await locateMovedItems(pool, user, personal.tenantId, named, true);
  const method = request.req.method ?? "";
  if (method === "GET" || FILTERED_READS.has(request.route)) {
    const [elsewhere] = onward;
    if (elsewhere) throw new ItemMovedError(elsewhere[0], elsewhere[1]);
    // An item before a database or a view: a filtered query of a database is told about what its filter names.
    const [item] = await itemsHeldIn(pool, user, personal, named);
    const [home] = item === undefined ? await itemsHeldIn(pool, user, personal, named, true) : [item];
    if (home !== undefined) throw new ItemMovedError(home, personal);
    return null;
  }
  if (!FOLLOWING_ROUTES.has(request.route)) return null;
  const subjects = subjectIds(request.route, request.params, request.body).map((id) => translation.ids.get(id) ?? id);
  const target = subjects.map((id) => onward.get(id)).find((place) => place !== undefined) ?? personal;
  return follow(pool, request, source, target, execute);
}

/** The item a write is about: the one in its path, for a create the one it is put under, else one its body names. */
function subjectIds(route: string, params: Record<string, string>, body: unknown): string[] {
  if (route === CREATE_ROUTE) {
    return (
      relationsOf(body)
        .filter((relation) => CONTAINER_KEYS.has(relation.propertyKey))
        .flatMap((relation) => wholeIds(relation.targetItemIds))
        // Without a container the database itself may have moved with its host.
        .concat(pathIds(params))
    );
  }
  // An inline database is put under an item.
  if (route === "POST /api/databases") return isRecord(body) ? wholeIds(body.parentItemId) : [];
  // A view stays where it is; the item of its item route is the one that moves.
  const [first] = params.itemId === undefined ? pathIds(params) : wholeIds(params.itemId);
  return first === undefined ? wholeIds(body) : [first];
}

const initialRelationsSchema = z.array(z.strictObject({ propertyKey: z.string(), targetItemIds: z.array(z.string()) }));

function relationsOf(body: unknown): z.infer<typeof initialRelationsSchema> {
  const parsed = initialRelationsSchema.safeParse(isRecord(body) ? body.relations : undefined);
  return parsed.success ? parsed.data : [];
}

/** Runs the request in `target`, with the ids, keys and personal values as `target` has them. */
async function follow(
  pool: Pool,
  request: FollowedRequest,
  source: TranslationSource,
  target: TenantPlace,
  execute: ExecuteRoute,
): Promise<RouteAnswer> {
  const user = userOf(request.session);
  let space: SpaceAccess | undefined;
  request.res.setHeader(SPACE_HEADER, target.member ? target.tenantId : "personal");
  // A write of nothing but a project's areas is the member's own, as a place is, and needs no role that may write.
  const mayBeAreasOnly = isAreasShaped(request);
  if (target.member) {
    if (request.access === undefined) throw new ChokePointError(404, "not_found", "Not found");
    // A role that may not write is refused as for any request in the space.
    const access = mayBeAreasOnly ? "read" : request.access;
    space = await resolveSpaceIdentity(pool, request.session, target.tenantId, access);
  }
  const translation = await readRequestTranslation(pool, user, source, target);
  const { params, body: translated } = await renameColumns(pool, user, target, translation, {
    route: request.route,
    params: Object.fromEntries(
      Object.entries(request.params).map(([name, value]) => [name, translateText(value, translation.ids)]),
    ),
    body: translateValue(request.body, translation.ids),
  });
  translateOptionKey(request, translation, params);
  request.req.url = translateText(request.req.url ?? "/", translation.ids);
  let body = translated;
  const adapted = await adaptBody(pool, request, source, target, translation, params, body);
  body = adapted.body;
  const areasOnly = mayBeAreasOnly && adapted.areas !== undefined;
  // The item was no project of a space after all: its write needs the route's role.
  if (mayBeAreasOnly && !areasOnly && target.member && request.access !== undefined) {
    await resolveSpaceIdentity(pool, request.session, target.tenantId, request.access);
  }

  // The shared half of a write is committed before the personal one: a refused personal value leaves it done, and the
  // answer is the item as it was stored.
  const withPersonal = async (answer: RouteAnswer): Promise<RouteAnswer> => {
    if (Object.keys(adapted.personal).length === 0 || answer.status >= 300) return answer;
    // A series edit answers about the series; its members' values go on the series' current task.
    const series = request.route === SERIES_ROUTE;
    const itemId = series
      ? z.object({ currentInstanceId: z.uuid() }).parse(answer.body).currentInstanceId
      : z.object({ id: z.uuid() }).parse(answer.body).id;
    try {
      const written = await writePersonal(pool, user, target, itemId, adapted.personal);
      return { status: answer.status, body: series ? answer.body : written };
    } catch (error) {
      if (!isRefusal(error)) throw error;
      logger.warn({ itemId, errorName: error instanceof Error ? error.name : undefined }, "Personal values refused");
      return answer;
    }
  };
  const run = async (): Promise<RouteAnswer> => {
    if (areasOnly) return answerUnchanged(pool, user, target, params.id!, body);
    const settled = settlingPointers(pool, request, execute);
    if (adapted.personalOnly === undefined) return withPersonal(await settled(space, params, body));
    // No shared write checks the precondition, so the personal one does.
    return {
      status: 200,
      body: await writePersonal(pool, user, target, adapted.personalOnly, adapted.personal, ifVersionOf(body)),
    };
  };
  // The areas are written after the write in the space has succeeded.
  const withAreas = async (answer: RouteAnswer): Promise<RouteAnswer> => {
    if (adapted.areas === undefined || answer.status >= 300) return answer;
    const project = z.object({ id: z.uuid() }).parse(answer.body);
    const created = request.route === CREATE_ROUTE;
    await saveFollowedAreas(pool, user, target.tenantId, project.id, adapted.areas, { created });
    return answer;
  };
  const made = await actionItemTaskMadeThere(pool, request, user, source);
  if (made !== null) {
    // Answered from where the task is: the tenant asked, or the personal one for a space that ended.
    if ("place" in source) request.res.removeHeader(SPACE_HEADER);
    else request.res.setHeader(SPACE_HEADER, "personal");
    return { status: 200, body: { taskId: made } };
  }
  const write = async (): Promise<RouteAnswer> => {
    if (isKeyedCreate(request)) {
      const finished = await createWithPointers(pool, { ...request, params, body }, target, execute);
      if (finished) return withPersonal(finished);
    }
    try {
      return await withStoredResponses(pool, request, user, source, run);
    } catch (error) {
      if (!isRefusal(error)) throw error;
      // The subject is here now; what it names may still be in the tenant the request knows.
      const rewritten = { ...request, params, body };
      const linked = await linkElsewhere(pool, rewritten, target, execute);
      if (!linked) throw error;
      return withPersonal(linked);
    }
  };
  return withAreas(await write());
}

/** Whether the request writes the values of one item and names no value but a project's areas. */
function isAreasShaped({ route, body }: FollowedRequest): boolean {
  if (route !== PATCH_ROUTE || !isRecord(body) || !isRecord(body.properties)) return false;
  return Object.keys(body.properties).join() === "tags";
}

function ifVersionOf(body: unknown): string | undefined {
  const version = z
    .string()
    .optional()
    .safeParse(isRecord(body) ? body.ifVersion : undefined);
  if (!version.success) throw new ValidationError("'ifVersion' must be a string", { field: "ifVersion" });
  return version.data;
}

/** A write that leaves the item as it is, answered with the item; refused when it names another version of it. */
async function answerUnchanged(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  itemId: string,
  body: unknown,
): Promise<RouteAnswer> {
  const ifVersion = ifVersionOf(body);
  return inPlace(user, place, async () => {
    const item = await withTransaction(pool, async (client) => {
      const items = await getItemsByIdsIncludingDeleted(client, [itemId]);
      return (await projectPersonalValues(client, items))[0];
    });
    if (!item || item.deletedAt !== null) throw new NotFoundError(`Item ${itemId} not found`);
    if (ifVersion !== undefined && ifVersion !== item.version) {
      throw await conflictAsShown(
        pool,
        new ConflictError("Item was modified since ifVersion was read", { current: item }),
      );
    }
    return { status: 200, body: await toShownItemEnvelope(pool, item) };
  });
}

/**
 * The task of an action item that stayed where the request knows its transcript, when this is the request that makes
 * it: a task outside the project does not move with its transcript, and no second one is made of the same item.
 */
async function actionItemTaskMadeThere(
  pool: Pool,
  request: FollowedRequest,
  user: MovedItemUser,
  source: TranslationSource,
): Promise<string | null> {
  const { id, actionItemId } = request.params;
  if (request.route !== ACTION_ITEM_TASK_ROUTE) return null;
  if (id === undefined || actionItemId === undefined) return null;
  const place = "place" in source ? source.place : personalPlace(user);
  return inPlace(user, place, () => withTransaction(pool, (client) => findActionItemTask(client, id, actionItemId)));
}

/** An action whose answer was lost in the tenant it first ran in is answered from there, not done again. */
async function withStoredResponses(
  pool: Pool,
  request: FollowedRequest,
  user: MovedItemUser,
  source: TranslationSource,
  run: () => Promise<RouteAnswer>,
): Promise<RouteAnswer> {
  const key = request.req.headers["idempotency-key"];
  if (typeof key !== "string") return run();
  // A return brings the owner's stored responses home with it, under the hash the space gave them.
  const place = "place" in source ? source.place : personalPlace(user);
  const stored = await inPlace(user, place, () =>
    withTransaction(pool, (client) => listStoredResponses(client, user.userId, key)),
  );
  return runWithAdoptedResponses(stored, run);
}

async function adaptBody(
  pool: Pool,
  request: FollowedRequest,
  source: TranslationSource,
  target: TenantPlace,
  translation: RequestTranslation,
  params: Record<string, string>,
  body: unknown,
): Promise<{ body: unknown; personal: Record<string, unknown>; personalOnly?: string; areas?: readonly string[] }> {
  const unchanged = { body, personal: {} };
  const user = userOf(request.session);
  if (!isRecord(body)) return unchanged;
  if (request.route === SERIES_ROUTE && target.member !== null) {
    const fields = Object.entries(body);
    return {
      body: Object.fromEntries(fields.filter(([key]) => !SERIES_PERSONAL_FIELDS.has(key))),
      personal: Object.fromEntries(fields.filter(([key]) => SERIES_PERSONAL_FIELDS.has(key))),
    };
  }
  const field = request.route === PERSONAL_ROUTE ? "values" : "properties";
  const values = body[field];
  const writesValues = [CREATE_ROUTE, PATCH_ROUTE, PERSONAL_ROUTE].includes(request.route);
  if (!writesValues || !isRecord(values)) return unchanged;
  // A path id that is none is left to the route to refuse.
  if (!uuid.safeParse(params.id).success) return unchanged;
  const item = request.route === CREATE_ROUTE ? undefined : await itemOf(pool, user, target, params.id!);
  const databaseId = request.route === CREATE_ROUTE ? params.id! : item?.databaseId;
  if (databaseId === undefined) return unchanged;
  // A write that names an outdated version is refused by the write, so it brings no option before.
  const outdated =
    request.route === PATCH_ROUTE && typeof body.ifVersion === "string" && body.ifVersion !== item?.version;
  const { properties, personal, areas } = await adaptItemValues(
    pool,
    user,
    source,
    target,
    translation,
    databaseId,
    // The keys and option keys are the request's; only the ids inside them are translated already.
    values,
    { bringsOptions: !outdated },
  );
  if (request.route === PERSONAL_ROUTE) {
    // Areas are no personal values of the space: the route refuses them as it does any shared value.
    const kept = areas === undefined ? {} : { tags: areas };
    return { body: { ...body, values: { ...properties, ...personal, ...kept } }, personal: {} };
  }
  const adapted = { ...body, properties };
  if (request.route === PATCH_ROUTE && Object.keys(properties).length === 0 && Object.keys(personal).length > 0) {
    return { body: adapted, personal, personalOnly: params.id!, areas };
  }
  return { body: adapted, personal, areas };
}

function itemOf(pool: Pool, user: MovedItemUser, place: TenantPlace, itemId: string) {
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => (await getItemsByIdsIncludingDeleted(client, [itemId]))[0]),
  );
}

async function writePersonal(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  itemId: string,
  values: Record<string, unknown>,
  ifVersion?: string,
): Promise<unknown> {
  return inPlace(user, place, async () =>
    toShownItemEnvelope(pool, await writeOwnPersonalValues(pool, itemId, values, user.userId, ifVersion)),
  );
}

/** A repeated create whose item left the tenant answers that item. */
async function answerMovedCreate(pool: Pool, request: FollowedRequest, moved: MovedCreateError): Promise<RouteAnswer> {
  const user = userOf(request.session);
  const place = (await listPlaces(pool, user)).find((candidate) => candidate.tenantId === moved.spaceTenantId);
  if (!place || !(await itemsHeldIn(pool, user, place, [moved.itemId])).has(moved.itemId)) throw moved;
  const body = await inPlace(user, place, async () => {
    const item = await withTransaction(pool, async (client) => {
      const items = await getItemsByIdsIncludingDeleted(client, [moved.itemId]);
      return (await projectPersonalValues(client, items))[0];
    });
    return item ? toShownItemEnvelope(pool, item) : null;
  });
  if (body === null) throw moved;
  request.res.setHeader(SPACE_HEADER, place.member ? place.tenantId : "personal");
  if (request.route === ACTION_ITEM_TASK_ROUTE) return { status: 200, body: { taskId: moved.itemId } };
  return { status: 201, body };
}

export const SET_ROUTE = "PUT /api/items/:id/relations/:propertyKey";
const PUT_ROUTE = "PUT /api/items/:id/relations/:propertyKey/:targetItemId";
const DELETE_ROUTE = "DELETE /api/items/:id/relations/:propertyKey/:targetItemId";

/** The bodies the two relation writes take, as their routes check them. */
const setBodySchema = z.strictObject({ targetItemId: uuid, expectedTargetItemId: uuid.nullish() });
// A pointer takes no metadata: the rules an edge's metadata is checked by need both of its ends in one tenant.
const putBodySchema = z.strictObject({ metadata: z.strictObject({}).optional() });

/** A link from a space's item to the member's own, which only the owner of the shared project may make. */
function isAnothersLink(subject: TenantPlace, target: TenantPlace): boolean {
  return subject.member !== null && !target.member && subject.member.role !== "owner";
}

/** The link a relation write asks for, or `null` when the request is none a pointer can stand for. */
function linkAsked(request: FollowedRequest) {
  const { id: subjectId, propertyKey, targetItemId } = request.params;
  if (!uuid.safeParse(subjectId).success || !subjectId) return null;
  if (request.route === HOST_PUT_ROUTE || request.route === COMPLETE_ROUTE) {
    const { eventId } = request.params;
    if (!eventId || !uuid.safeParse(eventId).success) return null;
    const key = request.route === HOST_PUT_ROUTE ? "hostEvents" : "completedInEvent";
    return { subjectId, propertyKey: key, targetId: eventId, expected: undefined };
  }
  if (!propertyKey) return null;
  if (request.route === SET_ROUTE) {
    const body = setBodySchema.safeParse(request.body);
    if (!body.success) return null;
    const { targetItemId: targetId, expectedTargetItemId: expected } = body.data;
    return { subjectId, propertyKey, targetId, expected };
  }
  if (request.route !== PUT_ROUTE && request.route !== DELETE_ROUTE) return null;
  if (!targetItemId || !uuid.safeParse(targetItemId).success) return null;
  const body = putBodySchema.safeParse(request.body ?? {});
  if (!body.success) return null;
  return { subjectId, propertyKey, targetId: targetItemId, expected: undefined };
}

/**
 * A write whose subject stays while something it names is elsewhere: it leads to that item's copy in the subject's
 * tenant, or it becomes a pointer. `null` when it names nothing elsewhere or no pointer can hold what it asks.
 */
async function linkElsewhere(
  pool: Pool,
  request: FollowedRequest,
  subjectPlace: TenantPlace,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  const user = userOf(request.session);
  if (request.route === CREATE_ROUTE) return createWithPointers(pool, request, subjectPlace, execute);
  const asked = linkAsked(request);
  if (!asked) return null;
  const { subjectId, propertyKey, targetId, expected } = asked;
  const targetPlace = (await locateMovedItems(pool, user, subjectPlace.tenantId, [targetId])).get(targetId);
  if (!targetPlace) return null;

  const translation = await readRequestTranslation(pool, user, { place: targetPlace }, subjectPlace);
  if (translation.ids.has(targetId.toLowerCase())) {
    return follow(pool, request, { place: targetPlace }, subjectPlace, (space, params, body) =>
      execute(subjectPlace.member ? space : undefined, params, body),
    );
  }

  // A thread's link to a shared project has its own route, which puts the thread's source in the space.
  if (propertyKey === "project" && targetPlace.member && (await isThread(pool, user, subjectPlace, subjectId))) {
    throw new ConflictError("A thread is added to a shared project by its own route", undefined, "item_link_elsewhere");
  }
  if (isAnothersLink(subjectPlace, targetPlace)) return null;
  // What a disabled app module hides takes no pointer and gives none up, as its route refuses it.
  if (!(await itemsHeldIn(pool, user, subjectPlace, [subjectId])).has(subjectId.toLowerCase())) return null;

  const pointer: PointerEdgeRequest = {
    subjectId,
    subject: subjectPlace,
    targetId,
    target: targetPlace,
    propertyKey,
  };
  if (request.route === DELETE_ROUTE) {
    const removed = await removePointerEdge(pool, user, pointer);
    return removed ? { status: 200, body: toRelationEnvelope(removed) } : null;
  }
  if (request.route === COMPLETE_ROUTE) {
    const body = closingBodySchema.safeParse(request.body ?? {});
    if (!body.success) return null;
    const tasks = await completeTaskInMovedEvent(pool, user, pointer, body.data.status ?? "done");
    return tasks === null ? null : { status: 200, body: tasks };
  }
  // A trashed subject takes no link, as its route refuses it.
  const subject = await itemOf(pool, user, subjectPlace, subjectId);
  if (subject?.deletedAt !== null) return null;
  const { databaseId } = subject;
  const pointable = await canPoint(pool, user, subjectPlace, databaseId, propertyKey, targetPlace, targetId);
  // A property of a system process is written by its own routes alone.
  if (!pointable || (pointable.system && request.route !== HOST_PUT_ROUTE)) return null;
  if (request.route === HOST_PUT_ROUTE) return putHostEventPointer(pool, user, pointer);
  if (request.route === SET_ROUTE) return setPointer(pool, request, pointer, expected, execute);
  // Adding replaces nothing, as for an edge.
  const full = () =>
    new CardinalityViolationError("The relation holds its only target already", {
      field: propertyKey,
      code: "cardinalityViolation",
    });
  const edge = await writePointerEdge(
    pool,
    user,
    pointer,
    {},
    (held, single) => {
      if (single && held.some((other) => other.itemId !== targetId)) throw full();
    },
    full,
  );
  return edge ? { status: 200, body: toRelationEnvelope(edge) } : null;
}

/** A task put into an Event that left: a pointer with the time it was added, and the events the task still has. */
async function putHostEventPointer(pool: Pool, user: MovedItemUser, pointer: PointerEdgeRequest) {
  const edge = await writePointerEdge(pool, user, pointer, { addedAt: new Date().toISOString() });
  if (!edge) return null;
  const body = await inPlace(user, pointer.subject, () =>
    withTransaction(pool, (client) => readTaskHostEvents(client, pointer.subjectId)),
  );
  return { status: 200, body };
}

const closingBodySchema = z.strictObject({ status: z.enum(["done", "wontDo"]).optional() });

/**
 * A create that links to items elsewhere links to their copies where the subject's tenant has them; for the others it
 * makes its item without them and then points at them.
 */
async function createWithPointers(
  pool: Pool,
  request: FollowedRequest,
  place: TenantPlace,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  const user = userOf(request.session);
  const body = request.body;
  if (!isRecord(body)) return null;
  const relations = relationsOf(body);
  const moved = await locateMovedItems(
    pool,
    user,
    place.tenantId,
    relations.flatMap((r) => r.targetItemIds),
  );
  if (moved.size === 0) return null;
  // A person, company or file the asked tenant has a copy of is linked to the copy, as an edge.
  const copies = new Map<string, string>();
  for (const [targetId, target] of moved) {
    const { ids } = await readRequestTranslation(pool, user, { place: target }, place);
    const copy = ids.get(targetId.toLowerCase());
    if (copy === undefined) continue;
    copies.set(targetId, copy);
    moved.delete(targetId);
  }
  // Everything is checked before the item is made: a link no pointer can hold refuses the whole create.
  for (const relation of relations) {
    for (const targetId of relation.targetItemIds) {
      const target = moved.get(targetId);
      if (!target) continue;
      if (place.member && target.member) {
        throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
      }
      if (isAnothersLink(place, target)) return null;
      const databaseId = request.params.id ?? "";
      const pointable = await canPoint(pool, user, place, databaseId, relation.propertyKey, target, targetId);
      // A pointer passes no check of the create itself, so a second target of a single-valued relation is refused here.
      const named = relations.filter((r) => r.propertyKey === relation.propertyKey).flatMap((r) => r.targetItemIds);
      if (!pointable || pointable.system || (pointable.single && named.length > 1)) return null;
    }
  }
  const kept = relations
    .map((r) => ({
      ...r,
      targetItemIds: r.targetItemIds.filter((id) => !moved.has(id)).map((id) => copies.get(id) ?? id),
    }))
    .filter((r) => r.targetItemIds.length > 0);
  const answer = await execute(await spaceAccessOf(pool, request, place), request.params, { ...body, relations: kept });
  const item = z.object({ id: z.uuid(), deletedAt: z.string().nullish() }).parse(answer.body);
  const itemId = item.id;
  // A repeat may replay an item that was trashed since, which takes no link.
  if (item.deletedAt) return answer;
  const written: string[] = [];
  for (const relation of relations) {
    for (const targetId of relation.targetItemIds) {
      const target = moved.get(targetId);
      if (!target) continue;
      // A repeat leaves a single-valued relation that leads elsewhere by now as it is.
      const taken = new CardinalityViolationError("The relation holds its only target already", {
        field: relation.propertyKey,
        code: "cardinalityViolation",
      });
      let pointed: Awaited<ReturnType<typeof writePointerEdge>>;
      try {
        pointed = await writePointerEdge(
          pool,
          user,
          { subjectId: itemId, subject: place, targetId, target, propertyKey: relation.propertyKey },
          {},
          (held, single) => {
            if (single && held.some((other) => other.itemId !== targetId)) throw taken;
          },
          () => taken,
        );
      } catch (error) {
        if (error !== taken) throw error;
        continue;
      }
      if (pointed) {
        written.push(pointed.id);
        continue;
      }
      // The target left after the check above: the create is refused as for a missing one, its pointers are taken back
      // and its item goes to the trash.
      await removePointers(pool, user, written);
      await inPlace(user, place, () =>
        createChokePoint(pool).softDeleteItem(request.params.id ?? "", itemId, user.userId, { writerKind: "user" }),
      );
      throw new ValidationError("Relation target does not exist", {
        field: relation.propertyKey,
        code: "targetNotFound",
      });
    }
  }
  return answer;
}
