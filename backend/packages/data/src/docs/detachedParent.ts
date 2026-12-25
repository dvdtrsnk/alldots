// A trashed subpage of an item that moved into a shared space stays with the owner, while the document it stood in is
// detached. It waits until its parent comes back: restoring or purging it meanwhile is refused.
import type { PoolClient } from "pg";
import { ConflictError } from "../errors.js";

/** Throws `ConflictError` `project_shared` when a page above `itemId` is the one of a detached document. */
export async function assertParentNotShared(client: PoolClient, itemId: string): Promise<void> {
  const { rows } = await client.query(
    `WITH RECURSIVE above (id) AS (
       SELECT lower(properties ->> 'parentItemId') FROM items WHERE tenant_id = app_tenant_default() AND id = $1
       UNION
       SELECT lower(i.properties ->> 'parentItemId') FROM above
         JOIN items i ON i.tenant_id = app_tenant_default() AND i.id::text = above.id
     )
     SELECT 1 FROM above JOIN docs d ON d.tenant_id = app_tenant_default() AND d.detached_item_id::text = above.id
      LIMIT 1`,
    [itemId],
  );
  if (rows.length > 0) {
    throw new ConflictError("The page belongs to a shared project", { itemId }, "project_shared");
  }
}
