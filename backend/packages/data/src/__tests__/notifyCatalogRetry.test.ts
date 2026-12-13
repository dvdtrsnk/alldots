import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { ModuleCatalogs } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";

const loadModuleCatalogs = vi.hoisted(() => vi.fn<(modulePath: string) => Promise<ModuleCatalogs>>());

vi.mock("@alldots/module-registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alldots/module-registry")>();
  loadModuleCatalogs.mockImplementation(actual.loadModuleCatalogs);
  return { ...actual, loadModuleCatalogs };
});

import { getTenantZeroId, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { withTransaction } from "../db/pool.js";
import { createUser } from "../auth/usersStore.js";
import { hashPassword } from "../auth/passwordHash.js";
import { writeNotification } from "../notifications/notify.js";

let pool: Pool;

describe("writeNotification catalog loading", () => {
  beforeEach(async () => {
    pool ??= getTestPool();
    await resetDatabase(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("retries the catalog load after a failed one instead of failing every later notification", async () => {
    const user = await createUser(pool, {
      email: "catalog-retry@example.test",
      passwordHash: await hashPassword("s3cret-password"),
      locale: "en",
      tenantId: getTenantZeroId(),
    });
    const write = () =>
      runInTenant(getTenantZeroId(), () =>
        withTransaction(pool, (client) =>
          writeNotification(client, {
            userId: user.id,
            kind: "heartbeat_error",
            titleParams: { name: "Daily digest" },
            linkHref: null,
            sourceTable: "project_heartbeats",
            sourceId: "hb-retry",
            transitionInstance: "job-1",
          }),
        ),
      );
    loadModuleCatalogs.mockRejectedValueOnce(new Error("catalog unreadable"));

    await expect(write()).rejects.toThrow("catalog unreadable");
    await write();

    const { rows } = await pool.query<{ title: string }>(`SELECT title FROM notifications WHERE source_id = $1`, [
      "hb-retry",
    ]);
    expect(rows).toEqual([{ title: 'Heartbeat "Daily digest" failed' }]);
  });
});
