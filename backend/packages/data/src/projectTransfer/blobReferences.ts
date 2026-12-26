// Which blobs the items of a transfer name, and how those names become the ones of the other tenant. An item names a
// blob in a `file` or `image` value and in the preparation of a transcription in `computed`.
import type { PoolClient } from "pg";
import { requireAffectedRows } from "../db/pool.js";
import { TRANSCRIPTION_PREPARE_COMPUTED_KEY } from "../transcription/transcriptionComputedKeys.js";
import type { PreparedBlob } from "./transferBlobsStore.js";
import { NotPreparedError } from "./transferStorage.js";

/** The keys of the preparation in `computed` that name a blob. */
const PREPARED_AUDIO_KEYS = ["normalizedBlobId", "playbackBlobId"];

const UUID_SQL = "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";

export interface BlobReference {
  itemId: string;
  /** A key of `items.properties`, or of the preparation in `items.computed`. */
  in: "properties" | "computed";
  key: string;
  blobId: string;
}

export async function listBlobReferences(client: PoolClient, itemIds: readonly string[]): Promise<BlobReference[]> {
  const { rows } = await client.query<{ item_id: string; place: "properties" | "computed"; key: string; id: string }>(
    `SELECT i.id AS item_id, 'properties' AS place, p.key, lower(i.properties -> p.key ->> 'blobId') AS id
       FROM items i
       JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.type IN ('file', 'image')
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])
        AND lower(i.properties -> p.key ->> 'blobId') ~ ${UUID_SQL}
     UNION ALL
     SELECT i.id, 'computed', audio.key, lower(i.computed -> $2::text ->> audio.key)
       FROM items i CROSS JOIN unnest($3::text[]) AS audio (key)
      WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])
        AND lower(i.computed -> $2::text ->> audio.key) ~ ${UUID_SQL}
      ORDER BY 1, 2, 3`,
    [itemIds, TRANSCRIPTION_PREPARE_COMPUTED_KEY, PREPARED_AUDIO_KEYS],
  );
  return rows.map((row) => ({ itemId: row.item_id, in: row.place, key: row.key, blobId: row.id }));
}

/** The blobs the mail attachments of the messages among `itemIds` name. */
export async function listMailBlobIds(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ blob_id: string }>(
    `SELECT DISTINCT blob_id FROM mail_attachments
      WHERE tenant_id = app_tenant_default() AND message_item_id = ANY($1::uuid[]) AND blob_id IS NOT NULL`,
    [itemIds],
  );
  return rows.map((row) => row.blob_id);
}

/** A row of `blobs` as it goes to the other tenant; `createdAt` is text, which keeps the microseconds. */
export interface SourceBlob {
  id: string;
  mimeType: string;
  detectedMimeType: string | null;
  byteSize: number;
  storageKey: string;
  sourceUrl: string | null;
  contentHash: string | null;
  createdAt: string;
}

export async function readSourceBlobs(client: PoolClient, ids: readonly string[]): Promise<SourceBlob[]> {
  const { rows } = await client.query<{
    id: string;
    mime_type: string;
    detected_mime_type: string | null;
    byte_size: string;
    storage_key: string;
    source_url: string | null;
    content_hash: string | null;
    created_at: string;
  }>(
    `SELECT id, mime_type, detected_mime_type, byte_size, storage_key, source_url, content_hash, created_at::text
       FROM blobs WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id`,
    [ids],
  );
  return rows.map((row) => ({
    id: row.id,
    mimeType: row.mime_type,
    detectedMimeType: row.detected_mime_type,
    byteSize: Number(row.byte_size),
    storageKey: row.storage_key,
    sourceUrl: row.source_url,
    contentHash: row.content_hash,
    createdAt: row.created_at,
  }));
}

/**
 * Gives the tenant in scope a row for each prepared copy and returns, by the source's blob id, the id that names the
 * bytes there. A tenant that holds the same bytes already keeps its blob. Throws `NotPreparedError` for a blob without
 * a copy, such as a file added since the preparation.
 */
export async function adoptBlobs(
  client: PoolClient,
  blobs: readonly SourceBlob[],
  prepared: ReadonlyMap<string, PreparedBlob>,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const blob of blobs) {
    const copy = prepared.get(blob.id);
    if (!copy) throw new NotPreparedError("a file");
    const inserted = await client.query(
      `INSERT INTO blobs (id, mime_type, detected_mime_type, byte_size, storage_key, source_url, content_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz) ON CONFLICT DO NOTHING`,
      [
        copy.newBlobId,
        blob.mimeType,
        blob.detectedMimeType,
        String(blob.byteSize),
        copy.storageKey,
        blob.sourceUrl,
        // The source's, so a blob that no upload is compared with stays one of its own.
        blob.contentHash,
        blob.createdAt,
      ],
    );
    if (inserted.rowCount === 1) {
      ids.set(blob.id, copy.newBlobId);
      continue;
    }
    // Held to the commit, so the sweep of unreferenced uploads does not delete it before the items name it.
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM blobs WHERE tenant_id = app_tenant_default() AND content_hash = $1 FOR KEY SHARE",
      [blob.contentHash],
    );
    const held = rows[0];
    if (!held) throw new Error("A copied blob conflicts with a row of the other tenant");
    ids.set(blob.id, held.id);
  }
  return ids;
}

/**
 * Makes the items name the blobs of their tenant. `computedOf` holds the preparation of each item whose `computed` the
 * move left empty.
 */
export async function rewriteBlobReferences(
  client: PoolClient,
  references: readonly BlobReference[],
  ids: ReadonlyMap<string, string>,
): Promise<void> {
  for (const reference of references) {
    const blobId = ids.get(reference.blobId);
    // A value that named no row in the source names none here either.
    if (blobId === undefined) continue;
    const result =
      reference.in === "properties"
        ? await client.query(
            `UPDATE items SET properties = jsonb_set(properties, ARRAY[$2::text, 'blobId'], to_jsonb($3::text))
              WHERE tenant_id = app_tenant_default() AND id = $1`,
            [reference.itemId, reference.key, blobId],
          )
        : await client.query(
            `UPDATE items SET computed = jsonb_set(computed, ARRAY[$4::text, $2::text], to_jsonb($3::text))
              WHERE tenant_id = app_tenant_default() AND id = $1`,
            [reference.itemId, reference.key, blobId, TRANSCRIPTION_PREPARE_COMPUTED_KEY],
          );
    requireAffectedRows(result, "items blob reference");
  }
}

/** The preparations of transcriptions in `computed`, as JSON text by item. */
export async function readPreparations(client: PoolClient, itemIds: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await client.query<{ id: string; prepare: string }>(
    `SELECT id, (computed -> $2::text)::text AS prepare FROM items
      WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) AND computed ? $2::text`,
    [itemIds, TRANSCRIPTION_PREPARE_COMPUTED_KEY],
  );
  return new Map(rows.map((row) => [row.id, row.prepare]));
}

export async function restorePreparations(
  client: PoolClient,
  preparations: ReadonlyMap<string, string>,
): Promise<void> {
  for (const [itemId, prepare] of preparations) {
    requireAffectedRows(
      await client.query(
        `UPDATE items SET computed = jsonb_set(computed, ARRAY[$3::text], $2::jsonb)
          WHERE tenant_id = app_tenant_default() AND id = $1`,
        [itemId, prepare, TRANSCRIPTION_PREPARE_COMPUTED_KEY],
      ),
      "items transcription preparation",
    );
  }
}
