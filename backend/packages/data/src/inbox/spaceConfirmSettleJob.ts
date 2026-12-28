import type { Pool } from "pg";
import { z } from "zod";
import { getTenantUserId } from "../auth/usersStore.js";
import { lockItemById } from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { requireDatabaseIdByModuleId } from "./proposalActions.js";
import {
  isRefusal,
  storeAttemptResults,
  writeAttempt,
  writingAttemptOf,
  type SpaceConfirmAttempt,
  type WrittenAttempt,
} from "./spaceConfirm.js";

const payloadSchema = z.strictObject({ proposalId: z.uuid() });

/**
 * The task `inboxSpaceConfirmSettle`: finishes the attempt a card is in the middle of, whose request died. The payload
 * names the card alone; the destination is read off the card and the user is the personal tenant's own. A refusal ends
 * the job, because it has put the card back.
 */
export async function handleInboxSpaceConfirmSettleTask(pool: Pool, payload: unknown): Promise<void> {
  const { proposalId } = payloadSchema.parse(payload);
  const attempt = await withTransaction(pool, async (client): Promise<SpaceConfirmAttempt | null> => {
    const userId = await getTenantUserId(client);
    if (userId === null) throw new Error("A confirmation into a space is settled in its user's personal tenant");
    const card = await lockItemById(
      client,
      await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
      proposalId,
    );
    return card === null || card.deletedAt !== null ? null : writingAttemptOf(client, card, userId);
  });
  if (attempt === null) return;
  let written: WrittenAttempt;
  try {
    written = await writeAttempt(pool, attempt);
  } catch (error) {
    if (isRefusal(error)) return;
    throw error;
  }
  await withTransaction(pool, (client) => storeAttemptResults(client, attempt, written));
}
