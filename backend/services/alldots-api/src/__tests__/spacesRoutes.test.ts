import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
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
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// `GET /api/spaces` reads each space in its own scope, for a caller of a personal tenant that none of the space's rows
// belong to. A space is made by sharing a project only, so no route creates, changes or deletes one.

const PASSWORD = "s3cret-password";
const tmpBlobDir = join(tmpdir(), `alldots-test-blobs-${randomUUID()}`);

const noopMailer: PasswordResetMailer = {
  async sendPasswordResetEmail() {},
};

const moduleRegistry = await loadFullModuleRegistry();

// The tenancy logger is no part of the package's surface, so the module is loaded by its path.
const loggerPath = new URL("../../../../packages/data/src/tenancy/logger.ts", import.meta.url).href;
const { logger } = z
  .object({ logger: z.custom<{ error: (...args: unknown[]) => void }>((value) => typeof value === "object") })
  .parse(await import(loggerPath));

const spaceBody = z.strictObject({
  id: z.string(),
  role: z.string(),
  timezone: z.string(),
  name: z.string(),
  locale: z.string(),
  project: z.strictObject({ id: z.string(), name: z.string() }),
});
const listBody = z.object({ spaces: z.array(spaceBody) });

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

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(tmpBlobDir),
      maxFileSizeBytes: 10 * 1024 * 1024,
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

  const list = async (caller: Caller): Promise<z.infer<typeof spaceBody>[]> => {
    const response = await fetch(`${baseUrl}/api/spaces`, { headers: caller.headers });
    expect(response.status).toBe(200);
    return listBody.parse(await response.json()).spaces;
  };
  const sharedSpace = (ownerUserId: string, name: string) =>
    createSeededSpace(runtimePool, { ownerUserId, name, project: true });
  const addMember = (spaceId: string, userId: string, role: "editor" | "viewer", state: "active" | "left") =>
    adminPool.query("INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, $4)", [
      spaceId,
      userId,
      role,
      state,
    ]);

  describe("the routes a space made by hand had", () => {
    /** Everything a creation, a change, a deletion or an attach would write. */
    const written = async (): Promise<unknown> =>
      (
        await adminPool.query(
          `SELECT (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM tenants t) AS tenants,
                  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.tenant_id) FROM space_profiles p) AS profiles,
                  (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.tenant_id, m.user_id) FROM tenant_memberships m) AS members,
                  (SELECT count(*)::int FROM items) AS items,
                  (SELECT max(updated_at) FROM items) AS items_changed,
                  (SELECT count(*)::int FROM space_event_bindings) AS bindings`,
        )
      ).rows;

    it("answer 404 to an owner, a member and a stranger, and write nothing", async () => {
      const [owner, member, stranger] = [await newCaller("en"), await newCaller("en"), await newCaller("en")];
      const { spaceId, projectId } = await sharedSpace(owner.userId, "Family");
      await addMember(spaceId, member.userId, "editor", "active");
      const eventsDatabase = await adminPool.query<{ id: string }>(
        "SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'events'",
        [owner.tenantId],
      );
      const event = await adminPool.query<{ id: string }>(
        `INSERT INTO items (tenant_id, database_id, properties) VALUES ($1, $2, '{"name":"Lunch"}') RETURNING id`,
        [owner.tenantId, eventsDatabase.rows[0]?.id],
      );
      const requests: [string, string, unknown][] = [
        ["POST", "/api/spaces", { name: "Another" }],
        ["PATCH", `/api/spaces/${spaceId}`, { name: "Renamed", timezone: "Asia/Tokyo" }],
        ["DELETE", `/api/spaces/${spaceId}`, { name: "Family" }],
        ["POST", `/api/events/${event.rows[0]?.id}/attach-to-space`, { spaceId, projectId, privateDetails: false }],
      ];
      const before = await written();

      for (const [who, caller] of Object.entries({ owner, member, stranger })) {
        for (const [method, path, body] of requests) {
          const response = await fetch(`${baseUrl}${path}`, {
            method,
            headers: caller.headers,
            body: JSON.stringify(body),
          });
          expect([who, method, path, response.status]).toEqual([who, method, path, 404]);
        }
      }

      expect(await written()).toEqual(before);
    });
  });

  describe("GET /api/spaces", () => {
    it("lists the active spaces the caller is an active member of, by name, and no other tenant", async () => {
      const caller = await newCaller("cs");
      const stranger = await newCaller("en");
      const bravo = await sharedSpace(caller.userId, "bravo");
      const alpha = await sharedSpace(caller.userId, "Alpha");
      const strangers = await sharedSpace(stranger.userId, "Stranger's");
      const shared = await sharedSpace(stranger.userId, "Shared with me");
      const left = await sharedSpace(stranger.userId, "Left");
      await addMember(shared.spaceId, caller.userId, "editor", "active");
      await addMember(left.spaceId, caller.userId, "viewer", "left");
      const unfinished = await createTestTenant(adminPool, { kind: "space", status: "provisioning" });
      await adminPool.query(
        "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')",
        [unfinished, caller.userId],
      );

      const spaces = await list(caller);

      const listed = (space: { spaceId: string; projectId: string }, name: string, role: string, locale: string) => ({
        id: space.spaceId,
        role,
        timezone: "Europe/Prague",
        name,
        locale,
        project: { id: space.projectId, name },
      });
      expect(spaces).toEqual([
        listed(alpha, "Alpha", "owner", "cs"),
        listed(bravo, "bravo", "owner", "cs"),
        listed(shared, "Shared with me", "editor", "en"),
      ]);
      expect(spaces.map((space) => space.id)).not.toContain(strangers.spaceId);
      expect(spaces.map((space) => space.id)).not.toContain(caller.tenantId);
      expect(await list(stranger)).toHaveLength(3);
    });

    it("leaves out an active space without a project, logged by its id, and lists the others", async () => {
      const caller = await newCaller("en");
      const listed = await sharedSpace(caller.userId, "Listed");
      const bare = await createSeededSpace(runtimePool, { ownerUserId: caller.userId, name: "Bare" });
      const logged = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      try {
        expect((await list(caller)).map((space) => space.id)).toEqual([listed.spaceId]);
        expect(logged.mock.calls).toEqual([[expect.objectContaining({ spaceId: bare }), "Space summary unreadable"]]);
      } finally {
        logged.mockRestore();
      }
    });

    it("lists nothing for a user without spaces", async () => {
      expect(await list(await newCaller("en"))).toEqual([]);
    });
  });
});
