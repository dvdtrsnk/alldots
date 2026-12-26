// Adding a conversation to a project of a space and taking it out again, as a member asks for it. Adding is the only
// place that makes a source or opens a removed one.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { withTransaction, assertMemberMayWrite, spaceReadOnlyError } from "../../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../../errors.js";
import { findProjectVisibleToPerson } from "../../scheduler/heartbeatRunScope.js";
import { eraseSharedMailSources } from "./eraseSharedMail.js";
import { upsertMailThreadLink } from "../../projectTransfer/personalSpaceLinksStore.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { announceMailThreadChanged, resolveMailThreadForAction } from "../mailThreadActions.js";
import { lockMailThreadMutation } from "../mailThreadMutationGuard.js";
import { logger } from "../logger.js";
import {
  identityOf,
  listKeptSourceMessages,
  readThreadWithAliases,
  type SourceMessage,
} from "./personalConversation.js";
import { enqueueShareMailThread } from "./sharedMailQueue.js";
import { listSharedMailSources, openSharedMailSource, type SharedMailSource } from "./sharedMailStore.js";
import { inKeptSpace, mayKeepMail, readKeeperRole } from "./sharedMailSpace.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import {
  createKeptThread,
  findKeptMessage,
  lockKeptMail,
  resolveKeptThreadId,
  syncKeptThreadProjects,
} from "./spaceThreads.js";

/** 404 for a space the user is no active member of, 403 `space_read_only` for a viewer of it. */
export async function requireKeeperRole(pool: Pool, spaceId: string, userId: string): Promise<"owner" | "editor"> {
  const role = await readKeeperRole(pool, spaceId, userId);
  if (role === null) throw new NotFoundError("Not found");
  if (!mayKeepMail(role)) throw spaceReadOnlyError();
  return role;
}

export interface AddedConversation {
  spaceId: string;
  projectId: string;
  userId: string;
  /** The thread's id and every id merged into it. */
  sourceThreadIds: string[];
  sourceThreadId: string;
  messages: readonly SourceMessage[];
  /** The kept thread an answer joins, whatever its messages are. */
  intoThreadId?: string;
}

async function requireSpaceProject(client: PoolClient, projectId: string): Promise<void> {
  if ((await findProjectVisibleToPerson(client, projectId)) === null)
    throw new ValidationError("'projectId' must be a live project of the space", { field: "projectId" });
}

/** The kept thread this conversation already is, by its sources and then by its messages. */
async function findKeptThreadOf(client: PoolClient, added: AddedConversation): Promise<string | null> {
  const sources = await listSharedMailSources(client, {
    userId: added.userId,
    sourceThreadIds: added.sourceThreadIds,
    includeRemoved: true,
  });
  for (const source of sources) {
    const threadId = await resolveKeptThreadId(client, source.threadId);
    if (threadId !== null) return threadId;
  }
  for (const message of added.messages) {
    const kept = await findKeptMessage(client, identityOf(message));
    if (kept !== null) return kept.threadId;
  }
  return null;
}

/**
 * Checks the target and, unless `dryRun`, opens the source in the space; the messages follow with the job. `opened` is
 * the kept thread when this call made or reopened the source. `null` answers an `intoThreadId` that is in the project no
 * more; nothing is written then.
 */
export async function openConversationInSpace(
  pool: Pool,
  added: AddedConversation,
  { dryRun }: { dryRun: boolean },
): Promise<{ opened: string | null } | null> {
  const role = await requireKeeperRole(pool, added.spaceId, added.userId);
  return inKeptSpace(added.spaceId, added.userId, role, () =>
    withTransaction(pool, (client) =>
      asSharedMailWriter(async () => {
        assertMemberMayWrite();
        const [first] = added.messages;
        if (first === undefined)
          throw new ConflictError("The thread has no message to share", undefined, "mail_thread_not_shareable");
        if (dryRun) {
          await requireSpaceProject(client, added.projectId);
          return { opened: null };
        }
        await lockKeptMail(client);
        await requireSpaceProject(client, added.projectId);
        let threadId: string;
        if (added.intoThreadId === undefined) {
          threadId = (await findKeptThreadOf(client, added)) ?? (await createKeptThread(client, first.subject));
        } else {
          // Read under the kept-mail lock, so a take-out that committed meanwhile is seen.
          const answered = await resolveKeptThreadId(client, added.intoThreadId);
          const live =
            answered === null
              ? []
              : await listSharedMailSources(client, { threadId: answered, projectId: added.projectId });
          if (answered === null || live.length === 0) return null;
          threadId = answered;
        }
        const opened = await openSharedMailSource(client, {
          threadId,
          userId: added.userId,
          sourceThreadId: added.sourceThreadId,
          projectId: added.projectId,
        });
        await syncKeptThreadProjects(client, threadId);
        return { opened: opened ? threadId : null };
      }),
    ),
  );
}

async function eraseMatchingSources(
  client: PoolClient,
  filter: Parameters<typeof listSharedMailSources>[1],
): Promise<SharedMailSource[]> {
  assertMemberMayWrite();
  await lockKeptMail(client);
  const sources = await listSharedMailSources(client, { ...filter, lock: true });
  await eraseSharedMailSources(client, sources);
  return sources;
}

/** Takes out what this member added from the thread to this project; nothing changes when they added nothing. */
export async function removeOwnConversation(
  pool: Pool,
  target: { spaceId: string; projectId: string; userId: string; sourceThreadIds: string[] },
): Promise<void> {
  const role = await requireKeeperRole(pool, target.spaceId, target.userId);
  const { spaceId, ...filter } = target;
  await inKeptSpace(spaceId, target.userId, role, () =>
    withTransaction(pool, (client) => eraseMatchingSources(client, filter)),
  );
}

/** Takes a thread out of a project of the space in scope, whoever added it; 404 when it is not in it. */
export async function removeKeptThread(pool: Pool, target: { threadId: string; projectId: string }): Promise<string> {
  return withTransaction(pool, async (client) => {
    assertMemberMayWrite();
    await lockKeptMail(client);
    const threadId = await resolveKeptThreadId(client, target.threadId);
    const removed =
      threadId === null ? [] : await eraseMatchingSources(client, { threadId, projectId: target.projectId });
    if (threadId === null || removed.length === 0) throw new NotFoundError("Thread not found");
    return threadId;
  });
}

/**
 * Adds the thread to the project of the space (`null` when `intoThreadId` is in it no more): the source is opened there, then one transaction of the personal tenant
 * writes the link and queues the copy. When that second step fails, a source this call opened is erased again, so none
 * stays without a link.
 */
export async function addThreadToSpaceProject(
  pool: Pool,
  input: { userId: string; requestedThreadId: string; spaceId: string; projectId: string; intoThreadId?: string },
): Promise<string | null> {
  const { userId, requestedThreadId, spaceId, projectId, intoThreadId } = input;
  const { thread, messages } = await withTransaction(pool, async (client) => {
    const thread = await requireThread(client, requestedThreadId);
    return { thread, messages: await listKeptSourceMessages(client, thread.threadId) };
  });
  const source = await openConversationInSpace(
    pool,
    {
      spaceId,
      projectId,
      userId,
      sourceThreadIds: thread.ids,
      sourceThreadId: thread.threadId,
      messages,
      ...(intoThreadId === undefined ? {} : { intoThreadId }),
    },
    { dryRun: false },
  );
  if (source === null) return null;
  const { opened } = source;
  try {
    return await withTransaction(pool, async (client) => {
      await lockMailThreadMutation(client);
      const current = await requireThread(client, requestedThreadId);
      const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
      if (membership === null) throw new NotFoundError("Not found");
      if (membership.role === "viewer") throw spaceReadOnlyError();
      if (await upsertMailThreadLink(client, { threadItemId: current.itemId, spaceId, projectId }))
        announceMailThreadChanged(client, current.threadId);
      await enqueueShareMailThread(client, { spaceId, threadId: current.threadId });
      return current.threadId;
    });
  } catch (error) {
    if (opened !== null) {
      // As the space's own work: the member may have lost the role or the membership, and only this call's work goes.
      const filter = { threadId: opened, userId, sourceThreadIds: [thread.threadId], projectId };
      await runDetachedAsSystem("shared-project-mail", () =>
        runInTenant(spaceId, () => withTransaction(pool, (client) => eraseMatchingSources(client, filter))),
      ).catch((cleanupError: unknown) => {
        const errorName = cleanupError instanceof Error ? cleanupError.name : typeof cleanupError;
        logger.warn({ spaceId, errorName }, "A shared mail source without a link was not erased");
      });
    }
    throw error;
  }
}

export async function requireThread(client: PoolClient, requestedId: string) {
  const threadId = await resolveMailThreadForAction(client, requestedId);
  const thread = await readThreadWithAliases(client, threadId);
  if (thread === null) throw new NotFoundError("Thread not found");
  return thread;
}
