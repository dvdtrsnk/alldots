import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestSpace,
  createTestTenant,
  getTestPool,
  resetDatabase,
} from "@alldots/data/testSupport";
import {
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createClientIpThrottle, type ClientIpThrottle } from "../clientIpThrottle.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// `POST /api/spaces` seeds a new tenant and `GET /api/spaces` reads each space in its own scope, both for a caller of
// a personal tenant that none of the space's rows belong to.

const PASSWORD = "s3cret-password";
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

// The deploy seed is no part of the package's surface, so the module is loaded by its path.
const seedPath = new URL("../../../../packages/data/src/db/runSeed.ts", import.meta.url).href;
const { runSeed } = z
  .object({
    runSeed: z.custom<(pool: Pool) => Promise<{ tenantId: string }[]>>((value) => typeof value === "function"),
  })
  .parse(await import(seedPath));

const spaceBody = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  locale: z.string(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  timezone: z.string(),
});
const createdBody = z.object({ space: spaceBody });
const listBody = z.object({ spaces: z.array(spaceBody) });
const errorBody = z.object({ error: z.object({ code: z.string() }) });
const fieldErrorBody = z.object({ error: z.object({ code: z.string(), details: z.object({ field: z.string() }) }) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

describe("space routes", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let server: Server;
  let baseUrl: string;
  let throttle: ClientIpThrottle;

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    throttle = createClientIpThrottle();
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
      customRouteDependencies: { throttle },
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  /** A signed-in user of a provisioned personal tenant. */
  async function newCaller(locale: "cs" | "en"): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale,
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return {
      userId: user.id,
      tenantId,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    };
  }

  const post = (caller: Caller, body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/spaces`, { method: "POST", headers: caller.headers, body: JSON.stringify(body) });
  const list = async (caller: Caller): Promise<z.infer<typeof spaceBody>[]> => {
    const response = await fetch(`${baseUrl}/api/spaces`, { headers: caller.headers });
    expect(response.status).toBe(200);
    return listBody.parse(await response.json()).spaces;
  };
  const rename = (caller: Caller, spaceId: string, name: string): Promise<Response> =>
    fetch(`${baseUrl}/api/spaces/${spaceId}`, {
      method: "PATCH",
      headers: caller.headers,
      body: JSON.stringify({ name }),
    });
  const membershipCount = async (): Promise<number> =>
    (await adminPool.query<{ n: number }>("SELECT count(*)::int AS n FROM tenant_memberships")).rows[0]?.n ?? -1;
  const tenantCount = async (): Promise<number> =>
    (await adminPool.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants")).rows[0]?.n ?? -1;

  describe("POST /api/spaces", () => {
    it("creates an active space whose only member is the caller as owner, in their locale and time zone", async () => {
      const caller = await newCaller("en");
      // A raw write stands in for the owner having changed the time zone.
      await adminPool.query(
        `UPDATE items SET properties = jsonb_set(properties, '{timezone}', '"Asia/Tokyo"')
          WHERE tenant_id = $1 AND database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings')`,
        [caller.tenantId],
      );

      const response = await post(caller, { name: "Family" });

      expect(response.status).toBe(201);
      const { space } = createdBody.parse(await response.json());
      expect(space).toEqual({
        id: space.id,
        name: "Family",
        role: "owner",
        locale: "en",
        color: null,
        icon: null,
        timezone: "Asia/Tokyo",
      });
      const stored = await adminPool.query<{ status: string; kind: string }>(
        "SELECT status, kind FROM tenants WHERE id = $1",
        [space.id],
      );
      expect(stored.rows).toEqual([{ status: "active", kind: "space" }]);
      const members = await adminPool.query<{ user_id: string; role: string; state: string }>(
        "SELECT user_id, role, state FROM tenant_memberships WHERE tenant_id = $1",
        [space.id],
      );
      expect(members.rows).toEqual([{ user_id: caller.userId, role: "owner", state: "active" }]);
    });

    it.each([
      ["a blank name", { name: "  " }],
      ["a name of 121 characters", { name: "x".repeat(121) }],
      ["a body without a name", {}],
    ])("answers 400 validation_failed for %s and creates no tenant", async (_label, body) => {
      const caller = await newCaller("en");
      const tenants = await tenantCount();

      const response = await post(caller, body);

      expect(response.status).toBe(400);
      expect(errorBody.parse(await response.json()).error.code).toBe("validation_failed");
      expect(await tenantCount()).toBe(tenants);
    });

    it("refuses a name with a NUL character on creation and rename, and the deploy seed still runs", async () => {
      // The seed visits every tenant, so only those of this test may exist.
      await resetDatabase(adminPool);
      const caller = await newCaller("en");
      const spaceId = await createSeededSpace(runtimePool, { ownerUserId: caller.userId, name: "Family" });
      const before = [await tenantCount(), await membershipCount()];

      for (const response of [await post(caller, { name: "a\u0000b" }), await rename(caller, spaceId, "a\u0000b")]) {
        expect(response.status).toBe(400);
        expect(fieldErrorBody.parse(await response.json()).error).toMatchObject({
          code: "validation_failed",
          details: { field: "name" },
        });
      }

      expect([await tenantCount(), await membershipCount()]).toEqual(before);
      expect((await list(caller)).map(({ id, name }) => ({ id, name }))).toEqual([{ id: spaceId, name: "Family" }]);
      const seeded = await runSeed(runtimePool);
      expect(seeded.map((result) => result.tenantId)).toEqual(expect.arrayContaining([caller.tenantId, spaceId]));
    });

    it("accepts a non-ASCII name of exactly 120 characters on creation and rename", async () => {
      const caller = await newCaller("en");
      const created = await post(caller, { name: "ž".repeat(120) });
      expect(created.status).toBe(201);
      const { space } = createdBody.parse(await created.json());
      expect(space.name).toBe("ž".repeat(120));

      expect((await rename(caller, space.id, "😀".repeat(120))).status).toBe(200);

      expect((await list(caller)).map((listed) => listed.name)).toEqual(["😀".repeat(120)]);
    });

    it("answers 429 with Retry-After to the 21st request of a user in a day, and only to that user", async () => {
      const caller = await newCaller("en");
      const other = await newCaller("en");
      for (let i = 0; i < 19; i++) throttle.record("spaceCreate", caller.userId);

      const twentieth = await post(caller, { name: "Twentieth" });
      expect(twentieth.status).toBe(201);
      const tenants = await tenantCount();
      const refused = await post(caller, { name: "Twenty-first" });

      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(errorBody.parse(await refused.json()).error.code).toBe("rate_limited");
      expect(await tenantCount()).toBe(tenants);
      expect((await post(other, { name: "Fresh" })).status).toBe(201);
    });
  });

  describe("GET /api/spaces", () => {
    it("lists the active spaces the caller is an active member of, by name, and no other tenant", async () => {
      const caller = await newCaller("cs");
      const stranger = await newCaller("en");
      const bravo = await createSeededSpace(runtimePool, { ownerUserId: caller.userId, name: "bravo" });
      const alpha = await createSeededSpace(runtimePool, { ownerUserId: caller.userId, name: "Alpha" });
      const strangers = await createSeededSpace(runtimePool, { ownerUserId: stranger.userId, name: "Stranger's" });
      const shared = await createTestSpace(adminPool, { ownerUserId: stranger.userId, locale: "en" });
      const left = await createTestSpace(adminPool, { ownerUserId: stranger.userId, locale: "en" });
      await adminPool.query(
        `INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $3, 'editor', 'active'), ($2, $3, 'viewer', 'left')`,
        [shared.tenantId, left.tenantId, caller.userId],
      );
      await adminPool.query("UPDATE space_profiles SET name = 'Shared with me' WHERE tenant_id = $1", [
        shared.tenantId,
      ]);
      const unfinished = await createTestTenant(adminPool, { kind: "space", status: "provisioning" });
      await adminPool.query(
        "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')",
        [unfinished, caller.userId],
      );

      const spaces = await list(caller);

      expect(spaces.map(({ id, name, role, locale }) => ({ id, name, role, locale }))).toEqual([
        { id: alpha, name: "Alpha", role: "owner", locale: "cs" },
        { id: bravo, name: "bravo", role: "owner", locale: "cs" },
        { id: shared.tenantId, name: "Shared with me", role: "editor", locale: "en" },
      ]);
      expect(spaces.map((space) => space.id)).not.toContain(strangers);
      expect(spaces.map((space) => space.id)).not.toContain(caller.tenantId);
      expect(await list(stranger)).toHaveLength(3);
    });

    it("lists nothing for a user without spaces", async () => {
      expect(await list(await newCaller("en"))).toEqual([]);
    });
  });
});
