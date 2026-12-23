import { createServer, request, type Server } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createSpace,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { logger } from "../logger.js";

// A member's calendar feed link of a space, through the real dispatcher on a runtime role pool: making it, reading the
// feed by its token with no session, and that every ended link answers like an unknown one.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const linkBody = z.object({ path: z.string(), createdAt: z.string() });
const statusBody = z.object({ active: z.boolean(), createdAt: z.string().nullable() });
/** Inside the window the feed holds, whenever the test runs. */
const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

/** What a feed answer is, without what differs per request. */
async function shapeOf(response: Response): Promise<{ status: number; body: string; headers: [string, string][] }> {
  return {
    status: response.status,
    body: await response.text(),
    headers: [...response.headers].filter(([name]) => !["date", "content-length", "retry-after"].includes(name)),
  };
}

describe("a space calendar feed over HTTP", () => {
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
      appBaseUrl: "https://alldots.example.test",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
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

  async function newCaller(role: "admin" | "member" = "member"): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, { tenantId, email, passwordHash: await hashPassword(PASSWORD), role });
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

  const call = (caller: Caller | null, method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: caller?.headers ?? {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** A space with an editor and a viewer next to its owner. */
  async function newSpace(): Promise<{ id: string; owner: Caller; editor: Caller; viewer: Caller }> {
    const [owner, editor, viewer] = [await newCaller(), await newCaller(), await newCaller()];
    const id = await createSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    for (const [member, role] of [
      [editor, "editor"],
      [viewer, "viewer"],
    ] as const) {
      expect(
        (await call(owner, "POST", `/api/spaces/${id}/invitations`, { email: await emailOf(member), role })).status,
      ).toBe(202);
      const offers = z
        .object({ invitations: z.array(z.object({ id: z.string() })) })
        .parse(await (await call(member, "GET", "/api/space-invitations")).json());
      expect((await call(member, "POST", `/api/space-invitations/${offers.invitations[0]?.id}/accept`)).status).toBe(
        200,
      );
    }
    return { id, owner, editor, viewer };
  }

  async function emailOf(caller: Caller): Promise<string> {
    const { rows } = await adminPool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [caller.userId]);
    return rows[0]!.email;
  }

  const linkPath = (spaceId: string): string => `/api/spaces/${spaceId}/api/calendar/feed-link`;

  async function makeLink(spaceId: string, member: Caller): Promise<string> {
    const response = await call(member, "POST", linkPath(spaceId), {});
    expect(response.status).toBe(200);
    return linkBody.parse(await response.json()).path;
  }

  async function addEvent(spaceId: string, member: Caller, properties: Record<string, unknown>): Promise<void> {
    const databases = databaseList.parse(
      await (await call(member, "GET", `/api/spaces/${spaceId}/api/databases`)).json(),
    );
    const events = databases.databases.find((database) => database.key === "events");
    const created = await call(member, "POST", `/api/spaces/${spaceId}/api/databases/${events?.id}/items`, {
      properties,
    });
    expect(created.status).toBe(201);
  }

  it("lets an editor and a viewer each make a link, report it and read the feed with no session", async () => {
    const space = await newSpace();
    await addEvent(space.id, space.owner, { name: "Dinner", date: nextWeek, timeFrom: "19:00" });

    for (const member of [space.editor, space.viewer]) {
      const before = await call(member, "GET", linkPath(space.id));
      expect(statusBody.parse(await before.json())).toEqual({ active: false, createdAt: null });

      const path = await makeLink(space.id, member);
      expect(path).toMatch(/^\/api\/calendar\/feeds\/[A-Za-z0-9_-]{43}$/);
      const after = await call(member, "GET", linkPath(space.id));
      expect(statusBody.parse(await after.json())).toEqual({ active: true, createdAt: expect.any(String) });

      const feed = await call(null, "GET", path);
      expect(feed.status).toBe(200);
      expect(feed.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
      expect(feed.headers.get("cache-control")).toBe("no-store");
      const text = await feed.text();
      expect(text.match(/^SUMMARY:.*$/gm)).toEqual(["SUMMARY:Dinner"]);
      expect(text).toMatch(/^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
    }
  });

  it("answers an old, a revoked, an unknown, a malformed and an ended token the same 404, a replaced one included", async () => {
    const space = await newSpace();
    const [replaced, revoked, left, removed] = [space.editor, space.viewer, await newCaller(), await newCaller()];
    for (const joiner of [left, removed]) {
      const email = await emailOf(joiner);
      await call(space.owner, "POST", `/api/spaces/${space.id}/invitations`, { email, role: "editor" });
      const offers = z
        .object({ invitations: z.array(z.object({ id: z.string() })) })
        .parse(await (await call(joiner, "GET", "/api/space-invitations")).json());
      await call(joiner, "POST", `/api/space-invitations/${offers.invitations[0]?.id}/accept`);
    }
    const oldPath = await makeLink(space.id, replaced);
    const newPath = await makeLink(space.id, replaced);
    const revokedPath = await makeLink(space.id, revoked);
    expect((await call(revoked, "DELETE", linkPath(space.id))).status).toBe(204);
    const leftPath = await makeLink(space.id, left);
    const removedPath = await makeLink(space.id, removed);
    expect((await call(left, "POST", `/api/spaces/${space.id}/leave`)).status).toBe(200);
    expect((await call(space.owner, "POST", `/api/spaces/${space.id}/members/${removed.userId}/remove`)).status).toBe(
      200,
    );

    const unknown = await shapeOf(
      await call(null, "GET", `/api/calendar/feeds/${randomBytes(32).toString("base64url")}`),
    );
    expect(unknown.status).toBe(404);
    for (const path of [
      oldPath,
      revokedPath,
      leftPath,
      removedPath,
      "/api/calendar/feeds/short",
      `/api/calendar/feeds/${randomUUID()}`,
    ]) {
      expect([path, await shapeOf(await call(null, "GET", path))]).toEqual([path, unknown]);
    }
    expect((await call(null, "GET", newPath)).status).toBe(200);
  });

  it("answers a suspended member's link like an unknown token until the account is reactivated", async () => {
    const space = await newSpace();
    const admin = await newCaller("admin");
    const suspended = space.viewer;
    await addEvent(space.id, space.owner, { name: "Dinner", date: nextWeek, timeFrom: "19:00" });
    const suspendedPath = await makeLink(space.id, suspended);
    const otherPaths = [await makeLink(space.id, space.owner), await makeLink(space.id, space.editor)];
    const readSummaries = async (path: string): Promise<string[] | null> => {
      const feed = await call(null, "GET", path);
      expect([path, feed.status]).toEqual([path, 200]);
      return (await feed.text()).match(/^SUMMARY:.*$/gm);
    };
    for (const path of [suspendedPath, ...otherPaths]) expect(await readSummaries(path)).toEqual(["SUMMARY:Dinner"]);
    const unknown = await shapeOf(
      await call(null, "GET", `/api/calendar/feeds/${randomBytes(32).toString("base64url")}`),
    );
    expect(unknown.status).toBe(404);

    expect((await call(admin, "POST", `/api/admin/accounts/${suspended.userId}/suspend`)).status).toBe(200);

    expect(await shapeOf(await call(null, "GET", suspendedPath))).toEqual(unknown);
    await addEvent(space.id, space.owner, { name: "Lunch", date: nextWeek, timeFrom: "20:00" });
    expect(await shapeOf(await call(null, "GET", suspendedPath))).toEqual(unknown);
    for (const path of otherPaths) expect(await readSummaries(path)).toEqual(["SUMMARY:Dinner", "SUMMARY:Lunch"]);

    expect((await call(admin, "POST", `/api/admin/accounts/${suspended.userId}/reactivate`)).status).toBe(200);
    expect(await readSummaries(suspendedPath)).toEqual(["SUMMARY:Dinner", "SUMMARY:Lunch"]);
  });

  it("answers 404 to a method other than GET", async () => {
    const space = await newSpace();
    const path = await makeLink(space.id, space.editor);

    for (const method of ["POST", "PUT", "DELETE"]) {
      expect([method, (await call(null, method, path)).status]).toEqual([method, 404]);
    }
  });

  describe("the log of a request refused for its origin", () => {
    const spaceId = randomUUID();
    /** `token` with the character at `index` percent-encoded. */
    const encodedAt = (token: string, index: number): string =>
      `${token.slice(0, index)}%${token.charCodeAt(index).toString(16)}${token.slice(index + 1)}`;

    /** The path the log holds of a `POST` to `target` from another origin. */
    async function loggedPath(target: string): Promise<unknown> {
      const warn = vi.spyOn(logger, "warn");
      try {
        // `fetch` would resolve `//` in the target; the client sends it as it is.
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const url = new URL(baseUrl);
          const outgoing = request(
            {
              host: url.hostname,
              port: url.port,
              path: target,
              method: "POST",
              headers: { Origin: "https://elsewhere.example" },
            },
            (response) => {
              response.resume();
              response.on("end", () => resolve(response.statusCode));
            },
          );
          outgoing.on("error", reject);
          outgoing.end();
        });
        expect(status).toBe(403);
        expect(warn.mock.calls).toEqual([[{ method: "POST", path: expect.any(String) }, "origin_not_allowed"]]);
        return z.object({ path: z.string() }).parse(warn.mock.calls[0]?.[0]).path;
      } finally {
        warn.mockRestore();
      }
    }

    it.each([
      { prefix: "/api/calendar/feeds/", logged: "/api/calendar/feeds/[token]" },
      // A target that starts with two slashes names a host, so its first segment is no part of the path.
      { prefix: "//api/calendar/feeds/", logged: "/calendar/feeds/[token]" },
      { prefix: "/api//calendar/feeds/", logged: "/api//calendar/feeds/[token]" },
      { prefix: "/API/calendar/feeds/", logged: "/API/calendar/feeds/[token]" },
      {
        prefix: `/api/spaces/${spaceId}/api/calendar/feeds/`,
        logged: `/api/spaces/${spaceId}/api/calendar/feeds/[token]`,
      },
    ])("holds no part of the token of $prefix", async ({ prefix, logged }) => {
      const space = await newSpace();
      const token = (await makeLink(space.id, space.editor)).slice("/api/calendar/feeds/".length);
      expect(token).toHaveLength(43);

      for (const spelling of [token, encodedAt(token, 0), encodedAt(token, 21), encodedAt(token, 42)])
        expect(await loggedPath(`${prefix}${spelling}?x=1`)).toBe(logged);
    });

    it("holds a path with ids as it was sent", async () => {
      const path = `/api/spaces/${spaceId}/api/databases/${randomUUID()}/items/${randomUUID()}`;

      expect(await loggedPath(path)).toBe(path);
    });
  });

  it("is refused after the limit of reads of one token, while another token still reads", async () => {
    const space = await newSpace();
    const limited = await makeLink(space.id, space.editor);
    const other = await makeLink(space.id, space.viewer);

    const statuses: number[] = [];
    for (let read = 0; read < 31; read += 1) statuses.push((await call(null, "GET", limited)).status);
    const refused = await call(null, "GET", limited);

    expect(statuses.slice(0, 30)).toEqual(Array<number>(30).fill(200));
    expect(statuses[30]).toBe(429);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call(null, "GET", other)).status).toBe(200);
  });

  it("answers 404 in the personal form of the link routes and in no space for a stranger", async () => {
    const space = await newSpace();
    const stranger = await newCaller();

    for (const method of ["GET", "POST", "DELETE"]) {
      expect([
        method,
        (await call(space.owner, method, "/api/calendar/feed-link", method === "POST" ? {} : undefined)).status,
      ]).toEqual([method, 404]);
      expect([
        method,
        (await call(stranger, method, linkPath(space.id), method === "POST" ? {} : undefined)).status,
      ]).toEqual([method, 404]);
    }
    const { rows } = await adminPool.query<{ n: string }>(
      "SELECT count(*) AS n FROM space_calendar_feeds WHERE tenant_id = $1",
      [space.id],
    );
    expect(rows[0]?.n).toBe("0");
  });
});
