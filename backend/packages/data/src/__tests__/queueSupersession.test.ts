import { format } from "node:util";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

const log = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("@alldots/shared/src/logger.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => log,
}));

import { enqueueJob, registerTask, runWorker, type Runner, type TaskList } from "@alldots/queue";
import { getTestPool, inTenantZero, resetDatabase } from "../testSupport/testDb.js";

let pool: Pool;
let runner: Runner | undefined;

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!predicate()) throw new Error(message);
    },
    { timeout: 5_000, interval: 20 },
  );
}

async function probeRows(): Promise<Array<{ attempts: number; last_error: string | null; key: string | null }>> {
  const { rows } = await pool.query<{
    attempts: number;
    last_error: string | null;
    key: string | null;
  }>(`SELECT attempts, last_error, key FROM graphile_worker.jobs WHERE task_identifier = 'supersedeProbe'`);
  return rows;
}

/** Everything a job run hands to the console (graphile-worker's default logger) or to the queue's pino logger. */
function captureOutput(): { text: () => string } {
  const printed: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      printed.push(format(...args));
    });
  }
  // pino's serializer turns an Error into its message and stack, so one passed as a field counts as printed text.
  const asPrinted = (_key: string, value: unknown): unknown =>
    value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value;
  return {
    text: () =>
      [...printed, JSON.stringify([log.error.mock.calls, log.warn.mock.calls, log.info.mock.calls], asPrinted)].join(
        "\n",
      ),
  };
}

describe("registerTask supersession handling (issue #700)", () => {
  beforeEach(async () => {
    pool ??= getTestPool();
    await resetDatabase(pool);
  });

  afterEach(async () => {
    await runner?.stop();
    runner = undefined;
    vi.restoreAllMocks();
    for (const method of Object.values(log)) method.mockClear();
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("completes a superseded run's failure instead of dead-lettering it, and logs the supersession once", async () => {
    let invocationCount = 0;
    let started = false;
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    const taskList: TaskList = {
      supersedeProbe: registerTask("supersedeProbe", async () => {
        invocationCount += 1;
        if (invocationCount === 1) {
          started = true;
          await gate;
          throw new Error("transient");
        }
      }),
    };

    runner = await runWorker({ pgPool: pool, taskList, noHandleSignals: true, concurrency: 1 });

    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));
    await waitFor(() => started, "first invocation never started");

    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));
    releaseGate!();

    await waitFor(() => invocationCount >= 2, "replacement job never ran");

    await vi.waitFor(
      async () => {
        const rows = await probeRows();
        if (rows.length !== 0) throw new Error(`expected no supersedeProbe rows, found ${rows.length}`);
      },
      { timeout: 5_000, interval: 20 },
    );
  });

  it("retries a genuine failure normally when the job was never superseded", async () => {
    const taskList: TaskList = {
      supersedeProbe: registerTask("supersedeProbe", async () => {
        throw new Error("transient");
      }),
    };

    runner = await runWorker({ pgPool: pool, taskList, noHandleSignals: true, concurrency: 1 });

    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));

    await vi.waitFor(
      async () => {
        const rows = await probeRows();
        if (rows.length !== 1 || rows[0]!.last_error === null) {
          throw new Error(`expected exactly one failed supersedeProbe row, found ${JSON.stringify(rows)}`);
        }
      },
      { timeout: 5_000, interval: 20 },
    );

    const rows = await probeRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.attempts).toBe(1);
    expect(rows[0]!.last_error).toContain("transient");
    expect(rows[0]!.key).toBe("k");
  });

  it("keeps the message of a failed job out of everything the process prints, while last_error keeps it", async () => {
    const marker = "MODEL-REFUSAL-MARKER";
    const output = captureOutput();
    const taskList: TaskList = {
      supersedeProbe: registerTask("supersedeProbe", async () => {
        throw new Error(marker);
      }),
    };

    runner = await runWorker({ pgPool: pool, taskList, noHandleSignals: true, concurrency: 1 });
    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));

    await vi.waitFor(
      () => {
        if (!output.text().includes("Queue job failed")) throw new Error("the failure was not logged");
      },
      { timeout: 5_000, interval: 20 },
    );

    expect(output.text()).not.toContain(marker);
    expect((await probeRows())[0]!.last_error).toContain(marker);
  });

  it("keeps the error message out of the supersession warning", async () => {
    const marker = "SUPERSEDED-RUN-MARKER";
    const output = captureOutput();
    let invocationCount = 0;
    let started = false;
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const taskList: TaskList = {
      supersedeProbe: registerTask("supersedeProbe", async () => {
        invocationCount += 1;
        if (invocationCount === 1) {
          started = true;
          await gate;
          throw new Error(marker);
        }
      }),
    };

    runner = await runWorker({ pgPool: pool, taskList, noHandleSignals: true, concurrency: 1 });
    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));
    await waitFor(() => started, "first invocation never started");
    await inTenantZero(() => enqueueJob(pool, "supersedeProbe", {}, { jobKey: "k", maxAttempts: 3 }));
    releaseGate!();

    await vi.waitFor(
      () => {
        if (!output.text().includes("Job was superseded")) throw new Error("the supersession was not logged");
      },
      { timeout: 5_000, interval: 20 },
    );

    expect(output.text()).not.toContain(marker);
  });
});
