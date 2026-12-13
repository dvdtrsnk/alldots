import { generateKeyPairSync, randomUUID, type KeyObject } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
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
import {
  createExternalSignInState,
  handleExternalSignInStatesSweepTask,
  recordExternalSignInProviderName,
} from "../auth/externalSignInStatesStore.js";
import { ValidationError } from "../errors.js";
import { withTransaction } from "../db/pool.js";
import { logger } from "../auth/logger.js";
import { createSession } from "../auth/sessionsStore.js";
import { createUser } from "../auth/usersStore.js";
import { startTestOidcProvider, type TestOidcProvider } from "../testSupport/testOidcProvider.js";
import { getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { tenantForNextTestUser } from "../testSupport/tenantFixtures.js";

const CLIENT_ID = "google-client";
const CLIENT_SECRET = "google-secret";
const REDIRECT_URI = "https://app.example.test/api/auth/external/callback";
const FORM_POST_REDIRECT_URI = "https://app.example.test/api/auth/external/callback/apple";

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
      formPostRedirectUri: FORM_POST_REDIRECT_URI,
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
      formPostRedirectUri: FORM_POST_REDIRECT_URI,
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
          formPostRedirectUri: FORM_POST_REDIRECT_URI,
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

    expect(result).toEqual({ deleted: 2, deletedHandoffs: 0, deletedCompletions: 0 });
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
          formPostRedirectUri: FORM_POST_REDIRECT_URI,
        }),
      );
      op.setNextIdToken({ sub: "sweep-subject" });
      const callbackUrl = await op.authorize(started.authorizeUrl);
      const completion = await runAsSystem("test", () =>
        completeExternalSignIn(pool, registry, noticeMailer, {
          callbackUrl,
          formPostRedirectUri: FORM_POST_REDIRECT_URI,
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

    expect(result).toEqual({ deleted: 0, deletedHandoffs: 2, deletedCompletions: 0 });
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_handoffs ORDER BY id");
    expect(rows.map((row) => row.id)).toEqual([recentlyExpired, live].sort());
  });

  it("also deletes completions once they expired, and keeps the live ones", async () => {
    const { userId, sessionId } = await signedInUser();
    const registry = registryFor(op);
    const storeCompletion = async () => {
      const started = await runAsSystem("test", () =>
        startExternalSignIn(pool, registry, {
          provider: "google",
          purpose: "link",
          platform: "ios",
          handoffChallenge: "A".repeat(43),
          userId,
          sessionId,
          redirectUri: REDIRECT_URI,
          formPostRedirectUri: FORM_POST_REDIRECT_URI,
        }),
      );
      op.setNextIdToken({ sub: `sweep-subject-${randomUUID()}` });
      const callbackUrl = await op.authorize(started.authorizeUrl);
      const completion = await runAsSystem("test", () =>
        completeExternalSignIn(pool, registry, noticeMailer, {
          callbackUrl,
          formPostRedirectUri: FORM_POST_REDIRECT_URI,
          browserBinding: null,
          userAgent: null,
          device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
        }),
      );
      expect(completion).toEqual({
        platform: "ios",
        outcome: { result: "completionPending", code: expect.any(String) },
      });
    };
    for (let i = 0; i < 3; i++) await storeCompletion();
    const { rows: ids } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_completions ORDER BY id");
    const [expired, alsoExpired, live] = ids.map((row) => row.id);
    // Production writes completions valid for two minutes; ageing the rows stands in for waiting them out.
    await pool.query(
      "UPDATE external_sign_in_completions SET expires_at = now() - interval '1 second' WHERE id = ANY($1::uuid[])",
      [[expired, alsoExpired]],
    );

    const result = await runAsSystem("test", () => handleExternalSignInStatesSweepTask(pool));

    expect(result).toEqual({ deleted: 0, deletedHandoffs: 0, deletedCompletions: 2 });
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM external_sign_in_completions");
    expect(rows.map((row) => row.id)).toEqual([live]);
  });
});

describe("Sign in with Apple", () => {
  const TEAM_ID = "TEAM123456";
  const KEY_ID = "KEY1234567";
  const SERVICES_ID = "com.example.alldots.web";
  const configured = generateKeyPairSync("ec", { namedCurve: "P-256" });
  let apple: TestOidcProvider;

  /** Accepts a client secret only when it verifies with the configured key and carries the claims Apple requires. */
  async function verifiesWithConfiguredKey(secret: string): Promise<boolean> {
    try {
      await jwtVerify(secret, configured.publicKey, {
        algorithms: ["ES256"],
        issuer: TEAM_ID,
        subject: SERVICES_ID,
        audience: "https://appleid.apple.com",
      });
      return true;
    } catch {
      return false;
    }
  }

  beforeAll(async () => {
    apple = await startTestOidcProvider({
      clientId: SERVICES_ID,
      clientSecret: verifiesWithConfiguredKey,
      authorizationResponseIss: false,
    });
  });

  afterAll(async () => {
    await apple.stop();
  });

  beforeEach(async () => {
    await resetDatabase(pool);
  });

  function appleRegistry(privateKey: KeyObject = configured.privateKey) {
    return createExternalIdentityProviderRegistry({
      clients: { apple: { teamId: TEAM_ID, keyId: KEY_ID, servicesId: SERVICES_ID, bundleId: null, privateKey } },
      issuers: { apple: apple.issuer },
      execute: apple.execute,
    });
  }

  /** Links with Apple; Apple's form post is forwarded to the shared callback as its query. */
  async function linkWithApple(privateKey?: KeyObject): Promise<ExternalSignInOutcome> {
    const registry = appleRegistry(privateKey);
    const { userId, sessionId } = await signedInUser();
    const started = await runAsSystem("test", () =>
      startExternalSignIn(pool, registry, {
        provider: "apple",
        purpose: "link",
        platform: "web",
        userId,
        sessionId,
        redirectUri: REDIRECT_URI,
        formPostRedirectUri: FORM_POST_REDIRECT_URI,
      }),
    );
    const posted = await apple.authorize(started.authorizeUrl);
    expect(`${posted.origin}${posted.pathname}`).toBe(FORM_POST_REDIRECT_URI);
    const callbackUrl = new URL(REDIRECT_URI);
    callbackUrl.search = posted.search;
    const completion = await runAsSystem("test", () =>
      completeExternalSignIn(pool, registry, noticeMailer, {
        callbackUrl,
        formPostRedirectUri: FORM_POST_REDIRECT_URI,
        browserBinding: started.browserBinding,
        userAgent: null,
        device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
      }),
    );
    return completion.outcome;
  }

  it("presents a client secret signed with the configured key, with the claims Apple requires", async () => {
    const before = Math.floor(Date.now() / 1000);
    const secretsBefore = apple.clientSecrets().length;

    expect(await linkWithApple()).toEqual({ result: "linked" });

    const secrets = apple.clientSecrets().slice(secretsBefore);
    expect(secrets).toHaveLength(1);
    const secret = secrets[0] ?? "";
    expect(decodeProtectedHeader(secret)).toEqual({ alg: "ES256", kid: KEY_ID });
    const { payload } = await jwtVerify(secret, configured.publicKey, { algorithms: ["ES256"] });
    expect(payload).toEqual({
      iss: TEAM_ID,
      sub: SERVICES_ID,
      aud: "https://appleid.apple.com",
      iat: expect.any(Number),
      exp: expect.any(Number),
    });
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300);
  });

  it("signs a new client secret for every grant", async () => {
    const secretsBefore = apple.clientSecrets().length;
    apple.setNextIdToken({ sub: "apple-subject-1" });
    expect(await linkWithApple()).toEqual({ result: "linked" });
    apple.setNextIdToken({ sub: "apple-subject-2" });
    expect(await linkWithApple()).toEqual({ result: "linked" });
    expect(apple.clientSecrets().slice(secretsBefore)).toHaveLength(2);
  });

  it("fails the sign-in when the secret is signed with another key, which Apple refuses", async () => {
    const outcome = await linkWithApple(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey);
    expect(outcome).toEqual({ result: "external_sign_in_failed" });
  });

  it("refuses a re-authentication with Apple at the start, before writing a state", async () => {
    const { userId, sessionId } = await signedInUser();
    const start = runAsSystem("test", () =>
      startExternalSignIn(pool, appleRegistry(), {
        provider: "apple",
        purpose: "reauthenticate",
        platform: "web",
        userId,
        sessionId,
        redirectUri: REDIRECT_URI,
        formPostRedirectUri: FORM_POST_REDIRECT_URI,
      }),
    );
    await expect(start).rejects.toBeInstanceOf(ValidationError);
    await expect(start).rejects.toMatchObject({ details: { field: "provider" } });
    const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM external_sign_in_states");
    expect(rows).toEqual([{ n: 0 }]);
  });

  describe("recordExternalSignInProviderName", () => {
    async function stateFor(provider: "apple" | "google"): Promise<string> {
      const created = await runAsSystem("test", () =>
        withTransaction(pool, (client) =>
          createExternalSignInState(client, { purpose: "signIn", platform: "web", provider }),
        ),
      );
      return created.state;
    }

    it("stores the name on an open Apple state", async () => {
      const state = await stateFor("apple");
      expect(
        await runAsSystem("test", () =>
          withTransaction(pool, (client) => recordExternalSignInProviderName(client, { state, name: "Jane" })),
        ),
      ).toBe(true);
      const { rows } = await pool.query<{ provider_name: string | null }>(
        "SELECT provider_name FROM external_sign_in_states",
      );
      expect(rows).toEqual([{ provider_name: "Jane" }]);
    });

    it("stores nothing on a Google state or an unknown one", async () => {
      const state = await stateFor("google");
      for (const named of [state, "unknown-state"]) {
        expect(
          await runAsSystem("test", () =>
            withTransaction(pool, (client) => recordExternalSignInProviderName(client, { state: named, name: "Jane" })),
          ),
        ).toBe(false);
      }
      const { rows } = await pool.query<{ provider_name: string | null }>(
        "SELECT provider_name FROM external_sign_in_states",
      );
      expect(rows).toEqual([{ provider_name: null }]);
    });
  });
});
