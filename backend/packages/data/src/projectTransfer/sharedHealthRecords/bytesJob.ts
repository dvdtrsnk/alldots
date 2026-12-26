// The job `deleteSharedHealthBytes`, and the lock it shares with the copy of a file: a copy that is being written ends
// before the job deletes, so a run that stopped half-way leaves no byte of an erased record.
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { withTransaction } from "../../db/pool.js";
import { listNamedKeys } from "../transferBlobsStore.js";
import { deleteEverywhere, transferStorages, type TransferStorages } from "../transferStorage.js";

/** Held to the end of the transaction; `shared` for a copy, exclusive for the deletion. */
export async function lockRecordBytes(client: PoolClient, recordItemId: string, mode: "shared" | "exclusive") {
  await client.query(
    mode === "shared"
      ? "SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0))"
      : "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`shared-health-bytes:${recordItemId}`],
  );
}

const payloadSchema = z.object({ recordItemIds: z.array(z.uuid()), storageKeys: z.array(z.string().min(1)) }).strict();

export async function handleDeleteSharedHealthBytesTask(
  pool: Pool,
  payload: unknown,
  storages: TransferStorages = transferStorages(),
): Promise<void> {
  const { recordItemIds, storageKeys } = payloadSchema.parse(payload);
  await withTransaction(pool, (client) => deleteRecordBytes(client, { recordItemIds, storageKeys }, storages));
}

/** Deletes the keys no blob of the space in scope names, after every copy that is being written. */
export async function deleteRecordBytes(
  client: PoolClient,
  { recordItemIds, storageKeys }: { recordItemIds: readonly string[]; storageKeys: readonly string[] },
  storages: TransferStorages,
): Promise<void> {
  for (const id of [...recordItemIds].sort()) await lockRecordBytes(client, id, "exclusive");
  const named = await listNamedKeys(client, storageKeys);
  for (const key of storageKeys) if (!named.has(key)) await deleteEverywhere(storages, key);
}
