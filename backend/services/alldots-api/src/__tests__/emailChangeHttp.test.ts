import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runAsSystem } from "@alldots/shared";
import { createRuntimeRolePool, createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import {
  createSession,
  createUser,
  generateOpaqueToken,
  hashPassword,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  markSessionReauthenticated,
  withTransaction,
  type EmailChangeMailer,
  type PasswordResetMailer,
  type SendEmailChangeConfirmationInput,
  type SendEmailChangedNoticeInput,
  type SendPasswordResetEmailInput,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { CLIENT_IP_THROTTLE_LIMITS } from "../clientIpThrottle.js";

const PASSWORD = "s3cret-password";
const REQUEST_PATH = "/api/account/email-change/request";
const CONFIRM_PATH = "/api/account/email-change/confirm";
const moduleRegistry = await loadFullModuleRegistry();

const errorBody = z.object({
  error: z.object({ code: z.string(), details: z.object({ field: z.string() }).optional() }),
});
const tokenBody = z.object({ token: z.string() });
const sessionBody = z.object({ session: z.object({ id: z.string() }) });

interface Caller {
  userId: string;
  email: string;
  headers: { Authorization: string };
}

class RecordingMailer implements EmailChangeMailer, PasswordResetMailer {
  confirmations: SendEmailChangeConfirmationInput[] = [];
  notices: SendEmailChangedNoticeInput[] = [];
  resets: SendPasswordResetEmailInput[] = [];

  async sendEmailChangeConfirmation(input: SendEmailChangeConfirmationInput): Promise<void> {
    this.confirmations.push(input);
  }

  async sendEmailChangedNotice(input: SendEmailChangedNoticeInput): Promise<void> {
    this.notices.push(input);
  }

  async sendPasswordResetEmail(input: SendPasswordResetEmailInput): Promise<void> {
    this.resets.push(input);
  }
}

function tokenFromUrl(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
  if (!token) throw new Error(`expected a token in ${url}`);
  return token;
}

describe("email change routes", () => {
  let adminPool: Pool;
  let pool: Pool;
  let server: Server;
  let baseUrl: string;
  let mailer: RecordingMailer;

  beforeAll(async () => {
    adminPool = getTestPool();
    pool = await createRuntimeRolePool(adminPool, "alldots_data");
  });

  afterAll(async () => {
    await pool?.end();
    await adminPool?.end();
  });

  beforeEach(async () => {
    await resetDatabase(adminPool);
    mailer = new RecordingMailer();
    const dispatch = await createDispatcher(pool, {
      passwordResetMailer: mailer,
      emailChangeMailer: mailer,
      appBaseUrl: "https://app.example.test",
      setupToken: "email-change-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-email-change-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function login(email: string, password = PASSWORD): Promise<Response> {
    return post("/api/auth/login", { email, password, platform: "ios" });
  }

  async function signUp(options: { password?: string | null } = {}): Promise<Caller> {
    const email = `${randomUUID()}@example.test`;
    const password = options.password === undefined ? PASSWORD : options.password;
    const user = await createUser(adminPool, {
      email,
      passwordHash: password === null ? null : await hashPassword(password),
      tenantId: await createTestTenant(adminPool),
    });
    return { userId: user.id, email, headers: await headersFor(user.id, email, password) };
  }

  /** An account without a password gets its session as an external sign-in would: through the session store. */
  async function headersFor(userId: string, email: string, password: string | null) {
    if (password !== null) {
      const res = await login(email, password);
      expect(res.status).toBe(200);
      return { Authorization: `Bearer ${tokenBody.parse(await res.json()).token}` };
    }
    const { token, tokenHash } = generateOpaqueToken();
    await createSession(adminPool, {
      userId,
      tokenHash,
      platform: "ios",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    return { Authorization: `Bearer ${token}` };
  }

  async function markReauthenticated(caller: Caller): Promise<void> {
    const res = await fetch(`${baseUrl}/api/auth/session`, { headers: caller.headers });
    const sessionId = sessionBody.parse(await res.json()).session.id;
    const marked = await runAsSystem("emailChangeHttp.test", () =>
      withTransaction(pool, (client) => markSessionReauthenticated(client, { userId: caller.userId, sessionId })),
    );
    expect(marked).toBe(true);
  }

  async function emailOf(userId: string): Promise<string> {
    const { rows } = await adminPool.query<{ email: string }>("SELECT email FROM users WHERE id = $1", [userId]);
    const row = rows[0];
    if (!row) throw new Error(`no user ${userId}`);
    return row.email;
  }

  async function openTokens(userId: string): Promise<number> {
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM email_change_tokens WHERE user_id = $1 AND consumed_at IS NULL",
      [userId],
    );
    return rows[0]?.n ?? 0;
  }

  /** Requests a change with the current password and answers the token mailed for it. */
  async function requestToken(caller: Caller, newEmail: string): Promise<string> {
    const before = mailer.confirmations.length;
    const res = await post(REQUEST_PATH, { newEmail, currentPassword: PASSWORD }, caller.headers);
    expect(res.status).toBe(200);
    const mail = mailer.confirmations[before];
    if (!mail || mailer.confirmations.length !== before + 1) throw new Error("expected one confirmation mail");
    return tokenFromUrl(mail.confirmUrl);
  }

  async function expectError(res: Response, status: number, code: string, field?: string): Promise<void> {
    expect(res.status).toBe(status);
    const body = errorBody.parse(await res.json());
    expect(body.error.code).toBe(code);
    if (field !== undefined) expect(body.error.details?.field).toBe(field);
  }

  it("changes the email through the link mailed to the new address; the password login moves to it and the old address gets a notice", async () => {
    const caller = await signUp();

    const requested = await post(
      REQUEST_PATH,
      { newEmail: "New@Example.test", currentPassword: PASSWORD },
      caller.headers,
    );

    expect(requested.status).toBe(200);
    expect(await requested.json()).toEqual({ ok: true });
    expect(requested.headers.get("set-cookie")).toBeNull();
    expect(requested.headers.get("cache-control")).toBe("no-store");
    expect(mailer.confirmations.map((mail) => mail.to)).toEqual(["new@example.test"]);
    expect(mailer.notices).toEqual([]);
    expect(await emailOf(caller.userId)).toBe(caller.email);
    const token = tokenFromUrl(mailer.confirmations[0]!.confirmUrl);
    expect(mailer.confirmations[0]!.confirmUrl).toBe(`https://app.example.test/?page=email-change#token=${token}`);

    const confirmed = await post(CONFIRM_PATH, { token });

    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ ok: true });
    expect(await emailOf(caller.userId)).toBe("new@example.test");
    expect(mailer.notices).toEqual([{ to: caller.email, locale: "cs" }]);
    expect((await login("new@example.test")).status).toBe(200);
    expect((await login(caller.email)).status).toBe(401);
    // The calling session stays signed in.
    expect((await fetch(`${baseUrl}/api/auth/session`, { headers: caller.headers })).status).toBe(200);
  });

  it("lets an account without a password request the change after a recent re-authentication", async () => {
    const caller = await signUp({ password: null });
    await markReauthenticated(caller);

    const res = await post(REQUEST_PATH, { newEmail: "new@example.test" }, caller.headers);

    expect(res.status).toBe(200);
    expect(mailer.confirmations.map((mail) => mail.to)).toEqual(["new@example.test"]);
    expect(await post(CONFIRM_PATH, { token: tokenFromUrl(mailer.confirmations[0]!.confirmUrl) })).toHaveProperty(
      "status",
      200,
    );
    expect(await emailOf(caller.userId)).toBe("new@example.test");
  });

  it("answers 403 reauthentication_required without a password for a session not re-authenticated, and mails nothing", async () => {
    const caller = await signUp({ password: null });

    await expectError(
      await post(REQUEST_PATH, { newEmail: "new@example.test" }, caller.headers),
      403,
      "reauthentication_required",
    );

    expect(mailer.confirmations).toEqual([]);
    expect(await openTokens(caller.userId)).toBe(0);
  });

  it("answers 403 reauthentication_failed for a wrong current password and mails nothing", async () => {
    const caller = await signUp();

    const res = await post(
      REQUEST_PATH,
      { newEmail: "new@example.test", currentPassword: "wrong-password" },
      caller.headers,
    );

    await expectError(res, 403, "reauthentication_failed");
    expect(mailer.confirmations).toEqual([]);
    expect(await openTokens(caller.userId)).toBe(0);
  });

  it("answers a request for an address another account uses exactly like one for a free address", async () => {
    const caller = await signUp();
    const other = await signUp();

    const taken = await post(REQUEST_PATH, { newEmail: other.email, currentPassword: PASSWORD }, caller.headers);
    const free = await post(REQUEST_PATH, { newEmail: "free@example.test", currentPassword: PASSWORD }, caller.headers);

    expect([taken.status, await taken.text()]).toEqual([free.status, await free.text()]);
    expect(taken.status).toBe(200);
  });

  it("answers 409 email_taken for an address another account took after the request, and changes nothing", async () => {
    const caller = await signUp();
    const token = await requestToken(caller, "wanted@example.test");
    await createUser(adminPool, {
      email: "wanted@example.test",
      passwordHash: await hashPassword(PASSWORD),
      tenantId: await createTestTenant(adminPool),
    });

    await expectError(await post(CONFIRM_PATH, { token }), 409, "email_taken");

    expect(await emailOf(caller.userId)).toBe(caller.email);
    expect(mailer.notices).toEqual([]);
    expect((await login(caller.email)).status).toBe(200);
  });

  describe("answers 400 email_change_token_invalid and changes nothing", () => {
    it("for a used token", async () => {
      const caller = await signUp();
      const token = await requestToken(caller, "new@example.test");
      expect((await post(CONFIRM_PATH, { token })).status).toBe(200);

      await expectError(await post(CONFIRM_PATH, { token }), 400, "email_change_token_invalid");
      expect(mailer.notices).toHaveLength(1);
    });

    it("for an expired token", async () => {
      const caller = await signUp();
      const token = await requestToken(caller, "new@example.test");
      // Production writes tokens valid for 30 minutes; ageing the row stands in for waiting them out.
      await adminPool.query("UPDATE email_change_tokens SET expires_at = now() - interval '1 second'");

      await expectError(await post(CONFIRM_PATH, { token }), 400, "email_change_token_invalid");
      expect(await emailOf(caller.userId)).toBe(caller.email);
    });

    it("for a token superseded by a newer request", async () => {
      const caller = await signUp();
      const superseded = await requestToken(caller, "first@example.test");
      await requestToken(caller, "second@example.test");

      await expectError(await post(CONFIRM_PATH, { token: superseded }), 400, "email_change_token_invalid");
      expect(await emailOf(caller.userId)).toBe(caller.email);
    });

    it("for an unknown token", async () => {
      await expectError(await post(CONFIRM_PATH, { token: randomUUID() }), 400, "email_change_token_invalid");
    });
  });

  it("leaves a password-reset link issued before the change unusable", async () => {
    const caller = await signUp();
    expect((await post("/api/auth/password-reset/request", { email: caller.email })).status).toBe(200);
    const resetMail = mailer.resets[0];
    if (!resetMail) throw new Error("expected a reset mail");
    const token = await requestToken(caller, "new@example.test");
    expect((await post(CONFIRM_PATH, { token })).status).toBe(200);

    const res = await post("/api/auth/password-reset/consume", {
      token: tokenFromUrl(resetMail.resetUrl),
      newPassword: "a-reset-password",
    });

    expect(res.status).toBe(400);
    expect(z.object({ code: z.string() }).parse(await res.json()).code).toBe("password_reset_token_consumed");
    expect((await login("new@example.test")).status).toBe(200);
  });

  it.each<[string, unknown, string | undefined]>([
    ["no newEmail", { currentPassword: PASSWORD }, "newEmail"],
    ["an empty newEmail", { newEmail: "", currentPassword: PASSWORD }, "newEmail"],
    ["a newEmail that is no address", { newEmail: "not-an-address", currentPassword: PASSWORD }, "newEmail"],
    ["a newEmail that holds U+0000", { newEmail: "new\u0000@example.test", currentPassword: PASSWORD }, "newEmail"],
    ["a currentPassword that is no string", { newEmail: "new@example.test", currentPassword: 42 }, "currentPassword"],
    ["an empty currentPassword", { newEmail: "new@example.test", currentPassword: "" }, "currentPassword"],
    ["a body that is no object", [], undefined],
  ])("answers 400 validation_failed to a request with %s and mails nothing", async (_name, body, field) => {
    const caller = await signUp();

    await expectError(await post(REQUEST_PATH, body, caller.headers), 400, "validation_failed", field);

    expect(mailer.confirmations).toEqual([]);
    expect(await openTokens(caller.userId)).toBe(0);
  });

  it("answers 400 validation_failed naming newEmail to a request for the account's own address", async () => {
    const caller = await signUp();

    await expectError(
      await post(REQUEST_PATH, { newEmail: caller.email.toUpperCase(), currentPassword: PASSWORD }, caller.headers),
      400,
      "validation_failed",
      "newEmail",
    );
  });

  it.each<[string, unknown]>([
    ["no token", {}],
    ["an empty token", { token: "" }],
    ["a body that is no object", "null"],
  ])("answers 400 validation_failed to a confirmation with %s", async (_name, body) => {
    await expectError(await post(CONFIRM_PATH, body), 400, "validation_failed");
  });

  it("answers 401 to a request without a session", async () => {
    const res = await post(REQUEST_PATH, { newEmail: "new@example.test", currentPassword: PASSWORD });
    expect(res.status).toBe(401);
    expect(mailer.confirmations).toEqual([]);
  });

  it("answers 413 payload_too_large to bodies over 64 KiB", async () => {
    const caller = await signUp();
    const big = { newEmail: "new@example.test", currentPassword: "x".repeat(70 * 1024) };
    await expectError(await post(REQUEST_PATH, big, caller.headers), 413, "payload_too_large");
    await expectError(await post(CONFIRM_PATH, { token: "x".repeat(70 * 1024) }), 413, "payload_too_large");
  });

  it("answers 404 not_found to another method on the routes", async () => {
    const caller = await signUp();
    await expectError(await fetch(`${baseUrl}${REQUEST_PATH}`, { headers: caller.headers }), 404, "not_found");
    await expectError(await fetch(`${baseUrl}${CONFIRM_PATH}`), 404, "not_found");
  });

  it("counts requests per user and answers 429 rate_limited with Retry-After past the limit, before reading the body", async () => {
    const caller = await signUp();
    const other = await signUp();
    const { maxEvents } = CLIENT_IP_THROTTLE_LIMITS.emailChangeRequest;
    expect(maxEvents).toBe(5);
    // Refused requests count too.
    for (let i = 0; i < maxEvents; i++) {
      expect((await post(REQUEST_PATH, { newEmail: "not-an-address" }, caller.headers)).status).toBe(400);
    }

    const refused = await post(REQUEST_PATH, "{not json", caller.headers);

    await expectError(refused, 429, "rate_limited");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // Another user of the same address keeps its own budget.
    expect(
      (await post(REQUEST_PATH, { newEmail: "new@example.test", currentPassword: PASSWORD }, other.headers)).status,
    ).toBe(200);
  });

  it("counts refused confirmation tokens per address and answers 429 past the limit; malformed bodies are not counted", async () => {
    const { maxEvents } = CLIENT_IP_THROTTLE_LIMITS.emailChangeConfirm;
    expect(maxEvents).toBe(10);
    for (let i = 0; i < maxEvents + 2; i++) {
      expect((await post(CONFIRM_PATH, {})).status).toBe(400);
    }
    for (let i = 0; i < maxEvents; i++) {
      await expectError(await post(CONFIRM_PATH, { token: randomUUID() }), 400, "email_change_token_invalid");
    }

    const refused = await post(CONFIRM_PATH, "{not json");

    await expectError(refused, 429, "rate_limited");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("does not count a successful confirmation against the address", async () => {
    const caller = await signUp();
    const { maxEvents } = CLIENT_IP_THROTTLE_LIMITS.emailChangeConfirm;
    for (let i = 0; i < maxEvents - 1; i++) {
      expect((await post(CONFIRM_PATH, { token: randomUUID() })).status).toBe(400);
    }
    expect((await post(CONFIRM_PATH, { token: await requestToken(caller, "new@example.test") })).status).toBe(200);

    // The budget still has its last event.
    await expectError(await post(CONFIRM_PATH, { token: randomUUID() }), 400, "email_change_token_invalid");
    await expectError(await post(CONFIRM_PATH, { token: randomUUID() }), 429, "rate_limited");
  });
});
