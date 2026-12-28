// A kept conversation of one message with one stored attachment, written by the writers of the sharing job.
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { insertKeptMessage } from "../mail/sharedMail/keptMessages.js";
import { openSharedMailSource } from "../mail/sharedMail/sharedMailStore.js";
import { asSharedMailWriter } from "../mail/sharedMail/sharedMailWriter.js";
import { saveSpaceMailAttachment } from "../mail/sharedMail/spaceReads.js";
import { createKeptThread, lockKeptMail, syncKeptThreadProjects } from "../mail/sharedMail/spaceThreads.js";

export interface KeptMailFixture {
  threadId: string;
  emailId: string;
  attachmentId: string;
}

/** In the scope of the tenant that keeps it; `userId` is whoever added it to `projectId`. */
export function seedKeptMail(
  pool: Pool,
  input: { userId: string; projectId: string; file?: { filename: string; contentType: string } },
): Promise<KeptMailFixture> {
  const file = input.file ?? { filename: "kept.pdf", contentType: "application/pdf" };
  const subject = `Kept ${randomUUID()}`;
  const contentHash = randomUUID().replaceAll("-", "").repeat(2);
  const bytes = { storageKey: `kept-fixture/${contentHash}`, byteSize: 3, contentHash, text: null };
  return asSharedMailWriter(() =>
    withTransaction(pool, async (client) => {
      await lockKeptMail(client);
      const threadId = await createKeptThread(client, subject);
      const attachment = {
        ...file,
        contentId: null,
        disposition: "attachment" as const,
        byteSize: bytes.byteSize,
        bytes,
      };
      const { emailId } = await insertKeptMessage(client, {
        threadId,
        message: {
          emailId: randomUUID(),
          messageId: `<${randomUUID()}@example.test>`,
          inReplyTo: null,
          references: null,
          envelope: { from: { address: "sender@example.test" } },
          previewText: "Kept",
          contentState: "full",
          messageKind: "message",
          subject,
          sender: "sender@example.test",
          recipients: "receiver@example.test",
          body: "<p>Kept</p>",
          date: "2026-10-16T10:00:00.000Z",
          attachments: [],
          mailboxless: false,
        },
        attachments: [attachment],
      });
      await openSharedMailSource(
        client,
        { threadId, userId: input.userId, sourceThreadId: randomUUID(), projectId: input.projectId },
        new Date().toISOString(),
      );
      await syncKeptThreadProjects(client, threadId);
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM mail_attachments WHERE tenant_id = app_tenant_default() AND message_item_id = $1",
        [emailId],
      );
      const attachmentId = rows[0]?.id;
      if (attachmentId === undefined) throw new Error("The kept attachment is missing");
      return { threadId, emailId, attachmentId };
    }),
  );
}

/** The attachment saved as a file of the project, in the scope of a member who may write. */
export function saveKeptAttachment(pool: Pool, mail: KeptMailFixture): Promise<{ fileItemId: string }> {
  return saveSpaceMailAttachment(pool, { emailId: mail.emailId, attachmentId: mail.attachmentId });
}
