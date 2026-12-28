// The only writer of `project_transfers`, the record of a project's move between its owner's personal tenant and the
// project's own space. The table is global, so its rows are read and written in any scope; they hold ids, states and
// codes only.
import type { Pool, PoolClient } from "pg";
import { requireAffectedRows, requireSingleRow } from "../db/pool.js";
import { enqueueProjectTransfer } from "./transferQueue.js";

/** `item` moves a single item of the person into the space; the other two move a whole project. */
export type TransferDirection = "share" | "return" | "item";
export type TransferState = "preparing" | "settling" | "done" | "failed" | "cancelled";
/** The states a transfer ends in; it is never changed after one of them. */
export type FinishedTransferState = "done" | "failed" | "cancelled";

/** Why a transfer ended before its last step; the only thing stored about a failure. */
export type TransferErrorCode =
  /** Ten runs failed or died. */
  | "attempts_exhausted"
  /** Nothing advanced for half an hour. */
  | "no_progress"
  /** No move is registered for the direction. */
  | "move_missing"
  /** The project is in the trash or gone. */
  | "project_unavailable"
  /** The project has content of a kind that cannot be moved yet. */
  | "project_not_shareable"
  /** The owner's account is no longer active. */
  | "owner_inactive"
  /** The space the project should move into is no longer `provisioning`. */
  | "space_closed"
  /** An Event waits for a calendar account that only a new sign-in of the owner lets reach. */
  | "calendar_sign_in_required"
  /** The disk has no room for a copy of the project's files. */
  | "storage_full";

/** The code of a transfer that an Event in the way ends. */
export function blockedCode(blocked: { reason: "eventsNotSaved" | "calendarSignIn" }): TransferErrorCode {
  return blocked.reason === "calendarSignIn" ? "calendar_sign_in_required" : "project_not_shareable";
}

/** Ends the transfer as `failed` with `code` instead of trying again. */
export class TransferFailedError extends Error {
  constructor(
    readonly code: TransferErrorCode,
    options?: ErrorOptions,
  ) {
    super(`The transfer cannot go on: ${code}`, options);
    this.name = "TransferFailedError";
  }
}

/** So many failed runs end a transfer that has not moved, and raise an operator alert for one that has. */
export const MAX_TRANSFER_ATTEMPTS = 10;

const DIRECTIONS: readonly TransferDirection[] = ["share", "return", "item"];
const STATES: readonly TransferState[] = ["preparing", "settling", "done", "failed", "cancelled"];

export interface ProjectTransfer {
  id: string;
  ownerUserId: string;
  personalTenantId: string;
  spaceTenantId: string;
  /** The project that moves; of an `item` transfer the item that was named. */
  projectItemId: string;
  direction: TransferDirection;
  /** Set for an `item` transfer alone: the tenant the item leaves and the one it comes to. */
  sourceTenantId: string | null;
  targetTenantId: string | null;
  /** The project an `item` transfer puts the item into. */
  targetProjectId: string | null;
  /** A `return` that ends with the project in the owner's trash. */
  trashAfter: boolean;
  state: TransferState;
  /** The run that works on the transfer, until `leaseUntil`. */
  leaseId: string | null;
  /** The end of the lease; without a `leaseId`, the end of a pause. */
  leaseUntil: Date | null;
  /** The runs that failed or died. */
  attempts: number;
  progressAt: Date;
  /** A `TransferErrorCode` of a `failed` or `cancelled` transfer. */
  errorCode: string | null;
  bytesTotal: number;
  bytesDone: number;
  createdAt: Date;
  finishedAt: Date | null;
  /** The switch of the owner that a share still has to set; `null` once set. */
  calendarWriteThrough: boolean | null;
  /** The members a return removed. */
  removedMemberIds: readonly string[];
}

interface TransferDbRow {
  id: string;
  owner_user_id: string;
  personal_tenant_id: string;
  space_tenant_id: string;
  project_item_id: string;
  direction: unknown;
  trash_after: boolean;
  state: unknown;
  lease_id: string | null;
  lease_until: Date | null;
  attempts: number;
  progress_at: Date;
  error_code: string | null;
  bytes_total: string;
  bytes_done: string;
  created_at: Date;
  finished_at: Date | null;
  calendar_write_through: boolean | null;
  removed_member_ids: string[];
  source_tenant_id: string | null;
  target_tenant_id: string | null;
  target_project_id: string | null;
}

const COLUMNS = `id, owner_user_id, personal_tenant_id, space_tenant_id, project_item_id, direction, trash_after, state,
  lease_id, lease_until, attempts, progress_at, error_code, bytes_total, bytes_done, created_at, finished_at,
  calendar_write_through, removed_member_ids, source_tenant_id, target_tenant_id, target_project_id`;

function isDirection(value: unknown): value is TransferDirection {
  return typeof value === "string" && (DIRECTIONS as readonly string[]).includes(value);
}

function isState(value: unknown): value is TransferState {
  return typeof value === "string" && (STATES as readonly string[]).includes(value);
}

function toTransfer(row: TransferDbRow): ProjectTransfer {
  if (!isDirection(row.direction)) throw new Error("Unknown value in column project_transfers.direction");
  if (!isState(row.state)) throw new Error("Unknown value in column project_transfers.state");
  return {
    id: row.id,
    ownerUserId: row.owner_user_id,
    personalTenantId: row.personal_tenant_id,
    spaceTenantId: row.space_tenant_id,
    projectItemId: row.project_item_id,
    direction: row.direction,
    trashAfter: row.trash_after,
    state: row.state,
    leaseId: row.lease_id,
    leaseUntil: row.lease_until,
    attempts: row.attempts,
    progressAt: row.progress_at,
    errorCode: row.error_code,
    bytesTotal: Number(row.bytes_total),
    bytesDone: Number(row.bytes_done),
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    calendarWriteThrough: row.calendar_write_through,
    removedMemberIds: row.removed_member_ids,
    sourceTenantId: row.source_tenant_id,
    targetTenantId: row.target_tenant_id,
    targetProjectId: row.target_project_id,
  };
}

/** Writes a `preparing` share; a project and a space each have at most one `preparing` transfer. */
export async function insertShareTransfer(
  client: PoolClient,
  input: {
    ownerUserId: string;
    personalTenantId: string;
    spaceTenantId: string;
    projectItemId: string;
    calendarWriteThrough: boolean;
  },
): Promise<ProjectTransfer> {
  const { rows } = await client.query<TransferDbRow>(
    `INSERT INTO project_transfers
       (owner_user_id, personal_tenant_id, space_tenant_id, project_item_id, direction, calendar_write_through)
     VALUES ($1, $2, $3, $4, 'share', $5)
     RETURNING ${COLUMNS}`,
    [input.ownerUserId, input.personalTenantId, input.spaceTenantId, input.projectItemId, input.calendarWriteThrough],
  );
  return toTransfer(requireSingleRow(rows, "project_transfers insert"));
}

/** Writes a `preparing` return; a project and a space each have at most one `preparing` transfer. */
export async function insertReturnTransfer(
  client: PoolClient,
  input: {
    ownerUserId: string;
    personalTenantId: string;
    spaceTenantId: string;
    projectItemId: string;
    trashAfter: boolean;
  },
): Promise<ProjectTransfer> {
  const { rows } = await client.query<TransferDbRow>(
    `INSERT INTO project_transfers
       (owner_user_id, personal_tenant_id, space_tenant_id, project_item_id, direction, trash_after)
     VALUES ($1, $2, $3, $4, 'return', $5)
     RETURNING ${COLUMNS}`,
    [input.ownerUserId, input.personalTenantId, input.spaceTenantId, input.projectItemId, input.trashAfter],
  );
  return toTransfer(requireSingleRow(rows, "project_transfers insert"));
}

/**
 * Writes a `preparing` transfer of one item between the person's personal tenant and the space, out of the space with
 * `leaving`; an item has at most one at a time.
 */
export async function insertItemTransfer(
  client: PoolClient,
  input: {
    userId: string;
    personalTenantId: string;
    spaceTenantId: string;
    /** The space the item leaves; `null` for an item of the personal tenant. It is `spaceTenantId` on the way out. */
    sourceSpaceId: string | null;
    itemId: string;
    targetProjectId: string | null;
  },
): Promise<ProjectTransfer> {
  const source = input.sourceSpaceId ?? input.personalTenantId;
  const target = input.sourceSpaceId === input.spaceTenantId ? input.personalTenantId : input.spaceTenantId;
  const { rows } = await client.query<TransferDbRow>(
    `INSERT INTO project_transfers
       (owner_user_id, personal_tenant_id, space_tenant_id, project_item_id, direction, source_tenant_id,
        target_tenant_id, target_project_id)
     VALUES ($1, $2, $3, $4, 'item', $5, $6, $7)
     RETURNING ${COLUMNS}`,
    [input.userId, input.personalTenantId, input.spaceTenantId, input.itemId, source, target, input.targetProjectId],
  );
  return toTransfer(requireSingleRow(rows, "project_transfers insert"));
}

/** The return of the owner's project that has not finished yet, if there is one. */
export async function findUnfinishedReturn(
  client: Pool | PoolClient,
  ownerUserId: string,
  projectId: string,
): Promise<ProjectTransfer | null> {
  const { rows } = await client.query<TransferDbRow>(
    `SELECT ${COLUMNS} FROM project_transfers
      WHERE owner_user_id = $1 AND project_item_id = $2 AND direction = 'return' AND finished_at IS NULL
      ORDER BY created_at DESC, id LIMIT 1`,
    [ownerUserId, projectId],
  );
  return rows[0] ? toTransfer(rows[0]) : null;
}

/** Whether the user is the one whose share made the space. */
export async function hasSharedSpace(client: PoolClient, userId: string, spaceTenantId: string): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM project_transfers
       WHERE owner_user_id = $1 AND space_tenant_id = $2 AND direction = 'share') AS found`,
    [userId, spaceTenantId],
  );
  return requireSingleRow(rows, "share of a space check").found;
}

/** Whether a share or return of the space, in the given states, is under way. */
export async function hasUnfinishedTransfer(
  client: Pool | PoolClient,
  spaceTenantId: string,
  options: { returnInPreparationOnly: boolean },
): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM project_transfers
       WHERE space_tenant_id = $1 AND finished_at IS NULL AND direction <> 'item'
         AND (NOT $2::boolean OR (direction = 'return' AND state = 'preparing'))) AS found`,
    [spaceTenantId, options.returnInPreparationOnly],
  );
  return requireSingleRow(rows, "unfinished transfer check").found;
}

/** The transfer that moved the project out of the space last, finished or not; `null` for any other space. */
export async function findReturnOfSpace(
  client: Pool | PoolClient,
  spaceTenantId: string,
): Promise<ProjectTransfer | null> {
  const { rows } = await client.query<TransferDbRow>(
    `SELECT ${COLUMNS} FROM project_transfers
      WHERE space_tenant_id = $1 AND direction = 'return' AND state IN ('settling', 'done')
      ORDER BY created_at DESC, id LIMIT 1`,
    [spaceTenantId],
  );
  return rows[0] ? toTransfer(rows[0]) : null;
}

/** Ids of the unfinished transfers of an owner, locked to the end of the transaction. */
export async function lockUnfinishedTransferIds(client: PoolClient, ownerUserId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM project_transfers
      WHERE owner_user_id = $1 AND finished_at IS NULL
      ORDER BY id FOR UPDATE`,
    [ownerUserId],
  );
  return rows.map((row) => row.id);
}

/** Ids of the unfinished item transfers of anybody into the spaces, locked to the end of the transaction. */
export async function lockItemTransferIdsInto(
  client: PoolClient,
  spaceTenantIds: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM project_transfers
      WHERE direction = 'item' AND finished_at IS NULL
        AND (source_tenant_id = ANY($1::uuid[]) OR target_tenant_id = ANY($1::uuid[]))
      ORDER BY id FOR UPDATE`,
    [spaceTenantIds],
  );
  return rows.map((row) => row.id);
}

/**
 * Ends transfers the caller holds locked, for an account or a space that is being deleted. Each `item` transfer among
 * them gets one more run of its job, which tells the person.
 */
export async function cancelTransfers(client: PoolClient, transferIds: readonly string[]): Promise<void> {
  const { rows, rowCount } = await client.query<{ id: string; direction: string }>(
    `UPDATE project_transfers
        SET state = 'cancelled', error_code = 'space_closed', lease_id = NULL, lease_until = NULL, finished_at = now()
      WHERE id = ANY($1::uuid[]) AND finished_at IS NULL
      RETURNING id, direction`,
    [transferIds],
  );
  if (rowCount === 0) return;
  for (const { id, direction } of rows) {
    if (direction === "item") await enqueueProjectTransfer(client, id);
  }
}

/** Records, by kind, how much of a returned project could not be restored; counts add up. */
export async function recordUnrestored(
  client: PoolClient,
  transferId: string,
  counts: Readonly<Record<string, number>>,
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfers t
          SET unrestored_counts = (
                SELECT coalesce(jsonb_object_agg(key, total), '{}')
                  FROM (SELECT key, sum(value::numeric) AS total
                          FROM (SELECT * FROM jsonb_each_text(t.unrestored_counts)
                                UNION ALL
                                SELECT * FROM jsonb_each_text($2::jsonb)) entries
                         GROUP BY key) totals)
        WHERE t.id = $1`,
      [transferId, JSON.stringify(counts)],
    ),
    "project_transfers unrestored counts",
  );
}

/** The `preparing` transfers of the named projects, in no particular order. */
export async function listPreparingTransfers(
  client: PoolClient,
  projectIds: readonly string[],
): Promise<ProjectTransfer[]> {
  const { rows } = await client.query<TransferDbRow>(
    `SELECT ${COLUMNS} FROM project_transfers WHERE state = 'preparing' AND project_item_id = ANY($1::uuid[])`,
    [projectIds],
  );
  return rows.map(toTransfer);
}

/** A locked transfer, and how it stands against the database's clock. */
export interface LockedTransfer {
  transfer: ProjectTransfer;
  /** The lease or the pause has not run out. */
  waiting: boolean;
  /** The last progress is at least the asked number of minutes old. */
  stalled: boolean;
}

/** Locks the transfer to the end of the transaction, before the row of its space's tenant; `null` when it is gone. */
export async function lockTransfer(
  client: PoolClient,
  transferId: string,
  stalledAfterMinutes: number,
): Promise<LockedTransfer | null> {
  const { rows } = await client.query<TransferDbRow & { waiting: boolean; stalled: boolean }>(
    `SELECT ${COLUMNS}, coalesce(lease_until > now(), false) AS waiting,
            progress_at <= now() - make_interval(mins => $2) AS stalled
       FROM project_transfers WHERE id = $1 FOR UPDATE`,
    [transferId, stalledAfterMinutes],
  );
  const row = rows[0];
  return row ? { transfer: toTransfer(row), waiting: row.waiting, stalled: row.stalled } : null;
}

/** Gives the lease of a transfer the caller holds locked to `leaseId`. The first run starts the clock of its progress. */
export async function takeLease(
  client: PoolClient,
  transferId: string,
  lease: { leaseId: string; minutes: number; attempts: number },
): Promise<ProjectTransfer> {
  const result = await client.query<TransferDbRow>(
    `UPDATE project_transfers
        SET lease_id = $2, lease_until = now() + make_interval(mins => $3), attempts = $4,
            progress_at = CASE WHEN lease_until IS NULL THEN now() ELSE progress_at END
      WHERE id = $1 AND finished_at IS NULL
      RETURNING ${COLUMNS}`,
    [transferId, lease.leaseId, lease.minutes, lease.attempts],
  );
  requireAffectedRows(result, "project_transfers lease");
  return toTransfer(requireSingleRow(result.rows, "project_transfers lease"));
}

/**
 * Renews a lease that is still `leaseId`'s and has not run out, and locks the row to the end of the transaction; `null`
 * when it was lost. `progress` also records that the work advanced.
 */
export async function renewLease(
  client: PoolClient,
  transferId: string,
  lease: { leaseId: string; minutes: number; progress: boolean },
): Promise<ProjectTransfer | null> {
  const result = await client.query<TransferDbRow>(
    `UPDATE project_transfers
        SET lease_until = now() + make_interval(mins => $3),
            progress_at = CASE WHEN $4::boolean THEN now() ELSE progress_at END
      WHERE id = $1 AND lease_id = $2 AND lease_until > now() AND finished_at IS NULL
      RETURNING ${COLUMNS}`,
    [transferId, lease.leaseId, lease.minutes, lease.progress],
  );
  if (result.rowCount === 0) return null;
  return toTransfer(requireSingleRow(result.rows, "project_transfers lease renewal"));
}

/** How many bytes of files the transfer has to copy and has copied; the caller holds the transfer locked. */
export async function recordBytes(
  client: PoolClient,
  transferId: string,
  bytes: { total: number; done: number },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      "UPDATE project_transfers SET bytes_total = $2, bytes_done = $3 WHERE id = $1 AND finished_at IS NULL",
      [transferId, bytes.total, bytes.done],
    ),
    "project_transfers bytes",
  );
}

/** A transfer as it is stored, without a lock; `null` when it is gone. */
export async function getTransfer(client: Pool | PoolClient, transferId: string): Promise<ProjectTransfer | null> {
  const { rows } = await client.query<TransferDbRow>(`SELECT ${COLUMNS} FROM project_transfers WHERE id = $1`, [
    transferId,
  ]);
  return rows[0] ? toTransfer(rows[0]) : null;
}

/** Ends the run of a transfer the caller holds locked and lets the next one start after `seconds`; returns when. */
export async function pauseTransfer(
  client: PoolClient,
  transferId: string,
  pause: { seconds: number; attempts: number; progress: boolean },
): Promise<Date> {
  const result = await client.query<{ lease_until: Date }>(
    `UPDATE project_transfers
        SET lease_id = NULL, lease_until = now() + make_interval(secs => $2), attempts = $3,
            progress_at = CASE WHEN $4::boolean THEN now() ELSE progress_at END
      WHERE id = $1 AND finished_at IS NULL
      RETURNING lease_until`,
    [transferId, pause.seconds, pause.attempts, pause.progress],
  );
  requireAffectedRows(result, "project_transfers pause");
  return requireSingleRow(result.rows, "project_transfers pause").lease_until;
}

/**
 * Records in the transaction of the move that the project of a locked `preparing` transfer has moved; what is left to do
 * has attempts of its own. Returns the end of the run's lease.
 */
export async function settleTransfer(client: PoolClient, transferId: string): Promise<Date> {
  const result = await client.query<{ lease_until: Date | null }>(
    `UPDATE project_transfers SET state = 'settling', attempts = 0, progress_at = now()
      WHERE id = $1 AND state = 'preparing'
      RETURNING lease_until`,
    [transferId],
  );
  requireAffectedRows(result, "project_transfers settling");
  const leaseUntil = requireSingleRow(result.rows, "project_transfers settling").lease_until;
  if (!leaseUntil) throw new Error("A transfer moved without a lease");
  return leaseUntil;
}

/** Since when a transfer that has moved and failed `MAX_TRANSFER_ATTEMPTS` times has not advanced; `null` without one. */
export async function readUnsettledSince(client: PoolClient): Promise<Date | null> {
  const { rows } = await client.query<{ since: Date | null }>(
    "SELECT min(progress_at) AS since FROM project_transfers WHERE state = 'settling' AND attempts >= $1",
    [MAX_TRANSFER_ATTEMPTS],
  );
  return requireSingleRow(rows, "unsettled project_transfers").since;
}

/** Ends a transfer the caller holds locked; `errorCode` is `null` for `done` alone. */
export async function finishTransfer(
  client: PoolClient,
  transferId: string,
  end: { state: FinishedTransferState; errorCode: TransferErrorCode | null; attempts: number },
): Promise<void> {
  requireAffectedRows(
    await client.query(
      `UPDATE project_transfers
          SET state = $2, error_code = $3, attempts = $4, lease_id = NULL, lease_until = NULL, finished_at = now()
        WHERE id = $1 AND finished_at IS NULL`,
      [transferId, end.state, end.errorCode, end.attempts],
    ),
    "project_transfers finish",
  );
}

/** The unfinished transfers without a live lease or a running pause, oldest first. */
export async function listDueTransferIds(client: Pool | PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM project_transfers
      WHERE finished_at IS NULL AND (lease_until IS NULL OR lease_until <= now())
      ORDER BY created_at, id`,
  );
  return rows.map((row) => row.id);
}

/**
 * Whether the tenant in scope is the space of a project: a transfer names it, or its profile names the project. The
 * profile alone is not enough, since a space has none until its share completed it.
 */
export async function isProjectSpace(client: Pool | PoolClient, tenantId: string): Promise<boolean> {
  const { rows } = await client.query<{ project_space: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM project_transfers WHERE space_tenant_id = $1 AND direction <> 'item')
         OR EXISTS (SELECT 1 FROM space_profiles WHERE tenant_id = $1 AND project_item_id IS NOT NULL) AS project_space`,
    [tenantId],
  );
  return requireSingleRow(rows, "project space check").project_space;
}

/** Deletes every transfer of an owner whose account is purged; returns how many there were. */
export async function deleteOwnerTransfers(client: PoolClient, ownerUserId: string): Promise<number> {
  const { rowCount } = await client.query("DELETE FROM project_transfers WHERE owner_user_id = $1", [ownerUserId]);
  return rowCount ?? 0;
}

/** Takes the switch a share still has to set off a transfer the caller holds locked; `null` once it was taken. */
export async function takeCalendarWriteThrough(client: PoolClient, transferId: string): Promise<boolean | null> {
  const { rows } = await client.query<{ calendar_write_through: boolean }>(
    `WITH held AS (SELECT id, calendar_write_through FROM project_transfers
                    WHERE id = $1 AND calendar_write_through IS NOT NULL FOR UPDATE)
     UPDATE project_transfers t SET calendar_write_through = NULL FROM held WHERE t.id = held.id
     RETURNING held.calendar_write_through`,
    [transferId],
  );
  return rows[0]?.calendar_write_through ?? null;
}

/** Keeps the members a return removed, in the transaction of its move. */
export async function recordRemovedMembers(
  client: PoolClient,
  transferId: string,
  userIds: readonly string[],
): Promise<void> {
  requireAffectedRows(
    await client.query("UPDATE project_transfers SET removed_member_ids = $2 WHERE id = $1", [transferId, userIds]),
    "project_transfers removed members",
  );
}

/**
 * The newest transfer of the project by its owner, or of the space it moved into or back from; `null` without one.
 * `created_at` orders them, and a space or a project has at most one `preparing` at a time.
 */
export async function findLastTransfer(
  client: Pool | PoolClient,
  by: { ownerUserId: string; projectId: string } | { spaceTenantId: string },
): Promise<ProjectTransfer | null> {
  const [where, params] =
    "spaceTenantId" in by
      ? ["space_tenant_id = $1", [by.spaceTenantId]]
      : ["owner_user_id = $1 AND project_item_id = $2", [by.ownerUserId, by.projectId]];
  const { rows } = await client.query<TransferDbRow>(
    `SELECT ${COLUMNS} FROM project_transfers WHERE ${where} AND direction <> 'item' ORDER BY created_at DESC, id LIMIT 1`,
    params,
  );
  return rows[0] ? toTransfer(rows[0]) : null;
}

/** A single item on its way out of a space; its source is the space. */
export const isWayOut = (transfer: {
  direction: TransferDirection;
  sourceTenantId: string | null;
  spaceTenantId: string;
}): boolean => transfer.direction === "item" && transfer.sourceTenantId === transfer.spaceTenantId;

/** A single item on its way from one space into another; `spaceTenantId` is the one it goes to. */
export const isBetweenSpaces = (transfer: {
  direction: TransferDirection;
  sourceTenantId: string | null;
  targetTenantId: string | null;
  personalTenantId: string;
}): boolean =>
  transfer.direction === "item" &&
  transfer.sourceTenantId !== transfer.personalTenantId &&
  transfer.targetTenantId !== transfer.personalTenantId;
