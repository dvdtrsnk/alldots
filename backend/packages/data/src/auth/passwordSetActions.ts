import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { ReauthenticationRequiredError } from "../tenancy/deleteAccount.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import { MIN_PASSWORD_LENGTH } from "./authActions.js";
import { lockPasswordHash } from "./passwordChangeActions.js";
import { hashPassword } from "./passwordHash.js";
import {
  consumeAllPasswordResetTokensForUser,
  consumeUnlockedPasswordResetTokensForUser,
} from "./passwordResetStore.js";
import { isRecentlyReauthenticated } from "./sessionsStore.js";
import { updateUserPasswordHash } from "./usersStore.js";

/** The account already has a password, or a password reset is setting one right now. */
export class PasswordAlreadySetError extends ChokePointError {
  constructor() {
    super(409, "password_already_set", "This account already has a password");
    this.name = "PasswordAlreadySetError";
  }
}

export interface SetPasswordInput {
  userId: string;
  /** The calling session, which must be recently re-authenticated. */
  sessionId: string;
  newPassword: string;
}

/**
 * Gives an account without a password its first one, confirmed by the calling session's re-authentication with a
 * linked identity instead of a current password. The hash is computed before the transaction, so no row lock is held
 * during Argon2id. The transaction takes `changePassword`'s lock order: reset tokens are marked first, then the user row
 * `FOR UPDATE`, then the tenant re-check; the account must still have no password (`PasswordAlreadySetError`) and the
 * session be recently re-authenticated (`ReauthenticationRequiredError`, see `isRecentlyReauthenticated`); the tokens are
 * marked again without waiting, and a token a reset still holds refuses as `PasswordAlreadySetError`. Of two
 * concurrent calls the second waits on the user row and then finds the password set. Other sessions stay signed in.
 * See docs/architecture/tenancy-and-security.md#password-reset-and-change.
 */
export async function setPassword(pool: Pool, input: SetPasswordInput): Promise<void> {
  if (input.newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`'newPassword' must be at least ${MIN_PASSWORD_LENGTH} characters`, {
      field: "newPassword",
    });
  }
  const newPasswordHash = await hashPassword(input.newPassword);
  await withTransaction(pool, async (client) => {
    // First, while this transaction holds no lock a waiting reset could need.
    await consumeAllPasswordResetTokensForUser(client, input.userId);
    const locked = await lockPasswordHash(client, input.userId);
    if (locked === null) throw new NotFoundError("Account not found", { userId: input.userId });
    const binding = await lockUserTenantBinding(client, input.userId);
    if (binding?.status !== "active") throw new UnauthorizedError();
    if (locked.passwordHash !== null) throw new PasswordAlreadySetError();
    if (!(await isRecentlyReauthenticated(client, { userId: input.userId, sessionId: input.sessionId }))) {
      throw new ReauthenticationRequiredError();
    }
    // A leftover token is held by a reset waiting for the user row, which would set its own password after this one.
    const tokens = await consumeUnlockedPasswordResetTokensForUser(client, input.userId);
    if (tokens.remaining > 0) throw new PasswordAlreadySetError();
    await updateUserPasswordHash(client, input.userId, newPasswordHash);
  });
}
