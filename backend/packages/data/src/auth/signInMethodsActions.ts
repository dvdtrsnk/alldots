import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError, UnauthorizedError } from "../errors.js";
import { ReauthenticationRequiredError } from "../tenancy/deleteAccount.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import {
  deleteExternalIdentity,
  listExternalIdentitiesForUser,
  type LinkedExternalIdentity,
} from "./externalIdentitiesStore.js";
import {
  sendExternalIdentityNoticeAfterCommit,
  type ExternalIdentityNoticeMailer,
} from "./externalIdentityNoticeMail.js";
import { lockPasswordHash } from "./passwordChangeActions.js";
import { isRecentlyReauthenticated } from "./sessionsStore.js";
import { getUserById } from "./usersStore.js";

/** Unlinking would leave an account without a password and without any identity to sign in with. */
export class LastSignInMethodError extends ChokePointError {
  constructor() {
    super(409, "last_sign_in_method", "This is the account's only way to sign in");
    this.name = "LastSignInMethodError";
  }
}

export type { LinkedExternalIdentity };

export interface SignInMethods {
  password: boolean;
  /** Oldest first. */
  identities: LinkedExternalIdentity[];
}

/** How the user can sign in: whether the account has a password, and its linked identities. */
export async function getSignInMethods(pool: Pool, userId: string): Promise<SignInMethods> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ has_password: boolean }>(
      "SELECT password_hash IS NOT NULL AS has_password FROM users WHERE id = $1",
      [userId],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError("Account not found", { userId });
    return { password: row.has_password, identities: await listExternalIdentitiesForUser(client, userId) };
  });
}

export interface UnlinkExternalIdentityInput {
  userId: string;
  /** The calling session, which must be recently re-authenticated. */
  sessionId: string;
  identityId: string;
}

/**
 * Unlinks one of the user's identities in one transaction. The user row is locked `FOR UPDATE` first, so the rule that
 * an account keeps a way to sign in is decided against a password and identities nobody can change meanwhile: a link,
 * a first password and another unlink all lock that row too. Then the tenant is re-read (inactive:
 * `UnauthorizedError`), the calling session must be recently re-authenticated (`ReauthenticationRequiredError`), the
 * identity must be one of the user's (`NotFoundError`, the same for another account's id and an unknown one), and an
 * account without a password keeps its last identity (`LastSignInMethodError`). The identity's handoffs are deleted
 * with it. After the commit the account's address is told through `noticeMailer`
 * (`sendExternalIdentityNoticeAfterCommit`); a refused unlink tells nobody.
 */
export async function unlinkExternalIdentity(
  pool: Pool,
  noticeMailer: ExternalIdentityNoticeMailer,
  input: UnlinkExternalIdentityInput,
): Promise<void> {
  await withTransaction(pool, async (client) => {
    const locked = await lockPasswordHash(client, input.userId);
    if (locked === null) throw new NotFoundError("Account not found", { userId: input.userId });
    const binding = await lockUserTenantBinding(client, input.userId);
    if (binding?.status !== "active") throw new UnauthorizedError();
    if (!(await isRecentlyReauthenticated(client, { userId: input.userId, sessionId: input.sessionId }))) {
      throw new ReauthenticationRequiredError();
    }
    const identities = await listExternalIdentitiesForUser(client, input.userId);
    const unlinked = identities.find((identity) => identity.id === input.identityId);
    if (!unlinked) throw new NotFoundError("Not found");
    if (locked.passwordHash === null && identities.length === 1) throw new LastSignInMethodError();
    if (!(await deleteExternalIdentity(client, { id: input.identityId, userId: input.userId }))) {
      throw new Error("An identity listed under its user's row lock is gone");
    }
    const user = await getUserById(client, input.userId);
    if (!user) throw new Error("A user locked for the unlink is gone");
    sendExternalIdentityNoticeAfterCommit(client, noticeMailer, {
      kind: "externalIdentityUnlinked",
      provider: unlinked.provider,
      user,
    });
  });
}
