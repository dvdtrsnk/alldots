// The disk a transfer copies files on, and the errors its preparation ends with.
import { LocalFsBlobStorageWriter, resolveBlobStorageDir, type BlobStorageWriter } from "../mail/blobStorage.js";

/** The files root, which every copy is written to. */
export type FilesRoot = Pick<
  LocalFsBlobStorageWriter,
  "writeStream" | "writeDurably" | "readStream" | "delete" | "size" | "freeBytes"
>;

/** A blob lies in one of the two roots: the files root or the mail attachments root. */
export interface TransferStorages {
  files: FilesRoot;
  mailAttachments: BlobStorageWriter;
}

export function transferStorages(): TransferStorages {
  return {
    files: new LocalFsBlobStorageWriter(resolveBlobStorageDir("FILES_STORAGE_DIR")),
    mailAttachments: new LocalFsBlobStorageWriter(resolveBlobStorageDir("MAIL_ATTACHMENTS_DIR")),
  };
}

/** Removes a file from whichever root holds it, and what an interrupted write of it left. */
export async function deleteEverywhere(storages: TransferStorages, storageKey: string): Promise<void> {
  for (const root of [storages.files, storages.mailAttachments]) {
    await root.delete(storageKey);
    await root.delete(`${storageKey}.part`);
  }
}

/** Another run may work on the transfer, or it ended: this run writes and deletes nothing more. */
export class TransferLeaseLostError extends Error {
  constructor() {
    super("The run no longer holds the transfer's lease");
    this.name = "TransferLeaseLostError";
  }
}

/** The move met a file or a page that is not prepared; it rolls back and the job prepares it and comes again. */
export class NotPreparedError extends Error {
  constructor(what: string) {
    super(`Not prepared for the move: ${what}`);
    this.name = "NotPreparedError";
  }
}
