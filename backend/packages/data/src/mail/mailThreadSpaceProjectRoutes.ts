// How the owner of a space keeps a mail thread next to a project of that space: `PUT` and `DELETE
// /api/mail/threads/:threadId/space-project`, in the personal form only. The thread and its link stay in the user's
// personal tenant and no member of the space is told of them.
import type { Pool } from "pg";
import { z } from "zod";
import { runDetachedAsSystem, runInSpace } from "@alldots/shared";
import {
  requireUuidParam,
  type CustomRouteResult,
  type RouteBody,
  type RouteParams,
  type RouteUser,
} from "../customRoute.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { findProjectVisibleToPerson } from "../scheduler/heartbeatRunScope.js";
import { assertOwnerRole, getActiveSpaceMembership, requireActiveSpaceOwner } from "../tenancy/membershipsStore.js";
import { announceMailThreadChanged, resolveMailThreadForAction } from "./mailThreadActions.js";
import {
  deleteMailThreadSpaceLink,
  readMailThreadSpaceProjects,
  setMailThreadSpaceLink,
  type MailThreadSpaceProject,
} from "./mailThreadSpaceLinksStore.js";

export interface MailThreadSpaceProjectBody {
  /** The live thread: a merged-away id is answered with its target. */
  threadId: string;
  spaceProject: MailThreadSpaceProject | null;
}

/**
 * Checks the target in the space, entered as its active owner in a transaction of its own: 404 for a space the user is
 * no active member of, 403 `space_owner_required` for another member, 400 for a project that is no live one of it.
 */
async function requireOwnedSpaceProject(pool: Pool, userId: string, target: MailThreadSpaceProject): Promise<void> {
  await requireActiveSpaceOwner(pool, target.spaceId, userId);
  const project = await runDetachedAsSystem("mail-thread-space-project", () =>
    runInSpace(target.spaceId, { userId, role: "owner", ownerOnly: true }, () =>
      withTransaction(pool, (client) => findProjectVisibleToPerson(client, target.projectId)),
    ),
  );
  if (project === null)
    throw new ValidationError("'projectId' must be a live project of the space", { field: "projectId" });
}

const bodySchema = z.strictObject({ spaceId: z.uuid(), projectId: z.uuid() });

/**
 * Sets the thread's one link or replaces it; the same link again changes nothing. The project is checked in the space
 * first, then one transaction of the personal tenant takes the mail-thread guard, resolves the thread, holds the
 * membership `FOR SHARE` and writes the link. A project trashed between the two is linked all the same, as one trashed
 * later stays linked.
 */
export function createMailThreadSpaceProjectSetRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteBody & RouteUser): Promise<CustomRouteResult<MailThreadSpaceProjectBody>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const parsed = bodySchema.safeParse(ctx.body);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      throw new ValidationError("The body must be { spaceId, projectId }", {
        field: typeof field === "string" ? field : "body",
      });
    }
    const target = parsed.data;
    const userId = ctx.identity.user.id;
    await requireOwnedSpaceProject(pool, userId, target);
    const body = await withTransaction(pool, async (client) => {
      const threadId = await resolveMailThreadForAction(client, requestedThreadId);
      const membership = await getActiveSpaceMembership(client, target.spaceId, userId, { lock: "share" });
      if (membership === null) throw new NotFoundError("Not found");
      assertOwnerRole(membership.role);
      if (await setMailThreadSpaceLink(client, threadId, target)) announceMailThreadChanged(client, threadId);
      const spaceProjects = await readMailThreadSpaceProjects(client, [threadId]);
      return { threadId, spaceProject: spaceProjects.get(threadId) ?? null };
    });
    return { status: 200, body };
  };
}

/** Removes the thread's link, one to a space the user no longer owns included; without a link it changes nothing. */
export function createMailThreadSpaceProjectClearRouteHandler(pool: Pool) {
  return async (ctx: RouteParams): Promise<CustomRouteResult<MailThreadSpaceProjectBody>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const threadId = await withTransaction(pool, async (client) => {
      const threadId = await resolveMailThreadForAction(client, requestedThreadId);
      if (await deleteMailThreadSpaceLink(client, threadId)) announceMailThreadChanged(client, threadId);
      return threadId;
    });
    return { status: 200, body: { threadId, spaceProject: null } };
  };
}
