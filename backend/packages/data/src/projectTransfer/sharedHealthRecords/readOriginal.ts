// What of a health record may cross, read in the tenant of the person it belongs to: its values, its notes page with the
// live subpages, the files linked to it and the tasks of the project the person linked to it. Nothing else of the person.
import type { PoolClient } from "pg";
import { FILES_MODULE_ID, HEALTH_RECORDS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { listBlobReferences, readSourceBlobs, type SourceBlob } from "../blobReferences.js";
import { readOptions, readPages, type Original } from "../copyRecord.js";
import { readSystemSchema, requireDatabaseId, requireDefinition } from "../systemSchema.js";

export interface SourceFile {
  id: string;
  properties: Record<string, unknown>;
  /** The blobs the values of the file name, by property key. */
  blobs: { key: string; blob: SourceBlob }[];
}

export type RecordOriginal =
  | { state: "gone" }
  | { state: "trashed" }
  | {
      state: "live";
      values: Record<string, unknown>;
      options: Original["options"];
      pages: Original["pages"];
      files: SourceFile[];
    };

export async function readRecordOriginal(client: PoolClient, recordId: string): Promise<RecordOriginal> {
  const schema = await readSystemSchema(client);
  const databaseId = requireDatabaseId(schema, HEALTH_RECORDS_MODULE_ID);
  const { rows } = await client.query<{ properties: Record<string, unknown>; trashed: boolean }>(
    `SELECT properties, deleted_at IS NOT NULL AS trashed FROM items
      WHERE tenant_id = app_tenant_default() AND id = $1 AND database_id = $2 FOR SHARE`,
    [recordId, databaseId],
  );
  const item = rows[0];
  if (!item) return { state: "gone" };
  if (item.trashed) return { state: "trashed" };
  const definition = requireDefinition(schema, "healthRecords.files");
  const [mine, theirs] = definition.side === "a" ? ["item_a", "item_b"] : ["item_b", "item_a"];
  // The names of the two columns are what is interpolated.
  const linked = await client.query<{ id: string; properties: Record<string, unknown> }>(
    `SELECT f.id, f.properties FROM item_relations edge
       JOIN items f ON f.tenant_id = edge.tenant_id AND f.id = edge.${theirs} AND f.deleted_at IS NULL
        AND f.database_id = $3
      WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $1 AND edge.${mine} = $2
      ORDER BY f.id FOR SHARE OF f`,
    [definition.id, recordId, requireDatabaseId(schema, FILES_MODULE_ID)],
  );
  const references = await listBlobReferences(
    client,
    linked.rows.map((file) => file.id),
  );
  const values = references.filter((reference) => reference.in === "properties");
  const blobs = new Map(
    (await readSourceBlobs(client, [...new Set(values.map((reference) => reference.blobId))])).map((blob) => [
      blob.id,
      blob,
    ]),
  );
  return {
    state: "live",
    values: item.properties,
    options: await readOptions(client, databaseId, HEALTH_RECORDS_MODULE_ID, item.properties),
    pages: await readPages(client, recordId),
    files: linked.rows.map((file) => ({
      id: file.id,
      properties: file.properties,
      blobs: values.flatMap((reference) => {
        const blob = reference.itemId === file.id ? blobs.get(reference.blobId) : undefined;
        return blob ? [{ key: reference.key, blob }] : [];
      }),
    })),
  };
}
