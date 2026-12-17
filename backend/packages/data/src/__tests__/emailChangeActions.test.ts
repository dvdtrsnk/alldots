import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { runAsSystem } from "@alldots/shared";
import { createRuntimeRolePool, getTenantZeroId, getTestPool, resetDatabase } from "../testSupport/testDb.js";
import { createTestTenant } from "../testSupport/tenantFixtures.js";
import { login } from "../auth/authActions.js";
import {
  confirmEmailChange,
  EMAIL_CHANGE_TOKEN_TTL_SECONDS,
  EmailChangeTokenInvalidError,
  EmailTakenError,
  PasswordResetInProgressError,
  requestEmailChange,
  type EmailChangeMailer,
  type RequestEmailChangeInput,
  type SendEmailChangeConfirmationInput,
  type SendEmailChangedNoticeInput,
} from "../auth/emailChangeActions.js";
import { getFailureStreak, recordLoginAttempt } from "../auth/loginAttemptsStore.js";
import { LOCKOUT_THRESHOLD } from "../auth/loginLockout.js";
import { logger } from "../auth/logger.js";
import { hashPassword } from "../auth/passwordHash.js";
import { resetPassword } from "../auth/passwordResetActions.js";
import { createPasswordResetToken, getPasswordResetTokenByHash } from "../auth/passwordResetStore.js";
import { createSession, markSessionReauthenticated } from "../auth/sessionsStore.js";
import { generateOpaqueToken, hashToken } from "../auth/token.js";
import { createUser, getUserById, updateUserPasswordHash } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { NotFoundError, PasswordResetTokenError, UnauthorizedError, ValidationError } from "../errors.js";
import { suspendAccount } from "../tenancy/accountsAdminStore.js";
import { ReauthenticationFailedError, ReauthenticationRequiredError } from "../tenancy/deleteAccount.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";

// `afterVerify` runs between `requestEmailChange`'s verification and its transaction; `afterConsume` after
// `resetPassword` consumed its token (row still held).
const hooks = vi.hoisted(() => ({
  verifyCalls: 0,
  afterVerify: null as null | (() => Promise<void>),
  afterConsume: null as null | (() => Promise<void>),
}));
vi.mock("../auth/passwordHash.js", async (importActual) => {
  const actual = await importActual<typeof import("../auth/passwordHash.js")>();
  return {
    ...actual,
    verifyPassword: async (...args: Parameters<typeof actual.verifyPassword>) => {
      hooks.verifyCalls += 1;
      const ok = await actual.verifyPassword(...args);
      await hooks.afterVerify?.();
      return ok;
    },
  };
});
vi.mock("../auth/passwordResetStore.js", async (importActual) => {
  const actual = await importActual<typeof import("../auth/passwordResetStore.js")>();
  return {
    ...actual,
    consumePasswordResetToken: async (...args: Parameters<typeof actual.consumePasswordResetToken>) => {
      const consumed = await actual.consumePasswordResetToken(...args);
      await hooks.afterConsume?.();
      return consumed;
    },
  };
});

const PASSWORD = "s3cret-password";
const IP = "10.1.2.3";
const APP_BASE_URL = "https://app.example.test";

interface Account {
  userId: string;
  email: string;
  sessionId: string;
}

interface RecordingMailer extends EmailChangeMailer {
  confirmations: SendEmailChangeConfirmationInput[];
  notices: SendEmailChangedNoticeInput[];
}

interface TokenRow {
  user_id: string;
  new_email: string;
  token_hash: string;
  consumed: boolean;
  ttl_seconds: number;
}

let adminPool: Pool;
let pool: Pool;

function recordingMailer(): RecordingMailer {
  const confirmations: SendEmailChangeConfirmationInput[] = [];
  const notices: SendEmailChangedNoticeInput[] = [];
  return {
    confirmations,
    notices,
    async sendEmailChangeConfirmation(input) {
      confirmations.push(input);
    },
    async sendEmailChangedNotice(input) {
      notices.push(input);
    },
  };
}

async function makeAccount(options: { password?: string | null; locale?: string; admin?: boolean } = {}) {
  const tenantId = options.admin ? getTenantZeroId() : await createTestTenant(adminPool);
  const email = `${randomUUID()}@example.test`;
  const password = options.password === undefined ? PASSWORD : options.password;
  const user = await createUser(adminPool, {
    email,
    passwordHash: password === null ? null : await hashPassword(password),
    tenantId,
    role: options.admin ? "admin" : "member",
  });
  if (options.locale !== undefined) {
    // Production sets the locale through the profile route; only the stored value matters here.
    await adminPool.query("UPDATE users SET locale = $2 WHERE id = $1", [user.id, options.locale]);
  }
  const session = await createSession(adminPool, {
    userId: user.id,
    tokenHash: generateOpaqueToken().tokenHash,
    platform: "web",
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return { userId: user.id, email, sessionId: session.id } satisfies Account;
}

function request(
  account: Account,
  newEmail: string,
  confirmation: { currentPassword: string } | { reauthenticated: true } = { currentPassword: PASSWORD },
  mailer: EmailChangeMailer = recordingMailer(),
): Promise<void> {
  const input: RequestEmailChangeInput =
    "currentPassword" in confirmation
      ? {
          userId: account.userId,
          newEmail,
          appBaseUrl: APP_BASE_URL,
          currentPassword: confirmation.currentPassword,
          ip: IP,
        }
      : { userId: account.userId, newEmail, appBaseUrl: APP_BASE_URL, sessionId: account.sessionId };
  return runAsSystem("emailChangeActions.test", () => requestEmailChange(pool, mailer, input));
}

function confirm(token: string, mailer: EmailChangeMailer = recordingMailer()): Promise<void> {
  return runAsSystem("emailChangeActions.test", () => confirmEmailChange(pool, mailer, { token }));
}

function tokenFromUrl(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
  if (!token) throw new Error(`expected a token in ${url}`);
  return token;
}

/** Requests a change with the current password and answers the mailed token. */
async function issue(account: Account, newEmail: string): Promise<string> {
  const mailer = recordingMailer();
  await request(account, newEmail, { currentPassword: PASSWORD }, mailer);
  const mail = mailer.confirmations[0];
  if (!mail || mailer.confirmations.length !== 1) throw new Error("expected exactly one confirmation mail");
  return tokenFromUrl(mail.confirmUrl);
}

async function tokensOf(userId: string): Promise<TokenRow[]> {
  const { rows } = await adminPool.query<TokenRow>(
    `SELECT user_id, new_email, token_hash, consumed_at IS NOT NULL AS consumed,
            round(extract(epoch FROM expires_at - created_at))::int AS ttl_seconds
       FROM email_change_tokens WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return rows;
}

async function emailOf(userId: string): Promise<string> {
  const user = await getUserById(adminPool, userId);
  if (!user) throw new Error(`no user ${userId}`);
  return user.email;
}

async function attemptsOf(email: string): Promise<Array<{ ip: string; succeeded: boolean }>> {
  const { rows } = await adminPool.query<{ ip: string; succeeded: boolean }>(
    "SELECT host(ip) AS ip, succeeded FROM login_attempts WHERE email = $1 ORDER BY attempted_at, id",
    [email],
  );
  return rows;
}

async function markReauthenticated(account: Account): Promise<void> {
  const marked = await runAsSystem("emailChangeActions.test", () =>
    withTransaction(adminPool, (client) =>
      markSessionReauthenticated(client, { userId: account.userId, sessionId: account.sessionId }),
    ),
  );
  expect(marked).toBe(true);
}

async function suspend(account: Account): Promise<void> {
  const admin = await makeAccount({ admin: true });
  await runAsSystem("emailChangeActions.test", () =>
    withTransaction(adminPool, (client) =>
      suspendAccount(client, { actorUserId: admin.userId, targetUserId: account.userId }),
    ),
  );
}

async function issueResetToken(userId: string): Promise<{ token: string; tokenHash: string }> {
  const { token, tokenHash } = generateOpaqueToken();
  await createPasswordResetToken(adminPool, { userId, tokenHash, expiresAt: new Date(Date.now() + 30 * 60 * 1000) });
  return { token, tokenHash };
}

function consumeResetLink(token: string, newPassword = "reset-new-password"): Promise<void> {
  return runAsSystem("emailChangeActions.test", () =>
    withTransaction(adminPool, (client) => resetPassword(client, { token, newPassword })),
  );
}

/** The statement with which both actions lock the user row. */
const USER_ROW_LOCK = "SELECT email, password_hash, locale FROM users";

async function waitingOnLock(statementStart: string, count = 1): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await adminPool.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND starts_with(query, $1)`,
        [statementStart],
      );
      expect(rows[0]?.waiting).toBe(count);
    },
    { timeout: 10_000, interval: 50 },
  );
}

function signal(): { reached: Promise<void>; mark: () => void } {
  let mark!: () => void;
  const reached = new Promise<void>((resolve) => {
    mark = resolve;
  });
  return { reached, mark };
}

async function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not settle within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Holds the user row `FOR KEY SHARE`, which the actions' `FOR UPDATE` waits for. */
async function holdUserRow(userId: string): Promise<{ release: () => Promise<void> }> {
  const locked = signal();
  const released = signal();
  const holding = runAsSystem("emailChangeActions.test", () =>
    withTransaction(adminPool, async (client) => {
      await lockUserTenantBinding(client, userId);
      locked.mark();
      await released.reached;
    }),
  );
  holding.catch(() => undefined);
  await within(Promise.race([locked.reached, holding]), 10_000, "The key-share lock on the user row");
  return {
    release: async () => {
      released.mark();
      await holding;
    },
  };
}

describe("email change", () => {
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
    hooks.verifyCalls = 0;
  });

  afterEach(() => {
    hooks.afterVerify = null;
    hooks.afterConsume = null;
    vi.restoreAllMocks();
  });

  describe("requestEmailChange", () => {
    it("stores one token for the normalized address, mails its link to the new address only and records the attempt", async () => {
      const account = await makeAccount({ locale: "en" });
      const mailer = recordingMailer();

      await request(account, "  New.Address@Example.TEST ", { currentPassword: PASSWORD }, mailer);

      expect(mailer.notices).toEqual([]);
      expect(mailer.confirmations).toEqual([
        {
          to: "new.address@example.test",
          confirmUrl: expect.stringMatching(/^https:\/\/app\.example\.test\/\?page=email-change#token=[\w-]{43}$/),
          locale: "en",
        },
      ]);
      const token = tokenFromUrl(mailer.confirmations[0]!.confirmUrl);
      expect(await tokensOf(account.userId)).toEqual([
        {
          user_id: account.userId,
          new_email: "new.address@example.test",
          token_hash: hashToken(token),
          consumed: false,
          ttl_seconds: EMAIL_CHANGE_TOKEN_TTL_SECONDS,
        },
      ]);
      expect(await emailOf(account.userId)).toBe(account.email);
      expect(await attemptsOf(account.email)).toEqual([{ ip: IP, succeeded: true }]);
    });

    it("supersedes the user's open token with the newest request's, and leaves another user's token open", async () => {
      const account = await makeAccount();
      const other = await makeAccount();
      await issue(other, "other-new@example.test");
      await issue(account, "first@example.test");

      await issue(account, "second@example.test");

      expect((await tokensOf(account.userId)).map((row) => [row.new_email, row.consumed])).toEqual([
        ["first@example.test", true],
        ["second@example.test", false],
      ]);
      expect((await tokensOf(other.userId)).map((row) => row.consumed)).toEqual([false]);
    });

    it("stores and mails the same for an address another account uses, so the request reveals nothing", async () => {
      const account = await makeAccount();
      const taken = await makeAccount();
      const mailer = recordingMailer();

      await request(account, taken.email, { currentPassword: PASSWORD }, mailer);

      expect(mailer.confirmations.map((mail) => mail.to)).toEqual([taken.email]);
      expect((await tokensOf(account.userId)).map((row) => row.new_email)).toEqual([taken.email]);
    });

    it.each([
      ["an address without a domain", "no-domain"],
      ["an address with whitespace inside", "a b@example.test"],
      ["an address over 254 characters", `${"a".repeat(243)}@example.test`],
    ])(
      "refuses %s with validation_failed naming newEmail, before any check of the password",
      async (_name, newEmail) => {
        const account = await makeAccount();
        const mailer = recordingMailer();

        const attempt = request(account, newEmail, { currentPassword: PASSWORD }, mailer);

        await expect(attempt).rejects.toBeInstanceOf(ValidationError);
        await expect(attempt).rejects.toMatchObject({ status: 400, details: { field: "newEmail" } });
        expect(hooks.verifyCalls).toBe(0);
        expect(await tokensOf(account.userId)).toEqual([]);
        expect(mailer.confirmations).toEqual([]);
      },
    );

    it("accepts an address of exactly 254 characters", async () => {
      const account = await makeAccount();
      const newEmail = `${"a".repeat(241)}@example.test`;
      expect(newEmail).toHaveLength(254);

      await request(account, newEmail);

      expect((await tokensOf(account.userId)).map((row) => row.new_email)).toEqual([newEmail]);
    });

    it("refuses the account's own address in another case with validation_failed naming newEmail, keeping the open token", async () => {
      const account = await makeAccount();
      await issue(account, "pending@example.test");
      const attemptsBefore = await attemptsOf(account.email);

      const attempt = request(account, account.email.toUpperCase());

      await expect(attempt).rejects.toMatchObject({
        status: 400,
        code: "validation_failed",
        details: { field: "newEmail" },
      });
      expect((await tokensOf(account.userId)).map((row) => [row.new_email, row.consumed])).toEqual([
        ["pending@example.test", false],
      ]);
      expect(await attemptsOf(account.email)).toEqual(attemptsBefore);
    });

    it("refuses a wrong current password with reauthentication_failed, records the failed attempt and mails nothing", async () => {
      const account = await makeAccount();
      const mailer = recordingMailer();

      const attempt = request(account, "new@example.test", { currentPassword: "wrong-password" }, mailer);

      await expect(attempt).rejects.toBeInstanceOf(ReauthenticationFailedError);
      expect(await attemptsOf(account.email)).toEqual([{ ip: IP, succeeded: false }]);
      expect(await tokensOf(account.userId)).toEqual([]);
      expect(mailer.confirmations).toEqual([]);
    });

    it("does not verify while the email+IP pair is locked out, refuses the correct password and records that attempt", async () => {
      const account = await makeAccount();
      for (let i = 0; i < LOCKOUT_THRESHOLD; i++) {
        await recordLoginAttempt(adminPool, { email: account.email, ip: IP, succeeded: false });
      }

      await expect(request(account, "new@example.test")).rejects.toBeInstanceOf(ReauthenticationFailedError);

      expect(hooks.verifyCalls).toBe(0);
      expect((await getFailureStreak(adminPool, account.email, IP)).count).toBe(LOCKOUT_THRESHOLD + 1);
      expect(await tokensOf(account.userId)).toEqual([]);
    });

    it("refuses a current password for an account without one, recording no attempt", async () => {
      const account = await makeAccount({ password: null });

      await expect(request(account, "new@example.test", { currentPassword: PASSWORD })).rejects.toBeInstanceOf(
        ReauthenticationFailedError,
      );

      expect(hooks.verifyCalls).toBe(0);
      expect(await attemptsOf(account.email)).toEqual([]);
      expect(await tokensOf(account.userId)).toEqual([]);
    });

    it("accepts an account without a password whose session was re-authenticated, and mails the link", async () => {
      const account = await makeAccount({ password: null });
      await markReauthenticated(account);
      const mailer = recordingMailer();

      await request(account, "new@example.test", { reauthenticated: true }, mailer);

      expect(mailer.confirmations.map((mail) => mail.to)).toEqual(["new@example.test"]);
      expect((await tokensOf(account.userId)).map((row) => row.new_email)).toEqual(["new@example.test"]);
    });

    it("refuses without a password for a session not re-authenticated with reauthentication_required", async () => {
      const account = await makeAccount({ password: null });
      const mailer = recordingMailer();

      const attempt = request(account, "new@example.test", { reauthenticated: true }, mailer);

      await expect(attempt).rejects.toBeInstanceOf(ReauthenticationRequiredError);
      expect(await tokensOf(account.userId)).toEqual([]);
      expect(mailer.confirmations).toEqual([]);
    });

    it("refuses a password change committed between the verification and the transaction, keeping the open token", async () => {
      const account = await makeAccount();
      await issue(account, "first@example.test");
      hooks.afterVerify = async () => {
        hooks.afterVerify = null;
        await updateUserPasswordHash(adminPool, account.userId, await hashPassword("changed-meanwhile"));
      };
      const mailer = recordingMailer();

      await expect(
        request(account, "second@example.test", { currentPassword: PASSWORD }, mailer),
      ).rejects.toBeInstanceOf(ReauthenticationFailedError);

      expect((await tokensOf(account.userId)).map((row) => [row.new_email, row.consumed])).toEqual([
        ["first@example.test", false],
      ]);
      expect(mailer.confirmations).toEqual([]);
    });

    it("refuses an account whose tenant is no longer active with UnauthorizedError and stores nothing", async () => {
      const account = await makeAccount();
      await suspend(account);

      await expect(request(account, "new@example.test")).rejects.toBeInstanceOf(UnauthorizedError);

      expect(await tokensOf(account.userId)).toEqual([]);
    });

    it("answers NotFoundError for an unknown user", async () => {
      await expect(
        request({ userId: randomUUID(), email: "nobody@example.test", sessionId: randomUUID() }, "new@example.test"),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("answers NotFoundError when the user row is gone by the time it is locked", async () => {
      const account = await makeAccount();
      hooks.afterVerify = async () => {
        hooks.afterVerify = null;
        // Production deletes a user only in the tenant purge; removing the row stands in for that.
        await adminPool.query("DELETE FROM login_attempts WHERE email = $1", [account.email]);
        await adminPool.query("DELETE FROM sessions WHERE user_id = $1", [account.userId]);
        await adminPool.query("DELETE FROM tenant_memberships WHERE user_id = $1", [account.userId]);
        await adminPool.query("DELETE FROM users WHERE id = $1", [account.userId]);
      };

      await expect(request(account, "new@example.test")).rejects.toBeInstanceOf(NotFoundError);
    });

    it("logs a failed confirmation mail with the user id only, after the token was stored", async () => {
      const account = await makeAccount();
      const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      const failing: EmailChangeMailer = {
        async sendEmailChangeConfirmation() {
          throw new Error("550 mailbox new@example.test unavailable");
        },
        async sendEmailChangedNotice() {},
      };

      await request(account, "new@example.test", { currentPassword: PASSWORD }, failing);

      await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
      expect(errors.mock.calls[0]?.[1]).toBe("email_change_confirmation_failed");
      expect(JSON.stringify(errors.mock.calls[0]?.[0])).not.toContain("new@example.test");
      expect((await tokensOf(account.userId)).map((row) => row.consumed)).toEqual([false]);
    });
  });

  describe("confirmEmailChange", () => {
    it("sets the new address, consumes the token and sends the notice to the previous address in its locale", async () => {
      const account = await makeAccount({ locale: "en" });
      const token = await issue(account, "new@example.test");
      const mailer = recordingMailer();

      await confirm(token, mailer);

      expect(await emailOf(account.userId)).toBe("new@example.test");
      expect((await tokensOf(account.userId)).map((row) => row.consumed)).toEqual([true]);
      expect(mailer.notices).toEqual([{ to: account.email, locale: "en" }]);
      expect(mailer.confirmations).toEqual([]);
      // The password login now knows the new address only.
      const signIn = (email: string) =>
        runAsSystem("emailChangeActions.test", () =>
          login(adminPool, { email, password: PASSWORD, platform: "web", ip: IP }),
        );
      expect((await signIn("new@example.test")).user.id).toBe(account.userId);
      await expect(signIn(account.email)).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it("consumes every reset token of the user issued before the change and none of another user's", async () => {
      const account = await makeAccount();
      const other = await makeAccount();
      const reset = await issueResetToken(account.userId);
      const othersReset = await issueResetToken(other.userId);
      const token = await issue(account, "new@example.test");

      await confirm(token);

      const refused = await consumeResetLink(reset.token).catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(PasswordResetTokenError);
      expect(refused).toMatchObject({ code: "password_reset_token_consumed" });
      expect((await getPasswordResetTokenByHash(adminPool, othersReset.tokenHash))?.consumedAt).toBeNull();
    });

    it("refuses an unknown token with email_change_token_invalid", async () => {
      await makeAccount();
      const attempt = confirm(generateOpaqueToken().token);

      await expect(attempt).rejects.toBeInstanceOf(EmailChangeTokenInvalidError);
      await expect(attempt).rejects.toMatchObject({ status: 400, code: "email_change_token_invalid" });
    });

    it("refuses a token used before, and keeps the address its first use set", async () => {
      const account = await makeAccount();
      const token = await issue(account, "new@example.test");
      await confirm(token);
      const mailer = recordingMailer();

      await expect(confirm(token, mailer)).rejects.toBeInstanceOf(EmailChangeTokenInvalidError);

      expect(await emailOf(account.userId)).toBe("new@example.test");
      expect(mailer.notices).toEqual([]);
    });

    it("refuses an expired token and changes nothing", async () => {
      const account = await makeAccount();
      const token = await issue(account, "new@example.test");
      // Production writes tokens valid for 30 minutes; ageing the row stands in for waiting them out.
      await adminPool.query("UPDATE email_change_tokens SET expires_at = now() - interval '1 second'");
      const mailer = recordingMailer();

      await expect(confirm(token, mailer)).rejects.toBeInstanceOf(EmailChangeTokenInvalidError);

      expect(await emailOf(account.userId)).toBe(account.email);
      expect(mailer.notices).toEqual([]);
    });

    it("refuses a superseded token and lets the newer one through", async () => {
      const account = await makeAccount();
      const superseded = await issue(account, "first@example.test");
      const newer = await issue(account, "second@example.test");

      await expect(confirm(superseded)).rejects.toBeInstanceOf(EmailChangeTokenInvalidError);
      expect(await emailOf(account.userId)).toBe(account.email);

      await confirm(newer);
      expect(await emailOf(account.userId)).toBe("second@example.test");
    });

    it("refuses the token of an account suspended since the request and leaves the token unused", async () => {
      const account = await makeAccount();
      const token = await issue(account, "new@example.test");
      await suspend(account);
      const mailer = recordingMailer();

      await expect(confirm(token, mailer)).rejects.toBeInstanceOf(EmailChangeTokenInvalidError);

      expect(await emailOf(account.userId)).toBe(account.email);
      expect((await tokensOf(account.userId)).map((row) => row.consumed)).toEqual([false]);
      expect(mailer.notices).toEqual([]);
    });

    it("answers email_taken for an address another account took since the request, and changes nothing", async () => {
      const account = await makeAccount();
      const reset = await issueResetToken(account.userId);
      const token = await issue(account, "wanted@example.test");
      const taker = await createUser(adminPool, {
        email: "wanted@example.test",
        passwordHash: null,
        tenantId: await createTestTenant(adminPool),
      });
      const mailer = recordingMailer();

      const attempt = confirm(token, mailer);

      await expect(attempt).rejects.toBeInstanceOf(EmailTakenError);
      await expect(attempt).rejects.toMatchObject({ status: 409, code: "email_taken" });
      expect(await emailOf(account.userId)).toBe(account.email);
      expect(await emailOf(taker.id)).toBe("wanted@example.test");
      expect((await tokensOf(account.userId)).map((row) => row.consumed)).toEqual([false]);
      expect((await getPasswordResetTokenByHash(adminPool, reset.tokenHash))?.consumedAt).toBeNull();
      expect(mailer.notices).toEqual([]);
    });

    it("lets exactly one of two concurrent confirmations of one token through", async () => {
      const account = await makeAccount();
      const token = await issue(account, "new@example.test");
      const mailer = recordingMailer();

      const outcomes = await Promise.allSettled([confirm(token, mailer), confirm(token, mailer)]);

      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      const refused = outcomes.find((outcome) => outcome.status === "rejected");
      expect(refused?.status === "rejected" ? refused.reason : null).toBeInstanceOf(EmailChangeTokenInvalidError);
      expect(mailer.notices).toHaveLength(1);
    });

    it("is refused while a reset holds a token the first marking could not see, and leaves the link and the reset usable", async () => {
      const account = await makeAccount();
      const token = await issue(account, "new@example.test");
      const userRow = await holdUserRow(account.userId);
      const consumed = signal();
      const released = signal();
      const confirming = confirm(token);
      confirming.catch(() => undefined);
      let resetting: Promise<void> | undefined;
      try {
        // The confirmation marked the reset tokens there were (none) and waits for the user row.
        await waitingOnLock(USER_ROW_LOCK);
        // Committed after that marking, then taken by a reset that has not yet locked the user row.
        const link = await issueResetToken(account.userId);
        hooks.afterConsume = async () => {
          hooks.afterConsume = null;
          consumed.mark();
          await released.reached;
        };
        resetting = consumeResetLink(link.token);
        resetting.catch(() => undefined);
        await within(Promise.race([consumed.reached, resetting]), 10_000, "The reset's token consumption");
        await userRow.release();

        const err = await within(confirming, 10_000, "The confirmation").catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PasswordResetInProgressError);
        expect(err).toMatchObject({ status: 409, code: "password_reset_in_progress" });
        expect(await emailOf(account.userId)).toBe(account.email);
        expect((await tokensOf(account.userId)).map((row) => row.consumed)).toEqual([false]);
      } finally {
        released.mark();
        await userRow.release();
        await Promise.allSettled([confirming, resetting]);
      }

      if (resetting === undefined) throw new Error("the reset was not started");
      await expect(resetting).resolves.toBeUndefined();
      await confirm(token);
      expect(await emailOf(account.userId)).toBe("new@example.test");
    });

    it("waits for a reset that holds its token row before it locks the user row, then changes the address", async () => {
      const account = await makeAccount();
      const link = await issueResetToken(account.userId);
      const token = await issue(account, "new@example.test");
      const consumed = signal();
      const released = signal();
      hooks.afterConsume = async () => {
        hooks.afterConsume = null;
        consumed.mark();
        await released.reached;
      };
      const resetting = consumeResetLink(link.token);
      resetting.catch(() => undefined);
      let confirming: Promise<void> | undefined;
      try {
        await within(Promise.race([consumed.reached, resetting]), 10_000, "The reset's token consumption");
        confirming = confirm(token);
        confirming.catch(() => undefined);
        // The first marking waits for the reset's token row, holding nothing the reset still needs.
        await waitingOnLock("UPDATE password_reset_tokens");
      } finally {
        released.mark();
      }

      await expect(within(resetting, 10_000, "The reset")).resolves.toBeUndefined();
      await expect(within(confirming, 10_000, "The confirmation")).resolves.toBeUndefined();
      expect(await emailOf(account.userId)).toBe("new@example.test");
    });

    it("lets a request that took the user row first supersede the token of a confirmation waiting behind it, without a deadlock", async () => {
      const account = await makeAccount();
      const token = await issue(account, "first@example.test");
      const userRow = await holdUserRow(account.userId);
      const requesting = request(account, "second@example.test");
      requesting.catch(() => undefined);
      let confirming: Promise<void> | undefined;
      try {
        // The request queues for the user row first, then the confirmation behind it. The confirmation holds no token
        // row while it waits, so the request can supersede that token once it has the user row.
        await waitingOnLock(USER_ROW_LOCK, 1);
        confirming = confirm(token);
        confirming.catch(() => undefined);
        await waitingOnLock(USER_ROW_LOCK, 2);
      } finally {
        await userRow.release();
      }

      await expect(within(requesting, 10_000, "The request")).resolves.toBeUndefined();
      const refused = await within(confirming, 10_000, "The confirmation").catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(EmailChangeTokenInvalidError);
      expect(await emailOf(account.userId)).toBe(account.email);
      expect((await tokensOf(account.userId)).map((row) => [row.new_email, row.consumed])).toEqual([
        ["first@example.test", true],
        ["second@example.test", false],
      ]);
    });
  });
});
