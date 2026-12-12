import type { PoolClient } from "pg";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { listItemIdsInClosedScope } from "../appModules/closedItemPaths.js";
import { getDatabase, getDatabaseByKey, getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { getItemsByIdsIncludingDeleted } from "../chokePoint/itemsStore.js";
import { UUID_RE } from "../docs/pageOwnerDatabase.js";
import { ForbiddenError } from "../errors.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { proposalEnvelopeSchema, type ProposalEnvelope } from "./proposalEnvelope.js";
import { RECORDING_ENTITY_KIND } from "./recordingCardEnvelope.js";
import { selectActiveSteps } from "./proposalStepGraph.js";

// A proposal card targets the databases its envelope would write to, and a recording card and every card of kind
// `transcript` also target the Transcripts database, whatever envelope they hold. While an app module is off its
// databases are closed, and so is whatever hangs under their items, and so is a satellite and whatever hangs under
// one, so a card that targets one is left out of the Inbox and confirming, recomputing, revising or splitting it is
// refused.

/** The `kind` of a card the transcription service made for a transcript (an Event or a speaker). */
const TRANSCRIPT_CARD_KIND = "transcript";

/**
 * The envelope a card stores. One that cannot be read, an unknown kind included, targets nothing, so a list or a count
 * does not fail on it and a revise that repairs it is not refused.
 */
function readStoredEnvelope(proposal: unknown): ProposalEnvelope | null {
  const parsed = proposalEnvelopeSchema.safeParse(proposal);
  return parsed.success ? parsed.data : null;
}

/**
 * What names the targets of one card: database ids, system database keys, the module ids of system databases and item
 * ids. Ids are lower-case.
 */
interface TargetRefs {
  databaseIds: string[];
  databaseKeys: string[];
  moduleIds: string[];
  itemIds: string[];
}

/**
 * The targets of an envelope: for a multi-step envelope its active steps (a `create` names a database key, an `update`
 * or `link` an item), else its `target` (a database for `database` and `journalEntry`, an item for `pageContent` and
 * `relation`). A `transcription` envelope names no database, its target is an attachment. A text that is no id names
 * nothing, and an id is read as Postgres prints it (lower-case), as it is stored whatever its spelling.
 */
function envelopeTargetRefs(envelope: ProposalEnvelope | null): TargetRefs {
  const refs: TargetRefs = { databaseIds: [], databaseKeys: [], moduleIds: [], itemIds: [] };
  if (envelope === null) return refs;
  if (envelope.operations) {
    for (const step of selectActiveSteps(envelope.operations)) {
      if (step.op === "create" && step.databaseKey !== undefined) refs.databaseKeys.push(step.databaseKey);
      if ((step.op === "update" || step.op === "link") && step.itemId !== undefined) refs.itemIds.push(step.itemId);
    }
  } else if (envelope.entityKind === "database" || envelope.entityKind === "journalEntry") {
    refs.databaseIds.push(envelope.target);
  } else if (envelope.entityKind === "pageContent" || envelope.entityKind === "relation") {
    refs.itemIds.push(envelope.target);
  }
  const lowerCaseIds = (ids: string[]) => ids.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase());
  return { ...refs, databaseIds: lowerCaseIds(refs.databaseIds), itemIds: lowerCaseIds(refs.itemIds) };
}

/** What a card stores that decides its targets: its `kind` when the caller knows it, and its readable envelope. */
interface CardRefs {
  kind?: unknown;
  envelope: ProposalEnvelope | null;
}

/**
 * The targets of a card: those of its envelope, and the Transcripts database for a card about a transcript. A recording
 * card (a `transcription` envelope) makes a transcript there when it is confirmed, and a card of kind `transcript`
 * proposes the Event or the speaker of one, whatever its status and whether or not it holds an envelope.
 */
function cardTargetRefs({ kind, envelope }: CardRefs): TargetRefs {
  const refs = envelopeTargetRefs(envelope);
  if (kind === TRANSCRIPT_CARD_KIND || envelope?.entityKind === RECORDING_ENTITY_KIND) {
    refs.moduleIds.push(TRANSCRIPTS_MODULE_ID);
  }
  return refs;
}

/**
 * What decides whether a card writes to a closed database: the databases it names, the databases of the items it
 * names, and those items, which are closed as well when they lie under an item of a closed database (a page under a
 * Recipe, an item of an inline database a Recipe owns), are a satellite of a disabled app module or lie under one. An
 * inline database is decided by the item that owns it.
 */
interface ResolvedTargets {
  databaseIds: ReadonlySet<string>;
  itemIds: ReadonlySet<string>;
}

/** Each entry with its resolved targets; a target that does not exist is absent. */
async function withResolvedTargets<T extends CardRefs>(
  client: PoolClient,
  entries: readonly T[],
): Promise<Array<T & ResolvedTargets>> {
  const named = entries.map((entry) => ({ entry, refs: cardTargetRefs(entry) }));
  const databaseIdByKey = new Map<string, string>();
  for (const key of new Set(named.flatMap(({ refs }) => refs.databaseKeys))) {
    const database = await getDatabaseByKey(client, key);
    if (database) databaseIdByKey.set(key, database.id);
  }
  const databaseIdByModule = new Map<string, string>();
  for (const moduleId of new Set(named.flatMap(({ refs }) => refs.moduleIds))) {
    const database = await getDatabaseByModuleId(client, moduleId);
    if (database) databaseIdByModule.set(moduleId, database.id);
  }
  const ownerItemIdByDatabase = new Map<string, string>();
  for (const id of new Set(named.flatMap(({ refs }) => refs.databaseIds))) {
    const ownerItemId = (await getDatabase(client, id))?.parentItemId;
    if (ownerItemId) ownerItemIdByDatabase.set(id, ownerItemId);
  }
  const itemIdsOf = (refs: TargetRefs) => [
    ...refs.itemIds,
    ...refs.databaseIds.flatMap((id) => ownerItemIdByDatabase.get(id) ?? []),
  ];
  const items = await getItemsByIdsIncludingDeleted(client, [...new Set(named.flatMap(({ refs }) => itemIdsOf(refs)))]);
  const databaseIdByItem = new Map(items.map((item) => [item.id, item.databaseId]));
  return named.map(({ entry, refs }) => {
    const itemIds = itemIdsOf(refs);
    return {
      ...entry,
      databaseIds: new Set([
        ...refs.databaseIds,
        ...refs.databaseKeys.flatMap((key) => databaseIdByKey.get(key) ?? []),
        ...refs.moduleIds.flatMap((moduleId) => databaseIdByModule.get(moduleId) ?? []),
        ...itemIds.flatMap((id) => databaseIdByItem.get(id) ?? []),
      ]),
      itemIds: new Set(itemIds),
    };
  });
}

function writesToClosedDatabase(
  targets: ResolvedTargets,
  closedDatabaseIds: ReadonlySet<string>,
  hiddenItemIds: ReadonlySet<string>,
): boolean {
  return (
    [...targets.databaseIds].some((databaseId) => closedDatabaseIds.has(databaseId)) ||
    [...targets.itemIds].some((itemId) => hiddenItemIds.has(itemId))
  );
}

export interface StoredProposal {
  id: string;
  /** The card's stored `kind` property. */
  kind: unknown;
  /** The card's stored `proposal` property. */
  proposal: unknown;
}

/**
 * The ids among `proposals` whose envelope writes to a database in `closedDatabaseIds`, to an item under one, to a
 * satellite of a disabled app module or to an item under a satellite, and those of a recording card or a card of kind
 * `transcript` while the Transcripts database is closed. A card without an envelope targets nothing unless it is a
 * card of kind `transcript`. Reads without a lock.
 */
export async function listClosedProposalIds(
  client: PoolClient,
  proposals: readonly StoredProposal[],
  closedDatabaseIds: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const resolved = await withResolvedTargets(
    client,
    proposals.map(({ id, kind, proposal }) => ({ id, kind, envelope: readStoredEnvelope(proposal) })),
  );
  const hiddenItemIds = await listItemIdsInClosedScope(
    client,
    resolved.flatMap(({ itemIds }) => [...itemIds]),
    closedDatabaseIds,
  );
  return new Set(
    resolved.flatMap((targets) =>
      writesToClosedDatabase(targets, closedDatabaseIds, hiddenItemIds) ? [targets.id] : [],
    ),
  );
}

/**
 * Whether the card targets a closed database (`listClosedProposalIds`), for a read an agent makes of the card. It takes
 * the switch rows `FOR SHARE` in the caller's transaction, so a `PATCH /api/app-modules` that disables the app module
 * waits for the read that passed.
 */
export async function isProposalTargetClosed(client: PoolClient, card: ItemRow): Promise<boolean> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: " FOR SHARE" });
  if (closed.size === 0) return false;
  const stored = { id: card.id, kind: card.properties.kind, proposal: card.properties.proposal };
  return (await listClosedProposalIds(client, [stored], closed)).size > 0;
}

/**
 * Refuses with 403 `app_module_disabled` when `card` writes to a closed database. The switch rows are read `FOR
 * SHARE` in the caller's transaction, as the write guard reads them, so a `PATCH /api/app-modules` that disables the
 * app module waits for the action that passed. A card that targets nothing locks nothing.
 */
async function assertCardTargetsOpen(client: PoolClient, card: CardRefs): Promise<void> {
  const [targets] = await withResolvedTargets(client, [card]);
  if (!targets || (targets.databaseIds.size === 0 && targets.itemIds.size === 0)) return;
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: " FOR SHARE" });
  const hiddenItemIds = await listItemIdsInClosedScope(client, [...targets.itemIds], closed);
  if (!writesToClosedDatabase(targets, closed, hiddenItemIds)) return;
  throw new ForbiddenError(
    "The proposal writes to an app module that is switched off and cannot be written to",
    { field: "target" },
    "app_module_disabled",
  );
}

/** `assertCardTargetsOpen` for an envelope a request proposes, whose card the caller has checked. */
export function assertEnvelopeTargetsOpen(client: PoolClient, envelope: ProposalEnvelope): Promise<void> {
  return assertCardTargetsOpen(client, { envelope });
}

/** `assertCardTargetsOpen` for the card as stored: its kind and the envelope it stores, when that can be read. */
export function assertProposalTargetsOpen(client: PoolClient, card: ItemRow): Promise<void> {
  return assertCardTargetsOpen(client, {
    kind: card.properties.kind,
    envelope: readStoredEnvelope(card.properties.proposal),
  });
}
