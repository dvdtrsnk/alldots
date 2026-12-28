import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { getDatabase } from "../chokePoint/databasesStore.js";
import { getItemById } from "../chokePoint/itemsStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { listOwnSharedProjectIds } from "../projects/ownSharedProjects.js";
import { effectiveStepRelations, selectActiveSteps } from "./proposalStepGraph.js";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, ConflictError, ValidationError } from "../errors.js";
import {
  findIdempotentAnswer,
  itemCodec,
  withIdempotentTransaction,
  type IdempotentCall,
} from "../idempotency/idempotentTransaction.js";
import { PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import type { ItemRow } from "../types.js";
import { publishInboxCardChange } from "./inboxCardsRealtime.js";
import { enqueueJournalInboxRecomputeForProposal } from "./journalInboxCompute.js";
import {
  CONFIRMING_USER_WRITER,
  lockLiveProposal,
  requireDatabaseIdByModuleId,
  type ConfirmationResult,
  type ConfirmProposalCredentialInput,
} from "./proposalActions.js";
import { assertProposalTargetsOpen } from "./proposalClosedTargets.js";
import { readProposalTimezone } from "./proposalComputedUpdates.js";
import { assertRequiredFieldsHaveValues } from "./proposalEditorRules.js";
import { parseStoredProposalEnvelope, type ProposalEnvelope } from "./proposalEnvelope.js";
import { normalizeEnvelopeForWrite } from "./proposalHiddenFields.js";
import { appendHistoryEntry } from "./proposalHistory.js";
import { assertProposalVersion, incompatibleStatusError } from "./proposalPreconditions.js";
import { planSpaceConfirmation, type SpaceConfirmPlan } from "./proposalSpaceFit.js";
import {
  assertSpaceTakesPlan,
  inOwnedSpace,
  writeSpaceItems,
  type SpaceConfirmWrite,
  type SpaceDestination,
} from "./spaceConfirmItems.js";
import { readSpaceConfirmMark, SPACE_CONFIRM_PROPERTY_KEY, type SpaceConfirmMark } from "./spaceConfirmMark.js";

// Confirming a card into a space: the card is marked in the personal tenant, its items are created in the space, and
// the card gets their results, one transaction each. A run that finds the mark goes on where the run before it stopped.

/** Longer than a confirmation takes, so the job finds an attempt in `writing` only after its request died. */
const SETTLE_DELAY_MS = 60_000;

export interface SpaceConfirmAttempt extends SpaceConfirmWrite {
  proposalId: string;
}

function proposalNotForSpace(): ConflictError {
  return new ConflictError("The proposal cannot be confirmed into a space", undefined, "proposal_not_for_space");
}

interface CardForSpace {
  envelope: ProposalEnvelope;
  plan: SpaceConfirmPlan;
}

/**
 * What the card, which the caller has locked, writes into a space: every value that crosses, those its editor has no field
 * for too, without the fields its editor hides.
 */
async function cardForSpace(client: PoolClient, card: ItemRow): Promise<CardForSpace> {
  const envelope = parseStoredProposalEnvelope(card.properties.proposal, card.id);
  if (!envelope) throw new ValidationError("Proposal has no computed envelope to confirm", { field: "proposal" });
  if ("unknownKind" in envelope || envelope.entityKind !== "database") throw proposalNotForSpace();
  const target = await getDatabase(client, envelope.target);
  const plan = planSpaceConfirmation({
    kind: card.properties.kind,
    envelope: await normalizeEnvelopeForWrite(client, card, envelope, target),
    targetDatabaseKey: target?.key ?? null,
  });
  if (plan === null) throw proposalNotForSpace();
  return { envelope, plan };
}

async function attemptOf(
  client: PoolClient,
  card: ItemRow,
  { attemptId, spaceId, projectId }: SpaceConfirmMark,
  plan: SpaceConfirmPlan,
  userId: string,
): Promise<SpaceConfirmAttempt> {
  return {
    proposalId: card.id,
    attemptId,
    spaceId,
    projectId,
    plan,
    personalZone: await readProposalTimezone(client),
    userId,
  };
}

/** The attempt the card is in the middle of, `null` when it is in none. The caller has locked the card. */
export async function writingAttemptOf(
  client: PoolClient,
  card: ItemRow,
  userId: string,
): Promise<SpaceConfirmAttempt | null> {
  const mark = card.properties.status === "confirmed" ? readSpaceConfirmMark(card) : null;
  if (mark?.state !== "writing") return null;
  return attemptOf(client, card, mark, (await cardForSpace(client, card)).plan, userId);
}

async function announceCard(client: PoolClient, proposalId: string, op: "closed" | "updated"): Promise<void> {
  publishInboxCardChange(client, proposalId, op);
  await enqueueJournalInboxRecomputeForProposal(client, proposalId);
}

/** The card while it still carries the attempt, locked; `null` once it does not. */
async function lockCardOfAttempt(
  client: PoolClient,
  attempt: SpaceConfirmAttempt,
): Promise<{ card: ItemRow; state: SpaceConfirmMark["state"] } | null> {
  const card = await lockLiveProposal(
    client,
    await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
    attempt.proposalId,
  );
  const mark = readSpaceConfirmMark(card);
  if (card.properties.status !== "confirmed" || mark?.attemptId !== attempt.attemptId) return null;
  return { card, state: mark.state };
}

/** The user's refusal or the space's, not a failure of the server: the card goes back to the user. */
export function isRefusal(error: unknown): boolean {
  return error instanceof ChokePointError && error.status < 500;
}

/**
 * Returns the card of a refused attempt to the stack as it was, with a new `version`. The confirmed card when another
 * run has stored the attempt's results, `null` otherwise; a card the attempt is gone from is not written.
 */
async function putCardBack(client: PoolClient, attempt: SpaceConfirmAttempt): Promise<ItemRow | null> {
  const current = await lockCardOfAttempt(client, attempt);
  if (current === null) return null;
  if (current.state === "done") return current.card;
  await updateItemWithClient(
    client,
    {
      databaseId: current.card.databaseId,
      itemId: current.card.id,
      propertiesPatch: { status: "proposed", [SPACE_CONFIRM_PROPERTY_KEY]: null },
    },
    {
      allowedSystemKeys: ["status", SPACE_CONFIRM_PROPERTY_KEY],
      writer: CONFIRMING_USER_WRITER,
      actingUserId: attempt.userId,
    },
  );
  await announceCard(client, current.card.id, "updated");
  return null;
}

/** The attempt's results to store, or the card on which another run has stored them. */
export type WrittenAttempt = { results: ConfirmationResult[] } | { card: ItemRow };

/**
 * Creates the attempt's items in the space, or finds those an earlier run created. A refusal puts the card back and is
 * thrown again; any other failure leaves the card in `writing` for a later run.
 */
export async function writeAttempt(pool: Pool, attempt: SpaceConfirmAttempt): Promise<WrittenAttempt> {
  try {
    return {
      results: await inOwnedSpace(pool, attempt.spaceId, attempt.userId, (client) => writeSpaceItems(client, attempt)),
    };
  } catch (error) {
    if (!isRefusal(error)) throw error;
    const confirmed = await withTransaction(pool, (client) => putCardBack(client, attempt));
    if (confirmed !== null) return { card: confirmed };
    throw error;
  }
}

/** Stores the results on the card, once per attempt. `null`, with nothing written, when the attempt is gone from it. */
export async function storeAttemptResults(
  client: PoolClient,
  attempt: SpaceConfirmAttempt,
  written: WrittenAttempt,
): Promise<ItemRow | null> {
  if ("card" in written) return written.card;
  const current = await lockCardOfAttempt(client, attempt);
  if (current === null) return null;
  const { card, state } = current;
  if (state === "done") return card;
  const [primary] = written.results;
  if (!primary) throw new Error(`Attempt ${attempt.attemptId} has no result`);
  const { attemptId, spaceId, projectId } = attempt;
  const patch = {
    resultItemId: primary.itemId,
    resultLabel: primary.label,
    results: written.results,
    [SPACE_CONFIRM_PROPERTY_KEY]: { attemptId, spaceId, projectId, state: "done" } satisfies SpaceConfirmMark,
    history: appendHistoryEntry(card.properties.history, "Confirmed by user.", "user", {
      writtenRelations: [],
      removedRelations: [],
    }),
  };
  const updated = await updateItemWithClient(
    client,
    { databaseId: card.databaseId, itemId: card.id, propertiesPatch: patch },
    { allowedSystemKeys: Object.keys(patch), writer: CONFIRMING_USER_WRITER, actingUserId: attempt.userId },
  );
  await announceCard(client, card.id, "closed");
  return updated;
}

export function attemptGoneError(): ConflictError {
  return new ConflictError("Proposal was modified while it was being confirmed into a space");
}

async function finishAttempt(pool: Pool, attempt: SpaceConfirmAttempt, call: IdempotentCall): Promise<ItemRow> {
  const written = await writeAttempt(pool, attempt);
  return withIdempotentTransaction(pool, call, itemCodec, async (client) => {
    const card = await storeAttemptResults(client, attempt, written);
    if (card === null) throw attemptGoneError();
    return card;
  });
}

/** Finishes the attempt a plain confirmation found on the card; a card in none is answered when it is confirmed. */
export async function finishSpaceConfirmation(
  pool: Pool,
  input: { proposalId: string; userId: string; call: IdempotentCall },
): Promise<ItemRow> {
  const { card, attempt } = await withTransaction(pool, async (client) => {
    const locked = await lockLiveProposal(
      client,
      await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
      input.proposalId,
    );
    return { card: locked, attempt: await writingAttemptOf(client, locked, input.userId) };
  });
  if (attempt !== null) return finishAttempt(pool, attempt, input.call);
  if (card.properties.status !== "confirmed") throw attemptGoneError();
  return withIdempotentTransaction(pool, input.call, itemCodec, async () => card);
}

/**
 * The space of the shared project of the person's that the card's new records name; `null` when they name none. A card
 * that names another project beside it may not go: a confirmation into a space links every record to one project.
 */
async function sharedDestinationOf(client: PoolClient, card: ItemRow): Promise<SpaceDestination | null> {
  const shared = new Map((await listOwnSharedProjectIds(client)).map((p) => [p.projectId, p.spaceId]));
  if (shared.size === 0) return null;
  const envelope = parseStoredProposalEnvelope(card.properties.proposal, card.id);
  if (!envelope || "unknownKind" in envelope) return null;
  const relations = envelope.operations
    ? selectActiveSteps(envelope.operations)
        .filter((step) => step.op === "create")
        .map(effectiveStepRelations)
    : [envelope.relations ?? {}];
  const named = new Set(relations.flatMap((held) => [...(held.project ?? []), ...(held.projects ?? [])]));
  for (const projectId of named) {
    if (typeof projectId !== "string") continue;
    const spaceId = shared.get(projectId);
    if (spaceId === undefined) continue;
    if (named.size > 1) throw proposalNotForSpace();
    return { spaceId, projectId };
  }
  return null;
}

/** Where a confirmation without a `space` goes; `null` for any card that is not `proposed` too. */
export async function sharedDestinationOfCard(pool: Pool, proposalId: string): Promise<SpaceDestination | null> {
  return withTransaction(pool, async (client) => {
    const card = await getItemById(
      client,
      await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
      proposalId,
    );
    if (!card || card.deletedAt || card.properties.status !== "proposed") return null;
    return sharedDestinationOf(client, card);
  });
}

export interface ConfirmIntoSpaceInput {
  proposalId: string;
  destination: SpaceDestination;
  /** The destination was read off the card, not named by the request, so it has to hold when the card is locked. */
  fromCard?: boolean;
  credential?: ConfirmProposalCredentialInput;
  userId: string;
  ifVersion?: string;
  /** Identifies the request, whose stored answer is read first and whose answer is stored last. */
  call: IdempotentCall;
}

type JudgedCard =
  | { kind: "confirmed"; card: ItemRow }
  | { kind: "writing"; attempt: SpaceConfirmAttempt }
  | { kind: "open"; card: ItemRow; plan: SpaceConfirmPlan };

/** Locks the card and decides what this confirmation does with it, before anything is written. */
async function judgeCard(client: PoolClient, input: ConfirmIntoSpaceInput): Promise<JudgedCard> {
  const card = await lockLiveProposal(
    client,
    await requireDatabaseIdByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID),
    input.proposalId,
  );
  await assertProposalTargetsOpen(client, card);
  const status = card.properties.status;
  if (status === "confirmed") {
    const attempt = await writingAttemptOf(client, card, input.userId);
    return attempt === null ? { kind: "confirmed", card } : { kind: "writing", attempt };
  }
  if (status !== "proposed") {
    throw incompatibleStatusError(`Cannot confirm a proposal in status '${String(status)}'`, status);
  }
  assertProposalVersion(card, input.ifVersion);
  if (input.fromCard === true) {
    const named = await sharedDestinationOf(client, card);
    if (named?.spaceId !== input.destination.spaceId || named.projectId !== input.destination.projectId) {
      throw new ConflictError("The proposal was changed meanwhile", undefined, "version_conflict");
    }
  }
  if (input.credential !== undefined) {
    throw new ValidationError("A credential may not be supplied when confirming into a space", { field: "credential" });
  }
  const { envelope, plan } = await cardForSpace(client, card);
  await assertRequiredFieldsHaveValues(client, card, envelope);
  return { kind: "open", card, plan };
}

/** Marks the card and queues the job that settles the attempt if this run does not. */
async function startAttempt(client: PoolClient, input: ConfirmIntoSpaceInput): Promise<JudgedCard> {
  const judged = await judgeCard(client, input);
  if (judged.kind !== "open") return judged;
  const { card, plan } = judged;
  const mark: SpaceConfirmMark = { attemptId: randomUUID(), ...input.destination, state: "writing" };
  const attempt = await attemptOf(client, card, mark, plan, input.userId);
  await updateItemWithClient(
    client,
    {
      databaseId: card.databaseId,
      itemId: card.id,
      propertiesPatch: { status: "confirmed", [SPACE_CONFIRM_PROPERTY_KEY]: mark },
    },
    {
      allowedSystemKeys: ["status", SPACE_CONFIRM_PROPERTY_KEY],
      writer: CONFIRMING_USER_WRITER,
      actingUserId: input.userId,
    },
  );
  await announceCard(client, card.id, "closed");
  await enqueueJob(
    client,
    CORE_TASK_NAMES.INBOX_SPACE_CONFIRM_SETTLE,
    { proposalId: card.id },
    { jobKey: `inbox-space-confirm-settle:${card.id}`, runAt: new Date(Date.now() + SETTLE_DELAY_MS) },
  );
  return { kind: "writing", attempt };
}

/**
 * `POST /api/proposals/:id/confirm` with a `space`. A confirmed card is answered as it is and an attempt in `writing` is
 * finished, whatever destination the request names. The refusals of the card, the project, the app modules and the values
 * come before the card is marked, and the space's again when its items are created. What only the creation finds puts the
 * card back.
 */
export async function confirmProposalIntoSpace(pool: Pool, input: ConfirmIntoSpaceInput): Promise<ItemRow> {
  const { call, destination, userId } = input;
  const stored = await findIdempotentAnswer(pool, call, itemCodec);
  if (stored !== null) return stored;
  let judged = await withTransaction(pool, (client) => judgeCard(client, input));
  if (judged.kind === "open") {
    const { plan } = judged;
    await inOwnedSpace(pool, destination.spaceId, userId, (client) =>
      assertSpaceTakesPlan(client, plan, destination.projectId),
    );
    judged = await withTransaction(pool, (client) => startAttempt(client, input));
  }
  if (judged.kind === "writing") return finishAttempt(pool, judged.attempt, call);
  const { card } = judged;
  return withIdempotentTransaction(pool, call, itemCodec, async () => card);
}
