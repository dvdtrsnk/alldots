import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../db/pool.js";
import { backendPid } from "./lockWaits.js";

/** A transaction that ran its write and stays open, with its locks held, until `release()`. */
export interface HeldTransaction {
  /** The backend serving the transaction: what a waiting write is blocked by. */
  pid: number;
  release: () => void;
  /** Settles when the transaction ended; rejects with what it threw. */
  done: Promise<void>;
}

/**
 * Runs `work` in a transaction opened through `runInTenant` (the tenant's scope) and keeps it open afterwards, so a test
 * can start a second write that has to wait for the locks the first one holds.
 */
export async function holdTransaction(
  runInTenant: <T>(fn: () => Promise<T>) => Promise<T>,
  pool: Pool,
  work: (client: PoolClient) => Promise<unknown>,
): Promise<HeldTransaction> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markHeld: (pid: number) => void = () => {};
  const held = new Promise<number>((resolve) => {
    markHeld = resolve;
  });
  const done = runInTenant(() =>
    withTransaction(pool, async (client) => {
      await work(client);
      markHeld(await backendPid(client));
      await gate;
    }),
  );
  // A write that fails before it is held ends `done` with its error.
  const pid = await Promise.race([
    held,
    done.then(() => {
      throw new Error("The transaction ended before it was held");
    }),
  ]);
  return { pid, release, done };
}

/** What a settled write turned out to be: the error it threw, or `"committed"`. */
export function outcomeOf(write: Promise<unknown>): Promise<unknown> {
  return write.then(
    () => "committed",
    (error: unknown) => error,
  );
}
