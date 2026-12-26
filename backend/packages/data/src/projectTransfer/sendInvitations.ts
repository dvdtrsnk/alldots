// What people are told once a transfer has moved its project: the invitations of a share, and the members a return
// removed. Both run as the first settle step, so nothing else holds them up.
import type { Pool, PoolClient } from "pg";
import { errorName, runInTenant } from "@alldots/shared";
import * as databasesStore from "../chokePoint/databasesStore.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { withTransaction } from "../db/pool.js";
import { describeMailFailure } from "../mail/describeMailFailure.js";
import { PROJECTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { lockSpaceForMembershipChange, setCalendarWriteThrough } from "../tenancy/membershipsStore.js";
import { buildSpaceInvitationsUrl, type SpaceInvitationMailer } from "../tenancy/spaceInvitationMail.js";
import {
  lockPendingTerm,
  markInvitationSent,
  releaseHeldInvitations,
  sendInvitationMail,
  type HeldInvitation,
} from "../tenancy/spaceInvitations.js";
import { notifySharingEnded, writeSpaceInvitationNotification } from "../tenancy/spaceNotifications.js";
import { getTenantStatus, getUserTenantBinding } from "../tenancy/tenantsStore.js";
import { logger } from "./logger.js";
import type { TransferRun, TransferStep } from "./transferSteps.js";
import { hasUnfinishedTransfer, takeCalendarWriteThrough } from "./transferStore.js";

/** After so many failed runs a mail that still fails is given up; the invitation stays and the invitee was notified. */
const MAIL_ATTEMPTS = 5;

/** How invitations are mailed; without it, or without SMTP, an invitee is only notified. */
export interface ShareInvitationDelivery {
  mailer: SpaceInvitationMailer;
  appBaseUrl: string;
}

let delivery: ShareInvitationDelivery | null = null;

export function setShareInvitationDelivery(next: ShareInvitationDelivery | null): void {
  delivery = next;
}

/**
 * Makes the invitations of a share visible, notifies and mails them, each once, and sets the owner's calendar switch.
 * A space that is no longer active or is on the way back is left alone.
 */
export const sendShareInvitations: TransferStep = {
  name: "sendShareInvitations",
  async run(run) {
    const held = await releaseInvitations(run);
    let failure: Error | undefined;
    for (const invitation of held) {
      // Before each invitation, so that a slow mail server cannot let the lease run out under the ones still to mark.
      await run.progress();
      let notified = false;
      let mailed = false;
      try {
        notified = await notifyInvitee(run, invitation);
      } catch (error) {
        logger.warn(
          { transferId: run.transfer.id, invitationId: invitation.id, errorName: errorName(error) },
          "Could not notify the invitee of a share",
        );
        if (run.transfer.attempts < MAIL_ATTEMPTS) {
          failure ??= error instanceof Error ? error : new Error("Notifying an invitee failed", { cause: error });
          continue;
        }
      }
      try {
        mailed = await mailInvitee(run, invitation);
      } catch (error) {
        logger.warn(
          { transferId: run.transfer.id, invitationId: invitation.id, ...describeMailFailure(error) },
          "Could not send the invitation of a share",
        );
        if (run.transfer.attempts < MAIL_ATTEMPTS) {
          failure ??= error instanceof Error ? error : new Error("Sending an invitation failed", { cause: error });
          continue;
        }
      }
      if (!notified && !mailed) {
        logger.warn(
          { transferId: run.transfer.id, invitationId: invitation.id },
          "The invitation of a share stays unsent: neither a notification nor a mail went out",
        );
        continue;
      }
      await runInTenant(run.transfer.spaceTenantId, () =>
        withTransaction(run.pool, async (client) => {
          await run.hold(client);
          await markInvitationSent(client, invitation.id);
        }),
      );
    }
    if (failure) throw failure;
  },
};

async function releaseInvitations({ pool, transfer, hold }: TransferRun): Promise<HeldInvitation[]> {
  const { spaceTenantId, ownerUserId } = transfer;
  return runInTenant(spaceTenantId, () =>
    withTransaction(pool, async (client) => {
      await hold(client);
      if ((await getTenantStatus(client, spaceTenantId)) !== "active") return [];
      await lockSpaceForMembershipChange(client, spaceTenantId);
      // Set also when the owner is already ending the sharing: a return that fails leaves the project shared.
      const writeThrough = await takeCalendarWriteThrough(client, transfer.id);
      if (writeThrough !== null) await setCalendarWriteThrough(client, spaceTenantId, ownerUserId, writeThrough);
      if (await hasUnfinishedTransfer(client, spaceTenantId, { returnInPreparationOnly: true })) return [];
      const { opened, held } = await releaseHeldInvitations(client, spaceTenantId);
      logger.info({ transferId: transfer.id, opened, held: held.length }, "Releasing the invitations of a share");
      return held;
    }),
  );
}

const currentTerm = (invitation: HeldInvitation) => (client: PoolClient) =>
  lockPendingTerm(client, invitation.id, invitation.term);

/** Only an address with an account is notified and mailed. */
async function notifyInvitee({ pool, transfer }: TransferRun, invitation: HeldInvitation): Promise<boolean> {
  const { invitee } = invitation;
  if (!invitee) return false;
  await writeSpaceInvitationNotification(
    pool,
    {
      invitationId: invitation.id,
      spaceId: transfer.spaceTenantId,
      inviteeUserId: invitee.userId,
      inviterName: invitation.inviterName,
      role: invitation.role,
      transitionInstance: invitation.term,
    },
    currentTerm(invitation),
  );
  return true;
}

async function mailInvitee({ pool, transfer }: TransferRun, invitation: HeldInvitation): Promise<boolean> {
  const { invitee } = invitation;
  if (!invitee || !delivery || !(await withTransaction(pool, currentTerm(invitation)))) return false;
  await sendInvitationMail(pool, delivery.mailer, {
    invitationId: invitation.id,
    spaceId: transfer.spaceTenantId,
    to: invitation.email,
    locale: invitee.locale,
    inviterName: invitation.inviterName,
    url: buildSpaceInvitationsUrl(delivery.appBaseUrl),
  });
  return true;
}

/** Tells the members the return removed that the project is no longer shared with them. */
export const tellRemovedMembers: TransferStep = {
  name: "tellRemovedMembers",
  async run({ pool, transfer }) {
    if (transfer.removedMemberIds.length === 0) return;
    const projectName = await runInTenant(transfer.personalTenantId, () =>
      readProjectName(pool, transfer.projectItemId),
    );
    const userIds: string[] = [];
    for (const userId of transfer.removedMemberIds) {
      if ((await getUserTenantBinding(pool, userId))?.status === "active") userIds.push(userId);
    }
    await notifySharingEnded(pool, {
      spaceId: transfer.spaceTenantId,
      projectName,
      userIds,
      transitionInstance: transfer.id,
    });
  },
};

/** The name of the project that came back, also from the trash; the empty string when it has none or is gone. */
async function readProjectName(pool: Pool, projectId: string): Promise<string> {
  return withTransaction(pool, async (client) => {
    const projects = await databasesStore.getDatabaseByModuleId(client, PROJECTS_MODULE_ID);
    const project = projects ? await itemsStore.getItemById(client, projects.id, projectId) : null;
    const name = project?.properties.name;
    return typeof name === "string" ? name : "";
  });
}
