// Prepares a return before its move: copies the files of the space into the owner's directory and brings the content of
// the space's pages into their originals, which nobody else reads or writes while they are detached.
import type { PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { listCopies } from "./copiesStore.js";
import { copyBlobs } from "./prepareBlobs.js";
import { appendToOriginal, listDetachedDocs, mergedThrough, readSpacePages, readWholeState } from "./returnPages.js";
import { listReturnedItemIds } from "./returnTake.js";
import { listSharedSourceDocIds, readPreparedPages, savePreparedPage } from "./transferPagesStore.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";

export const prepareReturnContent: TransferStep = {
  name: "prepareReturnContent",
  run: (run) => prepareContentBack(run, listReturnedItemIds),
};

/** Prepares the items `listItemIds` finds in the space of the transfer for their move to its person's tenant. */
export async function prepareContentBack(
  run: TransferRun,
  listItemIds: (client: PoolClient) => Promise<readonly string[]>,
): Promise<void> {
  const { pool, transfer, hold, progress } = run;
  const { personalTenantId, spaceTenantId } = transfer;
  const inTenant = <T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(tenantId, () => withTransaction(pool, work));

  const itemIds = await inTenant(spaceTenantId, listItemIds);
  await copyBlobs(run, { sourceTenantId: spaceTenantId, targetTenantId: personalTenantId }, itemIds);

  const { detached, shared, prepared, originalsOfPages } = await inTenant(personalTenantId, async (client) => ({
    detached: await listDetachedDocs(client, itemIds),
    shared: await listSharedSourceDocIds(client, spaceTenantId),
    prepared: await readPreparedPages(client, transfer.id),
    originalsOfPages: new Map(
      [...(await listCopies(client, spaceTenantId, "page"))].map(([original, copy]) => [copy, original]),
    ),
  }));
  // One page at a time, so only one document is held in memory and locked.
  for (const [itemId, original] of detached) {
    const earlierShare = !shared.has(original);
    const { page, wholeState } = await inTenant(spaceTenantId, async (client) => {
      const [found] = await readSpacePages(client, [itemId]);
      return {
        page: found,
        wholeState: found && earlierShare ? await readWholeState(client, found.docId) : undefined,
      };
    });
    const since = mergedThrough(prepared.get(itemId)?.sourceLastUpdateId, earlierShare);
    if (!page || page.lastUpdateId === since) continue;
    await inTenant(personalTenantId, async (client) => {
      await hold(client);
      await appendToOriginal(client, original, page, {
        since: since ?? "0",
        wholeState,
        originalsOfCopies: originalsOfPages,
        keepVersion: false,
      });
      await savePreparedPage(client, {
        transferId: transfer.id,
        itemId,
        sourceDocId: page.docId,
        sourceLastUpdateId: page.lastUpdateId,
        preparedDocId: original,
      });
    });
    await progress();
  }
}
