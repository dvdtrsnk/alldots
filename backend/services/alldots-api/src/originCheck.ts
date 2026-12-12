import type { IncomingMessage } from "node:http";

/**
 * A request with no `Origin` passes: native clients, bearer-token MCP clients, the Graph webhook
 * and `curl` never send one. Otherwise `Origin` must be an `http:`/`https:` URL whose host and port
 * equal the `Host` header; `Origin: null`, unparseable values, other schemes, a missing `Host` and
 * any mismatch are refused.
 *
 * Only `Host` is compared. A client-settable header such as `X-Forwarded-Host` is never read, so a
 * foreign page cannot make its origin match.
 */
export function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;

  const host = req.headers.host;
  if (!host) return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  return parsed.host === host.toLowerCase();
}

/** Where Sign in with Apple posts its answer as a form (`response_mode=form_post`). */
export const APPLE_SIGN_IN_FORM_POST_PATH = "/api/auth/external/callback/apple";
const APPLE_SIGN_IN_ORIGIN = "https://appleid.apple.com";

/**
 * The one exemption from the same-origin check: Apple's form post is a cross-site `POST` from
 * `https://appleid.apple.com` (or, from a browser that sends none, without an `Origin`) to exactly
 * `APPLE_SIGN_IN_FORM_POST_PATH`. That route trusts no cookie and only stores a name on an open state
 * and redirects; any other origin, method or path is still checked.
 */
export function isAppleSignInFormPost(req: IncomingMessage): boolean {
  if (req.method !== "POST") return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== APPLE_SIGN_IN_ORIGIN) return false;
  return new URL(req.url ?? "/", "http://localhost").pathname === APPLE_SIGN_IN_FORM_POST_PATH;
}
