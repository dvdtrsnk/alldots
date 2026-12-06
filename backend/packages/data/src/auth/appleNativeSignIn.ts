import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import * as oidc from "openid-client";
import { ValidationError } from "../errors.js";
import { normalizeDisplayName } from "./displayName.js";
import type { AppleRefreshToken } from "./externalIdentitiesStore.js";
import { fetchFromIdentityProvider } from "./externalIdentityProviders.js";
import { logger } from "./logger.js";

/** What the app's own Sign in with Apple sheet (`ASAuthorizationController`) hands the app. */
export interface AppleNativeAnswer {
  identityToken: string;
  authorizationCode: string;
}

/** An Apple identity the identity token and the redeemed code both vouch for. */
export interface AppleNativeIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  /** The refresh token the redemption answered, issued to the bundle id; `null` when Apple sent none. */
  refreshToken: AppleRefreshToken | null;
}

/** Apple signs its identity tokens with one of these; anything else (`HS256`, `none`) is refused. */
const IDENTITY_TOKEN_ALGORITHMS = ["ES256", "RS256"];
const JWKS_TIMEOUT_MS = 15_000;
const CLIENT_ERROR_FAULT_CODES: ReadonlySet<string> = new Set(["OAUTH_TIMEOUT", "OAUTH_ABORT"]);

/** One remote key set per discovered configuration, so its cache and cooldown live as long as the configuration. */
const keySets = new WeakMap<oidc.Configuration, JWTVerifyGetKey>();

function keySetOf(configuration: oidc.Configuration): JWTVerifyGetKey {
  let keys = keySets.get(configuration);
  if (!keys) {
    const jwksUri = configuration.serverMetadata().jwks_uri;
    if (jwksUri === undefined) throw new Error("Apple's discovery document names no jwks_uri");
    keys = createRemoteJWKSet(new URL(jwksUri), {
      timeoutDuration: JWKS_TIMEOUT_MS,
      [customFetch]: (url, options) => fetchFromIdentityProvider(url, options),
    });
    keySets.set(configuration, keys);
  }
  return keys;
}

function refused(reason: string): null {
  logger.warn({ reason }, "apple_native_sign_in_refused");
  return null;
}

/**
 * The given and family name the sheet returns on a person's first authorization, joined; `null` when absent or no usable
 * display name (too long, a NUL), which drops it rather than failing the sign-in.
 */
export function appleNativeFullName(givenName: string | null, familyName: string | null): string | null {
  const joined = [givenName, familyName]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part !== "")
    .join(" ");
  try {
    return normalizeDisplayName(joined === "" ? undefined : joined);
  } catch (err) {
    if (err instanceof ValidationError) return null;
    throw err;
  }
}

/**
 * Checks the app's answer against Apple, outside any transaction:
 * 1. `identityToken` is verified with `jose` against the JWKS of Apple's discovery document
 *    (`https://appleid.apple.com/auth/keys`): `ES256` or `RS256`, `iss` Apple's issuer, `aud` the configuration's
 *    client (the bundle id), unexpired,
 *    `nonce` equal to the state's. With `maxAuthAgeSeconds`, its `auth_time` must be at most that old.
 * 2. `authorizationCode` is redeemed at Apple's token endpoint with the bundle id as the client and the signed client
 *    secret (`nativeAppleConfiguration`); `openid-client` validates the ID token Apple answers with, whose `sub` must be
 *    the identity token's.
 * `null` is a refusal: the token or the code did not hold (logged as a warning with the library's code), or Apple could
 * not be reached (logged as an error with the error's name). Neither token nor code is ever logged.
 */
export async function verifyAppleNativeAnswer(
  configuration: oidc.Configuration,
  input: AppleNativeAnswer & { nonce: string; maxAuthAgeSeconds?: number },
): Promise<AppleNativeIdentity | null> {
  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
  try {
    ({ payload } = await jwtVerify(input.identityToken, keySetOf(configuration), {
      algorithms: IDENTITY_TOKEN_ALGORITHMS,
      issuer: configuration.serverMetadata().issuer,
      // `nativeAppleConfiguration`'s client is the bundle id.
      audience: configuration.clientMetadata().client_id,
      requiredClaims: ["sub", "exp", "nonce"],
    }));
  } catch (err) {
    if (err instanceof errors.JOSEError && !(err instanceof errors.JWKSTimeout)) return refused(err.code);
    logger.error({ errorName: err instanceof Error ? err.name : typeof err }, "apple_native_keys_unavailable");
    return null;
  }
  if (payload.nonce !== input.nonce) return refused("nonce_mismatch");
  const subject = payload.sub;
  if (typeof subject !== "string") return refused("subject_missing");
  if (input.maxAuthAgeSeconds !== undefined) {
    const authTime = payload.auth_time;
    if (typeof authTime !== "number") return refused("auth_time_missing");
    if (Math.floor(Date.now() / 1000) - authTime > input.maxAuthAgeSeconds) return refused("auth_time_too_old");
  }

  let codeSubject: string | undefined;
  let refreshToken: string | undefined;
  try {
    const tokens = await oidc.genericGrantRequest(configuration, "authorization_code", {
      code: input.authorizationCode,
    });
    codeSubject = tokens.claims()?.sub;
    refreshToken = tokens.refresh_token;
  } catch (err) {
    if (err instanceof oidc.ResponseBodyError) return refused(err.code);
    // `openid-client` also reports a timeout and an abort as a `ClientError`: those are faults, not refusals.
    if (err instanceof oidc.ClientError && err.code !== undefined && !CLIENT_ERROR_FAULT_CODES.has(err.code)) {
      return refused(err.code);
    }
    logger.error(
      {
        errorName: err instanceof Error ? err.name : typeof err,
        code: err instanceof oidc.ClientError ? err.code : undefined,
      },
      "apple_native_code_redemption_failed",
    );
    return null;
  }
  if (codeSubject !== subject) return refused("code_subject_mismatch");
  return {
    issuer: configuration.serverMetadata().issuer,
    subject,
    email: typeof payload.email === "string" ? payload.email : null,
    refreshToken:
      refreshToken === undefined ? null : { clientId: configuration.clientMetadata().client_id, token: refreshToken },
  };
}
