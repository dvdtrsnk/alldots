import type { Pool, PoolClient } from "pg";

/** How long an action that must wait for a lock is given to show up as blocked in Postgres. */
export const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;

async function someoneWaitsFor(adminPool: Pool, blockerPid: number): Promise<boolean> {
  const { rows } = await adminPool.query<{ waiting: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
    [blockerPid],
  );
  return rows[0]?.waiting === true;
}

/** Polls until a backend waits for a lock of `blockerPid`; `false` once `patienceMs` ran out or `giveUp` is set. */
async function waitUntilBlockedBy(
  adminPool: Pool,
  blockerPid: number,
  patienceMs: number,
  giveUp: { set: boolean },
): Promise<boolean> {
  const deadline = Date.now() + patienceMs;
  while (Date.now() < deadline && !giveUp.set) {
    if (await someoneWaitsFor(adminPool, blockerPid)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
}

/**
 * Runs `act` while a transaction that has done `hold` is still open, and answers whether `act` waited for a lock that
 * transaction holds: `waited` is true once a backend is seen blocked by it in Postgres before `act` settled, false
 * when `act` settled first or `patienceMs` ran out. The wait is seen in `pg_blocking_pids`, not inferred from a delay,
 * so an action that is only slow does not count. The held transaction is released afterwards either way, so a failing
 * test cannot leave it open, and `outcome` is what `act` settled with once it was.
 *
 * `inTransaction` opens the held transaction in the scope the test needs (its tenant); `adminPool` is a superuser pool
 * that sees every backend.
 */
export async function actWhileHeld<T>(
  adminPool: Pool,
  inTransaction: <R>(fn: (client: PoolClient) => Promise<R>) => Promise<R>,
  hold: (client: PoolClient) => Promise<unknown>,
  act: () => Promise<T>,
  patienceMs: number = LOCK_PATIENCE_MS,
): Promise<{ waited: boolean; outcome: PromiseSettledResult<T> }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let announce: (pid: number) => void = () => {};
  const announced = new Promise<number>((resolve) => {
    announce = resolve;
  });
  const holding = inTransaction(async (client) => {
    await hold(client);
    const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    announce(rows[0]?.pid ?? 0);
    await gate;
  });
  const pid = await Promise.race([announced, holding]);
  if (typeof pid !== "number") throw new Error("The holding transaction ended before it could be held");

  const acting = act().then(
    (value): PromiseSettledResult<T> => ({ status: "fulfilled", value }),
    (reason: unknown): PromiseSettledResult<T> => ({ status: "rejected", reason }),
  );
  const giveUp = { set: false };
  let waited: boolean;
  try {
    waited = await Promise.race([acting.then(() => false), waitUntilBlockedBy(adminPool, pid, patienceMs, giveUp)]);
  } finally {
    giveUp.set = true;
    release();
  }
  await holding;
  return { waited, outcome: await acting };
}
