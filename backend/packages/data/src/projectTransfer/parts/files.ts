// The part `files` of a shared project: the bytes of its items' files. They were copied into the other tenant's directory
// before the move, so the move gives that tenant its rows, rewrites what names them and lists the old files for the
// settle step. Which Files items belong to the project is in `projectFiles.ts`.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { deleteBlobIfUnreferenced } from "../../blobs/blobsStore.js";
import {
  adoptBlobs,
  listBlobReferences,
  readPreparations,
  readSourceBlobs,
  restorePreparations,
  rewriteBlobReferences,
} from "../blobReferences.js";
import type { TransferHalf } from "../moveBetweenOwnTenants.js";
import { copiedOwnerIds } from "../preparePages.js";
import type { ProjectSet } from "../projectSet.js";
import { insertDiscarded, readPreparedBlobs } from "../transferBlobsStore.js";
import { NotPreparedError } from "../transferStorage.js";
import type { PartInsert, TransferPart } from "./part.js";

/** The items whose files a share takes: the moved ones and the copies. */
export function blobOwnerIds(set: ProjectSet): string[] {
  return [...set.itemIds, ...set.fileCopyIds, ...copiedOwnerIds(set)];
}

async function takeFiles({ client, transfer }: TransferHalf, set: ProjectSet): Promise<PartInsert> {
  const references = await listBlobReferences(client, blobOwnerIds(set));
  const blobs = await readSourceBlobs(client, [...new Set(references.map((reference) => reference.blobId))]);
  const prepared = await readPreparedBlobs(client, transfer.id);
  if (blobs.some((blob) => !prepared.has(blob.id))) throw new NotPreparedError("a file");
  const preparations = await readPreparations(client, [...set.itemIds, ...set.fileCopyIds]);

  return async ({ client: into }, copies) => {
    const ids = await adoptBlobs(into, blobs, prepared);
    await restorePreparations(
      into,
      new Map([...preparations].map(([itemId, prepare]) => [copies.get(itemId) ?? itemId, prepare])),
    );
    await rewriteBlobReferences(
      into,
      references.map((reference) => ({ ...reference, itemId: copies.get(reference.itemId) ?? reference.itemId })),
      ids,
    );
  };
}

/** Deletes the source's rows that nothing names now that the items are gone, and lists their files. */
async function releaseFiles({ client, transfer }: TransferHalf): Promise<void> {
  const prepared = await readPreparedBlobs(client, transfer.id);
  for (const blobId of [...prepared.keys()].sort()) {
    const key = await deleteBlobIfUnreferenced(client, blobId);
    if (key !== null) await insertDiscarded(client, transfer.id, key);
  }
}

export const filesPart: TransferPart = {
  name: "files",
  classes: {
    tables: {
      blobs: { class: "copied", columns: { id: "row" }, keys: { blobs_pkey: "part" } },
      project_transfer_blobs: {
        class: "stays",
        columns: { id: "row", transfer_id: [], old_blob_id: [], new_blob_id: [] },
      },
    },
    properties: {
      "files.file": { holds: ["blob"], writer: "blobs/blobReferenceWriteHook.ts#blobReferenceItemCreateHook" },
    },
    computed: { "files.prepare": { holds: ["blob"], never: "the move copies the blobs it names" } },
    tasks: { [CORE_TASK_NAMES.BLOBS_UNREFERENCED_SWEEP]: "none" },
  },
  related: () => Promise.resolve([]),
  take: takeFiles,
  release: releaseFiles,
};
