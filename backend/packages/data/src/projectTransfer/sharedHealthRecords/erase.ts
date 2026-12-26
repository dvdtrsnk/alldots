// Erases copies of health records from the space in scope, in the caller's transaction and past the trash: the items,
// their pages, search rows and edges, the files the copies brought, and the options only they used. The bytes go with a
// queued job. The rows of `shared_health_records` are the caller's to keep or delete.
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { deleteErasedBlob } from "../../blobs/blobsStore.js";
import {
  deleteValueLinkSourcesBySourceItem,
  deleteValueLinksByItemId,
  deleteValueLinksWithoutSources,
} from "../../chokePoint/valueLinksStore.js";
import { publishSyncReset } from "../../sync/syncChangeLog.js";
import { HEALTH_RECORDS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { listBlobReferences } from "../blobReferences.js";
import { asHealthCopyWriter } from "./scope.js";

/** The keys and record copies of a job that deletes the bytes of erased files. */
export interface ErasedBytes {
  recordItemIds: string[];
  storageKeys: string[];
}

/** Nothing else names the bytes, so the job is repeated for months and not only for the queue's default few days. */
const BYTE_DELETION_ATTEMPTS = 1000;

export async function enqueueByteDeletion(client: PoolClient, bytes: ErasedBytes): Promise<void> {
  if (bytes.storageKeys.length === 0) return;
  await enqueueJob(
    client,
    CORE_TASK_NAMES.DELETE_SHARED_HEALTH_BYTES,
    { ...bytes },
    { maxAttempts: BYTE_DELETION_ATTEMPTS },
  );
}

/**
 * Erases those of `itemIds` that are there, items of the space in scope that copies are made of, with the blobs nothing
 * else names; returns how many went and the storage keys whose bytes are to be deleted.
 */
export async function eraseItems(
  client: PoolClient,
  itemIds: readonly string[],
): Promise<{ erased: number; storageKeys: string[] }> {
  if (itemIds.length === 0) return { erased: 0, storageKeys: [] };
  const references = await listBlobReferences(client, itemIds);
  const erased = await asHealthCopyWriter(client, async () => {
    for (const itemId of itemIds) {
      const detached = await deleteValueLinkSourcesBySourceItem(client, itemId);
      await deleteValueLinksWithoutSources(
        client,
        detached.map((link) => link.linkId),
      );
      await deleteValueLinksByItemId(client, itemId);
    }
    const deleted = await client.query(
      "DELETE FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[])",
      [itemIds],
    );
    return deleted.rowCount ?? 0;
  });
  const storageKeys: string[] = [];
  for (const blobId of [...new Set(references.map((reference) => reference.blobId))].sort()) {
    const key = await deleteErasedBlob(client, blobId);
    if (key !== null) storageKeys.push(key);
  }
  return { erased, storageKeys };
}

/**
 * Erases the copies of `recordItemIds` in the space in scope and returns what is left to delete on disk. A file or
 * subpage another record has too stays with it. The caller holds the rows of the records.
 */
export async function takeCopies(client: PoolClient, recordItemIds: readonly string[]): Promise<ErasedBytes> {
  const erased: ErasedBytes = { recordItemIds: [...recordItemIds], storageKeys: [] };
  if (recordItemIds.length === 0) return erased;
  const taken = await client.query<{ item_id: string; storage_key: string | null }>(
    `DELETE FROM shared_health_record_items
      WHERE tenant_id = app_tenant_default() AND record_item_id = ANY($1::uuid[])
      RETURNING item_id, storage_key`,
    [recordItemIds],
  );
  const kept = new Set<string>();
  if (taken.rowCount) {
    const { rows } = await client.query<{ item_id: string }>(
      `SELECT item_id FROM shared_health_record_items
        WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])`,
      [taken.rows.map((part) => part.item_id)],
    );
    for (const row of rows) kept.add(row.item_id);
  }
  const parts = taken.rows.filter((part) => !kept.has(part.item_id));
  const gone = await eraseItems(client, [...new Set([...recordItemIds, ...parts.map((part) => part.item_id)])]);
  const reserved = parts.flatMap((part) => (part.storage_key !== null ? [part.storage_key] : []));
  erased.storageKeys = [...new Set([...gone.storageKeys, ...reserved])];
  if (gone.erased === 0) return erased;
  await removeUnusedOptions(client);
  await publishSyncReset(client);
  return erased;
}

/** `takeCopies` with the job that deletes the bytes queued in the space. */
export async function eraseCopies(client: PoolClient, recordItemIds: readonly string[]): Promise<void> {
  await enqueueByteDeletion(client, await takeCopies(client, recordItemIds));
}

/** The options the seed gives a space; any other came with a copy and goes with the last copy that uses it. */
export const SEEDED_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  status: ["monitoring", "resolved"],
  type: ["health", "condition", "symptom"],
  tags: ["bloodTests", "medication", "epilepsy", "dentalHygiene", "bloodPressure", "prevention"],
};

export async function removeUnusedOptions(client: PoolClient): Promise<void> {
  for (const [key, seeded] of Object.entries(SEEDED_OPTIONS)) {
    await client.query(
      `UPDATE properties p SET config = jsonb_set(p.config, '{options}', (
          SELECT coalesce(jsonb_agg(option ORDER BY ordinality), '[]'::jsonb)
            FROM jsonb_array_elements(p.config -> 'options') WITH ORDINALITY AS o (option, ordinality)
           WHERE option ->> 'key' = ANY($3::text[]) OR EXISTS (
             SELECT 1 FROM items i WHERE i.tenant_id = p.tenant_id AND i.database_id = p.database_id
                AND (i.properties -> p.key = option -> 'key' OR i.properties -> p.key @> jsonb_build_array(option -> 'key')))))
         FROM databases d
        WHERE d.tenant_id = app_tenant_default() AND d.system AND d.owner_module_id = $1
          AND p.tenant_id = d.tenant_id AND p.database_id = d.id AND p.key = $2 AND p.config ? 'options'`,
      [HEALTH_RECORDS_MODULE_ID, key, seeded],
    );
  }
}
