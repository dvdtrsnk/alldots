// The notification of a move of a single item that ended without the move. The request was answered long ago, so this
// is how the person who asked learns of it.
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { writeNotification } from "../notifications/notify.js";
import { getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { readItemKind, DATABASE_KEY_BY_KIND } from "./itemSet.js";
import { itemsHeldIn, personalPlace } from "./locateMovedItem.js";
import type { ProjectTransfer } from "./transferStore.js";

const MAX_NAME_CHARACTERS = 120;

/**
 * Written once per transfer, however often this runs. Nothing is written for a person whose account is not active, and
 * for an item that is in the trash, gone or closed to them where it stayed.
 */
export async function tellItemMoveFailed(pool: Pool, transfer: ProjectTransfer): Promise<void> {
  const { ownerUserId: userId, personalTenantId, projectItemId: itemId } = transfer;
  const binding = await getUserTenantBinding(pool, userId);
  if (binding?.status !== "active") return;
  const user = { userId, personalTenantId };
  if (!(await itemsHeldIn(pool, user, personalPlace(user), [itemId])).has(itemId)) return;
  await runInTenant(personalTenantId, () =>
    withTransaction(pool, async (client) => {
      const kind = await readItemKind(client, itemId);
      if (kind === null || kind === "notMovable") return;
      const { rows } = await client.query<{ name: unknown }>(
        "SELECT properties -> 'name' AS name FROM items WHERE tenant_id = app_tenant_default() AND id = $1",
        [itemId],
      );
      const stored = rows[0]?.name;
      const name = typeof stored === "string" ? [...stored.trim()].slice(0, MAX_NAME_CHARACTERS).join("") : "";
      await writeNotification(client, {
        userId,
        kind: "item_move_failed",
        bodyKey: `notification.item_move_failed.${name === "" ? "untitled" : "body"}`,
        bodyParams: name === "" ? {} : { item: name },
        linkHref: `?page=item&id=${itemId}&database=${DATABASE_KEY_BY_KIND[kind]}`,
        sourceTable: "project_transfers",
        sourceId: transfer.id,
        transitionInstance: "ended",
      });
    }),
  );
}
