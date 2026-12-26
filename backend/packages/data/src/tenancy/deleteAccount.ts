import type { Pool, PoolClient } from "pg";
import { currentTenantScope, runInTenant } from "@alldots/shared";
import { normalizeEmail } from "../auth/emailNormalization.js";
import { getFailureStreak, recordLoginAttempt } from "../auth/loginAttemptsStore.js";
import { isLockedOut } from "../auth/loginLockout.js";
import { verifyPassword } from "../auth/passwordHash.js";
import { isRecentlyReauthenticated, revokeAllSessionsForUser } from "../auth/sessionsStore.js";
import { getTenantKind, getUserById } from "../auth/usersStore.js";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError } from "../errors.js";
import { revokeAllPushSubscriptionsForUser } from "../push/pushSubscriptionsStore.js";
import {
  assertAnotherActiveAdminRemains,
  getAccountSummary,
  lockAccountForMutation,
  recordAdminAction,
  type AdminAccountSummary,
} from "./accountsAdminStore.js";
import { cancelTransfers, lockUnfinishedTransferIds } from "../projectTransfer/transferStore.js";
import { logger } from "./logger.js";
import {
  lockAllSpaceMemberships,
  lockSpaceRowForAccountDeletion,
  listOwnedSpaces,
  removeUserFromSpaces,
} from "./membershipsStore.js";
import { publishPendingInvitationsChanged } from "./spaceInvitations.js";
import { transitionTenantStatus } from "./tenantsStore.js";
import { publishTenantDeactivated } from "./tenantStatusSignal.js";
import { enqueueFormerMemberUnassign } from "../tasks/unassignFormerMember.js";

/**
 * Wrong or stale password, or lockout, on account deletion or `changePassword`. Not a 401, so a typo does
 * not trigger the web client's signed-out handling.
 */
export class ReauthenticationFailedError extends ChokePointError {
  constructor() {
    super(403, "reauthentication_failed", "Password is incorrect");
    this.name = "ReauthenticationFailedError";
  }
}

/**
 * A sensitive write confirmed by the calling session instead of a password, whose session was not re-authenticated with
 * a linked identity recently enough (`isRecentlyReauthenticated`).
 */
export class ReauthenticationRequiredError extends ChokePointError {
  constructor() {
    super(403, "reauthentication_required", "Confirm it is you again before this change");
    this.name = "ReauthenticationRequiredError";
  }
}

/** Raised when an admin tries to delete their own account through the admin route. */
export class SelfDeletionRequiresReauthenticationError extends ChokePointError {
  constructor() {
    super(403, "self_deletion_requires_reauthentication", "Delete your own account through the account page");
    this.name = "SelfDeletionRequiresReauthenticationError";
  }
}

/** The account owns a space that has another `active` member, or one that appeared during the deletion. */
export class SpaceOwnershipPendingError extends ChokePointError {
  declare readonly details: { spaceIds: string[] };

  constructor(spaceIds: readonly string[]) {
    super(409, "space_ownership_pending", "Transfer or delete the spaces you own before deleting your account", {
      spaceIds: [...spaceIds],
    });
    this.name = "SpaceOwnershipPendingError";
  }
}

/**
 * Starts the deletion of an `active` or `suspended` tenant, or of a space that is still `provisioning`, in the caller's
 * transaction: `deleting`, sessions and push registrations revoked (a space has no users, so none), `tenant_keys`
 * deleted (crypto-shred of tenant-sealed credentials), deactivation published. Must run inside
 * `runInTenant(tenantId, …)`, the only scope that reaches `tenant_keys`. A tenant whose users' identities hold Apple
 * refresh tokens keeps its key until the purge has revoked them
 * (docs/architecture/tenancy-and-security.md, "Account deletion and purge"); the check runs after the
 * status change, which waited for any link holding the tenant row.
 */
export async function beginTenantDeletion(client: PoolClient, tenantId: string): Promise<void> {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || scope.tenantId !== tenantId.toLowerCase()) {
    throw new Error("beginTenantDeletion must run inside runInTenant for the tenant being deleted");
  }
  const isSpace = (await getTenantKind(client)) === "space";
  await transitionTenantStatus(
    client,
    tenantId,
    isSpace ? ["provisioning", "active", "suspended"] : ["active", "suspended"],
    "deleting",
  );
  // A space that is no longer active is offered to nobody.
  if (isSpace) await publishPendingInvitationsChanged(client, tenantId);
  const { rows } = await client.query<{ id: string }>("SELECT id FROM users WHERE tenant_id = $1 ORDER BY id", [
    tenantId,
  ]);
  for (const user of rows) {
    await revokeAllSessionsForUser(client, user.id);
    await revokeAllPushSubscriptionsForUser(client, user.id);
  }
  // Zero rows is legitimate: a tenant that never stored a credential has no key, and one holding Apple refresh tokens
  // keeps it for the purge.
  const shredded = await client.query(
    `DELETE FROM tenant_keys
      WHERE tenant_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM user_external_identities i JOIN users u ON u.id = i.user_id
           WHERE u.tenant_id = $1 AND i.refresh_token_ciphertext IS NOT NULL
        )`,
    [tenantId],
  );
  logger.info({ tenantId, keyDeleted: (shredded.rowCount ?? 0) > 0 }, "tenant_deletion_begun");
  await publishTenantDeactivated(client, tenantId);
}

/** Admin lock, user `FOR UPDATE`, last-admin guard; returns tenant id and password hash as seen under the lock. */
async function lockUserAndGuardLastAdmin(
  client: PoolClient,
  userId: string,
): Promise<{ tenantId: string; passwordHash: string | null }> {
  const { tenantId, role, status, passwordHash } = await lockAccountForMutation(client, userId);
  if (role === "admin" && status === "active") await assertAnotherActiveAdminRemains(client, userId);
  return { tenantId, passwordHash };
}

/**
 * Begins the deletion of a space the user owned alone when the account deletion started, in its own transaction in the
 * space's scope. A space that is already being deleted, or that the user no longer owns, is left as it is, so a repeat
 * is harmless. A space another member has joined since is `SpaceOwnershipPendingError`. For a space that is being
 * seeded it waits until the seed's transaction ends; the user's row is not locked meanwhile.
 */
async function deleteSpaceOwnedAlone(pool: Pool, spaceId: string, userId: string): Promise<void> {
  await runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      // Before the tenant row, the order a move takes them in.
      const transferIds = await lockUnfinishedTransferIds(client, userId, spaceId);
      if (!(await lockSpaceRowForAccountDeletion(client, spaceId))) return;
      const memberships = await lockAllSpaceMemberships(client, spaceId);
      const own = memberships.get(userId);
      if (own?.state !== "active" || own.role !== "owner") return;
      if ([...memberships].some(([memberUserId, m]) => memberUserId !== userId && m.state === "active")) {
        throw new SpaceOwnershipPendingError([spaceId]);
      }
      await cancelTransfers(client, transferIds);
      await beginTenantDeletion(client, spaceId);
    }),
  );
}

interface AccountDeletion {
  userId: string;
  /** The user's personal tenant. */
  tenantId: string;
  /** Runs under the user's lock, before the spaces are looked at; throws the refusal of a stale confirmation. */
  confirm: (client: PoolClient, locked: { passwordHash: string | null }) => Promise<void>;
  /** What of `confirm` a second attempt asks again. */
  reconfirm: (client: PoolClient, locked: { passwordHash: string | null }) => Promise<void>;
  /** Runs in the transaction that begins the deletion of the personal tenant. */
  afterBegin?: (client: PoolClient, tenantId: string) => Promise<void>;
}

/**
 * One transaction in the personal tenant's scope: the last-admin guard, `confirm`, then the spaces. An owner of a space
 * with another active member is refused. The spaces the user owns alone are returned and nothing is begun; with none,
 * the user's other memberships end and the deletion of the personal tenant begins.
 */
async function attemptAccountDeletion(
  pool: Pool,
  deletion: AccountDeletion,
  confirm: AccountDeletion["confirm"],
): Promise<string[]> {
  return runInTenant(deletion.tenantId, () =>
    withTransaction(pool, async (client) => {
      // Before the user's row, the order a move takes them in.
      const transferIds = await lockUnfinishedTransferIds(client, deletion.userId);
      const locked = await lockUserAndGuardLastAdmin(client, deletion.userId);
      await confirm(client, locked);
      const owned = await listOwnedSpaces(client, deletion.userId);
      const pending = owned.filter((space) => space.hasOtherActiveMembers);
      if (pending.length > 0) throw new SpaceOwnershipPendingError(pending.map((space) => space.spaceId));
      if (owned.length > 0) return owned.map((space) => space.spaceId);
      const stillOwned = await removeUserFromSpaces(client, deletion.userId, (spaceId) =>
        enqueueFormerMemberUnassign(client, spaceId, deletion.userId),
      );
      if (stillOwned.length > 0) throw new SpaceOwnershipPendingError(stillOwned);
      await cancelTransfers(client, transferIds);
      await beginTenantDeletion(client, locked.tenantId);
      await deletion.afterBegin?.(client, locked.tenantId);
      return [];
    }),
  );
}

/**
 * Every refusal passes in the first attempt, which begins nothing while the user owns a space alone. Each such space
 * then begins its deletion in its own transaction, in sequence, and a second attempt begins the deletion of the personal
 * tenant. Every step is repeatable. The caller runs in a system scope or none, never inside the personal tenant.
 *
 * The second attempt asks `reconfirm`, not `confirm`: a session that stops being recently re-authenticated in between
 * does not leave the account alive with its spaces deleted, while a password changed in between is still refused.
 */
async function beginAccountDeletion(pool: Pool, deletion: AccountDeletion): Promise<void> {
  const ownedAlone = await attemptAccountDeletion(pool, deletion, deletion.confirm);
  if (ownedAlone.length === 0) return;
  for (const spaceId of ownedAlone) await deleteSpaceOwnedAlone(pool, spaceId, deletion.userId);
  const stillOwned = await attemptAccountDeletion(pool, deletion, deletion.reconfirm);
  if (stillOwned.length > 0) throw new SpaceOwnershipPendingError(stillOwned);
}

/** Confirmed by the current password, or without one by the calling session's recent re-authentication. */
export type DeleteOwnAccountInput = { userId: string; tenantId: string } & (
  { password: string; ip: string } | { password?: undefined; sessionId: string }
);

/**
 * With a password: re-entry with `login`'s lockout and timing-safe check; a failure records an auto-committed attempt.
 * Then the transaction refuses the last active admin, rejects a hash changed since, and begins deletion.
 *
 * Without one: the transaction locks the user and refuses the last active admin, then requires the calling session to
 * be recently re-authenticated (`ReauthenticationRequiredError`), and begins deletion.
 *
 * An owner of a space with another active member is refused (`SpaceOwnershipPendingError`); the spaces the user owns
 * alone are deleted with the account, and the user's other memberships end.
 */
export async function deleteOwnAccount(pool: Pool, input: DeleteOwnAccountInput): Promise<void> {
  if (input.password === undefined) {
    const { sessionId } = input;
    await beginAccountDeletion(pool, {
      userId: input.userId,
      tenantId: input.tenantId,
      confirm: async (client) => {
        if (!(await isRecentlyReauthenticated(client, { userId: input.userId, sessionId }))) {
          throw new ReauthenticationRequiredError();
        }
      },
      reconfirm: async () => {},
    });
    return;
  }
  const { password } = input;
  const user = await getUserById(pool, input.userId);
  if (!user) throw new NotFoundError("Account not found", { userId: input.userId });
  // No password to re-enter: not a guess at one, so no attempt is recorded.
  const currentHash = user.passwordHash;
  if (currentHash === null) throw new ReauthenticationFailedError();
  const email = normalizeEmail(user.email);

  const streak = await getFailureStreak(pool, email, input.ip);
  const locked = isLockedOut(streak);
  // A locked pair skips verification, exactly as `login` does.
  const passwordOk = !locked && (await verifyPassword(currentHash, password));
  if (locked || !passwordOk) {
    await recordLoginAttempt(pool, { email, ip: input.ip, succeeded: false });
    throw new ReauthenticationFailedError();
  }

  // A password change committed since verification replaced the hash, so the verified credential is stale.
  const confirm: AccountDeletion["confirm"] = async (_client, lockedUser) => {
    if (lockedUser.passwordHash !== currentHash) throw new ReauthenticationFailedError();
  };
  await beginAccountDeletion(pool, { userId: input.userId, tenantId: input.tenantId, confirm, reconfirm: confirm });
}

export interface DeleteAccountAsAdminInput {
  actorUserId: string;
  targetUserId: string;
}

/**
 * Deletes another account (the admin's own must use `deleteOwnAccount`): refuses the last active admin and an owner of a
 * space with another active member, begins deletion as `deleteOwnAccount` does and records `accountDeletionRequested`,
 * reading only identity rows.
 */
export async function deleteAccountAsAdmin(pool: Pool, input: DeleteAccountAsAdminInput): Promise<AdminAccountSummary> {
  if (input.targetUserId === input.actorUserId) throw new SelfDeletionRequiresReauthenticationError();
  const { rows } = await pool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [
    input.targetUserId,
  ]);
  const targetTenantId = rows[0]?.tenant_id;
  if (!targetTenantId) throw new NotFoundError("Account not found", { userId: input.targetUserId });

  await beginAccountDeletion(pool, {
    userId: input.targetUserId,
    tenantId: targetTenantId,
    confirm: async () => {},
    reconfirm: async () => {},
    afterBegin: (client, tenantId) =>
      recordAdminAction(client, {
        actorUserId: input.actorUserId,
        action: "accountDeletionRequested",
        targetTenantId: tenantId,
        details: {},
      }),
  });
  return getAccountSummary(pool, input.targetUserId);
}
