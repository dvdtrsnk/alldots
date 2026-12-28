// The one transaction that works in more than one tenant: it moves rows between the personal tenant of a transfer's
// person and the space of the transfer, or from one space of theirs into another with their own tenant keeping the books
// between the two. See docs/architecture/tenancy-and-security.md#tenant-kinds-and-memberships.
import type { Pool, PoolClient } from "pg";
import { currentTenantScope } from "@alldots/shared";
import { insideManagedTransaction, runTenantHalf, withTransaction } from "../db/pool.js";
import {
  lockAllSpaceMemberships,
  lockSpaceForMembershipChange,
  lockSpaceOwnership,
} from "../tenancy/membershipsStore.js";
import { lockSharing } from "./sharedHealthRecords/follow.js";
import { getTenantStatus, lockUserTenantBinding, type TenantStatus } from "../tenancy/tenantsStore.js";
import {
  hasUnfinishedTransfer,
  isBetweenSpaces,
  isWayOut,
  lockTransfer,
  TransferFailedError,
  type ProjectTransfer,
  type TransferDirection,
} from "./transferStore.js";

/** How long a statement of the move waits for a lock before the whole move rolls back. */
const LOCK_TIMEOUT = "5s";

/** What the space of a transfer must be before the project moves. */
const SPACE_STATUS: Readonly<Record<TransferDirection, TenantStatus>> = {
  share: "provisioning",
  return: "active",
  item: "active",
};

/** What a half works with: `client` sees the rows of its own tenant only. */
export interface TransferHalf {
  readonly client: PoolClient;
  readonly transfer: ProjectTransfer;
}

export interface TransferHalves<Moved, Result> {
  /** In the scope of the tenant the project leaves. */
  readHalf(half: TransferHalf): Promise<Moved>;
  /**
   * In the scope of the personal tenant, between the two, for an item that goes from one space into another. It writes
   * what that tenant keeps about the item and returns what `writeHalf` gets.
   */
  bookHalf?(half: TransferHalf, moved: Moved): Promise<Moved>;
  /** In the scope of the tenant the project comes to, with what the half before it returned. */
  writeHalf(half: TransferHalf, moved: Moved): Promise<Result>;
}

/**
 * Runs both halves of a transfer that is `preparing`, or of a return that has moved, in one transaction, or neither. The tenants come from the
 * transfer's row alone, which stays locked to the end. Each half is a managed transaction of its own tenant: a job, a
 * search document, pre-commit work or a callback registered in it belongs to that tenant, and everything the first
 * half left for the end of its transaction has run before `app.tenant_id` changes. It changes once.
 *
 * `null` when the owner's account is not active: nothing has moved and the transfer is still `preparing`.
 *
 * Only for a caller in a system scope and outside every transaction. A lock that is not given in time, a deadlock and
 * every error of a half roll the whole move back.
 */
export async function moveBetweenOwnTenants<Moved, Result>(
  pool: Pool,
  transferId: string,
  halves: TransferHalves<Moved, Result>,
): Promise<{ result: Result } | null> {
  if (currentTenantScope()?.kind !== "system") {
    throw new Error("A move between two tenants starts in a system scope");
  }
  if (insideManagedTransaction()) throw new Error("A move between two tenants opens its own transaction");
  return withTransaction(pool, async (client) => {
    await client.query("SELECT set_config('lock_timeout', $1, true)", [LOCK_TIMEOUT]);
    const transfer = await lockMovableTransfer(client, transferId);
    if (!transfer) return null;
    const [source, target] = tenantsOf(transfer);
    const between = isBetweenSpaces(transfer);
    if (between !== "bookHalf" in halves) throw new Error("A move books in between two spaces, and there alone");
    const half: TransferHalf = { client, transfer };
    await enterTenant(client, source);
    let moved = await runTenantHalf(client, source, () => halves.readHalf(half));
    if (between) {
      await enterTenant(client, transfer.personalTenantId);
      const read = moved;
      moved = await runTenantHalf(client, transfer.personalTenantId, async () => halves.bookHalf?.(half, read) ?? read);
    }
    await enterTenant(client, target);
    const result = await runTenantHalf(client, target, () => halves.writeHalf(half, moved));
    // Brings an error of a deferred key forward: one at `COMMIT` would read as a commit of unknown outcome.
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    return { result };
  });
}

/** The tenant the rows leave and the one they come to. */
export function tenantsOf(transfer: ProjectTransfer): readonly [string, string] {
  if (transfer.direction === "share") return [transfer.personalTenantId, transfer.spaceTenantId];
  if (transfer.direction === "return") return [transfer.spaceTenantId, transfer.personalTenantId];
  const { sourceTenantId, targetTenantId, personalTenantId, spaceTenantId } = transfer;
  const into = sourceTenantId === personalTenantId && targetTenantId === spaceTenantId;
  const out = sourceTenantId === spaceTenantId && targetTenantId === personalTenantId;
  if (into) return [personalTenantId, spaceTenantId];
  if (out) return [spaceTenantId, personalTenantId];
  if (isBetweenSpaces(transfer) && sourceTenantId !== null && targetTenantId === spaceTenantId) {
    return [sourceTenantId, targetTenantId];
  }
  throw new Error("An item moves between its person's personal tenant and spaces of theirs alone");
}

async function enterTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
}

/**
 * Locks the transfer, its owner's account and the space's membership, and refuses a transfer whose tenants are not as it
 * needs; `null` for an account that is not active. A return locks the space's tenant row and every membership, so it
 * waits for the running writes of members and lets no new one start. A return that moved already finds its space
 * `deleting`, which no write enters.
 */
async function lockMovableTransfer(client: PoolClient, transferId: string): Promise<ProjectTransfer | null> {
  const transfer = (await lockTransfer(client, transferId, 0))?.transfer;
  const late = transfer?.direction === "return" && (transfer.state === "settling" || transfer.state === "done");
  if (!transfer || (transfer.state !== "preparing" && !late))
    throw new Error("The transfer is not waiting for its move");
  const owner = await lockUserTenantBinding(client, transfer.ownerUserId);
  if (owner?.tenantId !== transfer.personalTenantId) {
    throw new Error("The personal tenant of the transfer is not its owner's");
  }
  if (owner.status !== "active") return null;
  if (transfer.direction === "item") {
    // Held to the end, so the sharing neither ends nor takes the role back while the item crosses.
    if (isBetweenSpaces(transfer)) await lockBothSpaces(client, transfer);
    else if (isWayOut(transfer)) await lockLeftSpaces(client, transfer.ownerUserId, [transfer.spaceTenantId]);
    else {
      const role = await lockSharing(client, transfer.spaceTenantId, transfer.ownerUserId);
      if (role !== "owner" && role !== "editor") throw new TransferFailedError("space_closed");
    }
    // A return starts under the space's row, so one that began first is seen here; it would take the item back.
    const spaceIds = isBetweenSpaces(transfer) ? tenantsOf(transfer) : [transfer.spaceTenantId];
    for (const spaceId of [...spaceIds].sort()) {
      if (await hasUnfinishedTransfer(client, spaceId, { returnInPreparationOnly: true })) {
        throw new TransferFailedError("space_closed");
      }
    }
    return transfer;
  }
  if (late) {
    if ((await getTenantStatus(client, transfer.spaceTenantId)) !== "deleting") {
      throw new Error("The space of the transfer is not ready for the move");
    }
    return transfer;
  }
  const ready = async () =>
    (await getTenantStatus(client, transfer.spaceTenantId)) === SPACE_STATUS[transfer.direction];
  // Before the locks, which would answer a space that is not active as one that does not exist.
  if (!(await ready())) throw new Error("The space of the transfer is not ready for the move");
  if (transfer.direction === "return") {
    await lockSpaceForMembershipChange(client, transfer.spaceTenantId);
    const membership = (await lockAllSpaceMemberships(client, transfer.spaceTenantId)).get(transfer.ownerUserId);
    if (membership?.state !== "active" || membership.role !== "owner") {
      throw new Error("The owner of the transfer does not own its space");
    }
  } else if (!(await lockSpaceOwnership(client, transfer.spaceTenantId, transfer.ownerUserId))) {
    throw new Error("The owner of the transfer does not own its space");
  }
  if (!(await ready())) throw new Error("The space of the transfer is not ready for the move");
  return transfer;
}

/** Between two spaces their owner alone moves an item; both are locked, so neither end of a sharing runs meanwhile. */
async function lockBothSpaces(client: PoolClient, transfer: ProjectTransfer): Promise<void> {
  await lockLeftSpaces(client, transfer.ownerUserId, tenantsOf(transfer));
}

/**
 * Out of a space its owner alone moves an item, and the space is locked as a return locks it: its tenant row and every
 * membership, so nobody writes while the set is read and taken. Of two spaces the tenant rows are locked in the order
 * of their ids, then the memberships, so moves in both directions do not wait for each other for good.
 */
async function lockLeftSpaces(client: PoolClient, ownerUserId: string, spaceIds: readonly string[]): Promise<void> {
  const ordered = [...spaceIds].sort();
  for (const spaceId of ordered) {
    const { rowCount } = await client.query(
      "SELECT 1 FROM tenants WHERE id = $1 AND kind = 'space' AND status = 'active' FOR NO KEY UPDATE",
      [spaceId],
    );
    if (rowCount === 0) throw new TransferFailedError("space_closed");
  }
  for (const spaceId of ordered) {
    const membership = (await lockAllSpaceMemberships(client, spaceId)).get(ownerUserId);
    if (membership?.state !== "active" || membership.role !== "owner") throw new TransferFailedError("space_closed");
  }
}
