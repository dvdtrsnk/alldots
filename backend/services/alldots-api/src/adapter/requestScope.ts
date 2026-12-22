import type { IncomingMessage } from "node:http";
import type { Pool } from "pg";
import { runAsSystem, runInSpace, runInTenant } from "@alldots/shared";
import {
  NotFoundError,
  resolveMcpRunCredential,
  resolveSpaceIdentity,
  UnauthorizedError,
  type AuthenticatedIdentity,
} from "@alldots/data";
import { authenticateRequest } from "../authHandler.js";
import { extractBearerToken } from "./http.js";

/**
 * The session of a request in the space form. A run credential presented as the bearer token is no session and
 * answers the unknown-space 404, as everything else a space-scoped path does not serve.
 */
export async function authenticateSpaceSession(pool: Pool, req: IncomingMessage): Promise<AuthenticatedIdentity> {
  try {
    return await authenticateRequest(pool, req);
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
    const token = extractBearerToken(req);
    if (
      token !== null &&
      (await runAsSystem("mcp-run-credential-lookup", () => resolveMcpRunCredential(pool, token)))
    ) {
      throw new NotFoundError("Not found");
    }
    throw error;
  }
}

/** The caller of a request and the tenant its work runs in. */
export interface RequestScope {
  identity: AuthenticatedIdentity;
  run: <T>(work: () => Promise<T>) => Promise<T>;
}

/**
 * Where a listener that reads or streams its own body enters the request's tenant. The personal form (`spaceId`
 * undefined) runs in the session's tenant with the session user as the acting user. The space form reads the session
 * user's membership of the space with `resolveSpaceIdentity` for the listener's `access` (`read`, `write` or `owner`),
 * which refuses before the caller reads a byte of the body, and runs in that space with the member in scope.
 */
export async function openRequestScope(
  pool: Pool,
  req: IncomingMessage,
  spaceId: string | undefined,
  access: "read" | "write" | "owner",
): Promise<RequestScope> {
  if (spaceId === undefined) {
    const identity = await authenticateRequest(pool, req);
    return { identity, run: (work) => runInTenant(identity.tenantId, work, identity.user.id) };
  }
  const session = await authenticateSpaceSession(pool, req);
  const { identity, member } = await resolveSpaceIdentity(pool, session, spaceId, access);
  return { identity, run: (work) => runInSpace(identity.tenantId, member, work) };
}
