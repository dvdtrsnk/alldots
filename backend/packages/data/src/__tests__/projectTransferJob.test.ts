import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import { runSeed } from "../db/runSeed.js";
import { withTransaction } from "../db/pool.js";
import { handleProjectTransferSweepTask } from "../projectTransfer/transferJob.js";
import { logger } from "../projectTransfer/logger.js";
import { completeSpace, type TransferStep, type TransferSteps } from "../projectTransfer/transferSteps.js";
import { TransferFailedError, type ProjectTransfer } from "../projectTransfer/transferStore.js";
import { getSystemTimezone } from "../systemSettings.js";
import { acceptSpaceInvitation } from "../tenancy/spaceInvitations.js";
import { listUserSpaces } from "../tenancy/spaceProfilesStore.js";
import { handleTenantPurgeTask } from "../tenancy/tenantPurgeJob.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stoppingAfterCommit } from "../testSupport/lostConnection.js";
import {
  letLeaseRunOut,
  newShareOwner,
  runTransfer,
  startShare,
  STEPS_WITH_WAITING_MOVE,
  tenantStatus,
  transferJobs,
  transfersOf,
  type ShareOwner,
  type StoredTransfer,
} from "../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase, setTestTenantStatus } from "../testSupport/testDb.js";

const TIMEZONE = "America/New_York";

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool, { locale: "cs", timezone: TIMEZONE });
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

/** A share just started, with a project of its own. */
async function newShare(from: ShareOwner = owner, name: unknown = "Garden") {
  const projectId = await from.world.newProject({ name });
  return { projectId, transfer: await startShare(pool, from, projectId) };
}

async function stored(projectId: string): Promise<StoredTransfer> {
  const [row, ...others] = await transfersOf(adminPool, projectId);
  if (!row || others.length > 0) throw new Error("Expected exactly one transfer of the project");
  return row;
}

async function projectRow(projectId: string): Promise<unknown> {
  const { rows } = await adminPool.query<Record<string, unknown>>("SELECT * FROM items WHERE id = $1", [projectId]);
  return rows;
}

async function spaceState(spaceId: string) {
  const { rows } = await adminPool.query<Record<string, unknown>>(
    `SELECT (SELECT status FROM tenants WHERE id = $1) AS status,
            (SELECT json_agg(json_build_object('name', name, 'locale', locale, 'project', project_item_id))
               FROM space_profiles WHERE tenant_id = $1) AS profiles,
            (SELECT count(*)::int FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings') AS settings,
            (SELECT count(*)::int FROM databases WHERE tenant_id = $1 AND owner_module_id = 'projects') AS projects,
            (SELECT json_agg(json_build_object('user', user_id, 'role', role, 'state', state))
               FROM tenant_memberships WHERE tenant_id = $1) AS members`,
    [spaceId],
  );
  return { ...rows[0], timezone: await runInTenant(spaceId, () => getSystemTimezone(pool)) };
}

const completedSpace = (name: string, from: ShareOwner = owner) => ({
  status: "provisioning",
  profiles: [{ name, locale: "cs", project: null }],
  settings: 1,
  projects: 1,
  members: [{ user: from.userId, role: "owner", state: "active" }],
  timezone: TIMEZONE,
});

/** The plan of a share with `prepare` in place of the registered preparation, and a move that waits. */
const preparing = (...prepare: TransferStep[]): TransferSteps => ({
  share: { ...STEPS_WITH_WAITING_MOVE.share, prepare },
  return: STEPS_WITH_WAITING_MOVE.return,
  item: STEPS_WITH_WAITING_MOVE.item,
  itemOut: STEPS_WITH_WAITING_MOVE.itemOut,
  itemBetween: STEPS_WITH_WAITING_MOVE.itemBetween,
});

const STEPS_WITHOUT_MOVE: TransferSteps = {
  share: { prepare: [completeSpace], settle: [] },
  return: { prepare: [], settle: [] },
  item: { prepare: [], settle: [] },
  itemOut: { prepare: [], settle: [] },
  itemBetween: { prepare: [], settle: [] },
};

const failingStep: TransferStep = {
  name: "failing",
  run: async () => {
    throw new Error("A secret that is never stored");
  },
};

describe("the completion of the space", () => {
  it("gives the space the project's name, the owner's locale and time zone, and leaves it provisioning", async () => {
    const { projectId, transfer } = await newShare();
    const project = await projectRow(projectId);

    await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

    expect(await spaceState(transfer.spaceTenantId)).toEqual(completedSpace("Garden"));
    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 0, lease_id: null });
    expect(await transferJobs(adminPool, transfer.id)).toHaveLength(1);
    expect(await projectRow(projectId)).toEqual(project);
  });

  it.each([
    ["cuts a longer name to 120 characters", `  ${"🌱".repeat(130)}`, "🌱".repeat(120)],
    ["uses the neutral word for a project without a name", "  ", "Projekty"],
  ])("%s", async (_label, projectName, spaceName) => {
    const { transfer } = await newShare(owner, projectName);

    await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

    expect(await spaceState(transfer.spaceTenantId)).toEqual(completedSpace(spaceName));
  });

  const TRANSACTIONS = [
    "the claim",
    "the read of the owner's tenant",
    "the seed with the profile",
    "the check of the space's status",
    "the record of progress",
    "the read of what the move left",
    "the pause",
  ];

  it.each(TRANSACTIONS.map((label, index) => [label, index + 1] as const))(
    "is finished by the next run when the process stops after %s",
    async (_label, transactions) => {
      const { projectId, transfer } = await newShare();
      const project = await projectRow(projectId);

      await runTransfer(stoppingAfterCommit(pool, transactions), transfer.id, STEPS_WITH_WAITING_MOVE).catch(
        () => undefined,
      );
      await letLeaseRunOut(adminPool, transfer.id);
      await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

      expect(await spaceState(transfer.spaceTenantId)).toEqual(completedSpace("Garden"));
      expect(await stored(projectId)).toMatchObject({ state: "preparing", lease_id: null });
      expect(await projectRow(projectId)).toEqual(project);
    },
  );

  it("has no transaction beside those", async () => {
    const { transfer } = await newShare();
    // The commit after the last one never comes, so the run ends without an error.
    await runTransfer(stoppingAfterCommit(pool, TRANSACTIONS.length + 1), transfer.id, STEPS_WITH_WAITING_MOVE);

    const { transfer: other } = await newShare();
    await expect(
      runTransfer(stoppingAfterCommit(pool, TRANSACTIONS.length), other.id, STEPS_WITH_WAITING_MOVE),
    ).rejects.toThrow("connection was lost");
  });
});

describe("a provisioning project space", () => {
  it("is in no list, takes no request and no invitation, and is not activated by the deploy seed", async () => {
    const { transfer } = await newShare();
    const guest = await newShareOwner(adminPool, pool);
    const { rows: guests } = await adminPool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [
      guest.userId,
    ]);
    const { rows: invitations } = await adminPool.query<{ id: string }>(
      `INSERT INTO space_invitations (tenant_id, email, role, invited_by, expires_at)
       VALUES ($1, $2, 'editor', $3, now() + interval '1 day') RETURNING id`,
      [transfer.spaceTenantId, guests[0]?.email, owner.userId],
    );
    const outcomeOfSeed = async () =>
      (await runSeed(pool)).find((result) => result.tenantId === transfer.spaceTenantId)?.outcome;
    const assertHidden = async () => {
      const spaces = await runAsSystem("test", () => listUserSpaces(pool, owner.userId));
      expect(spaces.map((space) => space.id)).not.toContain(transfer.spaceTenantId);
      await expect(
        runInSpace(transfer.spaceTenantId, { userId: owner.userId, role: "owner" }, () =>
          withTransaction(pool, (client) => client.query("SELECT 1")),
        ),
      ).rejects.toMatchObject({ name: "NotFoundError" });
      await expect(
        runAsSystem("test", () => acceptSpaceInvitation(pool, String(invitations[0]?.id), guest.userId)),
      ).rejects.toMatchObject({ name: "NotFoundError" });
      expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("provisioning");
    };

    await assertHidden();
    expect(await outcomeOfSeed()).toBe("left-to-transfer");
    await assertHidden();
    await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);
    await assertHidden();
    expect(await outcomeOfSeed()).toBe("already-provisioned");
    await assertHidden();
    expect(await spaceState(transfer.spaceTenantId)).toEqual(completedSpace("Garden"));
  });
});

describe("two workers", () => {
  it("the completion of the space writes nothing once the lease ended", async () => {
    const { projectId, transfer } = await newShare();
    const expire: TransferStep = { name: "expire", run: () => letLeaseRunOut(adminPool, transfer.id) };

    await runTransfer(pool, transfer.id, preparing(expire, completeSpace));

    const { rows } = await adminPool.query(
      `SELECT (SELECT count(*)::int FROM space_profiles WHERE tenant_id = $1) AS profiles,
              (SELECT count(*)::int FROM databases WHERE tenant_id = $1) AS databases`,
      [transfer.spaceTenantId],
    );
    expect(rows).toEqual([{ profiles: 0, databases: 0 }]);
    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 0 });
  });

  /** A write of a step into the space, as every step makes it: the lease first. */
  const markSpace = (color: string): TransferStep => ({
    name: "markSpace",
    run: ({ transfer, hold }) =>
      runInTenant(transfer.spaceTenantId, () =>
        withTransaction(pool, async (client) => {
          await hold(client);
          await client.query("UPDATE space_profiles SET color = $1", [color]);
        }),
      ),
  });
  const spaceColor = async (spaceId: string): Promise<unknown> =>
    (
      await adminPool.query<{ color: string | null }>("SELECT color FROM space_profiles WHERE tenant_id = $1", [
        spaceId,
      ])
    ).rows[0]?.color;

  it("the second leaves a transfer with a live lease alone, and the one whose lease ended writes nothing more", async () => {
    const { projectId, transfer } = await newShare();
    let resume: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let reached: () => void = () => {};
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const first = runTransfer(
      pool,
      transfer.id,
      preparing(
        completeSpace,
        {
          name: "gate",
          run: async () => {
            reached();
            await gate;
          },
        },
        markSpace("#111111"),
      ),
    );
    await paused;
    const step = vi.fn(async () => {});

    await runTransfer(pool, transfer.id, preparing({ name: "spy", run: step }));

    expect(step).not.toHaveBeenCalled();
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id, preparing(completeSpace, markSpace("#222222")));
    const afterSecond = await stored(projectId);
    expect(afterSecond).toMatchObject({ state: "preparing", attempts: 1, lease_id: null });
    resume();
    await first;
    expect(await spaceColor(transfer.spaceTenantId)).toBe("#222222");
    expect(await stored(projectId)).toEqual(afterSecond);
  });

  it("a run whose lease ran out writes nothing more, though no other took it", async () => {
    const { projectId, transfer } = await newShare();
    const expire: TransferStep = { name: "expire", run: () => letLeaseRunOut(adminPool, transfer.id) };

    await runTransfer(pool, transfer.id, preparing(completeSpace, expire, markSpace("#333333")));

    expect(await spaceColor(transfer.spaceTenantId)).toBeNull();
    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 0 });
  });
});

/** As if the last progress of the transfer were longer ago than one in preparation may stand still. */
const letProgressAge = (transferId: string) =>
  adminPool.query("UPDATE project_transfers SET progress_at = now() - interval '31 minutes' WHERE id = $1", [
    transferId,
  ]);

describe("failures", () => {
  it("are retried with growing pauses, and the tenth ends the share, deletes its space and leaves the project", async () => {
    const { projectId, transfer } = await newShare();
    const project = await projectRow(projectId);
    const databaseClock = async () =>
      (await adminPool.query<{ now: string }>("SELECT clock_timestamp()::text AS now")).rows[0]?.now;

    for (const [index, seconds] of [5, 10, 20, 40, 80, 160, 300, 300, 300].entries()) {
      const before = await databaseClock();
      await runTransfer(pool, transfer.id, preparing(completeSpace, failingStep));
      const { rows } = await adminPool.query<{ paused: boolean; queued: boolean }>(
        `SELECT t.lease_until - make_interval(secs => $2) BETWEEN $3::timestamptz AND clock_timestamp() AS paused,
                abs(extract(epoch FROM t.lease_until - j.run_at)) < 0.01 AS queued
           FROM project_transfers t JOIN graphile_worker.jobs j ON j.key = 'project-transfer:' || t.id
          WHERE t.id = $1`,
        [transfer.id, seconds, before],
      );
      expect(rows).toEqual([{ paused: true, queued: true }]);
      expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: index + 1, lease_id: null });
      await letLeaseRunOut(adminPool, transfer.id);
    }
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("provisioning");
    await runTransfer(pool, transfer.id, preparing(completeSpace, failingStep));

    expect(await stored(projectId)).toMatchObject({
      state: "failed",
      error_code: "attempts_exhausted",
      attempts: 10,
      lease_id: null,
      finished: true,
    });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
    expect(await projectRow(projectId)).toEqual(project);

    const next = await startShare(pool, owner, projectId);
    await runTransfer(pool, next.id, STEPS_WITH_WAITING_MOVE);
    expect(await spaceState(next.spaceTenantId)).toEqual(completedSpace("Garden"));
  });

  it("end the share after 30 minutes without progress, but not before its first run", async () => {
    const { projectId, transfer } = await newShare();
    const makeStale = () => letProgressAge(transfer.id);
    await makeStale();
    await runTransfer(pool, transfer.id, preparing(completeSpace, failingStep));
    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 1 });

    await makeStale();
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

    expect(await stored(projectId)).toMatchObject({ state: "failed", error_code: "no_progress" });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });

  it("end a share at once when no move is registered", async () => {
    const { projectId, transfer } = await newShare();

    await runTransfer(pool, transfer.id, STEPS_WITHOUT_MOVE);

    expect(await stored(projectId)).toMatchObject({ state: "failed", error_code: "move_missing", finished: true });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
    expect(await transfersOf(adminPool, projectId)).toHaveLength(1);
  });

  it("end a share whose project went to the trash", async () => {
    const { projectId, transfer } = await newShare();
    await owner.world.trash(projectId);

    await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

    expect(await stored(projectId)).toMatchObject({ state: "failed", error_code: "project_unavailable" });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });

  it("leave a space alone that is active", async () => {
    const { projectId, transfer } = await newShare();
    const activateAndFail: TransferStep = {
      name: "activateAndFail",
      run: async () => {
        await adminPool.query("UPDATE tenants SET status = 'active' WHERE id = $1", [transfer.spaceTenantId]);
        throw new TransferFailedError("project_unavailable");
      },
    };

    await runTransfer(pool, transfer.id, preparing(completeSpace, activateAndFail));

    expect(await stored(projectId)).toMatchObject({ state: "failed" });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("active");
  });
});

describe("an owner whose account is not active", () => {
  it("cancels a share and deletes its space", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { projectId, transfer } = await newShare(other);
    await setTestTenantStatus(adminPool, other.tenantId, "suspended");
    const step = vi.fn(async () => {});

    await runTransfer(pool, transfer.id, preparing({ name: "spy", run: step }));

    expect(step).not.toHaveBeenCalled();
    expect(await stored(projectId)).toMatchObject({ state: "cancelled", error_code: "owner_inactive", finished: true });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });

  it("counts no failure of a return whose owner's account was closed during the run", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { projectId, transfer } = await newShare(other);
    await adminPool.query("UPDATE project_transfers SET direction = 'return', attempts = 9 WHERE id = $1", [
      transfer.id,
    ]);
    await adminPool.query("UPDATE tenants SET status = 'active' WHERE id = $1", [transfer.spaceTenantId]);
    const closeAccountAndFail: TransferStep = {
      name: "closeAccountAndFail",
      run: async () => {
        await setTestTenantStatus(adminPool, other.tenantId, "suspended");
        throw new Error("not reachable");
      },
    };

    await runTransfer(pool, transfer.id, {
      share: { prepare: [], settle: [] },
      return: { prepare: [closeAccountAndFail], settle: [] },
      item: { prepare: [], settle: [] },
      itemOut: { prepare: [], settle: [] },
      itemBetween: { prepare: [], settle: [] },
    });

    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 9, lease_id: null });
  });

  it("makes a return wait without an attempt, and the return goes on afterwards", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { projectId, transfer } = await newShare(other);
    await adminPool.query(
      "UPDATE project_transfers SET direction = 'return', progress_at = now() - interval '1 day' WHERE id = $1",
      [transfer.id],
    );
    await adminPool.query("UPDATE tenants SET status = 'active' WHERE id = $1", [transfer.spaceTenantId]);
    await setTestTenantStatus(adminPool, other.tenantId, "suspended");

    await runTransfer(pool, transfer.id);
    expect(await stored(projectId)).toMatchObject({ state: "preparing", attempts: 0, lease_id: null });
    expect(await transferJobs(adminPool, transfer.id)).toHaveLength(1);

    await setTestTenantStatus(adminPool, other.tenantId, "active");
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id);
    expect(await stored(projectId)).toMatchObject({ state: "done", error_code: null });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  });
});

it("cancels a share whose space is no longer provisioning", async () => {
  const { projectId, transfer } = await newShare();
  await adminPool.query("UPDATE tenants SET status = 'deleting' WHERE id = $1", [transfer.spaceTenantId]);

  await runTransfer(pool, transfer.id, STEPS_WITH_WAITING_MOVE);

  expect(await stored(projectId)).toMatchObject({ state: "cancelled", error_code: "space_closed" });
});

describe("a transfer that has moved", () => {
  /** A share whose move commits as the real one does, with one settle step. */
  const movingSteps = (transfer: ProjectTransfer, calls: string[], settle: () => Promise<void>): TransferSteps => ({
    share: {
      prepare: [{ name: "prepare", run: async () => void calls.push("prepare") }],
      move: {
        name: "move",
        run: async ({ hold }) => {
          calls.push("move");
          await withTransaction(pool, async (client) => {
            await hold(client);
            await client.query("UPDATE project_transfers SET state = 'settling', attempts = 0 WHERE id = $1", [
              transfer.id,
            ]);
            await client.query("UPDATE tenants SET status = 'active' WHERE id = $1", [transfer.spaceTenantId]);
          });
        },
      },
      settle: [
        {
          name: "settle",
          run: () => {
            calls.push("settle");
            return settle();
          },
        },
      ],
    },
    return: { prepare: [], settle: [] },
    item: { prepare: [], settle: [] },
    itemOut: { prepare: [], settle: [] },
    itemBetween: { prepare: [], settle: [] },
  });

  it("repeats only the settle steps, with attempts of their own", async () => {
    const { projectId, transfer } = await newShare();
    await adminPool.query("UPDATE project_transfers SET attempts = 9 WHERE id = $1", [transfer.id]);
    const calls: string[] = [];
    const settle = vi.fn(async () => {});
    settle.mockRejectedValueOnce(new Error("not yet"));
    const steps = movingSteps(transfer, calls, settle);

    await runTransfer(pool, transfer.id, steps);
    expect(await stored(projectId)).toMatchObject({ state: "settling", attempts: 1 });
    await letProgressAge(transfer.id);
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id, steps);

    expect(calls).toEqual(["prepare", "move", "settle", "settle"]);
    expect(await stored(projectId)).toMatchObject({ state: "done", error_code: null, finished: true });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("active");
  });

  it("never fails: after ten failures it is tried every hour, also for an inactive owner, until it is done", async () => {
    const other = await newShareOwner(adminPool, pool);
    const { projectId, transfer } = await newShare(other);
    let settle = (): Promise<void> => Promise.reject(new TransferFailedError("project_unavailable"));
    const steps = movingSteps(transfer, [], () => settle());
    const pauseOf = async () => {
      const { rows } = await adminPool.query<{ minutes: number }>(
        "SELECT round(extract(epoch FROM lease_until - now()) / 60)::int AS minutes FROM project_transfers WHERE id = $1",
        [transfer.id],
      );
      return rows[0]?.minutes;
    };
    await runTransfer(pool, transfer.id, steps);
    await setTestTenantStatus(adminPool, other.tenantId, "suspended");
    const logged = vi.spyOn(logger, "error");
    onTestFinished(() => logged.mockRestore());

    for (let attempt = 2; attempt <= 11; attempt += 1) {
      await letLeaseRunOut(adminPool, transfer.id);
      await runTransfer(pool, transfer.id, steps);
      expect(await stored(projectId)).toMatchObject({ state: "settling", attempts: attempt, error_code: null });
      if (attempt >= 10) expect(await pauseOf()).toBe(60);
      else expect(await pauseOf()).toBeLessThanOrEqual(5);
    }
    // A run that died counts as a failure as well: the next one waits its hour.
    await adminPool.query("UPDATE project_transfers SET lease_id = $2 WHERE id = $1", [transfer.id, randomUUID()]);
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id, steps);
    expect(await stored(projectId)).toMatchObject({ state: "settling", attempts: 12, lease_id: null });
    expect(await pauseOf()).toBe(60);
    const minutesToRun = (await transferJobs(adminPool, transfer.id)).map((runAt) =>
      Math.round((runAt.getTime() - Date.now()) / 60_000),
    );
    expect(minutesToRun).toEqual([60]);
    expect(logged.mock.calls.map(([fields]) => fields)).toEqual(
      [10, 11, 12].map((attempts) => ({ transferId: transfer.id, attempts })),
    );
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("active");

    settle = () => Promise.resolve();
    await letLeaseRunOut(adminPool, transfer.id);
    await runTransfer(pool, transfer.id, steps);
    expect(await stored(projectId)).toMatchObject({ state: "done", error_code: null, finished: true });
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("active");
  });
});

describe("the sweep", () => {
  it("queues the unfinished transfers without a live lease or a running pause, and no other", async () => {
    const shares = await Promise.all([1, 2, 3, 4, 5].map(() => newShare()));
    const [fresh, leased, dead, paused, ended] = shares.map((share) => share.transfer.id);
    await adminPool.query("DELETE FROM graphile_worker._private_jobs WHERE key LIKE 'project-transfer:%'");
    await adminPool.query(
      "UPDATE project_transfers SET lease_id = $2, lease_until = now() + interval '1 minute' WHERE id = $1",
      [leased, randomUUID()],
    );
    await adminPool.query(
      "UPDATE project_transfers SET lease_id = $2, lease_until = now() - interval '1 second' WHERE id = $1",
      [dead, randomUUID()],
    );
    await adminPool.query("UPDATE project_transfers SET lease_until = now() + interval '1 minute' WHERE id = $1", [
      paused,
    ]);
    await adminPool.query(
      "UPDATE project_transfers SET state = 'failed', error_code = 'no_progress', finished_at = now() WHERE id = $1",
      [ended],
    );

    await runAsSystem("test", () => handleProjectTransferSweepTask(pool));
    await runAsSystem("test", () => handleProjectTransferSweepTask(pool));

    const queued = await Promise.all(
      [fresh, leased, dead, paused, ended].map(async (id) => (await transferJobs(adminPool, String(id))).length),
    );
    expect(queued).toEqual([1, 0, 1, 0, 0]);
  });
});

it("the purge of the space keeps its transfers, and the purge of the owner's tenant deletes them", async () => {
  const leaving = await newShareOwner(adminPool, pool);
  const { projectId, transfer } = await newShare(leaving);
  const kept = await newShare();
  await runTransfer(pool, transfer.id, STEPS_WITHOUT_MOVE);
  expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBe("deleting");
  const root = await mkdtemp(join(tmpdir(), "project-transfer-purge-"));
  try {
    const dirs = { files: join(root, "files"), mailAttachments: join(root, "mail") };
    await runAsSystem("test", () => handleTenantPurgeTask(pool, dirs));
    expect(await tenantStatus(adminPool, transfer.spaceTenantId)).toBeNull();
    expect(await stored(projectId)).toMatchObject({ id: transfer.id, state: "failed" });

    await adminPool.query("UPDATE tenants SET status = 'deleting' WHERE id = $1", [leaving.tenantId]);
    await runAsSystem("test", () => handleTenantPurgeTask(pool, dirs));
    expect(await tenantStatus(adminPool, leaving.tenantId)).toBeNull();
    expect(await transfersOf(adminPool, projectId)).toEqual([]);
    expect(await stored(kept.projectId)).toMatchObject({ id: kept.transfer.id });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
