// How a member keeps a mail thread in a project of a space: `PUT` and `DELETE
// /api/mail/threads/:threadId/space-project`, in the personal form only. The thread and its links stay in the user's
// personal tenant; what the members of the space see is the copy `mail/sharedMail/` keeps there.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import {
  requireUuidParam,
  type CustomRouteResult,
  type RouteBody,
  type RouteParams,
  type RouteUrl,
  type RouteUser,
} from "../customRoute.js";
import { spaceReadOnlyError, withTransaction } from "../db/pool.js";
import { NotFoundError, ValidationError } from "../errors.js";
import {
  deleteMailThreadLinks,
  listMailThreadLinks,
  upsertMailThreadLink,
} from "../projectTransfer/personalSpaceLinksStore.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { announceMailThreadChanged, resolveMailThreadForAction } from "./mailThreadActions.js";
import { lockMailThreadMutation } from "./mailThreadMutationGuard.js";
import { readMailThreadSpaceProjects, type MailThreadSpaceProject } from "./mailThreadSpaceLinksStore.js";
import {
  listKeptSourceMessages,
  readThreadWithAliases,
  type SourceMessage,
} from "./sharedMail/personalConversation.js";
import { enqueueShareMailThread } from "./sharedMail/sharedMailQueue.js";
import { openConversationInSpace, removeOwnConversation, requireKeeperRole } from "./sharedMail/threadSharing.js";

export interface MailThreadSpaceProjectBody {
  /** The live thread: a merged-away id is answered with its target. */
  threadId: string;
  /** The first of `spaceProjects`. */
  spaceProject: MailThreadSpaceProject | null;
  spaceProjects: MailThreadSpaceProject[];
}

/** What the members will see of the thread. `attachmentsKnown` is false while a message's text is not read yet. */
export interface MailThreadSpaceProjectPreview {
  preview: { messages: number; attachments: number; attachmentBytes: number; attachmentsKnown: boolean };
}

async function readLinkedBody(client: PoolClient, threadId: string): Promise<MailThreadSpaceProjectBody> {
  const spaceProjects = (await readMailThreadSpaceProjects(client, [threadId])).get(threadId) ?? [];
  return { threadId, spaceProject: spaceProjects[0] ?? null, spaceProjects };
}

async function requireThread(client: PoolClient, requestedId: string) {
  const threadId = await resolveMailThreadForAction(client, requestedId);
  const thread = await readThreadWithAliases(client, threadId);
  if (thread === null) throw new NotFoundError("Thread not found");
  return thread;
}

function previewOf(messages: readonly SourceMessage[]): MailThreadSpaceProjectPreview {
  const attachments = messages.flatMap((message) => message.attachments);
  return {
    preview: {
      messages: messages.length,
      attachments: attachments.length,
      attachmentBytes: attachments.reduce((total, attachment) => total + attachment.byteSize, 0),
      attachmentsKnown: messages.every((message) => message.contentState === "full"),
    },
  };
}

const bodySchema = z.strictObject({ spaceId: z.uuid(), projectId: z.uuid(), dryRun: z.boolean().optional() });

/**
 * Adds the thread to a project of a space the user is owner or editor of: the source is opened in the space, then one
 * transaction of the personal tenant writes the link and queues the copy. A repeat adds nothing twice. `dryRun`
 * changes nothing and answers what would be shown.
 */
export function createMailThreadSpaceProjectSetRouteHandler(pool: Pool) {
  return async (
    ctx: RouteParams & RouteBody & RouteUser,
  ): Promise<CustomRouteResult<MailThreadSpaceProjectBody | MailThreadSpaceProjectPreview>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const parsed = bodySchema.safeParse(ctx.body);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      throw new ValidationError("The body must be { spaceId, projectId, dryRun? }", {
        field: typeof field === "string" ? field : "body",
      });
    }
    const { spaceId, projectId, dryRun = false } = parsed.data;
    const userId = ctx.identity.user.id;
    const { thread, messages } = await withTransaction(pool, async (client) => {
      const thread = await requireThread(client, requestedThreadId);
      return { thread, messages: await listKeptSourceMessages(client, thread.threadId) };
    });
    await openConversationInSpace(
      pool,
      { spaceId, projectId, userId, sourceThreadIds: thread.ids, sourceThreadId: thread.threadId, messages },
      { dryRun },
    );
    if (dryRun) return { status: 200, body: previewOf(messages) };
    const body = await withTransaction(pool, async (client) => {
      await lockMailThreadMutation(client);
      const current = await requireThread(client, requestedThreadId);
      const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
      if (membership === null) throw new NotFoundError("Not found");
      if (membership.role === "viewer") throw spaceReadOnlyError();
      if (await upsertMailThreadLink(client, { threadItemId: current.itemId, spaceId, projectId }))
        announceMailThreadChanged(client, current.threadId);
      await enqueueShareMailThread(client, { spaceId, threadId: current.threadId });
      return readLinkedBody(client, current.threadId);
    });
    return { status: 200, body };
  };
}

const uuid = z.uuid().toLowerCase();

/** The one link the query names, or `null` for all of them: `spaceId` and `projectId` go together. */
function parseTarget(url: URL): MailThreadSpaceProject | null {
  const read = (field: string): string | null => {
    const value = url.searchParams.get(field);
    if (value === null) return null;
    const parsed = uuid.safeParse(value);
    if (!parsed.success) throw new ValidationError(`Invalid ${field}`, { field });
    return parsed.data;
  };
  const spaceId = read("spaceId");
  const projectId = read("projectId");
  if (spaceId === null && projectId === null) return null;
  if (spaceId === null || projectId === null)
    throw new ValidationError("'spaceId' and 'projectId' go together", {
      field: spaceId === null ? "spaceId" : "projectId",
    });
  return { spaceId, projectId };
}

/**
 * Takes out what the user added: the named link, or every link of the thread. The space erases first, then the link is
 * deleted, so a repeat after a lost connection finishes it. A space the user is no member of keeps what they added,
 * and only their link goes. A viewer is refused.
 */
export function createMailThreadSpaceProjectClearRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUrl & RouteUser): Promise<CustomRouteResult<MailThreadSpaceProjectBody>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const named = parseTarget(new URL(ctx.req.url ?? "", "http://localhost"));
    const userId = ctx.identity.user.id;
    const { thread, targets } = await withTransaction(pool, async (client) => {
      const thread = await requireThread(client, requestedThreadId);
      const targets = named === null ? await listMailThreadLinks(client, { threadItemIds: [thread.itemId] }) : [named];
      return { thread, targets };
    });
    const member: MailThreadSpaceProject[] = [];
    for (const { spaceId, projectId } of targets) {
      if ((await getActiveSpaceMembership(pool, spaceId, userId)) === null) continue;
      await requireKeeperRole(pool, spaceId, userId);
      member.push({ spaceId, projectId });
    }
    for (const target of member) {
      await removeOwnConversation(pool, { ...target, userId, sourceThreadIds: thread.ids });
    }
    const body = await withTransaction(pool, async (client) => {
      await lockMailThreadMutation(client);
      const current = await requireThread(client, requestedThreadId);
      let changed = false;
      for (const { spaceId, projectId } of targets) {
        if (await deleteMailThreadLinks(client, { threadItemId: current.itemId, spaceId, projectId })) changed = true;
      }
      if (changed) announceMailThreadChanged(client, current.threadId);
      return readLinkedBody(client, current.threadId);
    });
    return { status: 200, body };
  };
}
