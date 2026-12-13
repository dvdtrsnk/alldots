import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { getTestPool, resetDatabase, tenantForNextTestUser } from "../../testSupport/testDb.js";
import { hashPassword } from "../../auth/passwordHash.js";
import { createUser } from "../../auth/usersStore.js";
import { login } from "../../auth/authActions.js";
import {
  createRegisterPushSubscriptionRouteHandler,
  createRevokePushSubscriptionRouteHandler,
} from "../pushRouteHandlers.js";
import { ValidationError } from "../../errors.js";

let pool: Pool;

async function makeIdentity(email = "person@example.com") {
  await createUser(pool, {
    tenantId: await tenantForNextTestUser(pool),
    email,
    passwordHash: await hashPassword("s3cret-password"),
  });
  const session = await login(pool, { email, password: "s3cret-password", platform: "web", ip: "1.2.3.4" });
  return { user: { id: session.user.id }, session: { id: session.session.id } };
}

describe("push subscription custom route handlers (issue #239)", () => {
  beforeEach(async () => {
    pool ??= getTestPool();
    await resetDatabase(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("registers a web_push subscription bound to the caller's own session", async () => {
    const identity = await makeIdentity();
    const handler = createRegisterPushSubscriptionRouteHandler(pool);

    const result = await handler({
      params: {},
      identity,
      body: {
        channel: "web_push",
        platform: "web",
        endpoint: "https://push.example/abc",
        p256dh: "key",
        authSecret: "secret",
      },
    });

    expect(result.status).toBe(200);
    const body = result.body as { subscription: { userId: string; sessionId: string | null } };
    expect(body.subscription.userId).toBe(identity.user.id);
    expect(body.subscription.sessionId).toBe(identity.session.id);
  });

  it("answers a registration of an endpoint another account holds exactly like a fresh endpoint", async () => {
    const owner = await makeIdentity("owner@example.com");
    const newcomer = await makeIdentity("newcomer@example.com");
    const handler = createRegisterPushSubscriptionRouteHandler(pool);
    const register = (identity: typeof owner, endpoint: string) =>
      handler({
        params: {},
        identity,
        body: { channel: "web_push", platform: "web", endpoint, p256dh: "key", authSecret: "secret" },
      });
    const held = await register(owner, "https://push.example/held");

    const taken = await register(newcomer, "https://push.example/held");
    const fresh = await register(newcomer, "https://push.example/fresh");

    expect(taken.status).toBe(200);
    expect(fresh.status).toBe(200);
    const takenBody = taken.body as { subscription: Record<string, unknown> };
    const freshBody = fresh.body as { subscription: Record<string, unknown> };
    expect(Object.keys(takenBody)).toEqual(Object.keys(freshBody));
    expect(Object.keys(takenBody.subscription)).toEqual(Object.keys(freshBody.subscription));
    expect(takenBody.subscription.userId).toBe(newcomer.user.id);
    const serialized = JSON.stringify(taken.body);
    expect(serialized).not.toContain((held.body as { subscription: { id: string } }).subscription.id);
    expect(serialized).not.toContain(owner.user.id);
  });

  describe("registration fields", () => {
    const webBody = { channel: "web_push", platform: "web", endpoint: "https://push.example/abc" };
    const apnsBody = { channel: "apns", platform: "ios", apnsEnvironment: "sandbox" };
    const longPath = (bytes: number) => `https://push.example/${"a".repeat(bytes - "https://push.example/".length)}`;

    const rejected: Array<[string, Record<string, unknown>, string]> = [
      [
        "an endpoint with NUL",
        { ...webBody, endpoint: "https://push.example/a\u0000b", p256dh: "key", authSecret: "s" },
        "endpoint",
      ],
      [
        "an endpoint over 2048 bytes",
        { ...webBody, endpoint: longPath(2049), p256dh: "key", authSecret: "s" },
        "endpoint",
      ],
      ["a p256dh with NUL", { ...webBody, p256dh: "k\u0000y", authSecret: "s" }, "p256dh"],
      ["a p256dh over 512 bytes", { ...webBody, p256dh: "k".repeat(513), authSecret: "s" }, "p256dh"],
      ["an authSecret with NUL", { ...webBody, p256dh: "key", authSecret: "s\u0000" }, "authSecret"],
      ["an authSecret over 512 bytes", { ...webBody, p256dh: "key", authSecret: "s".repeat(513) }, "authSecret"],
      ["a deviceToken with NUL", { ...apnsBody, deviceToken: "ab\u0000cd" }, "deviceToken"],
      ["a deviceToken over 512 bytes", { ...apnsBody, deviceToken: "a".repeat(513) }, "deviceToken"],
      ["a deviceToken with a path separator", { ...apnsBody, deviceToken: "ab/../cd" }, "deviceToken"],
      ["a deviceToken with a query", { ...apnsBody, deviceToken: "abcd?x=1" }, "deviceToken"],
      ["a deviceToken with a space", { ...apnsBody, deviceToken: "ab cd" }, "deviceToken"],
    ];

    it.each(rejected)("answers %s with a 400 naming the field and stores nothing", async (_name, body, field) => {
      const identity = await makeIdentity();
      const handler = createRegisterPushSubscriptionRouteHandler(pool);

      await expect(handler({ params: {}, identity, body })).rejects.toMatchObject({
        code: "validation_failed",
        details: { field },
      });
      const { rows } = await pool.query<{ count: string }>("SELECT count(*) AS count FROM push_subscriptions");
      expect(rows[0]?.count).toBe("0");
    });

    it("registers an APNs hex device token and a web endpoint at the size limits", async () => {
      const identity = await makeIdentity();
      const handler = createRegisterPushSubscriptionRouteHandler(pool);

      const apns = await handler({ params: {}, identity, body: { ...apnsBody, deviceToken: "0a".repeat(32) } });
      const web = await handler({
        params: {},
        identity,
        body: { ...webBody, endpoint: longPath(2048), p256dh: "k".repeat(512), authSecret: "s".repeat(512) },
      });

      expect(apns.status).toBe(200);
      expect(web.status).toBe(200);
    });
  });

  it("revokes the caller's own subscription", async () => {
    const identity = await makeIdentity();
    const registerHandler = createRegisterPushSubscriptionRouteHandler(pool);
    const registered = await registerHandler({
      params: {},
      identity,
      body: {
        channel: "web_push",
        platform: "web",
        endpoint: "https://push.example/abc",
        p256dh: "key",
        authSecret: "secret",
      },
    });
    const subscriptionId = (registered.body as { subscription: { id: string } }).subscription.id;

    const revokeHandler = createRevokePushSubscriptionRouteHandler(pool);
    const result = await revokeHandler({ params: { id: subscriptionId }, identity, body: {} });

    expect(result.status).toBe(200);
    expect((result.body as { revoked: boolean }).revoked).toBe(true);
  });

  it("returns revoked: false for a subscription owned by someone else", async () => {
    const owner = await makeIdentity("owner@example.com");
    const registerHandler = createRegisterPushSubscriptionRouteHandler(pool);
    const registered = await registerHandler({
      params: {},
      identity: owner,
      body: {
        channel: "web_push",
        platform: "web",
        endpoint: "https://push.example/abc",
        p256dh: "key",
        authSecret: "secret",
      },
    });
    const subscriptionId = (registered.body as { subscription: { id: string } }).subscription.id;

    const attacker = await makeIdentity("attacker@example.com");
    const revokeHandler = createRevokePushSubscriptionRouteHandler(pool);
    const result = await revokeHandler({ params: { id: subscriptionId }, identity: attacker, body: {} });

    expect((result.body as { revoked: boolean }).revoked).toBe(false);
  });

  it("rejects a malformed (non-UUID) subscription id with a ValidationError naming 'id', not a raw Postgres error", async () => {
    const identity = await makeIdentity();
    const revokeHandler = createRevokePushSubscriptionRouteHandler(pool);

    const result = revokeHandler({ params: { id: "foo" }, identity, body: {} });

    await expect(result).rejects.toThrow(ValidationError);
    await expect(result).rejects.toMatchObject({ code: "validation_failed", details: { field: "id" } });
  });
});
