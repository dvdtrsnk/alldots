import type { PoolClient } from "pg";
import { appModuleSatelliteHiddenSql, listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { itemUnderClosedDatabaseSql } from "../appModules/closedItemPaths.js";

interface HeldRow {
  held: boolean;
}

/**
 * Whether the blob is held only by what a disabled app module hides: at least one item references it (a `file` or
 * `image` value `{ blobId }`, live or trashed), and every such item lies in a closed database, is a satellite of a
 * disabled app module, or lies under one (`itemUnderClosedDatabaseSql`). Any other reference keeps the blob served: an
 * item that is shown, a mail attachment or an Inbox attachment. A blob no item references is not held by an app module.
 *
 * Takes every switch row of the tenant `FOR SHARE` first, as the point reads do, so a `PATCH /api/app-modules` that
 * disables the app module waits for this transaction. With every app module on, nothing is hidden and the references
 * are not scanned.
 */
export async function isBlobHeldOnlyByHiddenItems(client: PoolClient, blobId: string): Promise<boolean> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: " FOR SHARE" });
  if (closed.size === 0) return false;
  const lowerBlobId = blobId.toLowerCase();
  const params: unknown[] = [lowerBlobId, [...closed], lowerBlobId];
  const satellite = appModuleSatelliteHiddenSql(params, { itemId: "ref.id", databaseId: "ref.database_id" });
  const { rows } = await client.query<HeldRow>(
    `WITH ref AS (
       SELECT i.id, i.database_id, i.properties
         FROM items i
        WHERE lower(i.properties #>> '{file,blobId}') = $1::text
           OR EXISTS (SELECT 1 FROM properties p
                       WHERE p.database_id = i.database_id AND p.type IN ('file', 'image')
                         AND lower(i.properties -> p.key ->> 'blobId') = $1::text)
     )
     SELECT EXISTS (SELECT 1 FROM ref)
        AND NOT EXISTS (SELECT 1 FROM ref
                         WHERE NOT (ref.database_id = ANY($2::uuid[]) OR ${satellite}
                                    OR ${itemUnderClosedDatabaseSql("ref")}))
        AND NOT EXISTS (SELECT 1 FROM mail_attachments WHERE blob_id = $3::uuid)
        AND NOT EXISTS (SELECT 1 FROM inbox_attachments
                         WHERE blob_id = $3::uuid OR thumbnail_blob_id = $3::uuid OR reduced_blob_id = $3::uuid)
        AS held`,
    params,
  );
  return rows[0]?.held === true;
}
