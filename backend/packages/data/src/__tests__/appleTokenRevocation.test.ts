import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import {
  createAppleTokenRevoker,
  unconfiguredAppleTokenRevoker,
  type AppleTokenRevoker,
} from "../auth/appleTokenRevocation.js";
import { listTenantAppleRefreshTokens } from "../auth/externalIdentitiesStore.js";
import type { ExternalIdentityNoticeMailer } from "../auth/externalIdentityNoticeMail.js";
import { createExternalIdentityProviderRegistry } from "../auth/externalIdentityProviders.js";
import { completeExternalSignIn, finishExternalSignIn, startExternalSignIn } from "../auth/externalSignInActions.js";
import { handoffChallengeOf } from "../auth/externalSignInHandoffsStore.js";
import { logger as authLogger } from "../auth/logger.js";
import { createSession } from "../auth/sessionsStore.js";
import { createUser } from "../auth/usersStore.js";
import { getOrCreateTenantDataKey } from "../credentials/tenantKeysStore.js";
import { withTransaction } from "../db/pool.js";
import { beginTenantDeletion } from "../tenancy/deleteAccount.js";
import { logger as tenancyLogger } from "../tenancy/logger.js";
import { handleTenantPurgeTask, type TenantPurgeDirs } from "../tenancy/tenantPurgeJob.js";
import { startTestOidcProvider, type TestOidcProvider } from "../testSupport/testOidcProvider.js";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

const TEAM_ID = "TEAM123456";
const SERVICES_ID = "com.example.alldots.web";
const BUNDLE_ID = "com.example.alldots";
const GOOGLE_CLIENT_ID = "google-client";
const GOOGLE_CLIENT_SECRET = "google-secret";
const REDIRECT_URI = "https://app.example.test/api/auth/external/callback";
const FORM_POST_REDIRECT_URI = "https://app.example.test/api/auth/external/callback/apple";

const noticeMailer: ExternalIdentityNoticeMailer = { async sendExternalIdentityNotice() {} };

let adminPool: Pool;
// Production code runs on a pool that row-level security applies to.
let pool: Pool;
let apple: TestOidcProvider;
let google: TestOidcProvider;
let dirs: TenantPurgeDirs;
let root: string;

beforeAll(async () => {
  adminPool = getTestPool();
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  // The signed client secret is verified in externalSignInActions.test.ts; here any JWT-shaped secret passes.
  apple = await startTestOidcProvider({
    clientId: SERVICES_ID,
    nativeClientId: BUNDLE_ID,
    clientSecret: async (secret) => secret.split(".").length === 3,
    authorizationResponseIss: false,
  });
  google = await startTestOidcProvider({ clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET });
  root = await mkdtemp(join(tmpdir(), "apple-token-revocation-"));
  dirs = { files: join(root, "files"), mailAttachments: join(root, "mail") };
});

afterAll(async () => {
  try {
    await apple.stop();
    await google.stop();
    await rm(root, { recursive: true, force: true });
    await pool.end();
  } finally {
    await adminPool.end();
  }
});

beforeEach(async () => {
  await resetDatabase(adminPool);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function registry(appleClient: { bundleId?: string | null } = {}) {
  return createExternalIdentityProviderRegistry({
    clients: {
      google: { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET },
      apple: {
        teamId: TEAM_ID,
        keyId: "KEY1234567",
        servicesId: SERVICES_ID,
        bundleId: appleClient.bundleId === undefined ? BUNDLE_ID : appleClient.bundleId,
        privateKey: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
      },
    },
    issuers: { google: google.issuer, apple: apple.issuer },
    execute: apple.execute,
  });
}

interface Account {
  tenantId: string;
  userId: string;
  sessionId: string;
}

async function account(): Promise<Account> {
  const tenantId = await createTestTenant(adminPool);
  const user = await createUser(adminPool, { tenantId, email: `${randomUUID()}@example.com`, passwordHash: "unused" });
  const session = await createSession(adminPool, {
    userId: user.id,
    tokenHash: `hash-${randomUUID()}`,
    platform: "web",
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return { tenantId, userId: user.id, sessionId: session.id };
}

/** Links an identity of `provider` to the account through the browser flow; Apple's form post arrives as the query. */
async function link(owner: Account, provider: "apple" | "google", subject: string): Promise<void> {
  const providers = registry();
  const op = provider === "apple" ? apple : google;
  const started = await runAsSystem("test", () =>
    startExternalSignIn(pool, providers, {
      provider,
      purpose: "link",
      platform: "web",
      userId: owner.userId,
      sessionId: owner.sessionId,
      redirectUri: REDIRECT_URI,
      formPostRedirectUri: FORM_POST_REDIRECT_URI,
    }),
  );
  const answered = await op.authorize(started.authorizeUrl);
  const callbackUrl = new URL(REDIRECT_URI);
  callbackUrl.search = answered.search;
  op.setNextIdToken({ sub: subject });
  const completion = await runAsSystem("test", () =>
    completeExternalSignIn(pool, providers, noticeMailer, {
      callbackUrl,
      formPostRedirectUri: FORM_POST_REDIRECT_URI,
      browserBinding: started.browserBinding,
      userAgent: null,
      device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
    }),
  );
  expect(completion.outcome).toEqual({ result: "linked" });
}

interface StoredColumns {
  provider: string;
  ciphertext: Buffer | null;
  nonce: Buffer | null;
  client_id: string | null;
}

async function storedColumns(userId: string): Promise<StoredColumns[]> {
  const { rows } = await adminPool.query<StoredColumns>(
    `SELECT provider, refresh_token_ciphertext AS ciphertext, refresh_token_nonce AS nonce,
            refresh_token_client_id AS client_id
       FROM user_external_identities WHERE user_id = $1 ORDER BY created_at`,
    [userId],
  );
  return rows;
}

function openTokens(tenantId: string) {
  return runInTenant(tenantId, () => withTransaction(pool, (client) => listTenantAppleRefreshTokens(client, tenantId)));
}

async function beginDeletion(tenantId: string): Promise<void> {
  await runInTenant(tenantId, () => withTransaction(pool, (client) => beginTenantDeletion(client, tenantId)));
}

async function keyCount(tenantId: string): Promise<number> {
  const { rows } = await adminPool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM tenant_keys WHERE tenant_id = $1",
    [tenantId],
  );
  return rows[0]?.n ?? -1;
}

async function tenantStatus(tenantId: string): Promise<string | null> {
  const { rows } = await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [tenantId]);
  return rows[0]?.status ?? null;
}

/** The real revoker, noting how many key rows the tenant had at each revocation. */
function observedRevoker(tenantId: string, inner: AppleTokenRevoker = createAppleTokenRevoker(registry())) {
  const keyRowsAtRevocation: number[] = [];
  const revoker: AppleTokenRevoker = {
    async revokeRefreshToken(refreshToken) {
      keyRowsAtRevocation.push(await keyCount(tenantId));
      await inner.revokeRefreshToken(refreshToken);
    },
  };
  return { revoker, keyRowsAtRevocation };
}

describe("keeping an Apple refresh token", () => {
  it("stores an Apple link's refresh token sealed under the tenant key, for the services id", async () => {
    const owner = await account();

    await link(owner, "apple", "apple-subject-1");

    const token = apple.issuedRefreshTokens().at(-1) ?? "";
    const [stored] = await storedColumns(owner.userId);
    expect(stored?.client_id).toBe(SERVICES_ID);
    expect(stored?.nonce?.length).toBeGreaterThan(0);
    expect(stored?.ciphertext?.includes(Buffer.from(token))).toBe(false);
    expect(await keyCount(owner.tenantId)).toBe(1);
    expect(await openTokens(owner.tenantId)).toEqual([
      { identityId: expect.any(String), clientId: SERVICES_ID, token },
    ]);
  });

  it("carries an app's Apple link through its completion and seals the refresh token only when it is finished", async () => {
    const owner = await account();
    const providers = registry();
    const handoffVerifier = randomUUID();
    const started = await runAsSystem("test", () =>
      startExternalSignIn(pool, providers, {
        provider: "apple",
        purpose: "link",
        platform: "android",
        handoffChallenge: handoffChallengeOf(handoffVerifier),
        userId: owner.userId,
        sessionId: owner.sessionId,
        redirectUri: REDIRECT_URI,
        formPostRedirectUri: FORM_POST_REDIRECT_URI,
      }),
    );
    const answered = await apple.authorize(started.authorizeUrl);
    const callbackUrl = new URL(REDIRECT_URI);
    callbackUrl.search = answered.search;
    apple.setNextIdToken({ sub: "apple-subject-1" });

    const completion = await runAsSystem("test", () =>
      completeExternalSignIn(pool, providers, noticeMailer, {
        callbackUrl,
        formPostRedirectUri: FORM_POST_REDIRECT_URI,
        browserBinding: null,
        userAgent: null,
        device: { deviceId: null, deviceName: null, deviceKind: "browser", osVersion: null, appVersion: null },
      }),
    );

    expect(completion).toEqual({
      platform: "android",
      outcome: { result: "completionPending", code: expect.any(String) },
    });
    const token = apple.issuedRefreshTokens().at(-1) ?? "";
    expect(await storedColumns(owner.userId)).toEqual([]);
    const { rows: held } = await adminPool.query<{ ciphertext: Buffer | null; client_id: string | null }>(
      "SELECT refresh_token_ciphertext AS ciphertext, refresh_token_client_id AS client_id FROM external_sign_in_completions",
    );
    expect(held).toHaveLength(1);
    expect(held[0]?.client_id).toBe(SERVICES_ID);
    expect(held[0]?.ciphertext?.includes(Buffer.from(token))).toBe(false);
    if (completion.outcome.result !== "completionPending") throw new Error("expected a completion code");
    const code = completion.outcome.code;

    const finished = await runAsSystem("test", () =>
      finishExternalSignIn(pool, noticeMailer, {
        completion: code,
        handoffVerifier,
        platform: "android",
        userId: owner.userId,
        sessionId: owner.sessionId,
      }),
    );

    expect(finished).toEqual({ result: "linked" });
    expect(await openTokens(owner.tenantId)).toEqual([
      { identityId: expect.any(String), clientId: SERVICES_ID, token },
    ]);
    const { rows: left } = await adminPool.query("SELECT 1 FROM external_sign_in_completions");
    expect(left).toEqual([]);
  });

  it("stores nothing for a Google link", async () => {
    const owner = await account();

    await link(owner, "google", "google-subject-1");

    expect(await storedColumns(owner.userId)).toEqual([
      { provider: "google", ciphertext: null, nonce: null, client_id: null },
    ]);
    expect(await openTokens(owner.tenantId)).toEqual([]);
  });

  it("opens only on its own identity: the same ciphertext under another identity id does not open", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    // No production path renames an identity; a new id stands in for a ciphertext copied to another identity's row.
    await adminPool.query("UPDATE user_external_identities SET id = gen_random_uuid() WHERE user_id = $1", [
      owner.userId,
    ]);

    await expect(openTokens(owner.tenantId)).rejects.toThrow();
  });

  it("opens only in its own tenant: copied to another tenant's identity, it does not open there", async () => {
    const a = await account();
    const b = await account();
    await link(a, "apple", "apple-subject-a");
    await link(b, "apple", "apple-subject-b");
    // No production path moves a token between tenants; the copy stands in for a stolen ciphertext.
    await adminPool.query(
      `UPDATE user_external_identities AS target
          SET refresh_token_ciphertext = source.refresh_token_ciphertext,
              refresh_token_nonce = source.refresh_token_nonce
         FROM user_external_identities AS source
        WHERE source.user_id = $1 AND target.user_id = $2`,
      [a.userId, b.userId],
    );

    await expect(openTokens(b.tenantId)).rejects.toThrow();
    expect((await openTokens(a.tenantId)).map((token) => token.clientId)).toEqual([SERVICES_ID]);
  });

  it("refuses a token on a non-Apple identity and a partly stored token", async () => {
    const owner = await account();
    await link(owner, "google", "google-subject-1");

    await expect(
      adminPool.query(
        `UPDATE user_external_identities
            SET refresh_token_ciphertext = '\\x00', refresh_token_nonce = '\\x00', refresh_token_client_id = 'x'
          WHERE user_id = $1`,
        [owner.userId],
      ),
    ).rejects.toMatchObject({ constraint: "user_external_identities_refresh_token_check" });
    await link(await account(), "apple", "apple-subject-2");
    await expect(
      adminPool.query("UPDATE user_external_identities SET refresh_token_client_id = NULL WHERE provider = 'apple'"),
    ).rejects.toMatchObject({ constraint: "user_external_identities_refresh_token_check" });
  });
});

describe("deleting an account that holds an Apple refresh token", () => {
  it("keeps the tenant key at deletion start, which shreds it for a tenant without one", async () => {
    const withApple = await account();
    const withGoogle = await account();
    await link(withApple, "apple", "apple-subject-1");
    await link(withGoogle, "google", "google-subject-1");
    // A Google-only tenant with a key of its own, as any stored credential creates.
    await runInTenant(withGoogle.tenantId, () => withTransaction(pool, (client) => getOrCreateTenantDataKey(client)));

    await beginDeletion(withApple.tenantId);
    await beginDeletion(withGoogle.tenantId);

    expect(await keyCount(withApple.tenantId)).toBe(1);
    expect(await keyCount(withGoogle.tenantId)).toBe(0);
  });

  it("revokes each token once with its client, before the key is deleted, then finishes the purge", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    const token = apple.issuedRefreshTokens().at(-1) ?? "";
    const revocationsBefore = apple.revocations().length;
    await beginDeletion(owner.tenantId);
    const { revoker, keyRowsAtRevocation } = observedRevoker(owner.tenantId);

    await handleTenantPurgeTask(pool, dirs, {}, revoker);

    expect(apple.revocations().slice(revocationsBefore)).toEqual([
      { clientId: SERVICES_ID, token, tokenTypeHint: "refresh_token" },
    ]);
    expect(keyRowsAtRevocation).toEqual([1]);
    expect(await tenantStatus(owner.tenantId)).toBeNull();
    expect(await keyCount(owner.tenantId)).toBe(0);
    expect(await storedColumns(owner.userId)).toEqual([]);
  });

  it("revokes a token issued to the bundle id with the bundle id", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    // The native flow's exchange is covered over HTTP; here the stored client id stands in for it.
    await adminPool.query("UPDATE user_external_identities SET refresh_token_client_id = $2 WHERE user_id = $1", [
      owner.userId,
      BUNDLE_ID,
    ]);
    const revocationsBefore = apple.revocations().length;
    await beginDeletion(owner.tenantId);

    await handleTenantPurgeTask(pool, dirs, {}, createAppleTokenRevoker(registry()));

    expect(
      apple
        .revocations()
        .slice(revocationsBefore)
        .map((revocation) => revocation.clientId),
    ).toEqual([BUNDLE_ID]);
    expect(await tenantStatus(owner.tenantId)).toBeNull();
  });

  it.each<[string, { status: number; error?: string } | "drop"]>([
    ["an error answer", { status: 500 }],
    ["a refused client", { status: 401, error: "invalid_client" }],
    ["a dropped connection", "drop"],
  ])("fails the purge on %s, keeping key and token, and a later run revokes and finishes", async (_name, failure) => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    const token = apple.issuedRefreshTokens().at(-1) ?? "";
    await beginDeletion(owner.tenantId);
    const revocationsBefore = apple.revocations().length;
    apple.failNextRevocation(failure);
    const revoker = createAppleTokenRevoker(registry());

    await expect(handleTenantPurgeTask(pool, dirs, {}, revoker)).rejects.toBeInstanceOf(AggregateError);

    expect(await tenantStatus(owner.tenantId)).toBe("deleting");
    expect(await keyCount(owner.tenantId)).toBe(1);
    expect(apple.revocations().length).toBe(revocationsBefore);
    expect((await openTokens(owner.tenantId)).map((stored) => stored.token)).toEqual([token]);

    await handleTenantPurgeTask(pool, dirs, {}, revoker);

    expect(
      apple
        .revocations()
        .slice(revocationsBefore)
        .map((revocation) => revocation.token),
    ).toEqual([token]);
    expect(await tenantStatus(owner.tenantId)).toBeNull();
    expect(await keyCount(owner.tenantId)).toBe(0);
  });

  it("forgets a revoked token, so a purge interrupted after the revocation does not revoke it again", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    await beginDeletion(owner.tenantId);
    const revocationsBefore = apple.revocations().length;
    const shutdown = new AbortController();
    const real = createAppleTokenRevoker(registry());
    // The worker shuts down while Apple is answering; the purge stops at its next checkpoint.
    const revoker: AppleTokenRevoker = {
      async revokeRefreshToken(refreshToken) {
        await real.revokeRefreshToken(refreshToken);
        shutdown.abort();
      },
    };

    await handleTenantPurgeTask(pool, dirs, { abortSignal: shutdown.signal }, revoker);
    expect(await tenantStatus(owner.tenantId)).toBe("deleting");
    expect(await storedColumns(owner.userId)).toEqual([
      { provider: "apple", ciphertext: null, nonce: null, client_id: null },
    ]);

    await handleTenantPurgeTask(pool, dirs, {}, revoker);

    expect(apple.revocations().length - revocationsBefore).toBe(1);
    expect(await tenantStatus(owner.tenantId)).toBeNull();
  });

  it("counts invalid_grant as revoked and finishes the purge", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    await beginDeletion(owner.tenantId);
    apple.failNextRevocation({ status: 400, error: "invalid_grant" });

    await handleTenantPurgeTask(pool, dirs, {}, createAppleTokenRevoker(registry()));

    expect(await tenantStatus(owner.tenantId)).toBeNull();
    expect(await keyCount(owner.tenantId)).toBe(0);
  });

  it("does not purge without a revoker, or with no Apple client for the token's client id", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    await beginDeletion(owner.tenantId);

    await expect(handleTenantPurgeTask(pool, dirs, {}, unconfiguredAppleTokenRevoker)).rejects.toBeInstanceOf(
      AggregateError,
    );
    await expect(handleTenantPurgeTask(pool, dirs)).rejects.toBeInstanceOf(AggregateError);
    await adminPool.query("UPDATE user_external_identities SET refresh_token_client_id = $2 WHERE user_id = $1", [
      owner.userId,
      BUNDLE_ID,
    ]);
    await expect(
      handleTenantPurgeTask(pool, dirs, {}, createAppleTokenRevoker(registry({ bundleId: null }))),
    ).rejects.toBeInstanceOf(AggregateError);

    expect(await tenantStatus(owner.tenantId)).toBe("deleting");
    expect(await keyCount(owner.tenantId)).toBe(1);
  });

  it("fails the purge when tokens are stored but the key is gone", async () => {
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    await beginDeletion(owner.tenantId);
    // Nothing in production deletes the key while a token is stored; this is the state the ordering rules out.
    await adminPool.query("DELETE FROM tenant_keys WHERE tenant_id = $1", [owner.tenantId]);
    const revocationsBefore = apple.revocations().length;

    await expect(handleTenantPurgeTask(pool, dirs, {}, createAppleTokenRevoker(registry()))).rejects.toBeInstanceOf(
      AggregateError,
    );

    expect(apple.revocations().length).toBe(revocationsBefore);
    expect(await tenantStatus(owner.tenantId)).toBe("deleting");
  });

  it("logs no token on the way, including a failed run", async () => {
    const spies = [authLogger, tenancyLogger].flatMap((logger) => [
      vi.spyOn(logger, "info"),
      vi.spyOn(logger, "warn"),
      vi.spyOn(logger, "error"),
    ]);
    const owner = await account();
    await link(owner, "apple", "apple-subject-1");
    await beginDeletion(owner.tenantId);
    apple.failNextRevocation({ status: 500 });
    const revoker = createAppleTokenRevoker(registry());
    await expect(handleTenantPurgeTask(pool, dirs, {}, revoker)).rejects.toBeInstanceOf(AggregateError);
    apple.failNextRevocation({ status: 400, error: "invalid_grant" });
    await handleTenantPurgeTask(pool, dirs, {}, revoker);

    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    expect(logged).toContain("tenant_purge_failed");
    expect(logged).toContain("apple_token_already_invalid");
    for (const token of apple.issuedRefreshTokens()) expect(logged).not.toContain(token);
  });
});
