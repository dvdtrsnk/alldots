import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { requireSingleRow, withTransaction } from "../db/pool.js";
import { writeNotification } from "../notifications/notify.js";
import { resolveNotificationsBySource } from "../notifications/notificationsStore.js";
import type { NotificationKind } from "../notifications/notificationKinds.js";
import { logger } from "./logger.js";
import type { MembershipRole } from "./membershipsStore.js";
import { getSpaceProfile } from "./spaceProfilesStore.js";

const INVITATION_SOURCE_TABLE = "space_invitations";
const SPACE_SOURCE_TABLE = "tenants";
const INVITATIONS_LINK = "?page=space-invitations";
const SPACES_LINK = "?page=spaces";

/** What a notification of a space's membership names, besides the space. */
type MembershipChange =
  { kind: "space_member_removed" | "space_deleted" } | { kind: "space_role_changed"; role: MembershipRole };

interface Recipient {
  userId: string;
  tenantId: string;
}

/** The user's personal tenant, where every notification of this module is written. The caller runs in a system scope. */
async function personalTenantOf(pool: Pool, userId: string): Promise<Recipient> {
  const { rows } = await pool.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [userId]);
  return { userId, tenantId: requireSingleRow(rows, "notification recipient").tenant_id };
}

/** The name the space has now, read in the space's own scope; the caller runs in a system scope. */
async function readSpaceName(pool: Pool, spaceId: string): Promise<string> {
  const profile = await runInTenant(spaceId, () => getSpaceProfile(pool));
  if (!profile) throw new Error("The space of a notification has no profile");
  return profile.name;
}

export interface SpaceInvitationNotice {
  invitationId: string;
  spaceId: string;
  inviteeUserId: string;
  inviterName: string;
  role: Exclude<MembershipRole, "owner">;
  /** Distinct for every term of the invitation and the same for every attempt to write one. */
  transitionInstance: string;
}

/**
 * Writes the invitee's notification of the invitation in their personal tenant, after resolving the one an earlier
 * term of the same invitation left. `isCurrent` runs in that transaction and locks the invitation row when the term
 * is still the pending one, so an acceptance, decline, revocation or renewal waits for the write and resolves or
 * replaces it afterwards; a term that is no longer current is not written. The caller runs in a system scope; a
 * failure is the caller's to log.
 */
export async function writeSpaceInvitationNotification(
  pool: Pool,
  notice: SpaceInvitationNotice,
  isCurrent: (client: PoolClient) => Promise<boolean>,
): Promise<void> {
  const spaceName = await readSpaceName(pool, notice.spaceId);
  const recipient = await personalTenantOf(pool, notice.inviteeUserId);
  await runInTenant(recipient.tenantId, () =>
    withTransaction(pool, async (client) => {
      if (!(await isCurrent(client))) return;
      await resolveNotificationsBySource(client, {
        sourceTable: INVITATION_SOURCE_TABLE,
        sourceId: notice.invitationId,
      });
      await writeNotification(client, {
        userId: recipient.userId,
        kind: "space_invitation",
        titleParams: { inviter: notice.inviterName, space: spaceName },
        bodyKey: "notification.space_invitation.body",
        bodyParamKeys: { role: `notification.spaceRole.${notice.role}` },
        linkHref: INVITATIONS_LINK,
        sourceTable: INVITATION_SOURCE_TABLE,
        sourceId: notice.invitationId,
        transitionInstance: notice.transitionInstance,
      });
    }),
  );
}

/** Resolves the notification of the invitation in the personal tenant of the user it was written for, if any. */
async function resolveInvitationNotification(pool: Pool, invitationId: string, userId: string): Promise<void> {
  const recipient = await personalTenantOf(pool, userId);
  await runInTenant(recipient.tenantId, () =>
    withTransaction(pool, async (client) => {
      await resolveNotificationsBySource(client, { sourceTable: INVITATION_SOURCE_TABLE, sourceId: invitationId });
    }),
  );
}

/**
 * After the invitee answered an invitation: resolves their notification of it. The answer is committed, so a failure
 * is logged with the invitation id and goes no further.
 */
export async function resolveAnsweredInvitationNotification(
  pool: Pool,
  invitationId: string,
  inviteeUserId: string,
): Promise<void> {
  try {
    await resolveInvitationNotification(pool, invitationId, inviteeUserId);
  } catch (err) {
    logger.error({ invitationId, errorName: errorName(err) }, "Failed to resolve a space invitation notification");
  }
}

/**
 * After the owner revoked an invitation: resolves the notification of the account that has the invited address, if
 * one does. The lookup and the write run in the background and a failure is logged with the invitation id, so the
 * revoking answer is the same whether or not an account has the address.
 */
export function resolveRevokedInvitationNotification(pool: Pool, invitationId: string, email: string): void {
  void (async () => {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
    const invitee = rows[0];
    if (invitee) await resolveInvitationNotification(pool, invitationId, invitee.id);
  })().catch((err: unknown) => {
    logger.error({ invitationId, errorName: errorName(err) }, "Failed to resolve a space invitation notification");
  });
}

/**
 * After a membership change committed: tells each user in their personal tenant, naming the space by `spaceName` (or
 * the name it has now when none is given). The caller runs in a system scope. A failure is logged with the space and
 * user ids and neither stops the other users nor changes the answer of the change.
 */
export async function notifyMembershipChange(
  pool: Pool,
  input: { spaceId: string; userIds: readonly string[]; change: MembershipChange; spaceName?: string },
): Promise<void> {
  let spaceName = input.spaceName;
  if (spaceName === undefined) {
    try {
      spaceName = await readSpaceName(pool, input.spaceId);
    } catch (err) {
      logger.error(
        { spaceId: input.spaceId, kind: input.change.kind, errorName: errorName(err) },
        "Failed to read the name of a space for a membership notification",
      );
      return;
    }
  }
  for (const userId of input.userIds) {
    try {
      await writeMembershipNotification(pool, { userId, spaceId: input.spaceId, spaceName, change: input.change });
    } catch (err) {
      logger.error(
        { spaceId: input.spaceId, userId, kind: input.change.kind, errorName: errorName(err) },
        "Failed to write a space membership notification",
      );
    }
  }
}

async function writeMembershipNotification(
  pool: Pool,
  input: { userId: string; spaceId: string; spaceName: string; change: MembershipChange },
): Promise<void> {
  const recipient = await personalTenantOf(pool, input.userId);
  const kind: NotificationKind = input.change.kind;
  await runInTenant(recipient.tenantId, () =>
    withTransaction(pool, async (client) => {
      await writeNotification(client, {
        userId: recipient.userId,
        kind,
        titleParams: { space: input.spaceName },
        bodyKey: `notification.${kind}.body`,
        bodyParams: { space: input.spaceName },
        ...(input.change.kind === "space_role_changed"
          ? { bodyParamKeys: { role: `notification.spaceRole.${input.change.role}` } }
          : {}),
        linkHref: SPACES_LINK,
        sourceTable: SPACE_SOURCE_TABLE,
        sourceId: input.spaceId,
        // One notification per committed change; nothing retries the write of one, so there is no earlier attempt to match.
        transitionInstance: randomUUID(),
      });
    }),
  );
}
