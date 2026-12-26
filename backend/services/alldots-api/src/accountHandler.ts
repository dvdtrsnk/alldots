import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import type { Pool } from "pg";
import {
  ChokePointError,
  confirmEmailChange,
  deleteOwnAccount,
  EmailChangeTokenInvalidError,
  enqueueTenantSearchReindex,
  getDownloadableTenantExport,
  getProfileAccountSummary,
  getSelfPersonId,
  getUserById,
  isSupportedLocale,
  listTenantExports,
  NotFoundError,
  RateLimitedError,
  requestEmailChange,
  requestTenantExport,
  SUPPORTED_LOCALES,
  updateUserLocale,
  ValidationError,
  withTransaction,
  type BlobStorageWriter,
  type EmailChangeMailer,
  getSpaceProject,
} from "@alldots/data";
import { errorName, runAsSystem } from "@alldots/shared";
import { authenticateRequest } from "./authHandler.js";
import { statusForError, toErrorResponseBody } from "./adapter/errorContract.js";
import { NO_STORE, PayloadTooLargeError, readJsonBody, sendJson } from "./adapter/http.js";
import { openRequestScope } from "./adapter/requestScope.js";
import { assertUuid, requireJsonObjectBody, requireStringField } from "./adapter/requestValidation.js";
import { clientIpFromRequest } from "./clientIp.js";
import { createClientIpThrottle, type ClientIpThrottle } from "./clientIpThrottle.js";
import type { RouteDefinition } from "./adapter/routeTable.js";
import type { AppOptions } from "./app.js";
import { logger } from "./logger.js";

/**
 * Every route runs inside the session's tenant scope, the export routes also inside a space for its owner. `options` is
 * the dispatcher's options object; account deletion reads its `trustProxy`.
 */
export function createAccountRoutes(pool: Pool, options: AppOptions): RouteDefinition[] {
  return [
    {
      method: "POST",
      path: "/api/account/exports",
      space: "owner",
      handler: async (ctx) => {
        const requested = await withTransaction(pool, (client) => requestTenantExport(client, ctx.identity.user.id));
        return { status: requested.created ? 202 : 200, body: { export: requested.export } };
      },
    },
    {
      method: "GET",
      path: "/api/account/exports",
      space: "owner",
      handler: async (ctx) => ({
        status: 200,
        body: { exports: await listTenantExports(pool, ctx.identity.user.id) },
      }),
    },
    {
      // The figures of the profile screen in one read. The user is the session's, never a
      // request's.
      method: "GET",
      path: "/api/account/summary",
      handler: async (ctx) => ({
        status: 200,
        body: await getProfileAccountSummary(pool, { userId: ctx.identity.user.id }),
      }),
    },
    {
      // `crossTenant`: the deletion of the spaces the account owns alone runs in each space's scope, which a request
      // inside the personal tenant cannot enter. The account is the session's.
      method: "POST",
      path: "/api/account/delete",
      crossTenant: true,
      handler: async (ctx) => {
        const body = requireJsonObjectBody(ctx.body);
        const password = body.password;
        const account = { userId: ctx.identity.user.id, tenantId: ctx.identity.tenantId };
        // Without a password the calling session's recent re-authentication confirms the deletion.
        if (password === undefined) {
          await deleteOwnAccount(pool, { ...account, sessionId: ctx.identity.session.id });
          return { status: 202, body: { status: "deleting" } };
        }
        if (typeof password !== "string" || password.length === 0) {
          throw new ValidationError("'password' must be a non-empty string", { field: "password" });
        }
        await deleteOwnAccount(pool, {
          ...account,
          password,
          ip: clientIpFromRequest(ctx.req, { trustProxy: options.trustProxy ?? false }),
        });
        return { status: 202, body: { status: "deleting" } };
      },
    },
    {
      // The account is the authenticated one; the body cannot name another.
      method: "PATCH",
      path: "/api/account/profile",
      handler: async (ctx) => {
        const body = requireJsonObjectBody(ctx.body);
        const unexpected = Object.keys(body).find((key) => key !== "locale");
        if (unexpected !== undefined) throw new ValidationError("Unexpected profile field", { field: unexpected });
        const locale = body.locale;
        if (!isSupportedLocale(locale)) {
          throw new ValidationError(`'locale' must be one of: ${SUPPORTED_LOCALES.join(", ")}`, { field: "locale" });
        }
        const userId = ctx.identity.user.id;
        const { user, personId } = await withTransaction(pool, async (client) => {
          const updated = await updateUserLocale(client, userId, locale);
          // Search documents hold option labels in the user's language, so a changed locale queues
          // the tenant's reindex in this transaction.
          if (updated) await enqueueTenantSearchReindex(client);
          const user = updated ?? (await getUserById(client, userId));
          if (!user) throw new NotFoundError("Account not found", { userId });
          return { user, personId: await getSelfPersonId(client) };
        });
        const { passwordHash: _passwordHash, ...publicUser } = user;
        // The user object `GET /api/auth/session` returns.
        return { status: 200, body: { user: { ...publicUser, role: ctx.identity.role, personId } } };
      },
    },
  ];
}

const DOWNLOAD_PATH = /^\/api\/account\/exports\/([^/]+)\/download$/;

/** Wider than the route, so the listener answers a malformed path too. */
export function isAccountExportDownloadPath(pathname: string): boolean {
  return pathname.startsWith("/api/account/exports/") && pathname.endsWith("/download");
}

export interface AccountExportDownloadListenerOptions {
  storage: BlobStorageWriter;
}

/**
 * A bespoke listener because the body is piped, not a JSON envelope. The id is validated first,
 * then the session, and the export is resolved inside the request's tenant, the session's or, in the space form, the
 * space for its owner alone: a foreign, unknown, not-ready or expired id is the same 404.
 */
export function createAccountExportDownloadListener(pool: Pool, options: AccountExportDownloadListenerOptions) {
  async function handleRequest(req: IncomingMessage, res: ServerResponse, spaceId?: string): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const match = DOWNLOAD_PATH.exec(url.pathname);
      if (!match) {
        sendJson(res, 404, { error: { code: "not_found" } });
        return;
      }
      // Group 1 of DOWNLOAD_PATH is not optional.
      const exportId = assertUuid(match[1]!, "id");
      const scope = await openRequestScope(pool, req, spaceId, "owner");

      await scope.run(async () => {
        const download = await getDownloadableTenantExport(pool, exportId);
        if (!download) throw new NotFoundError(`Export ${exportId} not found`);

        const stream = options.storage.readStream(download.storageKey);
        const spaceName = (await getSpaceProject(pool)) ? "alldots-project-export" : "alldots-space-export";
        const name = spaceId === undefined ? "alldots-export" : spaceName;
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": String(download.byteSize),
          "Content-Disposition": `attachment; filename="${name}-${download.completedAt.slice(0, 10)}.zip"`,
          "Cache-Control": NO_STORE,
        });

        // Not awaited: pipeline destroys the read stream when the client aborts, so the file
        // descriptor is released.
        pipeline(stream, res, (err) => {
          if (!err) return;
          if (err.code === "ERR_STREAM_PREMATURE_CLOSE") {
            logger.debug({ exportId }, "Client aborted export download");
            return;
          }
          logger.error({ errorName: err.name, errorCode: err.code, exportId }, "Error streaming export");
          res.destroy();
        });
      });
    } catch (err) {
      if (err instanceof ChokePointError) {
        sendJson(res, statusForError(err), toErrorResponseBody(err));
        return;
      }
      logger.error(
        { errorName: errorName(err), method: req.method, path: url.pathname },
        "Unexpected error handling request",
      );
      sendJson(res, 500, { error: { code: "internal_error" } });
    }
  }

  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse, spaceId?: string): void {
    handleRequest(req, res, spaceId).catch((err: unknown) => {
      logger.error({ errorName: errorName(err) }, "Unhandled error in the request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}

export const EMAIL_CHANGE_REQUEST_PATH = "/api/account/email-change/request";
export const EMAIL_CHANGE_CONFIRM_PATH = "/api/account/email-change/confirm";

const EMAIL_CHANGE_MAX_BODY_BYTES = 64 * 1024;

export interface EmailChangeRequestListenerOptions {
  mailer: EmailChangeMailer;
  appBaseUrl: string;
  /** Read the client address from the last `X-Forwarded-For` hop. */
  trustProxy: boolean;
  /** Defaults to one fresh limiter per listener. */
  clientIpThrottle?: ClientIpThrottle;
}

/**
 * A bespoke listener because the confirmation is public: the mailed token is its credential.
 *
 * - `POST /api/account/email-change/request` authenticates first, then counts the request for the user under
 *   `emailChangeRequest` (429 `rate_limited` over the limit) before the body is read. Body `{ newEmail }` with
 *   `currentPassword`, or without it for a session recently re-authenticated. Answers `{ ok: true }` whether or not
 *   another account uses the address.
 * - `POST /api/account/email-change/confirm` counts the client address under `emailChangeConfirm` before the body is
 *   read. Body `{ token }`; answers `{ ok: true }`. Only a refused token stays counted, as for a password reset.
 *
 * Errors answer `{ error: { code } }` as the other account routes do.
 */
export function createEmailChangeRequestListener(pool: Pool, options: EmailChangeRequestListenerOptions) {
  const clientIpThrottle = options.clientIpThrottle ?? createClientIpThrottle();

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "POST" && url.pathname === EMAIL_CHANGE_REQUEST_PATH) {
        const identity = await authenticateRequest(pool, req);
        const acquisition = clientIpThrottle.tryAcquire("emailChangeRequest", identity.user.id);
        if (!acquisition.granted) throw new RateLimitedError(acquisition.retryAfterSeconds);
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: EMAIL_CHANGE_MAX_BODY_BYTES }));
        const newEmail = requireStringField(body, "newEmail");
        const request = { userId: identity.user.id, newEmail, appBaseUrl: options.appBaseUrl };
        if (body.currentPassword === undefined) {
          await requestEmailChange(pool, options.mailer, { ...request, sessionId: identity.session.id });
        } else {
          await requestEmailChange(pool, options.mailer, {
            ...request,
            currentPassword: requireStringField(body, "currentPassword"),
            ip: clientIpFromRequest(req, { trustProxy: options.trustProxy }),
          });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === EMAIL_CHANGE_CONFIRM_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy });
        const acquisition = clientIpThrottle.tryAcquire("emailChangeConfirm", ip);
        if (!acquisition.granted) throw new RateLimitedError(acquisition.retryAfterSeconds);
        const { reservation } = acquisition;
        try {
          const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: EMAIL_CHANGE_MAX_BODY_BYTES }));
          await confirmEmailChange(pool, options.mailer, { token: requireStringField(body, "token") });
        } catch (err) {
          if (!(err instanceof EmailChangeTokenInvalidError)) reservation.release();
          throw err;
        }
        reservation.release();
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { error: { code: "not_found" } });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: { code: "payload_too_large" } });
        return;
      }
      if (err instanceof ChokePointError) {
        const headers = err instanceof RateLimitedError ? { "Retry-After": String(err.retryAfterSeconds) } : undefined;
        sendJson(res, statusForError(err), toErrorResponseBody(err), headers);
        return;
      }
      // The error's name only: its message can carry user content, such as an address or a token.
      logger.error(
        { errorName: errorName(err), method: req.method, path: url.pathname },
        "Unexpected error handling request",
      );
      sendJson(res, 500, { error: { code: "internal_error" } });
    }
  }

  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse): void {
    // Both routes read and write global identity tables only (users, sessions, tokens), as system work like `/api/auth`.
    runAsSystem("account-email-change", () => handleRequest(req, res)).catch((err: unknown) => {
      logger.error({ errorName: errorName(err) }, "Unhandled error in the email change request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error" } });
    });
  };
}
