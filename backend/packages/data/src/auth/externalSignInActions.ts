import * as oidc from "openid-client";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../db/pool.js";
import { ChokePointError } from "../errors.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import {
  ExternalIdentityInUseError,
  ExternalProviderAlreadyLinkedError,
  insertExternalIdentity,
} from "./externalIdentitiesStore.js";
import type { ExternalIdentityProviderRegistry } from "./externalIdentityProviders.js";
import {
  consumeExternalSignInState,
  createExternalSignInState,
  type ExternalSignInPlatform,
  type ExternalSignInProvider,
  type ExternalSignInPurpose,
} from "./externalSignInStatesStore.js";
import { logger } from "./logger.js";

// The package's public surface of external sign-in, re-exported by `index.ts`.
export {
  EXTERNAL_SIGN_IN_PROVIDERS,
  EXTERNAL_SIGN_IN_PURPOSES,
  EXTERNAL_SIGN_IN_PLATFORMS,
  type ExternalSignInProvider,
  type ExternalSignInPurpose,
  type ExternalSignInPlatform,
} from "./externalSignInStatesStore.js";
export {
  createExternalIdentityProviderRegistry,
  type ExternalIdentityProviderClient,
  type ExternalIdentityProviderRegistry,
  type ExternalIdentityProviderRegistryOptions,
} from "./externalIdentityProviders.js";

export class ExternalProviderUnavailableError extends ChokePointError {
  constructor() {
    super(400, "external_provider_unavailable", "This sign-in provider is not available");
    this.name = "ExternalProviderUnavailableError";
  }
}

const SCOPE = "openid email profile";

export interface StartExternalSignInInput {
  provider: ExternalSignInProvider;
  purpose: ExternalSignInPurpose;
  platform: ExternalSignInPlatform;
  userId: string;
  sessionId: string;
  /** The callback URL registered with the providers. */
  redirectUri: string;
}

export interface StartedExternalSignIn {
  authorizeUrl: string;
  browserBinding: string;
}

/** The provider is discovered before the state is written, so a provider that cannot be reached leaves no state. */
export async function startExternalSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  input: StartExternalSignInInput,
): Promise<StartedExternalSignIn> {
  if (!providers.isAvailable(input.provider)) throw new ExternalProviderUnavailableError();
  const configuration = await providers.configuration(input.provider);
  const created = await withTransaction(pool, (client) =>
    createExternalSignInState(client, {
      purpose: input.purpose,
      provider: input.provider,
      platform: input.platform,
      userId: input.userId,
      sessionId: input.sessionId,
    }),
  );
  const authorizeUrl = oidc.buildAuthorizationUrl(configuration, {
    redirect_uri: input.redirectUri,
    scope: SCOPE,
    state: created.state,
    nonce: created.nonce,
    code_challenge: created.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { authorizeUrl: authorizeUrl.href, browserBinding: created.browserBinding };
}

export type ExternalSignInFailure =
  | "external_sign_in_cancelled"
  | "external_sign_in_failed"
  | "external_identity_in_use"
  | "external_provider_already_linked";

export type ExternalSignInOutcome = { result: "linked" } | { result: ExternalSignInFailure };

export interface CompleteExternalSignInInput {
  /** The registered callback URL with the query the provider sent. */
  callbackUrl: URL;
  /** From the starting browser's cookie; `null` when the cookie is missing. */
  browserBinding: string | null;
}

interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string | null;
}

function failed(reason: string): ExternalSignInOutcome {
  logger.warn({ reason }, "external_sign_in_failed");
  return { result: "external_sign_in_failed" };
}

/** `openid-client` also reports a timeout, an abort and an unclassified fault as a `ClientError`. */
const CLIENT_ERROR_FAULT_CODES: ReadonlySet<string> = new Set(["OAUTH_TIMEOUT", "OAUTH_ABORT"]);

/**
 * The provider refused the grant or its answer failed validation (warn), or the exchange could not run (error: a
 * network fault, a timeout, a failed discovery). Either way the browser is told the sign-in failed. Only the error's
 * name and library code are logged: messages and causes can carry the provider's response.
 */
function grantFailed(err: unknown): ExternalSignInOutcome {
  if (err instanceof oidc.ResponseBodyError || err instanceof oidc.AuthorizationResponseError) {
    return failed(err.code);
  }
  if (err instanceof oidc.ClientError && err.code !== undefined && !CLIENT_ERROR_FAULT_CODES.has(err.code)) {
    return failed(err.code);
  }
  logger.error(
    {
      errorName: err instanceof Error ? err.name : typeof err,
      code: err instanceof oidc.ClientError ? err.code : undefined,
    },
    "external_sign_in_exchange_failed",
  );
  return { result: "external_sign_in_failed" };
}

/** Locks the user and tenant rows, then the session row, the order every session write uses. */
async function lockActiveSession(client: PoolClient, userId: string, sessionId: string): Promise<boolean> {
  const binding = await lockUserTenantBinding(client, userId);
  if (binding?.status !== "active") return false;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM sessions
      WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()
      FOR SHARE`,
    [sessionId, userId],
  );
  return rows.length === 1;
}

async function linkIdentity(
  pool: Pool,
  state: { provider: ExternalSignInProvider; userId: string; sessionId: string },
  identity: VerifiedIdentity,
): Promise<ExternalSignInOutcome> {
  try {
    return await withTransaction(pool, async (client) => {
      if (!(await lockActiveSession(client, state.userId, state.sessionId))) {
        return failed("session_or_tenant_inactive");
      }
      await insertExternalIdentity(client, {
        userId: state.userId,
        provider: state.provider,
        issuer: identity.issuer,
        subject: identity.subject,
        emailAtProvider: identity.email,
      });
      return { result: "linked" } as const;
    });
  } catch (err) {
    if (err instanceof ExternalIdentityInUseError) return { result: "external_identity_in_use" };
    if (err instanceof ExternalProviderAlreadyLinkedError) return { result: "external_provider_already_linked" };
    throw err;
  }
}

/**
 * The provider's redirect target. No transaction is open across the provider call:
 * 1. The state is consumed together with its browser binding and committed; it stays used whatever follows.
 * 2. A provider `error` ends the flow as cancelled.
 * 3. Outside any transaction, `openid-client` redeems the code with the stored verifier and validates the ID token
 *    against the stored state and nonce. Any failure of this step ends the flow as failed (see `grantFailed`).
 * 4. The purpose's write runs in its own transaction.
 */
export async function completeExternalSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  input: CompleteExternalSignInInput,
): Promise<ExternalSignInOutcome> {
  const state = input.callbackUrl.searchParams.get("state");
  if (state === null || input.browserBinding === null) return failed("state_or_binding_missing");
  const browserBinding = input.browserBinding;
  const consumed = await withTransaction(pool, (client) =>
    consumeExternalSignInState(client, { state, browserBinding }),
  );
  if (consumed === null) return failed("state_unusable");
  if (input.callbackUrl.searchParams.has("error")) return { result: "external_sign_in_cancelled" };

  let identity: VerifiedIdentity;
  try {
    const configuration = await providers.configuration(consumed.provider);
    const tokens = await oidc.authorizationCodeGrant(configuration, input.callbackUrl, {
      pkceCodeVerifier: consumed.codeVerifier,
      expectedState: state,
      expectedNonce: consumed.nonce,
    });
    const claims = tokens.claims();
    // `openid-client` already rejects a response without an ID token (`OAUTH_INVALID_RESPONSE`, see
    // externalSignInActions.test.ts); this only narrows the type.
    if (!claims) throw new Error("The token response carries no ID token");
    identity = {
      issuer: claims.iss,
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email : null,
    };
  } catch (err) {
    return grantFailed(err);
  }

  return linkIdentity(pool, consumed, identity);
}
