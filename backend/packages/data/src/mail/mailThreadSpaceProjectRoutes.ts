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
import { withTransaction } from "../db/pool.js";
import { ConflictError, ValidationError } from "../errors.js";
import { deleteMailThreadLinks, listMailThreadLinks } from "../projectTransfer/personalSpaceLinksStore.js";
import { getActiveSpaceMembership } from "../tenancy/membershipsStore.js";
import { announceMailThreadChanged } from "./mailThreadActions.js";
import { lockMailThreadMutation } from "./mailThreadMutationGuard.js";
import { trashUnplacedAtBodyEnd } from "./mailboxlessThreads.js";
import { readMailThreadSpaceProjects, type MailThreadSpaceProject } from "./mailThreadSpaceLinksStore.js";
import { listKeptSourceMessages, type SourceMessage } from "./sharedMail/personalConversation.js";
import {
  addThreadToSpaceProject,
  openConversationInSpace,
  removeOwnConversation,
  requireKeeperRole,
  requireThread,
} from "./sharedMail/threadSharing.js";
import { enqueueShareMailThreadRecheck } from "./sharedMail/sharedMailQueue.js";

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
 * Adds the thread to a project of a space the user is owner or editor of: one transaction of the personal tenant writes
 * the link and queues the copy, then the source is opened in the space. A repeat adds nothing twice. `dryRun` changes
 * nothing and answers what would be shown.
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
    // Before the thread is read: somebody who is no member of the space learns nothing, and a viewer adds nothing.
    await requireKeeperRole(pool, spaceId, userId);
    if (dryRun) {
      const { thread, messages } = await withTransaction(pool, async (client) => {
        const thread = await requireThread(client, requestedThreadId);
        return { thread, messages: await listKeptSourceMessages(client, thread.threadId) };
      });
      await openConversationInSpace(
        pool,
        { spaceId, projectId, userId, sourceThreadIds: thread.ids, sourceThreadId: thread.threadId, messages },
        null,
      );
      return { status: 200, body: previewOf(messages) };
    }
    const added = await addThreadToSpaceProject(pool, { userId, requestedThreadId, spaceId, projectId });
    if (added === null) {
      throw new ConflictError(
        "The thread was taken out of the project while it was added",
        undefined,
        "mail_thread_link_changed",
      );
    }
    const body = await withTransaction(pool, (client) => readLinkedBody(client, added));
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
 * and only their link goes. A viewer is refused. The thread's job looks again later, for an add that opened its source
 * while the link was being deleted.
 */
export function createMailThreadSpaceProjectClearRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUrl & RouteUser): Promise<CustomRouteResult<MailThreadSpaceProjectBody>> => {
    const requestedThreadId = requireUuidParam(ctx.params, "threadId");
    const named = parseTarget(new URL(ctx.req.url ?? "", "http://localhost"));
    const userId = ctx.identity.user.id;
    const { thread, targets, askedNotAfter } = await withTransaction(pool, async (client) => {
      const thread = await requireThread(client, requestedThreadId);
      const targets = named === null ? await listMailThreadLinks(client, { threadItemIds: [thread.itemId] }) : [named];
      // A link asked for again while the space erases is a later request and stays.
      const { rows } = await client.query<{ now: string }>("SELECT now()::text AS now");
      return { thread, targets, askedNotAfter: rows[0]?.now };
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
        const link = { threadItemId: current.itemId, spaceId, projectId, askedNotAfter };
        if (await deleteMailThreadLinks(client, link)) changed = true;
      }
      if (changed) {
        announceMailThreadChanged(client, current.threadId);
        trashUnplacedAtBodyEnd(client, [current.itemId]);
      }
      for (const spaceId of new Set(member.map((target) => target.spaceId))) {
        await enqueueShareMailThreadRecheck(client, { spaceId, threadId: current.threadId });
      }
      return readLinkedBody(client, current.threadId);
    });
    return { status: 200, body };
  };
}
