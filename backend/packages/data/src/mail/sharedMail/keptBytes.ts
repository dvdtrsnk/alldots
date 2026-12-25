// Copies of attachment bytes into a space's file storage. A byte job is queued before a file is written and deletes
// what no blob row names by then, so a run that dies in between leaves nothing behind.
import { randomUUID } from "node:crypto";
import { buffer as readBuffer } from "node:stream/consumers";
import type { Pool } from "pg";
import { tenantBlobStorageKey } from "../../blobs/blobsStore.js";
import { openBlobFromRoots } from "../../blobs/openBlobFromRoots.js";
import { withTransaction } from "../../db/pool.js";
import { extractAttachmentText, isTextExtractableContentType } from "../attachmentTextExtraction.js";
import { safeStorageFilename } from "../attachments.js";
import type { BlobStorageWriter } from "../blobStorage.js";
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
  const bytes = await readBuffer(storage.readStream(storageKey));
  return extractAttachmentText(contentType, bytes).catch((error: unknown) => {
    logger.warn(
      { errorName: error instanceof Error ? error.name : typeof error },
      "Attachment text extraction failed; the attachment is kept without searchable text",
    );
    return null;
  });
}

/** The bytes of a stored blob of a personal tenant, copied to `storageKey`. */
export async function copyStoredBytes(
  roots: { primary: BlobStorageWriter; alternate: BlobStorageWriter },
  target: BlobStorageWriter,
  source: { storageKey: string; contentType: string },
  storageKey: string,
): Promise<KeptBytes> {
  const stream = await openBlobFromRoots({ ...roots, storageKey: source.storageKey });
  if (stream === null) throw new Error("A stored mail attachment has no file");
  const written = await target.writeStream(storageKey, stream);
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
