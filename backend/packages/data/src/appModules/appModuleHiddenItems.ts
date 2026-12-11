import type { PoolClient } from "pg";
import {
  appModuleSatelliteHiddenSql,
  listClosedAppModuleDatabaseIds,
  type AppModuleSwitchLock,
} from "./closedAppModuleDatabases.js";
import { itemUnderClosedDatabaseSql } from "./closedItemPaths.js";

interface ItemIdRow {
  id: string;
}

/**
 * The ids among `itemIds` of the items a disabled app module hides, in lower case: an item of a closed database, an
 * item under one (a Pages subpage or an inline-database item hosted by an item of a closed database, trashed or live)
 * and a satellite (`appModuleSatelliteHiddenSql`). An id that names no item of the tenant is not among them.
 *
 * With `" FOR SHARE"` the switch rows are taken first, in `module_key` order, and held until the transaction ends, so a
 * `PATCH /api/app-modules` that disables the app module waits for the transaction that decided the item is not hidden.
 * With `""` the switches are read without a lock, as the listings do.
 */
export async function listAppModuleHiddenItemIds(
  client: PoolClient,
  itemIds: readonly string[],
  { lock }: { lock: AppModuleSwitchLock },
): Promise<ReadonlySet<string>> {
  if (itemIds.length === 0) return new Set();
  const closedDatabaseIds = await listClosedAppModuleDatabaseIds(client, { lock });
  // Every way an item is hidden starts at a closed database.
  if (closedDatabaseIds.size === 0) return new Set();
  const params: unknown[] = [itemIds, [...closedDatabaseIds]];
  const satellite = appModuleSatelliteHiddenSql(params, { itemId: "i.id", databaseId: "i.database_id" });
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i
      WHERE i.id = ANY($1::uuid[])
        AND (i.database_id = ANY($2::uuid[]) OR ${itemUnderClosedDatabaseSql("i")} OR ${satellite})`,
    params,
  );
  return new Set(rows.map((row) => row.id));
}
