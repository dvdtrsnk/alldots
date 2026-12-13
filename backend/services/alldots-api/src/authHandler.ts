import type { IncomingMessage, ServerResponse } from "node:http";
import {
  withTransaction,
  getSelfPersonId,
  setSelfPersonId,
  ChokePointError,
  ValidationError,
  UnauthorizedError,
  NotFoundError,
  normalizeDisplayName,
  PasswordResetTokenError,
  MAX_EMAIL_LENGTH,
  login,
  logout,
  verifySessionToken,
  revokeUserSession,
  revokeOtherUserSessions,
  listActiveSessionsForUser,
  requestPasswordReset,
  resetPassword,
  changePassword,
  getSignInMethods,
  setPassword,
  unlinkExternalIdentity,
  startExternalSignIn,
  completeExternalSignIn,
  exchangeExternalSignInHandoff,
  finishExternalSignIn,
  startAppleNativeSignIn,
  completeAppleNativeSignIn,
  appleNativeFullName,
  recordExternalSignInProviderName,
  createExternalIdentityProviderRegistry,
  EXTERNAL_SIGN_IN_PROVIDERS,
  EXTERNAL_SIGN_IN_PURPOSES,
  EXTERNAL_SIGN_IN_PLATFORMS,
  NATIVE_EXTERNAL_SIGN_IN_PLATFORMS,
  APPLE_NATIVE_SIGN_IN_PLATFORMS,
  SESSION_MAX_LIFETIME_SECONDS,
  SESSION_PLATFORMS,
  SESSION_DELIVERY_CHANNEL_BY_PLATFORM,
  deviceFromUserAgent,
  type LoginDevice,
  type SessionDeviceKind,
  type SessionPlatform,
  type SessionDeliveryChannel,
  type AuthenticatedIdentity,
  type PasswordResetMailer,
  type ExternalIdentityNoticeMailer,
  noopPasswordResetMailer,
  type ExternalIdentityProviderRegistry,
  type ExternalSignInCompletion,
  type ExternalSignInOutcome,
  type ExternalSignInStartOwner,
  type ExternalSignInStateClient,
  describeModuleToolFailure,
} from "@alldots/data";
import { runAsSystem, runInTenant } from "@alldots/shared";
import type { Pool } from "pg";
import { toPublicErrorBody } from "./adapter/errorContract.js";
import { assertUuid, requireJsonObjectBody, requireStringField } from "./adapter/requestValidation.js";
import { NO_STORE, PayloadTooLargeError, readJsonBody, readRawBody, sendJson } from "./adapter/http.js";
import { clientIpFromRequest } from "./clientIp.js";
import {
  createClientIpThrottle,
  type ClientIpThrottle,
  type ThrottledAction,
  type ThrottleReservation,
} from "./clientIpThrottle.js";
import { logger } from "./logger.js";
import { APPLE_SIGN_IN_FORM_POST_PATH } from "./originCheck.js";

export const SESSION_COOKIE_NAME = "alldots_session";

function parseCookieHeader(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex === -1) continue;
    const name = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

/**
 * Prefers `Authorization: Bearer` (native clients), falling back to the web session cookie. Reports
 * the channel so the caller can reject a token presented over one its platform does not use.
 */
function extractToken(req: IncomingMessage): { token: string; channel: SessionDeliveryChannel } | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    return token.length > 0 ? { token, channel: "bearer" } : null;
  }
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const token = parseCookieHeader(cookieHeader)[SESSION_COOKIE_NAME];
  return token ? { token, channel: "cookie" } : null;
}

function sessionCookieHeader(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

const CLEAR_SESSION_COOKIE = `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

/** Binds a Google or Microsoft sign-in to the browser that started it; only the external sign-in routes see it. */
export const EXTERNAL_SIGN_IN_COOKIE_NAME = "alldots_external_sign_in";
const EXTERNAL_SIGN_IN_COOKIE_ATTRIBUTES = "Path=/api/auth/external; HttpOnly; Secure; SameSite=Lax";
/** The lifetime of the stored state. */
const EXTERNAL_SIGN_IN_COOKIE_MAX_AGE_SECONDS = 600;
const CLEAR_EXTERNAL_SIGN_IN_COOKIE = `${EXTERNAL_SIGN_IN_COOKIE_NAME}=; ${EXTERNAL_SIGN_IN_COOKIE_ATTRIBUTES}; Max-Age=0`;

const EXTERNAL_SIGN_IN_START_PATH = "/api/auth/external/start";
const EXTERNAL_SIGN_IN_CALLBACK_PATH = "/api/auth/external/callback";
const EXTERNAL_SIGN_IN_HANDOFF_PATH = "/api/auth/external/handoff";
/** Where an app finishes the link or re-authentication its callback verified. */
const EXTERNAL_SIGN_IN_FINISH_PATH = "/api/auth/external/finish";
/** Where an app completes its own Sign in with Apple sheet. */
const APPLE_NATIVE_SIGN_IN_PATH = "/api/auth/external/apple/native";
/** Far above an Apple identity token (about 1 KiB) and authorization code. */
const MAX_APPLE_IDENTITY_TOKEN_LENGTH = 8 * 1024;
const MAX_APPLE_AUTHORIZATION_CODE_LENGTH = 1024;
const EXTERNAL_SIGN_IN_FLOWS = ["native"] as const;
/** Where the callback sends an iOS or macOS app's system browser sheet back to. */
const APP_SIGN_IN_URL = "alldots://sign-in";
/** Apple's form post: a state, a code or an error, and on a first authorization the `user` JSON. */
const APPLE_FORM_POST_MAX_BYTES = 16 * 1024;
/** A PKCE S256 challenge: 32 bytes of SHA-256, base64url without padding. */
const HANDOFF_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Longer than any code or verifier this API issues or accepts (RFC 7636 caps a verifier at 128 characters). */
const MAX_HANDOFF_FIELD_LENGTH = 128;

interface AppleFormPost {
  state: string;
  answer: { code: string } | { error: string };
  /** `firstName` and `lastName` of the `user` field, joined, when they make a usable display name. */
  name: string | null;
}

function singleFormField(form: URLSearchParams, name: string): string | null {
  const values = form.getAll(name);
  if (values.length > 1) throw new ValidationError(`'${name}' must be sent once`, { field: name });
  const value = values[0];
  if (value === undefined) return null;
  if (value.length === 0) throw new ValidationError(`'${name}' must not be empty`, { field: name });
  return value;
}

function optionalNamePart(name: Record<string, unknown>, part: "firstName" | "lastName"): string | null {
  const value = name[part];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError(`'user.name.${part}' must be a string`, { field: "user" });
  return value.trim() || null;
}

/**
 * The name Apple sends only on a person's first authorization. A name that is no usable display name (too long, a NUL)
 * is dropped rather than failing the sign-in; a `user` that is not the documented shape is a malformed form.
 */
function appleUserName(raw: string | null): string | null {
  if (raw === null) return null;
  let user: unknown;
  try {
    user = JSON.parse(raw);
  } catch {
    throw new ValidationError("'user' is not valid JSON", { field: "user" });
  }
  if (typeof user !== "object" || user === null || Array.isArray(user)) {
    throw new ValidationError("'user' must be a JSON object", { field: "user" });
  }
  const name: unknown = "name" in user ? user.name : undefined;
  if (name === undefined || name === null) return null;
  if (typeof name !== "object" || Array.isArray(name)) {
    throw new ValidationError("'user.name' must be an object", { field: "user" });
  }
  const record: Record<string, unknown> = { ...name };
  const joined = [optionalNamePart(record, "firstName"), optionalNamePart(record, "lastName")]
    .filter((part): part is string => part !== null)
    .join(" ");
  try {
    return normalizeDisplayName(joined === "" ? undefined : joined);
  } catch (err) {
    if (err instanceof ValidationError) return null;
    throw err;
  }
}

function parseAppleFormPost(contentType: string | undefined, body: Buffer): AppleFormPost {
  if (contentType?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    throw new ValidationError("The form post must be application/x-www-form-urlencoded");
  }
  const form = new URLSearchParams(body.toString("utf8"));
  const state = singleFormField(form, "state");
  if (state === null) throw new ValidationError("'state' is required", { field: "state" });
  const code = singleFormField(form, "code");
  const error = singleFormField(form, "error");
  let answer: AppleFormPost["answer"];
  if (code !== null && error === null) answer = { code };
  else if (error !== null && code === null) answer = { error };
  else throw new ValidationError("Exactly one of 'code' and 'error' is required", { field: "code" });
  return { state, answer, name: appleUserName(singleFormField(form, "user")) };
}

function externalSignInCookieHeader(binding: string): string {
  return `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${encodeURIComponent(binding)}; ${EXTERNAL_SIGN_IN_COOKIE_ATTRIBUTES}; Max-Age=${EXTERNAL_SIGN_IN_COOKIE_MAX_AGE_SECONDS}`;
}

function readExternalSignInCookie(req: IncomingMessage): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  return parseCookieHeader(cookieHeader)[EXTERNAL_SIGN_IN_COOKIE_NAME] ?? null;
}

function requireHandoffChallenge(body: Record<string, unknown>): string {
  const value = body.handoffChallenge;
  if (typeof value !== "string" || !HANDOFF_CHALLENGE_PATTERN.test(value)) {
    throw new ValidationError("'handoffChallenge' must be a base64url S256 challenge of 43 characters", {
      field: "handoffChallenge",
    });
  }
  return value;
}

function requireHandoffField(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_HANDOFF_FIELD_LENGTH) {
    throw new ValidationError(`'${field}' must be a string of 1-${MAX_HANDOFF_FIELD_LENGTH} characters`, { field });
  }
  return value;
}

function requireBoundedStringField(body: Record<string, unknown>, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new ValidationError(`'${field}' must be a string of 1-${maxLength} characters`, { field });
  }
  return value;
}

function optionalNamePartField(name: Record<string, unknown>, part: "givenName" | "familyName"): string | null {
  const value = name[part];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw new ValidationError(`'fullName.${part}' must be a string`, { field: "fullName" });
  return value;
}

/** The sheet's `fullName` (`{ givenName, familyName }`, both optional), joined; dropped when no usable display name. */
function nativeFullName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("'fullName' must be an object", { field: "fullName" });
  }
  const name: Record<string, unknown> = { ...value };
  return appleNativeFullName(optionalNamePartField(name, "givenName"), optionalNamePartField(name, "familyName"));
}

function requireKnownField<T extends string>(body: Record<string, unknown>, field: string, allowed: readonly T[]): T {
  const value = allowed.find((candidate) => candidate === body[field]);
  if (value === undefined) {
    throw new ValidationError(`'${field}' must be one of: ${allowed.join(", ")}`, { field });
  }
  return value;
}

/**
 * Throws `UnauthorizedError` for a missing, invalid, expired or revoked token, or one presented
 * over the wrong channel for its platform; callers let it propagate to a generic 401.
 */
export async function authenticateRequest(pool: Pool, req: IncomingMessage): Promise<AuthenticatedIdentity> {
  const presented = extractToken(req);
  if (!presented) throw new UnauthorizedError();
  // Authentication resolves the tenant, so it cannot run inside one.
  const identity = await runAsSystem("authenticate", () =>
    withTransaction(pool, (client) => verifySessionToken(client, presented.token)),
  );
  if (SESSION_DELIVERY_CHANNEL_BY_PLATFORM[identity.session.platform] !== presented.channel) {
    throw new UnauthorizedError();
  }
  return identity;
}

const NATIVE_DEVICE_KINDS: Record<Exclude<SessionPlatform, "web">, readonly SessionDeviceKind[]> = {
  ios: ["iphone", "ipad"],
  macos: ["mac"],
  android: ["androidPhone", "androidTablet"],
};

/** An address Postgres cannot index or store would fail the request after the credential check or the lookup. */
function requireStorableEmail(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ValidationError("'email' must be a non-empty string");
  }
  if (value.length > MAX_EMAIL_LENGTH || value.includes("\u0000")) {
    throw new ValidationError(`'email' must be at most ${MAX_EMAIL_LENGTH} characters without a NUL`, {
      field: "email",
    });
  }
  return value;
}

/** An absent field yields `null`. Postgres refuses a NUL in a text value. */
function optionalDeviceString(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined) return null;
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length === 0 || trimmed.length > maxLength || trimmed.includes("\u0000")) {
    throw new ValidationError(`'${field}' must be a string of 1-${maxLength} characters without a NUL`, { field });
  }
  return trimmed;
}

/**
 * A browser must not be able to claim a device, so a `web` login ignores the body fields and takes
 * name and OS family from its `User-Agent`; a native login's fields are validated.
 */
function parseLoginDevice(
  raw: Record<string, unknown>,
  platform: SessionPlatform,
  userAgent: string | null,
): LoginDevice {
  if (platform === "web") {
    const derived = deviceFromUserAgent(userAgent);
    return {
      deviceId: null,
      deviceName: derived.deviceName,
      deviceKind: "browser",
      osVersion: derived.osVersion,
      appVersion: null,
    };
  }
  let deviceId: string | null = null;
  if (raw.deviceId !== undefined) {
    if (typeof raw.deviceId !== "string") {
      throw new ValidationError("'deviceId' must be a UUID string", { field: "deviceId" });
    }
    deviceId = assertUuid(raw.deviceId, "deviceId");
  }
  let deviceKind: SessionDeviceKind | null = null;
  if (raw.deviceKind !== undefined) {
    const allowed = NATIVE_DEVICE_KINDS[platform];
    const kind = allowed.find((candidate) => candidate === raw.deviceKind);
    if (!kind) {
      throw new ValidationError(`'deviceKind' must be one of: ${allowed.join(", ")}`, { field: "deviceKind" });
    }
    deviceKind = kind;
  }
  return {
    deviceId,
    deviceName: optionalDeviceString(raw.deviceName, "deviceName", 100),
    deviceKind,
    osVersion: optionalDeviceString(raw.osVersion, "osVersion", 50),
    appVersion: optionalDeviceString(raw.appVersion, "appVersion", 50),
  };
}

function isSessionPlatform(value: unknown): value is SessionPlatform {
  return typeof value === "string" && (SESSION_PLATFORMS as readonly string[]).includes(value);
}

const MAX_BODY_BYTES = 64 * 1024;

const REVOKE_SESSION_PATH = /^\/api\/auth\/sessions\/([^/]+)\/revoke$/;
/** Keeps the calling session. */
const REVOKE_OTHER_SESSIONS_PATH = "/api/auth/sessions/revoke-others";
const UNLINK_EXTERNAL_IDENTITY_PATH = /^\/api\/auth\/external\/identities\/([^/]+)\/unlink$/;

export interface AuthRequestListenerOptions {
  passwordResetMailer: PasswordResetMailer;
  /** Origin the emailed password-reset link is built against. */
  appBaseUrl: string;
  /**
   * Read the throttle key from the last `X-Forwarded-For` hop instead of the socket peer. Only safe
   * behind a proxy that appends that hop.
   */
  trustProxy?: boolean;
  /** Defaults to one fresh limiter per listener. */
  clientIpThrottle?: ClientIpThrottle;
  /** Google and Microsoft sign-in; defaults to a registry with no provider available. */
  externalIdentityProviders?: ExternalIdentityProviderRegistry;
  /**
   * Tells the account's address about a linked or unlinked identity; production passes the password reset's mailer.
   * Defaults to `noopPasswordResetMailer`, whose every notice fails and is logged.
   */
  externalIdentityNoticeMailer?: ExternalIdentityNoticeMailer;
}

/**
 * No shared-secret gate: `login` and the password-reset routes are necessarily public, and the
 * session routes authenticate a real session. Password change also re-verifies the current
 * password.
 *
 * A `web` login gets its token only via the `httpOnly` cookie, never in the JSON body, so page
 * JavaScript cannot read it; `ios`/`macos` logins get it in the body for Keychain storage and no
 * cookie. `authenticateRequest` rejects a token presented over the other channel.
 */
export function createAuthRequestListener(pool: Pool, options: AuthRequestListenerOptions) {
  const clientIpThrottle = options.clientIpThrottle ?? createClientIpThrottle();
  const externalIdentityProviders =
    options.externalIdentityProviders ?? createExternalIdentityProviderRegistry({ clients: {} });
  const externalIdentityNoticeMailer = options.externalIdentityNoticeMailer ?? noopPasswordResetMailer;
  const externalSignInRedirectUri = new URL(EXTERNAL_SIGN_IN_CALLBACK_PATH, options.appBaseUrl).toString();
  const appleSignInRedirectUri = new URL(APPLE_SIGN_IN_FORM_POST_PATH, options.appBaseUrl).toString();

  /**
   * Every browser's callback ends here: the binding cookie is cleared and the browser goes back to the web app with
   * the result.
   * `no-referrer` keeps the code and state of this request's URL out of the app's `Referer`.
   */
  function redirectExternalSignInResult(res: ServerResponse, outcome: ExternalSignInOutcome): void {
    const location = new URL("/", options.appBaseUrl);
    location.searchParams.set("page", "external-sign-in");
    location.searchParams.set("result", outcome.result);
    const cookies = [CLEAR_EXTERNAL_SIGN_IN_COOKIE];
    // The same cookie `POST /api/auth/login` sets for a web session.
    if (outcome.result === "signedIn" || outcome.result === "invitationAccepted") {
      cookies.push(sessionCookieHeader(outcome.token, SESSION_MAX_LIFETIME_SECONDS));
    }
    res.writeHead(303, {
      Location: location.toString(),
      "Set-Cookie": cookies,
      "Referrer-Policy": "no-referrer",
      "Cache-Control": NO_STORE,
    });
    res.end();
  }

  /**
   * An app's callback sets and clears no cookie: the app gets `handoff=<code>` for a sign-in, `completion=<code>` for a
   * link or a re-authentication, or `error=<code>` with the web callback's codes.
   */
  function redirectExternalSignInToApp(res: ServerResponse, outcome: ExternalSignInOutcome): void {
    const location = new URL(APP_SIGN_IN_URL);
    switch (outcome.result) {
      case "handoff":
        location.searchParams.set("handoff", outcome.code);
        break;
      case "completionPending":
        location.searchParams.set("completion", outcome.code);
        break;
      case "linked":
      case "reauthenticated":
      case "signedIn":
      case "invitationAccepted":
        throw new Error(`An app's callback never answers ${outcome.result}`);
      default:
        location.searchParams.set("error", outcome.result);
    }
    res.writeHead(302, { Location: location.toString(), "Referrer-Policy": "no-referrer", "Cache-Control": NO_STORE });
    res.end();
  }

  /**
   * Answers 429 and returns `null` when over the limit; callers return before reading the body.
   * Check and count are one synchronous step, so concurrent requests cannot all pass before any is
   * counted. Release the reservation for an outcome that must not count.
   */
  function acquireOrRefuse(res: ServerResponse, action: ThrottledAction, ip: string): ThrottleReservation | null {
    const acquisition = clientIpThrottle.tryAcquire(action, ip);
    if (acquisition.granted) return acquisition.reservation;
    sendJson(
      res,
      429,
      { error: "Too many attempts; try again later", code: "rate_limited" },
      { "Retry-After": String(acquisition.retryAfterSeconds) },
    );
    return null;
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");

    try {
      if (req.method === "POST" && url.pathname === "/api/auth/login") {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        const reservation = acquireOrRefuse(res, "login", ip);
        if (!reservation) return;
        let body: { email: string; password: string; platform: SessionPlatform };
        let result: Awaited<ReturnType<typeof login>>;
        try {
          const raw = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
          const email = requireStorableEmail(raw.email);
          if (typeof raw.password !== "string" || raw.password.length === 0) {
            throw new ValidationError("'password' must be a non-empty string");
          }
          if (!isSessionPlatform(raw.platform)) {
            throw new ValidationError(`'platform' must be one of: ${SESSION_PLATFORMS.join(", ")}`);
          }
          body = { email, password: raw.password, platform: raw.platform };

          const userAgentHeader = req.headers["user-agent"];
          const userAgent = typeof userAgentHeader === "string" ? userAgentHeader : null;
          const device = parseLoginDevice(raw, body.platform, userAgent);
          result = await login(pool, {
            email: body.email,
            password: body.password,
            platform: body.platform,
            // The failure streak is scoped per (email, ip), with deliberately no per-email
            // aggregate lock: that would let an attacker from any address lock the owner out
            // everywhere. Argon2id keeps distributed guessing expensive.
            ip,
            userAgent,
            device,
          });
        } catch (err) {
          // Only a failed credential check counts; infrastructure errors and validation do not.
          if (!(err instanceof UnauthorizedError)) reservation.release();
          throw err;
        }
        reservation.release();

        // GET /api/auth/session also resolves the tenant-side person link.
        const user = { ...result.user, role: result.role };
        // A browser must never see its token in a readable body; native clients use it as
        // `Authorization: Bearer` and get no cookie.
        if (body.platform === "web") {
          sendJson(
            res,
            200,
            { user },
            { "Set-Cookie": sessionCookieHeader(result.token, SESSION_MAX_LIFETIME_SECONDS) },
          );
        } else {
          sendJson(res, 200, { token: result.token, user });
        }
        return;
      }

      // A `signIn` and an `acceptInvitation` start without a session; a `link` and a `reauthenticate` need one, checked
      // after the purpose and before the rest of the body is validated.
      if (req.method === "POST" && url.pathname === EXTERNAL_SIGN_IN_START_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        if (!acquireOrRefuse(res, "externalSignInStart", ip)) return;
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        // An acceptance is also counted against the budget `POST /api/invitations/accept` uses.
        let invitationReservation: ThrottleReservation | null = null;
        if (body.purpose === "acceptInvitation") {
          invitationReservation = acquireOrRefuse(res, "invitationAccept", ip);
          if (!invitationReservation) return;
        }
        let started: { body: unknown; headers?: Record<string, string> };
        try {
          let owner: ExternalSignInStartOwner;
          let sessionPlatform: SessionPlatform | null = null;
          const purpose = requireKnownField(body, "purpose", EXTERNAL_SIGN_IN_PURPOSES);
          if (purpose === "signIn") {
            owner = { purpose: "signIn" };
          } else if (purpose === "acceptInvitation") {
            owner = {
              purpose: "acceptInvitation",
              displayName: normalizeDisplayName(body.displayName),
              invitationToken: requireStringField(body, "invitationToken"),
            };
          } else {
            const identity = await authenticateRequest(pool, req);
            owner = {
              purpose,
              userId: identity.user.id,
              sessionId: identity.session.id,
            };
            sessionPlatform = identity.session.platform;
          }
          const platform = requireKnownField(body, "platform", EXTERNAL_SIGN_IN_PLATFORMS);
          // A browser's link or re-authentication is bound by a cookie only a browser session carries; an app's uses
          // its own Bearer session.
          if (sessionPlatform !== null && sessionPlatform !== platform) throw new UnauthorizedError();
          let client: ExternalSignInStateClient;
          if (platform === "web") {
            if (body.handoffChallenge !== undefined) {
              throw new ValidationError("'handoffChallenge' is only sent by an app", { field: "handoffChallenge" });
            }
            client = { platform };
          } else {
            client = { platform, handoffChallenge: requireHandoffChallenge(body) };
          }
          const provider = requireKnownField(body, "provider", EXTERNAL_SIGN_IN_PROVIDERS);
          if (body.flow === undefined) {
            const redirect = await startExternalSignIn(pool, externalIdentityProviders, {
              ...owner,
              ...client,
              provider,
              redirectUri: externalSignInRedirectUri,
              formPostRedirectUri: appleSignInRedirectUri,
            });
            started = {
              body: { authorizeUrl: redirect.authorizeUrl },
              headers:
                redirect.browserBinding === null
                  ? undefined
                  : { "Set-Cookie": externalSignInCookieHeader(redirect.browserBinding) },
            };
          } else {
            // An app's own Sign in with Apple sheet: the app gets the state and the nonce to give the sheet.
            requireKnownField(body, "flow", EXTERNAL_SIGN_IN_FLOWS);
            if (provider !== "apple") {
              throw new ValidationError("Only Sign in with Apple has a native flow", { field: "provider" });
            }
            // Only iOS and macOS have Apple's sheet; Android signs in with Apple through the redirect.
            const sheetPlatform = APPLE_NATIVE_SIGN_IN_PLATFORMS.find((candidate) => candidate === client.platform);
            if (sheetPlatform === undefined || client.platform === "web") {
              throw new ValidationError("The native flow is for the iOS and macOS apps", { field: "platform" });
            }
            started = {
              body: await startAppleNativeSignIn(pool, externalIdentityProviders, {
                ...owner,
                platform: sheetPlatform,
                handoffChallenge: client.handoffChallenge,
              }),
            };
          }
        } catch (err) {
          // As `POST /api/invitations/accept`: only an unusable invitation stays counted.
          if (!(err instanceof NotFoundError)) invitationReservation?.release();
          throw err;
        }
        invitationReservation?.release();
        sendJson(res, 200, started.body, started.headers);
        return;
      }

      // Public: Apple's cross-site form post (exempt from the same-origin check, see `isAppleSignInFormPost`). It carries
      // no binding cookie, so it only keeps the name Apple sent on the open state and sends the browser on to the shared
      // callback with a same-site `GET`, which does. Counted before the body is read.
      if (req.method === "POST" && url.pathname === APPLE_SIGN_IN_FORM_POST_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        if (!acquireOrRefuse(res, "externalSignInCallback", ip)) return;
        const posted = parseAppleFormPost(
          req.headers["content-type"],
          await readRawBody(req, { maxBytes: APPLE_FORM_POST_MAX_BYTES }),
        );
        const name = posted.name;
        if (name !== null) {
          // An unknown, used or expired state takes no name; the shared callback refuses it anyway.
          await withTransaction(pool, (client) =>
            recordExternalSignInProviderName(client, { state: posted.state, name }),
          );
        }
        const location = new URL(externalSignInRedirectUri);
        location.searchParams.set("state", posted.state);
        if ("code" in posted.answer) location.searchParams.set("code", posted.answer.code);
        else location.searchParams.set("error", posted.answer.error);
        res.writeHead(303, {
          Location: location.toString(),
          "Referrer-Policy": "no-referrer",
          "Cache-Control": NO_STORE,
        });
        res.end();
        return;
      }

      // Public: the provider sends the browser here. Counted before any database read.
      if (req.method === "GET" && url.pathname === EXTERNAL_SIGN_IN_CALLBACK_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        if (!acquireOrRefuse(res, "externalSignInCallback", ip)) return;
        const callbackUrl = new URL(externalSignInRedirectUri);
        callbackUrl.search = url.search;
        let completion: ExternalSignInCompletion;
        try {
          const userAgentHeader = req.headers["user-agent"];
          const userAgent = typeof userAgentHeader === "string" ? userAgentHeader : null;
          completion = await completeExternalSignIn(pool, externalIdentityProviders, externalIdentityNoticeMailer, {
            callbackUrl,
            formPostRedirectUri: appleSignInRedirectUri,
            browserBinding: readExternalSignInCookie(req),
            userAgent,
            // As `POST /api/auth/login` derives a browser's device.
            device: parseLoginDevice({}, "web", userAgent),
          });
        } catch (err) {
          // The browser still has to be sent back and its cookie cleared. Only the error's name is logged: this
          // request's URL and the provider's answers carry the code and state.
          // The platform is not known here, so the answer goes to the web app.
          logger.error({ errorName: err instanceof Error ? err.name : typeof err }, "external_sign_in_callback_failed");
          completion = { platform: "web", outcome: { result: "external_sign_in_failed" } };
        }
        if (completion.platform === "web") redirectExternalSignInResult(res, completion.outcome);
        else redirectExternalSignInToApp(res, completion.outcome);
        return;
      }

      // Public: an app completes its own Sign in with Apple sheet. The state is used only with the app's verifier, and the
      // identity token only with the state's nonce. Counted before the body is read.
      if (req.method === "POST" && url.pathname === APPLE_NATIVE_SIGN_IN_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        if (!acquireOrRefuse(res, "externalSignInCallback", ip)) return;
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        const platform = requireKnownField(body, "platform", APPLE_NATIVE_SIGN_IN_PLATFORMS);
        const userAgentHeader = req.headers["user-agent"];
        const userAgent = typeof userAgentHeader === "string" ? userAgentHeader : null;
        const outcome = await completeAppleNativeSignIn(pool, externalIdentityProviders, externalIdentityNoticeMailer, {
          state: requireHandoffField(body, "state"),
          handoffVerifier: requireHandoffField(body, "handoffVerifier"),
          identityToken: requireBoundedStringField(body, "identityToken", MAX_APPLE_IDENTITY_TOKEN_LENGTH),
          authorizationCode: requireBoundedStringField(body, "authorizationCode", MAX_APPLE_AUTHORIZATION_CODE_LENGTH),
          platform,
          fullName: nativeFullName(body.fullName),
          userAgent,
          // The same device fields `POST /api/auth/login` accepts for this platform.
          device: parseLoginDevice(body, platform, userAgent),
        });
        if (outcome.result === "signedIn") {
          // As the native password login answers: the token for the Keychain, no cookie.
          sendJson(res, 200, { token: outcome.token, user: { ...outcome.user, role: outcome.role } });
        } else if (outcome.result === "linked" || outcome.result === "reauthenticated") {
          sendJson(res, 200, { ok: true });
        } else {
          sendJson(res, 400, { error: { code: outcome.result } });
        }
        return;
      }

      // Public: an app redeems the code its callback handed it. Counted before the body is read.
      if (req.method === "POST" && url.pathname === EXTERNAL_SIGN_IN_HANDOFF_PATH) {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        if (!acquireOrRefuse(res, "externalSignInHandoff", ip)) return;
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        const platform = requireKnownField(body, "platform", NATIVE_EXTERNAL_SIGN_IN_PLATFORMS);
        const handoff = requireHandoffField(body, "handoff");
        const handoffVerifier = requireHandoffField(body, "handoffVerifier");
        const userAgentHeader = req.headers["user-agent"];
        const userAgent = typeof userAgentHeader === "string" ? userAgentHeader : null;
        const result = await exchangeExternalSignInHandoff(pool, {
          handoff,
          handoffVerifier,
          platform,
          userAgent,
          // The same device fields `POST /api/auth/login` accepts for this platform.
          device: parseLoginDevice(body, platform, userAgent),
        });
        // As the native password login answers: the token for the Keychain, no cookie.
        sendJson(res, 200, { token: result.token, user: { ...result.user, role: result.role } });
        return;
      }

      // An app finishes its link or re-authentication with the Bearer session that started it and the verifier whose
      // challenge it sent: the code only the browser sheet that completed the provider's page received is not enough.
      if (req.method === "POST" && url.pathname === EXTERNAL_SIGN_IN_FINISH_PATH) {
        const identity = await authenticateRequest(pool, req);
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        const platform = requireKnownField(body, "platform", NATIVE_EXTERNAL_SIGN_IN_PLATFORMS);
        if (identity.session.platform !== platform) throw new UnauthorizedError();
        const outcome = await finishExternalSignIn(pool, externalIdentityNoticeMailer, {
          completion: requireHandoffField(body, "completion"),
          handoffVerifier: requireHandoffField(body, "handoffVerifier"),
          platform,
          userId: identity.user.id,
          sessionId: identity.session.id,
        });
        if (outcome.result === "linked" || outcome.result === "reauthenticated") {
          sendJson(res, 200, { ok: true });
        } else {
          sendJson(res, 400, { error: { code: outcome.result } });
        }
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/auth/password-reset/request") {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        const reservation = acquireOrRefuse(res, "passwordResetRequest", ip);
        if (!reservation) return;
        let email: string;
        try {
          const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
          email = requireStorableEmail(body.email);
        } catch (err) {
          // Every accepted request counts; one that failed body read or validation does not.
          reservation.release();
          throw err;
        }

        // Always the same 200 body, so the response does not disclose whether an email exists.
        await requestPasswordReset(pool, options.passwordResetMailer, {
          email,
          appBaseUrl: options.appBaseUrl,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/auth/password-reset/consume") {
        const ip = clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false });
        const reservation = acquireOrRefuse(res, "passwordResetConsume", ip);
        if (!reservation) return;
        try {
          const { token, newPassword } = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
          if (typeof token !== "string" || token.length === 0) {
            throw new ValidationError("'token' must be a non-empty string");
          }
          if (typeof newPassword !== "string" || newPassword.length === 0) {
            throw new ValidationError("'newPassword' must be a non-empty string");
          }
          await withTransaction(pool, (client) => resetPassword(client, { token, newPassword }));
        } catch (err) {
          // Only a rejected token counts; validation and infrastructure errors do not.
          if (!(err instanceof PasswordResetTokenError)) reservation.release();
          throw err;
        }
        reservation.release();
        sendJson(res, 200, { ok: true });
        return;
      }

      // `changePassword` keeps the calling session.
      if (req.method === "POST" && url.pathname === "/api/auth/password-change") {
        const identity = await authenticateRequest(pool, req);
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        const currentPassword = requireStringField(body, "currentPassword");
        const newPassword = requireStringField(body, "newPassword");
        await changePassword(pool, {
          userId: identity.user.id,
          sessionId: identity.session.id,
          currentPassword,
          newPassword,
          // The same key `login` uses, so both count toward one (email, IP) streak.
          ip: clientIpFromRequest(req, { trustProxy: options.trustProxy ?? false }),
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/auth/methods") {
        const identity = await authenticateRequest(pool, req);
        sendJson(res, 200, await getSignInMethods(pool, identity.user.id));
        return;
      }

      const unlinkMatch = url.pathname.match(UNLINK_EXTERNAL_IDENTITY_PATH);
      if (req.method === "POST" && unlinkMatch) {
        const identity = await authenticateRequest(pool, req);
        // Group 1 of UNLINK_EXTERNAL_IDENTITY_PATH is not optional.
        const identityId = assertUuid(unlinkMatch[1]!, "id");
        await unlinkExternalIdentity(pool, externalIdentityNoticeMailer, {
          userId: identity.user.id,
          sessionId: identity.session.id,
          identityId,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // A first password for an account without one, confirmed by the session's re-authentication.
      if (req.method === "POST" && url.pathname === "/api/auth/password-set") {
        const identity = await authenticateRequest(pool, req);
        const body = requireJsonObjectBody(await readJsonBody(req, { maxBytes: MAX_BODY_BYTES }));
        const newPassword = requireStringField(body, "newPassword");
        await setPassword(pool, { userId: identity.user.id, sessionId: identity.session.id, newPassword });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/auth/logout") {
        const identity = await authenticateRequest(pool, req);
        await withTransaction(pool, (client) => logout(client, identity.session.id));
        sendJson(res, 200, { ok: true }, { "Set-Cookie": CLEAR_SESSION_COOKIE });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/auth/sessions") {
        const identity = await authenticateRequest(pool, req);
        const sessions = await withTransaction(pool, (client) => listActiveSessionsForUser(client, identity.user.id));
        sendJson(res, 200, {
          sessions: sessions.map((session) => ({
            id: session.id,
            current: session.id === identity.session.id,
            platform: session.platform,
            deviceKind: session.deviceKind,
            deviceName: session.deviceName,
            osVersion: session.osVersion,
            appVersion: session.appVersion,
            createdAt: session.createdAt,
            lastSeenAt: session.lastSeenAt,
          })),
        });
        return;
      }

      // Matched before REVOKE_SESSION_PATH.
      if (req.method === "POST" && url.pathname === REVOKE_OTHER_SESSIONS_PATH) {
        const identity = await authenticateRequest(pool, req);
        const revokedCount = await withTransaction(pool, (client) =>
          revokeOtherUserSessions(client, identity.user.id, identity.session.id),
        );
        sendJson(res, 200, { revokedCount });
        return;
      }

      const revokeMatch = url.pathname.match(REVOKE_SESSION_PATH);
      if (req.method === "POST" && revokeMatch) {
        const identity = await authenticateRequest(pool, req);
        // Group 1 of REVOKE_SESSION_PATH is not optional.
        const sessionId = assertUuid(revokeMatch[1]!, "id");
        const revoked = await withTransaction(pool, (client) => revokeUserSession(client, identity.user.id, sessionId));
        sendJson(res, 200, { revoked });
        return;
      }

      if (req.method === "PUT" && url.pathname === "/api/auth/self-person") {
        const identity = await authenticateRequest(pool, req);
        const body: unknown = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
        if (typeof body !== "object" || body === null || Array.isArray(body) || !("personId" in body)) {
          throw new ValidationError("'personId' must be a UUID or null");
        }
        if (body.personId !== null && typeof body.personId !== "string") {
          throw new ValidationError("'personId' must be a UUID or null");
        }
        const personId = body.personId === null ? null : assertUuid(body.personId, "personId");
        await runInTenant(identity.tenantId, () =>
          withTransaction(pool, (client) =>
            setSelfPersonId(
              client,
              personId,
              { writerKind: "user", onBehalfOfUserId: identity.user.id },
              identity.user.id,
            ),
          ),
        );
        sendJson(res, 200, { personId });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/auth/session") {
        const identity = await authenticateRequest(pool, req);
        const personId = await runInTenant(identity.tenantId, () => withTransaction(pool, getSelfPersonId));
        sendJson(res, 200, {
          user: { ...identity.user, role: identity.role, personId },
          session: { id: identity.session.id, platform: identity.session.platform },
        });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof ChokePointError) {
        sendJson(res, err.status, toPublicErrorBody(err));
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
   * `http.createServer` discards the listener's return value, so an async rejection would become an
   * unhandled rejection and exit the process. A synchronous boundary confines it to a 500 for the
   * one request.
   */
  return function handleRequestSafely(req: IncomingMessage, res: ServerResponse): void {
    // Authentication starts as system work; person reads/writes enter the verified tenant scope.
    runAsSystem("auth", () => handleRequest(req, res)).catch((err: unknown) => {
      logger.error(describeModuleToolFailure(err), "Unhandled error in the request listener");
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, 500, { error: "Internal server error" });
    });
  };
}
