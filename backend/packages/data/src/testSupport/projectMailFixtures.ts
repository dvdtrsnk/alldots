// Mail in a personal tenant around a shared project: an account, received messages, and the copy jobs of the queue.
import { Readable } from "node:stream";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { handleShareMailThreadTask } from "../mail/sharedMail/shareMailThreadJob.js";
import { addThreadToSpaceProject } from "../mail/sharedMail/threadSharing.js";
import { transferStorages } from "../projectTransfer/transferStorage.js";
import {
  createMoveFixtureIngest,
  createMoveFixtureMailbox,
  MOVE_FIXTURE_OWN_ADDRESS,
  moveFixtureThreadOf,
  type MoveFixtureMailbox,
} from "./mailThreadMoveFixtures.js";
import { endShare, shareWithEditor } from "./projectReturnFixtures.js";
import { newShareOwner, queuedJobs, runTransferStrictly, type ShareOwner } from "./projectTransferFixtures.js";
import { drainSyncJobs } from "./returnedContentFixtures.js";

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

/** Adds the member's thread to the project of the space and runs the copy job. */
export async function addKeptConversation(
  admin: Pool,
  pool: Pool,
  add: { member: ShareOwner; threadId: string; spaceId: string; projectId: string },
): Promise<void> {
  const { member, threadId, spaceId, projectId } = add;
  await runInTenant(
    member.tenantId,
    () => addThreadToSpaceProject(pool, { userId: member.userId, requestedThreadId: threadId, spaceId, projectId }),
    member.userId,
  );
  await copyConversations(admin, pool);
}

/** A shared project with a subproject, and an editor of it with a mail account. */
export async function sharedProjectWithEditorMail(
  admin: Pool,
  pool: Pool,
  /** Puts more into the project before it is shared. */
  fill?: (owner: ShareOwner, projects: { project: string; subproject: string }) => Promise<void>,
) {
  const owner = await newShareOwner(admin, pool);
  const editor = await newShareOwner(admin, pool);
  const project = await owner.world.newProject({ name: "Garden" });
  const subproject = await owner.world.newProject({ name: "Orders" });
  await owner.world.addSubproject(project, subproject);
  await fill?.(owner, { project, subproject });
  const shared = await shareWithEditor(admin, pool, owner, project, editor);
  const account = await addMailAccount(pool, editor);
  const add = (threadId: string, projectId: string) =>
    addKeptConversation(admin, pool, { member: editor, threadId, spaceId: shared.spaceId, projectId });
  return { owner, editor, project, subproject, shared, account, add };
}

/** The conversations of a tenant, each with the names of the projects it is shown at and its number of messages. */
export async function shownConversations(admin: Pool, tenantId: string) {
  const { rows } = await admin.query<{ thread: string; projects: string[] | null; messages: number }>(
    `SELECT t.id AS thread,
       (SELECT array_agg(p.properties->>'name' ORDER BY p.properties->>'name') FROM item_relations r
          JOIN items p ON p.tenant_id = r.tenant_id AND p.id IN (r.item_a, r.item_b)
          JOIN databases d ON d.id = p.database_id AND d.tenant_id = p.tenant_id AND d.owner_module_id = 'projects'
         WHERE r.tenant_id = t.tenant_id AND t.item_id IN (r.item_a, r.item_b)) AS projects,
       (SELECT count(*)::int FROM mail_message_meta m WHERE m.tenant_id = t.tenant_id AND m.thread_id = t.id)
         AS messages
     FROM mail_threads t WHERE t.tenant_id = $1 ORDER BY t.id`,
    [tenantId],
  );
  return rows;
}

/** Ends the sharing of the project and runs what that queued. */
export async function endSharing(admin: Pool, pool: Pool, owner: ShareOwner, projectId: string): Promise<void> {
  const transfer = await endShare(pool, owner, projectId);
  await runTransferStrictly(pool, transfer.id);
  await copyConversations(admin, pool);
  await drainSyncJobs(admin, pool);
}
