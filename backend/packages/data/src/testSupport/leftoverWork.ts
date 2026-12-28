import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";

const LOOK_INTERVAL_MS = 25;
/** A body between two of its transactions shows no work for a moment, so one look that finds nothing proves nothing. */
const QUIET_LOOKS = 5;

interface LeftoverWork {
  pid: number;
  state: string;
  query: string;
}

/** Signals every other client backend of the connected database that is not idle, and returns what each one ran. */
async function signalLeftoverWork(client: pg.Client): Promise<LeftoverWork[]> {
  const { rows } = await client.query<LeftoverWork>(
    `WITH work AS MATERIALIZED (
       SELECT pid, state, query FROM pg_stat_activity
        WHERE datname = current_database() AND backend_type = 'client backend'
          AND pid <> pg_backend_pid() AND state <> 'idle')
     SELECT pid, state, query,
            CASE WHEN state LIKE 'idle in transaction%' THEN pg_terminate_backend(pid) ELSE pg_cancel_backend(pid) END
       FROM work`,
  );
  return rows;
}

function describeWork({ pid, state, query }: LeftoverWork): string {
  return `backend ${pid} (${state}): ${query.replace(/\s+/g, " ").trim().slice(0, 200)}`;
}

/**
 * Ends what the body of a failed test still runs in the database of `databaseUrl`. vitest reports a test that passed
 * its limit but cannot stop its body, whose locks and rows would reach the next test. A running statement is cancelled,
 * so the body's `await` throws and its transaction rolls back; a session idle in a transaction is terminated. Idle
 * sessions (the file's pools, queue worker and listeners) and other databases are left alone. Rejects when work is
 * still found after `deadlineMs`.
 */
export async function endLeftoverWork(databaseUrl: string, { deadlineMs = 10_000 } = {}): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const deadline = Date.now() + deadlineMs;
    const reported = new Set<string>();
    for (let quietLooks = 0; quietLooks < QUIET_LOOKS;) {
      const work = (await signalLeftoverWork(client)).map(describeWork);
      for (const entry of work.filter((candidate) => !reported.has(candidate))) {
        reported.add(entry);
        console.warn(`Ended work a failed test left behind: ${entry}`);
      }
      if (work.length > 0 && Date.now() >= deadline) {
        throw new Error(`Work of the failed test still runs after ${deadlineMs} ms: ${work.join("; ")}`);
      }
      quietLooks = work.length > 0 ? 0 : quietLooks + 1;
      await sleep(LOOK_INTERVAL_MS);
    }
  } finally {
    // A failed disconnect must not replace the error that names the leftover work.
    await client.end().catch((error: unknown) => {
      console.warn("Closing the connection that ended a failed test's work failed", error);
    });
  }
}
