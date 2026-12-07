import type { Pool, PoolClient } from "pg";
import { requireAffectedRows, requireSingleRow, runAfterCommit, withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { describeMailFailure } from "../mail/describeMailFailure.js";
import { ReauthenticationFailedError, ReauthenticationRequiredError } from "../tenancy/deleteAccount.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import { EMAIL_PATTERN } from "./authActions.js";
import { normalizeEmail } from "./emailNormalization.js";
import { logger } from "./logger.js";
import { getFailureStreak, recordLoginAttempt } from "./loginAttemptsStore.js";
import { lockoutDurationSeconds } from "./loginLockout.js";
import { verifyPassword } from "./passwordHash.js";
import {
  consumeAllPasswordResetTokensForUser,
  consumeUnlockedPasswordResetTokensForUser,
} from "./passwordResetStore.js";
import { isRecentlyReauthenticated } from "./sessionsStore.js";
import { generateOpaqueToken, hashToken } from "./token.js";
import { getUserById } from "./usersStore.js";

export const EMAIL_CHANGE_TOKEN_TTL_SECONDS = 30 * 60;

/** The longest address a mail path carries (RFC 5321). */
const MAX_EMAIL_LENGTH = 254;

/** Every unusable confirmation token: unknown, used, superseded, expired, or of an account no longer active. */
export class EmailChangeTokenInvalidError extends ChokePointError {
  constructor() {
    super(400, "email_change_token_invalid", "This email change link is no longer valid");
    this.name = "EmailChangeTokenInvalidError";
  }
}

/** Another account took the address between the request and its confirmation. */
export class EmailTakenError extends ChokePointError {
  constructor() {
    super(409, "email_taken", "Another account uses this email address");
    this.name = "EmailTakenError";
  }
}

/**
 * A password reset of the account consumed its token after the confirmation marked the account's reset tokens and has
 * not committed: the confirmation cannot mark that token without waiting for it while holding the user row, so it
 * refuses and the link stays usable.
 */
export class PasswordResetInProgressError extends ChokePointError {
  constructor() {
    super(409, "password_reset_in_progress", "A password reset of this account is in progress; try again");
    this.name = "PasswordResetInProgressError";
  }
}

export interface SendEmailChangeConfirmationInput {
  /** The requested new address. */
  to: string;
  confirmUrl: string;
  /** An unknown value renders English. */
  locale: string;
}

export interface SendEmailChangedNoticeInput {
  /** The account's previous address. */
  to: string;
  /** An unknown value renders English. */
  locale: string;
}

/** Implemented by `NodemailerPasswordResetMailer`: the mails go out through the password reset's mailer. */
export interface EmailChangeMailer {
  sendEmailChangeConfirmation(input: SendEmailChangeConfirmationInput): Promise<void>;
  sendEmailChangedNotice(input: SendEmailChangedNoticeInput): Promise<void>;
}

/** The token rides in the fragment, never the query string, to stay out of access logs and `Referer`. */
function buildEmailChangeUrl(appBaseUrl: string, token: string): string {
  const url = new URL("/", appBaseUrl);
  url.searchParams.set("page", "email-change");
  url.hash = `token=${token}`;
  return url.toString();
}

/** Confirmed by the current password, or without one by the calling session's recent re-authentication. */
export type RequestEmailChangeInput = { userId: string; newEmail: string; appBaseUrl: string } & (
  { currentPassword: string; ip: string } | { currentPassword?: undefined; sessionId: string }
);

/**
 * Normalizes `newEmail` as `login` does and refuses an invalid address (400 `validation_failed`). With a current
 * password: verified with `login`'s lockout rules; a failure records an auto-committed attempt and answers
 * `ReauthenticationFailedError`, as does an account without a password. Then one transaction locks the user row
 * `FOR UPDATE` (so concurrent requests of one account supersede each other in turn), requires an active tenant, refuses
 * the account's own address (400 `validation_failed`), rejects a hash changed since the verification and records the
 * successful attempt (or, without a password, requires the calling session's recent re-authentication), marks the
 * user's open tokens consumed, stores the new token and, after the commit, mails the link to the new address. Whether
 * another account uses that address is not looked at: the confirmation decides it.
 */
export async function requestEmailChange(
  pool: Pool,
  mailer: EmailChangeMailer,
  input: RequestEmailChangeInput,
): Promise<void> {
  const newEmail = normalizeEmail(input.newEmail);
  if (newEmail.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(newEmail)) {
    throw new ValidationError("'newEmail' must be a valid email address", { field: "newEmail" });
  }
  const user = await getUserById(pool, input.userId);
  if (!user) throw new NotFoundError("Account not found", { userId: input.userId });
  const email = normalizeEmail(user.email);

  let verifiedHash: string | null = null;
  if (input.currentPassword !== undefined) {
    // No password to re-enter: not a guess at one, so no attempt is recorded.
    if (user.passwordHash === null) throw new ReauthenticationFailedError();
    const streak = await getFailureStreak(pool, email, input.ip);
    let locked = false;
    if (streak.lastFailedAt) {
      const lockedUntil = new Date(streak.lastFailedAt).getTime() + lockoutDurationSeconds(streak.count) * 1000;
      locked = Date.now() < lockedUntil;
    }
    // A locked pair skips verification, exactly as `login` does.
    const passwordOk = !locked && (await verifyPassword(user.passwordHash, input.currentPassword));
    if (locked || !passwordOk) {
      await recordLoginAttempt(pool, { email, ip: input.ip, succeeded: false });
      throw new ReauthenticationFailedError();
    }
    verifiedHash = user.passwordHash;
  }

  const { token, tokenHash } = generateOpaqueToken();
  await withTransaction(pool, async (client) => {
    const locked = await lockUserForEmailChange(client, input.userId);
    if (locked === null) throw new NotFoundError("Account not found", { userId: input.userId });
    const binding = await lockUserTenantBinding(client, input.userId);
    if (binding?.status !== "active") throw new UnauthorizedError();
    if (normalizeEmail(locked.email) === newEmail) {
      throw new ValidationError("'newEmail' is already the account's email", { field: "newEmail" });
    }
    if (input.currentPassword !== undefined) {
      // A password change or reset committed since the verification: the verified credential is stale.
      if (locked.passwordHash !== verifiedHash) throw new ReauthenticationFailedError();
      await recordLoginAttempt(client, { email, ip: input.ip, succeeded: true });
    } else if (!(await isRecentlyReauthenticated(client, { userId: input.userId, sessionId: input.sessionId }))) {
      throw new ReauthenticationRequiredError();
    }
    await supersedeOpenEmailChangeTokens(client, input.userId);
    await createEmailChangeToken(client, {
      userId: input.userId,
      newEmail,
      tokenHash,
      expiresAt: new Date(Date.now() + EMAIL_CHANGE_TOKEN_TTL_SECONDS * 1000),
    });
    runAfterCommit(client, () => {
      void mailer
        .sendEmailChangeConfirmation({
          to: newEmail,
          confirmUrl: buildEmailChangeUrl(input.appBaseUrl, token),
          locale: locked.locale,
        })
        .catch((err: unknown) => {
          // An SMTP refusal can echo the recipient address, so the error object is never logged.
          logger.error({ userId: input.userId, err: describeMailFailure(err) }, "email_change_confirmation_failed");
        });
    });
  });
}

/**
 * One transaction, taking the user row before any token row as `requestEmailChange` does (a request holding the user
 * row supersedes the token rows, so the reverse order could deadlock with it):
 * 1. reads the token's user (an unknown token is refused at once);
 * 2. marks the user's password-reset tokens consumed while holding nothing a waiting reset needs (as `changePassword`);
 * 3. locks the user row `FOR UPDATE` and requires an active tenant (else the token is refused like an unusable one);
 * 4. consumes the token in one guarded `UPDATE`: still the user's, unused, unexpired, not superseded;
 * 5. marks the reset tokens again without waiting (`PasswordResetInProgressError` for one a reset still holds);
 * 6. sets `users.email`; its unique index decides an address another account took (`EmailTakenError`).
 *
 * Every unusable token answers `EmailChangeTokenInvalidError`. A refusal rolls the whole transaction back, the token's
 * consumption included. After the commit the previous address gets a notice. Sessions stay signed in.
 */
export async function confirmEmailChange(
  pool: Pool,
  mailer: EmailChangeMailer,
  input: { token: string },
): Promise<void> {
  const tokenHash = hashToken(input.token);
  await withTransaction(pool, async (client) => {
    const userId = await findEmailChangeTokenUser(client, tokenHash);
    if (userId === null) throw new EmailChangeTokenInvalidError();
    await consumeAllPasswordResetTokensForUser(client, userId);
    const locked = await lockUserForEmailChange(client, userId);
    if (locked === null) throw new EmailChangeTokenInvalidError();
    const binding = await lockUserTenantBinding(client, userId);
    if (binding?.status !== "active") throw new EmailChangeTokenInvalidError();
    const consumed = await consumeEmailChangeToken(client, { tokenHash, userId });
    if (consumed === null) throw new EmailChangeTokenInvalidError();
    const tokens = await consumeUnlockedPasswordResetTokensForUser(client, userId);
    if (tokens.remaining > 0) throw new PasswordResetInProgressError();
    await updateUserEmail(client, userId, consumed.newEmail);
    const previous = { to: locked.email, locale: locked.locale };
    runAfterCommit(client, () => {
      void mailer.sendEmailChangedNotice(previous).catch((err: unknown) => {
        logger.error({ userId, err: describeMailFailure(err) }, "email_changed_notice_failed");
      });
    });
  });
}

/** Locks the user row `FOR UPDATE`; `null` when it is gone. */
async function lockUserForEmailChange(
  client: PoolClient,
  userId: string,
): Promise<{ email: string; passwordHash: string | null; locale: string } | null> {
  const { rows } = await client.query<{ email: string; password_hash: string | null; locale: string }>(
    "SELECT email, password_hash, locale FROM users WHERE id = $1 FOR UPDATE",
    [userId],
  );
  const row = rows[0];
  return row ? { email: row.email, passwordHash: row.password_hash, locale: row.locale } : null;
}

/** The caller holds the user row `FOR UPDATE`, so exactly one row matches. */
async function updateUserEmail(client: PoolClient, userId: string, email: string): Promise<void> {
  try {
    requireAffectedRows(
      await client.query("UPDATE users SET email = $2 WHERE id = $1", [userId, email]),
      "users email update",
    );
  } catch (err) {
    if (isUniqueViolation(err, "users_email_key")) throw new EmailTakenError();
    throw err;
  }
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "23505" &&
    "constraint" in err &&
    err.constraint === constraint
  );
}

interface CreateEmailChangeTokenInput {
  userId: string;
  newEmail: string;
  tokenHash: string;
  expiresAt: Date;
}

async function createEmailChangeToken(client: PoolClient, input: CreateEmailChangeTokenInput): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO email_change_tokens (user_id, new_email, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [input.userId, input.newEmail, input.tokenHash, input.expiresAt],
  );
  requireSingleRow(rows, "email_change_tokens row");
}

/** Marks the user's open tokens consumed, so only the newest request's link works. */
async function supersedeOpenEmailChangeTokens(client: PoolClient, userId: string): Promise<number> {
  const { rowCount } = await client.query(
    "UPDATE email_change_tokens SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL",
    [userId],
  );
  return rowCount ?? 0;
}

/** The user a token was issued to, whatever its state; `null` for an unknown token. */
async function findEmailChangeTokenUser(client: PoolClient, tokenHash: string): Promise<string | null> {
  const { rows } = await client.query<{ user_id: string }>(
    "SELECT user_id FROM email_change_tokens WHERE token_hash = $1",
    [tokenHash],
  );
  return rows[0]?.user_id ?? null;
}

/**
 * Checks and marks in one `UPDATE`, so of two concurrent confirmations the loser matches zero rows. The caller holds the
 * user row, so no request can supersede the token meanwhile.
 */
async function consumeEmailChangeToken(
  client: PoolClient,
  input: { tokenHash: string; userId: string },
): Promise<{ newEmail: string } | null> {
  const { rows, rowCount } = await client.query<{ new_email: string }>(
    `UPDATE email_change_tokens
        SET consumed_at = now()
      WHERE token_hash = $1 AND user_id = $2 AND consumed_at IS NULL AND expires_at > now()
      RETURNING new_email`,
    [input.tokenHash, input.userId],
  );
  const row = rows[0];
  return rowCount === 1 && row ? { newEmail: row.new_email } : null;
}
