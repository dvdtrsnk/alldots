import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import { isStorableEmail } from "../auth/authActions.js";
import { normalizeEmail } from "../auth/emailNormalization.js";
import { requireAffectedRows, requireSingleRow, runAfterCommit, withTransaction } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import { enqueueCalendarSpaceEventPairing } from "../calendar/sync/calendarAccountSyncEnqueue.js";
import { describeMailFailure } from "../mail/describeMailFailure.js";
import { logger } from "./logger.js";
import {
  activateMembership,
  lockSpaceForMembershipChange,
  lockSpaceMemberships,
  requireActiveSpaceOwner,
  requireSpaceOwner,
} from "./membershipsStore.js";
import { publishInvitationsChanged } from "./membershipSignal.js";
import {
  resolveAnsweredInvitationNotification,
  resolveRevokedInvitationNotification,
  writeSpaceInvitationNotification,
} from "./spaceNotifications.js";
import { buildSpaceInvitationsUrl, type SpaceInvitationMailer } from "./spaceInvitationMail.js";
import { GRANTABLE_SPACE_ROLES, parseGrantableSpaceRole, type GrantableSpaceRole } from "./spaceMembers.js";
import { getSpaceProfile } from "./spaceProfilesStore.js";
import { assertNoReturnRunning } from "../projectTransfer/transferRefusals.js";
import { lockUserTenantBinding } from "./tenantsStore.js";

/** A space invitation is open for 14 days. */
export const SPACE_INVITATION_TTL_DAYS = 14;

/** Not accepted, declined or revoked, and not expired. */
const PENDING = "accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL AND expires_at > now()";

/** Not accepted, declined or revoked; an expired invitation still holds the one pending slot of its address. */
const UNRESOLVED = "accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL";

/** Locks the invitation `FOR SHARE` when the term that began at `term` (`created_at` as text) is still pending. */
async function lockPendingTerm(client: PoolClient, invitationId: string, term: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM space_invitations WHERE id = $1 AND created_at::text = $2 AND ${PENDING} FOR SHARE`,
    [invitationId, term],
  );
  return rowCount === 1;
}

/** The trimmed, lower-cased address; the same normalization `users.email` has. */
export function parseInvitationEmail(value: unknown): string {
  const email = typeof value === "string" ? normalizeEmail(value) : "";
  if (!isStorableEmail(email)) {
    throw new ValidationError("'email' must be a valid email address", { field: "email" });
  }
  return email;
}

export interface InviteToSpaceInput {
  spaceId: string;
  inviterUserId: string;
  /** Checked here, before anything is written. */
  email: unknown;
  /** Checked here, before anything is written. */
  role: unknown;
  appBaseUrl: string;
  /** `null` when SMTP is not configured: the invitation is recorded and no mail is sent. */
  mailer: SpaceInvitationMailer | null;
}

interface MailedInvitation {
  invitationId: string;
  spaceId: string;
  to: string;
  locale: string;
  inviterName: string;
  url: string;
}

async function sendInvitationMail(
  pool: Pool,
  mailer: SpaceInvitationMailer,
  invitation: MailedInvitation,
): Promise<void> {
  const profile = await runInTenant(invitation.spaceId, () => getSpaceProfile(pool));
  if (!profile) throw new Error("The space of an invitation has no profile");
  await mailer.sendSpaceInvitationEmail({
    to: invitation.to,
    spaceName: profile.name,
    inviterName: invitation.inviterName,
    locale: invitation.locale,
    url: invitation.url,
  });
}

/**
 * Records a pending invitation of the address, or renews the one it had with the new role and a new term; the caller
 * is the space's owner. The answer is the same whether or not an account has the address, and an address that is
 * already an active member (the owner's included) changes nothing. Only an address with an account is mailed and
 * notified, after the commit; neither is awaited, so a failure is logged and never changes the answer.
 */
export async function inviteToSpace(pool: Pool, input: InviteToSpaceInput): Promise<void> {
  const email = parseInvitationEmail(input.email);
  const role = parseGrantableSpaceRole(input.role);
  await withTransaction(pool, async (client) => {
    await lockSpaceForMembershipChange(client, input.spaceId);
    const { rows: accounts } = await client.query<{ id: string; locale: string }>(
      "SELECT id, locale FROM users WHERE email = $1",
      [email],
    );
    const invitee = accounts[0];
    const memberships = await lockSpaceMemberships(
      client,
      input.spaceId,
      invitee ? [input.inviterUserId, invitee.id] : [input.inviterUserId],
    );
    requireSpaceOwner(memberships, input.inviterUserId);
    await assertNoReturnRunning(client, input.spaceId);
    if (invitee && memberships.get(invitee.id)?.state === "active") return;

    const { rows } = await client.query<{ id: string; term: string }>(
      `INSERT INTO space_invitations (tenant_id, email, role, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 day'))
       ON CONFLICT (tenant_id, email) WHERE ${UNRESOLVED}
       DO UPDATE SET role = EXCLUDED.role, invited_by = EXCLUDED.invited_by, created_at = now(),
                     expires_at = EXCLUDED.expires_at
       RETURNING id, created_at::text AS term`,
      [input.spaceId, email, role, input.inviterUserId, SPACE_INVITATION_TTL_DAYS],
    );
    const { id: invitationId, term } = requireSingleRow(rows, "space invitation");
    await publishInvitationsChanged(client, input.spaceId, [email]);
    await publishInvitationsChanged(client, input.spaceId, [email]);

    const { rows: inviters } = await client.query<{ display_name: string | null; email: string }>(
      "SELECT display_name, email FROM users WHERE id = $1",
      [input.inviterUserId],
    );
    const inviter = requireSingleRow(inviters, "inviter user");
    const inviterName = inviter.display_name ?? inviter.email;
    if (invitee) {
      runAfterCommit(client, () => {
        void writeSpaceInvitationNotification(
          pool,
          {
            invitationId,
            spaceId: input.spaceId,
            inviteeUserId: invitee.id,
            inviterName,
            role,
            transitionInstance: term,
          },
          (notificationClient) => lockPendingTerm(notificationClient, invitationId, term),
        ).catch((err: unknown) => {
          logger.error(
            { invitationId, errorName: errorName(err) },
            "inviteToSpace: failed to write the space invitation notification",
          );
        });
      });
    }
    const mailer = input.mailer;
    if (invitee && mailer) {
      const invitation: MailedInvitation = {
        invitationId,
        spaceId: input.spaceId,
        to: email,
        locale: invitee.locale,
        inviterName,
        url: buildSpaceInvitationsUrl(input.appBaseUrl),
      };
      runAfterCommit(client, () => {
        void sendInvitationMail(pool, mailer, invitation).catch((err: unknown) => {
          logger.error(
            { invitationId, ...describeMailFailure(err) },
            "inviteToSpace: failed to send the space invitation email",
          );
        });
      });
    }
  });
}

export interface PendingSpaceInvitation {
  id: string;
  email: string;
  role: GrantableSpaceRole;
  createdAt: string;
  expiresAt: string;
}

/** The pending invitations of a space, newest first, for its owner. */
export async function listPendingSpaceInvitations(
  pool: Pool,
  spaceId: string,
  actorUserId: string,
): Promise<PendingSpaceInvitation[]> {
  await requireActiveSpaceOwner(pool, spaceId, actorUserId);
  const { rows } = await pool.query<{ id: string; email: string; role: string; created_at: Date; expires_at: Date }>(
    `SELECT id, email, role, created_at, expires_at FROM space_invitations
      WHERE tenant_id = $1 AND ${PENDING}
      ORDER BY created_at DESC, id`,
    [spaceId],
  );
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    role: assertKnownValue(GRANTABLE_SPACE_ROLES, row.role, "space_invitations.role"),
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  }));
}

/**
 * A pending invitation that is not the space's is the same `NotFoundError` as an unknown id. The invitee's
 * notification is resolved in the background, so the answer is the same whether or not an account has the address.
 */
export async function revokeSpaceInvitation(
  pool: Pool,
  action: { spaceId: string; actorUserId: string; invitationId: string },
): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockSpaceForMembershipChange(client, action.spaceId);
    requireSpaceOwner(await lockSpaceMemberships(client, action.spaceId, [action.actorUserId]), action.actorUserId);
    const result = await client.query<{ email: string }>(
      `UPDATE space_invitations SET revoked_at = now() WHERE id = $1 AND tenant_id = $2 AND ${PENDING}
       RETURNING email`,
      [action.invitationId, action.spaceId],
    );
    if (result.rowCount === 0) throw new NotFoundError("Not found");
    const revoked = requireSingleRow(result.rows, "revoked space invitation");
    await publishInvitationsChanged(client, action.spaceId, [revoked.email]);
    await publishInvitationsChanged(client, action.spaceId, [revoked.email]);
    runAfterCommit(client, () => resolveRevokedInvitationNotification(pool, action.invitationId, revoked.email));
  });
}

export interface SpaceInvitationOffer {
  id: string;
  spaceName: string;
  /** The inviter's display name, or their address when they have none. */
  inviterName: string;
  role: GrantableSpaceRole;
  createdAt: string;
  expiresAt: string;
}

/**
 * The pending invitations of the user's current address, newest first. Each space name is read in that space's own
 * scope; a space that cannot be read is logged by id and error class and left out. The caller runs in a system scope.
 */
export async function listSpaceInvitationOffers(pool: Pool, userId: string): Promise<SpaceInvitationOffer[]> {
  const { rows } = await pool.query<{
    id: string;
    tenant_id: string;
    role: string;
    created_at: Date;
    expires_at: Date;
    display_name: string | null;
    inviter_email: string;
  }>(
    `SELECT i.id, i.tenant_id, i.role, i.created_at, i.expires_at, inviter.display_name, inviter.email AS inviter_email
       FROM space_invitations i
       JOIN users invitee ON invitee.email = i.email
       JOIN tenants t ON t.id = i.tenant_id AND t.kind = 'space' AND t.status = 'active'
       JOIN users inviter ON inviter.id = i.invited_by
      WHERE invitee.id = $1 AND ${PENDING}
      ORDER BY i.created_at DESC, i.id`,
    [userId],
  );
  const offers: SpaceInvitationOffer[] = [];
  for (const row of rows) {
    try {
      const profile = await runInTenant(row.tenant_id, () => getSpaceProfile(pool));
      if (!profile) throw new Error("The space of an invitation has no profile");
      offers.push({
        id: row.id,
        spaceName: profile.name,
        inviterName: row.display_name ?? row.inviter_email,
        role: assertKnownValue(GRANTABLE_SPACE_ROLES, row.role, "space_invitations.role"),
        createdAt: row.created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
      });
    } catch (err) {
      logger.error({ errorName: errorName(err), spaceId: row.tenant_id }, "Space invitation unreadable");
    }
  }
  return offers;
}

/**
 * Locks the invitation when it is pending and addressed to the user's current address; any other case is
 * `NotFoundError`, whether the id is unknown, resolved, expired or someone else's.
 */
async function lockInvitationOfUser(
  client: PoolClient,
  invitationId: string,
  userId: string,
): Promise<{ tenantId: string; role: GrantableSpaceRole }> {
  const { rows } = await client.query<{ tenant_id: string; role: string }>(
    `SELECT tenant_id, role FROM space_invitations
      WHERE id = $1 AND ${PENDING} AND email = (SELECT email FROM users WHERE id = $2)
        FOR UPDATE`,
    [invitationId, userId],
  );
  const row = rows[0];
  if (!row) throw new NotFoundError("Not found");
  return { tenantId: row.tenant_id, role: assertKnownValue(GRANTABLE_SPACE_ROLES, row.role, "space_invitations.role") };
}

/**
 * Makes the user an `active` member with the invitation's role, or reactivates the row of a former member. The user's
 * account is locked before the space, the order of an account deletion, and one that is not `active` is refused with
 * `UnauthorizedError`.
 */
export async function acceptSpaceInvitation(pool: Pool, invitationId: string, userId: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    const binding = await lockUserTenantBinding(client, userId);
    if (binding?.status !== "active") throw new UnauthorizedError();
    // Addressed to the caller before anything about the space answers. In any state, so the invitee of an invitation
    // that a return revoked is told of the return.
    const { rows } = await client.query<{ tenant_id: string }>(
      "SELECT tenant_id FROM space_invitations WHERE id = $1 AND email = (SELECT email FROM users WHERE id = $2)",
      [invitationId, userId],
    );
    const spaceId = rows[0]?.tenant_id;
    if (spaceId === undefined) throw new NotFoundError("Not found");
    await lockSpaceForMembershipChange(client, spaceId);
    await assertNoReturnRunning(client, spaceId);
    await lockSpaceMemberships(client, spaceId, [userId]);
    const invitation = await lockInvitationOfUser(client, invitationId, userId);
    requireAffectedRows(
      await client.query("UPDATE space_invitations SET accepted_at = now() WHERE id = $1", [invitationId]),
      "space invitation acceptance",
    );
    await activateMembership(client, invitation.tenantId, userId, invitation.role);
    await runInTenant(invitation.tenantId, () =>
      enqueueCalendarSpaceEventPairing(client, invitation.tenantId, { userId }),
    );
  });
  await resolveAnsweredInvitationNotification(pool, invitationId, userId);
}

export async function declineSpaceInvitation(pool: Pool, invitationId: string, userId: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    const { tenantId } = await lockInvitationOfUser(client, invitationId, userId);
    const declined = await client.query<{ email: string }>(
      "UPDATE space_invitations SET declined_at = now() WHERE id = $1 RETURNING email",
      [invitationId],
    );
    requireAffectedRows(declined, "space invitation decline");
    await publishInvitationsChanged(client, tenantId, [requireSingleRow(declined.rows, "declined invitation").email]);
  });
  await resolveAnsweredInvitationNotification(pool, invitationId, userId);
}

/** Revokes every open invitation of the space; the caller holds the space's membership lock. */
export async function revokePendingSpaceInvitations(
  client: PoolClient,
  spaceId: string,
): Promise<{ id: string; email: string }[]> {
  const { rows } = await client.query<{ id: string; email: string }>(
    `UPDATE space_invitations SET revoked_at = now() WHERE tenant_id = $1 AND ${PENDING} RETURNING id, email`,
    [spaceId],
  );
  await publishInvitationsChanged(
    client,
    spaceId,
    rows.map((row) => row.email),
  );
  return rows;
}

/** Signals those with a pending invitation of the space that what it offers them changed. */
export async function publishPendingInvitationsChanged(client: PoolClient, spaceId: string): Promise<void> {
  const { rows } = await client.query<{ email: string }>(
    `SELECT email FROM space_invitations WHERE tenant_id = $1 AND ${PENDING}`,
    [spaceId],
  );
  await publishInvitationsChanged(
    client,
    spaceId,
    rows.map((row) => row.email),
  );
}

/** Erases every invitation of the space in any state; the purge calls it before it deletes the space's memberships. */
export async function deleteSpaceInvitations(client: PoolClient, spaceId: string): Promise<number> {
  const result = await client.query("DELETE FROM space_invitations WHERE tenant_id = $1", [spaceId]);
  return result.rowCount ?? 0;
}

/**
 * Erases every invitation of the address, in any state and any space. `email` is normalized as `users.email` is. The
 * purge of the account with that address calls it after it deletes the user's memberships, since the invitation
 * actions lock a membership before an invitation.
 */
export async function deleteInvitationsToAddress(client: PoolClient, email: string): Promise<number> {
  const result = await client.query("DELETE FROM space_invitations WHERE email = $1", [email]);
  return result.rowCount ?? 0;
}

/** Gives the invitations a departing member sent in the space to another member of it. */
export async function reassignSpaceInvitations(
  client: PoolClient,
  spaceId: string,
  fromUserId: string,
  toUserId: string,
): Promise<number> {
  const result = await client.query(
    "UPDATE space_invitations SET invited_by = $3 WHERE tenant_id = $1 AND invited_by = $2",
    [spaceId, fromUserId, toUserId],
  );
  return result.rowCount ?? 0;
}
