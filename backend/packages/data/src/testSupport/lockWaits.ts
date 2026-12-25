import type { Pool } from "pg";
import { vi } from "vitest";
import type { Queryable } from "../db/pool.js";

/**
 * Observing lock waits from a test. One Postgres server serves every worker's database, and a worker whose next file
 * waits for the clone lock or the cluster lock (`workerDatabase.ts`) shows up in `pg_locks` like any other waiter. A
 * bare `count(*) FROM pg_locks WHERE NOT granted` counts those waits too: a test that waits for "one blocked backend"
 * can be answered by a backend that is not the one under test, goes on before its own backend has blocked, and never
 * gets the interleaving it needs. These helpers look at the connected database only.
 */

const WAIT_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 25;

/** The pid of the backend serving `client`: pass a checked-out client, since a pool may answer from another one. */
export async function backendPid(client: Queryable): Promise<number> {
  const { rows } = await client.query<{ pid: number }>("SELECT pg_backend_pid()::int AS pid");
  const row = rows[0];
  if (row === undefined) throw new Error("pg_backend_pid() returned no row");
  return row.pid;
}

/** How many backends of the connected database wait for a lock right now; other databases do not count. */
export async function countBackendsWaitingForLock(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ waiting: number }>(
    `SELECT count(DISTINCT l.pid)::int AS waiting FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND a.datname = current_database()`,
  );
  const row = rows[0];
  if (row === undefined) throw new Error("the lock wait count returned no row");
  return row.waiting;
}

/**
 * Resolves with the pid of the one backend of the connected database that waits for a lock the backend `blockerPid`
 * holds, once there is one. Backends in `excluding` are not candidates, so a step that follows another can name the
 * backends it already accounted for. Rejects after 20 s, also when two backends qualify: the step then does not
 * single one out.
 */
export async function waitForBackendBlockedBy(
  db: Queryable,
  blockerPid: number,
  { excluding = [] }: { excluding?: readonly number[] } = {},
): Promise<number> {
  return vi.waitFor(
    async () => {
      const { rows } = await db.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> ALL($2::int[]) AND $1::int = ANY(pg_blocking_pids(pid))`,
        [blockerPid, [...excluding]],
      );
      const [blocked, ...rest] = rows;
      if (blocked === undefined) throw new Error(`No backend waits for a lock backend ${blockerPid} holds`);
      if (rest.length > 0) {
        throw new Error(
          `${rows.length} backends wait for a lock backend ${blockerPid} holds: ${rows.map((row) => row.pid).join(", ")}`,
        );
      }
      return blocked.pid;
    },
    { timeout: WAIT_TIMEOUT_MS, interval: POLL_INTERVAL_MS },
  );
}

/** A transaction that stops every write to one table, and no read, until `release()`. */
export interface HeldTable {
  /** What a waiting write is blocked by. */
  pid: number;
  release: () => Promise<void>;
}

/** The names are fixed here because `holdTableWrites` puts one into its statement. */
type HoldableTable =
  | "agent_guidance_drift_findings"
  | "approval_requests"
  | "notifications"
  | "project_mcp_grants"
  | "semp_messages"
  | "tenant_app_modules";

export async function holdTableWrites(admin: Pool, table: HoldableTable): Promise<HeldTable> {
  const client = await admin.connect();
  let held = true;
  const release = async (): Promise<void> => {
    if (!held) return;
    held = false;
    try {
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  };
  try {
    await client.query("BEGIN");
    await client.query(`LOCK TABLE ${table} IN SHARE MODE`);
    return { pid: await backendPid(client), release };
  } catch (error) {
    await release();
    throw error;
  }
}
