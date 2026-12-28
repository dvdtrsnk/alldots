import type { IncomingMessage, ServerResponse } from "node:http";
import { ChokePointError, toManifestLocale, describeModuleToolFailure } from "@alldots/data";
import type { Pool } from "pg";
import { toErrorResponseBody, toPublicErrorBody } from "./adapter/errorContract.js";
import { sendJson } from "./adapter/http.js";
import { openRequestScope } from "./adapter/requestScope.js";
import { runFromEndedSpace } from "./adapter/movedPages.js";
import { logger } from "./logger.js";
import { readSchemaBody, type ModuleRegistryOfSchema } from "./schemaBody.js";

/**
 * The localized, system-wide projection of every database, property, option, view type and module
 * agent tool, sharing `catalogResolution.ts` with `generatePermissionManifest` so both resolve
 * labels identically.
 *
 * Locale comes only from the caller's `users.locale`; there is deliberately no parameter to
 * override it. Databases of a disabled app module, and the relation properties into them, are left out.
 */
export function createSchemaRequestListener(pool: Pool, moduleRegistry: ModuleRegistryOfSchema) {
  async function handleRequest(req: IncomingMessage, res: ServerResponse, spaceId: string | undefined): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");

    try {
      if (url.pathname !== "/api/schema") {
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      const answer = async (identity: Awaited<ReturnType<typeof openRequestScope>>["identity"]) => {
        if (req.method !== "GET") {
          // RFC 7231 §6.5.5: a 405 response must include an Allow header.
          res.setHeader("Allow", "GET");
          sendJson(res, 405, { error: "Method not allowed" });
          return;
        }

        const locale = toManifestLocale(identity.user.locale);
        sendJson(res, 200, await readSchemaBody(pool, moduleRegistry, locale));
      };
      let scope: Awaited<ReturnType<typeof openRequestScope>>;
      try {
        scope = await openRequestScope(pool, req, spaceId, "read");
      } catch (error) {
        await runFromEndedSpace(pool, { req, res, spaceId }, error, (session) => answer(session));
        return;
      }
      await scope.run(() => answer(scope.identity));
    } catch (err) {
      if (err instanceof ChokePointError) {
        // A refusal in a space has the body every other route of the space form answers.
        sendJson(res, err.status, spaceId === undefined ? toPublicErrorBody(err) : toErrorResponseBody(err));
        return;
      }
      logger.error(
        { ...describeModuleToolFailure(err), method: req.method, path: url.pathname },
        "Unexpected error handling request",
      );
      sendJson(res, 500, { error: "Internal server error" });
    }
  }

  /**
   * `http.createServer` discards the listener's return value, so an async rejection would exit the
   * process over one bad request.
   */
  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse, spaceId?: string): void {
    handleRequest(req, res, spaceId).catch((err: unknown) => {
      logger.error(describeModuleToolFailure(err), "Unhandled error in the schema request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: "Internal server error" });
    });
  };
}
