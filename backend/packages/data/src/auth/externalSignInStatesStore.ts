import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction, type Queryable } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { deleteExpiredExternalSignInCompletions } from "./externalSignInCompletionsStore.js";
import { deleteExpiredExternalSignInHandoffs } from "./externalSignInHandoffsStore.js";
import { hashToken } from "./token.js";

export const EXTERNAL_SIGN_IN_PROVIDERS = ["google", "microsoft", "apple"] as const;
export type ExternalSignInProvider = (typeof EXTERNAL_SIGN_IN_PROVIDERS)[number];

export const EXTERNAL_SIGN_IN_PURPOSES = ["link", "signIn", "acceptInvitation", "reauthenticate"] as const;
export type ExternalSignInPurpose = (typeof EXTERNAL_SIGN_IN_PURPOSES)[number];

export const EXTERNAL_SIGN_IN_PLATFORMS = ["web", "ios", "macos", "android"] as const;
export type ExternalSignInPlatform = (typeof EXTERNAL_SIGN_IN_PLATFORMS)[number];
/** The platforms that redeem a handoff instead of a browser cookie. */
export const NATIVE_EXTERNAL_SIGN_IN_PLATFORMS = [
  "ios",
  "macos",
  "android",
] as const satisfies readonly ExternalSignInPlatform[];
export type NativeExternalSignInPlatform = (typeof NATIVE_EXTERNAL_SIGN_IN_PLATFORMS)[number];
/** The platforms with Apple's own Sign in with Apple sheet; Android signs in with Apple through the redirect. */
export const APPLE_NATIVE_SIGN_IN_PLATFORMS = [
  "ios",
  "macos",
] as const satisfies readonly NativeExternalSignInPlatform[];
export type AppleNativeSignInPlatform = (typeof APPLE_NATIVE_SIGN_IN_PLATFORMS)[number];

const RANDOM_BYTES = 32;

function randomValue(): string {
  return randomBytes(RANDOM_BYTES).toString("base64url");
}

/**
 * A `link` and a `reauthenticate` belong to the signed-in user and session that started them; a `signIn` to nobody yet;
 * an `acceptInvitation` to the invitation it accepts, with the display name the invitee chose (already normalized).
 */
export type ExternalSignInStateOwner =
  | { purpose: "link" | "reauthenticate"; userId: string; sessionId: string }
  | { purpose: "signIn" }
  | { purpose: "acceptInvitation"; inviteId: string; displayName: string | null };

/**
 * A browser is bound through a cookie; an app through the S256 challenge of a verifier only it holds, which it presents
 * again when it redeems the handoff.
 */
export type ExternalSignInStateClient =
  { platform: "web" } | { platform: NativeExternalSignInPlatform; handoffChallenge: string };

export type CreateExternalSignInStateInput = ExternalSignInStateOwner &
  ExternalSignInStateClient & {
    provider: ExternalSignInProvider;
  };

export interface CreatedExternalSignInState {
  /** Sent to the provider as `state`. */
  state: string;
  /** Sent to the provider as `nonce`; the ID token must carry it back. */
  nonce: string;
  codeChallenge: string;
  /** Goes to the starting browser in an `httpOnly` cookie; the callback must present it again. `null` for an app. */
  browserBinding: string | null;
}

/**
 * Only the hashes of `state` and of the browser binding are stored. The PKCE verifier is stored as it is: it is single
 * use, expires with the state, and is useless without the authorization code the provider sends to the browser.
 */
export async function createExternalSignInState(
  client: Queryable,
  input: CreateExternalSignInStateInput,
): Promise<CreatedExternalSignInState> {
  const state = randomValue();
  const nonce = randomValue();
  const codeVerifier = randomValue();
  const browserBinding = input.platform === "web" ? randomValue() : null;
  await client.query(
    `INSERT INTO external_sign_in_states
       (purpose, provider, platform, state_hash, nonce, code_verifier, browser_binding_hash, handoff_challenge,
        user_id, session_id, invite_id, display_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      input.purpose,
      input.provider,
      input.platform,
      hashToken(state),
      nonce,
      codeVerifier,
      browserBinding === null ? null : hashToken(browserBinding),
      input.platform === "web" ? null : input.handoffChallenge,
      input.purpose === "link" || input.purpose === "reauthenticate" ? input.userId : null,
      input.purpose === "link" || input.purpose === "reauthenticate" ? input.sessionId : null,
      input.purpose === "acceptInvitation" ? input.inviteId : null,
      input.purpose === "acceptInvitation" ? input.displayName : null,
    ],
  );
  return {
    state,
    nonce,
    codeChallenge: createHash("sha256").update(codeVerifier, "utf8").digest("base64url"),
    browserBinding,
  };
}

export type ConsumedExternalSignInState = ExternalSignInStateOwner &
  ExternalSignInStateClient & {
    provider: ExternalSignInProvider;
    nonce: string;
    codeVerifier: string;
    /** The name Apple's form post carried (see `recordExternalSignInProviderName`); `null` for every other answer. */
    providerName: string | null;
  };

/**
 * Marks the state used in one guarded statement (state hash, unused, unexpired, and for a `web` state its binding
 * hash), so two racing callbacks succeed at most once. An app's state is found by `state` alone, so whoever completes
 * its authorization URL reaches the callback: for a sign-in the app's verifier protects the handoff code the callback
 * hands back, and for a link or a re-authentication the callback stores a completion only the verifier redeems. A `web`
 * state is never found without its binding. `null` does not say which condition failed.
 */
export async function consumeExternalSignInState(
  client: Queryable,
  input: { state: string; browserBinding: string | null },
): Promise<ConsumedExternalSignInState | null> {
  const { rows, rowCount } = await client.query<ExternalSignInStateRow>(
    `UPDATE external_sign_in_states
        SET used_at = now()
      WHERE state_hash = $1
        AND (platform <> 'web' OR browser_binding_hash = $2)
        AND used_at IS NULL
        AND expires_at > now()
      RETURNING ${CONSUMED_COLUMNS}`,
    [hashToken(input.state), input.browserBinding === null ? null : hashToken(input.browserBinding)],
  );
  // Zero rows is the refusal; the unique state hash allows no more than one.
  const row = rowCount === 1 ? rows[0] : undefined;
  return row ? toConsumedState(row) : null;
}

/**
 * Marks an app's Apple state used for the app's own Sign in with Apple sheet, in one guarded statement: state hash,
 * Apple, the platform, the S256 `handoffChallenge` of the verifier the app presents, unused, unexpired. A wrong verifier
 * or platform leaves the state as it was. `null` does not say which condition failed.
 */
export async function consumeNativeAppleSignInState(
  client: Queryable,
  input: { state: string; platform: AppleNativeSignInPlatform; handoffChallenge: string },
): Promise<ConsumedExternalSignInState | null> {
  const { rows, rowCount } = await client.query<ExternalSignInStateRow>(
    `UPDATE external_sign_in_states
        SET used_at = now()
      WHERE state_hash = $1
        AND provider = 'apple'
        AND platform = $2
        AND handoff_challenge = $3
        AND used_at IS NULL
        AND expires_at > now()
      RETURNING ${CONSUMED_COLUMNS}`,
    [hashToken(input.state), input.platform, input.handoffChallenge],
  );
  const row = rowCount === 1 ? rows[0] : undefined;
  return row ? toConsumedState(row) : null;
}

interface ExternalSignInStateRow {
  purpose: string;
  provider: string;
  platform: string;
  nonce: string;
  code_verifier: string;
  handoff_challenge: string | null;
  user_id: string | null;
  session_id: string | null;
  invite_id: string | null;
  display_name: string | null;
  provider_name: string | null;
}

const CONSUMED_COLUMNS = `purpose, provider, platform, nonce, code_verifier, handoff_challenge, user_id, session_id,
                invite_id, display_name, provider_name`;

function toConsumedState(row: ExternalSignInStateRow): ConsumedExternalSignInState {
  const common = {
    ...stateClient(row.platform, row.handoff_challenge),
    provider: assertKnownValue(EXTERNAL_SIGN_IN_PROVIDERS, row.provider, "external_sign_in_states.provider"),
    nonce: row.nonce,
    codeVerifier: row.code_verifier,
    providerName: row.provider_name,
  };
  const purpose = assertKnownValue(EXTERNAL_SIGN_IN_PURPOSES, row.purpose, "external_sign_in_states.purpose");
  if (purpose === "signIn") return { purpose, ...common };
  if (purpose === "acceptInvitation") {
    if (row.invite_id === null) {
      throw new Error("An external_sign_in_states row of purpose acceptInvitation holds no invitation");
    }
    return { purpose, inviteId: row.invite_id, displayName: row.display_name, ...common };
  }
  const { user_id: userId, session_id: sessionId } = row;
  if (userId === null || sessionId === null) {
    throw new Error(`An external_sign_in_states row of purpose ${purpose} holds no user or session`);
  }
  return { purpose, userId, sessionId, ...common };
}

/**
 * Stores the person's name from Apple's form post on the open Apple state `state` names, in one guarded statement
 * (Apple, unused, unexpired). An unknown, used or expired state, or another provider's, stores it nowhere; the answer
 * says whether a state took it.
 */
export async function recordExternalSignInProviderName(
  client: Queryable,
  input: { state: string; name: string },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE external_sign_in_states
        SET provider_name = $2
      WHERE state_hash = $1 AND provider = 'apple' AND used_at IS NULL AND expires_at > now()`,
    [hashToken(input.state), input.name],
  );
  return rowCount === 1;
}

function stateClient(platform: string, handoffChallenge: string | null): ExternalSignInStateClient {
  const known = assertKnownValue(EXTERNAL_SIGN_IN_PLATFORMS, platform, "external_sign_in_states.platform");
  if (known === "web") return { platform: known };
  if (handoffChallenge === null) {
    throw new Error("An external_sign_in_states row of a native platform holds no handoff challenge");
  }
  return { platform: known, handoffChallenge };
}

/**
 * The platform of the state `state` names, used or not, so a callback that cannot use it still answers the client that
 * started it; `null` for an unknown state.
 */
export async function findExternalSignInStatePlatform(
  client: Queryable,
  state: string,
): Promise<ExternalSignInPlatform | null> {
  const { rows } = await client.query<{ platform: string }>(
    "SELECT platform FROM external_sign_in_states WHERE state_hash = $1",
    [hashToken(state)],
  );
  const row = rows[0];
  return row ? assertKnownValue(EXTERNAL_SIGN_IN_PLATFORMS, row.platform, "external_sign_in_states.platform") : null;
}

/** Deletes states and handoffs that expired over an hour ago, used or not, and completions that expired. */
export async function handleExternalSignInStatesSweepTask(
  pool: Pool,
): Promise<{ deleted: number; deletedHandoffs: number; deletedCompletions: number }> {
  return withTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      `DELETE FROM external_sign_in_states WHERE expires_at < now() - interval '1 hour'`,
    );
    return {
      deleted: rowCount ?? 0,
      deletedHandoffs: await deleteExpiredExternalSignInHandoffs(client),
      deletedCompletions: await deleteExpiredExternalSignInCompletions(client),
    };
  });
}
