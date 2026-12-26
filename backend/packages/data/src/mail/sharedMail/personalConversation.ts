// What of a thread of the tenant in scope may be kept in a space, read from a personal tenant. Bcc, drafts, messages
// only in Junk or Trash, read and flag state, folders and the mailbox are not part of what is returned.
import type { PoolClient } from "pg";
import { z } from "zod";
import { MAIL_CONTENT_STATES } from "../mailContentState.js";
import type { MailEnvelopeAddress } from "../mailMessageMetaStore.js";
import { resolveMailModuleIds } from "../mailModuleIds.js";

const address = z.object({ name: z.string().optional(), address: z.string() });
/** The envelope without `bcc` and whatever else it may carry. */
const keptEnvelope = z.object({
  from: address.optional(),
  to: z.array(address).optional(),
  cc: z.array(address).optional(),
  replyTo: z.array(address).optional(),
});

export interface KeptEnvelope {
  from?: MailEnvelopeAddress;
  to?: MailEnvelopeAddress[];
  cc?: MailEnvelopeAddress[];
  replyTo?: MailEnvelopeAddress[];
}

const attachmentRow = z.object({
  attachmentId: z.uuid(),
  filename: z.string(),
  contentType: z.string(),
  contentId: z.string().nullable(),
  disposition: z.enum(["attachment", "inline"]),
  byteSize: z.number(),
  blobId: z.uuid().nullable(),
  storageKey: z.string().nullable(),
  contentHash: z.string().nullable(),
  providerPart: z.string().nullable(),
});

export type SourceAttachment = z.infer<typeof attachmentRow>;

const messageRow = z.object({
  email_id: z.uuid(),
  message_id: z.string(),
  in_reply_to: z.string().nullable(),
  references: z.array(z.string()).nullable(),
  envelope: keptEnvelope,
  preview_text: z.string().nullable(),
  content_state: z.enum(MAIL_CONTENT_STATES),
  message_kind: z.enum(["message", "dsn"]),
  subject: z.string(),
  sender: z.string(),
  recipients: z.string(),
  body: z.string(),
  date: z.string().nullable(),
  attachments: z.array(attachmentRow),
  mailboxless: z.boolean(),
});

export interface SourceMessage {
  emailId: string;
  messageId: string;
  inReplyTo: string | null;
  references: string[] | null;
  envelope: KeptEnvelope;
  previewText: string | null;
  contentState: "full" | "index";
  messageKind: "message" | "dsn";
  subject: string;
  sender: string;
  recipients: string;
  body: string;
  date: string | null;
  attachments: SourceAttachment[];
  mailboxless: boolean;
}

/** What makes a message the same one in two mailboxes. */
export function identityOf(message: SourceMessage) {
  return { messageId: message.messageId, senderAddress: message.envelope.from?.address ?? null, date: message.date };
}

export async function listThreadEmailIds(client: PoolClient, threadId: string): Promise<string[]> {
  const { rows } = await client.query<{ item_id: string }>(
    "SELECT item_id FROM mail_message_meta WHERE tenant_id = app_tenant_default() AND thread_id = $1",
    [threadId],
  );
  return rows.map((row) => row.item_id);
}

const FOLDER_DEFINITION_CTE = `WITH folder_definition AS (
       SELECT rd.id, rd.property_id_a = p.id AS email_is_a
         FROM properties p JOIN relation_definitions rd ON p.id IN (rd.property_id_a, rd.property_id_b)
        WHERE p.database_id = $2 AND p.key = 'folder'
     )`;

/** The messages that may be kept, as `m` with its item `i`, in a statement with the CTE above; `$2` is the Emails database. */
const KEPT_MESSAGES_FROM = `FROM mail_message_meta m
     JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id AND i.database_id = $2 AND i.deleted_at IS NULL
     LEFT JOIN LATERAL (
       SELECT count(*) AS held,
         bool_and(COALESCE(folder.properties->>'specialPurpose' IN ('junk', 'trash', 'drafts'), false)) AS only_aside,
         bool_or(COALESCE(folder.properties->>'specialPurpose' IN ('junk', 'trash', 'drafts'), false)) AS any_aside
  FROM folder_definition fd
       JOIN item_relations r ON r.tenant_id = m.tenant_id AND r.relation_definition_id = fd.id
         AND (CASE WHEN fd.email_is_a THEN r.item_a ELSE r.item_b END) = m.item_id
       JOIN items folder ON folder.tenant_id = m.tenant_id AND folder.deleted_at IS NULL
         AND folder.id = CASE WHEN fd.email_is_a THEN r.item_b ELSE r.item_a END
     ) f ON true
     LEFT JOIN mail_account_sync_state account ON account.tenant_id = m.tenant_id AND account.item_id = m.mailbox_item_id
     WHERE m.tenant_id = app_tenant_default()
       -- A Gmail message in Trash or Junk keeps its labels, which are folders too.
       AND NOT (f.held > 0 AND CASE WHEN account.sync_mode = 'gmail_api' THEN f.any_aside ELSE f.only_aside END)
       AND NOT EXISTS (SELECT 1 FROM mail_drafts d
                        WHERE d.tenant_id = m.tenant_id AND d.email_item_id = m.item_id AND d.sent_at IS NULL)`;

/**
 * The messages of the thread that may be kept, oldest first. A message is left out while it is an unsent draft, and
 * when each folder that holds it is Junk, Trash or Drafts; a message in no folder is one.
 */
export async function listKeptSourceMessages(client: PoolClient, threadId: string): Promise<SourceMessage[]> {
  const { emailsDatabaseId } = await resolveMailModuleIds(client);
  const { rows } = await client.query(
    `${FOLDER_DEFINITION_CTE}
     SELECT m.item_id AS email_id, m.message_id, m.in_reply_to, m."references", m.envelope, m.preview_text,
       m.content_state, m.message_kind, m.mailbox_item_id IS NULL AS mailboxless,
       COALESCE(i.properties->>'name', '') AS subject, COALESCE(i.properties->>'sender', '') AS sender,
       COALESCE(i.properties->>'recipients', '') AS recipients, COALESCE(i.properties->>'body', '') AS body,
       NULLIF(i.properties->>'date', '') AS date,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('attachmentId', a.id, 'filename', a.filename,
           'contentType', a.content_type, 'contentId', a.content_id, 'disposition', a.disposition,
           'byteSize', a.byte_size, 'blobId', a.blob_id, 'storageKey', b.storage_key, 'contentHash', b.content_hash,
           'providerPart', a.provider_part) ORDER BY a.filename, a.id)
         FROM mail_attachments a LEFT JOIN blobs b ON b.tenant_id = a.tenant_id AND b.id = a.blob_id
        WHERE a.tenant_id = m.tenant_id AND a.message_item_id = m.item_id), '[]'::jsonb) AS attachments
     ${KEPT_MESSAGES_FROM}
       AND m.thread_id = $1
     ORDER BY NULLIF(i.properties->>'date', '') NULLS FIRST, m.item_id`,
    [threadId, emailsDatabaseId],
  );
  return rows.map((raw) => {
    const row = messageRow.parse(raw);
    return {
      emailId: row.email_id,
      messageId: row.message_id,
      inReplyTo: row.in_reply_to,
      references: row.references,
      envelope: row.envelope,
      previewText: row.preview_text,
      contentState: row.content_state,
      messageKind: row.message_kind,
      subject: row.subject,
      sender: row.sender,
      recipients: row.recipients,
      body: row.body,
      date: row.date,
      attachments: row.attachments,
      mailboxless: row.mailboxless,
    };
  });
}

/** Of the threads named, those with a message that may be kept. */
export async function listThreadsWithKeptMessages(client: PoolClient, threadIds: readonly string[]): Promise<string[]> {
  const { emailsDatabaseId } = await resolveMailModuleIds(client);
  const { rows } = await client.query<{ thread_id: string }>(
    `${FOLDER_DEFINITION_CTE}
     SELECT DISTINCT m.thread_id ${KEPT_MESSAGES_FROM}
       AND m.thread_id = ANY($1::uuid[])`,
    [[...threadIds], emailsDatabaseId],
  );
  return rows.map((row) => row.thread_id);
}

/** The live thread of the id or of the one it was merged into, and every id merged into it. */
export async function readThreadWithAliases(
  client: PoolClient,
  threadId: string,
): Promise<{ threadId: string; itemId: string; ids: string[] } | null> {
  const { rows } = await client.query(
    `SELECT t.id, t.item_id,
       ARRAY(SELECT a.from_thread_id FROM mail_thread_aliases a
              WHERE a.tenant_id = t.tenant_id AND a.to_thread_id = t.id) AS aliases
     FROM mail_threads t
     WHERE t.tenant_id = app_tenant_default() AND t.id = COALESCE(
       (SELECT to_thread_id FROM mail_thread_aliases
         WHERE tenant_id = app_tenant_default() AND from_thread_id = $1), $1)`,
    [threadId],
  );
  if (rows[0] === undefined) return null;
  const row = z.object({ id: z.uuid(), item_id: z.uuid(), aliases: z.array(z.uuid()) }).parse(rows[0]);
  return { threadId: row.id, itemId: row.item_id, ids: [row.id, ...row.aliases] };
}
