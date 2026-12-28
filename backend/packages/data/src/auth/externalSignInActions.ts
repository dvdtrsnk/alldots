import * as oidc from "openid-client";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { ChokePointError, NotFoundError, UnauthorizedError, ValidationError } from "../errors.js";
import {
  createInvitedAccount,
  findUsableInvitation,
  lockUsableInviteById,
  provisionInvitedAccount,
  type InvitedAccount,
} from "../tenancy/acceptInvitation.js";
import { lockUserTenantBinding } from "../tenancy/tenantsStore.js";
import {
  ExternalIdentityInUseError,
  ExternalProviderAlreadyLinkedError,
  findExternalIdentity,
  insertExternalIdentity,
  markExternalIdentityUsed,
  storeAppleRefreshToken,
  type AppleRefreshToken,
} from "./externalIdentitiesStore.js";
import {
  sendExternalIdentityNoticeAfterCommit,
  type ExternalIdentityNoticeMailer,
} from "./externalIdentityNoticeMail.js";
import type { ExternalIdentityProviderRegistry } from "./externalIdentityProviders.js";
import { verifyAppleNativeAnswer, type AppleNativeAnswer } from "./appleNativeSignIn.js";
import { consumeExternalSignInCompletion, createExternalSignInCompletion } from "./externalSignInCompletionsStore.js";
import {
  consumeExternalSignInHandoff,
  createExternalSignInHandoff,
  findExternalSignInHandoffUser,
  handoffChallengeOf,
} from "./externalSignInHandoffsStore.js";
import {
  consumeExternalSignInState,
  consumeNativeAppleSignInState,
  createExternalSignInState,
  findExternalSignInStatePlatform,
  type ExternalSignInPlatform,
  type ExternalSignInProvider,
  type ExternalSignInStateClient,
  type ExternalSignInStateOwner,
  type NativeExternalSignInPlatform,
  type AppleNativeSignInPlatform,
  type ConsumedExternalSignInState,
} from "./externalSignInStatesStore.js";
import { logger } from "./logger.js";
import { normalizeDisplayName } from "./displayName.js";
import { issueSession, type LoginDevice } from "./sessionIssuance.js";
import { markSessionReauthenticated, REAUTHENTICATION_WINDOW_SECONDS } from "./sessionsStore.js";
import type { SessionRow, UserRole, UserRow } from "./types.js";
import { getUserById } from "./usersStore.js";

// The package's public surface of external sign-in, re-exported by `index.ts`.
export {
  EXTERNAL_SIGN_IN_PROVIDERS,
  EXTERNAL_SIGN_IN_PURPOSES,
  EXTERNAL_SIGN_IN_PLATFORMS,
  NATIVE_EXTERNAL_SIGN_IN_PLATFORMS,
  APPLE_NATIVE_SIGN_IN_PLATFORMS,
  recordExternalSignInProviderName,
  type ExternalSignInProvider,
  type ExternalSignInPurpose,
  type ExternalSignInPlatform,
  type NativeExternalSignInPlatform,
  type AppleNativeSignInPlatform,
  type ExternalSignInStateClient,
  type ExternalSignInStateOwner,
} from "./externalSignInStatesStore.js";
export {
  createExternalIdentityProviderRegistry,
  type AppleSignInClient,
  type ExternalIdentityProviderClient,
  type ExternalIdentityProviderClients,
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
/** Apple has no `profile` scope; asking for `name` or `email` makes it answer with a form post. */
const APPLE_SCOPE = "openid name email";

/**
 * Who a start is for: a `link` and a `reauthenticate` name the signed-in user and session that start them; a `signIn`
 * starts without a session; an `acceptInvitation` presents the invitation's raw token and the invitee's display name
 * (already normalized), which the start resolves to the invitation.
 */
export type ExternalSignInStartOwner =
  | Exclude<ExternalSignInStateOwner, { purpose: "acceptInvitation" }>
  | { purpose: "acceptInvitation"; invitationToken: string; displayName: string | null };

/** An app's start carries the challenge of its handoff verifier. */
export type StartExternalSignInInput = ExternalSignInStartOwner &
  ExternalSignInStateClient & {
    provider: ExternalSignInProvider;
    /** The callback URL registered with Google and Microsoft, which answer in its query. */
    redirectUri: string;
    /** The URL registered with Apple, which posts its answer there as a form (`response_mode=form_post`). */
    formPostRedirectUri: string;
  };

export interface StartedExternalSignIn {
  authorizeUrl: string;
  /** For the starting browser's cookie; `null` for an app. */
  browserBinding: string | null;
}

async function stateOwner(pool: Pool, owner: ExternalSignInStartOwner): Promise<ExternalSignInStateOwner> {
  switch (owner.purpose) {
    case "link":
    case "reauthenticate":
      return { purpose: owner.purpose, userId: owner.userId, sessionId: owner.sessionId };
    case "signIn":
      return { purpose: "signIn" };
    case "acceptInvitation": {
      const invite = await findUsableInvitation(pool, owner.invitationToken);
      return { purpose: "acceptInvitation", inviteId: invite.id, displayName: owner.displayName };
    }
  }
}

/**
 * An unusable invitation answers `NotFoundError("Not found")`, as `acceptInvitation` does. The provider is discovered
 * before the state is written, so a provider that cannot be reached leaves no state. A `reauthenticate` asks the
 * provider to authenticate the person again (`prompt=login`) and for an `auth_time` at most
 * `REAUTHENTICATION_WINDOW_SECONDS` old (`max_age`), which the callback checks; Apple is refused for it
 * (`ValidationError` on `provider`). Apple is asked for `openid name email` with `response_mode=form_post` to
 * `formPostRedirectUri` and no `prompt`.
 */
export async function startExternalSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  input: StartExternalSignInInput,
): Promise<StartedExternalSignIn> {
  if (!providers.isAvailable(input.provider)) throw new ExternalProviderUnavailableError();
  if (input.provider === "apple" && input.purpose === "reauthenticate") {
    throw new ValidationError("Sign in with Apple cannot re-authenticate", { field: "provider" });
  }
  const owner = await stateOwner(pool, input);
  const configuration = await providers.configuration(input.provider);
  const client: ExternalSignInStateClient =
    input.platform === "web"
      ? { platform: "web" }
      : { platform: input.platform, handoffChallenge: input.handoffChallenge };
  const created = await withTransaction(pool, (tx) =>
    createExternalSignInState(tx, { ...owner, ...client, provider: input.provider }),
  );
  const providerParameters: Record<string, string> =
    input.provider === "apple"
      ? { redirect_uri: input.formPostRedirectUri, scope: APPLE_SCOPE, response_mode: "form_post" }
      : {
          redirect_uri: input.redirectUri,
          scope: SCOPE,
          ...(owner.purpose === "reauthenticate"
            ? { prompt: "login", max_age: String(REAUTHENTICATION_WINDOW_SECONDS) }
            : { prompt: "select_account" }),
        };
  const authorizeUrl = oidc.buildAuthorizationUrl(configuration, {
    ...providerParameters,
    state: created.state,
    nonce: created.nonce,
    code_challenge: created.codeChallenge,
    code_challenge_method: "S256",
  });
  return { authorizeUrl: authorizeUrl.href, browserBinding: created.browserBinding };
}

export type ExternalSignInFailure =
  | "external_sign_in_cancelled"
  | "external_sign_in_failed"
  | "external_sign_in_refused"
  | "external_identity_in_use"
  | "external_provider_already_linked";

/**
 * `signedIn` and `invitationAccepted` (a browser) carry the new session's token, which only the caller's cookie may
 * carry on. `handoff` (an app) carries the one-time code the app redeems with its verifier at
 * `exchangeExternalSignInHandoff`. `completionPending` (an app's link or re-authentication) carries the one-time code
 * the app redeems with its verifier and session at `finishExternalSignIn`, which writes the link or the mark.
 */
export type ExternalSignInOutcome =
  | { result: "linked" }
  | { result: "reauthenticated" }
  | { result: "signedIn"; token: string }
  | { result: "invitationAccepted"; token: string }
  | { result: "handoff"; code: string }
  | { result: "completionPending"; code: string }
  | { result: ExternalSignInFailure };

/** The platform of the state the callback answered, which decides where the client is sent back. */
export interface ExternalSignInCompletion {
  platform: ExternalSignInPlatform;
  outcome: ExternalSignInOutcome;
}

export interface CompleteExternalSignInInput {
  /** The registered callback URL with the query the provider sent (Apple's form post forwarded as a query). */
  callbackUrl: URL;
  /** Apple's registered form post URL, which its grant must present as `redirect_uri`. */
  formPostRedirectUri: string;
  /** From the starting browser's cookie; `null` when the cookie is missing (always for an app). */
  browserBinding: string | null;
  /** The calling browser, for the session a web `signIn` creates. */
  userAgent: string | null;
  device: LoginDevice;
}

interface VerifiedIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  /** The token's `name` claim, when it is a usable display name. */
  name: string | null;
  /** Apple's refresh token of the exchange, kept to revoke at account deletion; `null` for Google and Microsoft. */
  refreshToken: AppleRefreshToken | null;
}

function displayNameClaim(value: unknown): string | null {
  try {
    return normalizeDisplayName(typeof value === "string" ? value : undefined);
  } catch (err) {
    if (err instanceof ValidationError) return null;
    throw err;
  }
}

function failed(reason: string): { result: "external_sign_in_failed" } {
  logger.warn({ reason }, "external_sign_in_failed");
  return { result: "external_sign_in_failed" };
}

function refused(reason: string): { result: "external_sign_in_refused" } {
  logger.info({ reason }, "external_sign_in_refused");
  return { result: "external_sign_in_refused" };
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

/** A user's tenant never changes, so it can be read before the transaction that runs in its scope. */
async function tenantIdOfUser(pool: Pool, userId: string): Promise<string | null> {
  const { rows } = await withTransaction(pool, (client) =>
    client.query<{ tenant_id: string }>("SELECT tenant_id FROM users WHERE id = $1", [userId]),
  );
  return rows[0]?.tenant_id ?? null;
}

/**
 * Adds the identity to the state's user while the session is active, in the user's tenant scope so that an Apple
 * refresh token is sealed under the tenant data key in the same transaction (`storeAppleRefreshToken`). After the
 * commit the account's address is told (`sendExternalIdentityNoticeAfterCommit`); a refused or rolled-back link tells
 * nobody.
 */
async function linkIdentity(
  pool: Pool,
  noticeMailer: ExternalIdentityNoticeMailer,
  state: { provider: ExternalSignInProvider; userId: string; sessionId: string },
  identity: VerifiedIdentity,
): Promise<ExternalSignInOutcome> {
  const tenantId = await tenantIdOfUser(pool, state.userId);
  if (tenantId === null) return failed("session_or_tenant_inactive");
  try {
    return await runInTenant(tenantId, () => linkInTenant(pool, noticeMailer, state, identity));
  } catch (err) {
    if (err instanceof ExternalIdentityInUseError) return { result: "external_identity_in_use" };
    if (err instanceof ExternalProviderAlreadyLinkedError) return { result: "external_provider_already_linked" };
    throw err;
  }
}

function linkInTenant(
  pool: Pool,
  noticeMailer: ExternalIdentityNoticeMailer,
  state: { provider: ExternalSignInProvider; userId: string; sessionId: string },
  identity: VerifiedIdentity,
): Promise<ExternalSignInOutcome> {
  return withTransaction(pool, async (client) => {
    if (!(await lockActiveSession(client, state.userId, state.sessionId))) {
      return failed("session_or_tenant_inactive");
    }
    const identityId = await insertExternalIdentity(client, {
      userId: state.userId,
      provider: state.provider,
      issuer: identity.issuer,
      subject: identity.subject,
      emailAtProvider: identity.email,
    });
    // The tenant is active under the lock `lockActiveSession` took, which a deletion's status change waits for.
    if (identity.refreshToken !== null) {
      const stored = await storeAppleRefreshToken(client, {
        identityId,
        userId: state.userId,
        refreshToken: identity.refreshToken,
      });
      if (!stored) throw new Error("The identity inserted for the link is gone");
    }
    const user = await getUserById(client, state.userId);
    if (!user) throw new Error("A user locked for the link is gone");
    sendExternalIdentityNoticeAfterCommit(client, noticeMailer, {
      kind: "externalIdentityLinked",
      provider: state.provider,
      user,
    });
    return { result: "linked" } as const;
  });
}

/** Rolls the transaction back when its identity was unlinked while the session was being issued or marked. */
class IdentityUnlinkedError extends Error {
  constructor() {
    super("The external identity was unlinked during the sign-in");
    this.name = "IdentityUnlinkedError";
  }
}

/**
 * Marks the session that started the re-authentication, only for an identity linked to that session's user: the
 * identity is read without a lock, then the user and tenant rows are locked (an inactive tenant is refused), the active
 * session is marked, and the identity's `last_used_at` write matches it by id and user and locks it until commit (an
 * identity unlinked in between rolls the mark back).
 */
async function reauthenticate(
  pool: Pool,
  state: { userId: string; sessionId: string },
  identity: VerifiedIdentity,
): Promise<ExternalSignInOutcome> {
  try {
    return await withTransaction(pool, async (client) => {
      const linked = await findExternalIdentity(client, identity);
      if (linked?.userId !== state.userId) return failed("identity_not_users");
      const binding = await lockUserTenantBinding(client, state.userId);
      if (binding?.status !== "active") return failed("tenant_inactive");
      if (!(await markSessionReauthenticated(client, state))) return failed("session_inactive");
      if (!(await markExternalIdentityUsed(client, linked))) throw new IdentityUnlinkedError();
      return { result: "reauthenticated" } as const;
    });
  } catch (err) {
    if (err instanceof IdentityUnlinkedError) return failed("identity_unlinked");
    throw err;
  }
}

/**
 * Only an identity somebody linked signs in, and only into its own user: an email address never matches an account,
 * and nothing creates one. The identity is read without a lock, then `issueSession` creates the session. The
 * `last_used_at` write matches the identity's row by id and user and locks it until commit: an identity deleted
 * before that write matches nothing and rolls the session back, and a delete after it waits for this commit.
 */
async function signIn(
  pool: Pool,
  identity: VerifiedIdentity,
  input: CompleteExternalSignInInput,
): Promise<ExternalSignInOutcome> {
  try {
    return await withTransaction(pool, async (client) => {
      const linked = await findExternalIdentity(client, identity);
      if (!linked) return refused("identity_unknown");
      const issued = await issueSession(client, {
        userId: linked.userId,
        platform: "web",
        userAgent: input.userAgent,
        device: input.device,
      });
      if (!issued) return refused("tenant_inactive");
      if (!(await markExternalIdentityUsed(client, linked))) throw new IdentityUnlinkedError();
      return { result: "signedIn", token: issued.token } as const;
    });
  } catch (err) {
    if (err instanceof IdentityUnlinkedError) return refused("identity_unlinked");
    throw err;
  }
}

/**
 * An app's sign-in gets no session here: the callback's answer travels through a URL scheme any app can claim, so it
 * carries a one-time code that only the starting app's verifier redeems. The identity and tenant are checked as for a
 * browser; the code is stored for the identity's user (see `createExternalSignInHandoff`).
 */
async function issueHandoff(
  pool: Pool,
  identity: VerifiedIdentity,
  state: { platform: NativeExternalSignInPlatform; handoffChallenge: string },
): Promise<ExternalSignInOutcome> {
  return withTransaction(pool, async (client) => {
    const linked = await findExternalIdentity(client, identity);
    if (!linked) return refused("identity_unknown");
    const binding = await lockUserTenantBinding(client, linked.userId);
    if (binding?.status !== "active") return refused("tenant_inactive");
    const code = await createExternalSignInHandoff(client, {
      identity: linked,
      platform: state.platform,
      handoffChallenge: state.handoffChallenge,
    });
    if (code === null) return refused("identity_unlinked");
    return { result: "handoff", code } as const;
  });
}

/**
 * An app's link or re-authentication writes nothing in the callback: whoever completes the authorization URL reaches
 * it, not only the app that started the flow. The verified identity is stored for the state's user and session (see
 * `createExternalSignInCompletion`) and the one-time code goes to the app through the callback's redirect, so only the
 * client that opened the browser sheet holds it. The state's session must be active; the checks of the write itself
 * run when the code is redeemed.
 */
async function storeCompletion(
  pool: Pool,
  state: {
    purpose: "link" | "reauthenticate";
    provider: ExternalSignInProvider;
    platform: NativeExternalSignInPlatform;
    handoffChallenge: string;
    userId: string;
    sessionId: string;
  },
  identity: VerifiedIdentity,
): Promise<ExternalSignInOutcome> {
  const tenantId = await tenantIdOfUser(pool, state.userId);
  if (tenantId === null) return failed("session_or_tenant_inactive");
  const code = await runInTenant(tenantId, () =>
    withTransaction(pool, async (client) => {
      if (!(await lockActiveSession(client, state.userId, state.sessionId))) return null;
      return createExternalSignInCompletion(client, {
        ...state,
        identity: { issuer: identity.issuer, subject: identity.subject, email: identity.email },
        refreshToken: identity.refreshToken,
      });
    }),
  );
  return code === null ? failed("session_or_tenant_inactive") : { result: "completionPending", code };
}

/**
 * The provider's redirect target. No transaction is open across the provider call:
 * 1. The state is consumed (a browser's together with its binding) and committed; it stays used whatever follows. A
 *    state that cannot be used still answers the platform that started it.
 * 2. A provider `error` ends the flow as cancelled.
 * 3. Outside any transaction, `openid-client` redeems the code with the stored verifier and validates the ID token
 *    against the stored state and nonce. Any failure of this step ends the flow as failed (see `grantFailed`).
 * 4. The purpose's write runs in its own transaction: a browser's `link` adds the identity to the state's user and,
 *    after its commit, sends the account's address a notice through `noticeMailer`; a browser's `reauthenticate` marks
 *    the state's session; an app's `link` and `reauthenticate` store the identity for `finishExternalSignIn` and answer
 *    a completion code; a `signIn` issues a web session for the identity's user, or for an app a handoff code; an
 *    `acceptInvitation` creates the invited account, then signs it in the same way.
 */
export async function completeExternalSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  noticeMailer: ExternalIdentityNoticeMailer,
  input: CompleteExternalSignInInput,
): Promise<ExternalSignInCompletion> {
  const state = input.callbackUrl.searchParams.get("state");
  if (state === null) return { platform: "web", outcome: failed("state_missing") };
  const consumed = await withTransaction(pool, (client) =>
    consumeExternalSignInState(client, { state, browserBinding: input.browserBinding }),
  );
  if (consumed === null) {
    const platform = await withTransaction(pool, (client) => findExternalSignInStatePlatform(client, state));
    return { platform: platform ?? "web", outcome: failed("state_unusable") };
  }
  return {
    platform: consumed.platform,
    outcome: await completeConsumed(pool, providers, noticeMailer, input, state, consumed),
  };
}

async function completeConsumed(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  noticeMailer: ExternalIdentityNoticeMailer,
  input: CompleteExternalSignInInput,
  state: string,
  consumed: ConsumedExternalSignInState,
): Promise<ExternalSignInOutcome> {
  if (input.callbackUrl.searchParams.has("error")) return { result: "external_sign_in_cancelled" };

  let identity: VerifiedIdentity;
  try {
    const configuration = await providers.configuration(consumed.provider);
    // `openid-client` sends the URL without its query as the grant's `redirect_uri`, which must be the one the
    // authorization request named.
    const grantUrl = consumed.provider === "apple" ? new URL(input.formPostRedirectUri) : new URL(input.callbackUrl);
    grantUrl.search = input.callbackUrl.search;
    const tokens = await oidc.authorizationCodeGrant(configuration, grantUrl, {
      pkceCodeVerifier: consumed.codeVerifier,
      expectedState: state,
      expectedNonce: consumed.nonce,
      // Requires the ID token's `auth_time` and refuses one older than the window.
      ...(consumed.purpose === "reauthenticate" ? { maxAge: REAUTHENTICATION_WINDOW_SECONDS } : {}),
    });
    const claims = tokens.claims();
    // `openid-client` already rejects a response without an ID token (`OAUTH_INVALID_RESPONSE`, see
    // externalSignInActions.test.ts); this only narrows the type.
    if (!claims) throw new Error("The token response carries no ID token");
    identity = {
      issuer: claims.iss,
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email : null,
      name: displayNameClaim(claims.name),
      refreshToken:
        consumed.provider === "apple" && tokens.refresh_token !== undefined
          ? { clientId: configuration.clientMetadata().client_id, token: tokens.refresh_token }
          : null,
    };
  } catch (err) {
    return grantFailed(err);
  }

  if (consumed.purpose === "link" || consumed.purpose === "reauthenticate") {
    if (consumed.platform !== "web") return storeCompletion(pool, consumed, identity);
    return consumed.purpose === "link"
      ? linkIdentity(pool, noticeMailer, consumed, identity)
      : reauthenticate(pool, consumed, identity);
  }
  if (consumed.purpose === "acceptInvitation") {
    const accepted = await acceptInvitationWithIdentity(pool, consumed, identity);
    if (!("tenantId" in accepted)) return accepted;
    await provisionInvitedAccount(pool, accepted);
    await keepInvitedAccountRefreshToken(pool, accepted, identity);
    if (consumed.platform !== "web") return issueHandoff(pool, identity, consumed);
    const session = await signIn(pool, identity, input);
    return session.result === "signedIn" ? { result: "invitationAccepted", token: session.token } : session;
  }
  return consumed.platform === "web" ? signIn(pool, identity, input) : issueHandoff(pool, identity, consumed);
}

/**
 * Creates the invited account for an external identity in one transaction, as `acceptInvitation` does with a
 * password: the invitation locked usable (`FOR UPDATE`, so of two concurrent acceptances the waiter is refused), the
 * tenant and the `member` with the invitation's address and no password, the identity, the invitation marked
 * accepted. The provider's email never becomes the account's. An identity linked to any account is refused by the
 * identity's unique index, which rolls the account back.
 */
async function acceptInvitationWithIdentity(
  pool: Pool,
  state: {
    provider: ExternalSignInProvider;
    inviteId: string;
    displayName: string | null;
    providerName: string | null;
  },
  identity: VerifiedIdentity,
): Promise<(InvitedAccount & { identityId: string }) | ExternalSignInOutcome> {
  try {
    const accepted = await withTransaction(pool, async (client) => {
      const invite = await lockUsableInviteById(client, state.inviteId);
      if (!invite) return null;
      const account = await createInvitedAccount(client, {
        invite,
        passwordHash: null,
        // The invitee's own choice, then the name Apple posted with its first authorization, then the token's.
        displayName: state.displayName ?? state.providerName ?? identity.name,
      });
      const identityId = await insertExternalIdentity(client, {
        userId: account.user.id,
        provider: state.provider,
        issuer: identity.issuer,
        subject: identity.subject,
        emailAtProvider: identity.email,
      });
      return { ...account, identityId };
    });
    return accepted ?? failed("invitation_unusable");
  } catch (err) {
    if (err instanceof ExternalIdentityInUseError) return { result: "external_identity_in_use" };
    // `createInvitedAccount`: the invitation's address already has an account.
    if (err instanceof NotFoundError) return failed("invitation_unusable");
    throw err;
  }
}

/**
 * Stores the Apple refresh token of an invited account's identity once the tenant is provisioned (active), in its own
 * transaction in the new tenant's scope: the acceptance's transaction ran before the tenant had a scope to seal in. The
 * user and tenant rows are locked first (`lockUserTenantBinding`), so a deletion of the new tenant waits, and nothing is
 * stored once the tenant is no longer active. A failure here fails the completion after the account was created; the
 * account stays, without a token to revoke.
 */
async function keepInvitedAccountRefreshToken(
  pool: Pool,
  account: InvitedAccount & { identityId: string },
  identity: VerifiedIdentity,
): Promise<void> {
  const refreshToken = identity.refreshToken;
  if (refreshToken === null) return;
  const stored = await runInTenant(account.tenantId, () =>
    withTransaction(pool, async (client) => {
      const binding = await lockUserTenantBinding(client, account.user.id);
      if (binding?.status !== "active") return false;
      return storeAppleRefreshToken(client, { identityId: account.identityId, userId: account.user.id, refreshToken });
    }),
  );
  if (!stored) logger.warn({ reason: "tenant_or_identity_gone" }, "apple_refresh_token_not_stored");
}

/** The app's own Sign in with Apple sheet starts with the state's identity and owner, as an app's redirect does. */
export type StartAppleNativeSignInInput = ExternalSignInStartOwner & {
  platform: AppleNativeSignInPlatform;
  handoffChallenge: string;
};

/**
 * Starts the app's own Sign in with Apple sheet: the same state an app's redirect flow stores (owner, Apple, the
 * platform and the S256 challenge of the app's verifier), but no authorization URL. The app passes `nonce` to the sheet,
 * so the identity token it gets back is bound to this state; `state` names it when the app completes. Unavailable
 * without the app's bundle id (`ExternalProviderUnavailableError`).
 */
export async function startAppleNativeSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  input: StartAppleNativeSignInInput,
): Promise<{ state: string; nonce: string }> {
  if (!providers.isNativeAppleAvailable()) throw new ExternalProviderUnavailableError();
  const owner = await stateOwner(pool, input);
  const created = await withTransaction(pool, (tx) =>
    createExternalSignInState(tx, {
      ...owner,
      platform: input.platform,
      handoffChallenge: input.handoffChallenge,
      provider: "apple",
    }),
  );
  return { state: created.state, nonce: created.nonce };
}

export interface CompleteAppleNativeSignInInput extends AppleNativeAnswer {
  state: string;
  /** The verifier whose S256 challenge the start stored. */
  handoffVerifier: string;
  platform: AppleNativeSignInPlatform;
  /** The sheet's name from a first authorization, already normalized; names an account an invitation creates. */
  fullName: string | null;
  userAgent: string | null;
  /** Already validated, as for the password login of the same platform. */
  device: LoginDevice;
}

/** A sign-in and an invitation acceptance answer the new session of the request's platform, as the handoff does. */
export type AppleNativeSignInOutcome =
  | { result: "linked" }
  | { result: "reauthenticated" }
  | ({ result: "signedIn" } & ExchangedExternalSignInHandoff)
  | { result: ExternalSignInFailure };

/** What a request that writes a link or a re-authentication itself answers, or the refusal of its write. */
export type ExternalSignInWriteOutcome = Exclude<AppleNativeSignInOutcome, { result: "signedIn" }>;

/** The shared purposes' outcomes a request can see: never a web session, a handoff or a pending completion. */
function writeOutcome(outcome: ExternalSignInOutcome): ExternalSignInWriteOutcome {
  if (
    outcome.result === "signedIn" ||
    outcome.result === "invitationAccepted" ||
    outcome.result === "handoff" ||
    outcome.result === "completionPending"
  ) {
    throw new Error(`The request got a ${outcome.result} outcome`);
  }
  return { result: outcome.result };
}

/**
 * Completes the app's own Sign in with Apple sheet. No transaction is open across Apple's calls:
 * 1. The state is consumed only with the platform and the S256 of `handoffVerifier` (`consumeNativeAppleSignInState`)
 *    and committed; a wrong verifier or platform leaves it unused.
 * 2. `verifyAppleNativeAnswer` checks the identity token (its `nonce` must be the state's; a `reauthenticate` also needs
 *    an `auth_time` at most `REAUTHENTICATION_WINDOW_SECONDS` old) and redeems the code.
 * 3. The purpose's write runs as the shared callback's does: a `link` adds the identity and tells the account's address,
 *    a `reauthenticate` marks the state's session, a `signIn` issues a session of the request's platform for the
 *    identity's user, an `acceptInvitation` creates the invited account (named by the start, else by `fullName`), then
 *    signs it in the same way.
 * A refusal answers the shared callback's codes.
 */
export async function completeAppleNativeSignIn(
  pool: Pool,
  providers: ExternalIdentityProviderRegistry,
  noticeMailer: ExternalIdentityNoticeMailer,
  input: CompleteAppleNativeSignInInput,
): Promise<AppleNativeSignInOutcome> {
  if (!providers.isNativeAppleAvailable()) return failed("native_apple_unavailable");
  const consumed = await withTransaction(pool, (client) =>
    consumeNativeAppleSignInState(client, {
      state: input.state,
      platform: input.platform,
      handoffChallenge: handoffChallengeOf(input.handoffVerifier),
    }),
  );
  if (consumed === null) return failed("state_unusable");

  let verified: Awaited<ReturnType<typeof verifyAppleNativeAnswer>>;
  try {
    verified = await verifyAppleNativeAnswer(await providers.nativeAppleConfiguration(), {
      identityToken: input.identityToken,
      authorizationCode: input.authorizationCode,
      nonce: consumed.nonce,
      ...(consumed.purpose === "reauthenticate" ? { maxAuthAgeSeconds: REAUTHENTICATION_WINDOW_SECONDS } : {}),
    });
  } catch (err) {
    // A failed discovery of Apple; only the error's name is logged.
    logger.error({ errorName: err instanceof Error ? err.name : typeof err }, "apple_native_discovery_failed");
    return { result: "external_sign_in_failed" };
  }
  if (verified === null) return { result: "external_sign_in_failed" };
  const identity: VerifiedIdentity = { ...verified, name: null };

  if (consumed.purpose === "link") return writeOutcome(await linkIdentity(pool, noticeMailer, consumed, identity));
  if (consumed.purpose === "reauthenticate") return writeOutcome(await reauthenticate(pool, consumed, identity));
  if (consumed.purpose === "acceptInvitation") {
    const accepted = await acceptInvitationWithIdentity(pool, { ...consumed, providerName: input.fullName }, identity);
    if (!("tenantId" in accepted)) return writeOutcome(accepted);
    await provisionInvitedAccount(pool, accepted);
    await keepInvitedAccountRefreshToken(pool, accepted, identity);
  }
  return issueAppSession(pool, identity, input);
}

export interface FinishExternalSignInInput {
  /** The code the callback's redirect carried to the app. */
  completion: string;
  /** The verifier whose S256 challenge the start stored. */
  handoffVerifier: string;
  platform: NativeExternalSignInPlatform;
  /** The authenticated session that started the flow. */
  userId: string;
  sessionId: string;
}

/**
 * Writes the link or the re-authentication an app's callback verified. The completion is deleted in one guarded
 * statement (code, platform, the S256 of `handoffVerifier`, user, session) and committed: another verifier, user or
 * session leaves it as it was, and a code redeems once. The write then runs as a browser's callback does it: a `link`
 * adds the identity and tells the account's address, a `reauthenticate` marks the session. A refusal answers the shared
 * callback's codes.
 */
export async function finishExternalSignIn(
  pool: Pool,
  noticeMailer: ExternalIdentityNoticeMailer,
  input: FinishExternalSignInInput,
): Promise<ExternalSignInWriteOutcome> {
  const tenantId = await tenantIdOfUser(pool, input.userId);
  if (tenantId === null) return failed("session_or_tenant_inactive");
  const completion = await runInTenant(tenantId, () =>
    withTransaction(pool, (client) =>
      consumeExternalSignInCompletion(client, {
        code: input.completion,
        verifier: input.handoffVerifier,
        platform: input.platform,
        userId: input.userId,
        sessionId: input.sessionId,
      }),
    ),
  );
  if (completion === null) return failed("completion_unusable");
  const identity: VerifiedIdentity = {
    issuer: completion.issuer,
    subject: completion.subject,
    email: completion.email,
    name: null,
    refreshToken: completion.refreshToken,
  };
  return writeOutcome(
    completion.purpose === "link"
      ? await linkIdentity(
          pool,
          noticeMailer,
          { provider: completion.provider, userId: input.userId, sessionId: input.sessionId },
          identity,
        )
      : await reauthenticate(pool, input, identity),
  );
}

/**
 * A session of the app's platform for the identity's user, as `signIn` issues a browser's: the identity read without a
 * lock, `issueSession`, then the identity's `last_used_at` written by an `UPDATE` matching its row (an identity
 * unlinked in between rolls the session back).
 */
async function issueAppSession(
  pool: Pool,
  identity: VerifiedIdentity,
  input: { platform: NativeExternalSignInPlatform; userAgent: string | null; device: LoginDevice },
): Promise<AppleNativeSignInOutcome> {
  try {
    return await withTransaction(pool, async (client) => {
      const linked = await findExternalIdentity(client, identity);
      if (!linked) return refused("identity_unknown");
      const issued = await issueSession(client, {
        userId: linked.userId,
        platform: input.platform,
        userAgent: input.userAgent,
        device: input.device,
      });
      if (!issued) return refused("tenant_inactive");
      if (!(await markExternalIdentityUsed(client, linked))) throw new IdentityUnlinkedError();
      const user = await getUserById(client, linked.userId);
      // `issueSession` locked this user's row, so it exists.
      if (!user) throw new Error("The signed-in user is missing under its own lock");
      const { passwordHash: _passwordHash, ...publicUser } = user;
      return { result: "signedIn", token: issued.token, session: issued.session, user: publicUser, role: issued.role };
    });
  } catch (err) {
    if (err instanceof IdentityUnlinkedError) return refused("identity_unlinked");
    throw err;
  }
}

export interface ExchangeExternalSignInHandoffInput {
  handoff: string;
  handoffVerifier: string;
  platform: NativeExternalSignInPlatform;
  userAgent: string | null;
  /** Already validated, as for the password login of the same platform. */
  device: LoginDevice;
}

export interface ExchangedExternalSignInHandoff {
  token: string;
  session: SessionRow;
  user: Omit<UserRow, "passwordHash">;
  role: UserRole;
}

function handoffRefused(reason: string): null {
  logger.info({ reason }, "external_sign_in_handoff_refused");
  return null;
}

/**
 * Redeems an app's handoff code for a session of its platform, in one transaction: the code's user row and tenant row
 * locked first (`lockUserTenantBinding`, the order unlinking an identity uses before it deletes the identity's
 * handoffs), the guarded consume (code, platform, challenge of the verifier, unused, unexpired), `issueSession` (the
 * issuance `login` uses: tenant re-read under lock, installation replacement), and the identity's `last_used_at`. The
 * handoff's foreign key keeps its identity while the code exists, and the consume holds the handoff's row lock until
 * commit, so the identity is still there. Every refusal throws the same `UnauthorizedError`.
 */
export async function exchangeExternalSignInHandoff(
  pool: Pool,
  input: ExchangeExternalSignInHandoffInput,
): Promise<ExchangedExternalSignInHandoff> {
  const exchanged = await withTransaction(pool, async (client) => {
    const userId = await findExternalSignInHandoffUser(client, input.handoff);
    if (userId === null) return handoffRefused("handoff_unusable");
    // Before the handoff row: an unlink holding the user row deletes the handoff, and the consume then finds nothing.
    await lockUserTenantBinding(client, userId);
    const identity = await consumeExternalSignInHandoff(client, {
      code: input.handoff,
      verifier: input.handoffVerifier,
      platform: input.platform,
    });
    if (!identity) return handoffRefused("handoff_unusable");
    const issued = await issueSession(client, {
      userId: identity.userId,
      platform: input.platform,
      userAgent: input.userAgent,
      device: input.device,
    });
    if (!issued) return handoffRefused("tenant_inactive");
    if (!(await markExternalIdentityUsed(client, identity))) {
      throw new Error("A handoff's identity is missing although its foreign key holds it");
    }
    const user = await getUserById(client, identity.userId);
    // The locked tenant binding above found this user, so the row exists.
    if (!user) throw new Error("The handoff's user is missing under its own lock");
    const { passwordHash: _passwordHash, ...publicUser } = user;
    return { token: issued.token, session: issued.session, user: publicUser, role: issued.role };
  });
  if (!exchanged) throw new UnauthorizedError();
  return exchanged;
}
