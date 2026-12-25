import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  writePageTextBlocks,
} from "../testSupport/testDb.js";
import { seedSystem } from "../seed/seedSystem.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { withTransaction } from "../db/pool.js";
import { ValidationError } from "../errors.js";
import { BOOKS_MODULE_ID } from "../seed/libraryModuleKeys.js";
import {
  MAX_SYNC_CHANGE_ROWS,
  MAX_SYNC_CHANGES,
  publishSyncReset,
  publishWithChangeLog,
  readSyncChangesSince,
  type SyncChangesAnswer,
} from "../sync/syncChangeLog.js";
import { createSyncChangesRouteHandler } from "../sync/syncChangesRoute.js";

const CHANNEL = "alldots_sync_change_log_test";

let admin: Pool;
let pool: Pool;
let tenantA: string;
let tenantB: string;
const userA = randomUUID();
const otherUserA = randomUUID();

function inTenant<T>(tenant: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(tenant, () => withTransaction(pool, fn));
}

function publish(tenant: string, message: object, recipientUserId: string | null = null): Promise<void> {
  return runInTenant(tenant, () => publishWithChangeLog(pool, CHANNEL, JSON.stringify(message), { recipientUserId }));
}

function read(tenant: string, userId: string, since: string | null): Promise<SyncChangesAnswer> {
  return runInTenant(tenant, () => withTransaction(pool, (client) => readSyncChangesSince(client, userId, since)));
}

async function cursorOf(tenant: string): Promise<string> {
  return (await read(tenant, userA, null)).cursor;
}

async function databaseIdOf(tenant: string, moduleId: string): Promise<string> {
  const database = await runInTenant(tenant, () =>
    withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId)),
  );
  if (!database) throw new Error(`Missing seeded database ${moduleId}`);
  return database.id;
}

function item(databaseId: string, itemId: string) {
  return { type: "invalidation", scope: "item", databaseId, itemId };
}

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(admin);
  tenantA = await createTestTenant(admin);
  tenantB = await createTestTenant(admin);
  await runInTenant(tenantA, () => seedSystem(pool));
});

afterAll(async () => {
  await pool.end();
  await admin.end();
});

describe("sync change log", () => {
  it("logs a published change for its own tenant only and hands it out after the cursor", async () => {
    const since = await cursorOf(tenantA);
    const itemId = randomUUID();
    const databaseId = randomUUID();
    await publish(tenantA, item(databaseId, itemId));

    const own = await read(tenantA, userA, since);
    expect(own.reset).toBe(false);
    expect(own.changes).toContainEqual({ scope: "item", databaseId, itemId });
    expect(BigInt(own.cursor)).toBeGreaterThan(BigInt(since));

    const rowsOfB = await inTenant(tenantB, (client) =>
      client.query<{ id: string }>("SELECT id::text AS id FROM sync_changes"),
    );
    expect(rowsOfB.rows).toEqual([]);
  });

  it("answers reset without a cursor and for a cursor in the future or past the retention", async () => {
    const now = BigInt(await cursorOf(tenantA));
    const hour = 3_600_000_000n;

    expect((await read(tenantA, userA, null)).reset).toBe(true);
    for (const since of [now + hour, now - 25n * hour]) {
      const answer = await read(tenantA, userA, since.toString());
      expect(answer.reset).toBe(true);
      expect(answer.changes).toEqual([]);
    }
    expect((await read(tenantA, userA, (now - hour).toString())).reset).toBe(false);
  });

  it("hands a tenant none of another tenant's changes for the same cursor", async () => {
    const since = await cursorOf(tenantA);
    const itemOfA = randomUUID();
    const databaseOfA = randomUUID();
    await publish(tenantA, item(databaseOfA, itemOfA));
    await publish(tenantB, { type: "invalidation", scope: "sempStatus" });

    expect((await read(tenantB, userA, since)).changes).toEqual([{ scope: "sempStatus" }]);
    expect((await read(tenantA, userA, since)).changes).toEqual([
      { scope: "item", databaseId: databaseOfA, itemId: itemOfA },
    ]);
  });

  it("hands a change published to one user to that user only and a change for the tenant to everyone", async () => {
    const since = await cursorOf(tenantA);
    await publish(tenantA, { type: "invalidation", scope: "badgeCounts" }, otherUserA);
    await publish(tenantA, { type: "notification_created", notificationId: randomUUID() }, userA);
    await publish(tenantA, { type: "invalidation", scope: "sempStatus" });

    const scopes = (await read(tenantA, userA, since)).changes.map((change) => change.scope);
    expect(scopes).toContain("notifications");
    expect(scopes).toContain("sempStatus");
    expect(scopes).not.toContain("badgeCounts");
  });

  it("withholds a change naming a database whose app module is off and keeps one naming an open database", async () => {
    const closedDatabaseId = await databaseIdOf(tenantA, BOOKS_MODULE_ID);
    const openDatabaseId = await databaseIdOf(tenantA, "people");
    const since = await cursorOf(tenantA);
    const closedItemId = randomUUID();
    const openItemId = randomUUID();
    await publish(tenantA, item(closedDatabaseId, closedItemId));
    await publish(tenantA, item(openDatabaseId, openItemId));

    const { changes } = await read(tenantA, userA, since);
    expect(changes).toContainEqual({ scope: "item", databaseId: openDatabaseId, itemId: openItemId });
    expect(changes.map((change) => change.itemId)).not.toContain(closedItemId);
  });

  it("answers reset to a cursor before a published reset, in its own tenant only, and the changes to one after it", async () => {
    const [beforeA, beforeB] = [await cursorOf(tenantA), await cursorOf(tenantB)];
    await publish(tenantA, item(randomUUID(), randomUUID()));
    await inTenant(tenantA, publishSyncReset);
    expect(await read(tenantA, userA, beforeA)).toMatchObject({ reset: true, changes: [] });
    expect(await read(tenantB, userA, beforeB)).toMatchObject({ reset: false, changes: [] });

    // A catch-up reads half a minute before its cursor again.
    await admin.query("UPDATE sync_changes SET created_at = created_at - interval '1 minute'");
    const afterwards = await cursorOf(tenantA);
    const itemId = randomUUID();
    await publish(tenantA, item(randomUUID(), itemId));
    expect(await read(tenantA, userA, afterwards)).toMatchObject({ reset: false, changes: [{ itemId }] });
  });

  it("names a page edited after the cursor", async () => {
    const since = await cursorOf(tenantA);
    const person = await runInTenant(tenantA, async () => {
      const databaseId = await databaseIdOf(tenantA, "people");
      return createChokePoint(pool).createItem({ databaseId, properties: { name: "Page host" } });
    });
    await runInTenant(tenantA, () => writePageTextBlocks(pool, person.id, ["Edited"]));

    expect((await read(tenantA, userA, since)).changes).toContainEqual({ scope: "doc", itemId: person.id });
  });

  it.each([
    {
      name: "more logged rows than one catch-up reads",
      count: MAX_SYNC_CHANGE_ROWS + 1,
      message: `'{"type":"invalidation","scope":"overview"}'::jsonb`,
    },
    {
      name: "more distinct changes than one catch-up answers",
      count: MAX_SYNC_CHANGES + 1,
      message: `jsonb_build_object('type', 'invalidation', 'scope', 'item', 'databaseId', gen_random_uuid()::text,
                                   'itemId', gen_random_uuid()::text)`,
    },
  ])("answers reset for $name", async ({ count, message }) => {
    const since = await cursorOf(tenantA);
    // Raw insert: the bound is about how many rows the log holds, not about how they were published.
    await inTenant(tenantA, (client) =>
      client.query(`INSERT INTO sync_changes (message) SELECT ${message} FROM generate_series(1, $1::int)`, [count]),
    );

    const answer = await read(tenantA, userA, since);
    expect(answer.reset).toBe(true);
    expect(answer.changes).toEqual([]);
  });

  it("drops the tenant's changes older than the retention when it logs the next one", async () => {
    // Raw insert: an expired row cannot be published, only stamped in the past.
    await inTenant(tenantA, (client) =>
      client.query(
        `INSERT INTO sync_changes (message, created_at)
         VALUES ('{"type":"invalidation","scope":"overview"}', now() - interval '25 hours')`,
      ),
    );
    await inTenant(tenantB, (client) =>
      client.query(
        `INSERT INTO sync_changes (message, created_at)
         VALUES ('{"type":"invalidation","scope":"overview"}', now() - interval '25 hours')`,
      ),
    );
    await publish(tenantA, { type: "invalidation", scope: "overview" });

    const expiredCount = (tenant: string) =>
      inTenant(tenant, async (client) => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM sync_changes WHERE created_at < now() - interval '24 hours'`,
        );
        return rows[0]?.n;
      });
    expect(await expiredCount(tenantA)).toBe(0);
    expect(await expiredCount(tenantB)).toBe(1);
  });
});

describe("GET /api/sync/changes", () => {
  function request(tenant: string, query: string) {
    return runInTenant(tenant, () =>
      createSyncChangesRouteHandler(pool)({
        identity: { user: { id: userA } },
        req: { url: `/api/sync/changes${query}` },
      }),
    );
  }

  it("answers the changes after a cursor it handed out", async () => {
    const first = await request(tenantA, "");
    const since = first.body.cursor;
    await publish(tenantA, { type: "invalidation", scope: "sempStatus" });

    expect(first.body.reset).toBe(true);
    const answer = await request(tenantA, `?since=${since}`);
    expect(answer.status).toBe(200);
    expect(answer.body.reset).toBe(false);
    expect(answer.body.changes).toContainEqual({ scope: "sempStatus" });
  });

  it.each(["abc", "0", "-1", "1.5", "1234567890123456789"])("refuses the cursor %s", async (since) => {
    await expect(request(tenantA, `?since=${since}`)).rejects.toBeInstanceOf(ValidationError);
  });
});
