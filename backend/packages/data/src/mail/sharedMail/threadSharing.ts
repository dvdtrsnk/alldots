// Adding a conversation to a project of a space and taking it out again. An add, asked by the member's request or by
// the job of their sent answer, writes the personal link first and then the source in the space; the thread's job
// finishes one that stopped in between. Nothing else makes a source or opens a removed one.
import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem, runInTenant } from "@alldots/shared";
import { withTransaction, assertMemberMayWrite, spaceReadOnlyError } from "../../db/pool.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../errors.js";
import { findProjectVisibleToPerson } from "../../scheduler/heartbeatRunScope.js";
import { eraseSharedMailSources } from "./eraseSharedMail.js";
import {
  confirmMailThreadLink,
  listMailThreadLinks,
  listPendingMailThreadLinks,
  upsertMailThreadLink,
  withdrawMailThreadLink,
} from "../../projectTransfer/personalSpaceLinksStore.js";
import { getActiveSpaceMembership, type MembershipRole } from "../../tenancy/membershipsStore.js";
import { logger } from "../logger.js";
import { announceMailThreadChanged, resolveMailThreadForAction } from "../mailThreadActions.js";
import { lockMailThreadMutation } from "../mailThreadMutationGuard.js";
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
 * Checks the target and, with `askedAt`, opens the source in the space; the messages follow with the job. Without it
 * nothing changes. `false`, with nothing written, answers an add that a take-out since `askedAt` undid, or an
 * `intoThreadId` that is in the project no more.
 */
export async function openConversationInSpace(
  pool: Pool,
  added: AddedConversation,
  askedAt: string | null,
): Promise<boolean> {
  const role = await requireKeeperRole(pool, added.spaceId, added.userId);
  return inKeptSpace(added.spaceId, added.userId, role, () =>
    withTransaction(pool, (client) =>
      asSharedMailWriter(async () => {
        assertMemberMayWrite();
        const [first] = added.messages;
        if (first === undefined)
          throw new ConflictError("The thread has no message to share", undefined, "mail_thread_not_shareable");
        if (askedAt === null) {
          await requireSpaceProject(client, added.projectId);
          return true;
        }
        await lockKeptMail(client);
        // A removed source outlives its erased thread until its link is deleted, so this sees every such take-out.
        const takenOut = await listSharedMailSources(client, {
          userId: added.userId,
          sourceThreadIds: added.sourceThreadIds,
          projectId: added.projectId,
          includeRemoved: true,
          removedSince: askedAt,
        });
        if (takenOut.length > 0) return false;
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
          if (answered === null || live.length === 0) return false;
          threadId = answered;
        }
        await openSharedMailSource(
          client,
          {
            threadId,
            userId: added.userId,
            sourceThreadId: added.sourceThreadId,
            projectId: added.projectId,
          },
          askedAt,
        );
        await syncKeptThreadProjects(client, threadId);
        return true;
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

/** Work on the space's kept mail that is no member's: it also runs for one who may not write there any more. */
function asSpaceSystem<T>(pool: Pool, spaceId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runDetachedAsSystem("shared-project-mail", () => runInTenant(spaceId, () => withTransaction(pool, work)));
}

interface AskedAdd {
  userId: string;
  requestedThreadId: string;
  spaceId: string;
  projectId: string;
  intoThreadId?: string;
  /** Finishes what a link already says: nothing is added once that link is gone. */
  onlyLinked?: boolean;
}

async function readAddedThread(pool: Pool, threadId: string) {
  return withTransaction(pool, async (client) => {
    const thread = await requireThread(client, threadId);
    return { thread, messages: await listKeptSourceMessages(client, thread.threadId) };
  });
}

function conversationOf(add: AskedAdd, read: Awaited<ReturnType<typeof readAddedThread>>): AddedConversation {
  return {
    spaceId: add.spaceId,
    projectId: add.projectId,
    userId: add.userId,
    sourceThreadIds: read.thread.ids,
    sourceThreadId: read.thread.threadId,
    messages: read.messages,
    ...(add.intoThreadId === undefined ? {} : { intoThreadId: add.intoThreadId }),
  };
}

/** Ends an add that gets no source. */
async function withdrawAsk(pool: Pool, add: AskedAdd, askedAt: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockMailThreadMutation(client);
    const thread = await requireThread(client, add.requestedThreadId);
    const link = { threadItemId: thread.itemId, spaceId: add.spaceId, projectId: add.projectId };
    if (await withdrawMailThreadLink(client, link, askedAt)) announceMailThreadChanged(client, thread.threadId);
  });
}

/**
 * The second half of an add: opens the source in the space and ends the pending state of the link. A link deleted
 * meanwhile takes the source out again. `null`, with the add withdrawn, when the space opened no source for it.
 */
async function completeAdd(pool: Pool, add: AskedAdd, askedAt: string): Promise<string | null> {
  const read = await readAddedThread(pool, add.requestedThreadId);
  if (!(await openConversationInSpace(pool, conversationOf(add, read), askedAt))) {
    await withdrawAsk(pool, add, askedAt);
    return null;
  }
  const { thread, linked } = await confirmAsk(pool, add, askedAt);
  if (!linked) {
    const filter = { userId: add.userId, sourceThreadIds: thread.ids, projectId: add.projectId };
    await asSpaceSystem(pool, add.spaceId, (client) => eraseMatchingSources(client, filter));
  }
  return thread.threadId;
}

/**
 * Adds the thread to the project of the space (`null` when a take-out meanwhile, or an `intoThreadId` that is in the
 * project no more, left nothing to add). One transaction of the
 * personal tenant writes the link and queues the job, then the source is opened in the space. A failure in between
 * leaves a pending link, which the job completes or withdraws.
 */
export async function addThreadToSpaceProject(pool: Pool, add: AskedAdd): Promise<string | null> {
  const { userId, requestedThreadId, spaceId, projectId, intoThreadId } = add;
  // Refuses what cannot be added before anything is written.
  await openConversationInSpace(pool, conversationOf(add, await readAddedThread(pool, requestedThreadId)), null);
  const askedAt = await withTransaction(pool, async (client) => {
    await lockMailThreadMutation(client);
    const current = await requireThread(client, requestedThreadId);
    const membership = await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" });
    if (membership === null) throw new NotFoundError("Not found");
    if (membership.role === "viewer") throw spaceReadOnlyError();
    const link = { threadItemId: current.itemId, spaceId, projectId };
    if (add.onlyLinked) {
      const filter = { threadItemIds: [current.itemId], spaceId, projectId };
      if ((await listMailThreadLinks(client, filter)).length === 0) return null;
    }
    const { inserted, askedAt } = await upsertMailThreadLink(client, link, intoThreadId);
    if (inserted) announceMailThreadChanged(client, current.threadId);
    await enqueueShareMailThread(client, { spaceId, threadId: current.threadId });
    return askedAt;
  });
  return askedAt === null ? null : completeAdd(pool, add, askedAt);
}

/** An add the space refuses for good: nothing left to share, or no live project to share it to. */
function isRefusedForGood(error: unknown): boolean {
  if (error instanceof ConflictError) return error.code === "mail_thread_not_shareable";
  return error instanceof ValidationError;
}

/** What the space answers a user who may keep no mail there: no active member, or a viewer. */
function isMembershipRefusal(error: unknown): boolean {
  return error instanceof NotFoundError || (error instanceof ForbiddenError && error.code === "space_read_only");
}

/** Ends the pending state of the add `askedAt` names; `false` when its link is gone. */
async function confirmAsk(pool: Pool, add: AskedAdd, askedAt: string) {
  return withTransaction(pool, async (client) => {
    await lockMailThreadMutation(client);
    const thread = await requireThread(client, add.requestedThreadId);
    const link = { threadItemId: thread.itemId, spaceId: add.spaceId, projectId: add.projectId };
    return { thread, linked: await confirmMailThreadLink(client, link, askedAt) };
  });
}

/**
 * Finishes an add whose request did not. An open source is never withdrawn, only confirmed; without one the source is
 * opened while the member may keep mail there and the thread and project can be shared, and the add is withdrawn
 * otherwise.
 */
async function finishPendingAdd(
  pool: Pool,
  add: AskedAdd,
  { askedAt, sourceThreadIds, role }: { askedAt: string; sourceThreadIds: string[]; role: MembershipRole | null },
): Promise<void> {
  const filter = { userId: add.userId, sourceThreadIds, projectId: add.projectId };
  const isOpen = async () =>
    (await asSpaceSystem(pool, add.spaceId, (client) => listSharedMailSources(client, filter))).length > 0;
  if (!(await isOpen()) && mayKeepMail(role)) {
    try {
      await completeAdd(pool, add, askedAt);
      return;
    } catch (error) {
      // The member may have left, or become a viewer, while the job ran.
      const stillKeeper = mayKeepMail(await readKeeperRole(pool, add.spaceId, add.userId));
      if (!isRefusedForGood(error) && (stillKeeper || !isMembershipRefusal(error))) throw error;
      const errorName = error instanceof Error ? error.name : typeof error;
      const { spaceId, userId } = add;
      logger.warn({ spaceId, userId, errorName }, "A pending shared mail add was refused");
    }
  }
  if (await isOpen()) await confirmAsk(pool, add, askedAt);
  else await withdrawAsk(pool, add, askedAt);
}

/**
 * Makes the two sides of a thread's adds to a space agree, as its job does first: pending adds are finished, and a live
 * source whose link is gone is taken out, unless its user left the space: what a leaver added stays, also without
 * their link.
 */
export async function reconcileThreadAdds(
  pool: Pool,
  target: {
    userId: string;
    spaceId: string;
    role: MembershipRole | null;
    /** The personal thread, with its id and every id merged into it. */
    thread: { threadId: string; itemId: string; ids: string[] };
  },
): Promise<void> {
  const { userId, spaceId, role, thread } = target;
  const pending = await withTransaction(pool, (client) =>
    listPendingMailThreadLinks(client, { threadItemId: thread.itemId, spaceId }),
  );
  for (const { projectId, askedAt, intoThreadId } of pending) {
    const add = {
      userId,
      spaceId,
      projectId,
      requestedThreadId: thread.threadId,
      ...(intoThreadId === undefined ? {} : { intoThreadId }),
    };
    await finishPendingAdd(pool, add, { askedAt, sourceThreadIds: thread.ids, role });
  }
  if (role === null) return;
  // The sources are read before the links, and a link is written before its source.
  const sources = await asSpaceSystem(pool, spaceId, (client) =>
    listSharedMailSources(client, { userId, sourceThreadIds: thread.ids }),
  );
  if (sources.length === 0) return;
  const { ids, linked } = await withTransaction(pool, async (client) => {
    await lockMailThreadMutation(client);
    const current = await requireThread(client, thread.threadId);
    const links = await listMailThreadLinks(client, { threadItemIds: [current.itemId], spaceId });
    return { ids: current.ids, linked: new Set(links.map((link) => link.projectId)) };
  });
  for (const projectId of new Set(sources.map((source) => source.projectId))) {
    if (linked.has(projectId)) continue;
    const filter = { userId, sourceThreadIds: ids, projectId };
    await asSpaceSystem(pool, spaceId, (client) => eraseMatchingSources(client, filter));
  }
}

export async function requireThread(client: PoolClient, requestedId: string) {
  const threadId = await resolveMailThreadForAction(client, requestedId);
  const thread = await readThreadWithAliases(client, threadId);
  if (thread === null) throw new NotFoundError("Thread not found");
  return thread;
}
