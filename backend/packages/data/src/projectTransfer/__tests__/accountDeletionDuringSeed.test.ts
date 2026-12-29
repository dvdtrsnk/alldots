import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runAsSystem, runDetachedAsSystem } from "@alldots/shared";
import { createSession, markSessionReauthenticated } from "../../auth/sessionsStore.js";
import { withTransaction } from "../../db/pool.js";
import { deleteOwnAccount } from "../../tenancy/deleteAccount.js";
import { backendPid, waitForBackendBlockedBy } from "../../testSupport/lockWaits.js";
import { beforeStatementsAfter } from "../../testSupport/lostConnection.js";
import { newShareOwner, tenantStatus } from "../../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { createSeededSpace } from "../../testSupport/spaceFixtures.js";

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

it("fails the creation of a space whose seed the deletion of the account waited for", async () => {
  const { userId, tenantId } = await newShareOwner(adminPool, pool);
  const session = await createSession(adminPool, {
    userId,
    tokenHash: randomUUID(),
    platform: "web",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  await runAsSystem("test", () =>
    withTransaction(adminPool, (client) => markSessionReauthenticated(client, { userId, sessionId: session.id })),
  );
  let deletion: Promise<void> | undefined;
  const seeding = beforeStatementsAfter(pool, "pg_advisory_xact_lock($1, hashtext($2))", async (statement, client) => {
    // The first statement after the seed's lock is the one that takes the space's row.
    if (deletion !== undefined || statement.includes("FOR SHARE")) return;
    deletion = runDetachedAsSystem("test", () => deleteOwnAccount(pool, { userId, tenantId, sessionId: session.id }));
    await waitForBackendBlockedBy(adminPool, await backendPid(client));
  });
  // The deletion waits for the row before the activation asks for it, and here it always gets it first.
  const creating = beforeStatementsAfter(seeding, "app.tenant_id", async (statement) => {
    if (statement.startsWith("SELECT status FROM tenants")) await deletion;
  });

  await expect(createSeededSpace(creating, { ownerUserId: userId, name: "Home" })).rejects.toThrow(
    /^provisionTenant: .* is deleting$/,
  );
  await deletion;

  const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM tenants WHERE kind = 'space'");
  expect(rows).toHaveLength(1);
  expect(await tenantStatus(adminPool, rows[0]?.id ?? "")).toBe("deleting");
  expect(await tenantStatus(adminPool, tenantId)).toBe("deleting");
});
