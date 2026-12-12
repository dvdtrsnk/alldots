import type { PoolClient } from "pg";
import type { ClosedComputedValueHider } from "../appModules/closedComputedValues.js";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { JOURNAL_INBOX_COMPUTED_KEY, listJournalEntryCards } from "./journalInboxCompute.js";
import { listClosedProposalIds } from "./proposalClosedTargets.js";

// The Inbox entries of a Journal day are a cache of the day's Inbox items. A proposed entry carries the summary of its
// card, which names the item and the database the card targets, and a confirmed one the item the card created. While
// the app module that owns the target is off, an entry whose card targets a closed database or item (the rule the
// Inbox list uses) keeps its capture and its status and loses both. The cache itself is untouched, so enabling the app
// module shows them again.

type Computed = Record<string, unknown>;

interface Entry extends Record<string, unknown> {
  id: string;
}

function isEntry(value: unknown): value is Entry {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";
}

function entriesOf(computed: Computed): unknown[] {
  const entries: unknown = computed[JOURNAL_INBOX_COMPUTED_KEY];
  return Array.isArray(entries) ? entries : [];
}

/** An entry that quotes its card: the only ones that can name a closed target. */
function quotesItsCard(entry: Entry): boolean {
  return (entry.proposalSummary ?? null) !== null || (entry.openTarget ?? null) !== null;
}

/** The ids of the Inbox items among `entries` whose card targets a closed database or item. */
async function listEntryIdsOfClosedCards(client: PoolClient, entries: readonly Entry[]): Promise<ReadonlySet<string>> {
  const closedDatabaseIds = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  if (closedDatabaseIds.size === 0) return new Set();
  const cardsDatabase = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
  if (!cardsDatabase) return new Set();
  const cards = await listJournalEntryCards(
    client,
    cardsDatabase.id,
    entries.map((entry) => entry.id),
  );
  const closedCardIds = await listClosedProposalIds(
    client,
    [...cards.values()].map((card) => ({
      id: card.id,
      kind: card.properties.kind,
      proposal: card.properties.proposal,
    })),
    closedDatabaseIds,
  );
  return new Set(entries.flatMap(({ id }) => (closedCardIds.has(cards.get(id)?.id ?? "") ? [id] : [])));
}

export const journalInboxClosedTargetsHider: ClosedComputedValueHider = {
  carries: (computed) => entriesOf(computed).some((entry) => isEntry(entry) && quotesItsCard(entry)),

  async hide(client, computedOfDays) {
    const quoting = computedOfDays.flatMap((computed) => entriesOf(computed).filter(isEntry).filter(quotesItsCard));
    const closedEntryIds = await listEntryIdsOfClosedCards(client, quoting);
    if (closedEntryIds.size === 0) return [...computedOfDays];
    return computedOfDays.map((computed) => ({
      ...computed,
      [JOURNAL_INBOX_COMPUTED_KEY]: entriesOf(computed).map((entry) =>
        isEntry(entry) && closedEntryIds.has(entry.id) ? { ...entry, proposalSummary: null, openTarget: null } : entry,
      ),
    }));
  },
};
