import type { PoolClient } from "pg";
import { z } from "zod";
import type { ClosedComputedValueHider } from "../appModules/closedComputedValues.js";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { isMemberOfSpace, JOURNAL_INBOX_COMPUTED_KEY, listJournalEntryCards } from "./journalInboxCompute.js";
import { listClosedProposalIds } from "./proposalClosedTargets.js";

// The Inbox entries of a Journal day are a cache of the day's Inbox items. A proposed entry carries the summary of its
// card, which names the item and the database the card targets, and a confirmed one the item the card created. While
// the app module that owns the target is off, an entry whose card targets a closed database or item (the rule the
// Inbox list uses) keeps its capture and its status and loses both. The cache itself is untouched, so enabling the app
// module shows them again. An entry also loses an `openTarget` in a space the person is no member of any more.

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

const spaceTargetSchema = z.object({ spaceId: z.uuid() });

function spaceOfTarget(entry: Entry): string | null {
  const parsed = spaceTargetSchema.safeParse(entry.openTarget);
  return parsed.success ? parsed.data.spaceId : null;
}

/** The spaces the entries open an item in that the person is no member of. */
async function listLeftSpaceIds(client: PoolClient, entries: readonly Entry[]): Promise<ReadonlySet<string>> {
  const left = new Set<string>();
  for (const spaceId of new Set(entries.flatMap((entry) => spaceOfTarget(entry) ?? []))) {
    if (!(await isMemberOfSpace(client, spaceId))) left.add(spaceId);
  }
  return left;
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
    const leftSpaceIds = await listLeftSpaceIds(client, quoting);
    if (closedEntryIds.size === 0 && leftSpaceIds.size === 0) return [...computedOfDays];
    const shown = (entry: unknown): unknown => {
      if (!isEntry(entry)) return entry;
      if (closedEntryIds.has(entry.id)) return { ...entry, proposalSummary: null, openTarget: null };
      const spaceId = spaceOfTarget(entry);
      return spaceId !== null && leftSpaceIds.has(spaceId) ? { ...entry, openTarget: null } : entry;
    };
    return computedOfDays.map((computed) => ({
      ...computed,
      [JOURNAL_INBOX_COMPUTED_KEY]: entriesOf(computed).map(shown),
    }));
  },
};
