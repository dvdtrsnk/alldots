// Prepares the pages of a share, or of a move between two spaces, before the move: for each page a detached document in
// the space it comes to that holds the present content alone. `project_transfer_pages`, in the person's own tenant,
// remembers what each was made from, so only a page that changed since is made again.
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
  const { pool, transfer, hold } = run;
  // A subpage may join the project until the move, so the space has the database for one whether or not there is one.
  await runInTenant(transfer.spaceTenantId, () =>
    withTransaction(pool, async (client) => {
      await hold(client);
      await ensurePagesDatabase(client);
    }),
  );
  await preparePages(run, transfer.personalTenantId, (client) => listPageOwnerIds(client, set));
}

type InTenant = <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>;

/** Prepares in the transfer's space the pages of the items `listOwnerIds` names in the space or tenant they leave. */
export async function preparePages(
  run: TransferRun,
  sourceTenantId: string,
  listOwnerIds: (client: PoolClient) => Promise<readonly string[]>,
): Promise<void> {
  const { pool, transfer, progress } = run;
  const within =
    (tenantId: string): InTenant =>
    (work) =>
      runInTenant(tenantId, () => withTransaction(pool, work));
  const tenants = {
    inBooks: within(transfer.personalTenantId),
    inSource: within(sourceTenantId),
    inTarget: within(transfer.spaceTenantId),
  };

  const sources = await tenants.inSource(async (client) => readPageSources(client, await listOwnerIds(client)));
  const prepared = await tenants.inBooks((client) => readPreparedPages(client, transfer.id));
  for (const source of sources) {
    const made = prepared.get(source.itemId);
    if (made?.sourceDocId === source.docId && made.sourceLastUpdateId === source.lastUpdateId) continue;
    await preparePage(run, source, made?.preparedDocId ?? randomUUID(), tenants);
    await progress();
  }
}

async function preparePage(
  { transfer, hold }: TransferRun,
  source: PageSource,
  preparedDocId: string,
  tenants: { inBooks: InTenant; inSource: InTenant; inTarget: InTenant },
): Promise<void> {
  const row = { transferId: transfer.id, itemId: source.itemId, sourceDocId: source.docId, preparedDocId };
  // Named before it is written, so a run that dies leaves no document the next one does not know.
  await tenants.inBooks(async (client) => {
    await hold(client);
    await savePreparedPage(client, { ...row, sourceLastUpdateId: "-1" });
  });
  const content = await tenants.inSource(async (client) => {
    await hold(client);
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
  await tenants.inBooks(async (client) => {
    await hold(client);
    await savePreparedPage(client, { ...row, sourceLastUpdateId: source.lastUpdateId });
  });
}
