import type { Pool, PoolClient } from "pg";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { withTransaction } from "../db/pool.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors.js";
import {
  withIdempotentTransaction,
  type IdempotentCall,
  type IdempotentCodec,
} from "../idempotency/idempotentTransaction.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { requireActiveSpaceOwner } from "../tenancy/membershipsStore.js";
import type { ItemRow } from "../types.js";
import { publishInboxCardChange } from "./inboxCardsRealtime.js";
import { enqueueJournalInboxRecomputeForProposal } from "./journalInboxCompute.js";
import {
  CONFIRMING_USER_WRITER,
  lockLiveProposal,
  readConfirmationResults,
  requireDatabaseIdByModuleId,
} from "./proposalActions.js";
import { appendHistoryEntry } from "./proposalHistory.js";
import { assertProposalVersion } from "./proposalPreconditions.js";
import type { ReopenProposalInput, ReopenProposalResult } from "./proposalReopen.js";
import {
  attemptGoneError,
  isRefusal,
  storeAttemptResults,
  writeAttempt,
  writingAttemptOf,
  type SpaceConfirmAttempt,
} from "./spaceConfirm.js";
import { inOwnedSpace, trashSpaceItems } from "./spaceConfirmItems.js";
import { readSpaceConfirmMark, SPACE_CONFIRM_PROPERTY_KEY, type SpaceConfirmMark } from "./spaceConfirmMark.js";
import type { KeptItem } from "./undoConfirmedProposal.js";

async function lockCard(client: PoolClient, proposalId: string): Promise<ItemRow> {
  return lockLiveProposal(
    client,
    await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
    proposalId,
  );
}

async function ownsSpace(pool: Pool, spaceId: string, userId: string): Promise<boolean> {
  try {
    await requireActiveSpaceOwner(pool, spaceId, userId);
    return true;
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) return false;
    throw error;
  }
}

/** Finishes an attempt in `writing`: the card with its results, or `null` when the space refused it and it is open. */
async function finishBeforeReopen(pool: Pool, attempt: SpaceConfirmAttempt): Promise<ItemRow | null> {
  try {
    const written = await writeAttempt(pool, attempt);
    const card = await withTransaction(pool, (client) => storeAttemptResults(client, attempt, written));
    if (card === null) throw attemptGoneError();
    return card;
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const card = await withTransaction(pool, (client) => lockCard(client, attempt.proposalId));
    if (card.properties.status === "proposed") return null;
    throw error;
  }
}

/**
 * Trashes the card's items in its space. Answers them as kept when the user does not own the space any more, from what
 * the card holds.
 */
async function undoInSpace(
  pool: Pool,
  card: ItemRow,
  { spaceId, projectId }: SpaceConfirmMark,
  userId: string,
): Promise<KeptItem[]> {
  const results = readConfirmationResults(card.properties);
  try {
    await inOwnedSpace(pool, spaceId, userId, (client) => trashSpaceItems(client, results, { projectId, userId }));
    return [];
  } catch (error) {
    if (!isRefusal(error) || (await ownsSpace(pool, spaceId, userId))) throw error;
    return results.map(({ itemId, databaseKey, label }) => ({ itemId, databaseKey, label, reason: "spaceNotOwned" }));
  }
}

/**
 * `POST /api/proposals/:id/reopen` of a card confirmed into a space, after `reopenProposalWithClient` found it to be
 * one and no stored answer of the request. The items are trashed in the space first, so a run that dies in between is
 * finished by a repeated reopen; then the card becomes `proposed` without results and mark. An attempt in `writing` is
 * finished before, and one the space refuses leaves the card open, which is the answer.
 */
export async function reopenProposalFromSpace(
  pool: Pool,
  input: ReopenProposalInput & {
    proposalId: string;
    userId: string;
    call: IdempotentCall;
    codec: IdempotentCodec<ReopenProposalResult>;
  },
): Promise<ReopenProposalResult> {
  const { proposalId, userId, call, codec } = input;
  const found = await withTransaction(pool, async (client) => {
    const card = await lockCard(client, proposalId);
    if (card.properties.status === "proposed") return { card, attempt: null };
    if (card.properties.status !== "confirmed" || readSpaceConfirmMark(card) === null) {
      throw new ConflictError("Proposal was modified while it was being reopened");
    }
    assertProposalVersion(card, input.ifVersion);
    return { card, attempt: await writingAttemptOf(client, card, userId) };
  });
  const card = found.attempt === null ? found.card : await finishBeforeReopen(pool, found.attempt);
  const mark = card === null || card.properties.status !== "confirmed" ? null : readSpaceConfirmMark(card);
  const keptItems = card === null || mark === null ? [] : await undoInSpace(pool, card, mark, userId);

  return withIdempotentTransaction(pool, call, codec, async (client) => {
    const current = await lockCard(client, proposalId);
    if (current.properties.status === "proposed") return { item: current, keptItems };
    if (mark === null || readSpaceConfirmMark(current)?.attemptId !== mark.attemptId) {
      throw new ConflictError("Proposal was modified while it was being reopened");
    }
    const patch = {
      status: "proposed",
      resultItemId: null,
      resultLabel: null,
      results: null,
      [SPACE_CONFIRM_PROPERTY_KEY]: null,
      history: appendHistoryEntry(current.properties.history, "Reopened by user.", "user", { kind: "reopened" }),
    };
    const item = await updateItemWithClient(
      client,
      { databaseId: current.databaseId, itemId: current.id, propertiesPatch: patch },
      { allowedSystemKeys: Object.keys(patch), writer: CONFIRMING_USER_WRITER, actingUserId: userId },
    );
    publishInboxCardChange(client, current.id, "updated");
    await enqueueJournalInboxRecomputeForProposal(client, current.id);
    return { item, keptItems };
  });
}
