// Copies the files of a transfer into the other tenant's directory before the move, outside any transaction, and clears
// the files of a transfer after it. No `blobs` row of the target exists until the move.
import { randomUUID } from "node:crypto";
import { pipeline, Transform } from "node:stream";
import type { PoolClient } from "pg";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { filenameFromStorageKey } from "../blobs/blobMetadata.js";
import { openBlobFromRoots, primaryRootForBlob } from "../blobs/openBlobFromRoots.js";
import { withTransaction } from "../db/pool.js";
import { listBlobReferences, listMailBlobIds, readSourceBlobs, type SourceBlob } from "./blobReferences.js";
import {
  deleteTransferBlob,
  insertAttempt,
  listNamedKeys,
  listTransferBlobs,
  markPrepared,
  readPreparedBlobs,
  type TransferBlobRow,
} from "./transferBlobsStore.js";
import { deleteEverywhere, TransferLeaseLostError, type TransferStorages } from "./transferStorage.js";
import { TransferFailedError, type ProjectTransfer } from "./transferStore.js";
import type { TransferRun } from "./transferSteps.js";

/** How often a long copy records that it advanced. */
const PROGRESS_INTERVAL_MS = 10_000;

/** A source blob with the files root or the mail root it is read from first. */
interface LocatedBlob extends SourceBlob {
  primary: "files" | "mailAttachments";
}

async function readBlobsOfItems(client: PoolClient, itemIds: readonly string[]): Promise<LocatedBlob[]> {
  const references = await listBlobReferences(client, itemIds);
  const mail = await listMailBlobIds(client, itemIds);
  const blobs = await readSourceBlobs(client, [
    ...new Set([...references.map((reference) => reference.blobId), ...mail]),
  ]);
  const located: LocatedBlob[] = [];
  for (const blob of blobs) located.push({ ...blob, primary: await primaryRootForBlob(client, blob.id) });
  return located;
}

/** The key of one attempt's copy: the second segment stays, by which the sweeps know what a key holds. */
function attemptKey(targetTenantId: string, sourceKey: string): string {
  const segments = sourceKey.split("/");
  const name = filenameFromStorageKey(sourceKey) ?? segments.at(-1) ?? "file";
  return `${targetTenantId}/${segments[1] ?? "files"}/${randomUUID()}-${name}`;
}

function isDiskFull(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOSPC" || error.code === "EDQUOT");
}

/** Copies one blob and records it, once its size and hash match its row. */
async function copyBlob(
  run: TransferRun,
  source: { tenantId: string },
  targetTenantId: string,
  blob: LocatedBlob,
  report: (done: number) => Promise<void>,
): Promise<void> {
  const { pool, transfer, hold, storage } = run;
  const storageKey = attemptKey(targetTenantId, blob.storageKey);
  const inPersonal = <T>(write: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        await hold(client);
        return write(client);
      }),
    );
  await inPersonal((client) =>
    insertAttempt(client, {
      transferId: transfer.id,
      oldBlobId: blob.id,
      newBlobId: randomUUID(),
      storageKey,
    }),
  );
  let copied = 0;
  let reportedAt = Date.now();
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      copied += chunk.length;
      if (Date.now() - reportedAt < PROGRESS_INTERVAL_MS) {
        callback(null, chunk);
        return;
      }
      reportedAt = Date.now();
      // A lost lease fails the stream, so nothing more is written.
      void report(copied).then(
        () => callback(null, chunk),
        (error: unknown) => callback(error instanceof Error ? error : new Error("Progress failed", { cause: error })),
      );
    },
  });
  let written: { byteSize: number; contentHash: string };
  try {
    const bytes = await runInTenant(source.tenantId, () =>
      openBlobFromRoots({
        primary: storage[blob.primary],
        alternate: storage[blob.primary === "files" ? "mailAttachments" : "files"],
        storageKey: blob.storageKey,
      }),
    );
    if (!bytes) throw new Error("The bytes of a blob are missing");
    // A failure of either stream destroys the meter, so it reaches the writer.
    const metered = pipeline(bytes, meter, () => {});
    written = await storage.files.writeDurably(storageKey, metered);
    if (written.byteSize !== blob.byteSize || (blob.contentHash !== null && written.contentHash !== blob.contentHash)) {
      throw new Error("The copy of a blob does not match its row");
    }
  } catch (error) {
    // A run that lost its lease leaves its file to the settle step.
    if (error instanceof TransferLeaseLostError) throw error;
    await storage.files.delete(storageKey);
    await storage.files.delete(`${storageKey}.part`);
    if (isDiskFull(error)) throw new TransferFailedError("storage_full", { cause: error });
    throw error;
  }
  // Outside the cleanup: a commit whose answer is lost leaves the row naming the file, so the file has to stay. One
  // that did not commit leaves it to the settle step.
  await inPersonal((client) => markPrepared(client, storageKey, written));
}

/**
 * Copies every blob the items name that has no verified copy yet. A blob that is gone since the preparation started
 * keeps its copy, which the settle step deletes.
 */
export async function copyBlobs(
  run: TransferRun,
  tenants: { sourceTenantId: string; targetTenantId: string },
  itemIds: readonly string[],
): Promise<void> {
  const { pool, transfer, storage } = run;
  const blobs = await runInTenant(tenants.sourceTenantId, () =>
    withTransaction(pool, (client) => readBlobsOfItems(client, itemIds)),
  );
  const prepared = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => readPreparedBlobs(client, transfer.id)),
  );
  const missing = blobs.filter((blob) => !prepared.has(blob.id));
  if (missing.length === 0) return;
  const total = blobs.reduce((sum, blob) => sum + blob.byteSize, 0);
  let done = total - missing.reduce((sum, blob) => sum + blob.byteSize, 0);
  if (total - done > (await storage.files.freeBytes())) throw new TransferFailedError("storage_full");
  await run.bytes(total, done);
  for (const blob of missing) {
    await copyBlob(run, { tenantId: tenants.sourceTenantId }, tenants.targetTenantId, blob, (copied) =>
      run.bytes(total, done + copied),
    );
    done += blob.byteSize;
    await run.bytes(total, done);
  }
}

/** Whether a running export of the tenant may still read its files. */
async function hasRunningExport(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT 1 FROM tenant_exports WHERE tenant_id = app_tenant_default() AND status IN ('pending', 'running') LIMIT 1",
  );
  return rows.length > 0;
}

/** The tenant the files of a transfer are read in and the one they are written for. */
function tenantsOfFiles(transfer: ProjectTransfer): readonly [string, string] {
  if (transfer.direction === "share") return [transfer.personalTenantId, transfer.spaceTenantId];
  if (transfer.direction === "return") return [transfer.spaceTenantId, transfer.personalTenantId];
  const { sourceTenantId, targetTenantId } = transfer;
  if (sourceTenantId === null || targetTenantId === null) throw new Error("A move of an item names its tenants");
  return [sourceTenantId, targetTenantId];
}

/**
 * Deletes the files of a moved transfer that nothing names: the sources whose rows the move deleted, the copies the
 * other tenant has no use for and what interrupted attempts left. No source is deleted before every copy the other
 * tenant names is on disk. Rejects while an export of the source runs.
 */
export async function settleBlobs(
  pool: Pool,
  transfer: ProjectTransfer,
  storage: TransferStorages,
  hold: (client: PoolClient) => Promise<void>,
): Promise<void> {
  const [sourceTenantId, targetTenantId] = tenantsOfFiles(transfer);
  const inTenant = <T>(tenantId: string, read: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, read));
  const rows = await inTenant(transfer.personalTenantId, (client) => listTransferBlobs(client, transfer.id));
  if (rows.length === 0) return;
  const keys = rows.map((row) => row.storageKey);
  const named = await inTenant(targetTenantId, (client) => listNamedKeys(client, keys));
  for (const row of rows) {
    if (row.state !== "ready" || !named.has(row.storageKey)) continue;
    if ((await storage.files.size(row.storageKey)) !== row.byteSize) {
      throw new Error("A copy that the other tenant names is not on disk");
    }
  }
  // A space that was left is purged with its files, so only an owner's export holds one back.
  if (transfer.direction !== "return" && (await inTenant(sourceTenantId, hasRunningExport))) {
    throw new Error("An export of the source still runs");
  }
  const held = await inTenant(sourceTenantId, (client) => listNamedKeys(client, keys));
  await removeFiles(pool, transfer, storage, hold, rows, new Set([...named, ...held]));
}

/** Deletes the files of the rows but those a `blobs` row names, then the rows. */
async function removeFiles(
  pool: Pool,
  transfer: ProjectTransfer,
  storage: TransferStorages,
  hold: (client: PoolClient) => Promise<void>,
  rows: readonly TransferBlobRow[],
  keep: ReadonlySet<string>,
): Promise<void> {
  for (const row of rows) {
    if (!keep.has(row.storageKey)) await deleteEverywhere(storage, row.storageKey);
    await runInTenant(transfer.personalTenantId, () =>
      withTransaction(pool, async (client) => {
        await hold(client);
        await deleteTransferBlob(client, row.id);
      }),
    );
  }
}

/**
 * Deletes what the preparation of a transfer that ended without its move copied. The files of a share lie in its space,
 * which the purge erases; those of a return lie in the owner's directory and are deleted here.
 */
export async function discardBlobs(pool: Pool, transfer: ProjectTransfer, storage: TransferStorages): Promise<void> {
  await runInTenant(transfer.personalTenantId, async () => {
    const rows = await withTransaction(pool, (client) => listTransferBlobs(client, transfer.id));
    if (rows.length === 0) return;
    const keys = rows.map((row) => row.storageKey);
    const named = await withTransaction(pool, (client) => listNamedKeys(client, keys));
    const keep = transfer.direction === "share" ? new Set(keys) : named;
    await removeFiles(pool, transfer, storage, async () => {}, rows, keep);
  });
}
