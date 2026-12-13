import type { PoolClient } from "pg";
import { listClosedAppModuleDatabaseIds } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { requireSingleRow } from "../db/pool.js";
import { countPendingApprovalRequests, type ApprovalRequestSourceKind } from "../mcp/approvalRequestsStore.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { listClosedProposalIds, type StoredProposal } from "./proposalClosedTargets.js";

export const APPROVAL_CARD_SOURCE_KINDS: readonly ApprovalRequestSourceKind[] = ["tick", "mcp"];

export const OPEN_CARD_STATUSES = ["proposed", "computing", "computeFailed", "needsClarification", "invalid"] as const;
export type OpenCardStatus = (typeof OPEN_CARD_STATUSES)[number];

/** Listed but not counted in `total`: they have no proposal to decide yet. */
const UNCOUNTED_STATUSES: readonly OpenCardStatus[] = ["computing", "computeFailed"];
const COUNTED_STATUSES: readonly OpenCardStatus[] = OPEN_CARD_STATUSES.filter(
  (status) => !UNCOUNTED_STATUSES.includes(status),
);

export const CARD_KINDS = ["inbox", "transcript"] as const;

/** The open cards, before the ones that target a closed database are left out. The arguments are SQL placeholders. */
function openProposalCardsPredicate(database: string, kinds: string, statuses: string): string {
  return `p.database_id = ${database}::uuid AND p.deleted_at IS NULL
        AND p.properties ->> 'kind' = ANY(${kinds}::text[])
        AND p.properties ->> 'status' = ANY(${statuses}::text[])`;
}

/**
 * Shared by the list and the count so the filter cannot drift between them: the open cards except `hidden`, the ids
 * of those that target a closed database (`listHiddenProposalCardIds`). The arguments are SQL placeholders.
 */
export function visibleProposalCardsPredicate(
  database: string,
  kinds: string,
  statuses: string,
  hidden: string,
): string {
  return `${openProposalCardsPredicate(database, kinds, statuses)}
        AND p.id <> ALL(${hidden}::uuid[])`;
}

/**
 * The open cards whose stored envelope writes to a database of a disabled app module, and the recording and transcript
 * cards while `transcripts` is off. Such a card is neither listed nor counted, and nothing of it is changed: it is
 * listed and counted again once the app module is switched on. Reads the switches without a lock, and no envelope while
 * no database is closed.
 */
export async function listHiddenProposalCardIds(client: PoolClient, proposalsDatabaseId: string): Promise<string[]> {
  const closed = await listClosedAppModuleDatabaseIds(client, { lock: "" });
  if (closed.size === 0) return [];
  const { rows } = await client.query<StoredProposal>(
    `SELECT p.id, p.properties -> 'kind' AS kind, p.properties -> 'proposal' AS proposal FROM items p
      WHERE ${openProposalCardsPredicate("$1", "$2", "$3")}`,
    [proposalsDatabaseId, [...CARD_KINDS], [...OPEN_CARD_STATUSES]],
  );
  return [...(await listClosedProposalIds(client, rows, closed))];
}

export interface CountOpenInboxCardsInput {
  ownerUserId: string;
  /** Source kinds of the pending approvals counted with the cards; defaults to the approvals the Inbox lists. */
  approvalSourceKinds?: readonly ApprovalRequestSourceKind[];
}

export function countApprovals(client: PoolClient, input: CountOpenInboxCardsInput): Promise<number> {
  return countPendingApprovalRequests(client, {
    ownerUserId: input.ownerUserId,
    sourceKinds: input.approvalSourceKinds ?? APPROVAL_CARD_SOURCE_KINDS,
  });
}

/** The pending approvals plus the counted open proposal cards that are not in `hiddenCardIds`. */
export async function countOpenCards(
  client: PoolClient,
  input: CountOpenInboxCardsInput,
  proposalsDatabaseId: string,
  hiddenCardIds: readonly string[],
): Promise<number> {
  const approvals = await countApprovals(client, input);
  const { rows } = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM items p WHERE ${visibleProposalCardsPredicate("$1", "$2", "$3", "$4")}`,
    [proposalsDatabaseId, [...CARD_KINDS], [...COUNTED_STATUSES], hiddenCardIds],
  );
  return approvals + requireSingleRow(rows, "open Inbox proposal cards count").count;
}

/**
 * The single definition of the open Inbox count: pending approvals of `ownerUserId` (tick and MCP unless
 * `approvalSourceKinds` says otherwise) plus open `inbox` and `transcript` cards, excluding `computing` and
 * `computeFailed` and the cards that target a database of a disabled app module. The caller owns the tenant
 * transaction.
 */
export async function countOpenInboxCards(client: PoolClient, input: CountOpenInboxCardsInput): Promise<number> {
  const proposalsDatabase = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
  const inboxDatabase = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
  if (!proposalsDatabase || !inboxDatabase) return countApprovals(client, input);
  return countOpenCards(
    client,
    input,
    proposalsDatabase.id,
    await listHiddenProposalCardIds(client, proposalsDatabase.id),
  );
}
