import type { Pool, PoolClient } from "pg";

/** How long an action that must wait for a lock is given to show up as blocked in Postgres. */
export const LOCK_PATIENCE_MS = 10_000;
const POLL_MS = 20;

/** The Postgres backend that waits for a lock a transaction of `blockerPid` holds, or `null` when none does. */
async function backendBlockedBy(adminPool: Pool, blockerPid: number): Promise<number | null> {
  const { rows } = await adminPool.query<{ pid: number }>(
    "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) ORDER BY pid LIMIT 1",
    [blockerPid],
  );
  return rows[0]?.pid ?? null;
}

/**
 * Polls until a backend waits for a lock of `blockerPid` and answers its pid; `null` once `patienceMs` ran out or
 * `giveUp` is set.
 */
async function waitForBackendBlockedBy(
  adminPool: Pool,
  blockerPid: number,
  patienceMs: number,
  giveUp: { set: boolean },
): Promise<number | null> {
  const deadline = Date.now() + patienceMs;
  while (Date.now() < deadline && !giveUp.set) {
    const blocked = await backendBlockedBy(adminPool, blockerPid);
    if (blocked !== null) return blocked;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

/** Polls until a backend waits for a lock of `blockerPid`; `false` once `patienceMs` ran out or `giveUp` is set. */
async function waitUntilBlockedBy(
  adminPool: Pool,
  blockerPid: number,
  patienceMs: number,
  giveUp: { set: boolean },
): Promise<boolean> {
  return (await waitForBackendBlockedBy(adminPool, blockerPid, patienceMs, giveUp)) !== null;
}

interface HeldTransaction {
  /** The Postgres backend of the open transaction. */
  pid: number;
  /** Lets the transaction commit. */
  release: () => void;
  /** Settles when the transaction ended; rejects with what the transaction threw. */
  done: Promise<void>;
}

/** Opens a transaction through `inTransaction`, runs `hold` and keeps the transaction open until `release()`. */
async function holdTransaction(
  inTransaction: <R>(fn: (client: PoolClient) => Promise<R>) => Promise<R>,
  hold: (client: PoolClient) => Promise<unknown>,
): Promise<HeldTransaction> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let announce: (pid: number) => void = () => {};
  const announced = new Promise<number>((resolve) => {
    announce = resolve;
  });
  const done = inTransaction(async (client) => {
    await hold(client);
    const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    announce(rows[0]?.pid ?? 0);
    await gate;
  });
  const pid = await Promise.race([announced, done]);
  if (typeof pid !== "number") throw new Error("The holding transaction ended before it could be held");
  return { pid, release, done };
}

const settled = <T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> =>
  promise.then(
    (value): PromiseSettledResult<T> => ({ status: "fulfilled", value }),
    (reason: unknown): PromiseSettledResult<T> => ({ status: "rejected", reason }),
  );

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
  const held = await holdTransaction(inTransaction, hold);
  const acting = settled(act());
  const giveUp = { set: false };
  let waited: boolean;
  try {
    waited = await Promise.race([
      acting.then(() => false),
      waitUntilBlockedBy(adminPool, held.pid, patienceMs, giveUp),
    ]);
  } finally {
    giveUp.set = true;
    held.release();
  }
  await held.done;
  return { waited, outcome: await acting };
}

/**
 * Like `actWhileHeld`, with a third party between the held transaction and `act`: `park` runs while the transaction
 * that did `hold` is open and is expected to wait for a lock of it, after taking locks of its own; `act` then runs
 * while `park` is waiting, and `waited` is true once a backend is seen blocked by the lock `park` holds. A
 * transaction that `park` had already committed before it waited would not block `act`, so this is what shows that the
 * work `park` does before it waits stays locked until its own commit.
 *
 * `parkedSeen` is true when `park` was seen blocked by the held transaction before it settled; `act` is not started
 * otherwise, and `outcome` is `undefined`. The held transaction is released afterwards either way, and `parked` and
 * `outcome` are what the two settled with.
 */
export async function actWhileParked<P, T>(
  adminPool: Pool,
  inTransaction: <R>(fn: (client: PoolClient) => Promise<R>) => Promise<R>,
  hold: (client: PoolClient) => Promise<unknown>,
  park: () => Promise<P>,
  act: () => Promise<T>,
  patienceMs: number = LOCK_PATIENCE_MS,
): Promise<{
  parkedSeen: boolean;
  waited: boolean;
  parked: PromiseSettledResult<P>;
  outcome: PromiseSettledResult<T> | undefined;
}> {
  const held = await holdTransaction(inTransaction, hold);
  const parking = settled(park());
  const giveUp = { set: false };
  let parkedSeen = false;
  let acting: Promise<PromiseSettledResult<T>> | undefined;
  let waited = false;
  try {
    const parkedPid = await Promise.race([
      parking.then(() => null),
      waitForBackendBlockedBy(adminPool, held.pid, patienceMs, giveUp),
    ]);
    if (parkedPid !== null) {
      parkedSeen = true;
      const running = settled(act());
      acting = running;
      waited = await Promise.race([
        running.then(() => false),
        waitUntilBlockedBy(adminPool, parkedPid, patienceMs, giveUp),
      ]);
    }
  } finally {
    giveUp.set = true;
    held.release();
  }
  await held.done;
  return {
    parkedSeen,
    waited,
    parked: await parking,
    outcome: acting === undefined ? undefined : await acting,
  };
}
