// `sharedRecord` of an item answered from a shared project: whose health record it is a copy of, or a part of.
import type { PoolClient } from "pg";
import { currentTenantScope, type SharedRecordMark } from "@alldots/shared";

/**
 * In the scope of a member of a space each item gets `sharedRecord`, `null` for one that is no copy; any other scope
 * leaves the items as they are. One query for the page.
 */
export async function withSharedRecord<T extends { id: string }>(
  client: PoolClient,
  items: T[],
): Promise<(T & { sharedRecord?: SharedRecordMark | null })[]> {
  const scope = currentTenantScope();
  const member = scope?.kind === "tenant" ? scope.member : undefined;
  if (!member) return items;
  const { rows } = await client.query<{ item_id: string; user_id: string; display_name: string | null }>(
    `SELECT copy.item_id, r.user_id, u.display_name
       FROM (SELECT item_id, item_id AS record_item_id FROM shared_health_records
              WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])
             UNION ALL
             SELECT item_id, record_item_id FROM shared_health_record_items
              WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])) copy
       JOIN shared_health_records r ON r.tenant_id = app_tenant_default() AND r.item_id = copy.record_item_id
       JOIN users u ON u.id = r.user_id`,
    [items.map((item) => item.id)],
  );
  const owners = new Map(rows.map((row) => [row.item_id, row]));
  return items.map((item) => {
    const owner = owners.get(item.id);
    if (!owner) return { ...item, sharedRecord: null };
    const mine = owner.user_id === member.userId;
    return {
      ...item,
      sharedRecord: {
        userId: owner.user_id,
        displayName: owner.display_name,
        mine,
        canRemove: mine || member.role !== "viewer",
      },
    };
  });
}
