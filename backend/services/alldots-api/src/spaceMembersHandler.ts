import type { Pool } from "pg";
import {
  acceptSpaceInvitation,
  changeSpaceMemberRole,
  declineSpaceInvitation,
  inviteToSpace,
  leaveSpace,
  listMembersOfSpace,
  listPendingSpaceInvitations,
  listSpaceInvitationOffers,
  parseSpaceUpdate,
  RateLimitedError,
  readSpaceSummary,
  removeSpaceMember,
  revokeSpaceInvitation,
  transferSpaceOwnership,
  updateSpace,
  type SpaceInvitationMailer,
} from "@alldots/data";
import {
  assertUuid,
  requireJsonObjectBody,
  requireStringField,
  requireUuidParam,
} from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import type { ClientIpThrottle } from "./clientIpThrottle.js";

/** `{ email, role }`, `{ role }`, `{ userId }` or a few profile fields. */
const SPACE_MEMBERS_MAX_BODY_BYTES = 16 * 1024;

const OK = { status: 200, body: { ok: true } } as const;

export interface SpaceMembersRouteOptions {
  appBaseUrl: string;
  /** Absent when SMTP is not configured: invitations are recorded and no mail is sent. */
  spaceInvitationMailer?: SpaceInvitationMailer;
}

/**
 * Every route is `crossTenant`: the handler runs in system scope for any signed-in caller, takes the user from the
 * session only, and the data layer re-reads that user's membership under the space's locks before it acts. Ids in the
 * path are lower-cased, which the canonical form of the UUIDs the database returns requires.
 */
export function createSpaceMembersRoutes(
  pool: Pool,
  options: SpaceMembersRouteOptions,
  throttle: ClientIpThrottle,
): RouteDefinition[] {
  const idParam = (params: Record<string, string>, name: string): string =>
    requireUuidParam(params, name).toLowerCase();
  return [
    {
      method: "PATCH",
      path: "/api/spaces/:spaceId",
      crossTenant: true,
      maxBodyBytes: SPACE_MEMBERS_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const spaceId = idParam(ctx.params, "spaceId");
        const update = parseSpaceUpdate(requireJsonObjectBody(ctx.body));
        await updateSpace(pool, { spaceId, actorUserId: ctx.identity.user.id, update });
        return { status: 200, body: { space: await readSpaceSummary(pool, spaceId, "owner") } };
      },
    },
    {
      method: "POST",
      path: "/api/spaces/:spaceId/invitations",
      crossTenant: true,
      maxBodyBytes: SPACE_MEMBERS_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const acquisition = throttle.tryAcquire("spaceInvite", ctx.identity.user.id);
        if (!acquisition.granted) throw new RateLimitedError(acquisition.retryAfterSeconds);
        const body = requireJsonObjectBody(ctx.body);
        await inviteToSpace(pool, {
          spaceId: idParam(ctx.params, "spaceId"),
          inviterUserId: ctx.identity.user.id,
          email: body.email,
          role: body.role,
          appBaseUrl: options.appBaseUrl,
          mailer: options.spaceInvitationMailer ?? null,
        });
        return { status: 202, body: { ok: true } };
      },
    },
    {
      method: "GET",
      path: "/api/spaces/:spaceId/invitations",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: {
          invitations: await listPendingSpaceInvitations(pool, idParam(ctx.params, "spaceId"), ctx.identity.user.id),
        },
      }),
    },
    {
      method: "POST",
      path: "/api/spaces/:spaceId/invitations/:invitationId/revoke",
      crossTenant: true,
      handler: async (ctx) => {
        await revokeSpaceInvitation(pool, {
          spaceId: idParam(ctx.params, "spaceId"),
          actorUserId: ctx.identity.user.id,
          invitationId: idParam(ctx.params, "invitationId"),
        });
        return OK;
      },
    },
    {
      method: "GET",
      path: "/api/spaces/:spaceId/members",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { members: await listMembersOfSpace(pool, idParam(ctx.params, "spaceId"), ctx.identity.user.id) },
      }),
    },
    {
      method: "PATCH",
      path: "/api/spaces/:spaceId/members/:userId",
      crossTenant: true,
      maxBodyBytes: SPACE_MEMBERS_MAX_BODY_BYTES,
      handler: async (ctx) => {
        await changeSpaceMemberRole(pool, {
          spaceId: idParam(ctx.params, "spaceId"),
          actorUserId: ctx.identity.user.id,
          memberUserId: idParam(ctx.params, "userId"),
          role: requireJsonObjectBody(ctx.body).role,
        });
        return OK;
      },
    },
    {
      method: "POST",
      path: "/api/spaces/:spaceId/members/:userId/remove",
      crossTenant: true,
      handler: async (ctx) => {
        await removeSpaceMember(pool, {
          spaceId: idParam(ctx.params, "spaceId"),
          actorUserId: ctx.identity.user.id,
          memberUserId: idParam(ctx.params, "userId"),
        });
        return OK;
      },
    },
    {
      method: "POST",
      path: "/api/spaces/:spaceId/ownership",
      crossTenant: true,
      maxBodyBytes: SPACE_MEMBERS_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const newOwnerUserId = assertUuid(requireStringField(requireJsonObjectBody(ctx.body), "userId"), "userId");
        await transferSpaceOwnership(pool, {
          spaceId: idParam(ctx.params, "spaceId"),
          actorUserId: ctx.identity.user.id,
          newOwnerUserId: newOwnerUserId.toLowerCase(),
        });
        return OK;
      },
    },
    {
      method: "POST",
      path: "/api/spaces/:spaceId/leave",
      crossTenant: true,
      handler: async (ctx) => {
        await leaveSpace(pool, idParam(ctx.params, "spaceId"), ctx.identity.user.id);
        return OK;
      },
    },
    {
      method: "GET",
      path: "/api/space-invitations",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { invitations: await listSpaceInvitationOffers(pool, ctx.identity.user.id) },
      }),
    },
    {
      method: "POST",
      path: "/api/space-invitations/:invitationId/accept",
      crossTenant: true,
      handler: async (ctx) => {
        const invitationId = idParam(ctx.params, "invitationId");
        const accepted = await acceptSpaceInvitation(pool, invitationId, ctx.identity.user.id);
        return { status: 200, body: { ok: true, ...accepted } };
      },
    },
    {
      method: "POST",
      path: "/api/space-invitations/:invitationId/decline",
      crossTenant: true,
      handler: async (ctx) => {
        await declineSpaceInvitation(pool, idParam(ctx.params, "invitationId"), ctx.identity.user.id);
        return OK;
      },
    },
  ];
}
