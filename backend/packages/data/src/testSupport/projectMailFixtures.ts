// Mail in a personal tenant around a shared project: an account, received messages, and the copy jobs of the queue.
import { Readable } from "node:stream";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { handleShareMailThreadTask } from "../mail/sharedMail/shareMailThreadJob.js";
import { transferStorages } from "../projectTransfer/transferStorage.js";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  MOVE_FIXTURE_OWN_ADDRESS,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "./mailThreadMoveFixtures.js";
import { queuedJobs, type ShareOwner } from "./projectTransferFixtures.js";

export interface MailAccount extends ShareOwner {
  mailbox: MoveFixtureMailbox;
}

export async function addMailAccount(pool: Pool, owner: ShareOwner): Promise<MailAccount> {
  const mailbox = await runInTenant(owner.tenantId, () =>
    createMoveFixtureMailbox(pool, { name: "Account", kind: "gmail", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
  );
  return { ...owner, mailbox };
}

export interface ReceivedMessage {
  emailId: string;
  threadId: string;
  threadItemId: string;
}

/** A message in the account's Inbox, from someone else; `file` gives it a stored attachment. */
export async function receiveMail(
  pool: Pool,
  account: MailAccount,
  sent: { id: string; day: number; refs?: string[]; file?: boolean },
): Promise<ReceivedMessage> {
  const ingest = createMoveFixtureIngest(pool, transferStorages().mailAttachments);
  return runInTenant(account.tenantId, async () => {
    const emailId = await ingest({
      id: sent.id,
      day: sent.day,
      mailbox: account.mailbox,
      folders: ["inbox"],
      refs: sent.refs ?? [],
      subject: "Garden plan",
      from: "writer@example.test",
      content: {
        contentState: "full",
        bodyText: sent.id,
        attachments: sent.file
          ? [
              {
                filename: "plan.pdf",
                contentType: "application/pdf",
                contentId: null,
                disposition: "attachment" as const,
                openStream: () => Readable.from([Buffer.from(`%PDF-1.4 ${sent.id}`)]),
              },
            ]
          : [],
      },
    });
    const threadId = await moveFixtureThreadOf(pool, emailId);
    const { rows } = await pool.query<{ item_id: string }>("SELECT item_id FROM mail_threads WHERE id = $1", [
      threadId,
    ]);
    const threadItemId = rows[0]?.item_id;
    if (threadItemId === undefined) throw new Error("The thread of the message is missing");
    return { emailId, threadId, threadItemId };
  });
}

/** Runs the copy jobs the queue holds, each in the tenant that queued it. */
export async function copyConversations(admin: Pool, pool: Pool): Promise<void> {
  const storage = transferStorages();
  const providers = { attachmentStorage: storage.mailAttachments, filesStorage: storage.files };
  for (const job of await queuedJobs(admin)) {
    if (job.task !== "shareMailThread" || job.tenantId === null) continue;
    await runInTenant(job.tenantId, () => handleShareMailThreadTask(pool, { providers }, job.payload));
  }
}
