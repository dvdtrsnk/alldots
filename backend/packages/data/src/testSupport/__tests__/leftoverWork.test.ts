import "../../domainWriteHooks.js";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createDatabase } from "../../chokePoint/databasesStore.js";
import { createItemWithClient } from "../../chokePoint/itemWrites.js";
import { withTransaction } from "../../db/pool.js";
import { holdTransaction, outcomeOf } from "../heldTransaction.js";
import { endLeftoverWork } from "../leftoverWork.js";
import { backendPid } from "../lockWaits.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testDb.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const databaseUrl = requiredEnv("TEST_DATABASE_URL");

let admin: Pool;
let pool: Pool;
let tenant: string;
let databaseId: string;

/** The other client backends of this file's database that are not idle. */
async function workingBackends(): Promise<number[]> {
  const { rows } = await admin.query<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND state <> 'idle'`,
  );
  return rows.map((row) => row.pid);
}

async function itemCount(): Promise<number | undefined> {
  const { rows } = await admin.query<{ items: number }>("SELECT count(*)::int AS items FROM items");
  return rows[0]?.items;
}

function createLoopItem(): Promise<unknown> {
  return runInTenant(tenant, () =>
    withTransaction(pool, (client) => createItemWithClient(client, { databaseId, properties: {} })),
  );
}

describe("endLeftoverWork", () => {
  beforeAll(async () => {
    admin = getTestPool();
    pool = await createRuntimeRolePool(admin, "alldots_data");
    // A terminated session makes its checked-out client emit `error`; without a listener that fails the run.
    pool.on("connect", (client) => client.on("error", () => {}));
  });

  beforeEach(async () => {
    await resetDatabase(admin);
    tenant = await createTestTenant(admin);
    databaseId = await runInTenant(tenant, () =>
      withTransaction(pool, async (client) => (await createDatabase(client, { name: "Leftovers" })).id),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  it.each([1, 2, 3])("stops a body that writes items in a loop (round %i)", async () => {
    const reported = vi.spyOn(console, "warn").mockImplementation(() => {});
    let written = 0;
    let markWriting: () => void = () => {};
    const writing = new Promise<void>((resolve) => {
      markWriting = resolve;
    });
    const body = outcomeOf(
      (async () => {
        for (;;) {
          await createLoopItem();
          written += 1;
          if (written === 3) markWriting();
        }
      })(),
    );
    await Promise.race([
      writing,
      body.then((outcome) => {
        throw new Error("The body ended before its third item", { cause: outcome });
      }),
    ]);

    await endLeftoverWork(databaseUrl);

    expect(await body).toBeInstanceOf(Error);
    expect(reported).toHaveBeenCalled();
    expect(await workingBackends()).toEqual([]);
    await resetDatabase(admin);
    await sleep(300);
    expect(await itemCount()).toBe(0);
  });

  it("ends a transaction a body left open, and frees its locks", async () => {
    const reported = vi.spyOn(console, "warn").mockImplementation(() => {});
    const held = await holdTransaction(
      (work) => runInTenant(tenant, work),
      pool,
      (client) => client.query("UPDATE databases SET name = 'Held' WHERE id = $1", [databaseId]),
    );
    const ended = outcomeOf(held.done);
    expect(await workingBackends()).toEqual([held.pid]);

    await endLeftoverWork(databaseUrl);

    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(expect.stringContaining(`backend ${held.pid} (idle in transaction)`));
    expect(await workingBackends()).toEqual([]);
    const { rows } = await admin.query<{ name: string }>("SELECT name FROM databases WHERE id = $1 FOR UPDATE NOWAIT", [
      databaseId,
    ]);
    expect(rows).toEqual([{ name: "Leftovers" }]);
    held.release();
    expect(await ended).toBeInstanceOf(Error);
  });

  it("rejects with the work that keeps coming back until the deadline", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let stopped = false;
    const body = (async () => {
      while (!stopped) await outcomeOf(admin.query("SELECT pg_sleep(60)"));
    })();
    await vi.waitFor(async () => expect(await workingBackends()).toHaveLength(1));

    await expect(endLeftoverWork(databaseUrl, { deadlineMs: 300 })).rejects.toThrow("SELECT pg_sleep(60)");

    stopped = true;
    await endLeftoverWork(databaseUrl);
    await body;
    expect(await workingBackends()).toEqual([]);
  });

  it("leaves idle sessions and another database's work alone, and reports nothing", async () => {
    const reported = vi.spyOn(console, "warn").mockImplementation(() => {});
    const idle = await admin.connect();
    const otherPool = new Pool({ connectionString: requiredEnv("TEST_ADMIN_DATABASE_URL") });
    const elsewhere = await otherPool.connect();
    try {
      const idlePid = await backendPid(idle);
      await elsewhere.query("BEGIN");
      const elsewherePid = await backendPid(elsewhere);

      await endLeftoverWork(databaseUrl);

      expect(await backendPid(idle)).toBe(idlePid);
      const { rows } = await elsewhere.query<{ pid: number; database: string; transaction: boolean }>(
        `SELECT pg_backend_pid() AS pid, current_database() AS database, now() < statement_timestamp() AS transaction`,
      );
      expect(rows).toEqual([{ pid: elsewherePid, database: expect.not.stringMatching(/_w\d+$/), transaction: true }]);
      expect(reported).not.toHaveBeenCalled();
    } finally {
      idle.release();
      elsewhere.release(true);
      await otherPool.end();
    }
  });
});
