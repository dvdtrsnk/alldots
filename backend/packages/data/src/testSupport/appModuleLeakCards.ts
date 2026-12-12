import { runInTenant } from "@alldots/shared";
import type { Pool } from "pg";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { splitInboxSourceWithClient } from "../inbox/proposalSplit.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import type { DatabaseRow } from "../types.js";
import { createInboxCardThread, type InboxCardThread } from "./inboxCardThreadFixtures.js";

// The pending proposal cards the leak fixture seeds for one app module. `seedAppModuleLeakData` calls this in the
// middle of its own writes, so it takes what it needs from it instead of importing it.

/** The pending cards of one app module's data. */
export interface AppModuleLeakCards {
  /** A card that writes into the database. */
  card: InboxCardThread;
  /** A card that writes into People, so a revision of it is what names the database. */
  openCard: InboxCardThread;
  /** The source of a card split in two, and the sibling card of it that writes into the database. */
  splitSource: InboxCardThread;
  siblingCardId: string;
  /** A card that adds to the page of the item's subpage, which lies under the closed database. */
  pageCard: InboxCardThread;
  /** A card that adds to the page below the Files item, which lies under a satellite. */
  satellitePageCard: InboxCardThread;
}

/** What the cards of one app module's data are about. */
export interface AppModuleLeakCardScope {
  tenantId: string;
  pool: Pool;
  people: DatabaseRow;
  key: AppModuleKey;
  suffix: string;
  databaseId: string;
  cardTitle: string;
  subpageId: string;
  satelliteSubpageId: string;
}

export async function seedAppModuleLeakCards(scope: AppModuleLeakCardScope): Promise<AppModuleLeakCards> {
  const { tenantId, pool, people, key, suffix, databaseId, subpageId, satelliteSubpageId } = scope;
  const card = await createInboxCardThread(pool, tenantId, {
    target: databaseId,
    properties: { name: scope.cardTitle },
  });

  const openCard = await createInboxCardThread(pool, tenantId, {
    target: people.id,
    properties: { name: `Leak ${key} open card ${suffix}` },
  });

  // The source of a card split in two: a primary card into People and a sibling card into the database.
  const splitSource = await createInboxCardThread(pool, tenantId, {
    target: people.id,
    properties: { name: `Leak ${key} split card ${suffix}` },
  });
  const siblingCardId = await runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
      if (!proposals) throw new Error("The proposals database was not seeded");
      const { siblings } = await splitInboxSourceWithClient(
        client,
        { processingProposalsDatabaseId: proposals.id },
        {
          proposalId: splitSource.cardId,
          subjectItemId: splitSource.sourceId,
          threadId: splitSource.threadId,
          messageId: splitSource.messageId,
          cards: [
            { entityKind: "database", target: people.id, properties: { name: `Leak ${key} split primary` } },
            { entityKind: "database", target: databaseId, properties: { name: `Leak ${key} split sibling` } },
          ],
        },
      );
      const [sibling] = siblings;
      if (!sibling) throw new Error("The split made no sibling card");
      return sibling.id;
    }),
  );

  const pageCard = await createInboxCardThread(pool, tenantId, {
    entityKind: "pageContent",
    target: subpageId,
    properties: { markdown: `Leak ${key} page card ${suffix}`, placement: "end" },
  });

  const satellitePageCard = await createInboxCardThread(pool, tenantId, {
    entityKind: "pageContent",
    target: satelliteSubpageId,
    properties: { markdown: `Leak ${key} satellite page card ${suffix}`, placement: "end" },
  });

  return { card, openCard, splitSource, siblingCardId, pageCard, satellitePageCard };
}
