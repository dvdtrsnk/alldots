import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg, { type Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { handleCalendarAccountSyncSweepTask } from "../calendar/sync/calendarAccountSyncJob.js";
import { handleCalendarPushChannelsSweepTask } from "../calendar/sync/calendarPushChannelsJob.js";
import { createMailLiveSyncRoot, createNoopMailLiveSyncLifecycleFactory } from "../mail/mailLiveSyncRoot.js";
import { handleMailAccountSyncSweepTask } from "../mail/mailSyncJob.js";
import { handleObservabilityCheckSystemTask } from "../observability/observabilityCheckSystem.js";
import { createTestTenant, getTenantZeroId, getTestPool, resetDatabase } from "../testSupport/testDb.js";

// A space has no mail or calendar account, so the periodic work on accounts enters none.

/** The `app.tenant_id` of every scope that any client of this process set while `work` ran. */
async function tenantsEntered(work: () => Promise<unknown>): Promise<Set<string>> {
  const entered = new Set<string>();
  const query: unknown = Reflect.get(pg.Client.prototype, "query");
  if (typeof query !== "function") throw new Error("pg.Client has no query method");
  const spy = vi.spyOn(pg.Client.prototype, "query");
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const [text, values] = args;
    if (typeof text === "string" && text.includes("set_config('app.tenant_id'")) {
      entered.add(String((values as unknown[])[0]));
    }
    return Reflect.apply(query, this, args) as never;
  });
  try {
    await work();
    return entered;
  } finally {
    spy.mockRestore();
  }
}

describe("periodic work on accounts", () => {
  let pool: Pool;
  let spaceId: string;

  beforeAll(async () => {
    pool = getTestPool();
    await resetDatabase(pool);
    spaceId = await createTestTenant(pool, { kind: "space" });
  });

  afterAll(async () => {
    await pool.end();
  });

  it.each([
    { job: "the mail account sweep", run: () => handleMailAccountSyncSweepTask(pool) },
    { job: "the calendar account sweep", run: () => handleCalendarAccountSyncSweepTask(pool) },
    { job: "the calendar push sweep", run: () => handleCalendarPushChannelsSweepTask(pool) },
    {
      job: "the discovery of the live mail sync",
      run: async () => {
        const root = createMailLiveSyncRoot(pool, createNoopMailLiveSyncLifecycleFactory(pool));
        await root.reconcileOnce();
        await root.stop();
      },
    },
    {
      job: "the observability check",
      // Its global families read tables this database does not install; the mailbox checks run either way.
      run: () =>
        runAsSystem("test", () => handleObservabilityCheckSystemTask(pool, { job: { id: randomUUID() } })).catch(
          (error: unknown) => {
            if (!(error instanceof AggregateError)) throw error;
          },
        ),
    },
  ])("$job enters the personal tenant and no space", async ({ run }) => {
    const entered = await tenantsEntered(run);
    expect(entered).toContain(getTenantZeroId());
    expect(entered).not.toContain(spaceId);
  });
});
