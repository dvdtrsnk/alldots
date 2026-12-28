// Copies of attachment bytes into a space's file storage: checked against the size and hash of the source, flushed and
// renamed into place. A byte job is queued before a file is written and deletes what no blob row names by then, so a
// run that dies in between leaves nothing behind.
import { randomUUID } from "node:crypto";
import { buffer as readBuffer } from "node:stream/consumers";
import type { Pool } from "pg";
import { tenantBlobStorageKey } from "../../blobs/blobsStore.js";
import { openBlobFromRoots } from "../../blobs/openBlobFromRoots.js";
import { withTransaction } from "../../db/pool.js";
import { extractAttachmentText, isTextExtractableContentType } from "../attachmentTextExtraction.js";
import { safeStorageFilename } from "../attachments.js";
import { LocalFsBlobStorageWriter, type BlobStorageWriter } from "../blobStorage.js";
import { logger } from "../logger.js";
import { enqueueSharedMailBytes } from "./sharedMailQueue.js";

/** Longer than any copy of one message's attachments takes, so the backstop job does not overtake its own run. */
const ABANDONED_AFTER_MS = 6 * 60 * 60 * 1000;

export interface KeptBytes {
  storageKey: string;
  byteSize: number;
  contentHash: string;
  text: string | null;
}

/** In the space's scope: a key of the space, registered for deletion should nothing come to name it. */
export async function reserveKeptKey(pool: Pool, filename: string): Promise<string> {
  return withTransaction(pool, async (client) => {
    const key = await tenantBlobStorageKey(
      client,
      `files/shared-mail/${randomUUID()}-${safeStorageFilename(filename)}`,
    );
    await enqueueSharedMailBytes(client, [key], new Date(Date.now() + ABANDONED_AFTER_MS));
    return key;
  });
}

/** The searchable text of the file at `storageKey`; `null` for a type none is read from, and on a failed read. */
export async function extractKeptText(
  storage: BlobStorageWriter,
  storageKey: string,
  contentType: string,
): Promise<string | null> {
  if (!isTextExtractableContentType(contentType)) return null;
  try {
    return await extractAttachmentText(contentType, await readBuffer(storage.readStream(storageKey)));
  } catch (error) {
    logger.warn(
      { errorName: error instanceof Error ? error.name : typeof error },
      "Attachment text extraction failed; the attachment is kept without searchable text",
    );
    return null;
  }
}

/** The bytes of a stored file, copied to `storageKey`; `contentHash` is `null` for a source that records none. */
export async function copyStoredBytes(
  roots: { primary: BlobStorageWriter; alternate: BlobStorageWriter },
  target: BlobStorageWriter,
  source: { storageKey: string; contentType: string; byteSize: number; contentHash: string | null },
  storageKey: string,
): Promise<KeptBytes> {
  if (!(target instanceof LocalFsBlobStorageWriter)) throw new Error("Kept mail bytes need the files disk");
  // The queue tries again; a full disk may be freed meanwhile.
  if (source.byteSize > (await target.freeBytes())) throw new Error("No room to copy a mail attachment");
  const stream = await openBlobFromRoots({ ...roots, storageKey: source.storageKey });
  if (stream === null) throw new Error("A stored mail attachment has no file");
  const written = await target.writeDurably(storageKey, stream);
  if (
    written.byteSize !== source.byteSize ||
    (source.contentHash !== null && written.contentHash !== source.contentHash)
  ) {
    await target.delete(storageKey);
    throw new Error("The copy of a mail attachment does not match its source");
  }
  return { storageKey, ...written, text: await extractKeptText(target, storageKey, source.contentType) };
}

/** Best effort: the byte job deletes what stays. */
export async function discardKeptBytes(storage: BlobStorageWriter, bytes: Iterable<KeptBytes>): Promise<void> {
  for (const { storageKey } of bytes) {
    try {
      await storage.delete(storageKey);
    } catch (error) {
      logger.warn(
        { errorName: error instanceof Error ? error.name : typeof error },
        "Removing unreferenced shared mail bytes failed",
      );
    }
  }
}
