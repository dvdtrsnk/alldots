import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { getTestPool, resetDatabase } from "../testSupport/testDb.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTenantZeroId,
  withTenantTransaction,
} from "../testSupport/tenantFixtures.js";
import { getAppPreferences, patchAppPreferences } from "../appPreferences/appPreferencesStore.js";
import {
  createGetAppPreferencesRouteHandler,
  createPatchAppPreferencesRouteHandler,
  parseAppPreferencesPatch,
} from "../appPreferences/appPreferencesRoutes.js";

let adminPool: Pool;
let runtimePool: Pool;

const DEFAULTS = {
  colorScheme: "system",
  calendarHourHeight: null,
  calendarMonthRowHeight: null,
  sempBubbleSide: "right",
  sempBubbleY: null,
  updatedAt: null,
};

beforeAll(async () => {
  adminPool = getTestPool();
  runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

afterAll(async () => {
  await runtimePool?.end();
  await adminPool?.end();
});

async function userIn(tenantId: string): Promise<string> {
  const user = await createUser(adminPool, { email: `${randomUUID()}@example.com`, passwordHash: "unused", tenantId });
  return user.id;
}

function getPreferences(tenantId: string, userId: string) {
  return runInTenant(tenantId, () =>
    createGetAppPreferencesRouteHandler(runtimePool)({ body: undefined, identity: { user: { id: userId } } }),
  );
}

function patchPreferences(tenantId: string, userId: string, body: unknown) {
  return runInTenant(tenantId, () =>
    createPatchAppPreferencesRouteHandler(runtimePool)({ body, identity: { user: { id: userId } } }),
  );
}

function scopedTransaction<T>(tenantId: string, fn: Parameters<typeof withTenantTransaction<T>>[2]): Promise<T> {
  return runInTenant(tenantId, () => withTenantTransaction(runtimePool, tenantId, fn));
}

async function countRowsFor(userId: string): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM app_preferences WHERE user_id = $1",
    [userId],
  );
  return rows[0]?.n ?? -1;
}

describe("app preferences", () => {
  it("answers the defaults for a user without a row, and reading writes no row", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    const answer = await getPreferences(tenant, user);

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual(DEFAULTS);
    expect(await countRowsFor(user)).toBe(0);
  });

  it("stores every field and keeps the ones a later PATCH does not name", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);
    const every = {
      colorScheme: "dark",
      calendarHourHeight: 72.5,
      calendarMonthRowHeight: 119,
      sempBubbleSide: "left",
      sempBubbleY: 300.25,
    };

    const first = await patchPreferences(tenant, user, every);
    expect(first.body).toEqual({ ...every, updatedAt: expect.any(String) });

    const later = await patchPreferences(tenant, user, { colorScheme: "light" });
    expect(later.body).toEqual({ ...every, colorScheme: "light", updatedAt: expect.any(String) });
    expect((await getPreferences(tenant, user)).body).toEqual(later.body);
    expect(await countRowsFor(user)).toBe(1);
  });

  it("changes only the field a first PATCH names, and the column defaults fill the rest of the row", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    const patched = await patchPreferences(tenant, user, { sempBubbleSide: "left" });

    expect(patched.body).toEqual({ ...DEFAULTS, sempBubbleSide: "left", updatedAt: expect.any(String) });
  });

  it("sends a size or position back to the device's default when a PATCH sets it to null", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);
    await patchPreferences(tenant, user, { calendarHourHeight: 90, calendarMonthRowHeight: 100, sempBubbleY: 40 });

    const cleared = await patchPreferences(tenant, user, { calendarHourHeight: null, sempBubbleY: null });

    expect(cleared.body).toEqual({
      ...DEFAULTS,
      calendarMonthRowHeight: 100,
      updatedAt: expect.any(String),
    });
  });

  it("changes nothing for an empty PATCH: no row for a user without one, the same answer for a user with one", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    const empty = await patchPreferences(tenant, user, {});
    expect(empty.body).toEqual(DEFAULTS);
    expect(await countRowsFor(user)).toBe(0);

    const before = await patchPreferences(tenant, user, { colorScheme: "dark" });
    const after = await patchPreferences(tenant, user, {});
    expect(after.body).toEqual(before.body);
  });

  it("refuses a value outside its domain or a field it does not know, naming the field and writing nothing", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);
    const refused: [unknown, string][] = [
      [{ colorScheme: "sepia" }, "colorScheme"],
      [{ colorScheme: null }, "colorScheme"],
      [{ sempBubbleSide: "top" }, "sempBubbleSide"],
      [{ calendarHourHeight: 0 }, "calendarHourHeight"],
      [{ calendarHourHeight: 2001 }, "calendarHourHeight"],
      [{ calendarHourHeight: "72" }, "calendarHourHeight"],
      [{ calendarMonthRowHeight: -1 }, "calendarMonthRowHeight"],
      [{ calendarMonthRowHeight: Number.NaN }, "calendarMonthRowHeight"],
      [{ sempBubbleY: -1 }, "sempBubbleY"],
      [{ sempBubbleY: 10001 }, "sempBubbleY"],
      [{ mute: true }, "body"],
      [{ colorScheme: "dark", updatedAt: "2026-01-01T00:00:00.000Z" }, "body"],
    ];

    for (const [body, field] of refused) {
      await expect(patchPreferences(tenant, user, body), JSON.stringify(body)).rejects.toMatchObject({
        status: 400,
        details: { field },
      });
    }
    expect(await countRowsFor(user)).toBe(0);
    expect((await getPreferences(tenant, user)).body).toEqual(DEFAULTS);
  });

  it("accepts the edges of the allowed ranges", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    const edges = await patchPreferences(tenant, user, {
      calendarHourHeight: 2000,
      calendarMonthRowHeight: 0.5,
      sempBubbleY: 0,
    });

    expect(edges.body).toMatchObject({ calendarHourHeight: 2000, calendarMonthRowHeight: 0.5, sempBubbleY: 0 });
  });

  it("refuses a body that is not a JSON object", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    for (const body of [null, [], "colorScheme", 5, undefined]) {
      await expect(patchPreferences(tenant, user, body), String(body)).rejects.toThrow(
        "Request body must be a JSON object",
      );
    }
    expect(await countRowsFor(user)).toBe(0);
  });

  it("parses a PATCH body into only the fields it names", () => {
    expect(parseAppPreferencesPatch({})).toEqual({});
    expect(parseAppPreferencesPatch({ colorScheme: "dark", sempBubbleY: null })).toEqual({
      colorScheme: "dark",
      sempBubbleY: null,
    });
  });

  it("lets two users in two tenants read and change only their own preferences", async () => {
    const tenantA = getTenantZeroId();
    const userA = await userIn(tenantA);
    const tenantB = await createTestTenant(adminPool);
    const userB = await userIn(tenantB);

    await patchPreferences(tenantA, userA, { colorScheme: "dark", calendarHourHeight: 80 });
    expect((await getPreferences(tenantB, userB)).body).toEqual(DEFAULTS);

    await patchPreferences(tenantB, userB, { sempBubbleSide: "left" });

    expect((await getPreferences(tenantA, userA)).body).toEqual({
      ...DEFAULTS,
      colorScheme: "dark",
      calendarHourHeight: 80,
      updatedAt: expect.any(String),
    });
    expect((await getPreferences(tenantB, userB)).body).toEqual({
      ...DEFAULTS,
      sempBubbleSide: "left",
      updatedAt: expect.any(String),
    });

    const rowsSeenByB = await scopedTransaction(tenantB, (client) =>
      client.query<{ user_id: string; tenant_id: string }>("SELECT user_id, tenant_id FROM app_preferences"),
    );
    expect(rowsSeenByB.rows.map((row) => row.user_id)).toEqual([userB]);
    expect(rowsSeenByB.rows.map((row) => row.tenant_id)).toEqual([tenantB]);
  });

  it("refuses a change that names another tenant's user, because the composite key is checked against the tenant", async () => {
    const tenantA = getTenantZeroId();
    const userA = await userIn(tenantA);
    const tenantB = await createTestTenant(adminPool);

    await expect(
      scopedTransaction(tenantB, (client) => patchAppPreferences(client, userA, { colorScheme: "dark" })),
    ).rejects.toMatchObject({ code: "23503" });
    expect(await countRowsFor(userA)).toBe(0);
  });

  it("returns the defaults through the store read, which never writes", async () => {
    const tenant = getTenantZeroId();
    const user = await userIn(tenant);

    const read = await scopedTransaction(tenant, (client) => getAppPreferences(client, user));

    expect(read).toEqual(DEFAULTS);
    expect(await countRowsFor(user)).toBe(0);
  });
});
