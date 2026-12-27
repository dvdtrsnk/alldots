import type { Pool } from "pg";
import {
  parseNewProjectShare,
  RateLimitedError,
  readProjectSharing,
  readSharingPreview,
  requestProjectShare,
  requestProjectShareEnd,
  ValidationError,
  type NewProjectShare,
  type ProjectSharing,
} from "@alldots/data";
import { requireJsonObjectBody, requireUuidParam } from "./adapter/requestValidation.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import type { ClientIpThrottle, ThrottledAction, ThrottleReservation } from "./clientIpThrottle.js";

/** Twenty addresses and roles, or one flag. */
const SHARING_MAX_BODY_BYTES = 16 * 1024;

/**
 * Every route is `crossTenant`: the handler runs in system scope, takes the user from the session only, and the data
 * layer finds the project among that user's tenants.
 */
export function createProjectSharingRoutes(pool: Pool, throttle: ClientIpThrottle): RouteDefinition[] {
  const projectId = (params: Record<string, string>): string => requireUuidParam(params, "id").toLowerCase();
  const answer = (status: number, sharing: ProjectSharing) => ({ status, body: { sharing } });
  return [
    {
      method: "GET",
      path: "/api/projects/:id/sharing",
      crossTenant: true,
      handler: async (ctx) => answer(200, await readProjectSharing(pool, ctx.identity.user.id, projectId(ctx.params))),
    },
    {
      method: "GET",
      path: "/api/projects/:id/sharing/preview",
      crossTenant: true,
      handler: async (ctx) => ({
        status: 200,
        body: { preview: await readSharingPreview(pool, ctx.identity.user.id, projectId(ctx.params)) },
      }),
    },
    {
      method: "POST",
      path: "/api/projects/:id/sharing",
      crossTenant: true,
      maxBodyBytes: SHARING_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const userId = ctx.identity.user.id;
        const acquired: ThrottleReservation[] = [];
        const acquire = (action: ThrottledAction): void => {
          const acquisition = throttle.tryAcquire(action, userId);
          if (!acquisition.granted) throw new RateLimitedError(acquisition.retryAfterSeconds);
          acquired.push(acquisition.reservation);
        };
        const newShare = (): NewProjectShare => {
          const share = parseNewProjectShare(requireJsonObjectBody(ctx.body));
          acquire("projectShare");
          for (let i = 0; i < share.invitations.length; i += 1) acquire("projectShareInvite");
          return share;
        };
        try {
          const request = { userId, projectId: projectId(ctx.params), newShare };
          const onStarted = (): void => void acquired.splice(0);
          return answer(202, await requestProjectShare(pool, { ...request, onStarted }));
        } catch (error) {
          // A refused share writes nothing and counts for nothing.
          for (const reservation of acquired) reservation.release();
          throw error;
        }
      },
    },
    {
      method: "POST",
      path: "/api/projects/:id/sharing/end",
      crossTenant: true,
      maxBodyBytes: SHARING_MAX_BODY_BYTES,
      handler: async (ctx) => {
        const { trash } = requireJsonObjectBody(ctx.body);
        if (typeof trash !== "boolean") throw new ValidationError("'trash' must be a boolean", { field: "trash" });
        const userId = ctx.identity.user.id;
        return answer(202, await requestProjectShareEnd(pool, { userId, projectId: projectId(ctx.params), trash }));
      },
    },
  ];
}
