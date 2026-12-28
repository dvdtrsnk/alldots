import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createAgentRun } from "../agentRuns/agentRunsStore.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import { createAlldotsTickAction } from "../inbox/inboxTickAction.js";
import { reviseProposalWithClient } from "../inbox/proposalActions.js";
import {
  INBOX_ITEM_TYPES_MODULE_ID,
  INBOX_MODULE_ID,
  PROCESSING_PROPOSALS_MODULE_ID,
} from "../seed/inboxPipelineKeys.js";
import { claimSempMessage, startSempMessageTurn } from "../semp/sempMessagesStore.js";
import { sendSempMessage } from "../sempThreads/sempThreadsStore.js";

// An Inbox item's thread as the Inbox agent tools find it: the item's card, the item thread and a run whose reply is
// running.

export interface InboxCardThread {
  sourceId: string;
  cardId: string;
  threadId: string;
  runId: string;
  messageId: string;
}

/**
 * An Inbox item with an empty capture, so the tick leaves its card without a model call, a card the user has revised
 * into `envelope` (`target` and `properties`; a `database` envelope unless `entityKind` says a `pageContent` one,
 * whose target is an item), and an item thread with a run whose reply is running. The revise validates the envelope as the route does, so the target database must be open. Everything is
 * written through the production stores, in `tenantId`.
 */
export async function createInboxCardThread(
  pool: Pool,
  tenantId: string,
  envelope: { target: string; properties: Record<string, unknown>; entityKind?: "database" | "pageContent" },
): Promise<InboxCardThread> {
  const { sourceId, cardId } = await runInTenant(tenantId, async () => {
    const { inbox, types, proposals } = await withTransaction(pool, async (client) => ({
      inbox: await getDatabaseByModuleId(client, INBOX_MODULE_ID),
      types: await getDatabaseByModuleId(client, INBOX_ITEM_TYPES_MODULE_ID),
      proposals: await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
    }));
    if (!inbox?.ownerProjectItemId || !types || !proposals) throw new Error("The Inbox pipeline was not seeded");
    const inboxDatabaseId = inbox.id;
    const source = await withTransaction(pool, (client) =>
      createInboxItemWithClient(client, { inboxDatabaseId, date: "2026-11-06", time: "12:00", text: "" }),
    );
    const tick = createAlldotsTickAction(pool, () => {
      throw new Error("The fixture's tick must not compute");
    });
    await tick(
      {
        inboxDatabaseId: inbox.id,
        inboxItemTypesDatabaseId: types.id,
        processingProposalsDatabaseId: proposals.id,
      },
      { heartbeatId: randomUUID(), projectItemId: inbox.ownerProjectItemId, itemId: source.id },
    );
    const cards = await pool.query<{ id: string }>(
      `SELECT card.id FROM items card JOIN item_relations edge ON edge.item_a = card.id OR edge.item_b = card.id
        WHERE card.database_id = $1 AND card.deleted_at IS NULL AND (edge.item_a = $2 OR edge.item_b = $2)`,
      [proposals.id, source.id],
    );
    const cardId = cards.rows[0]?.id;
    if (cards.rows.length !== 1 || !cardId) throw new Error("The tick wrote no single card for the fixture's item");
    await withTransaction(pool, (client) =>
      reviseProposalWithClient(client, { processingProposalsDatabaseId: proposals.id }, cardId, {
        message: "Filed by the fixture",
        entityKind: "database",
        ...envelope,
      }),
    );
    return { sourceId: source.id, cardId };
  });
  return openInboxCardThread(pool, tenantId, { sourceId, cardId });
}

/**
 * The item thread of the Inbox item `sourceId` about its card `cardId`, with a run whose reply is running, for a card
 * that already exists (one the tick wrote, for example). Everything is written through the production stores, in
 * `tenantId`.
 */
export async function openInboxCardThread(
  pool: Pool,
  tenantId: string,
  input: { sourceId: string; cardId: string },
): Promise<InboxCardThread> {
  return runInTenant(tenantId, async () => {
    const inbox = await withTransaction(pool, (client) => getDatabaseByModuleId(client, INBOX_MODULE_ID));
    if (!inbox?.ownerProjectItemId) throw new Error("The Inbox pipeline was not seeded");
    const turn = await withTransaction(pool, (client) =>
      sendSempMessage(client, {
        subject: { inboxItemId: input.sourceId, proposalId: input.cardId },
        text: "It is something else",
        context: [],
        hasContext: false,
      }),
    );
    const run = await createAgentRun(pool, {
      projectItemId: inbox.ownerProjectItemId,
      threadId: turn.threadId,
      triggeredBy: "user",
      unit: "session",
      task: "It is something else",
    });
    await withTransaction(pool, async (client) => {
      if (!(await claimSempMessage(client, turn.threadId, turn.assistantMessageId))) {
        throw new Error("The fixture's assistant message was already claimed");
      }
      await startSempMessageTurn(client, turn.assistantMessageId, run.id, "1");
    });
    return {
      sourceId: input.sourceId,
      cardId: input.cardId,
      threadId: turn.threadId,
      runId: run.id,
      messageId: turn.assistantMessageId,
    };
  });
}
