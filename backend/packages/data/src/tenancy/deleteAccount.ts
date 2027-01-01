import type { Pool, PoolClient } from "pg";
import { currentTenantScope, errorName, runInTenant } from "@alldots/shared";
import { normalizeEmail } from "../auth/emailNormalization.js";
import { getFailureStreak, recordLoginAttempt } from "../auth/loginAttemptsStore.js";
import { isLockedOut } from "../auth/loginLockout.js";
import { verifyPassword } from "../auth/passwordHash.js";
import { isRecentlyReauthenticated, revokeAllSessionsForUser } from "../auth/sessionsStore.js";
import { getTenantKind, getUserById } from "../auth/usersStore.js";
import { retryingTransientConflicts, withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError } from "../errors.js";
import { revokeAllPushSubscriptionsForUser } from "../push/pushSubscriptionsStore.js";
import {
  assertAnotherActiveAdminRemains,
  getAccountSummary,
  lockAccountForMutation,
  recordAdminAction,
  type AdminAccountSummary,
} from "./accountsAdminStore.js";
import {
  cancelTransfers,
  lockItemTransferIdsInto,
  lockUnfinishedTransferIds,
} from "../projectTransfer/transferStore.js";
import { logger } from "./logger.js";
import {
  lockProvisioningSpaceRow,
  lockSpaceRowUnlessSeeding,
  removeUserFromSpaces,
  SpaceSeedRunningError,
} from "./membershipsStore.js";
import { publishPendingInvitationsChanged } from "./spaceInvitations.js";
import { getTenantStatus, transitionTenantStatus } from "./tenantsStore.js";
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

/** The account owns a space that has another `active` member. */
export class SpaceOwnershipPendingError extends ChokePointError {
  declare readonly details: { spaceIds: string[] };

  constructor(spaceIds: readonly string[]) {
    super(
      409,
      "space_ownership_pending",
      "Hand over or stop sharing the projects you own before deleting your account",
      {
        spaceIds: [...spaceIds],
      },
    );
    this.name = "SpaceOwnershipPendingError";
  }
}

/** The status change of `beginTenantDeletion`; a space may also still be `provisioning`. */
async function markTenantDeleting(client: PoolClient, tenantId: string, isSpace: boolean): Promise<void> {
  await transitionTenantStatus(
    client,
    tenantId,
    isSpace ? ["provisioning", "active", "suspended"] : ["active", "suspended"],
    "deleting",
  );
}

/** What the deletion of a tenant does beside its status, in the tenant's scope; every part may be repeated. */
async function withdrawDeletingTenant(client: PoolClient, tenantId: string, isSpace: boolean): Promise<void> {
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
  await markTenantDeleting(client, tenantId, isSpace);
  await withdrawDeletingTenant(client, tenantId, isSpace);
}

/**
 * The rest of the deletion of a space that an account deletion set to `deleting`, in a transaction in the space's scope.
 * Repeatable, and nothing for any other tenant, a purged space included. The purge calls it too, for a deletion that
 * stopped before it.
 */
export async function completeSpaceDeletion(pool: Pool, spaceId: string): Promise<void> {
  await runInTenant(spaceId, () =>
    withTransaction(pool, async (client) => {
      if ((await getTenantStatus(client, spaceId)) !== "deleting") return;
      if ((await getTenantKind(client)) !== "space") return;
      await withdrawDeletingTenant(client, spaceId, true);
    }),
  );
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

interface AccountDeletion {
  userId: string;
  /** The user's personal tenant. */
  tenantId: string;
  /** Runs under the user's lock, before the spaces are looked at; throws the refusal of a stale confirmation. */
  confirm: (client: PoolClient, locked: { passwordHash: string | null }) => Promise<void>;
  /** Runs in the transaction that begins the deletion of the personal tenant. */
  afterBegin?: (client: PoolClient, tenantId: string) => Promise<void>;
}

/**
 * The one transaction that decides an account deletion, in the personal tenant's scope. It locks the unfinished transfers
 * of the user, the rows of the spaces of `awaitedSpaceIds` that are still `provisioning`, the user's row and then the
 * user's spaces. It refuses the last active admin, what `confirm` refuses and an owner of a space with another active
 * member; otherwise it ends the user's other memberships and sets the spaces they own and the personal tenant to
 * `deleting`. Returns those spaces.
 */
async function decideAccountDeletion(
  pool: Pool,
  deletion: AccountDeletion,
  awaitedSpaceIds: readonly string[],
): Promise<string[]> {
  return runInTenant(deletion.tenantId, () =>
    withTransaction(pool, async (client) => {
      // Before the user's row, the order a move takes them in.
      await lockUnfinishedTransferIds(client, deletion.userId);
      // Waited for before the user's row, which the seed may need.
      for (const spaceId of awaitedSpaceIds) await lockProvisioningSpaceRow(client, spaceId);
      const locked = await lockUserAndGuardLastAdmin(client, deletion.userId);
      await deletion.confirm(client, locked);
      const owned = await removeUserFromSpaces(
        client,
        deletion.userId,
        (spaceId) => enqueueFormerMemberUnassign(client, spaceId, deletion.userId),
        lockSpaceRowUnlessSeeding,
      );
      const pending = owned.filter((space) => space.hasOtherActiveMembers);
      if (pending.length > 0) throw new SpaceOwnershipPendingError(pending.map((space) => space.spaceId));
      // Read again: a start committed before the user's row was held, and none can commit while it is.
      await cancelTransfers(client, await lockUnfinishedTransferIds(client, deletion.userId));
      const ownedIds = owned.map((space) => space.spaceId);
      await cancelTransfers(client, await lockItemTransferIdsInto(client, ownedIds));
      for (const space of owned) await markTenantDeleting(client, space.spaceId, true);
      await beginTenantDeletion(client, locked.tenantId);
      await deletion.afterBegin?.(client, locked.tenantId);
      return owned.map((space) => space.spaceId);
    }),
  );
}

/**
 * Decides the deletion and then completes, one transaction each, the deletion of the spaces that go with the account.
 * A decision that meets a running seed rolls back and is made again, waiting for that space's row first. The caller runs
 * in a system scope or none, never inside the personal tenant.
 */
async function beginAccountDeletion(pool: Pool, deletion: AccountDeletion): Promise<void> {
  const awaited = new Set<string>();
  let spaceIds: string[] | undefined;
  while (spaceIds === undefined) {
    try {
      // A request of the user in a space holds a membership row and then asks for the user's row.
      spaceIds = await retryingTransientConflicts(() => decideAccountDeletion(pool, deletion, [...awaited].sort()));
    } catch (error) {
      if (!(error instanceof SpaceSeedRunningError)) throw error;
      awaited.add(error.spaceId);
    }
  }
  for (const spaceId of spaceIds) {
    try {
      await completeSpaceDeletion(pool, spaceId);
    } catch (error) {
      // The account is deleted whatever happens here, and the purge of the space does this again.
      logger.error({ errorName: errorName(error), spaceId }, "space_deletion_completion_failed");
    }
  }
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
  await beginAccountDeletion(pool, { userId: input.userId, tenantId: input.tenantId, confirm });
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
