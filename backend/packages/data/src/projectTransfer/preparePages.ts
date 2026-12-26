// Prepares the pages of a share before its move: for each page a detached document in the space that holds the present
// content alone. `project_transfer_pages` remembers what each was made from, so only a page that changed since is made
// again.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { ensurePagesDatabase } from "../docs/pagesDatabase.js";
import { withTransaction } from "../db/pool.js";
import { deleteDoc, insertDoc, listSubpageTree, presentState, readPageSources, type PageSource } from "./pageDocs.js";
import type { ProjectSet } from "./projectSet.js";
import { readPreparedPages, savePreparedPage } from "./transferPagesStore.js";
import type { TransferRun } from "./transferSteps.js";

/** The owner's own person, of whom only the name is copied, has no page to take along. */
export function copiedOwnerIds(set: ProjectSet): string[] {
  return [...set.personIds.filter((id) => id !== set.selfPersonId), ...set.companyIds];
}

/** Every item whose page a share takes: the moved ones, the copied people and companies and the subpages of those. */
export async function listPageOwnerIds(client: PoolClient, set: ProjectSet): Promise<string[]> {
  const copied = copiedOwnerIds(set);
  return [...set.itemIds, ...copied, ...(await listSubpageTree(client, copied))];
}

export async function preparePagesOfShare(run: TransferRun, set: ProjectSet): Promise<void> {
  const { pool, transfer, hold, progress } = run;
  const inSource = <T>(work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(transfer.personalTenantId, () => withTransaction(pool, work));
  const inTarget = <T>(work: (client: PoolClient) => Promise<T>): Promise<T> =>
    runInTenant(transfer.spaceTenantId, () => withTransaction(pool, work));

  // A subpage may join the project until the move, so the space has the database for one whether or not there is one.
  await inTarget(async (client) => {
    await hold(client);
    await ensurePagesDatabase(client);
  });
  const { sources, prepared } = await inSource(async (client) => ({
    sources: await readPageSources(client, await listPageOwnerIds(client, set)),
    prepared: await readPreparedPages(client, transfer.id),
  }));
  for (const source of sources) {
    const made = prepared.get(source.itemId);
    if (made?.sourceLastUpdateId === source.lastUpdateId) continue;
    await preparePage(run, source, made?.preparedDocId ?? randomUUID(), { inSource, inTarget });
    await progress();
  }
}

async function preparePage(
  { transfer, hold }: TransferRun,
  source: PageSource,
  preparedDocId: string,
  tenants: {
    inSource: <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>;
    inTarget: <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>;
  },
): Promise<void> {
  const row = { transferId: transfer.id, itemId: source.itemId, sourceDocId: source.docId, preparedDocId };
  // Named before it is written, so a run that dies leaves no document the next one does not know.
  const content = await tenants.inSource(async (client) => {
    await hold(client);
    await savePreparedPage(client, { ...row, sourceLastUpdateId: "-1" });
    return presentState(client, source.docId);
  });
  await tenants.inTarget(async (client) => {
    await hold(client);
    await deleteDoc(client, preparedDocId);
    await insertDoc(client, {
      id: preparedDocId,
      itemId: source.itemId,
      attached: false,
      source,
      lastEditedByUser: source.lastEditedByUser === transfer.ownerUserId ? source.lastEditedByUser : null,
      content,
    });
  });
  await tenants.inSource(async (client) => {
    await hold(client);
    await savePreparedPage(client, { ...row, sourceLastUpdateId: source.lastUpdateId });
  });
}
