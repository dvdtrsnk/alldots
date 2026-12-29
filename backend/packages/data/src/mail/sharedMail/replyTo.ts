// Answering the mail of a shared project from one's own account: the message is read in the space, the draft is kept
// in the personal tenant with what it answers, and a sent answer alone is copied into the answered thread.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getBlob } from "../../blobs/blobsStore.js";
import { assertMemberMayWrite, withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { logger } from "../logger.js";
import { listDraftAttachments } from "../mailDraftAttachmentFiles.js";
import { getMailDraft, type MailDraftReplyTo } from "../mailDraftsStore.js";
import { getMailMessageMetaByItemId, type MailEnvelopeAddress } from "../mailMessageMetaStore.js";
import { resolveMailModuleIds } from "../mailModuleIds.js";
import {
  listKeptSourceMessages,
  readThreadWithAliases,
  type SourceAttachment,
  type SourceMessage,
} from "./personalConversation.js";
import { copyBatch, type CopyRun, type CopyTarget, type SharedMailRuntime } from "./shareMailThreadJob.js";
import { inKeptSpace, mayKeepMail, readKeeperRole } from "./sharedMailSpace.js";
import { addMovedSharedMailContribution, listSharedMailSources, openSharedMailSource } from "./sharedMailStore.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import { lockKeptMail } from "./spaceThreads.js";

/** What a reply or a forward is made from. */
export interface ReplySource {
  subject: string;
  senderText: string;
  body: string;
  date: string | null;
  envelope: {
    from?: MailEnvelopeAddress;
    to?: MailEnvelopeAddress[];
    cc?: MailEnvelopeAddress[];
    replyTo?: MailEnvelopeAddress[];
  };
  messageId: string;
  references: string[];
  ingestedAt: Date | null;
}

export interface DraftReplyToView extends MailDraftReplyTo {
  /** The projects whose members see the answered thread, and will see the answer. */
  projectIds: string[];
}

/** 404 for a user who is no member of the space, or a message it does not hold. */
export async function readReplySource(pool: Pool, userId: string, replyTo: MailDraftReplyTo): Promise<ReplySource> {
  const membership = await getActiveSpaceMembership(pool, replyTo.spaceId, userId);
  if (membership === null) throw new NotFoundError("Source message not found");
  return inKeptSpace(replyTo.spaceId, userId, membership.role, () =>
    withTransaction(pool, async (client) => {
      const meta = await getMailMessageMetaByItemId(client, replyTo.emailId);
      const { rows } = await client.query<{ name: string; sender: string; body: string; date: string | null }>(
        `SELECT COALESCE(properties->>'name', '') AS name, COALESCE(properties->>'sender', '') AS sender,
           COALESCE(properties->>'body', '') AS body, NULLIF(properties->>'date', '') AS date
           FROM items WHERE tenant_id = app_tenant_default() AND id = $1 AND deleted_at IS NULL`,
        [replyTo.emailId],
      );
      const item = rows[0];
      if (meta === null || item === undefined) throw new NotFoundError("Source message not found");
      return {
        subject: item.name,
        senderText: item.sender,
        body: item.body,
        date: item.date,
        envelope: meta.envelope,
        messageId: meta.messageId,
        references: meta.references,
        ingestedAt: meta.ingestedAt,
      };
    }),
  );
}

/** The projects of the thread's live sources; a project trashed since takes no answer. */
async function listAnsweredProjects(client: PoolClient, threadId: string): Promise<string[]> {
  const sources = await listSharedMailSources(client, { threadId });
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL",
    [sources.map((source) => source.projectId)],
  );
  return rows.map((row) => row.id);
}

/** The kept thread of the message and its projects, for a member; `null` for anybody else or an erased message. */
async function readRepliedThread(
  pool: Pool,
  userId: string,
  replyTo: MailDraftReplyTo,
): Promise<{ role: "owner" | "editor" | "viewer"; threadId: string; projectIds: string[] } | null> {
  const membership = await getActiveSpaceMembership(pool, replyTo.spaceId, userId);
  if (membership === null) return null;
  return inKeptSpace(replyTo.spaceId, userId, membership.role, () =>
    withTransaction(pool, async (client) => {
      const threadId = (await getMailMessageMetaByItemId(client, replyTo.emailId))?.threadId;
      if (!threadId) return null;
      return { role: membership.role, threadId, projectIds: await listAnsweredProjects(client, threadId) };
    }),
  );
}

/**
 * What the draft answers, as its reader is told: absent for a draft that answers nothing of a space, and for a user
 * who is no member of it any more.
 */
export async function describeReplyTo(
  pool: Pool,
  userId: string,
  draftItemId: string,
): Promise<DraftReplyToView | null> {
  const draft = await withTransaction(pool, (client) => getMailDraft(client, draftItemId));
  if (!draft?.replyTo) return null;
  const thread = await readRepliedThread(pool, userId, draft.replyTo);
  return thread === null ? null : { ...draft.replyTo, projectIds: thread.projectIds };
}

export const shareMailReplyPayloadSchema = z.object({
  spaceId: z.uuid(),
  emailId: z.uuid(),
  draftItemId: z.uuid(),
});

/**
 * The sent message as it may be copied, with every id of its thread; `null` when it may not be. The files attached to
 * its draft are its attachments, also while the provider's copy of it has not brought any.
 */
async function readSentAnswer(
  client: PoolClient,
  draftItemId: string,
): Promise<{ message: SourceMessage; sourceThreadIds: string[] } | null> {
  const ownThreadId = (await getMailMessageMetaByItemId(client, draftItemId))?.threadId;
  const thread = ownThreadId ? await readThreadWithAliases(client, ownThreadId) : null;
  if (thread === null) return null;
  const messages = await listKeptSourceMessages(client, thread.threadId);
  const message = messages.find((candidate) => candidate.emailId === draftItemId);
  if (message === undefined) return null;
  const attached: SourceAttachment[] = [];
  for (const file of await listDraftAttachments(client, await resolveMailModuleIds(client), draftItemId)) {
    const blob = await getBlob(client, file.blobId);
    if (blob === null) throw new Error("An attached file of a sent answer has no blob");
    attached.push({
      attachmentId: file.fileItemId,
      filename: file.filename,
      contentType: blob.mimeType,
      contentId: null,
      disposition: "attachment",
      byteSize: file.byteSize,
      blobId: blob.id,
      storageKey: blob.storageKey,
      contentHash: blob.contentHash,
      providerPart: null,
    });
  }
  return {
    message: attached.length === 0 ? message : { ...message, attachments: attached },
    sourceThreadIds: thread.ids,
  };
}

/**
 * Where a sent answer goes: the thread of the answered message, read under the kept-mail locks. Each of its projects
 * gets a source of the sender that stands for nothing in their own tenant, except one where they have a live source of
 * the answer's own thread, which that thread's job brings the answer to.
 */
function answeredThread(
  run: CopyRun,
  answer: { userId: string; emailId: string; sourceThreadIds: readonly string[] },
): CopyTarget {
  const { userId, emailId, sourceThreadIds } = answer;
  return {
    write: (work) =>
      run.space(() =>
        withTransaction(run.pool, (client) =>
          asSharedMailWriter(async () => {
            assertMemberMayWrite();
            await lockKeptMail(client);
            const threadId = (await getMailMessageMetaByItemId(client, emailId))?.threadId;
            if (!threadId) return null;
            const own = await listSharedMailSources(client, { userId, sourceThreadIds });
            const brought = new Set(own.map((source) => source.projectId));
            const projectIds = (await listAnsweredProjects(client, threadId)).filter((id) => !brought.has(id));
            if (projectIds.length === 0) return null;
            const result = await work(client, threadId);
            for (const projectId of projectIds) {
              const source = { threadId, userId, sourceThreadId: threadId, projectId };
              // Every take-out seen under the lock is older than this answer's copy, so its source opens again.
              await openSharedMailSource(client, source, "infinity");
            }
            return result;
          }),
        ),
      ),
    record: (client, keptEmailId) =>
      addMovedSharedMailContribution(client, { emailId: keptEmailId, userId, contentError: null }),
  };
}

/**
 * The `shareMailReply` job, in the sender's personal tenant: the sent answer alone is copied into the thread it answers,
 * for an owner or editor. An answered thread that was taken out meanwhile gets nothing.
 */
export async function handleShareMailReplyTask(
  pool: Pool,
  runtime: SharedMailRuntime,
  payload: unknown,
): Promise<void> {
  const { spaceId, emailId, draftItemId } = shareMailReplyPayloadSchema.parse(payload);
  const sent = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    answer: await readSentAnswer(client, draftItemId),
  }));
  const { userId, answer } = sent;
  if (userId === null || answer === null) return;
  const answered = await readRepliedThread(pool, userId, { spaceId, emailId });
  if (answered === null || !mayKeepMail(answered.role)) return;
  const run: CopyRun = {
    pool,
    providers: runtime.providers,
    space: (work) => inKeptSpace(spaceId, userId, answered.role, work),
  };
  const target = answeredThread(run, { userId, emailId, sourceThreadIds: answer.sourceThreadIds });
  try {
    await copyBatch(run, target, [answer.message]);
  } catch (error) {
    // The member left, or became a viewer, while the job ran.
    if (mayKeepMail(await readKeeperRole(pool, spaceId, userId))) throw error;
    const errorName = error instanceof Error ? error.name : typeof error;
    logger.warn({ spaceId, errorName }, "A sent answer was not shared: the member can no longer keep mail");
  }
}
