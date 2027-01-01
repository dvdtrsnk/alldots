// What the export of a shared project leaves out: the copies of the health records of everybody but the person who asks
// for it, as an archive made before a record is taken out would else outlive its copy, and the documents without an item.
import type { PoolClient } from "pg";
import { HEALTH_RECORDS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { SEEDED_OPTIONS } from "./erase.js";

export interface WithheldCopies {
  itemIds: string[];
  /** The blobs no item of the archive names. */
  blobIds: string[];
}

export async function readWithheldCopies(client: PoolClient, requestedBy: string): Promise<WithheldCopies> {
  const { rows } = await client.query<{ item_id: string }>(
    `SELECT item_id FROM shared_health_records
      WHERE tenant_id = app_current_tenant() AND user_id <> $1
     UNION
     SELECT part.item_id FROM shared_health_record_items part
       JOIN shared_health_records r ON r.tenant_id = part.tenant_id AND r.item_id = part.record_item_id
      WHERE part.tenant_id = app_current_tenant() AND r.user_id <> $1
        AND NOT EXISTS (
          SELECT 1 FROM shared_health_record_items own
            JOIN shared_health_records mine ON mine.tenant_id = own.tenant_id AND mine.item_id = own.record_item_id
           WHERE own.tenant_id = part.tenant_id AND own.item_id = part.item_id AND mine.user_id = $1)`,
    [requestedBy],
  );
  const itemIds = rows.map((row) => row.item_id);
  if (itemIds.length === 0) return { itemIds, blobIds: [] };
  const blobs = await client.query<{ blob_id: string }>(
    `SELECT lower(value.value ->> 'blobId') AS blob_id
       FROM items i CROSS JOIN LATERAL jsonb_each(i.properties) value
      WHERE i.tenant_id = app_current_tenant() AND jsonb_typeof(value.value) = 'object' AND value.value ? 'blobId'
      GROUP BY 1
     HAVING bool_and(i.id = ANY($1::uuid[]))`,
    [itemIds],
  );
  return { itemIds, blobIds: blobs.rows.map((row) => row.blob_id) };
}

/**
 * By table, the condition on its row `t` that leaves the withheld out; `$n` is the array of ids named by `of`. A document
 * without an item is left out with its content as well: the page of an item that moved to another shared project, and
 * the pages a transfer prepares.
 */
export const WITHHELD_ROWS: Readonly<Record<string, { of: keyof WithheldCopies; keeps: (ids: string) => string }>> = {
  items: { of: "itemIds", keeps: (ids) => `t.id <> ALL(${ids})` },
  item_relations: { of: "itemIds", keeps: (ids) => `t.item_a <> ALL(${ids}) AND t.item_b <> ALL(${ids})` },
  docs: { of: "itemIds", keeps: (ids) => `t.item_id IS NOT NULL AND t.item_id <> ALL(${ids})` },
  ...Object.fromEntries(
    ["doc_updates", "doc_snapshots", "doc_history_updates", "doc_snapshot_history"].map((table) => [
      table,
      {
        of: "itemIds" as const,
        keeps: (ids: string) =>
          `t.doc_id IN (SELECT d.id FROM docs d
                         WHERE d.tenant_id = t.tenant_id AND d.item_id IS NOT NULL AND d.item_id <> ALL(${ids}))`,
      },
    ]),
  ),
  blobs: { of: "blobIds", keeps: (ids) => `t.id <> ALL(${ids})` },
};

/**
 * The `properties` of a space without the options of Health records that only withheld records use. `$1` is the
 * excluded columns, as for every table.
 */
export function propertiesWithoutWithheldOptions(withheldItemIds: string[], excludedColumns: readonly string[]) {
  return {
    sql: `SELECT (CASE WHEN p.config ? 'options' AND d.owner_module_id = $3 AND d.system
              THEN jsonb_set(to_jsonb(p), '{config,options}', (
                SELECT coalesce(jsonb_agg(option ORDER BY ordinality), '[]'::jsonb)
                  FROM jsonb_array_elements(p.config -> 'options') WITH ORDINALITY AS o (option, ordinality)
                 WHERE option ->> 'key' = ANY(SELECT jsonb_array_elements_text($4::jsonb -> p.key)) OR EXISTS (
                   SELECT 1 FROM items i WHERE i.tenant_id = p.tenant_id AND i.database_id = p.database_id
                      AND i.id <> ALL($2::uuid[])
                      AND (i.properties -> p.key = option -> 'key' OR i.properties -> p.key @> jsonb_build_array(option -> 'key')))))
              ELSE to_jsonb(p) END - $1::text[])::text AS line
            FROM properties p JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id
           WHERE p.tenant_id = app_current_tenant()`,
    params: [excludedColumns, withheldItemIds, HEALTH_RECORDS_MODULE_ID, JSON.stringify(SEEDED_OPTIONS)],
  };
}
