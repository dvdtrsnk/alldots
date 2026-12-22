import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import {
  SpaceTenantUserLookupError,
  createUser,
  getTenantKind,
  getTenantLocale,
  getTenantOwnerUserId,
  getTenantUserId,
  getTenantUserLocale,
} from "../auth/usersStore.js";
import { getAiUsageReport } from "../aiGateway/aiUsageReport.js";
import { tenantAllowsStdio } from "../mcp/stdioTransportPolicy.js";
import {
  createRuntimeRolePool,
  createTestSpace,
  createTestTenant,
  getTenantZeroId,
  getTestPool,
  resetDatabase,
} from "../testSupport/testDb.js";

let adminPool: Pool;
let pool: Pool;

beforeAll(async () => {
  adminPool = getTestPool();
  pool = await runInTenant(getTenantZeroId(), () => createRuntimeRolePool(adminPool, "alldots_data"));
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

beforeEach(async () => {
  await runInTenant(getTenantZeroId(), () => resetDatabase(adminPool));
});

describe("getTenantUserId / getTenantUserLocale (issue #1018)", () => {
  it("returns null with no scope even while tenant zero is the only tenant and has a user (strict, issue #1067)", async () => {
    const user = await runInTenant(getTenantZeroId(), () =>
      createUser(adminPool, {
        email: "zero@example.com",
        passwordHash: "x",
        locale: "en",
        tenantId: getTenantZeroId(),
      }),
    );
    expect(await getTenantUserId(pool)).toBeNull();
    expect(await getTenantUserLocale(pool)).toBeNull();
    expect(await runInTenant(getTenantZeroId(), () => getTenantUserId(pool))).toBe(user.id);
  });

  it("returns each tenant's own user and locale inside its scope, and null in a system scope", async () => {
    const tenantB = await runInTenant(getTenantZeroId(), () => createTestTenant(adminPool));
    const userA = await runInTenant(getTenantZeroId(), () =>
      createUser(adminPool, {
        email: "a@example.com",
        passwordHash: "x",
        locale: "en",
        tenantId: getTenantZeroId(),
      }),
    );
    const userB = await runInTenant(tenantB, () =>
      createUser(adminPool, {
        email: "b@example.com",
        passwordHash: "x",
        locale: "cs",
        tenantId: tenantB,
      }),
    );

    expect(await runInTenant(getTenantZeroId(), () => getTenantUserId(pool))).toBe(userA.id);
    expect(await runInTenant(getTenantZeroId(), () => getTenantUserLocale(pool))).toBe("en");
    expect(await runInTenant(tenantB, () => getTenantUserId(pool))).toBe(userB.id);
    expect(await runInTenant(tenantB, () => getTenantUserLocale(pool))).toBe("cs");
    expect(await runAsSystem("tenant user lookup test", () => getTenantUserId(pool))).toBeNull();
    expect(await runAsSystem("tenant user lookup test", () => getTenantUserLocale(pool))).toBeNull();
  });

  it("returns null for a tenant with no bound user, even when another tenant has one", async () => {
    const tenantB = await runInTenant(getTenantZeroId(), () => createTestTenant(adminPool));
    await runInTenant(getTenantZeroId(), () =>
      createUser(adminPool, { email: "a@example.com", passwordHash: "x", tenantId: getTenantZeroId() }),
    );

    expect(await runInTenant(tenantB, () => getTenantUserId(pool))).toBeNull();
    expect(await runInTenant(tenantB, () => getTenantUserLocale(pool))).toBeNull();
  });
});

describe("the tenant lookups in a personal tenant", () => {
  it("answers the kind, the user's locale and the user as the owner, and null outside a tenant scope", async () => {
    const user = await runInTenant(getTenantZeroId(), () =>
      createUser(adminPool, {
        email: "zero@example.com",
        passwordHash: "x",
        locale: "en",
        tenantId: getTenantZeroId(),
      }),
    );

    expect(await runInTenant(getTenantZeroId(), () => getTenantKind(pool))).toBe("personal");
    expect(await runInTenant(getTenantZeroId(), () => getTenantLocale(pool))).toBe("en");
    expect(await runInTenant(getTenantZeroId(), () => getTenantOwnerUserId(pool))).toBe(user.id);
    const system = <T>(fn: () => Promise<T>) => runAsSystem("tenant lookup test", fn);
    expect(await system(() => getTenantKind(pool))).toBeNull();
    expect(await system(() => getTenantLocale(pool))).toBeNull();
    expect(await system(() => getTenantOwnerUserId(pool))).toBeNull();
  });

  it("answers null for the locale and the owner of a tenant without a user", async () => {
    const tenantB = await runInTenant(getTenantZeroId(), () => createTestTenant(adminPool));

    expect(await runInTenant(tenantB, () => getTenantKind(pool))).toBe("personal");
    expect(await runInTenant(tenantB, () => getTenantLocale(pool))).toBeNull();
    expect(await runInTenant(tenantB, () => getTenantOwnerUserId(pool))).toBeNull();
  });
});

describe("the tenant lookups in a space tenant", () => {
  let space: { tenantId: string; ownerUserId: string };

  beforeEach(async () => {
    space = await createTestSpace(adminPool, { locale: "en" });
  });

  it("answers the kind, the profile locale and the active owner", async () => {
    expect(await runInTenant(space.tenantId, () => getTenantKind(pool))).toBe("space");
    expect(await runInTenant(space.tenantId, () => getTenantLocale(pool))).toBe("en");
    expect(await runInTenant(space.tenantId, () => getTenantOwnerUserId(pool))).toBe(space.ownerUserId);
  });

  it("answers the locale of each space's own profile", async () => {
    const czech = await createTestSpace(adminPool, { locale: "cs" });

    expect(await runInTenant(czech.tenantId, () => getTenantLocale(pool))).toBe("cs");
    expect(await runInTenant(space.tenantId, () => getTenantLocale(pool))).toBe("en");
  });

  it("follows an ownership change", async () => {
    const successor = await createTestSpace(adminPool);
    // The ownership transfer has no production writer yet.
    await adminPool.query(
      "UPDATE tenant_memberships SET state = 'removed', state_changed_at = now() WHERE tenant_id = $1 AND user_id = $2",
      [space.tenantId, space.ownerUserId],
    );
    await adminPool.query(
      "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')",
      [space.tenantId, successor.ownerUserId],
    );

    expect(await runInTenant(space.tenantId, () => getTenantOwnerUserId(pool))).toBe(successor.ownerUserId);
  });

  it("has no owner while the owner membership is not active", async () => {
    await adminPool.query(
      "UPDATE tenant_memberships SET state = 'left', state_changed_at = now() WHERE tenant_id = $1",
      [space.tenantId],
    );

    expect(await runInTenant(space.tenantId, () => getTenantOwnerUserId(pool))).toBeNull();
  });

  it("allows a stdio MCP server to nobody, its owner included", async () => {
    expect(await runInTenant(space.tenantId, () => tenantAllowsStdio(pool))).toBe(false);
    expect(await runInTenant(space.tenantId, () => tenantAllowsStdio(pool, space.ownerUserId))).toBe(false);
  });

  it.each([
    ["getTenantUserId", (client: Pool) => getTenantUserId(client)],
    ["getTenantUserLocale", (client: Pool) => getTenantUserLocale(client)],
    ["getAiUsageReport", (client: Pool) => getAiUsageReport(client, { from: "2026-12-01", to: "2026-12-02" })],
  ])("fails %s with a plain SpaceTenantUserLookupError", async (_name, lookup) => {
    const error: unknown = await runInTenant(space.tenantId, () => lookup(pool)).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SpaceTenantUserLookupError);
    expect(Object.getPrototypeOf(SpaceTenantUserLookupError.prototype)).toBe(Error.prototype);
  });
});
