import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { lockItemForObservedMailFlags, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import { parseIncludeSubprojectsParam } from "../projects/includeSubprojectsParam.js";
import { parseMailSearchQuery } from "./search.js";
import { hasInvalidMailSearchDate, listMailThreads, parseMailThreadListCursor } from "./mailThreadListQuery.js";
import { getMailThreadDetail } from "./mailThreadDetail.js";
import { resolveMailModuleIds } from "./mailModuleIds.js";
import { FLAGGED_PROPERTY_KEY, READ_PROPERTY_KEY } from "./messageFlags.js";
import {
  announceMailThreadChanged,
  applyMailThreadMoves,
  listMailThreadActionMessages,
  listMailThreadMoveCopies,
  planMailThreadMoves,
  readMailThreadFlagged,
  readMailThreadUnread,
  resolveMailThreadForAction,
  selectMailThreadArchiveMoves,
  selectMailThreadRestoreMoves,
  selectMailThreadTrashMoves,
  type MailThreadMoveCopy,
  type MailThreadMoveSelection,
} from "./mailThreadActions.js";
import { getSpaceMailThreadDetail, listSpaceMailThreads, spaceRequest } from "./sharedMail/spaceReads.js";
import { removeKeptThread } from "./sharedMail/threadSharing.js";
import { readMailThreadFacets, type MailThreadFacets } from "./mailThreadsFacetsStore.js";
import {
  encodeMailThreadChangesCursor,
  listMailThreadsChangedSince,
  MAIL_THREAD_CHANGES_LIMIT,
  mailThreadChangesCursorIsStale,
  parseMailThreadChangesCursor,
  readMailThreadChangePoint,
} from "./mailThreadChanges.js";
import {
  listMailThreadIdsOfSpaceProject,
  readMailThreadSpaceProjects,
  type MailThreadSpaceProject,
} from "./mailThreadSpaceLinksStore.js";
import { readMailThreadSuggestedProjects } from "./suggestedProject.js";
import type { CustomRouteResult, RouteParams, RouteUrl } from "../customRoute.js";
import { requestUrl, requireUuidParam } from "../customRoute.js";

type MailThreadListFilters = NonNullable<Parameters<typeof listMailThreads>[3]>;

interface MailThreadView {
  filters: Pick<
    MailThreadListFilters,
    "box" | "folderId" | "mailboxId" | "projectId" | "includeSubprojects" | "personId" | "unread"
  >;
  /** Only the threads linked to this project of a space. */
  spaceProject: MailThreadSpaceProject | null;
}

/**
 * The filters naming one list view: the list's and the delta's query parameters. `includeSubprojects` (`true` unless
 * `false`) widens `projectId` to the live projects below it. `spaceId` and `spaceProjectId` name one project of a space,
 * without the ones below it: both or neither, and never together with `projectId`.
 */
function parseMailThreadView(url: URL): MailThreadView {
  const box = url.searchParams.get("box") ?? "inbox";
  if (box !== "inbox" && box !== "flagged" && box !== "sempDrafts")
    throw new ValidationError("Invalid box", { field: "box" });
  const uuidParam = (field: string) => {
    const value = url.searchParams.get(field);
    if (value !== null && !z.uuid().safeParse(value).success) throw new ValidationError(`Invalid ${field}`, { field });
    return value;
  };
  const rawUnread = url.searchParams.get("unread");
  if (rawUnread !== null && rawUnread !== "true" && rawUnread !== "false")
    throw new ValidationError("Invalid unread", { field: "unread" });
  const filters = {
    box,
    folderId: uuidParam("folderId"),
    mailboxId: uuidParam("mailboxId"),
    projectId: uuidParam("projectId"),
    includeSubprojects: parseIncludeSubprojectsParam(url.searchParams),
    personId: uuidParam("personId"),
    unread: rawUnread === "true",
  } as const;
  return { filters, spaceProject: parseSpaceProject(uuidParam, filters.projectId) };
}

function parseSpaceProject(
  uuidParam: (field: string) => string | null,
  projectId: string | null,
): MailThreadSpaceProject | null {
  const spaceId = uuidParam("spaceId");
  const spaceProjectId = uuidParam("spaceProjectId");
  if (spaceId === null && spaceProjectId === null) return null;
  if (spaceId === null || spaceProjectId === null)
    throw new ValidationError("'spaceId' and 'spaceProjectId' go together", {
      field: spaceId === null ? "spaceId" : "spaceProjectId",
    });
  if (projectId !== null)
    throw new ValidationError("'projectId' cannot be combined with a project of a space", { field: "projectId" });
  return { spaceId, projectId: spaceProjectId };
}

/** The list's rows with their links to projects of spaces the user is a member of. Leaves the shared list query without it. */
async function withSpaceProjects<Row extends { threadId: string }>(client: PoolClient, rows: readonly Row[]) {
  const spaceProjects = await readMailThreadSpaceProjects(
    client,
    rows.map((row) => row.threadId),
  );
  const suggested = await readMailThreadSuggestedProjects(
    client,
    rows.map((row) => row.threadId),
  );
  return rows.map((row) => {
    const linked = spaceProjects.get(row.threadId) ?? [];
    return {
      ...row,
      spaceProject: linked[0] ?? null,
      spaceProjects: linked,
      suggestedProject: suggested.get(row.threadId) ?? null,
    };
  });
}

/** The list route: a space lists the mail kept in it, a personal tenant its mailboxes' view. */
export function createMailThreadListOrSpaceRouteHandler(pool: Pool) {
  const personal = createMailThreadListRouteHandler(pool);
  return async (ctx: RouteUrl) => {
    if (spaceRequest() === null) return personal(ctx);
    return { status: 200, body: await listSpaceMailThreads(pool, requestUrl(ctx.req)) };
  };
}

/**
 * One page of the view, newest first. `changesCursor` is the tenant's mail change point read in the page's own
 * snapshot, so `GET /api/mail/threads/changes?since=` from it lists exactly the changes the page does not show.
 */
export function createMailThreadListRouteHandler(pool: Pool) {
  return async (ctx: RouteUrl) => {
    const url = requestUrl(ctx.req);
    const rawLimit = url.searchParams.get("limit");
    if (rawLimit !== null && !/^[0-9]{1,3}$/.test(rawLimit))
      throw new ValidationError("Invalid limit", { field: "limit" });
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    if (limit < 1 || limit > 200) throw new ValidationError("Invalid limit", { field: "limit" });
    const rawCursor = url.searchParams.get("cursor");
    const cursor = rawCursor === null ? null : parseMailThreadListCursor(rawCursor);
    const { filters, spaceProject } = parseMailThreadView(url);
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q.length > 1000) throw new ValidationError("Invalid q", { field: "q" });
    const search = q ? parseMailSearchQuery(q, true) : undefined;
    if (search && hasInvalidMailSearchDate(search)) throw new ValidationError("Invalid search date", { field: "q" });
    const { rows, point } = await withTransaction(
      pool,
      async (client) => {
        const point = await readMailThreadChangePoint(client);
        const amongThreadIds = spaceProject && (await listMailThreadIdsOfSpaceProject(client, spaceProject));
        const rows = await listMailThreads(client, limit, cursor, { ...filters, search, amongThreadIds });
        return { rows: await withSpaceProjects(client, rows), point };
      },
      { isolation: "repeatable_read" },
    );
    const hasMore = rows.length > limit;
    const threads = rows.slice(0, limit);
    const last = threads.at(-1);
    const nextCursor =
      hasMore && last
        ? Buffer.from(JSON.stringify({ at: last.lastMessageAt, id: last.threadId })).toString("base64url")
        : null;
    return { status: 200, body: { threads, nextCursor, changesCursor: encodeMailThreadChangesCursor(point) } };
  };
}

/**
 * `GET /api/mail/threads/changes?since=` with the list's view filters (no `q`: search results are not a view).
 * Answers the rows of the threads stamped after `since` that are in the view (`threads`, as the list shapes them) and
 * the ids of those that are not, or no longer exist (`removed`), all read in one snapshot with the `cursor` to ask
 * from next. `reset: true` (with no rows) when `since` belongs to another counter, names a step the tenant never
 * reached, lies before a change of every row, or more than `MAIL_THREAD_CHANGES_LIMIT` threads changed since: the
 * client then reads the view's first page again. A malformed `since` is a 400. `includeSubprojects` scopes the view
 * as it does the list; a change of the project tree stamps the threads it moves between the views of the ancestor
 * projects (`mailThreadChangeHooks.ts`), so the delta of a subtree view names them.
 */
export function createMailThreadChangesRouteHandler(pool: Pool) {
  return async (ctx: RouteUrl) => {
    const url = requestUrl(ctx.req);
    const rawSince = url.searchParams.get("since");
    if (rawSince === null) throw new ValidationError("Missing since", { field: "since" });
    const since = parseMailThreadChangesCursor(rawSince);
    if (url.searchParams.has("q")) throw new ValidationError("Search results have no changes", { field: "q" });
    const { filters, spaceProject } = parseMailThreadView(url);
    const body = await withTransaction(
      pool,
      async (client) => {
        const point = await readMailThreadChangePoint(client);
        const cursor = encodeMailThreadChangesCursor(point);
        const reset = { cursor, threads: [], removed: [], reset: true };
        if (mailThreadChangesCursorIsStale(since, point)) return reset;
        const changed = await listMailThreadsChangedSince(client, since.seq, MAIL_THREAD_CHANGES_LIMIT);
        if (changed === null) return reset;
        const linked = spaceProject && new Set(await listMailThreadIdsOfSpaceProject(client, spaceProject));
        const amongThreadIds = linked ? changed.filter((threadId) => linked.has(threadId)) : changed;
        const threads =
          amongThreadIds.length === 0
            ? []
            : await withSpaceProjects(
                client,
                await listMailThreads(client, amongThreadIds.length, null, { ...filters, amongThreadIds }),
              );
        const shown = new Set(threads.map((thread) => thread.threadId));
        return { cursor, threads, removed: changed.filter((threadId) => !shown.has(threadId)), reset: false };
      },
      { isolation: "repeatable_read" },
    );
    return { status: 200, body };
  };
}

/** Remote images are an explicit opt-in: only `true` allows them, anything other than `false` or absent is a 400. */
function parseMailThreadDetailRequest(ctx: RouteParams & RouteUrl): { threadId: string; allowRemoteImages: boolean } {
  const threadId = z.uuid().safeParse(ctx.params.threadId);
  if (!threadId.success) throw new ValidationError("Invalid threadId", { field: "threadId" });
  const raw = requestUrl(ctx.req).searchParams.get("allowRemoteImages");
  if (raw !== null && raw !== "true" && raw !== "false")
    throw new ValidationError("Invalid allowRemoteImages", { field: "allowRemoteImages" });
  return { threadId: threadId.data, allowRemoteImages: raw === "true" };
}

/** The detail route: a space reads the mail kept in it, a personal tenant its own thread. */
export function createMailThreadDetailOrSpaceRouteHandler(pool: Pool) {
  const personal = createMailThreadDetailRouteHandler(pool);
  return async (ctx: RouteParams & RouteUrl) => {
    const member = spaceRequest();
    if (member === null) return personal(ctx);
    const { threadId, allowRemoteImages } = parseMailThreadDetailRequest(ctx);
    return { status: 200, body: await getSpaceMailThreadDetail(pool, member, threadId, allowRemoteImages) };
  };
}

export function createMailThreadDetailRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUrl) => {
    const { threadId, allowRemoteImages } = parseMailThreadDetailRequest(ctx);
    const body = await withTransaction(
      pool,
      async (client) => {
        const detail = await getMailThreadDetail(client, threadId, allowRemoteImages);
        const linked = (await readMailThreadSpaceProjects(client, [detail.threadId])).get(detail.threadId) ?? [];
        const suggested = await readMailThreadSuggestedProjects(client, [detail.threadId]);
        return {
          ...detail,
          spaceProject: linked[0] ?? null,
          spaceProjects: linked,
          suggestedProject: suggested.get(detail.threadId) ?? null,
        };
      },
      { isolation: "repeatable_read" },
    );
    return { status: 200, body };
  };
}

/**
 * Thread counts of the mailbox filter bar in one statement. `includeSubprojects` (`true` unless `false`, anything else
 * a 400) counts a project's threads together with those of every live project below it, as the list does for the
 * project's id.
 */
export function createMailThreadFacetsRouteHandler(pool: Pool) {
  return async (ctx: RouteUrl): Promise<CustomRouteResult<MailThreadFacets>> => {
    const includeSubprojects = parseIncludeSubprojectsParam(requestUrl(ctx.req).searchParams);
    return {
      status: 200,
      body: await withTransaction(pool, (client) => readMailThreadFacets(client, { includeSubprojects })),
    };
  };
}

const readBodySchema = z.object({ read: z.boolean() }).strict();

/** Refuses a change the thread has no received message for, so a 200 never stands for a write that did not happen. */
function noReceivedMessage(): ConflictError {
  return new ConflictError(
    "The thread has no received message to change",
    undefined,
    "mail_thread_no_received_message",
  );
}

/**
 * `read: true` sets `read` on every received copy in every mailbox (mail to oneself delivered to an Inbox included);
 * `read: false` only on the copies of the last received message, and is refused with 409
 * `mail_thread_no_received_message` when there is none. Copies that are not received (the user's own Sent copies,
 * Drafts) are never written. The server loads the versions, so the last write wins.
 *
 * The transaction starts with the tenant's mail-thread guard; each copy is then locked in item id order
 * and written as the session's user only when its `read` differs, so the Emails flag hook queues the
 * mailbox sync. One `mailThread` invalidation is sent after commit, none on rollback.
 */
export function createMailThreadReadRouteHandler(pool: Pool) {
  const queueAffinity = createActionQueueAffinity();
  return async (ctx: {
    params: Record<string, string>;
    body: unknown;
    identity: { user: { id: string } };
  }): Promise<{ status: number; body: { threadId: string; unread: boolean } }> => {
    const requested = z.uuid().safeParse(ctx.params.threadId);
    if (!requested.success) throw new ValidationError("Invalid threadId", { field: "threadId" });
    const body = readBodySchema.safeParse(ctx.body);
    if (!body.success) throw new ValidationError("The body must be { read: boolean }", { field: "read" });
    const { read } = body.data;
    const userId = ctx.identity.user.id;

    return withTransaction(pool, async (client) => {
      const threadId = await resolveMailThreadForAction(client, requested.data);
      const { messages, lastIncomingMessageId } = await listMailThreadActionMessages(client, threadId);
      if (messages.length === 0) throw new NotFoundError("Thread not found");
      if (!read && lastIncomingMessageId === null) throw noReceivedMessage();
      const { emailsDatabaseId } = await resolveMailModuleIds(client);
      const targets = messages.filter(
        (message) => message.incoming && (read || message.messageId === lastIncomingMessageId),
      );
      // The thread guard serializes this with reconcile and every other thread action, so the item-id-ordered
      // copy locks never meet another lock order.
      for (const target of targets) {
        const locked = await lockItemForObservedMailFlags(client, emailsDatabaseId, target.itemId);
        if (locked === null || locked.deletedAt !== null || (locked.properties[READ_PROPERTY_KEY] === true) === read)
          continue;
        await updateItemWithClient(
          client,
          { databaseId: emailsDatabaseId, itemId: target.itemId, propertiesPatch: { [READ_PROPERTY_KEY]: read } },
          { queueAffinity, writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId },
        );
      }
      const unread = await readMailThreadUnread(client, threadId);
      announceMailThreadChanged(client, threadId);
      return { status: 200, body: { threadId, unread } };
    });
  };
}

const flagBodySchema = z.object({ flagged: z.boolean() }).strict();

/**
 * `flagged: true` flags the copies of the last received message, and is refused with 409
 * `mail_thread_no_received_message` when there is none; `flagged: false` clears every live copy, own mail, Sent and
 * Drafts included. Locking, writing and invalidation follow the read route.
 */
export function createMailThreadFlagRouteHandler(pool: Pool) {
  const queueAffinity = createActionQueueAffinity();
  return async (ctx: {
    params: Record<string, string>;
    body: unknown;
    identity: { user: { id: string } };
  }): Promise<{ status: number; body: { threadId: string; flagged: boolean } }> => {
    const requested = z.uuid().safeParse(ctx.params.threadId);
    if (!requested.success) throw new ValidationError("Invalid threadId", { field: "threadId" });
    const body = flagBodySchema.safeParse(ctx.body);
    if (!body.success) throw new ValidationError("The body must be { flagged: boolean }", { field: "flagged" });
    const { flagged } = body.data;
    const userId = ctx.identity.user.id;

    return withTransaction(pool, async (client) => {
      const threadId = await resolveMailThreadForAction(client, requested.data);
      const { messages, lastIncomingMessageId } = await listMailThreadActionMessages(client, threadId);
      if (messages.length === 0) throw new NotFoundError("Thread not found");
      if (flagged && lastIncomingMessageId === null) throw noReceivedMessage();
      const { emailsDatabaseId } = await resolveMailModuleIds(client);
      const targets = messages.filter(
        (message) => !flagged || (message.incoming && message.messageId === lastIncomingMessageId),
      );
      // Same guard and lock order as the read route.
      for (const target of targets) {
        const locked = await lockItemForObservedMailFlags(client, emailsDatabaseId, target.itemId);
        if (
          locked === null ||
          locked.deletedAt !== null ||
          (locked.properties[FLAGGED_PROPERTY_KEY] === true) === flagged
        )
          continue;
        await updateItemWithClient(
          client,
          { databaseId: emailsDatabaseId, itemId: target.itemId, propertiesPatch: { [FLAGGED_PROPERTY_KEY]: flagged } },
          { queueAffinity, writer: { writerKind: "user" }, actingUserId: userId, humanWriterUserId: userId },
        );
      }
      const threadFlagged = await readMailThreadFlagged(client, threadId);
      announceMailThreadChanged(client, threadId);
      return { status: 200, body: { threadId, flagged: threadFlagged } };
    });
  };
}

/**
 * One thread move in one transaction under the tenant's mail-thread guard. Every 409 is decided before
 * the first write, so a refused call changes nothing. One `mailThread` invalidation after commit.
 */
async function moveMailThread(
  pool: Pool,
  threadParam: string | undefined,
  select: (copies: readonly MailThreadMoveCopy[]) => MailThreadMoveSelection[],
): Promise<{ status: number; body: { threadId: string; moved: number } }> {
  const requested = z.uuid().safeParse(threadParam);
  if (!requested.success) throw new ValidationError("Invalid threadId", { field: "threadId" });
  return withTransaction(pool, async (client) => {
    const threadId = await resolveMailThreadForAction(client, requested.data);
    const copies = await listMailThreadMoveCopies(client, threadId);
    // A thread whose messages have no mailbox has no copy to move, and is there all the same.
    if (copies.length === 0 && (await listMailThreadActionMessages(client, threadId)).messages.length === 0)
      throw new NotFoundError("Thread not found");
    const plans = await planMailThreadMoves(client, select(copies));
    const moved = await applyMailThreadMoves(client, plans);
    announceMailThreadChanged(client, threadId);
    return { status: 200, body: { threadId, moved } };
  });
}

/**
 * Moves the copies in an Inbox to their own mailbox's Archive (a Gmail API mailbox's synthetic one). The Sent copy an
 * IMAP server keeps of mail to oneself stays in Sent, as it does for the trash route.
 * A mailbox without an Archive fails the whole call with 409 `mail_archive_folder_missing`. Moves are
 * recorded as pending and synced later; nothing is deleted.
 */
export function createMailThreadArchiveRouteHandler(pool: Pool) {
  return (ctx: RouteParams) => moveMailThread(pool, ctx.params.threadId, selectMailThreadArchiveMoves);
}

/**
 * Moves every counted copy not yet in Trash to its mailbox's Trash; drafts stay. 409
 * `mail_thread_already_trashed` when all counted copies are in Trash or Junk, 409
 * `mail_trash_folder_missing` when a mailbox has no Trash.
 */
export function createMailThreadTrashRouteHandler(pool: Pool) {
  return (ctx: RouteParams) => moveMailThread(pool, ctx.params.threadId, selectMailThreadTrashMoves);
}

/**
 * Moves copies in Archive or Trash back: received ones (mail to oneself included) to Inbox, the user's own to Sent;
 * Junk and drafts stay. 409 `mail_thread_not_archived_or_trashed`, `mail_inbox_folder_missing` or
 * `mail_sent_folder_missing`, each changing nothing.
 */
export function createMailThreadRestoreRouteHandler(pool: Pool) {
  return (ctx: RouteParams) => moveMailThread(pool, ctx.params.threadId, selectMailThreadRestoreMoves);
}

/** `DELETE /api/mail/threads/:threadId/project?projectId=` in a space: its owner or an editor takes a thread out. */
export function createMailThreadProjectRemoveRouteHandler(pool: Pool) {
  return async (ctx: RouteParams & RouteUrl): Promise<CustomRouteResult<{ threadId: string }>> => {
    if (spaceRequest() === null) throw new NotFoundError("Not found");
    const id = requireUuidParam(ctx.params, "threadId");
    const projectId = z.uuid().safeParse(requestUrl(ctx.req).searchParams.get("projectId"));
    if (!projectId.success) throw new ValidationError("Invalid projectId", { field: "projectId" });
    const threadId = await removeKeptThread(pool, { threadId: id, projectId: projectId.data });
    return { status: 200, body: { threadId } };
  };
}
