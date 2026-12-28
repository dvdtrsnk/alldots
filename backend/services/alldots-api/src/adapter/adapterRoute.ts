import type { CaptureAttachmentResponse, ConfirmationResult, KeptItem, ProposalWarning } from "@alldots/data";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DatabaseError, type Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import {
  ChokePointError,
  describeModuleToolFailure,
  ForbiddenError,
  isEndedProjectSpace,
  NotFoundError,
  RateLimitedError,
  resolveSpaceIdentity,
  retryingTransientConflicts,
  type AuthenticatedIdentity,
  type ItemRow,
} from "@alldots/data";
import { authenticateRequest } from "../authHandler.js";
import { loggablePath } from "../calendarFeedHandler.js";
import { authenticateSpaceSession } from "./requestScope.js";
import {
  answerElsewhere,
  answerFromEndedSpace,
  enteringRequest,
  answerBeforeRoute,
  type FollowedRequest,
  type RouteAnswer,
} from "./movedItems.js";
import { settlingPointers } from "./movedPointers.js";
import { databaseErrorResponse, toErrorResponseBody, statusForError } from "./errorContract.js";
import { conflictAsShown, toShownItemEnvelope } from "./shownItems.js";
import { logger } from "../logger.js";
import { PayloadTooLargeError, readJsonBody, sendJson } from "./http.js";

export { PayloadTooLargeError };

/**
 * The one place a mounted route's request is authenticated, its JSON body parsed, and its result or
 * error turned into a response, with no per-route opt-out.
 *
 * No URL versioning: contract changes are additive only
 * (docs/architecture/edges-io-and-errors.md#rest-contract).
 *
 * `requireAuthenticatedIdentity` and `sendErrorResponse` stay module-private so no handler can
 * bypass the auth gate or error mapping.
 */

/** The body cap of a route that states none. */
const DEFAULT_MAX_BODY_BYTES = 1 * 1024 * 1024;

/** Session cookie or `Authorization: Bearer`, before the handler runs. */
async function requireAuthenticatedIdentity(
  pool: Pool,
  req: IncomingMessage,
  spaceId: string | undefined,
): Promise<AuthenticatedIdentity> {
  return spaceId === undefined ? authenticateRequest(pool, req) : authenticateSpaceSession(pool, req);
}

/**
 * A `RateLimitedError` also gets a `Retry-After` header in whole seconds, as the bespoke auth
 * listeners answer their own 429.
 */
function sendErrorResponse(res: ServerResponse, err: ChokePointError): void {
  const headers = err instanceof RateLimitedError ? { "Retry-After": String(err.retryAfterSeconds) } : undefined;
  sendJson(res, statusForError(err), toErrorResponseBody(err), headers);
}

export interface AdapterRequestContext {
  req: IncomingMessage;
  identity: AuthenticatedIdentity;
  /** `{}` for a route with none. */
  params: Record<string, string>;
  body: unknown;
}

/**
 * Either an item to serialize into the item envelope, or a raw JSON `body` sent as-is. An item
 * result may carry `results`, `warnings`, `keptItems` and `attachments`, each added to the envelope
 * as a top-level field when present.
 */
export type AdapterHandlerResult =
  | {
      status: number;
      item: ItemRow;
      results?: ConfirmationResult[];
      warnings?: ProposalWarning[];
      keptItems?: KeptItem[];
      attachments?: CaptureAttachmentResponse[];
    }
  | { status: number; body: unknown; headers?: Record<string, string> };

export type AdapterHandler = (ctx: AdapterRequestContext) => Promise<AdapterHandlerResult>;

export interface AdapterRequestListenerOptions {
  extractParams?: (req: IncomingMessage) => Record<string, string>;
  /**
   * A caller whose role is not `admin` is refused with 403 `admin_required` before the body is
   * read, and the handler runs in system scope instead of the caller's tenant.
   */
  admin?: boolean;
  /**
   * The handler runs in system scope for a caller of any role, and enters the tenants it reads itself. The caller is
   * authenticated, and the handler takes the user from the session only.
   */
  crossTenant?: boolean;
  /** The largest body read before the handler runs; a larger one is 413 `payload_too_large`. */
  maxBodyBytes?: number;
  /**
   * The route is served in a space to a member who may read (`read`) or write (`write`), or to its owner alone
   * (`owner`). Only a request that names a space is affected.
   */
  space?: "read" | "write" | "owner";
  /** `<METHOD> <path template>`, by which a request whose item moved is followed. */
  route?: string;
}

/**
 * Node's own error for a request whose client hung up before the request was read (`ECONNRESET`, "aborted"), once the
 * request is destroyed: nothing is wrong on the server and no answer can reach the client.
 */
function isClientAbort(req: IncomingMessage, err: unknown): boolean {
  return (
    req.destroyed && err instanceof Error && err.message === "aborted" && "code" in err && err.code === "ECONNRESET"
  );
}

/**
 * The handler runs inside `retryingTransientConflicts`: a READ COMMITTED transaction it opens that fails
 * with a serialization failure or deadlock is re-run up to three times. A Postgres error that still
 * reaches here with a classified SQLSTATE gets its status (`databaseErrorResponse`). Anything else
 * other than a `ChokePointError`/`PayloadTooLargeError` is logged and answered with a generic 500,
 * never leaking details.
 */
export function createAdapterRequestListener(
  pool: Pool,
  handler: AdapterHandler,
  options: AdapterRequestListenerOptions = {},
): (req: IncomingMessage, res: ServerResponse, spaceId?: string) => Promise<void> {
  async function handleRequest(req: IncomingMessage, res: ServerResponse, spaceId?: string): Promise<void> {
    try {
      const sessionIdentity = await requireAuthenticatedIdentity(pool, req, spaceId);
      if (options.admin && sessionIdentity.role !== "admin") {
        throw new ForbiddenError("Admin role required", undefined, "admin_required");
      }
      const readRequest = async (): Promise<{ body: unknown; params: Record<string, string> }> => ({
        body: await readJsonBody(req, { maxBytes: options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES }),
        params: options.extractParams?.(req) ?? {},
      });
      const execute = (
        space: Awaited<ReturnType<typeof resolveSpaceIdentity>> | undefined,
        params: Record<string, string>,
        body: unknown,
      ): Promise<RouteAnswer> => {
        const identity = space?.identity ?? sessionIdentity;
        const run = async (): Promise<RouteAnswer> => {
          let handled: AdapterHandlerResult;
          try {
            handled = await retryingTransientConflicts(() => handler({ req, identity, params, body }));
          } catch (error) {
            throw await conflictAsShown(pool, error);
          }
          // The full item envelope, never an empty 204; built here because the projection and the blob lookup need
          // the tenant scope.
          return "item" in handled
            ? {
                status: handled.status,
                body: {
                  ...(await toShownItemEnvelope(pool, handled.item)),
                  ...(handled.results === undefined ? {} : { results: handled.results }),
                  ...(handled.warnings === undefined ? {} : { warnings: handled.warnings }),
                  ...(handled.keptItems === undefined ? {} : { keptItems: handled.keptItems }),
                  ...(handled.attachments === undefined ? {} : { attachments: handled.attachments }),
                },
              }
            : handled;
        };
        // The tenant comes from the authenticated session, or from the space whose membership was just read. An admin
        // or cross-tenant route runs in system scope and enters a tenant only itself.
        if (options.admin) return runAsSystem("adminRoute", run);
        if (options.crossTenant) return runAsSystem("crossTenantRoute", run);
        return space !== undefined
          ? runInSpace(identity.tenantId, space.member, run)
          : runInTenant(identity.tenantId, run, identity.user.id);
      };
      const followed = (request: { body: unknown; params: Record<string, string> }): FollowedRequest | null =>
        options.route === undefined || options.admin || options.crossTenant
          ? null
          : enteringRequest({
              req,
              res,
              route: options.route,
              session: sessionIdentity,
              access: options.space,
              ...request,
            });

      // The space id is a claim until the membership is read, before the body.
      let spaceAccess;
      try {
        spaceAccess =
          spaceId === undefined ? undefined : await resolveSpaceIdentity(pool, sessionIdentity, spaceId, options.space);
      } catch (error) {
        if (!(error instanceof NotFoundError) || spaceId === undefined) throw error;
        // Only the former owner's request is read: anybody else's is refused whatever its body holds.
        if (!(await isEndedProjectSpace(pool, sessionIdentity.user.id, spaceId))) throw error;
        const request = followed(await readRequest());
        const answer = request && (await answerFromEndedSpace(pool, request, spaceId, execute));
        if (!answer) throw error;
        sendJson(res, answer.status, answer.body);
        return;
      }
      const request = await readRequest();
      const tenantId = spaceAccess?.identity.tenantId ?? sessionIdentity.tenantId;
      const moved = followed(request);
      const settled = moved ? settlingPointers(pool, moved, execute) : execute;
      let result: RouteAnswer;
      try {
        const early = moved && (await answerBeforeRoute(pool, moved, tenantId, execute));
        result = early ?? (await settled(spaceAccess, moved?.params ?? request.params, moved?.body ?? request.body));
      } catch (error) {
        if (!moved) throw error;
        result = await answerElsewhere(pool, moved, tenantId, error, execute);
      }
      sendJson(res, result.status, result.body, result.headers);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: { code: "payload_too_large" } });
        return;
      }
      if (err instanceof ChokePointError) {
        sendErrorResponse(res, err);
        return;
      }
      const path = loggablePath(new URL(req.url ?? "/", "http://localhost").pathname);
      if (err instanceof DatabaseError) {
        const mapped = databaseErrorResponse(err);
        if (mapped !== null) {
          logger.warn(
            { sqlState: err.code, constraint: err.constraint, method: req.method, path },
            "Database error answered by its SQLSTATE",
          );
          sendJson(res, mapped.status, mapped.body, mapped.headers);
          return;
        }
      }
      if (isClientAbort(req, err)) {
        logger.info({ method: req.method, path }, "The client closed the request before it was answered");
        return;
      }
      logger.error(
        { ...describeModuleToolFailure(err), method: req.method, path },
        "Unexpected error handling request",
      );
      sendJson(res, 500, { error: { code: "internal_error" } });
    }
  }

  // The fallback itself can reject, and HTTP listeners may ignore the returned promise.
  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse, spaceId?: string): Promise<void> {
    return handleRequest(req, res, spaceId).catch((err: unknown) => {
      logger.error(describeModuleToolFailure(err), "Unhandled error in the request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}
