// Writing one message of a conversation into a space, and filling one that was kept with its snippet only.
import type { PoolClient } from "pg";
import { findOrCreateBlob } from "../../blobs/blobsStore.js";
import { createItemWithClient, updateItemWithClient } from "../../chokePoint/itemWrites.js";
import { lockItemById } from "../../chokePoint/itemsStore.js";
import { EMAILS_MODULE_ID } from "../../seed/emailModuleKeys.js";
import { EMAIL_INGEST_ALLOWED_SYSTEM_KEYS, formatAddress } from "../ingest.js";
import { upsertMailMessageMeta } from "../mailMessageMetaStore.js";
import { buildMailPreviewFromBody } from "../mailPlainText.js";
import { buildMailSearchText } from "../mailSearchText.js";
import { touchMailThreads } from "../mailThreadChanges.js";
import { reindexItemSearch } from "../search.js";
import type { KeptBytes } from "./keptBytes.js";
import type { SourceAttachment, SourceMessage } from "./personalConversation.js";
import { requireSpaceDatabaseId } from "./spaceThreads.js";

/** An attachment as it is kept: `bytes` is `null` while the provider alone holds them. */
export interface KeptAttachment {
  filename: string;
  contentType: string;
  contentId: string | null;
  disposition: "attachment" | "inline";
  byteSize: number;
  bytes: KeptBytes | null;
}

export function keptAttachment(source: SourceAttachment, bytes: KeptBytes | null): KeptAttachment {
  return {
    filename: source.filename,
    contentType: source.contentType,
    contentId: source.contentId,
    disposition: source.disposition,
    byteSize: bytes?.byteSize ?? source.byteSize,
    bytes,
  };
}

/** Returns the storage keys the rows came to name; bytes another blob already held are not among them. */
async function insertAttachments(
  client: PoolClient,
  emailId: string,
  attachments: readonly KeptAttachment[],
): Promise<Set<string>> {
  const used = new Set<string>();
  for (const attachment of attachments) {
    let blobId: string | null = null;
    if (attachment.bytes !== null) {
      const blob = await findOrCreateBlob(client, {
        mimeType: attachment.contentType,
        byteSize: attachment.bytes.byteSize,
        storageKey: attachment.bytes.storageKey,
        contentHash: attachment.bytes.contentHash,
      });
      if (blob.storageKey === attachment.bytes.storageKey) used.add(blob.storageKey);
      blobId = blob.id;
    }
    await client.query(
      `INSERT INTO mail_attachments (message_item_id, blob_id, filename, content_type, content_id, disposition, byte_size)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        emailId,
        blobId,
        attachment.filename,
        attachment.contentType,
        attachment.contentId,
        attachment.disposition,
        attachment.byteSize,
      ],
    );
  }
  return used;
}

async function reindex(
  client: PoolClient,
  emailsDatabaseId: string,
  emailId: string,
  message: SourceMessage,
  body: string,
  attachments: readonly KeptAttachment[],
): Promise<void> {
  await reindexItemSearch(client, {
    itemId: emailId,
    databaseId: emailsDatabaseId,
    text: buildMailSearchText({
      subject: message.subject,
      senderName: message.envelope.from?.name,
      senderAddress: message.envelope.from?.address,
      ...(body === "" ? { bodyText: message.previewText ?? "" } : { bodyHtml: body }),
      extractedTexts: attachments.map((attachment) => attachment.bytes?.text ?? attachment.filename),
    }),
  });
}

export async function insertKeptMessage(
  client: PoolClient,
  input: { threadId: string; message: SourceMessage; attachments: readonly KeptAttachment[] },
): Promise<{ emailId: string; used: Set<string> }> {
  const { message, attachments, threadId } = input;
  const emailsDatabaseId = await requireSpaceDatabaseId(client, EMAILS_MODULE_ID);
  const full = message.contentState === "full";
  const body = full ? message.body : "";
  const item = await createItemWithClient(
    client,
    {
      databaseId: emailsDatabaseId,
      properties: {
        name: message.subject,
        sender: message.envelope.from ? formatAddress(message.envelope.from) : message.sender,
        recipients: message.recipients,
        body,
        ...(message.date === null ? {} : { date: message.date }),
      },
    },
    { allowedSystemKeys: EMAIL_INGEST_ALLOWED_SYSTEM_KEYS },
  );
  await upsertMailMessageMeta(client, {
    itemId: item.id,
    mailboxItemId: null,
    messageId: message.messageId,
    inReplyTo: message.inReplyTo,
    references: message.references ?? undefined,
    threadId,
    envelope: message.envelope,
    messageKind: message.messageKind,
    previewText: message.previewText,
    ingestedAt: new Date(),
    arrival: "backfill",
    contentState: message.contentState,
  });
  const used = await insertAttachments(client, item.id, attachments);
  await reindex(client, emailsDatabaseId, item.id, message, body, attachments);
  touchMailThreads(client, [threadId]);
  return { emailId: item.id, used };
}

/**
 * Gives a message kept with its snippet its body and attachments, replacing the attachments recorded by their
 * metadata. `false` when the message is gone or full already: the first content stands.
 */
export async function fillKeptMessage(
  client: PoolClient,
  input: { emailId: string; message: SourceMessage; body: string; attachments: readonly KeptAttachment[] },
): Promise<{ filled: boolean; used: Set<string> }> {
  const { emailId, message, body, attachments } = input;
  const emailsDatabaseId = await requireSpaceDatabaseId(client, EMAILS_MODULE_ID);
  await lockItemById(client, emailsDatabaseId, emailId);
  const claimed = await client.query<{ thread_id: string }>(
    `UPDATE mail_message_meta SET content_state = 'full', preview_text = $2
      WHERE tenant_id = app_tenant_default() AND item_id = $1 AND content_state = 'index'
      RETURNING thread_id`,
    [emailId, buildMailPreviewFromBody(undefined, body) || message.previewText],
  );
  const [kept] = claimed.rows;
  if (claimed.rowCount === 0 || kept === undefined) return { filled: false, used: new Set() };
  await updateItemWithClient(
    client,
    { databaseId: emailsDatabaseId, itemId: emailId, propertiesPatch: { body } },
    { allowedSystemKeys: EMAIL_INGEST_ALLOWED_SYSTEM_KEYS },
  );
  // None is recorded for a message indexed without a list of its attachments.
  const replaced = await client.query(
    "DELETE FROM mail_attachments WHERE tenant_id = app_tenant_default() AND message_item_id = $1",
    [emailId],
  );
  if (replaced.rowCount === null) throw new Error("Replacing kept attachments answered no row count");
  const used = await insertAttachments(client, emailId, attachments);
  await reindex(client, emailsDatabaseId, emailId, message, body, attachments);
  touchMailThreads(client, [kept.thread_id]);
  return { filled: true, used };
}
