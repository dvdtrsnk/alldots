// SQL for `personal_space_links`: the pointers a person keeps where an edge led out of a project that moved, with both
// ends as tenant and item. An end is no foreign key, since the item it names is in another tenant.
import type { PoolClient } from "pg";
import { requireRowCount } from "./movedRows.js";

export interface PersonalSpaceLinkInput {
  /** The id of the edge the pointer stands for. */
  id: string;
  /** The key of the database of the relation's side A, or its id for a database without a key. */
  databaseKey: string;
  relationKey: string;
  itemATenantId: string;
  itemA: string;
  itemBTenantId: string;
  itemB: string;
  /** JSON text. */
  metadata: string;
}

export async function insertPersonalSpaceLinks(
  client: PoolClient,
  links: readonly PersonalSpaceLinkInput[],
): Promise<void> {
  if (links.length === 0) return;
  const result = await client.query(
    `INSERT INTO personal_space_links
       (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)
     SELECT id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata::jsonb
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[], $5::uuid[], $6::uuid[], $7::uuid[], $8::text[])
         AS link (id, database_key, relation_key, item_a_tenant_id, item_a, item_b_tenant_id, item_b, metadata)`,
    [
      links.map((link) => link.id),
      links.map((link) => link.databaseKey),
      links.map((link) => link.relationKey),
      links.map((link) => link.itemATenantId),
      links.map((link) => link.itemA),
      links.map((link) => link.itemBTenantId),
      links.map((link) => link.itemB),
      links.map((link) => link.metadata),
    ],
  );
  requireRowCount(result, links.length, "personal_space_links insert");
}

/** Rewrites the ends of older pointers that name one of `itemIds` where it was, in `fromTenantId`. */
export async function repointPersonalSpaceLinks(
  client: PoolClient,
  itemIds: readonly string[],
  fromTenantId: string,
  toTenantId: string,
): Promise<void> {
  await client.query(
    `UPDATE personal_space_links
        SET item_a_tenant_id = CASE WHEN item_a_tenant_id = $2 AND item_a = ANY($1::uuid[]) THEN $3 ELSE item_a_tenant_id END,
            item_b_tenant_id = CASE WHEN item_b_tenant_id = $2 AND item_b = ANY($1::uuid[]) THEN $3 ELSE item_b_tenant_id END
      WHERE tenant_id = app_tenant_default()
        AND ((item_a_tenant_id = $2 AND item_a = ANY($1::uuid[])) OR (item_b_tenant_id = $2 AND item_b = ANY($1::uuid[])))`,
    [itemIds, fromTenantId, toTenantId],
  );
}

/** The items of the tenant in scope that a pointer connects with an item of the space. */
export async function listOwnEndsOfSpaceLinks(client: PoolClient, spaceTenantId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT item_a AS id FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_a_tenant_id = tenant_id AND item_b_tenant_id = $1
     UNION
     SELECT item_b FROM personal_space_links
      WHERE tenant_id = app_tenant_default() AND item_b_tenant_id = tenant_id AND item_a_tenant_id = $1`,
    [spaceTenantId],
  );
  return rows.map((row) => row.id);
}
