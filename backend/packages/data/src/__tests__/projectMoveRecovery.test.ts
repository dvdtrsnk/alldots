import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTransaction } from "../db/pool.js";
import { projectAgentGuidanceStore } from "../projectAgentGuidanceStore.js";
import { holdTransaction } from "../testSupport/heldTransaction.js";
import { beforeStatementsAfter, losingAnswerOfCommitAfter } from "../testSupport/lostConnection.js";
import { writePageTextBlocks } from "../testSupport/pageFixtures.js";
import { createFullProject } from "../testSupport/projectMoveFixtures.js";
import {
  clearQueue,
  letLeaseRunOut,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransfer,
  runTransferStrictly,
  tenantStatus,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { snapshotTenant } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

/** Every so many statements of the move one is stopped at. */
const STATEMENT_STRIDE = 7;

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

/** The tenants of the items, each with how many of them it has. */
async function homesOf(itemIds: readonly string[]): Promise<Record<string, number>> {
  const { rows } = await adminPool.query<{ tenant_id: string; count: number }>(
    "SELECT tenant_id, count(*)::int AS count FROM items WHERE id = ANY($1::uuid[]) GROUP BY tenant_id",
    [itemIds],
  );
  return Object.fromEntries(rows.map((row) => [row.tenant_id, row.count]));
}

/** Lets the pause of a failed run pass and forgets how often it failed. */
async function retryAsFirst(transferId: string): Promise<void> {
  await letLeaseRunOut(adminPool, transferId);
  await adminPool.query("UPDATE project_transfers SET attempts = 0 WHERE id = $1", [transferId]);
}

/** A project of one task, for a test of the move's outcome alone. */
async function newSmallProject(from: ShareOwner = owner): Promise<{ root: string; task: string }> {
  const root = await from.world.newProject({ name: "Shed" });
  return { root, task: await from.world.newLinkedItem("tasks", "project", root, { name: "Paint" }) };
}

const failure = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => null,
    (error: unknown) => error,
  );

describe("a move whose connection is lost", () => {
  it("before its commit, at every few statements, changes nothing, and the repeated job moves the project once", async () => {
    const project = await createFullProject(pool, owner.world);
    const transfer = await prepareShare(adminPool, pool, owner, project.projects.root);
    const before = await snapshotTenant(adminPool, owner.tenantId);
    const spaceBefore = await snapshotTenant(adminPool, transfer.spaceTenantId);
    await clearQueue(adminPool);

    let moved = false;
    let statements = 0;
    // The statement a run stops at, a few further each time, until the last run stops only at the commit.
    for (let stopAt = 0; !moved; stopAt += STATEMENT_STRIDE) {
      let index = 0;
      let last = "";
      const interrupted = beforeStatementsAfter(pool, MOVE_MARK, async (statement) => {
        if (statement === "ROLLBACK") return;
        last = statement;
        if (index++ === stopAt || statement === "COMMIT") throw new Error("The connection was lost");
      });
      const error = await failure(runTransferStrictly(interrupted, transfer.id));
      expect(error, `statement ${stopAt}: ${last}`).toMatchObject({ message: "The connection was lost" });
      statements = index;
      expect(await snapshotTenant(adminPool, owner.tenantId)).toEqual(before);
      expect(await snapshotTenant(adminPool, transfer.spaceTenantId)).toEqual(spaceBefore);
      expect(await transfersOf(adminPool, project.projects.root)).toMatchObject([{ state: "preparing", attempts: 1 }]);
      expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("provisioning");
      const queued = (await queuedJobs(adminPool)).map((job) => job.task);
      expect(new Set(queued)).toEqual(new Set(["projectTransfer"]));
      await retryAsFirst(transfer.id);
      moved = last === "COMMIT";
    }
    expect(statements).toBeGreaterThan(STATEMENT_STRIDE * 5);

    await runTransferStrictly(pool, transfer.id);

    expect(await homesOf(project.moved)).toEqual({ [transfer.spaceTenantId]: project.moved.length });
    expect(await transfersOf(adminPool, project.projects.root)).toMatchObject([{ state: "done", attempts: 0 }]);
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("active");
  });

  it("at the answer of its commit is not repeated: the next run settles what has moved", async () => {
    const { root, task } = await newSmallProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);

    await runTransfer(losingAnswerOfCommitAfter(pool, MOVE_MARK), transfer.id);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "settling", attempts: 1 }]);
    const moved = await snapshotTenant(adminPool, transfer.spaceTenantId);
    expect(await homesOf([root, task])).toEqual({ [transfer.spaceTenantId]: 2 });

    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "done" }]);
    expect(await snapshotTenant(adminPool, transfer.spaceTenantId)).toEqual(moved);
  });

  // The transactions of a settling run, in order: the lease, the jobs of the space, the jobs of the owner's tenant.
  it.each([
    ["itemSearchBackfill", 1],
    ["itemSearchReindexDependents", 2],
  ])("while it settles, before the %s jobs are queued, queues them in the next run", async (task, transaction) => {
    const { root } = await newSmallProject();
    const person = await owner.world.run(() =>
      owner.world.cp.createItem({ databaseId: owner.world.databaseId("people"), properties: { name: "Ida" } }),
    );
    await owner.world.link("projects", "people", root, person.id);
    const transfer = await prepareShare(adminPool, pool, owner, root);
    await clearQueue(adminPool);
    let settling = 0;
    const interrupted = beforeStatementsAfter(pool, "UPDATE project_transfers", async (statement) => {
      if (statement === "COMMIT" && (await transfersOf(adminPool, root))[0]?.state === "settling") {
        if (settling++ === transaction) throw new Error("The connection was lost");
      }
    });

    expect(await failure(runTransferStrictly(interrupted, transfer.id))).toMatchObject({
      message: "The connection was lost",
    });
    expect((await queuedJobs(adminPool)).map((job) => job.task)).not.toContain(task);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "settling", attempts: 1 }]);

    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);
    expect((await queuedJobs(adminPool)).map((job) => job.task)).toContain(task);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "done" }]);
  });

  it("leaves a job behind that settles it when the run dies right after the move", async () => {
    const { root } = await newSmallProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);
    await clearQueue(adminPool);

    await runTransfer(losingAnswerOfCommitAfter(pool, MOVE_MARK), transfer.id);

    expect((await queuedJobs(adminPool)).filter((job) => job.task === "projectTransfer")).toMatchObject([
      { payload: { transferId: transfer.id } },
    ]);
  });
});

describe("two runs of one transfer", () => {
  it("move the project once", async () => {
    const { root, task } = await newSmallProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);

    await Promise.all([runTransfer(pool, transfer.id), runTransfer(pool, transfer.id)]);

    expect(await homesOf([root, task])).toEqual({ [transfer.spaceTenantId]: 2 });
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "done", attempts: 0 }]);
  });
});

it("rolls back when a lock is not given in 5 seconds, and moves in the next attempt", async () => {
  const { root, task } = await newSmallProject();
  const transfer = await prepareShare(adminPool, pool, owner, root);
  const held = await holdTransaction(
    (fn) => owner.world.run(fn),
    pool,
    (client) => client.query("SELECT 1 FROM items WHERE id = $1 FOR UPDATE", [task]),
  );
  const started = Date.now();
  try {
    expect(await failure(runTransferStrictly(pool, transfer.id))).toMatchObject({ code: "55P03" });
  } finally {
    held.release();
    await held.done;
  }
  expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
  expect(await homesOf([root, task])).toEqual({ [owner.tenantId]: 2 });
  expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "preparing", attempts: 1 }]);

  await letLeaseRunOut(adminPool, transfer.id);
  await runTransferStrictly(pool, transfer.id);
  expect(await homesOf([root, task])).toEqual({ [transfer.spaceTenantId]: 2 });
});

describe("a project that cannot move", () => {
  const CONTENT: [string, (root: string, task: string) => Promise<unknown>][] = [
    ["pages", (root) => owner.world.run(() => writePageTextBlocks(pool, root, ["Plan"]))],
    ["files", (root) => owner.world.newLinkedItem("files", "projects", root, { name: "plan.pdf" })],
    ["events", (root) => owner.world.newLinkedItem("events", "project", root, { name: "Fair", date: "2027-04-01" })],
    ["recordings", (root) => owner.world.newLinkedItem("transcripts", "project", root, { name: "Meeting" })],
    [
      "agent",
      (root) =>
        owner.world.run(() =>
          withTransaction(pool, (client) =>
            projectAgentGuidanceStore.upsert(client, {
              projectItemId: root,
              ownerUserId: owner.userId,
              markdown: "Water in the morning.",
            }),
          ),
        ),
    ],
  ];

  it.each(CONTENT)("because of its %s is refused with the part's name and unchanged", async (part, addContent) => {
    const { root, task } = await newSmallProject();
    await addContent(root, task);
    const transfer = await prepareShare(adminPool, pool, owner, root);
    const before = await snapshotTenant(adminPool, owner.tenantId);

    await expect(runTransferStrictly(pool, transfer.id)).rejects.toMatchObject({
      name: "TransferFailedError",
      code: "project_not_shareable",
      cause: { code: "project_not_shareable", details: { part } },
    });

    expect(await transfersOf(adminPool, root)).toMatchObject([
      { state: "failed", error_code: "project_not_shareable" },
    ]);
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
    expect(await snapshotTenant(adminPool, owner.tenantId)).toEqual(before);
  });

  it("because it went to the trash after its space was prepared ends the share", async () => {
    const { root } = await newSmallProject();
    const transfer = await prepareShare(adminPool, pool, owner, root);
    let trashed = false;
    const trashing = beforeStatementsAfter(
      pool,
      "FROM project_transfers WHERE id = $1 FOR UPDATE",
      async (statement) => {
        if (statement !== "COMMIT" || trashed) return;
        trashed = true;
        await adminPool.query("UPDATE items SET deleted_at = now() WHERE id = $1", [root]);
      },
    );

    await runTransfer(trashing, transfer.id);

    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "failed", error_code: "project_unavailable" }]);
    expect(await homesOf([root])).toEqual({ [owner.tenantId]: 1 });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });
});

describe("an owner whose account is suspended while the project is prepared", () => {
  it("keeps the project, and the share is cancelled", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { root } = await newSmallProject(other);
    const transfer = await prepareShare(adminPool, pool, other, root);
    let before = await snapshotTenant(adminPool, other.tenantId);
    let suspended = false;
    // After the run was claimed for an active account, right before the move locks it.
    const suspending = beforeStatementsAfter(pool, MOVE_MARK, async () => {
      if (suspended) return;
      suspended = true;
      await setTestTenantStatus(adminPool, other.tenantId, "suspended");
      before = await snapshotTenant(adminPool, other.tenantId);
    });

    await runTransferStrictly(suspending, transfer.id);
    expect(suspended).toBe(true);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "preparing", attempts: 0 }]);
    expect(await snapshotTenant(adminPool, other.tenantId)).toEqual(before);

    await letLeaseRunOut(adminPool, transfer.id);
    await runTransferStrictly(pool, transfer.id);
    expect(await transfersOf(adminPool, root)).toMatchObject([{ state: "cancelled", error_code: "owner_inactive" }]);
    expect(await snapshotTenant(adminPool, other.tenantId)).toEqual(before);
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });
});
