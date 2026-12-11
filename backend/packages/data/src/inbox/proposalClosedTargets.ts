import type { PoolClient } from "pg";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { parseOccurrenceId } from "../calendar/eventOccurrenceId.js";
import { assertDatabaseAppModuleOpen } from "../chokePoint/databaseGuards.js";
import { getDatabaseByKey } from "../chokePoint/databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { UUID_RE } from "../docs/pageOwnerDatabase.js";
import type { ItemRow } from "../types.js";
import { proposalEnvelopeSchema, type ProposalEnvelope } from "./proposalEnvelope.js";
import { selectActiveSteps } from "./proposalStepGraph.js";

// A proposal card targets the databases its envelope would write to. While an app module is off its databases are
// closed, so a card that targets one is left out of the Inbox and confirming, recomputing, revising or splitting it is
// refused.

/**
 * The envelope a card stores. One that cannot be read, an unknown kind included, targets nothing, so a list or a count
 * does not fail on it and a revise that repairs it is not refused.
 */
function readStoredEnvelope(proposal: unknown): ProposalEnvelope | null {
  const parsed = proposalEnvelopeSchema.safeParse(proposal);
  return parsed.success ? parsed.data : null;
}

/** What names the databases of one envelope: database ids, system database keys and item ids. */
interface TargetRefs {
  databaseIds: string[];
  databaseKeys: string[];
  itemIds: string[];
}

/** A synthetic occurrence id has no item yet; its series Event, in the same database, stands in. */
function itemIdOf(target: string): string {
  return parseOccurrenceId(target)?.seriesId ?? target;
}

/**
 * The databases an envelope writes to: for a multi-step envelope its active steps (a `create` names a database key,
 * an `update` or `link` an item), else its `target` (a database for `database` and `journalEntry`, an item for
 * `pageContent` and `relation`). A `transcription` envelope writes no database of an app module.
 */
function envelopeTargetRefs(envelope: ProposalEnvelope | null): TargetRefs {
  const refs: TargetRefs = { databaseIds: [], databaseKeys: [], itemIds: [] };
  if (envelope === null) return refs;
  if (envelope.operations) {
    for (const step of selectActiveSteps(envelope.operations)) {
      if (step.op === "create" && step.databaseKey !== undefined) refs.databaseKeys.push(step.databaseKey);
      if ((step.op === "update" || step.op === "link") && step.itemId !== undefined) {
        refs.itemIds.push(itemIdOf(step.itemId));
      }
    }
  } else if (envelope.entityKind === "database" || envelope.entityKind === "journalEntry") {
    refs.databaseIds.push(envelope.target);
  } else if (envelope.entityKind === "pageContent" || envelope.entityKind === "relation") {
    refs.itemIds.push(itemIdOf(envelope.target));
  }
  return {
    ...refs,
    databaseIds: refs.databaseIds.filter((id) => UUID_RE.test(id)),
    itemIds: refs.itemIds.filter((id) => UUID_RE.test(id)),
  };
}

/** Each entry with the ids of the databases its envelope writes to; a target that does not exist is absent. */
async function withTargetDatabaseIds<T extends { envelope: ProposalEnvelope | null }>(
  client: PoolClient,
  entries: readonly T[],
): Promise<Array<T & { databaseIds: ReadonlySet<string> }>> {
  const named = entries.map((entry) => ({ entry, refs: envelopeTargetRefs(entry.envelope) }));
  const databaseIdByKey = new Map<string, string>();
  for (const key of new Set(named.flatMap(({ refs }) => refs.databaseKeys))) {
    const database = await getDatabaseByKey(client, key);
    if (database) databaseIdByKey.set(key, database.id);
  }
  const items = await getItemsByIdsIncludingDeleted(client, [...new Set(named.flatMap(({ refs }) => refs.itemIds))]);
  const databaseIdByItem = new Map(items.map((item) => [item.id, item.databaseId]));
  return named.map(({ entry, refs }) => ({
    ...entry,
    databaseIds: new Set([
      ...refs.databaseIds,
      ...refs.databaseKeys.flatMap((key) => databaseIdByKey.get(key) ?? []),
      ...refs.itemIds.flatMap((id) => databaseIdByItem.get(id) ?? []),
    ]),
  }));
}

export interface StoredProposal {
  id: string;
  /** The card's stored `proposal` property. */
  proposal: unknown;
}

/**
 * The ids among `proposals` whose envelope writes to a database in `closedDatabaseIds`. A card without an envelope
 * targets nothing. Reads without a lock.
 */
export async function listClosedProposalIds(
  client: PoolClient,
  proposals: readonly StoredProposal[],
  closedDatabaseIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const resolved = await withTargetDatabaseIds(
    client,
    proposals.map(({ id, proposal }) => ({ id, envelope: readStoredEnvelope(proposal) })),
  );
  return new Set(
    resolved.flatMap(({ id, databaseIds }) =>
      [...databaseIds].some((databaseId) => closedDatabaseIds.has(databaseId)) ? [id] : [],
    ),
  );
}

/** Whether the card's stored envelope writes to a closed database. Reads without a lock. */
export async function isProposalTargetClosed(client: PoolClient, card: ItemRow): Promise<boolean> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  if (closed.size === 0) return false;
  return (await listClosedProposalIds(client, [{ id: card.id, proposal: card.properties.proposal }], closed)).size > 0;
}

/**
 * Refuses with 403 `app_module_disabled` when `envelope` writes to a closed database. Each database goes through the
 * write guard, which reads its app module's switch `FOR SHARE` in the caller's transaction, so a `PATCH
 * /api/app-modules` that disables the app module waits for the action that passed.
 */
export async function assertEnvelopeTargetsOpen(client: PoolClient, envelope: ProposalEnvelope): Promise<void> {
  for (const { databaseIds } of await withTargetDatabaseIds(client, [{ envelope }])) {
    for (const databaseId of databaseIds) await assertDatabaseAppModuleOpen(client, databaseId);
  }
}

/** `assertEnvelopeTargetsOpen` for the envelope the card stores, when it stores one that can be read. */
export async function assertProposalTargetsOpen(client: PoolClient, card: ItemRow): Promise<void> {
  const envelope = readStoredEnvelope(card.properties.proposal);
  if (envelope !== null) await assertEnvelopeTargetsOpen(client, envelope);
}
