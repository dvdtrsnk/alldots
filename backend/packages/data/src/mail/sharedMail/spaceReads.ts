// What the members of a space read of its kept mail. The thread and message reads are the personal ones without what
// belongs to a mailbox: account, folders, read and flag state. Nothing here asks a provider.
import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { currentTenantScope } from "@alldots/shared";
import { withTransaction } from "../../db/pool.js";
import { MailContentUnavailableError } from "../mailMessageContent.js";
import { NotFoundError, ValidationError } from "../../errors.js";
import { listSpaceMembers } from "../../tenancy/membershipsStore.js";
import { PROJECTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { saveMailAttachmentFile } from "../attachments.js";
import { sanitizeMailHtml } from "../htmlSanitize.js";
import { readMailMessageAttachments } from "../mailMessageAttachments.js";
import { htmlToPlainText } from "../mailPlainText.js";
import { getMailThreadDetail } from "../mailThreadDetail.js";
import { listMailThreads, parseMailThreadListCursor } from "../mailThreadListQuery.js";
import { listSharedMailSources } from "./sharedMailStore.js";
import { lockKeptMail, resolveKeptThreadId } from "./spaceThreads.js";
import { createRelationWithClient } from "../../chokePoint/relationOps.js";
import { getPropertyByKey } from "../../chokePoint/propertiesStore.js";
import { getRelationDefinitionByPropertyId, listRelationsForItem } from "../../chokePoint/relationsStore.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { FILES_MODULE_ID } from "../../seed/tenDatabaseKeys.js";

export interface SpaceRequest {
  spaceId: string;
  userId: string;
  role: "owner" | "editor" | "viewer";
}

/** The member the request acts for when it is the space form of a route; `null` in a personal tenant. */
export function spaceRequest(): SpaceRequest | null {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || !scope.member) return null;
  return { spaceId: scope.tenantId, userId: scope.member.userId, role: scope.member.role };
}

export async function listSpaceMailThreads(pool: Pool, url: URL) {
  const parsed = z.uuid().safeParse(url.searchParams.get("projectId"));
  if (!parsed.success) throw new ValidationError("'projectId' is required", { field: "projectId" });
  const projectId = parsed.data;
  const rawCursor = url.searchParams.get("cursor");
  const cursor = rawCursor === null ? null : parseMailThreadListCursor(rawCursor);
  const limit = 50;
  const filters: Parameters<typeof listMailThreads>[3] = {
    box: "inbox",
    folderId: null,
    mailboxId: null,
    projectId,
    includeSubprojects: true,
    unread: false,
  };
  const rows = await withTransaction(
    pool,
    async (client) => {
      // A kept message is in no folder, so no box of the list holds it: every thread of the space is named.
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM mail_threads WHERE tenant_id = app_tenant_default()",
      );
      return listMailThreads(client, limit, cursor, { ...filters, threadIds: rows.map((row) => row.id) });
    },
    { isolation: "repeatable_read" },
  );
  const threads = rows.slice(0, limit).map((row) => {
    const { mailboxes: _mailboxes, unread: _unread, flagged: _flagged, hasSempDraft: _draft, ...kept } = row;
    return kept;
  });
  const last = threads.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? Buffer.from(JSON.stringify({ at: last.lastMessageAt, id: last.threadId })).toString("base64url")
      : null;
  return { threads, nextCursor };
}

async function listThreadProjects(client: PoolClient, threadItemId: string) {
  const threads = await client.query<{ database_id: string }>(
    "SELECT database_id FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
    [threadItemId],
  );
  const property = threads.rows[0] && (await getPropertyByKey(client, threads.rows[0].database_id, "project"));
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!definition) throw new Error("Threads.project is not seeded");
  const edges = await listRelationsForItem(client, definition.id, threadItemId);
  const projects = await getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
  const { rows } = await client.query<{ id: string; name: string | null }>(
    `SELECT id, properties->>'name' AS name FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
      ORDER BY id`,
    [projects?.id, edges.map((edge) => (edge.itemA === threadItemId ? edge.itemB : edge.itemA))],
  );
  return rows.map((row) => ({ id: row.id, name: row.name ?? "" }));
}

/** `id` is the thread's or its Threads item's. */
export async function getSpaceMailThreadDetail(
  pool: Pool,
  member: SpaceRequest,
  id: string,
  allowRemoteImages: boolean,
) {
  return withTransaction(
    pool,
    async (client) => {
      const threadId = await resolveKeptThreadId(client, id);
      if (threadId === null) throw new NotFoundError("Thread not found");
      const detail = await getMailThreadDetail(client, threadId, allowRemoteImages);
      const { rows } = await client.query<{ item_id: string }>(
        "SELECT item_id FROM mail_threads WHERE tenant_id = app_tenant_default() AND id = $1",
        [threadId],
      );
      const itemId = rows[0]?.item_id;
      if (itemId === undefined) throw new NotFoundError("Thread not found");
      const sources = await listSharedMailSources(client, { threadId });
      const adders = new Set(sources.map((source) => source.userId));
      const members = await listSpaceMembers(client, member.spaceId);
      const { mailboxes: _mailboxes, unread: _unread, flagged: _flagged, ...kept } = detail;
      return {
        ...kept,
        messages: detail.messages.map((message) => {
          const { mailboxId: _box, folderPurpose: _folder, read: _read, flagged: _flag, ...rest } = message;
          return rest;
        }),
        itemId,
        projects: await listThreadProjects(client, itemId),
        addedBy: members
          .filter((other) => adders.has(other.userId))
          .map((other) => ({ userId: other.userId, displayName: other.displayName })),
        // A source a move made names the kept thread itself, not a thread of the member.
        mine:
          sources.find((source) => source.userId === member.userId && source.sourceThreadId !== source.threadId)
            ?.sourceThreadId ?? null,
        canRemove: member.role !== "viewer",
      };
    },
    { isolation: "repeatable_read" },
  );
}

interface StoredContent {
  content_state: "full" | "index";
  body: string | null;
  content_error: string | null;
}

export type SpaceMailMessageContent = Awaited<ReturnType<typeof readSpaceMailContent>>;

/** A message of the space: its stored body, or `remote` with why it is not there. */
export async function readSpaceMailContent(pool: Pool, emailId: string, allowRemoteImages: boolean) {
  return withTransaction(
    pool,
    async (client) => {
      const { rows } = await client.query<StoredContent>(
        `SELECT m.content_state, i.properties->>'body' AS body,
           (SELECT s.content_error FROM shared_mail_messages s
             WHERE s.tenant_id = m.tenant_id AND s.email_id = m.item_id AND s.content_error IS NOT NULL
             LIMIT 1) AS content_error
           FROM mail_message_meta m
           JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id AND i.deleted_at IS NULL
          WHERE m.tenant_id = app_tenant_default() AND m.item_id = $1`,
        [emailId],
      );
      const row = rows[0];
      if (row === undefined) throw new NotFoundError("Message not found");
      const full = row.content_state === "full";
      const body = full ? (row.body ?? "") : "";
      return {
        emailId,
        contentState: full ? ("full" as const) : ("remote" as const),
        reason: full ? null : row.content_error,
        bodyHtml: sanitizeMailHtml(body, { allowRemoteImages }),
        bodyText: htmlToPlainText(body),
        fetchedAt: null,
        expiresAt: null,
        attachments: await readMailMessageAttachments(client, emailId),
      };
    },
    { isolation: "repeatable_read" },
  );
}

/** A Files item of the thread's projects for a stored attachment; saving it again answers the same item. */
export async function saveSpaceMailAttachment(
  pool: Pool,
  input: { emailId: string; attachmentId: string },
): Promise<{ fileItemId: string }> {
  return withTransaction(pool, async (client) => {
    await lockKeptMail(client);
    const { rows } = await client.query<{ blob_id: string | null; thread_item_id: string | null }>(
      `SELECT a.blob_id, t.item_id AS thread_item_id FROM mail_attachments a
         JOIN mail_message_meta m ON m.tenant_id = a.tenant_id AND m.item_id = a.message_item_id
         JOIN mail_threads t ON t.tenant_id = m.tenant_id AND t.id = m.thread_id
        WHERE a.tenant_id = app_tenant_default() AND a.id = $1 AND a.message_item_id = $2`,
      [input.attachmentId, input.emailId],
    );
    const attachment = rows[0];
    if (attachment === undefined || attachment.thread_item_id === null) throw new NotFoundError("Attachment not found");
    // Its bytes were never read from the provider of whoever added the message.
    if (attachment.blob_id === null) throw new MailContentUnavailableError("messageNotFound");
    const { fileItemId } = await saveMailAttachmentFile(client, {
      messageItemId: input.emailId,
      attachmentId: input.attachmentId,
      fetched: null,
    });
    await fileInProjects(client, fileItemId, await listThreadProjects(client, attachment.thread_item_id));
    return { fileItemId };
  });
}

async function fileInProjects(
  client: PoolClient,
  fileItemId: string,
  projects: readonly { id: string }[],
): Promise<void> {
  const files = await getDatabaseByModuleId(client, FILES_MODULE_ID);
  const property = files && (await getPropertyByKey(client, files.id, "projects"));
  const definition = property ? await getRelationDefinitionByPropertyId(client, property.id) : null;
  if (!property || !definition) throw new Error("Files.projects is not seeded");
  const linked = new Set(
    (await listRelationsForItem(client, definition.id, fileItemId)).map((edge) =>
      edge.itemA === fileItemId ? edge.itemB : edge.itemA,
    ),
  );
  for (const project of projects) {
    if (linked.has(project.id)) continue;
    await createRelationWithClient(client, {
      relationPropertyId: property.id,
      callerItemId: fileItemId,
      targetItemId: project.id,
    });
  }
}
