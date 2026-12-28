import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { losingAnswerOfCommit } from "../testSupport/lostConnection.js";
import {
  newShareOwner,
  startShare,
  tenantStatus,
  transferJobs,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let stranger: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  stranger = await newShareOwner(adminPool, pool);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

/** Everything a start writes, over all tenants. */
async function written(): Promise<Record<string, number>> {
  const { rows } = await adminPool.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM tenants) AS tenants,
            (SELECT count(*)::int FROM tenant_memberships) AS memberships,
            (SELECT count(*)::int FROM project_transfers) AS transfers,
            (SELECT count(*)::int FROM graphile_worker.jobs WHERE task_identifier = 'projectTransfer') AS jobs`,
  );
  const row = rows[0];
  if (!row) throw new Error("The count returned no row");
  return row;
}

async function membersOf(tenantId: string): Promise<unknown[]> {
  const { rows } = await adminPool.query<{ user_id: string; role: string; state: string }>(
    "SELECT user_id, role, state FROM tenant_memberships WHERE tenant_id = $1",
    [tenantId],
  );
  return rows;
}

describe("startProjectShare", () => {
  it("writes the hidden space, its owner, the transfer and the job, and returns the transfer", async () => {
    const projectId = await owner.world.newProject({ name: "Garden" });

    const transfer = await startShare(pool, owner, projectId);

    expect(transfer).toMatchObject({
      ownerUserId: owner.userId,
      personalTenantId: owner.tenantId,
      projectItemId: projectId,
      direction: "share",
      trashAfter: false,
      state: "preparing",
      attempts: 0,
      leaseId: null,
      errorCode: null,
      bytesTotal: 0,
      bytesDone: 0,
      finishedAt: null,
    });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("provisioning");
    expect(await membersOf(transfer.spaceTenantId)).toEqual([
      { user_id: owner.userId, role: "owner", state: "active" },
    ]);
    expect(await transferJobs(adminPool, transfer.id)).toHaveLength(1);
    const { rows } = await adminPool.query<{ payload: { payload: unknown } }>(
      `SELECT j.payload FROM graphile_worker._private_jobs j WHERE j.key = $1`,
      [`project-transfer:${transfer.id}`],
    );
    expect(rows.map((row) => row.payload.payload)).toEqual([{ transferId: transfer.id }]);
  });

  it.each([
    [
      "one after the other",
      async (projectId: string) => [await startShare(pool, owner, projectId), await startShare(pool, owner, projectId)],
    ],
    [
      "at the same time",
      (projectId: string) => Promise.all([startShare(pool, owner, projectId), startShare(pool, owner, projectId)]),
    ],
    [
      "after the answer of the first one was lost",
      async (projectId: string) => {
        await expect(startShare(losingAnswerOfCommit(pool, 1), owner, projectId)).rejects.toThrow(
          "connection was lost",
        );
        return [await startShare(pool, owner, projectId)];
      },
    ],
  ])("makes one transfer, one tenant and one membership when called twice %s", async (_label, startTwice) => {
    const projectId = await owner.world.newProject({ name: "Twice" });
    const before = await written();

    const started = await startTwice(projectId);

    const [stored, ...others] = await transfersOf(adminPool, projectId);
    expect(others).toEqual([]);
    expect(new Set(started.map((transfer) => transfer.id))).toEqual(new Set([stored?.id]));
    expect(await written()).toEqual({
      tenants: (before.tenants ?? 0) + 1,
      memberships: (before.memberships ?? 0) + 1,
      transfers: (before.transfers ?? 0) + 1,
      jobs: (before.jobs ?? 0) + 1,
    });
  });

  it("starts anew after a transfer that failed", async () => {
    const projectId = await owner.world.newProject({ name: "Again" });
    const failed = await startShare(pool, owner, projectId);
    await adminPool.query(
      "UPDATE project_transfers SET state = 'failed', error_code = 'no_progress', finished_at = now() WHERE id = $1",
      [failed.id],
    );

    const next = await startShare(pool, owner, projectId);

    expect(next.id).not.toBe(failed.id);
    expect(next.spaceTenantId).not.toBe(failed.spaceTenantId);
    expect((await transfersOf(adminPool, projectId)).map((row) => row.state)).toEqual(["failed", "preparing"]);
  });

  describe("refuses and writes nothing", () => {
    const REFUSALS: ReadonlyArray<readonly [string, () => Promise<string>, { name: string; code: string }]> = [
      [
        "a system project",
        async () => owner.world.ownerProjectId("calendars"),
        { name: "ConflictError", code: "project_not_shareable" },
      ],
      [
        "a deactivated system project",
        () => owner.world.newSystemProject(false),
        { name: "ConflictError", code: "project_not_shareable" },
      ],
      [
        "a project of another user",
        () => stranger.world.newProject({ name: "Theirs" }),
        { name: "NotFoundError", code: "not_found" },
      ],
      ["a project that does not exist", async () => randomUUID(), { name: "NotFoundError", code: "not_found" }],
      [
        "a trashed project",
        async () => {
          const projectId = await owner.world.newProject({ name: "Trashed" });
          await owner.world.trash(projectId);
          return projectId;
        },
        { name: "NotFoundError", code: "not_found" },
      ],
      [
        "an item that is no project",
        async () => {
          const task = await owner.world.run(() =>
            owner.world.cp.createItem({ databaseId: owner.world.databaseId("tasks"), properties: { name: "Task" } }),
          );
          return task.id;
        },
        { name: "NotFoundError", code: "not_found" },
      ],
      [
        "a project whose grandparent is being transferred",
        async () => {
          const [root, , leaf] = await owner.world.newChain(3);
          await startShare(pool, owner, String(root));
          return String(leaf);
        },
        { name: "ConflictError", code: "project_transfer_running" },
      ],
      [
        "a project whose subproject's subproject is being transferred",
        async () => {
          const [root, , leaf] = await owner.world.newChain(3);
          await startShare(pool, owner, String(leaf));
          return String(root);
        },
        { name: "ConflictError", code: "project_transfer_running" },
      ],
    ];

    it.each(REFUSALS)("%s", async (_label, prepare, error) => {
      const projectId = await prepare();
      const before = await written();

      await expect(startShare(pool, owner, projectId)).rejects.toMatchObject(error);

      expect(await written()).toEqual(before);
    });

    it("a user whose account is not active", async () => {
      const suspended = await newShareOwner(adminPool, pool);
      const projectId = await suspended.world.newProject({ name: "Suspended" });
      await setTestTenantStatus(adminPool, suspended.tenantId, "suspended");
      const before = await written();

      await expect(startShare(pool, suspended, projectId)).rejects.toMatchObject({ name: "UnauthorizedError" });

      expect(await written()).toEqual(before);
    });
  });

  it("lets a sibling and a project of another tree be shared beside a running transfer", async () => {
    const parent = await owner.world.newProject({ name: "Parent" });
    const [first, second] = [await owner.world.newProject(), await owner.world.newProject()];
    await owner.world.addSubproject(parent, first);
    await owner.world.addSubproject(parent, second);
    await startShare(pool, owner, first);

    await expect(startShare(pool, owner, second)).resolves.toMatchObject({ state: "preparing" });
  });
});
