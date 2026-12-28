import type { PoolClient } from "pg";
import * as Y from "yjs";
import { messageRefKey, type SempMessageRef } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import { approvalRequestClosedSql } from "../appModules/closedApprovalRequests.js";
import { requireManagedTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { getBlock } from "../docs/blocks.js";
import { readRefDocumentStates } from "../docs/docsStore.js";
import { validateTranscriptSegmentRefs } from "../transcription/transcriptSegmentRef.js";
import { resolveMailThreadRefIds } from "../mail/mailThreadRef.js";
import { attachedItemId } from "./sempRefHistory.js";
import { validateRunAnswerRefs } from "./sempRunAnswerRef.js";

const SERIES_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The indexes of the refs that name something the tenant in scope holds. An `item`, `block` or `transcriptSegment` ref
 * to an item a disabled app module hides, and an `approvalRequest` ref to a request that names one, is left out like a
 * ref to an id that names nothing, so the answer does not tell the person that the id exists and no such ref is stored
 * while the app module is off.
 */
export async function findValidRefIndexes(client: PoolClient, refs: readonly SempMessageRef[]): Promise<Set<number>> {
  requireManagedTransaction(client);
  const valid = new Set<number>();
  // Decided first, so that nothing of a hidden item is read below. The switches are read without a lock, as the
  // listings do: a send that decided while a `PATCH /api/app-modules` was switching the app module off stores a ref
  // that every reader omits, so nothing has to wait for it.
  const hiddenItemIds = await listAppModuleHiddenItemIds(
    client,
    refs.flatMap((ref) => attachedItemId(ref) ?? []),
    { lock: "" },
  );
  const isHidden = (ref: SempMessageRef): boolean => {
    const itemId = attachedItemId(ref);
    return itemId !== null && hiddenItemIds.has(itemId.toLowerCase());
  };
  const items = refs.flatMap((ref, index) => (ref.kind === "item" && !isHidden(ref) ? [{ ...ref, index }] : []));
  if (items.length) {
    const { rows } = await client.query<{ ordinal: number }>(
      `SELECT r.ordinal::int FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS r(item_id, database_id, ordinal)
       JOIN items i ON i.id = r.item_id AND i.database_id = r.database_id`,
      [items.map((ref) => ref.itemId), items.map((ref) => ref.databaseId)],
    );
    for (const row of rows) {
      const entry = items[row.ordinal - 1];
      if (!entry) throw new Error("Invalid reference ordinal");
      valid.add(entry.index);
    }
  }
  // Unlike a plain item ref, a trashed Tasks item does not qualify as a trace.
  const traces = refs.flatMap((ref, index) => (ref.kind === "taskTrace" ? [{ ...ref, index }] : []));
  if (traces.length) {
    const { rows } = await client.query<{ ordinal: number }>(
      `SELECT r.ordinal::int FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS r(item_id, database_id, ordinal)
       JOIN items t ON t.id = r.item_id AND t.database_id = r.database_id AND t.deleted_at IS NULL
       JOIN databases d ON d.id = t.database_id AND d.tenant_id = t.tenant_id
       WHERE d.owner_module_id = 'tasks'`,
      [traces.map((ref) => ref.itemId), traces.map((ref) => ref.databaseId)],
    );
    for (const row of rows) {
      const entry = traces[row.ordinal - 1];
      if (!entry) throw new Error("Invalid reference ordinal");
      valid.add(entry.index);
    }
  }
  // Soft deletion keeps the recurrence row until purge, so the owner item's liveness is checked. `series_id` is a
  // uuid column, so a non-uuid string is never cast and names no series.
  const occurrences = refs.flatMap((ref, index) =>
    ref.kind === "taskOccurrence" && SERIES_ID_SHAPE.test(ref.seriesId) ? [{ id: ref.seriesId, index }] : [],
  );
  if (occurrences.length) {
    const { rows } = await client.query<{ ordinal: number }>(
      `SELECT r.ordinal::int FROM unnest($1::uuid[]) WITH ORDINALITY AS r(series_id, ordinal)
       JOIN task_recurrence t ON t.series_id = r.series_id
       JOIN items owner ON owner.id = t.item_id AND owner.deleted_at IS NULL`,
      [occurrences.map((entry) => entry.id)],
    );
    for (const row of rows) {
      const entry = occurrences[row.ordinal - 1];
      if (!entry) throw new Error("Invalid reference ordinal");
      valid.add(entry.index);
    }
  }
  // One statement reads the segments of every named transcript.
  const segments = refs.flatMap((ref, index) =>
    ref.kind === "transcriptSegment" && !isHidden(ref) ? [{ ref, index }] : [],
  );
  if (segments.length) {
    const accepted = await validateTranscriptSegmentRefs(
      client,
      segments.map((entry) => entry.ref),
    );
    for (const [position, entry] of segments.entries()) if (accepted[position]) valid.add(entry.index);
  }
  const blocks = refs.flatMap((ref, index) => (ref.kind === "block" && !isHidden(ref) ? [{ ...ref, index }] : []));
  if (blocks.length) {
    const states = await readRefDocumentStates(
      client,
      blocks.map((ref) => ref.itemId),
    );
    for (const state of states) {
      const doc = new Y.Doc();
      try {
        if (state.snapshot) Y.applyUpdate(doc, state.snapshot);
        for (const update of state.updates) Y.applyUpdate(doc, update);
        for (const ref of blocks) {
          if (ref.itemId.toLowerCase() === state.itemId && getBlock(doc, ref.blockId)) valid.add(ref.index);
        }
      } finally {
        doc.destroy();
      }
    }
  }
  // Directly or through a merge alias; the id is stored as given.
  const threads = refs.flatMap((ref, index) => (ref.kind === "mailThread" ? [{ id: ref.threadId, index }] : []));
  if (threads.length) {
    const current = await resolveMailThreadRefIds(
      client,
      threads.map((entry) => entry.id),
    );
    for (const [position, entry] of threads.entries())
      if (typeof current[position] === "string") valid.add(entry.index);
  }
  const attachments = refs.flatMap((ref, index) =>
    ref.kind === "mailAttachment" ? [{ id: ref.attachmentId, index }] : [],
  );
  const runs = refs.flatMap((ref, index) =>
    ref.kind === "agentRun" && ref.messageId === undefined ? [{ id: ref.agentRunId, index }] : [],
  );
  const answers = refs.flatMap((ref, index) =>
    ref.kind === "agentRun" && ref.messageId !== undefined
      ? [{ ref: { agentRunId: ref.agentRunId, messageId: ref.messageId }, index }]
      : [],
  );
  const approvals = refs.flatMap((ref, index) =>
    ref.kind === "approvalRequest" ? [{ id: ref.approvalRequestId, index }] : [],
  );
  for (const [table, entries] of [
    ["mail_attachments", attachments],
    ["agent_runs", runs],
  ] as const) {
    if (!entries.length) continue;
    // The interpolated table is selected exclusively from the closed literal list above.
    const { rows } = await client.query<{ ordinal: number }>(
      `SELECT r.ordinal::int FROM unnest($1::uuid[]) WITH ORDINALITY AS r(id, ordinal) JOIN ${table} t ON t.id = r.id`,
      [entries.map((entry) => entry.id)],
    );
    for (const row of rows) {
      const entry = entries[row.ordinal - 1];
      if (!entry) throw new Error("Invalid reference ordinal");
      valid.add(entry.index);
    }
  }
  // A request that names what a disabled app module hides is refused like an id that names nothing.
  if (approvals.length) {
    const { rows } = await client.query<{ ordinal: number }>(
      `SELECT r.ordinal::int FROM unnest($1::uuid[]) WITH ORDINALITY AS r(id, ordinal)
       JOIN approval_requests t ON t.id = r.id AND NOT ${approvalRequestClosedSql("t")}`,
      [approvals.map((entry) => entry.id)],
    );
    for (const row of rows) {
      const entry = approvals[row.ordinal - 1];
      if (!entry) throw new Error("Invalid reference ordinal");
      valid.add(entry.index);
    }
  }
  const accepted = await validateRunAnswerRefs(
    client,
    answers.map((entry) => entry.ref),
  );
  for (const [position, entry] of answers.entries()) if (accepted[position]) valid.add(entry.index);
  // A sleep night is virtual: its date is validated by the ref schema and no row has to exist for it.
  for (const [index, ref] of refs.entries()) if (ref.kind === "sleepNight") valid.add(index);
  return valid;
}

/**
 * Validates references against the tenant state observed by the send transaction, and takes those whose key is in
 * `sharedKeys`, which a shared project of the person holds.
 */
export async function validateSempMessageRefs(
  client: PoolClient,
  refs: readonly SempMessageRef[],
  sharedKeys: ReadonlySet<string> = new Set(),
): Promise<SempMessageRef[]> {
  const valid = await findValidRefIndexes(client, refs);
  const seen = new Set<string>();
  return refs.filter((ref, index) => {
    const key = messageRefKey(ref);
    if (!valid.has(index) && !sharedKeys.has(key))
      throw new ValidationError("Invalid reference", { field: `context[${index}]` });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
