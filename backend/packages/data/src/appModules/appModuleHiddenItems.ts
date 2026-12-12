import type { PoolClient } from "pg";
import { listClosedProposalIds } from "../inbox/proposalClosedTargets.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { listClosedAppModuleDatabaseIds, type AppModuleSwitchLock } from "./closedAppModuleDatabases.js";
import { listItemIdsInClosedScope } from "./closedItemPaths.js";

interface ItemIdRow {
  id: string;
}

interface CardRow extends ItemIdRow {
  kind: unknown;
  proposal: unknown;
}

/**
 * The ids among `itemIds` of the items a disabled app module hides, in lower case: an item of a closed database, an
 * item under one (a Pages subpage or an inline-database item hosted by an item of a closed database, trashed or live),
 * a satellite (`appModuleSatelliteHiddenSql`), an item under a satellite (the same two kinds of item, hosted by a
 * satellite, however deep: `itemUnderAppModuleSatelliteSql`) and a proposal card that targets a closed database (its
 * stored envelope writes to one, or it is a recording or transcript card while `transcripts` is off:
 * `listClosedProposalIds`), which is an item of the open Processing proposals database but is told to nobody while its
 * app module is off. An id that names no item of the tenant is not among them.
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
  const hidden = await listItemIdsInClosedScope(client, itemIds, closedDatabaseIds);
  const { rows: cards } = await client.query<CardRow>(
    `SELECT i.id, i.properties -> 'kind' AS kind, i.properties -> 'proposal' AS proposal
       FROM items i JOIN databases d ON d.tenant_id = i.tenant_id AND d.id = i.database_id
      WHERE i.id = ANY($1::uuid[]) AND d.system AND d.owner_module_id = $2`,
    [itemIds, PROCESSING_PROPOSALS_MODULE_ID],
  );
  const closedCardIds = cards.length === 0 ? [] : await listClosedProposalIds(client, cards, closedDatabaseIds);
  return new Set([...hidden, ...closedCardIds]);
}
