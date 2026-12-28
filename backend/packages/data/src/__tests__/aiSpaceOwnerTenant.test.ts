import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { getSpaceOwnerTenantId } from "../aiGateway/tenantAiBudgetsStore.js";
import {
  createRuntimeRolePool,
  createTestSpace,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";

let pool: Pool;
let sidePool: Pool;

describe("ai_space_owner_tenant", () => {
  beforeAll(async () => {
    pool = getTestPool();
    sidePool = await createRuntimeRolePool(pool, "alldots_side");
  });

  afterAll(async () => {
    await sidePool?.end();
    await pool?.end();
  });

  beforeEach(async () => {
    await resetDatabase(pool);
  });

  it("answers the personal tenant of the space's active owner to a role that cannot read memberships", async () => {
    const { tenantId: spaceId, ownerUserId } = await createTestSpace(pool);
    const { rows } = await pool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
      ownerUserId,
    ]);

    const answer = await runInTenant(spaceId, () => getSpaceOwnerTenantId(sidePool));

    expect(answer).toBe(rows[0]?.tenant_id);
    await expect(runInTenant(spaceId, () => sidePool.query("SELECT 1 FROM tenant_memberships"))).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("answers nothing for a personal tenant, and for a space without an active owner", async () => {
    const personal = await createTestTenant(pool);
    await createUser(pool, { email: `${randomUUID()}@example.test`, passwordHash: "unused", tenantId: personal });
    const { tenantId: spaceId } = await createTestSpace(pool);
    await pool.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1", [spaceId]);

    expect(await runInTenant(personal, () => getSpaceOwnerTenantId(sidePool))).toBeNull();
    expect(await runInTenant(spaceId, () => getSpaceOwnerTenantId(sidePool))).toBeNull();
  });

  it("is owned by alldots_router with no EXECUTE for PUBLIC and one for alldots_side", async () => {
    const { rows } = await pool.query<{ owner: string; public_execute: boolean; side: boolean }>(
      `SELECT pg_get_userbyid(proowner) AS owner,
              has_function_privilege('public', oid, 'EXECUTE') AS public_execute,
              has_function_privilege('alldots_side', oid, 'EXECUTE') AS side
         FROM pg_proc WHERE proname = 'ai_space_owner_tenant'`,
    );

    expect(rows).toEqual([{ owner: "alldots_router", public_execute: false, side: true }]);
  });
});
