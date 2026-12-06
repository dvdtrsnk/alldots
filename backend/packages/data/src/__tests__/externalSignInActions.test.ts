import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import type { ExternalIdentityNoticeMailer } from "../auth/externalIdentityNoticeMail.js";
import { createExternalIdentityProviderRegistry } from "../auth/externalIdentityProviders.js";
import {
  completeExternalSignIn,
  startExternalSignIn,
  type ExternalSignInOutcome,
} from "../auth/externalSignInActions.js";
import { handleExternalSignInStatesSweepTask } from "../auth/externalSignInStatesStore.js";
import { logger } from "../auth/logger.js";
import { createSession } from "../auth/sessionsStore.js";
import { createUser } from "../auth/usersStore.js";
import { startTestOidcProvider, type TestOidcProvider } from "../testSupport/testOidcProvider.js";
import { getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { tenantForNextTestUser } from "../testSupport/tenantFixtures.js";

const CLIENT_ID = "google-client";
const CLIENT_SECRET = "google-secret";
const REDIRECT_URI = "https://app.example.test/api/auth/external/callback";

let pool: Pool;
let op: TestOidcProvider;

beforeAll(async () => {
  pool = getTestPool();
  op = await startTestOidcProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
});

afterAll(async () => {
  try {
    await op.stop();
  } finally {
    await pool.end();
  }
});

function registryFor(provider: TestOidcProvider) {
  return createExternalIdentityProviderRegistry({
    clients: { google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET } },
    issuers: { google: provider.issuer },
    execute: provider.execute,
  });
}

/** Notices are covered by externalSignInHttp.test.ts; here a send only has to succeed silently. */
const noticeMailer: ExternalIdentityNoticeMailer = { async sendExternalIdentityNotice() {} };

async function signedInUser(): Promise<{ userId: string; sessionId: string }> {
  const user = await createUser(pool, {
    tenantId: await tenantForNextTestUser(pool),
    email: `${randomUUID()}@example.com`,
    passwordHash: "unused",
  });
  const session = await createSession(pool, {
    userId: user.id,
    tokenHash: `hash-${randomUUID()}`,
    platform: "web",
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return { userId: user.id, sessionId: session.id };
}

interface Flow {
  outcome: ExternalSignInOutcome;
  /** The user the link was started for. */
  userId: string;
  /** Every secret value the flow handled. */
  secrets: string[];
}

/** Starts a link, lets `provider` answer and completes it, collecting every secret value on the way. */
async function runFlow(
  provider: TestOidcProvider,
  options: {
    error?: string;
    beforeCallback?: () => Promise<void>;
    dropBinding?: boolean;
    noticeMailer?: ExternalIdentityNoticeMailer;
  } = {},
): Promise<Flow> {
  const registry = registryFor(provider);
  const { userId, sessionId } = await signedInUser();
  const started = await runAsSystem("test", () =>
    startExternalSignIn(pool, registry, {
      provider: "google",
      purpose: "link",
      platform: "web",
      userId,
      sessionId,
      redirectUri: REDIRECT_URI,
    }),
  );
  const authorizeUrl = new URL(started.authorizeUrl);
  const callbackUrl = await provider.authorize(started.authorizeUrl, options.error ? { error: options.error } : {});
  const { rows } = await pool.query<{ code_verifier: string }>(
    "SELECT code_verifier FROM external_sign_in_states WHERE user_id = $1",
    [userId],
  );
  await options.beforeCallback?.();
  const completion = await runAsSystem("test", () =>
    completeExternalSignIn(pool, registry, options.noticeMailer ?? noticeMailer, {
      callbackUrl,
      browserBinding: options.dropBinding ? null : started.browserBinding,
      userAgent: null,
      device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
    }),
  );
  const secrets = [
    started.browserBinding,
    authorizeUrl.searchParams.get("state"),
    authorizeUrl.searchParams.get("nonce"),
    authorizeUrl.searchParams.get("code_challenge"),
    callbackUrl.searchParams.get("code"),
    ...rows.map((row) => row.code_verifier),
    ...provider.issuedIdTokens(),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  // Every flow here starts on the web, so every answer goes back to the web, used state or not.
  expect(completion.platform).toBe("web");
  return { outcome: completion.outcome, userId, secrets };
}

describe("external sign-in actions", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  let logged: () => string;

  beforeEach(async () => {
    await resetDatabase(pool);
    warn = vi.spyOn(logger, "warn");
    error = vi.spyOn(logger, "error");
    const info = vi.spyOn(logger, "info");
    const debug = vi.spyOn(logger, "debug");
    logged = () => JSON.stringify([warn.mock.calls, error.mock.calls, info.mock.calls, debug.mock.calls]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function expectNoSecretLogged(flow: Flow): void {
    expect(flow.secrets.length).toBeGreaterThanOrEqual(5);
    const text = logged();
    for (const secret of flow.secrets) expect(text).not.toContain(secret);
  }

  it("links without logging", async () => {
    const flow = await runFlow(op);
    expect(flow.outcome).toEqual({ result: "linked" });
    expect(logged()).toBe("[[],[],[],[]]");
    expectNoSecretLogged(flow);
  });

  it("logs a link notice that cannot be sent with the user id and the failure's description, and still links", async () => {
    const failure = Object.assign(new Error("550 person@example.com: mailbox unavailable"), {
      code: "EENVELOPE",
      responseCode: 550,
    });
    const failing: ExternalIdentityNoticeMailer = {
      async sendExternalIdentityNotice() {
        throw failure;
      },
    };

    const flow = await runFlow(op, { noticeMailer: failing });

    expect(flow.outcome).toEqual({ result: "linked" });
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0]).toEqual([
      {
        userId: flow.userId,
        kind: "externalIdentityLinked",
        err: { errorName: "Error", errorCode: "EENVELOPE", responseCode: 550 },
      },
      "external_identity_notice_failed",
    ]);
    // The SMTP answer can echo the address, so the error's message is not logged.
    expect(logged()).not.toContain("person@example.com");
  });

  it("warns that the state is unusable, not the state itself, when the binding is missing", async () => {
    const flow = await runFlow(op, { dropBinding: true });
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn.mock.calls).toEqual([[{ reason: "state_unusable" }, "external_sign_in_failed"]]);
    expectNoSecretLogged(flow);
  });

  it("warns that the state is unusable when it expired", async () => {
    const flow = await runFlow(op, {
      // Production writes states valid for ten minutes; ageing the row stands in for waiting them out.
      beforeCallback: async () => {
        await pool.query("UPDATE external_sign_in_states SET expires_at = now() - interval '1 second'");
      },
    });
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn.mock.calls).toEqual([[{ reason: "state_unusable" }, "external_sign_in_failed"]]);
    expectNoSecretLogged(flow);
  });

  it("logs nothing for a cancelled sign-in", async () => {
    const flow = await runFlow(op, { error: "access_denied" });
    expect(flow.outcome).toEqual({ result: "external_sign_in_cancelled" });
    expect(logged()).toBe("[[],[],[],[]]");
  });

  it("warns with the library's code when the provider refuses the grant", async () => {
    op.refuseNextTokenRequest("invalid_grant");
    const flow = await runFlow(op);
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn.mock.calls).toEqual([[{ reason: "OAUTH_RESPONSE_BODY_ERROR" }, "external_sign_in_failed"]]);
    expect(error).not.toHaveBeenCalled();
    expectNoSecretLogged(flow);
  });

  it.each([
    ["a wrong nonce", { nonce: "another-nonce" }],
    ["a foreign signature", { foreignSignature: true }],
  ])("warns with the library's code for an ID token with %s", async (_name, overrides) => {
    op.setNextIdToken(overrides);
    const flow = await runFlow(op);
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toBe("external_sign_in_failed");
    expect(warn.mock.calls[0]?.[0]).toEqual({ reason: expect.stringMatching(/^OAUTH_[A-Z_]+$/) });
    expect(error).not.toHaveBeenCalled();
    expectNoSecretLogged(flow);
  });

  it("fails a token response without an ID token, which openid-client itself rejects", async () => {
    op.setNextIdToken({ omit: true });
    const flow = await runFlow(op);
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn.mock.calls).toEqual([[{ reason: "OAUTH_INVALID_RESPONSE" }, "external_sign_in_failed"]]);
    expectNoSecretLogged(flow);
  });

  it("warns when the starting session is no longer active", async () => {
    const flow = await runFlow(op, {
      beforeCallback: async () => {
        await pool.query("UPDATE sessions SET revoked_at = now()");
      },
    });
    expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
    expect(warn.mock.calls).toEqual([[{ reason: "session_or_tenant_inactive" }, "external_sign_in_failed"]]);
    expectNoSecretLogged(flow);
  });

  it("logs an error with only the error's name and code when the provider cannot be reached", async () => {
    const unreachable = await startTestOidcProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    let stopped = false;
    try {
      const flow = await runFlow(unreachable, {
        beforeCallback: async () => {
          await unreachable.stop();
          stopped = true;
        },
      });
      expect(flow.outcome).toEqual({ result: "external_sign_in_failed" });
      expect(warn).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]?.[1]).toBe("external_sign_in_exchange_failed");
      expect(Object.keys(error.mock.calls[0]?.[0] ?? {}).sort()).toEqual(["code", "errorName"]);
      expectNoSecretLogged(flow);
    } finally {
      if (!stopped) await unreachable.stop();
    }
  });
});

describe("handleExternalSignInStatesSweepTask", () => {
  beforeEach(async () => {
    await resetDatabase(pool);
  });

  it("deletes states expired for over an hour, used or not, and keeps the others", async () => {
    const { userId, sessionId } = await signedInUser();
    const registry = registryFor(op);
    const start = () =>
      runAsSystem("test", () =>
        startExternalSignIn(pool, registry, {
          provider: "google",
          purpose: "link",
          platform: "web",
          userId,
          sessionId,
          redirectUri: REDIRECT_URI,
        }),
      );
    for (let i = 0; i < 4; i++) await start();
    const { rows: ids } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_states ORDER BY id");
    const [expiredUnused, expiredUsed, recentlyExpired, live] = ids.map((row) => row.id);
    // Production writes states valid for ten minutes; ageing the rows stands in for waiting them out.
    await pool.query(
      `UPDATE external_sign_in_states SET expires_at = now() - interval '61 minutes' WHERE id = ANY($1::uuid[])`,
      [[expiredUnused, expiredUsed]],
    );
    await pool.query("UPDATE external_sign_in_states SET used_at = now() WHERE id = $1", [expiredUsed]);
    await pool.query("UPDATE external_sign_in_states SET expires_at = now() - interval '59 minutes' WHERE id = $1", [
      recentlyExpired,
    ]);

    const result = await runAsSystem("test", () => handleExternalSignInStatesSweepTask(pool));

    expect(result).toEqual({ deleted: 2, deletedHandoffs: 0 });
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_states ORDER BY id");
    expect(rows.map((row) => row.id)).toEqual([recentlyExpired, live].sort());
  });

  it("also deletes handoffs expired for over an hour, used or not, and keeps the others", async () => {
    op.setNextIdToken({ sub: "sweep-subject" });
    expect((await runFlow(op)).outcome).toEqual({ result: "linked" });
    const registry = registryFor(op);
    const handOff = async () => {
      const started = await runAsSystem("test", () =>
        startExternalSignIn(pool, registry, {
          provider: "google",
          purpose: "signIn",
          platform: "ios",
          handoffChallenge: "A".repeat(43),
          redirectUri: REDIRECT_URI,
        }),
      );
      op.setNextIdToken({ sub: "sweep-subject" });
      const callbackUrl = await op.authorize(started.authorizeUrl);
      const completion = await runAsSystem("test", () =>
        completeExternalSignIn(pool, registry, noticeMailer, {
          callbackUrl,
          browserBinding: null,
          userAgent: null,
          device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
        }),
      );
      expect(completion).toEqual({ platform: "ios", outcome: { result: "handoff", code: expect.any(String) } });
    };
    for (let i = 0; i < 4; i++) await handOff();
    const { rows: ids } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_handoffs ORDER BY id");
    const [expiredUnused, expiredUsed, recentlyExpired, live] = ids.map((row) => row.id);
    // Production writes handoffs valid for two minutes; ageing the rows stands in for waiting them out.
    await pool.query(
      `UPDATE external_sign_in_handoffs SET expires_at = now() - interval '61 minutes' WHERE id = ANY($1::uuid[])`,
      [[expiredUnused, expiredUsed]],
    );
    await pool.query("UPDATE external_sign_in_handoffs SET used_at = now() WHERE id = $1", [expiredUsed]);
    await pool.query("UPDATE external_sign_in_handoffs SET expires_at = now() - interval '59 minutes' WHERE id = $1", [
      recentlyExpired,
    ]);

    const result = await runAsSystem("test", () => handleExternalSignInStatesSweepTask(pool));

    expect(result).toEqual({ deleted: 0, deletedHandoffs: 2 });
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_handoffs ORDER BY id");
    expect(rows.map((row) => row.id)).toEqual([recentlyExpired, live].sort());
  });
});
