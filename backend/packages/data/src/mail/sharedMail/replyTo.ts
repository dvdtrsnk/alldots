// Answering the mail of a shared project from one's own account: the message is read in the space, the draft is kept
// in the personal tenant with what it answers, and a sent answer joins the same projects.
import type { Pool } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../../auth/usersStore.js";
import { withTransaction } from "../../db/pool.js";
import { NotFoundError } from "../../errors.js";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { getMailDraft, type MailDraftReplyTo } from "../mailDraftsStore.js";
import { getMailMessageMetaByItemId, type MailEnvelopeAddress } from "../mailMessageMetaStore.js";
import { inKeptSpace, mayKeepMail } from "./sharedMailSpace.js";
import { listSharedMailSources } from "./sharedMailStore.js";
import { addThreadToSpaceProject } from "./threadSharing.js";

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
      const sources = await listSharedMailSources(client, { threadId });
      // A project trashed since takes no answer.
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND deleted_at IS NULL",
        [sources.map((source) => source.projectId)],
      );
      return { role: membership.role, threadId, projectIds: rows.map((row) => row.id) };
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
 * The `shareMailReply` job, in the sender's personal tenant: the sent answer's thread is added to the projects of the
 * thread it answers, for an owner or editor. An answered thread that was taken out meanwhile gets nothing.
 */
export async function handleShareMailReplyTask(pool: Pool, payload: unknown): Promise<void> {
  const { spaceId, emailId, draftItemId } = shareMailReplyPayloadSchema.parse(payload);
  const sent = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    threadId: (await getMailMessageMetaByItemId(client, draftItemId))?.threadId ?? null,
  }));
  const { userId, threadId } = sent;
  if (userId === null || threadId === null) return;
  const answered = await readRepliedThread(pool, userId, { spaceId, emailId });
  if (answered === null || !mayKeepMail(answered.role)) return;
  for (const projectId of answered.projectIds) {
    await addThreadToSpaceProject(pool, {
      userId,
      requestedThreadId: threadId,
      spaceId,
      projectId,
      intoThreadId: answered.threadId,
    });
  }
}
