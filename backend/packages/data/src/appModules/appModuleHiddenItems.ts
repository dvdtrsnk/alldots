import type { PoolClient } from "pg";
import { listClosedProposalIds } from "../inbox/proposalClosedTargets.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import {
  appModuleSatelliteHiddenSql,
  listClosedAppModuleDatabaseIds,
  type AppModuleSwitchLock,
} from "./closedAppModuleDatabases.js";
import { itemUnderAppModuleSatelliteSql, itemUnderClosedDatabaseSql } from "./closedItemPaths.js";

interface ItemIdRow {
  id: string;
}

interface CardRow extends ItemIdRow {
  proposal: unknown;
}

/**
 * The ids among `itemIds` of the items a disabled app module hides, in lower case: an item of a closed database, an
 * item under one (a Pages subpage or an inline-database item hosted by an item of a closed database, trashed or live),
 * a satellite (`appModuleSatelliteHiddenSql`), an item under a satellite (the same two kinds of item, hosted by a
 * satellite, however deep: `itemUnderAppModuleSatelliteSql`) and a proposal card whose stored envelope writes to a
 * closed database (`listClosedProposalIds`), which is an item of the open Processing proposals database but is told to
 * nobody while its app module is off. An id that names no item of the tenant is not among them.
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
  const underSatellite = itemUnderAppModuleSatelliteSql(params, "i");
  const { rows } = await client.query<ItemIdRow>(
    `SELECT i.id FROM items i
      WHERE i.id = ANY($1::uuid[])
        AND (i.database_id = ANY($2::uuid[]) OR ${itemUnderClosedDatabaseSql("i")} OR ${satellite}
             OR ${underSatellite})`,
    params,
  );
  const { rows: cards } = await client.query<CardRow>(
    `SELECT i.id, i.properties -> 'proposal' AS proposal
       FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.id = ANY($1::uuid[]) AND d.system AND d.owner_module_id = $2`,
    [itemIds, PROCESSING_PROPOSALS_MODULE_ID],
  );
  const closedCardIds = cards.length === 0 ? [] : await listClosedProposalIds(client, cards, closedDatabaseIds);
  return new Set([...rows.map((row) => row.id), ...closedCardIds]);
}
