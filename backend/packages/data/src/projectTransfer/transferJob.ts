// The job that carries a transfer to its end. A run takes the transfer's lease, works through the steps registered in
// `transferSteps.ts` and either finishes the transfer or leaves it with a later job, so a run that dies at any point is
// continued by the next one. A run is in a system scope; the steps enter the two tenants the transfer's row names.
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { deleteSpaceInvitations } from "../tenancy/spaceInvitations.js";
import { abandonProvisioningSpace, getTenantStatus, getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { publishTenantDeactivated } from "../tenancy/tenantStatusSignal.js";
import { logger } from "./logger.js";
import { tellItemMoveFailed } from "./itemMoveNotice.js";
import { deleteDoc } from "./pageDocs.js";
import { discardBlobs } from "./prepareBlobs.js";
import { deletePreparedPages, readPreparedPages } from "./transferPagesStore.js";
import { TransferLeaseLostError, transferStorages, type TransferStorages } from "./transferStorage.js";
import { enqueueProjectTransfer } from "./transferQueue.js";
import {
  isBetweenSpaces,
  isWayOut,
  finishTransfer,
  getTransfer,
  listDueTransferIds,
  recordBytes,
  lockTransfer,
  MAX_TRANSFER_ATTEMPTS,
  pauseTransfer,
  renewLease,
  takeLease,
  TransferFailedError,
  type FinishedTransferState,
  type LockedTransfer,
  type ProjectTransfer,
  type TransferErrorCode,
  type TransferState,
} from "./transferStore.js";
import { TRANSFER_STEPS, type TransferRun, type TransferStep, type TransferSteps } from "./transferSteps.js";

const LEASE_MINUTES = 5;
const NO_PROGRESS_MINUTES = 30;
const FIRST_PAUSE_SECONDS = 5;
const LONGEST_PAUSE_SECONDS = 300;
/** Between the attempts of a transfer that has moved and failed as often as one in preparation may. */
const EXHAUSTED_PAUSE_SECONDS = 3600;
/** Before the account of a return's owner is looked at again. */
const INACTIVE_OWNER_PAUSE_SECONDS = 300;
/** Before a move that was not ready, which is no failure, is asked again. */
const MOVE_NOT_READY_PAUSE_SECONDS = 60;

/**
 * 5 s after the first failed attempt, doubled by each one, at most 5 min; ten attempts fit into half an hour. A transfer
 * that has moved is tried for ever, once an hour after the tenth.
 */
function pauseSeconds(attempts: number): number {
  if (attempts >= MAX_TRANSFER_ATTEMPTS) return EXHAUSTED_PAUSE_SECONDS;
  return Math.min(FIRST_PAUSE_SECONDS * 2 ** (attempts - 1), LONGEST_PAUSE_SECONDS);
}

/**
 * Which rule ends a transfer after `attempts` failed runs, or `null` while it may go on. None ends one that has moved:
 * its project has arrived and only the rest is left to do.
 */
function exhaustion(state: TransferState, attempts: number, stalled: boolean): TransferErrorCode | null {
  if (state !== "preparing") return null;
  if (attempts >= MAX_TRANSFER_ATTEMPTS) return "attempts_exhausted";
  return stalled ? "no_progress" : null;
}

/**
 * Ends a transfer the caller holds locked. A share that ends without the move deletes its space in the same commit;
 * a space in any other status than `provisioning` is left alone. A return that fails ends nothing but itself.
 */
async function endTransfer(
  client: PoolClient,
  transfer: ProjectTransfer,
  end: { state: FinishedTransferState; errorCode: TransferErrorCode | null; attempts: number },
): Promise<void> {
  await finishTransfer(client, transfer.id, end);
  if (transfer.direction === "share" && end.state !== "done") {
    await deleteSpaceInvitations(client, transfer.spaceTenantId);
    if (await abandonProvisioningSpace(client, transfer.spaceTenantId)) {
      await publishTenantDeactivated(client, transfer.spaceTenantId);
    }
  }
  // What was prepared for a transfer that does not happen is deleted by one more run of its job.
  if (end.state !== "done") await enqueueProjectTransfer(client, transfer.id, {});
  logger.info(
    { transferId: transfer.id, direction: transfer.direction, state: end.state, errorCode: end.errorCode },
    "Project transfer ended",
  );
}

/** The pages prepared for an item lie in a space that goes on, unlike the one of a share that did not happen. */
async function discardPreparedPagesOfItem(pool: Pool, transfer: ProjectTransfer): Promise<void> {
  const prepared = await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => readPreparedPages(client, transfer.id)),
  );
  if (prepared.size === 0) return;
  if ((await getTenantStatus(pool, transfer.spaceTenantId)) !== "active") return;
  await runInTenant(transfer.spaceTenantId, () =>
    withTransaction(pool, async (client) => {
      for (const page of prepared.values()) await deleteDoc(client, page.preparedDocId);
    }),
  );
}

/**
 * Tells the person of an item that was not moved, and deletes what the preparation of a transfer that ended without its
 * move left.
 */
async function discardPrepared(pool: Pool, transferId: string, storage: () => TransferStorages): Promise<void> {
  const transfer = await getTransfer(pool, transferId);
  if (!transfer || transfer.finishedAt === null || transfer.state === "done") return;
  if (transfer.direction === "item") {
    await tellItemMoveFailed(pool, transfer);
    // On the way out what was prepared was appended to the person's own originals, which stay.
    if (!isWayOut(transfer) && !isBetweenSpaces(transfer)) await discardPreparedPagesOfItem(pool, transfer);
  }
  await discardBlobs(pool, transfer, storage());
  await runInTenant(transfer.personalTenantId, () =>
    withTransaction(pool, (client) => deletePreparedPages(client, transfer.id)),
  );
}

/** Ends the run of a transfer the caller holds locked and queues the next one for the end of the pause. */
async function pauseAndQueue(
  client: PoolClient,
  transferId: string,
  pause: { seconds: number; attempts: number; progress: boolean },
): Promise<void> {
  const runAt = await pauseTransfer(client, transferId, pause);
  await enqueueProjectTransfer(client, transferId, { runAt });
}

async function ownerIsActive(client: PoolClient, transfer: ProjectTransfer): Promise<boolean> {
  return (await getUserTenantBinding(client, transfer.ownerUserId))?.status === "active";
}

/** A return waits until its owner's account is active again, which is neither an attempt nor a lack of progress. */
async function pauseForOwner(client: PoolClient, transfer: ProjectTransfer): Promise<void> {
  await pauseAndQueue(client, transfer.id, {
    seconds: INACTIVE_OWNER_PAUSE_SECONDS,
    attempts: transfer.attempts,
    progress: true,
  });
}

/** The project has moved, and what is left to do keeps failing. */
function logUnsettled(transferId: string, attempts: number): void {
  logger.error({ transferId, attempts }, "Project transfer moved its project but does not settle");
}

/**
 * Takes the lease of an unfinished transfer nobody works on, or ends the transfer or pauses it when a rule says so;
 * `null` when there is nothing to run. A lease that ran out with its run still named is a run that died, which counts
 * as a failed attempt unless the transfer waits for its owner.
 */
async function claimTransfer(pool: Pool, transferId: string): Promise<ProjectTransfer | null> {
  return withTransaction(pool, async (client) => {
    const locked = await lockTransfer(client, transferId, NO_PROGRESS_MINUTES);
    if (!locked || locked.transfer.finishedAt !== null || locked.waiting) return null;
    const { transfer, stalled } = locked;
    const attempts = transfer.attempts + (transfer.leaseId === null ? 0 : 1);

    if (transfer.state === "preparing") {
      if (!(await ownerIsActive(client, transfer))) {
        if (transfer.direction === "return") await pauseForOwner(client, transfer);
        else await endTransfer(client, transfer, { state: "cancelled", errorCode: "owner_inactive", attempts });
        return null;
      }
      const expected = transfer.direction === "share" ? "provisioning" : "active";
      if ((await getTenantStatus(client, transfer.spaceTenantId)) !== expected) {
        await endTransfer(client, transfer, { state: "cancelled", errorCode: "space_closed", attempts });
        return null;
      }
    } else if (transfer.leaseId !== null && attempts >= MAX_TRANSFER_ATTEMPTS) {
      logUnsettled(transfer.id, attempts);
      await pauseAndQueue(client, transfer.id, { seconds: pauseSeconds(attempts), attempts, progress: false });
      return null;
    }
    // A transfer whose job never ran is tried once, however long it waited for a worker.
    const errorCode = exhaustion(transfer.state, attempts, stalled && transfer.leaseUntil !== null);
    if (errorCode !== null) {
      await endTransfer(client, transfer, { state: "failed", errorCode, attempts });
      return null;
    }
    return takeLease(client, transfer.id, { leaseId: randomUUID(), minutes: LEASE_MINUTES, attempts });
  });
}

/** Runs `fn` on the transfer in one transaction while the run still holds its lease; throws when it was lost. */
async function whileHeld<T>(
  pool: Pool,
  run: { transferId: string; leaseId: string },
  fn: (client: PoolClient, locked: LockedTransfer) => Promise<T>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    const locked = await lockTransfer(client, run.transferId, NO_PROGRESS_MINUTES);
    if (!locked?.waiting || locked.transfer.leaseId !== run.leaseId) throw new TransferLeaseLostError();
    return fn(client, locked);
  });
}

function planOf(transfer: ProjectTransfer): keyof TransferSteps {
  if (isWayOut(transfer)) return "itemOut";
  return isBetweenSpaces(transfer) ? "itemBetween" : transfer.direction;
}

/** Works through the steps the transfer's state asks for, then finishes or pauses it. */
async function advance(
  pool: Pool,
  claimed: ProjectTransfer,
  leaseId: string,
  steps: TransferSteps,
  storage: TransferStorages,
): Promise<void> {
  const held = { transferId: claimed.id, leaseId };
  const renew = async (client: PoolClient, progress: boolean): Promise<ProjectTransfer> => {
    const renewed = await renewLease(client, claimed.id, { leaseId, minutes: LEASE_MINUTES, progress });
    if (!renewed) throw new TransferLeaseLostError();
    return renewed;
  };
  const runStep = async (step: TransferStep, transfer: ProjectTransfer): Promise<void> => {
    const run: TransferRun = {
      pool,
      transfer,
      hold: async (client) => {
        await renew(client, false);
      },
      progress: async () => {
        await withTransaction(pool, (client) => renew(client, true));
      },
      bytes: async (total, done) => {
        await withTransaction(pool, async (client) => {
          await renew(client, true);
          await recordBytes(client, claimed.id, { total, done });
        });
      },
      storage,
    };
    await step.run(run);
  };

  const plan = steps[planOf(claimed)];
  let transfer = claimed;
  if (transfer.state === "preparing") {
    for (const step of plan.prepare) await runStep(step, transfer);
    if (!plan.move) throw new TransferFailedError("move_missing");
    await runStep(plan.move, transfer);
    transfer = await withTransaction(pool, (client) => renew(client, false));
    if (transfer.state === "preparing") {
      await whileHeld(pool, held, (client, locked) =>
        pauseAndQueue(client, claimed.id, {
          seconds: MOVE_NOT_READY_PAUSE_SECONDS,
          attempts: locked.transfer.attempts,
          progress: false,
        }),
      );
      return;
    }
  }
  for (const step of plan.settle) await runStep(step, transfer);
  await whileHeld(pool, held, (client, locked) =>
    endTransfer(client, locked.transfer, {
      state: "done",
      errorCode: null,
      attempts: locked.transfer.attempts,
    }),
  );
}

/** Ends the transfer a run failed on, or pauses it for the next attempt. */
async function recordFailure(pool: Pool, claimed: ProjectTransfer, leaseId: string, error: unknown): Promise<void> {
  // Before the outcome is stored: the lease may be lost by now, or the database out of reach.
  logger.warn({ transferId: claimed.id, errorName: errorName(error) }, "Project transfer attempt failed");
  await whileHeld(pool, { transferId: claimed.id, leaseId }, async (client, { transfer, stalled }) => {
    const attempts = transfer.attempts + 1;
    const endedByStep = transfer.state === "preparing" && error instanceof TransferFailedError;
    if (
      !endedByStep &&
      transfer.state === "preparing" &&
      transfer.direction === "return" &&
      !(await ownerIsActive(client, transfer))
    ) {
      await pauseForOwner(client, transfer);
      return;
    }
    const errorCode = endedByStep ? error.code : exhaustion(transfer.state, attempts, stalled);
    if (errorCode !== null) {
      await endTransfer(client, transfer, { state: "failed", errorCode, attempts });
      return;
    }
    if (attempts >= MAX_TRANSFER_ATTEMPTS) logUnsettled(transfer.id, attempts);
    await pauseAndQueue(client, transfer.id, { seconds: pauseSeconds(attempts), attempts, progress: false });
  });
}

/**
 * One run of the `projectTransfer` job, in a system scope. A transfer another run works on, that is pausing, that ended
 * or that is gone is left alone. Rejects when the lease could not be taken or the outcome not be stored; the sweep
 * then queues the next run once no lease is live.
 */
export async function handleProjectTransferTask(
  pool: Pool,
  payload: { transferId: string },
  steps: TransferSteps = TRANSFER_STEPS,
  storages: () => TransferStorages = transferStorages,
): Promise<void> {
  await retryingTransientConflicts(async () => {
    const claimed = await claimTransfer(pool, payload.transferId);
    if (!claimed?.leaseId) {
      await discardPrepared(pool, payload.transferId, storages);
      return;
    }
    const leaseId = claimed.leaseId;
    try {
      try {
        await advance(pool, claimed, leaseId, steps, storages());
      } catch (error) {
        if (error instanceof TransferLeaseLostError) throw error;
        await recordFailure(pool, claimed, leaseId, error);
      }
    } catch (error) {
      if (!(error instanceof TransferLeaseLostError)) throw error;
      logger.info({ transferId: claimed.id }, "Project transfer run lost its lease");
    }
  });
}

/** Queues a run for every unfinished transfer without a live lease or a running pause. */
export async function handleProjectTransferSweepTask(pool: Pool): Promise<void> {
  for (const transferId of await listDueTransferIds(pool)) {
    await enqueueProjectTransfer(pool, transferId, { keepPlace: true });
  }
}
