// The `shareMailThread` job, in the personal tenant of the member who added a conversation: compares the thread with
// the space's copy and adds what is missing. Every transaction that writes holds the space's kept-mail locks and reads
// the live sources again, so a conversation that was taken out gets nothing back. It makes a source only to finish an
// add that stopped after its link was written.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../../auth/usersStore.js";
import { getBlob } from "../../blobs/blobsStore.js";
import { isCommitOutcomeUnknown, withTransaction } from "../../db/pool.js";
import {
  deleteStoredBytes,
  fetchRemoteAttachment,
  readAttachmentSource,
  storeProviderBytes,
} from "../mailAttachmentSave.js";
import {
  fetchProviderBody,
  MailContentUnavailableError,
  providerPhase,
  readLiveEmail,
  readMailMessageLocator,
  requireMailContentStorage,
  type MailContentProviders,
  type MailContentUnavailableReason,
} from "../mailMessageContent.js";
import { listDraftAttachments } from "../mailDraftAttachmentFiles.js";
import { getMailDraft } from "../mailDraftsStore.js";
import { resolveMailModuleIds } from "../mailModuleIds.js";
import { storableMailText } from "../storableMailText.js";
import { copyStoredBytes, discardKeptBytes, reserveKeptKey, type KeptBytes } from "./keptBytes.js";
import { fillKeptMessage, insertKeptMessage, keptAttachment, type KeptAttachment } from "./keptMessages.js";
import {
  identityOf,
  listKeptSourceMessages,
  listThreadEmailIds,
  readThreadWithAliases,
  type SourceAttachment,
  type SourceMessage,
} from "./personalConversation.js";
import { logger } from "../logger.js";
import {
  addSharedMailContribution,
  listSharedMailSources,
  listUnfilledContributions,
  moveSharedMailSource,
  setSharedMailContentError,
} from "./sharedMailStore.js";
import { inKeptSpace, mayKeepMail, readKeeperRole } from "./sharedMailSpace.js";
import { asSharedMailWriter } from "./sharedMailWriter.js";
import { findKeptMessage, lockKeptMail, mergeKeptThreads, syncKeptThreadProjects } from "./spaceThreads.js";
import { reconcileThreadAdds } from "./threadSharing.js";

/** What the job reads providers and stores files with. */
export interface SharedMailRuntime {
  providers: MailContentProviders;
}

let boundRuntime: SharedMailRuntime | null = null;

/** Bound by the composition root that runs the job, and cleared when its runner stops. */
export function setSharedMailRuntime(runtime: SharedMailRuntime | null): void {
  boundRuntime = runtime;
}

export function getSharedMailRuntime(): SharedMailRuntime | null {
  return boundRuntime;
}

/** Throws without a binding, so the queue keeps the job. */
export function requireSharedMailRuntime(): SharedMailRuntime {
  if (boundRuntime === null) throw new Error("The shared mail runtime is not bound");
  return boundRuntime;
}

export const shareMailThreadPayloadSchema = z.object({ spaceId: z.uuid(), threadId: z.uuid() });

const MESSAGES_PER_TRANSACTION = 50;

/** Per account, since the lane runs one job of the tenant at a time. */
const PROVIDER_READS_AT_ONCE = 3;

export interface CopyRun {
  pool: Pool;
  providers: MailContentProviders;
  /** Runs the work in the space as the member; everything else runs in the job's personal tenant. */
  space<T>(work: () => Promise<T>): Promise<T>;
}

/** Where copied messages go and what the space records of each. */
export interface CopyTarget {
  /**
   * Runs `work` in one transaction of the space that holds the kept-mail locks, on the thread the messages join.
   * `null`, with `work` not run, when nothing may be written.
   */
  write<T>(work: (client: PoolClient, keptThreadId: string) => Promise<T>): Promise<T | null>;
  record(client: PoolClient, emailId: string, sourceEmailId: string): Promise<void>;
}

interface Run extends CopyRun {
  userId: string;
  threadId: string;
  /** The thread's id and every id merged into it. */
  sourceThreadIds: string[];
}

/**
 * Holds the locks and the live sources of this conversation, moves them to the thread's present id and one kept
 * thread, and hands `write` that thread. `null` when no live source is left.
 */
async function writeKept<T>(
  run: Run,
  write: (client: PoolClient, keptThreadId: string) => Promise<T>,
): Promise<T | null> {
  return run.space(() =>
    withTransaction(run.pool, (client) =>
      asSharedMailWriter(async () => {
        await lockKeptMail(client);
        const sources = await listSharedMailSources(client, {
          userId: run.userId,
          sourceThreadIds: run.sourceThreadIds,
          includeRemoved: true,
          lock: true,
        });
        const live = sources.filter((source) => source.removedAt === null);
        const [target] = live.map((source) => source.threadId);
        if (target === undefined) return null;
        for (const source of sources) {
          await moveSharedMailSource(client, source, { threadId: source.threadId, sourceThreadId: run.threadId });
        }
        for (const other of new Set(live.map((source) => source.threadId))) {
          if (other !== target) await mergeKeptThreads(client, other, target);
        }
        return write(client, target);
      }),
    ),
  );
}

function rootsOf(providers: MailContentProviders) {
  return {
    primary: requireMailContentStorage(providers, "attachmentStorage"),
    alternate: requireMailContentStorage(providers, "filesStorage"),
  };
}

/** Copies the stored bytes of the attachments into the space, keyed by the source attachment's id. */
async function copyStoredAttachments(
  run: CopyRun,
  attachments: readonly SourceAttachment[],
  copies: Map<string, KeptBytes>,
): Promise<void> {
  const target = requireMailContentStorage(run.providers, "filesStorage");
  for (const attachment of attachments) {
    if (attachment.storageKey === null || copies.has(attachment.attachmentId)) continue;
    const key = await run.space(() => reserveKeptKey(run.pool, attachment.filename));
    copies.set(
      attachment.attachmentId,
      await copyStoredBytes(rootsOf(run.providers), target, { ...attachment, storageKey: attachment.storageKey }, key),
    );
  }
}

/** Removes the copies no row came to name. */
async function discardUnused(run: CopyRun, copies: Iterable<KeptBytes>, used: ReadonlySet<string>): Promise<void> {
  const storage = requireMailContentStorage(run.providers, "filesStorage");
  await discardKeptBytes(
    storage,
    [...copies].filter((copy) => !used.has(copy.storageKey)),
  );
}

/**
 * A sent answer with the files attached to its draft, which are its attachments also while the provider's copy of it
 * has not brought any; every other message as it is.
 */
async function withDraftFiles(client: PoolClient, message: SourceMessage): Promise<SourceMessage> {
  const draft = await getMailDraft(client, message.emailId);
  if (!draft?.replyTo || draft.mode === "forward") return message;
  const attached: SourceAttachment[] = [];
  for (const file of await listDraftAttachments(client, await resolveMailModuleIds(client), message.emailId)) {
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
  return attached.length === 0 ? message : { ...message, attachments: attached };
}

/** Adds the messages the kept thread lacks; `false` when `target` let nothing be written. */
export async function copyBatch(run: CopyRun, target: CopyTarget, batch: readonly SourceMessage[]): Promise<boolean> {
  const absent = await run.space(() =>
    withTransaction(run.pool, async (client) => {
      const lacking: SourceMessage[] = [];
      for (const message of batch) {
        if ((await findKeptMessage(client, identityOf(message))) === null) lacking.push(message);
      }
      return lacking;
    }),
  );
  const missing = await withTransaction(run.pool, async (client) => {
    const complete = new Map<string, SourceMessage>();
    for (const message of absent) complete.set(message.emailId, await withDraftFiles(client, message));
    return complete;
  });
  const copies = new Map<string, KeptBytes>();
  const used = new Set<string>();
  try {
    for (const message of missing.values()) await copyStoredAttachments(run, message.attachments, copies);
    const written = await target.write(async (client, keptThreadId) => {
      for (const message of batch) {
        const existing = await findKeptMessage(client, identityOf(message));
        let emailId: string;
        if (existing !== null) {
          if (existing.threadId !== keptThreadId) await mergeKeptThreads(client, existing.threadId, keptThreadId);
          emailId = existing.emailId;
        } else {
          // Erased since the copies were made: the next run of the job copies its bytes.
          const source = missing.get(message.emailId);
          if (!source || source.attachments.some((a) => a.storageKey !== null && !copies.has(a.attachmentId))) {
            throw new Error("A kept message was erased while its conversation was copied");
          }
          const inserted = await insertKeptMessage(client, {
            threadId: keptThreadId,
            message: source,
            attachments: source.attachments.map((a) => keptAttachment(a, copies.get(a.attachmentId) ?? null)),
          });
          for (const key of inserted.used) used.add(key);
          emailId = inserted.emailId;
        }
        await target.record(client, emailId, message.emailId);
      }
      await syncKeptThreadProjects(client, keptThreadId);
      return true;
    });
    await discardUnused(run, copies.values(), used);
    return written !== null;
  } catch (error) {
    // After a commit of unknown outcome a row may name a copy; the byte job settles which.
    if (!isCommitOutcomeUnknown(error)) await discardUnused(run, copies.values(), new Set());
    throw error;
  }
}

/** An attachment the personal message records, fetched as a save fetches it and copied into the space. */
async function fetchRecordedAttachment(
  run: Run,
  source: SourceMessage,
  part: SourceAttachment,
  copies: KeptBytes[],
): Promise<KeptAttachment> {
  const recorded = await withTransaction(run.pool, (client) =>
    readAttachmentSource(client, source.emailId, part.attachmentId),
  );
  const roots = rootsOf(run.providers);
  const staged =
    recorded.kind === "remote"
      ? await fetchRemoteAttachment(
          run.pool,
          { mailContent: run.providers, throttle: { tryAcquire: () => ({ granted: true }) } },
          recorded.fetch,
          run.userId,
        )
      : null;
  try {
    const storageKey = staged?.fetched.storageKey ?? part.storageKey;
    if (storageKey === null) throw new Error("A stored mail attachment has no file");
    const key = await run.space(() => reserveKeptKey(run.pool, part.filename));
    const bytes = await copyStoredBytes(roots, roots.alternate, { ...part, ...staged?.fetched, storageKey }, key);
    copies.push(bytes);
    return keptAttachment(part, bytes);
  } finally {
    if (staged !== null) await deleteStoredBytes(staged.storage, staged.fetched.storageKey);
  }
}

interface FetchedContent {
  body: string;
  attachments: KeptAttachment[];
  tooLarge: boolean;
}

function isTooLarge(error: unknown): boolean {
  return error instanceof MailContentUnavailableError && error.reason === "attachmentTooLarge";
}

/** The body and attachments of a message the personal tenant has whole, or reads from the member's provider. */
async function readContent(run: Run, source: SourceMessage, copies: KeptBytes[]): Promise<FetchedContent> {
  if (source.contentState === "full") {
    const stored = new Map<string, KeptBytes>();
    try {
      await copyStoredAttachments(run, source.attachments, stored);
    } finally {
      copies.push(...stored.values());
    }
    return {
      body: source.body,
      attachments: source.attachments.map((a) => keptAttachment(a, stored.get(a.attachmentId) ?? null)),
      tooLarge: false,
    };
  }
  const locator = await withTransaction(run.pool, async (client) => {
    const email = await readLiveEmail(client, source.emailId);
    return readMailMessageLocator(client, {
      emailId: source.emailId,
      mailboxItemId: email.mailbox_item_id,
      messageId: source.messageId,
      providerMessageId: email.provider_message_id,
    });
  });
  const fetched = await fetchProviderBody(run.pool, run.providers, locator, run.userId);
  if (fetched === null) throw new MailContentUnavailableError("messageNotFound");
  const body = storableMailText(fetched.bodyHtml ?? fetched.bodyText ?? "");
  const attachments: KeptAttachment[] = [];
  let tooLarge = false;
  // Gmail and Graph give the attachments with the message; IMAP's are recorded on the personal message.
  for (const part of fetched.attachments ?? []) {
    const metadata = {
      filename: storableMailText(part.filename),
      contentType: storableMailText(part.contentType),
      contentId: part.contentId === null ? null : storableMailText(part.contentId),
      disposition: part.disposition,
    };
    const target = requireMailContentStorage(run.providers, "filesStorage");
    const key = await run.space(() => reserveKeptKey(run.pool, metadata.filename));
    try {
      const stream = await providerPhase(locator, async () => part.openStream());
      // Read into a file of its own first, so that the kept one is copied from a source with a size and a hash.
      const fetchedKey = await run.space(() => reserveKeptKey(run.pool, metadata.filename));
      const staged = await storeProviderBytes(target, fetchedKey, stream);
      try {
        const source = { ...staged, contentType: metadata.contentType };
        const bytes = await copyStoredBytes(rootsOf(run.providers), target, source, key);
        copies.push(bytes);
        attachments.push({ ...metadata, byteSize: staged.byteSize, bytes });
      } finally {
        await deleteStoredBytes(target, fetchedKey);
      }
    } catch (error) {
      if (!isTooLarge(error)) throw error;
      tooLarge = true;
      attachments.push({ ...metadata, byteSize: 0, bytes: null });
    }
  }
  if (fetched.attachments === undefined) {
    for (const part of source.attachments) {
      try {
        attachments.push(await fetchRecordedAttachment(run, source, part, copies));
      } catch (error) {
        if (!isTooLarge(error)) throw error;
        tooLarge = true;
        attachments.push(keptAttachment(part, null));
      }
    }
  }
  return { body, attachments, tooLarge };
}

/** Fills one message kept with its snippet; `false` when it is still missing for a reason a retry may remove. */
async function fillOne(run: Run, emailId: string, source: SourceMessage): Promise<boolean> {
  const copies: KeptBytes[] = [];
  let used: ReadonlySet<string> = new Set();
  let content: FetchedContent;
  try {
    try {
      content = await readContent(run, source, copies);
    } catch (error) {
      if (!(error instanceof MailContentUnavailableError)) throw error;
      const reason: MailContentUnavailableReason = error.reason;
      await writeKept(run, (client) => setSharedMailContentError(client, { emailId, userId: run.userId }, reason));
      // Neither is worth a retry. A message that is gone may be back by the next sync, whose job asks once more. A
      // message without a mailbox has no provider a retry could ask.
      return reason === "attachmentTooLarge" || reason === "messageNotFound" || source.mailboxless;
    }
    await writeKept(run, async (client) => {
      const result = await fillKeptMessage(client, { emailId, message: source, ...content });
      if (!result.filled) return;
      used = result.used;
      await setSharedMailContentError(client, { emailId }, content.tooLarge ? "attachmentTooLarge" : null);
    });
    return true;
  } finally {
    // A file a lost commit may have named is left to the byte job; `used` is set inside the transaction.
    await discardUnused(run, copies, used);
  }
}

/** `threadEmailIds` are all messages of the personal thread, also those that may no longer be copied. */
async function fillMissing(
  run: Run,
  messages: readonly SourceMessage[],
  threadEmailIds: readonly string[],
): Promise<boolean> {
  const byId = new Map(messages.map((message) => [message.emailId, message]));
  const unfilled = await run.space(() =>
    withTransaction(run.pool, (client) => listUnfilledContributions(client, run.userId, [...byId.keys()])),
  );
  await run.space(() =>
    withTransaction(run.pool, async (client) => {
      await lockKeptMail(client);
      const gone = threadEmailIds.filter((id) => !byId.has(id));
      const filling = new Set(unfilled.map((contribution) => contribution.emailId));
      for (const { emailId } of await listUnfilledContributions(client, run.userId, gone)) {
        if (filling.has(emailId)) continue;
        await asSharedMailWriter(() =>
          setSharedMailContentError(client, { emailId, userId: run.userId }, "messageNotFound"),
        );
      }
    }),
  );
  let complete = true;
  for (let i = 0; i < unfilled.length; i += PROVIDER_READS_AT_ONCE) {
    const results = await Promise.allSettled(
      unfilled.slice(i, i + PROVIDER_READS_AT_ONCE).map(async ({ emailId, sourceEmailId }) => {
        const source = byId.get(sourceEmailId);
        if (!source) throw new Error("A contribution was listed for a message that was not asked for");
        return fillOne(run, emailId, source);
      }),
    );
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      complete = complete && result.value;
    }
  }
  return complete;
}

/** Thrown so the queue runs the job again with its delays. */
class SharedMailContentMissingError extends Error {
  constructor() {
    super("Some content of a shared conversation could not be fetched yet");
    this.name = "SharedMailContentMissingError";
  }
}

export async function handleShareMailThreadTask(
  pool: Pool,
  runtime: SharedMailRuntime,
  payload: unknown,
): Promise<void> {
  const { spaceId, threadId } = shareMailThreadPayloadSchema.parse(payload);
  const personal = await withTransaction(pool, async (client) => ({
    userId: await getTenantUserId(client),
    thread: await readThreadWithAliases(client, threadId),
  }));
  const { userId, thread } = personal;
  if (userId === null || thread === null) return;
  const role = await readKeeperRole(pool, spaceId, userId);
  await reconcileThreadAdds(pool, { userId, spaceId, role, thread });
  if (!mayKeepMail(role)) return;
  const run: Run = {
    pool,
    providers: runtime.providers,
    space: (work) => inKeptSpace(spaceId, userId, role, work),
    userId,
    threadId: thread.threadId,
    sourceThreadIds: thread.ids,
  };
  let complete: boolean;
  try {
    const sources = await run.space(() =>
      withTransaction(pool, (client) => listSharedMailSources(client, { userId, sourceThreadIds: thread.ids })),
    );
    if (sources.length === 0) return;
    const messages = await withTransaction(pool, (client) => listKeptSourceMessages(client, thread.threadId));
    const target: CopyTarget = {
      write: (work) => writeKept(run, work),
      record: (client, emailId, sourceEmailId) => addSharedMailContribution(client, { emailId, userId, sourceEmailId }),
    };
    for (let i = 0; i < messages.length; i += MESSAGES_PER_TRANSACTION) {
      if (!(await copyBatch(run, target, messages.slice(i, i + MESSAGES_PER_TRANSACTION)))) return;
    }
    const threadEmailIds = await withTransaction(pool, (client) => listThreadEmailIds(client, thread.threadId));
    complete = await fillMissing(run, messages, threadEmailIds);
  } catch (error) {
    // The member left, or became a viewer, while the job ran.
    if (mayKeepMail(await readKeeperRole(pool, spaceId, userId))) throw error;
    const errorName = error instanceof Error ? error.name : typeof error;
    logger.warn({ spaceId, threadId, errorName }, "Shared mail copy stopped: the member can no longer keep mail");
    return;
  }
  if (!complete) throw new SharedMailContentMissingError();
}
