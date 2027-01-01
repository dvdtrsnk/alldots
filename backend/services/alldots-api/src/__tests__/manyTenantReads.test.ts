import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg, { type Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  acrossUserTenants,
  createUser,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  NotFoundError,
  provisionTenant,
  type PasswordResetMailer,
} from "@alldots/data";
import { wireRealtimeHooks } from "@alldots/realtime";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// `GET /api/sync/connect` and `POST /api/batch-read` answer for many tenants in one request, each in its own scope.

const PASSWORD = "s3cret-password";
const SHARED_PROJECTS = 50;
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const connectEntry = z.object({
  tenant: z.string(),
  space: z.object({ id: z.string() }).loose().nullable(),
  cursor: z.string().nullable(),
  reset: z.boolean(),
  changes: z.array(z.record(z.string(), z.unknown())).nullable(),
  schema: z
    .object({
      version: z.string(),
      databases: z.array(
        z.object({
          id: z.string(),
          key: z.string().nullable(),
          properties: z.array(z.object({ id: z.string(), key: z.string() })),
        }),
      ),
    })
    .nullable(),
  error: z.object({ code: z.string() }).nullable(),
});
type ConnectEntry = z.infer<typeof connectEntry>;
const connectBody = z.object({ tenants: z.array(connectEntry) });
const spacesBody = z.object({ spaces: z.array(z.object({ id: z.string() }).loose()) });
const changesBody = z.object({ cursor: z.string(), reset: z.boolean(), changes: z.array(z.unknown()) });
const schemaBody = z.object({
  databases: z.array(
    z.object({
      databaseId: z.string(),
      key: z.string().nullable(),
      properties: z.array(
        z.object({
          id: z.string(),
          key: z.string(),
          type: z.string(),
        }),
      ),
    }),
  ),
});
const batchBody = z.object({
  entries: z.array(z.object({ status: z.number(), etag: z.string().nullable(), body: z.unknown() })),
});
const badgeBody = z.object({ pendingApprovals: z.number(), openInboxItems: z.number() }).loose();
const notificationsBody = z.object({ notifications: z.array(z.object({ spaceId: z.string().nullable() }).loose()) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

interface Statement {
  tenant: string;
  text: string;
}

/** Every statement of the clients of this process, with the `app.tenant_id` its client had. */
async function recordingStatements<T>(work: () => Promise<T>): Promise<{ value: T; statements: Statement[] }> {
  const statements: Statement[] = [];
  const tenants = new WeakMap<object, string>();
  const query: unknown = Reflect.get(pg.Client.prototype, "query");
  if (typeof query !== "function") throw new Error("pg.Client has no query method");
  const spy = vi.spyOn(pg.Client.prototype, "query");
  spy.mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const [first, values] = args;
    const text = typeof first === "string" ? first : (first as { text: string }).text;
    if (text.includes("set_config('app.tenant_id'")) tenants.set(this, String((values as unknown[])[0]));
    else if (text.startsWith("RESET app.tenant_id")) tenants.delete(this);
    else if (!/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) statements.push({ tenant: tenants.get(this) ?? "", text });
    return Reflect.apply(query, this, args) as never;
  });
  try {
    return { value: await work(), statements };
  } finally {
    spy.mockRestore();
  }
}

describe("reading many tenants at once", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let singlePool: Pool;
  const servers: Server[] = [];
  let baseUrl: string;
  /** A server whose pool opens one connection. */
  let singleUrl: string;
  let owner: Caller;
  let stranger: Caller;
  let spaceIds: string[];
  let foreignSpaceId: string;

  async function serve(pool: Pool): Promise<string> {
    const dispatch = await createDispatcher(pool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    const server = createServer(dispatch);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    return `http://127.0.0.1:${address.port}`;
  }

  async function newCaller(): Promise<Caller> {
    const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
    const email = `${randomUUID()}@example.test`;
    const user = await createUser(adminPool, {
      tenantId,
      email,
      passwordHash: await hashPassword(PASSWORD),
      locale: "en",
    });
    await provisionTenant(runtimePool, tenantId);
    const { token } = await runInTenant(tenantId, () =>
      login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
    );
    return { userId: user.id, tenantId, headers: { Authorization: `Bearer ${token}` } };
  }

  async function send(caller: Caller, method: string, path: string, body?: unknown, url = baseUrl) {
    return fetch(`${url}${path}`, {
      method,
      headers: { ...caller.headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function ok(caller: Caller, method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await send(caller, method, path, body);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    return JSON.parse(text) as unknown;
  }

  const form = (tenant: string) => (tenant === "personal" ? "" : `/api/spaces/${tenant}`);

  async function connect(caller: Caller, since?: Record<string, string>): Promise<ConnectEntry[]> {
    const query = since
      ? `?since=${Object.entries(since)
          .map(([tenant, cursor]) => `${tenant}:${cursor}`)
          .join(",")}`
      : "";
    return connectBody.parse(await ok(caller, "GET", `/api/sync/connect${query}`)).tenants;
  }

  const entryOf = (entries: ConnectEntry[], tenant: string) => entries.find((entry) => entry.tenant === tenant);

  async function databaseOf(caller: Caller, tenant: string, key: string): Promise<string> {
    const body = z
      .object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) })
      .parse(await ok(caller, "GET", `${form(tenant)}/api/databases`));
    return body.databases.find((database) => database.key === key)!.id;
  }

  async function createItem(caller: Caller, tenant: string, databaseKey: string, name: string): Promise<string> {
    const databaseId = await databaseOf(caller, tenant, databaseKey);
    const created = await ok(caller, "POST", `${form(tenant)}/api/databases/${databaseId}/items`, {
      properties: { name },
    });
    return z.object({ id: z.string() }).parse(created).id;
  }

  async function sharedProject(ownerOfIt: Caller, name: string): Promise<string> {
    const spaceId = await createSeededSpace(runtimePool, { ownerUserId: ownerOfIt.userId, name });
    const projectId = await createItem(ownerOfIt, spaceId, "projects", name);
    await adminPool.query("UPDATE space_profiles SET project_item_id = $2 WHERE tenant_id = $1", [spaceId, projectId]);
    return spaceId;
  }

  /** Makes every read of `table` in the tenant fail while `work` runs. */
  async function whileTenantFails<T>(table: string, tenantId: string, work: () => Promise<T>): Promise<T> {
    // Postgres quotes both names. The division depends on the row, so the planner cannot raise it for other tenants.
    const { rows } = await adminPool.query<{ create: string; drop: string }>(
      `SELECT format(
                'CREATE POLICY failing_tenant ON %1$I AS RESTRICTIVE FOR SELECT
                   USING (tenant_id <> %2$L OR 1 / (length(tenant_id::text) - 36) = 1)',
                $1::text, $2::text) AS "create",
              format('DROP POLICY failing_tenant ON %1$I', $1::text) AS "drop"`,
      [table, tenantId],
    );
    const policy = rows[0]!;
    await adminPool.query(policy.create);
    try {
      return await work();
    } finally {
      await adminPool.query(policy.drop);
    }
  }

  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data", { max: 5 });
    singlePool = await createRuntimeRolePool(adminPool, "alldots_data", { max: 1 });
    await resetDatabase(adminPool);
    wireRealtimeHooks(runtimePool);
    baseUrl = await serve(runtimePool);
    singleUrl = await serve(singlePool);
    owner = await newCaller();
    stranger = await newCaller();
    foreignSpaceId = await sharedProject(stranger, "Foreign");
    spaceIds = [];
    for (let index = 0; index < SHARED_PROJECTS; index += 1) {
      spaceIds.push(await sharedProject(owner, `Project ${String(index).padStart(2, "0")}`));
    }
  }, 600_000);

  afterAll(async () => {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtimePool?.end();
    await singlePool?.end();
  });

  describe("a connect", () => {
    it("brings in one request what the single routes give for every tenant", async () => {
      const first = await connect(owner);
      expect(first.map((entry) => entry.tenant).sort()).toEqual(["personal", ...spaceIds].sort());
      expect(first.every((entry) => entry.reset && entry.error === null)).toBe(true);
      const cursors = Object.fromEntries(first.map((entry) => [entry.tenant, entry.cursor!]));
      const changed = await createItem(owner, spaceIds[0]!, "tasks", "Changed since the connect");
      for (const tenant of ["personal", spaceIds[49]!]) {
        await createItem(owner, tenant, "tasks", "Changed since the connect");
      }

      const second = await connect(owner, cursors);
      const listed = spacesBody.parse(await ok(owner, "GET", "/api/spaces")).spaces;
      for (const entry of second) {
        const since = cursors[entry.tenant]!;
        const single = changesBody.parse(
          await ok(owner, "GET", `${form(entry.tenant)}/api/sync/changes?since=${since}`),
        );
        expect({ reset: entry.reset, changes: entry.changes }).toEqual({
          reset: single.reset,
          changes: single.changes,
        });
        expect(entry.space).toEqual(listed.find((space) => space.id === entry.tenant) ?? null);
        const schema = schemaBody.parse(await ok(owner, "GET", `${form(entry.tenant)}/api/schema`));
        expect(entry.schema!.databases).toEqual(
          schema.databases.map((database) => ({
            id: database.databaseId,
            key: database.key,
            properties: database.properties.map(({ id, key }) => ({ id, key })),
          })),
        );
      }
      expect(entryOf(second, spaceIds[0]!)!.changes).toEqual(
        expect.arrayContaining([expect.objectContaining({ scope: "item", itemId: changed })]),
      );
    }, 180_000);

    it("changes a schema version with the schema and with nothing else", async () => {
      const space = spaceIds[2]!;
      const versions = async () => {
        const entries = await connect(owner);
        return {
          personal: entryOf(entries, "personal")!.schema!.version,
          space: entryOf(entries, space)!.schema!.version,
        };
      };
      const before = await versions();
      expect(await versions()).toEqual(before);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
      try {
        expect(await versions()).toEqual(before);
      } finally {
        vi.useRealTimers();
      }

      const { id: databaseId } = z
        .object({ id: z.string() })
        .parse(await ok(owner, "POST", `${form(space)}/api/databases`, { name: "Estimates" }));
      const property = z.object({ id: z.string() }).parse(
        await ok(owner, "POST", `${form(space)}/api/databases/${databaseId}/properties`, {
          key: "effort",
          name: "Effort",
          type: "select",
        }),
      );
      const added = await versions();
      expect(added.space).not.toBe(before.space);
      expect(added.personal).toBe(before.personal);
      await ok(owner, "PATCH", `${form(space)}/api/properties/${property.id}`, { name: "Size" });
      const renamed = await versions();
      expect(renamed.space).not.toBe(added.space);
      await ok(owner, "PATCH", `${form(space)}/api/properties/${property.id}`, {
        config: { options: [{ key: "large", label: "Large" }] },
      });
      const optioned = await versions();
      expect(optioned.space).not.toBe(renamed.space);

      await adminPool.query("UPDATE users SET locale = 'cs' WHERE id = $1", [owner.userId]);
      try {
        expect((await versions()).space).not.toBe(optioned.space);
      } finally {
        await adminPool.query("UPDATE users SET locale = 'en' WHERE id = $1", [owner.userId]);
      }
      await adminPool.query(
        `UPDATE items SET properties = properties || '{"timezone":"Asia/Tokyo"}'
          WHERE tenant_id = $1 AND database_id =
            (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings' AND system)`,
        [space],
      );
      expect((await versions()).space).not.toBe(optioned.space);
    }, 180_000);

    it("tells nothing about a tenant the caller is no member of, or has left", async () => {
      const left = spaceIds[3]!;
      await adminPool.query("UPDATE tenant_memberships SET state = 'left' WHERE tenant_id = $1 AND user_id = $2", [
        left,
        owner.userId,
      ]);
      try {
        const entries = await connect(owner, { [foreignSpaceId]: "1", [left]: "1", [randomUUID()]: "1" });
        expect(entries.map((entry) => entry.tenant).sort()).toEqual(
          ["personal", ...spaceIds.filter((id) => id !== left)].sort(),
        );
      } finally {
        await adminPool.query("UPDATE tenant_memberships SET state = 'active' WHERE tenant_id = $1 AND user_id = $2", [
          left,
          owner.userId,
        ]);
      }
    }, 120_000);

    it.each(["personal", "personal:0", "personal:x", "nobody:5", "personal:5,personal:6"])(
      "refuses since=%s",
      async (since) => {
        const response = await send(owner, "GET", `/api/sync/connect?since=${since}`);
        expect(response.status).toBe(400);
      },
    );

    it.each([
      { failing: "the changes of a space", table: "properties", space: true },
      { failing: "the profile of a space", table: "space_profiles", space: true },
      { failing: "the personal tenant", table: "properties", space: false },
    ])(
      "answers the other tenants when $failing cannot be read",
      async ({ table, space }) => {
        const failing = space ? spaceIds[4]! : owner.tenantId;
        const name = space ? failing : "personal";
        const entries = await whileTenantFails(table, failing, () => connect(owner));
        const others = entries.filter((entry) => entry.tenant !== name);
        expect(others).toHaveLength(SHARED_PROJECTS);
        expect(others.every((entry) => entry.error === null && entry.schema !== null)).toBe(true);
        const entry = entryOf(entries, name);
        if (table === "space_profiles") {
          expect(entry).toBeUndefined();
          return;
        }
        expect(entry).toEqual({
          tenant: name,
          space: space ? expect.objectContaining({ id: failing }) : null,
          cursor: null,
          reset: false,
          changes: null,
          schema: null,
          error: { code: "internal_error" },
        });
      },
      120_000,
    );
  });

  describe("other reads over the caller's tenants", () => {
    it("counts and lists the other tenants when one space fails", async () => {
      const failing = spaceIds[5]!;
      const counted = spaceIds[6]!;
      for (const tenant of [failing, counted]) {
        await adminPool.query(
          `INSERT INTO notifications (tenant_id, user_id, kind, title, source_table, source_id, transition_instance)
           VALUES ($1, $2, 'queue_backlog', 'Due', 'items', $3, $3)`,
          [tenant, owner.userId, randomUUID()],
        );
      }
      const listed = await whileTenantFails("notifications", failing, async () =>
        notificationsBody.parse(await ok(owner, "GET", "/api/notifications/unread")),
      );
      expect(listed.notifications.map((notification) => notification.spaceId)).toEqual([counted]);
      const whole = badgeBody.parse(await ok(owner, "GET", "/api/badge-counts"));
      const partial = await whileTenantFails("items", failing, async () =>
        badgeBody.parse(await ok(owner, "GET", "/api/badge-counts")),
      );
      expect(partial).toEqual(whole);
      const personalFails = await whileTenantFails("notifications", owner.tenantId, async () => {
        await adminPool.query(
          `INSERT INTO notifications (tenant_id, user_id, kind, title, source_table, source_id, transition_instance)
           VALUES ($1, $2, 'queue_backlog', 'Due', 'items', $3, $3)`,
          [owner.tenantId, owner.userId, randomUUID()],
        );
        return send(owner, "GET", "/api/notifications/unread");
      });
      expect(personalFails.status).toBe(500);
    }, 120_000);

    it("tells the caller which tenant failed and runs the rest, and skips a space left meanwhile", async () => {
      const [ended, broken] = [spaceIds[7]!, spaceIds[8]!];
      const failed: (string | null)[] = [];
      const results = await acrossUserTenants(
        runtimePool,
        owner.userId,
        async (tenant) => {
          if (tenant.spaceId === ended) throw new NotFoundError("Not found");
          if (tenant.spaceId === broken) throw new Error("broken");
          return true;
        },
        (tenant) => failed.push(tenant.spaceId),
      );
      expect(failed).toEqual([broken]);
      expect(results).toHaveLength(SHARED_PROJECTS - 1);
    });

    it("lists the spaces with at most two statements for each", async () => {
      const { value, statements } = await recordingStatements(() => ok(owner, "GET", "/api/spaces"));
      expect(spacesBody.parse(value).spaces).toHaveLength(SHARED_PROJECTS);
      for (const spaceId of spaceIds) {
        const own = statements.filter((statement) => statement.tenant === spaceId);
        expect(own.length, own.map((statement) => statement.text).join("\n")).toBeLessThanOrEqual(2);
      }
    }, 60_000);
  });

  describe("a batch of reads", () => {
    const batch = async (entries: unknown[], url = baseUrl) =>
      batchBody.parse(await (await send(owner, "POST", "/api/batch-read", { entries }, url)).json()).entries;
    const get = (tenant: string, path: string) => ({ tenant, method: "GET", path });

    it("answers each entry as the single request does, reading the named tenants one after another", async () => {
      const [first, second] = [spaceIds[0]!, spaceIds[1]!];
      const tasks = await databaseOf(owner, second, "tasks");
      const entries = [
        get(first, "/api/transcripts?limit=5"),
        { tenant: second, method: "POST", path: `/api/databases/${tasks}/query`, body: { limit: 5 } },
        { tenant: second, method: "POST", path: `/api/databases/${tasks}/facets`, body: {} },
        get("personal", "/api/calendar/timeline?from=2026-12-01&to=2026-12-07"),
        get("personal", "/api/calendar/agenda?from=2026-12-01&direction=forward&limit=20"),
        get(first, "/api/calendar/reminders?from=2026-12-01&to=2026-12-07"),
        get(first, "/api/search?q=Project"),
        get(first, "/api/transcripts"),
        get(first, "/api/approval-requests"),
        get("personal", "/api/approval-requests/count"),
        get("personal", "/api/habits"),
      ];
      // One connection, so a read that needed a second one beside another would not be answered.
      const { value: answers, statements } = await recordingStatements(() => batch(entries, singleUrl));

      for (const [index, entry] of entries.entries()) {
        const single = await send(
          owner,
          entry.method,
          `${form(entry.tenant)}${entry.path}`,
          "body" in entry ? entry.body : undefined,
        );
        expect({ status: answers[index]!.status, etag: answers[index]!.etag, body: answers[index]!.body }).toEqual({
          status: single.status,
          etag: single.headers.get("etag"),
          body: await single.json(),
        });
      }
      const read = statements.map((statement) => statement.tenant).filter((tenant) => tenant !== "");
      const runs = read.filter((tenant, index) => tenant !== read[index - 1]);
      expect([...new Set(runs)].sort()).toEqual([first, second, owner.tenantId].sort());
      // The tenants in the order of the entries, none returned to while another is read.
      expect(runs).toEqual([first, second, owner.tenantId, first, owner.tenantId]);
    }, 120_000);

    it.each([
      {
        refused: "a tenant the caller is no member of",
        entry: () => get(foreignSpaceId, "/api/transcripts"),
        status: 404,
      },
      { refused: "a route outside the list", entry: () => get("personal", "/api/databases"), status: 404 },
      {
        refused: "a path of another space",
        entry: () => get("personal", `/api/spaces/${foreignSpaceId}/api/habits`),
        status: 404,
      },
      {
        refused: "a path that climbs out of its route",
        entry: () => get("personal", `/api/habits/../spaces/${foreignSpaceId}/api/habits`),
        status: 404,
      },
      { refused: "a write", entry: () => ({ tenant: "personal", method: "POST", path: "/api/items" }), status: 404 },
    ])(
      "refuses $refused in its place and answers the rest",
      async ({ entry, status }) => {
        const { value: answers, statements } = await recordingStatements(() =>
          batch([get("personal", "/api/approval-requests/count"), entry(), get(spaceIds[0]!, "/api/transcripts")]),
        );
        expect(answers.map((answer) => answer.status)).toEqual([200, status, 200]);
        expect(statements.filter((statement) => statement.tenant === foreignSpaceId)).toEqual([]);
      },
      60_000,
    );

    it.each([
      { named: "no list", body: {} },
      {
        named: "too many entries",
        body: { entries: Array.from({ length: 61 }, () => get("personal", "/api/habits")) },
      },
      { named: "a tenant that is neither", body: { entries: [get("mine", "/api/habits")] } },
    ])("refuses a batch with $named", async ({ body }) => {
      expect((await send(owner, "POST", "/api/batch-read", body)).status).toBe(400);
    });

    it("opens no more connections than the pool's setting", async () => {
      const entries = spaceIds.slice(0, 20).map((spaceId) => get(spaceId, "/api/transcripts"));
      await Promise.all(Array.from({ length: 8 }, () => batch(entries)));
      expect(runtimePool.totalCount).toBeLessThanOrEqual(5);
    }, 120_000);
  });
});
