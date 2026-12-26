// A request that comes after its item moved between the user's personal tenant and a space: a read is told where the
// item is, a write follows it. Only a session user is asked about, and only their own tenants are searched.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import {
  type OwnPointers,
  adaptItemValues,
  canPoint,
  CardinalityViolationError,
  isHeldByEdge,
  removePointers,
  ConflictError,
  createChokePoint,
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
  personalPlace,
  projectPersonalValues,
  readOwnPointers,
  readRequestTranslation,
  removePointerEdge,
  resolveSpaceIdentity,
  runWithAdoptedResponses,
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
import { authenticateRequest } from "../authHandler.js";
import { authenticateSpaceSession } from "./requestScope.js";
import { toItemEnvelopeWithBlobs } from "./itemEnvelope.js";
import { toRelationEnvelope } from "./relationEnvelope.js";
import { logger } from "../logger.js";

/** The header of an answer another tenant than the asked one gave: the space's id, or `personal`. */
export const SPACE_HEADER = "X-Alldots-Space";

type SpaceAccess = Awaited<ReturnType<typeof resolveSpaceIdentity>>;

/**
 * What each writing route that names an item does when the item is not in the tenant asked: `follows` it, or `stays`
 * because what it names never leaves its owner's personal tenant or is no item at all. A test fails for a writing
 * route that is in neither list.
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
  "PATCH /api/heartbeats/:id",
  "POST /api/heartbeats/:id/trigger",
  "POST /api/agent-guidance-drift/:id/resolve",
  "POST /api/push-subscriptions",
  "POST /api/push-subscriptions/:id/revoke",
  "PATCH /api/notification-preferences",
  "PATCH /api/app-preferences",
  "PATCH /api/app-modules",
  "PUT /api/journal/periods/:type/:period/doc",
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
  "POST /api/items/count",
]);

/** The relation properties of a new item that name what it is put under. */
const CONTAINER_KEYS: ReadonlySet<string> = new Set(["project", "parent"]);

const CREATE_ROUTE = "POST /api/databases/:id/items";
const ACTION_ITEM_TASK_ROUTE = "POST /api/transcripts/:id/action-items/:actionItemId/task";
const PATCH_ROUTE = "PATCH /api/items/:id";
const PERSONAL_ROUTE = "PUT /api/items/:id/personal";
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
]);

const uuid = z.uuid();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function uuidsIn(value: unknown): string[] {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return (text.match(UUID) ?? []).map((id) => id.toLowerCase());
}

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

function userOf(session: AuthenticatedIdentity): MovedItemUser {
  return { userId: session.user.id, personalTenantId: session.tenantId };
}

/** The errors by which a route says that something the request names is not there. */
function isRefusal(error: unknown): boolean {
  if (error instanceof ChokePointError) return error.code === "not_found" || error.code === "validation_failed";
  return error instanceof Error && "code" in error && error.code === "23503";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pathIds(params: Record<string, string>): string[] {
  return wholeIds(Object.values(params));
}

function queryIds(req: IncomingMessage): string[] {
  const values = [...new URL(req.url ?? "/", "http://localhost").searchParams.values()];
  return wholeIds(values.flatMap((value) => value.split(",")));
}

/** Refuses a read whose query or filter names an item that another tenant of the user holds. */
async function assertFilterNotMoved(pool: Pool, request: FollowedRequest, tenantId: string): Promise<void> {
  if (request.req.method !== "GET" && !FILTERED_READS.has(request.route)) return;
  // A query that names a space itself, as a mail view of a shared project, asks about that space.
  if (new URL(request.req.url ?? "/", "http://localhost").searchParams.has("spaceId")) return;
  const named = [...wholeIds(request.body), ...queryIds(request.req)];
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
    const [home] = await itemsHeldIn(pool, user, personal, named, true);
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

const initialRelationsSchema = z.array(z.object({ propertyKey: z.string(), targetItemIds: z.array(z.string()) }));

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
  if (target.member) {
    if (request.access === undefined) throw new ChokePointError(404, "not_found", "Not found");
    // A role that may not write is refused as for any request in the space.
    space = await resolveSpaceIdentity(pool, request.session, target.tenantId, request.access);
  }
  const translation = await readRequestTranslation(pool, user, source, target);
  const params = Object.fromEntries(
    Object.entries(request.params).map(([name, value]) => [name, translateText(value, translation.ids)]),
  );
  translateOptionKey(request, translation, params);
  request.req.url = translateText(request.req.url ?? "/", translation.ids);
  let body = translateValue(request.body, translation.ids);
  const adapted = await adaptBody(pool, request, source, target, translation, params, body);
  body = adapted.body;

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
    const settled = settlingPointers(pool, request, execute);
    if (adapted.personalOnly === undefined) return withPersonal(await settled(space, params, body));
    return { status: 200, body: await writePersonal(pool, user, target, adapted.personalOnly, adapted.personal) };
  };
  const made = await actionItemTaskMadeThere(pool, request, user, source);
  if (made !== null) {
    // Answered from where the task is: the tenant asked, or the personal one for a space that ended.
    if ("place" in source) request.res.removeHeader(SPACE_HEADER);
    else request.res.setHeader(SPACE_HEADER, "personal");
    return { status: 200, body: { taskId: made } };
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
): Promise<{ body: unknown; personal: Record<string, unknown>; personalOnly?: string }> {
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
  const databaseId = request.route === CREATE_ROUTE ? params.id! : await databaseOfItem(pool, user, target, params.id!);
  if (databaseId === undefined) return unchanged;
  const { properties, personal } = await adaptItemValues(
    pool,
    user,
    source,
    target,
    translation,
    databaseId,
    // The keys and option keys are the request's; only the ids inside them are translated already.
    values,
  );
  if (request.route === PERSONAL_ROUTE)
    return { body: { ...body, values: { ...properties, ...personal } }, personal: {} };
  const adapted = { ...body, properties };
  if (request.route === PATCH_ROUTE && Object.keys(properties).length === 0 && Object.keys(personal).length > 0) {
    return { body: adapted, personal, personalOnly: params.id! };
  }
  return { body: adapted, personal };
}

function databaseOfItem(pool: Pool, user: MovedItemUser, place: TenantPlace, itemId: string) {
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => (await getItemsByIdsIncludingDeleted(client, [itemId]))[0]?.databaseId),
  );
}

async function writePersonal(
  pool: Pool,
  user: MovedItemUser,
  place: TenantPlace,
  itemId: string,
  values: Record<string, unknown>,
): Promise<unknown> {
  return inPlace(user, place, async () =>
    toItemEnvelopeWithBlobs(pool, await writeOwnPersonalValues(pool, itemId, values, user.userId)),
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
    return item ? toItemEnvelopeWithBlobs(pool, item) : null;
  });
  if (body === null) throw moved;
  request.res.setHeader(SPACE_HEADER, place.member ? place.tenantId : "personal");
  if (request.route === ACTION_ITEM_TASK_ROUTE) return { status: 200, body: { taskId: moved.itemId } };
  return { status: 201, body };
}

const SET_ROUTE = "PUT /api/items/:id/relations/:propertyKey";
const PUT_ROUTE = "PUT /api/items/:id/relations/:propertyKey/:targetItemId";
const DELETE_ROUTE = "DELETE /api/items/:id/relations/:propertyKey/:targetItemId";

/** The bodies the two relation writes take, as their routes check them. */
const setBodySchema = z.strictObject({ targetItemId: uuid, expectedTargetItemId: uuid.nullish() });
// A pointer takes no metadata: the rules an edge's metadata is checked by need both of its ends in one tenant.
const putBodySchema = z.strictObject({ metadata: z.strictObject({}).optional() });

/** The link a relation write asks for, or `null` when the request is none a pointer can stand for. */
/** A link from a space's item to the member's own, which only the owner of the shared project may make. */
function isAnothersLink(subject: TenantPlace, target: TenantPlace): boolean {
  return subject.member !== null && !target.member && subject.member.role !== "owner";
}

function linkAsked(request: FollowedRequest) {
  const { id: subjectId, propertyKey, targetItemId } = request.params;
  if (!uuid.safeParse(subjectId).success || !subjectId || !propertyKey) return null;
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

  if (isAnothersLink(subjectPlace, targetPlace)) return null;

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
  const databaseId = await databaseOfItem(pool, user, subjectPlace, subjectId);
  if (databaseId === undefined) return null;
  if (!(await canPoint(pool, user, subjectPlace, databaseId, propertyKey, targetPlace, targetId))) return null;
  if (request.route === SET_ROUTE) return setPointer(pool, request, pointer, expected, execute);
  // Adding replaces nothing, as for an edge.
  const full = () =>
    new CardinalityViolationError("The relation holds its only target already", {
      field: propertyKey,
      code: "cardinalityViolation",
    });
  if (await isHeldByEdge(pool, user, subjectPlace, databaseId, subjectId, propertyKey)) throw full();
  const edge = await writePointerEdge(pool, user, pointer, {}, (held, single) => {
    if (single && held.some((other) => other.itemId !== targetId)) throw full();
  });
  return edge ? { status: 200, body: toRelationEnvelope(edge) } : null;
}

/**
 * A single-valued relation set elsewhere: the pointer is written first and the edge the item has is cleared after it,
 * so that no failure loses both. Stopped between the two, both exist until the request is repeated. A refused clear
 * takes back the pointer this request wrote.
 */
async function setPointer(
  pool: Pool,
  request: FollowedRequest,
  pointer: PointerEdgeRequest,
  expected: string | null | undefined,
  execute: ExecuteRoute,
): Promise<RouteAnswer | null> {
  const { subject, subjectId, propertyKey, target, targetId } = pointer;
  // Refused whole, with no pointer written and the edge the item has left as it is.
  if (subject.member && target.member) {
    throw new ConflictError("Shared projects cannot be linked", undefined, "item_link_elsewhere");
  }
  const user = userOf(request.session);
  const before = await readOwnPointers(pool, user, subject, subjectId, propertyKey);
  if (typeof expected === "string" && !isWhereExpected(before, expected, targetId)) throw unexpectedTarget();
  let replaced: string[] = [];
  const edge = await writePointerEdge(pool, user, pointer, {}, (held) => {
    const others = held.filter((other) => other.itemId !== targetId);
    // A pointer another request wrote since the precondition was checked.
    if (typeof expected === "string" && others.some((other) => !before.targetIds.includes(other.itemId))) {
      throw unexpectedTarget();
    }
    replaced = others.map((other) => other.id);
  });
  if (!edge) return null;
  const takeBack = async () => {
    if (!before.targetIds.includes(targetId.toLowerCase())) await removePointerEdge(pool, user, pointer);
  };
  const asked = typeof expected === "string" ? heldByEdge(before, expected) : expected;
  let cleared: RouteAnswer;
  try {
    const space = await spaceAccessOf(pool, request, subject);
    cleared = await execute(space, request.params, {
      targetItemId: null,
      ...(asked === undefined ? {} : { expectedTargetItemId: asked }),
    });
  } catch (error) {
    if (error instanceof ChokePointError) await takeBack();
    throw error;
  }
  if (cleared.status >= 300) {
    await takeBack();
    return cleared;
  }
  await removePointers(pool, user, replaced);
  return { status: 200, body: toRelationEnvelope(edge) };
}

/**
 * Whether the relation leads where the request saw it: its edge or a pointer leads there, or already to what the
 * request sets. Without a pointer the route's own write decides.
 */
function isWhereExpected(pointers: OwnPointers, expected: string, targetId: string | null): boolean {
  if (pointers.targetIds.length === 0) return true;
  const led = [...pointers.targetIds, ...(pointers.edgeTargetId === null ? [] : [pointers.edgeTargetId])];
  return led.includes(expected.toLowerCase()) || (targetId !== null && led.includes(targetId.toLowerCase()));
}

/**
 * The precondition the route checks under its own lock: one a pointer meets is nowhere in this tenant, so the route is
 * asked for the edge that was read beside it.
 */
function heldByEdge(pointers: OwnPointers, expected: string): string | null {
  return pointers.targetIds.includes(expected.toLowerCase()) ? pointers.edgeTargetId : expected;
}

function unexpectedTarget(): ConflictError {
  return new ConflictError("Relation target is not the expected one", undefined, "version_conflict");
}

/**
 * The route of a single-valued relation set, which also takes the place of the relation's pointer: clearing or setting
 * the relation removes it, and a precondition that names where it led holds. Any other route runs as it is.
 */
export function settlingPointers(pool: Pool, request: FollowedRequest, execute: ExecuteRoute): ExecuteRoute {
  if (request.route !== SET_ROUTE) return execute;
  return async (space, params, body) => {
    const subjectId = params.id;
    const { propertyKey } = params;
    if (!subjectId || !uuid.safeParse(subjectId).success || !propertyKey || !isRecord(body)) {
      return execute(space, params, body);
    }
    const { targetItemId, expectedTargetItemId } = body;
    if (targetItemId === undefined) return execute(space, params, body);
    const user = userOf(request.session);
    const subject: TenantPlace = space
      ? { tenantId: space.identity.tenantId, member: space.member }
      : personalPlace(user);
    const pointers = await readOwnPointers(pool, user, subject, subjectId, propertyKey);
    const targetId = typeof targetItemId === "string" ? targetItemId : null;
    const expected = typeof expectedTargetItemId === "string" ? expectedTargetItemId : undefined;
    if (expected !== undefined && !isWhereExpected(pointers, expected, targetId)) throw unexpectedTarget();
    const answer = await execute(
      space,
      params,
      expected === undefined ? body : { ...body, expectedTargetItemId: heldByEdge(pointers, expected) },
    );
    if (answer.status < 300) await pointers.remove(targetId);
    return answer;
  };
}

async function spaceAccessOf(pool: Pool, request: FollowedRequest, place: TenantPlace) {
  if (!place.member || request.access === undefined) return undefined;
  return resolveSpaceIdentity(pool, request.session, place.tenantId, request.access);
}

/** A create that links to items elsewhere makes its item without them and then points at them. */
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
    const copy = (await readRequestTranslation(pool, user, { place: target }, place)).ids.get(targetId);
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
      if (!(await canPoint(pool, user, place, databaseId, relation.propertyKey, target, targetId))) return null;
    }
  }
  const kept = relations
    .map((r) => ({
      ...r,
      targetItemIds: r.targetItemIds.filter((id) => !moved.has(id)).map((id) => copies.get(id) ?? id),
    }))
    .filter((r) => r.targetItemIds.length > 0);
  const answer = await execute(await spaceAccessOf(pool, request, place), request.params, { ...body, relations: kept });
  const itemId = z.object({ id: z.uuid() }).parse(answer.body).id;
  const written: string[] = [];
  for (const relation of relations) {
    for (const targetId of relation.targetItemIds) {
      const target = moved.get(targetId);
      if (!target) continue;
      const pointed = await writePointerEdge(
        pool,
        user,
        { subjectId: itemId, subject: place, targetId, target, propertyKey: relation.propertyKey },
        {},
      );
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

/**
 * Runs an upload that names no item, refused with `error` for the space of a project that has come back to the user,
 * in their personal tenant.
 */
export async function uploadFromEndedSpace(
  pool: Pool,
  page: Omit<PageRequest, "itemId">,
  error: unknown,
  upload: (userId: string) => Promise<void>,
): Promise<void> {
  if (!isRefusal(error) || page.spaceId === undefined) throw error;
  const user = userOf(await authenticateSpaceSession(pool, page.req));
  if (!(await isEndedProjectSpace(pool, user.userId, page.spaceId))) throw error;
  page.res.setHeader(SPACE_HEADER, "personal");
  await inPlace(user, personalPlace(user), () => upload(user.userId));
}

/** A request for the page of one item, by a session user. */
export interface PageRequest {
  req: IncomingMessage;
  res: ServerResponse;
  spaceId: string | undefined;
  itemId: string;
}

/** Where the page's item lives when the tenant the request names does not have it. */
async function movedPage(pool: Pool, page: PageRequest) {
  // A malformed id was refused as such and names nothing to look for.
  if (!uuid.safeParse(page.itemId).success) return null;
  const itemId = page.itemId.toLowerCase();
  // In the space form a run credential is no session and stays the unknown-space 404.
  const session = await (page.spaceId === undefined
    ? authenticateRequest(pool, page.req)
    : authenticateSpaceSession(pool, page.req));
  const user = userOf(session);
  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === (page.spaceId ?? session.tenantId));
  if (requested) {
    const target = (await locateMovedItems(pool, user, requested.tenantId, [itemId])).get(itemId);
    return { session, user, requested, source: { place: requested }, target };
  }
  if (page.spaceId === undefined || !(await isEndedProjectSpace(pool, user.userId, page.spaceId))) return null;
  const personal = personalPlace(user);
  const onward = (await locateMovedItems(pool, user, personal.tenantId, [itemId])).get(itemId);
  const home = onward ?? ((await itemsHeldIn(pool, user, personal, [itemId])).size > 0 ? personal : undefined);
  return { session, user, requested: undefined, source: { endedSpaceId: page.spaceId }, target: home };
}

/** Throws where the item of a page that could not be read has gone, or `error` when nothing explains it. */
export async function refuseMovedPage(pool: Pool, page: PageRequest, error: unknown): Promise<never> {
  if (!isRefusal(error)) throw error;
  const moved = await movedPage(pool, page);
  if (moved?.target) throw new ItemMovedError(page.itemId, moved.target);
  throw error;
}

/**
 * Runs a refused page write again where its item is, or, when the item is where the request says, with the links of
 * `markdown` to people, companies and files turned into the copies that tenant has.
 */
export async function writeMovedPage<T>(
  pool: Pool,
  page: PageRequest,
  error: unknown,
  /** Reads the request's text, only once something of the user's explains the refusal. */
  readMarkdown: () => Promise<string>,
  /** `work` runs as `userId` in the tenant the page is in. */
  write: (userId: string, work: <R>(run: () => Promise<R>) => Promise<R>, markdown: string) => Promise<T>,
): Promise<T> {
  if (!isRefusal(error)) throw error;
  const moved = await movedPage(pool, page);
  if (!moved) throw error;
  const { session, user, requested, source, target } = moved;
  const subjectPlace = target ?? requested;
  if (!subjectPlace) throw error;
  const markdown = await readMarkdown();

  let translated = markdown;
  if (!target) {
    const named = await locateMovedItems(pool, user, subjectPlace.tenantId, uuidsIn(markdown));
    for (const place of new Set(named.values())) {
      const { ids } = await readRequestTranslation(pool, user, { place }, subjectPlace);
      translated = translateText(translated, ids);
    }
    if (translated === markdown) throw error;
  }
  page.res.setHeader(SPACE_HEADER, subjectPlace.member ? subjectPlace.tenantId : "personal");
  if (subjectPlace.member) await resolveSpaceIdentity(pool, session, subjectPlace.tenantId, "write");
  if (target) {
    translated = translateText(markdown, (await readRequestTranslation(pool, user, source, target)).ids);
  }
  return write(user.userId, (run) => inPlace(user, subjectPlace, run), translated);
}
