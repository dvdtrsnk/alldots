// The writes of pointers that stand beside an edge of the request's own tenant: a relation set elsewhere, and the
// routes that take a pointer's place or remove it.
import type { Pool } from "pg";
import { z } from "zod";
import {
  type OwnPointers,
  CardinalityViolationError,
  listPointerRivals,
  runRefusingPointerRivals,
  locateMovedItems,
  removePointers,
  ConflictError,
  ChokePointError,
  personalPlace,
  getDatabaseByModuleId,
  getItemById,
  inPlace,
  THREADS_MODULE_ID,
  withTransaction,
  type MovedItemUser,
  readOwnPointers,
  removePointerEdge,
  resolveSpaceIdentity,
  writePointerEdge,
  setOwnPointerEdge,
  type PointerEdgeRequest,
  type TenantPlace,
} from "@alldots/data";
import { toRelationEnvelope } from "./relationEnvelope.js";

import {
  SET_ROUTE,
  isRecord,
  userOf,
  type ExecuteRoute,
  type FollowedRequest,
  type RouteAnswer,
} from "./movedItems.js";

const uuid = z.uuid();
const PUT_ROUTE = "PUT /api/items/:id/relations/:propertyKey/:targetItemId";
const HOST_DELETE_ROUTE = "DELETE /api/tasks/:id/host-events/:eventId";
const HOST_CLEAR_ROUTE = "DELETE /api/tasks/:id/host-events";

/**
 * A single-valued relation set elsewhere: the pointer is written first and the edge the item has is cleared after it,
 * so that no failure loses both. Stopped between the two, both exist until the request is repeated. A refused clear
 * takes back the pointer this request wrote.
 */
export async function setPointer(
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
  if (!subject.member) {
    // A repeat of a set that already leads there has nothing left to expect.
    const own = before.targetIds.includes(targetId.toLowerCase()) ? undefined : expected;
    const written = await setOwnPointerEdge(pool, user, pointer, own);
    return written ? { status: 200, body: toRelationEnvelope(written) } : null;
  }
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
  if (request.route === HOST_DELETE_ROUTE || request.route === HOST_CLEAR_ROUTE) {
    return removingHostEventPointers(pool, request, execute);
  }
  if (request.route === PUT_ROUTE) return refusingSecondTargets(pool, request, execute);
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
    // The own write of a person's item releases its pointers and checks the precondition against them itself.
    if (!subject.member) return execute(space, params, body);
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

/** A route that adds an edge does not add it beside a pointer to another item of a relation that holds one. */
function refusingSecondTargets(pool: Pool, request: FollowedRequest, execute: ExecuteRoute): ExecuteRoute {
  return async (space, params, body) => {
    const { id, propertyKey, targetItemId } = params;
    if (!id || !uuid.safeParse(id).success || !propertyKey || !uuid.safeParse(targetItemId).success || !targetItemId) {
      return execute(space, params, body);
    }
    const user = userOf(request.session);
    const subject: TenantPlace = space
      ? { tenantId: space.identity.tenantId, member: space.member }
      : personalPlace(user);
    const rivals = await listPointerRivals(pool, user, subject, id, propertyKey, targetItemId);
    // A pointer to an item that is gone holds nothing.
    if (rivals.length > 0 && (await locateMovedItems(pool, user, subject.tenantId, rivals, true)).size > 0) {
      throw new CardinalityViolationError("The relation holds its only target already", {
        field: propertyKey,
        code: "cardinalityViolation",
      });
    }
    const added = { subjectId: id, targetId: targetItemId, gone: new Set(rivals) };
    return runRefusingPointerRivals(added, () => execute(space, params, body));
  };
}

/** A route that takes a task out of events also deletes the pointers that say it is in them. */
function removingHostEventPointers(pool: Pool, request: FollowedRequest, execute: ExecuteRoute): ExecuteRoute {
  return async (space, params, body) => {
    const { id, eventId } = params;
    if (!id || !uuid.safeParse(id).success) return execute(space, params, body);
    const user = userOf(request.session);
    const subject: TenantPlace = space
      ? { tenantId: space.identity.tenantId, member: space.member }
      : personalPlace(user);
    const pointers = await readOwnPointers(pool, user, subject, id, "hostEvents");
    const answer = await execute(space, params, body);
    if (answer.status < 300) await pointers.remove(null, eventId);
    return answer;
  };
}

export async function spaceAccessOf(pool: Pool, request: FollowedRequest, place: TenantPlace) {
  if (!place.member || request.access === undefined) return undefined;
  return resolveSpaceIdentity(pool, request.session, place.tenantId, request.access);
}

export function isThread(pool: Pool, user: MovedItemUser, place: TenantPlace, itemId: string): Promise<boolean> {
  return inPlace(user, place, () =>
    withTransaction(pool, async (client) => {
      const threads = await getDatabaseByModuleId(client, THREADS_MODULE_ID);
      return threads !== null && (await getItemById(client, threads.id, itemId)) !== null;
    }),
  );
}
