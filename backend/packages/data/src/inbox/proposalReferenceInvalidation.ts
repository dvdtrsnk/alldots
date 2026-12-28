import type { PoolClient } from "pg";
import type { ItemCreateHook, ItemDeleteHook, ItemRestoreHook, ItemUpdateHook } from "../chokePoint/hooks.js";
import { ConflictError, ForbiddenError } from "../errors.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import {
  getItemById,
  getItemsByIdsIncludingDeleted,
  holdItems,
  setTrashedItemProperty,
  updateItemProperties,
} from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { listPropertiesByDatabase } from "../chokePoint/propertiesStore.js";
import { listOwnSharedProjectIds } from "../projects/ownSharedProjects.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ItemRow } from "../types.js";
import { publishInboxCardChange } from "./inboxCardsRealtime.js";
import { storedEnvelopeStillValid, type InvalidReason } from "./inboxTickAction.js";
import { enqueueJournalInboxRecomputeForProposal } from "./journalInboxCompute.js";
import { readConfirmationResults, type ConfirmationResult } from "./proposalActions.js";
import { appendHistoryEntry } from "./proposalHistory.js";
import { parseStoredProposalEnvelope } from "./proposalEnvelope.js";
import { envelopeReferencesOf, isCardBeingConfirmed } from "./proposalReferences.js";

// Invalidates open proposals referring to an item that was archived or deleted, and reopens them when it comes back.
// The hooks run in the transaction of the item write, so card changes commit or roll back with it. They find cards via
// the stored `referencedItemIds` and `items_props_gin`, never by scanning, and skip cards another transaction locked
// rather than wait for them. The move of a shared project instead reads every live card once and waits for its lock,
// since each that names a moved item has to be settled.

export interface ProposalReferenceConfig {
  processingProposalsDatabaseId: string;
}

export type TargetReasonCode = Extract<InvalidReason["code"], "targetArchived" | "targetDeleted">;

/** Counted in code points, like the label of a deleted source. */
const REASON_LABEL_MAX = 80;

/**
 * Locks live cards whose properties contain `match` (answered by `items_props_gin`) in id order with
 * `FOR UPDATE SKIP LOCKED`, so the caller never waits for a confirm that locked its card first. A card this
 * transaction is confirming (`runWhileConfirmingCard`) is skipped too.
 */
async function lockCardsContaining(
  client: PoolClient,
  config: ProposalReferenceConfig,
  match: Record<string, unknown>,
): Promise<ItemRow[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
     WHERE database_id = $1 AND deleted_at IS NULL AND properties @> $2::jsonb
     ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`,
    [config.processingProposalsDatabaseId, JSON.stringify(match)],
  );
  const cards: ItemRow[] = [];
  for (const { id } of rows) {
    // The row lock of the card this transaction is confirming is its own, which SKIP LOCKED does not skip.
    if (isCardBeingConfirmed(client, id)) continue;
    const card = await getItemById(client, config.processingProposalsDatabaseId, id);
    if (card) cards.push(card);
  }
  return cards;
}

async function reasonLabelOf(client: PoolClient, item: ItemRow): Promise<string> {
  const title = (await listPropertiesByDatabase(client, item.databaseId)).find((property) => property.type === "title");
  const value = title ? item.properties[title.key] : undefined;
  const characters = Array.from(typeof value === "string" ? (value.split("\n")[0] ?? "").trim() : "");
  return characters.length > REASON_LABEL_MAX
    ? `${characters.slice(0, REASON_LABEL_MAX - 1).join("")}…`
    : characters.join("");
}

/** The editor field of `card` whose value is `itemId`; empty when not named or the envelope kind is unknown. */
function fieldOfReference(card: ItemRow, itemId: string): string {
  const envelope = parseStoredProposalEnvelope(card.properties.proposal, card.id);
  if (envelope === null || "unknownKind" in envelope) return "";
  return envelopeReferencesOf(envelope).find((reference) => reference.itemId === itemId)?.field ?? "";
}

/**
 * Puts every `proposed` card referring to `itemId` into `invalid` with `invalidReason` `{ code, field, itemId, label }`
 * and an `invalidated` history entry. Other statuses, and cards locked by another transaction (a confirm in progress
 * validates its targets itself), are left alone.
 */
export async function invalidateProposalsForItem(
  client: PoolClient,
  config: ProposalReferenceConfig,
  itemId: string,
  reasonCode: TargetReasonCode,
): Promise<void> {
  const cards = await lockCardsContaining(client, config, { status: "proposed", referencedItemIds: [itemId] });
  if (cards.length === 0) return;
  const [item] = await getItemsByIdsIncludingDeleted(client, [itemId]);
  const label = item ? await reasonLabelOf(client, item) : "";
  const message =
    reasonCode === "targetArchived"
      ? "A project this proposal refers to was archived."
      : "An item this proposal refers to was deleted.";
  for (const card of cards) {
    const invalidReason: InvalidReason = { code: reasonCode, field: fieldOfReference(card, itemId), itemId, label };
    await updateItemWithClient(
      client,
      {
        databaseId: config.processingProposalsDatabaseId,
        itemId: card.id,
        propertiesPatch: {
          status: "invalid",
          invalidReason,
          history: appendHistoryEntry(card.properties.history, message, "ai", { kind: "invalidated" }),
        },
      },
      { allowedSystemKeys: ["status", "invalidReason", "history"] },
    );
    publishInboxCardChange(client, card.id, "updated");
    await enqueueJournalInboxRecomputeForProposal(client, card.id);
  }
}

/**
 * True when the stored envelope passes the tick's validation and its write is still permitted. A `ForbiddenError`
 * (archived database, non-writable relation) means not usable now; it must not fail the restore of an unrelated item.
 */
export async function envelopeAllowsRestore(client: PoolClient, card: ItemRow): Promise<boolean> {
  try {
    return await storedEnvelopeStillValid(client, card);
  } catch (error) {
    if (error instanceof ForbiddenError) return false;
    throw error;
  }
}

/**
 * Returns to `proposed` the `invalid` cards whose reason is `reasonCode` for `itemId`, when their stored envelope
 * passes revalidation (`envelopeAllowsRestore`); others stay `invalid` with their reason. Cards with another reason
 * (such as `sourceDeleted`) and cards locked by another transaction are left alone.
 */
export async function restoreProposalsForItem(
  client: PoolClient,
  config: ProposalReferenceConfig,
  itemId: string,
  reasonCode: TargetReasonCode,
): Promise<void> {
  const cards = await lockCardsContaining(client, config, {
    status: "invalid",
    referencedItemIds: [itemId],
    invalidReason: { code: reasonCode, itemId },
  });
  for (const card of cards) {
    if (!(await envelopeAllowsRestore(client, card))) continue;
    await updateItemWithClient(
      client,
      {
        databaseId: config.processingProposalsDatabaseId,
        itemId: card.id,
        propertiesPatch: {
          status: "proposed",
          invalidReason: null,
          history: appendHistoryEntry(
            card.properties.history,
            "The item this proposal refers to is available again.",
            "ai",
            {
              kind: "reopened",
            },
          ),
        },
      },
      { allowedSystemKeys: ["status", "invalidReason", "history"] },
    );
    publishInboxCardChange(client, card.id, "updated");
    await enqueueJournalInboxRecomputeForProposal(client, card.id);
  }
}

/** The statuses of a card that waits for no decision any more. */
const DECIDED_STATUSES: readonly unknown[] = ["confirmed", "rejected"];

/** The live cards that name one of `itemIds` as a target or a result, in id order. */
export async function listProposalsNamingItems(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const config = await readConfig(client);
  if (!config) return [];
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT card.id FROM items card
      CROSS JOIN LATERAL (
        SELECT card.properties ->> 'resultItemId' AS id
        UNION ALL
        SELECT jsonb_array_elements_text(card.properties -> 'referencedItemIds')
         WHERE jsonb_typeof(card.properties -> 'referencedItemIds') = 'array'
        UNION ALL
        SELECT jsonb_array_elements(card.properties -> 'results') ->> 'itemId'
         WHERE jsonb_typeof(card.properties -> 'results') = 'array'
      ) named
      WHERE card.tenant_id = app_tenant_default() AND card.database_id = $1 AND card.deleted_at IS NULL
        AND lower(named.id) = ANY($2::text[])
      ORDER BY card.id`,
    [config.processingProposalsDatabaseId, itemIds],
  );
  return rows.map((row) => row.id);
}

/**
 * Locks the cards of `listProposalsNamingItems` in id order and waits for a confirm that holds one. A confirm locks its
 * card before the items it writes, so the caller locks the items after this; a card written in between is then found by
 * listing them again.
 */
export async function lockProposalsNamingItems(client: PoolClient, itemIds: readonly string[]): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM items WHERE tenant_id = app_tenant_default() AND id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE",
    [await listProposalsNamingItems(client, itemIds)],
  );
  return rows.map((row) => row.id);
}

/**
 * Settles the locked cards `cardIds` of items that move with a shared project to the space `spaceId`: a confirmed one
 * says of each moved result where it is, an open one is closed with the reason `projectShared`, since its decision
 * would be about an item of another tenant. Runs no write hooks, which nothing of a move does.
 */
export async function settleProposalsOfSharedProject(
  client: PoolClient,
  cardIds: readonly string[],
  itemIds: readonly string[],
  spaceId: string,
): Promise<void> {
  const config = await readConfig(client);
  if (!config) return;
  const moved = new Set(itemIds);
  for (const cardId of cardIds) {
    const card = await getItemById(client, config.processingProposalsDatabaseId, cardId);
    if (!card) throw new Error("A locked proposal is gone");
    const target = DECIDED_STATUSES.includes(card.properties.status) ? undefined : movedReferenceOf(card, moved);
    const patch =
      target === undefined ? resultsInSpace(card, moved, spaceId) : await closedAsShared(client, card, target);
    if (patch === null) continue;
    await updateItemProperties(client, {
      databaseId: config.processingProposalsDatabaseId,
      itemId: card.id,
      propertiesPatch: patch,
    });
    publishInboxCardChange(client, card.id, patch.status === undefined ? "updated" : "closed");
    await enqueueJournalInboxRecomputeForProposal(client, card.id);
  }
}

/**
 * The results that name the space of a project that came back are in this tenant again. A card closed because the
 * project was shared stays closed. Runs no write hooks, which nothing of a move does.
 */
export async function settleProposalsOfReturnedProject(client: PoolClient, spaceId: string): Promise<void> {
  const config = await readConfig(client);
  if (!config) return;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM items
      WHERE tenant_id = app_tenant_default() AND database_id = $1
        AND properties -> 'results' @> jsonb_build_array(jsonb_build_object('spaceId', $2::text))
      ORDER BY id FOR NO KEY UPDATE`,
    [config.processingProposalsDatabaseId, spaceId],
  );
  for (const { id } of rows) {
    const card = await getItemById(client, config.processingProposalsDatabaseId, id);
    if (!card) throw new Error("A locked proposal is gone");
    const results = readConfirmationResults(card.properties).map(({ spaceId: named, ...result }) =>
      named === spaceId ? result : { ...result, ...(named === undefined ? {} : { spaceId: named }) },
    );
    if (card.deletedAt) {
      // A card in the trash is in no inbox and no journal, so nothing is told about it.
      await setTrashedItemProperty(client, config.processingProposalsDatabaseId, card.id, "results", results);
      continue;
    }
    await updateItemProperties(client, {
      databaseId: config.processingProposalsDatabaseId,
      itemId: card.id,
      propertiesPatch: { results },
    });
    publishInboxCardChange(client, card.id, "updated");
    await enqueueJournalInboxRecomputeForProposal(client, card.id);
  }
}

function resultsInSpace(
  card: ItemRow,
  moved: ReadonlySet<string>,
  spaceId: string,
): { results: ConfirmationResult[]; status?: undefined } | null {
  const results = readConfirmationResults(card.properties);
  const next = results.map((result) =>
    result.spaceId === undefined && moved.has(result.itemId) ? { ...result, spaceId } : result,
  );
  return next.every((result, index) => result === results[index]) ? null : { results: next };
}

function movedReferenceOf(card: ItemRow, moved: ReadonlySet<string>): string | undefined {
  return itemIdsOf(card.properties.referencedItemIds).find((id) => moved.has(id));
}

async function closedAsShared(
  client: PoolClient,
  card: ItemRow,
  itemId: string,
): Promise<{ status: "rejected"; invalidReason: InvalidReason; history: unknown }> {
  const [item] = await getItemsByIdsIncludingDeleted(client, [itemId]);
  return {
    status: "rejected",
    invalidReason: {
      code: "projectShared",
      field: fieldOfReference(card, itemId),
      itemId,
      label: item ? await reasonLabelOf(client, item) : "",
    },
    history: appendHistoryEntry(card.properties.history, "The project this proposal refers to is shared.", "ai", {
      kind: "rejected",
    }),
  };
}

/**
 * Holds the items a card newly names, which no foreign key ties to it, and refuses an item that is not there: it was
 * purged or left the tenant since the proposal was made. Runs after the card's own write, so the card is locked first.
 */
async function holdReferencedItems(client: PoolClient, next: unknown, stored: unknown): Promise<void> {
  const known = new Set(itemIdsOf(stored));
  const named = [...new Set(itemIdsOf(next))].filter((id) => !known.has(id));
  // A shared project the person owns is named by its id, though the project is in its space. Read before the items are
  // held, so that a card which waited for the move of its project is refused like any other that names a moved item.
  const shared = named.length > 0 ? await listOwnSharedProjectIds(client) : [];
  const there = new Set([
    ...shared.map((project) => project.projectId),
    ...(await holdItems(client, named)).map((item) => item.id),
  ]);
  if (named.some((id) => !there.has(id))) throw new ConflictError("The proposal names an item that is gone");
}

function itemIdsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string").map((id) => id.toLowerCase());
}

export const proposalReferenceHoldCreateHook: ItemCreateHook = async ({ client, database, properties }) => {
  if (database.ownerModuleId !== PROCESSING_PROPOSALS_MODULE_ID) return;
  await holdReferencedItems(client, properties.referencedItemIds, undefined);
};

export const proposalReferenceHoldUpdateHook: ItemUpdateHook = async ({
  client,
  database,
  propertiesPatch,
  previous,
}) => {
  if (database.ownerModuleId !== PROCESSING_PROPOSALS_MODULE_ID) return;
  await holdReferencedItems(client, propertiesPatch.referencedItemIds, previous?.referencedItemIds);
};

/** `null` for a tenant whose Inbox pipeline is not seeded. */
async function readConfig(client: PoolClient): Promise<ProposalReferenceConfig | null> {
  const database = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
  return database ? { processingProposalsDatabaseId: database.id } : null;
}

/**
 * Projects update hook: a write leaving `status` `archived` invalidates referring cards (`targetArchived`); any other
 * status (`done` is a valid target) restores cards invalid for the archive. Judges the stored status, so a status the
 * Projects write transform changed is the one used.
 */
export const proposalReferenceItemUpdateHook: ItemUpdateHook = async ({ client, database, item, propertiesPatch }) => {
  if (database.ownerModuleId !== PROJECTS_MODULE_ID || !Object.hasOwn(propertiesPatch, "status")) return;
  const config = await readConfig(client);
  if (!config) return;
  if (item.properties.status === "archived")
    await invalidateProposalsForItem(client, config, item.id, "targetArchived");
  else await restoreProposalsForItem(client, config, item.id, "targetArchived");
};

/** Item delete hook, any database: open cards referring to the trashed row become `invalid` (`targetDeleted`). */
export const proposalReferenceItemDeleteHook: ItemDeleteHook = async ({ client, item }) => {
  const config = await readConfig(client);
  if (config) await invalidateProposalsForItem(client, config, item.id, "targetDeleted");
};

/** Item restore hook, any database: cards invalid for the restored row return to `proposed` if their envelope is valid. */
export const proposalReferenceItemRestoreHook: ItemRestoreHook = async ({ client, item }) => {
  const config = await readConfig(client);
  if (config) await restoreProposalsForItem(client, config, item.id, "targetDeleted");
};
