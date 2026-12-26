// SQL for `project_transfer_blobs`, the files of a transfer. The rows are in the owner's personal tenant, so every call
// is made in its scope.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";

export interface PreparedBlob {
  oldBlobId: string;
  newBlobId: string;
  storageKey: string;
  contentHash: string;
  byteSize: number;
}

export interface TransferBlobRow {
  id: string;
  state: "writing" | "ready" | "discard";
  storageKey: string;
  byteSize: number | null;
}

/** The verified copies of the transfer, by the blob each was made of. */
export async function readPreparedBlobs(client: PoolClient, transferId: string): Promise<Map<string, PreparedBlob>> {
  const { rows } = await client.query<{
    old_blob_id: string;
    new_blob_id: string;
    storage_key: string;
    content_hash: string;
    byte_size: string;
  }>(
    `SELECT old_blob_id, new_blob_id, storage_key, content_hash, byte_size FROM project_transfer_blobs
      WHERE tenant_id = app_tenant_default() AND transfer_id = $1 AND state = 'ready'`,
    [transferId],
  );
  return new Map(
    rows.map((row) => [
      row.old_blob_id,
      {
        oldBlobId: row.old_blob_id,
        newBlobId: row.new_blob_id,
        storageKey: row.storage_key,
        contentHash: row.content_hash,
        byteSize: Number(row.byte_size),
      },
    ]),
  );
}

/** Records, before a byte is written, the file an attempt is going to write. */
export async function insertAttempt(
  client: PoolClient,
  attempt: { transferId: string; oldBlobId: string; newBlobId: string; storageKey: string },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `INSERT INTO project_transfer_blobs (transfer_id, old_blob_id, new_blob_id, storage_key, state)
       VALUES ($1, $2, $3, $4, 'writing')`,
      [attempt.transferId, attempt.oldBlobId, attempt.newBlobId, attempt.storageKey],
    ),
    "project_transfer_blobs attempt",
  );
}

export async function markPrepared(
  client: PoolClient,
  storageKey: string,
  copy: { contentHash: string; byteSize: number },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfer_blobs SET state = 'ready', content_hash = $2, byte_size = $3
        WHERE tenant_id = app_tenant_default() AND storage_key = $1 AND state = 'writing'`,
      [storageKey, copy.contentHash, copy.byteSize],
    ),
    "project_transfer_blobs ready",
  );
}

/** Lists a file whose row the move deleted, for the settle step to delete. */
export async function insertDiscarded(client: PoolClient, transferId: string, storageKey: string): Promise<void> {
  requireAffectedRows(
    await client.query(
      "INSERT INTO project_transfer_blobs (transfer_id, storage_key, state) VALUES ($1, $2, 'discard')",
      [transferId, storageKey],
    ),
    "project_transfer_blobs discard",
  );
}

export async function listTransferBlobs(client: PoolClient, transferId: string): Promise<TransferBlobRow[]> {
  const { rows } = await client.query<{
    id: string;
    state: TransferBlobRow["state"];
    storage_key: string;
    byte_size: string | null;
  }>(
    `SELECT id, state, storage_key, byte_size FROM project_transfer_blobs
      WHERE tenant_id = app_tenant_default() AND transfer_id = $1 ORDER BY id`,
    [transferId],
  );
  return rows.map((row) => ({
    id: row.id,
    state: row.state,
    storageKey: row.storage_key,
    byteSize: row.byte_size === null ? null : Number(row.byte_size),
  }));
}

export async function deleteTransferBlob(client: PoolClient, id: string): Promise<void> {
  await client.query("DELETE FROM project_transfer_blobs WHERE tenant_id = app_tenant_default() AND id = $1", [id]);
}

/** Which of the keys a `blobs` row of the tenant in scope names. */
export async function listNamedKeys(client: PoolClient, storageKeys: readonly string[]): Promise<Set<string>> {
  const { rows } = await client.query<{ storage_key: string }>(
    "SELECT storage_key FROM blobs WHERE tenant_id = app_tenant_default() AND storage_key = ANY($1::text[])",
    [storageKeys],
  );
  return new Set(rows.map((row) => row.storage_key));
}
