import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { requireAffectedRows } from "../db/pool.js";
import { startProjectShare } from "../projectTransfer/startProjectShare.js";
import { handleProjectTransferTask } from "../projectTransfer/transferJob.js";
import type { ProjectTransfer } from "../projectTransfer/transferStore.js";
import {
  completeSpace,
  TRANSFER_STEPS,
  type TransferPlan,
  type TransferStep,
  type TransferSteps,
} from "../projectTransfer/transferSteps.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "./projectTreeFixtures.js";
import { createTestTenant } from "./tenantFixtures.js";

export interface ShareOwner {
  userId: string;
  tenantId: string;
  world: ProjectTreeWorld;
}

/** A user with a personal tenant provisioned as production does. `pool` is a runtime-role pool. */
export async function newShareOwner(
  adminPool: Pool,
  pool: Pool,
  options: { locale?: "cs" | "en"; timezone?: string } = {},
): Promise<ShareOwner> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    tenantId,
    locale: options.locale ?? "en",
  });
  await provisionTenant(pool, tenantId);
  if (options.timezone !== undefined) {
    // The time zone of a personal tenant has no writer; a raw write stands in for the owner having changed it.
    requireAffectedRows(
      await adminPool.query(
        `UPDATE items SET properties = jsonb_set(properties, '{timezone}', to_jsonb($2::text))
        WHERE tenant_id = $1 AND database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings')`,
        [tenantId, options.timezone],
      ),
      "the owner's time zone",
    );
  }
  return { userId: user.id, tenantId, world: await createProjectTreeWorld(pool, tenantId) };
}

export function startShare(pool: Pool, owner: ShareOwner, projectId: string): Promise<ProjectTransfer> {
  return runAsSystem("test", () => startProjectShare(pool, { userId: owner.userId, projectId }));
}

/** One run of the job's handler in a system scope; without `steps`, with the registered ones. */
export function runTransfer(pool: Pool, transferId: string, steps?: TransferSteps): Promise<void> {
  return runAsSystem("test", () => handleProjectTransferTask(pool, { transferId }, steps));
}

/** A share that only completes its space, and a move that is never ready: the transfer stays `preparing`. */
export const STEPS_WITH_WAITING_MOVE: TransferSteps = {
  share: { prepare: [completeSpace], move: { name: "waitingMove", run: async () => {} }, settle: [] },
  return: { prepare: [], settle: [] },
  item: { prepare: [], settle: [] },
  itemOut: { prepare: [], settle: [] },
  itemBetween: { prepare: [], settle: [] },
};

/** The registered steps, each with its error handed to `onError` before the job stores the outcome without it. */
export function observingErrors(onError: (step: string, error: unknown) => void): TransferSteps {
  const observed = (step: TransferStep): TransferStep => ({
    name: step.name,
    run: async (run) => {
      try {
        await step.run(run);
      } catch (error) {
        onError(step.name, error);
        throw error;
      }
    },
  });
  const plan = ({ prepare, move, settle }: TransferPlan): TransferPlan => ({
    prepare: prepare.map(observed),
    move: move && observed(move),
    settle: settle.map(observed),
  });
  return {
    share: plan(TRANSFER_STEPS.share),
    return: plan(TRANSFER_STEPS.return),
    item: plan(TRANSFER_STEPS.item),
    itemOut: plan(TRANSFER_STEPS.itemOut),
    itemBetween: plan(TRANSFER_STEPS.itemBetween),
  };
}

/** Lets the lease or the pause of a transfer run out, as if the time had passed. */
export async function letLeaseRunOut(adminPool: Pool, transferId: string): Promise<void> {
  requireAffectedRows(
    await adminPool.query(
      "UPDATE project_transfers SET lease_until = now() - interval '1 second' WHERE id = $1 AND lease_until IS NOT NULL",
      [transferId],
    ),
    "the lease of the transfer",
  );
}

export interface StoredTransfer {
  id: string;
  state: string;
  error_code: string | null;
  attempts: number;
  lease_id: string | null;
  finished: boolean;
  space_tenant_id: string;
}

export async function transfersOf(adminPool: Pool, projectId: string): Promise<StoredTransfer[]> {
  const { rows } = await adminPool.query<StoredTransfer>(
    `SELECT id, state, error_code, attempts, lease_id, finished_at IS NOT NULL AS finished, space_tenant_id
       FROM project_transfers WHERE project_item_id = $1 ORDER BY created_at, id`,
    [projectId],
  );
  return rows;
}

export async function tenantStatus(adminPool: Pool, tenantId: string): Promise<string | null> {
  const { rows } = await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [tenantId]);
  return rows[0]?.status ?? null;
}

/** The queued runs of the transfer, with the time each may start. */
export async function transferJobs(adminPool: Pool, transferId: string): Promise<Date[]> {
  const { rows } = await adminPool.query<{ run_at: Date }>("SELECT run_at FROM graphile_worker.jobs WHERE key = $1", [
    `project-transfer:${transferId}`,
  ]);
  return rows.map((row) => row.run_at);
}

/** What only the transaction of a move sends: it is told apart from the job's other transactions by this. */
export const MOVE_MARK = "set_config('lock_timeout'";

/** Runs the registered steps and rejects with the first error of one, which the job stores without its message. */
export async function runTransferStrictly(pool: Pool, transferId: string): Promise<void> {
  const errors: unknown[] = [];
  await runTransfer(
    pool,
    transferId,
    observingErrors((_step, error) => errors.push(error)),
  );
  if (errors.length > 0) throw errors[0];
}

/** Every registered step of a share's preparation, and a move that is never ready. */
const STEPS_UP_TO_THE_MOVE: TransferSteps = {
  ...STEPS_WITH_WAITING_MOVE,
  share: { ...STEPS_WITH_WAITING_MOVE.share, prepare: TRANSFER_STEPS.share.prepare },
};

/** Prepares the share and stops before the move, so the next run of the job begins with it. */
export async function prepareShare(adminPool: Pool, pool: Pool, owner: ShareOwner, projectId: string) {
  const transfer = await startShare(pool, owner, projectId);
  await runTransfer(pool, transfer.id, STEPS_UP_TO_THE_MOVE);
  await letLeaseRunOut(adminPool, transfer.id);
  return transfer;
}

/** The waiting jobs with the tenant of their envelope. */
export async function queuedJobs(
  adminPool: Pool,
): Promise<{ task: string; tenantId: string | null; payload: unknown }[]> {
  const { rows } = await adminPool.query<{ task: string; tenant_id: string | null; payload: unknown }>(
    `SELECT task.identifier AS task, job.payload ->> 'tenantId' AS tenant_id, job.payload -> 'payload' AS payload
       FROM graphile_worker._private_jobs job JOIN graphile_worker._private_tasks task ON task.id = job.task_id
      ORDER BY job.id`,
  );
  return rows.map((row) => ({ task: row.task, tenantId: row.tenant_id, payload: row.payload }));
}

export async function clearQueue(adminPool: Pool): Promise<void> {
  await adminPool.query("DELETE FROM graphile_worker._private_jobs");
}
