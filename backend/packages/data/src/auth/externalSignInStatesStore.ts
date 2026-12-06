import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction, type Queryable } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { hashToken } from "./token.js";

export const EXTERNAL_SIGN_IN_PROVIDERS = ["google", "microsoft"] as const;
export type ExternalSignInProvider = (typeof EXTERNAL_SIGN_IN_PROVIDERS)[number];

export const EXTERNAL_SIGN_IN_PURPOSES = ["link", "signIn"] as const;
export type ExternalSignInPurpose = (typeof EXTERNAL_SIGN_IN_PURPOSES)[number];

export const EXTERNAL_SIGN_IN_PLATFORMS = ["web"] as const;
export type ExternalSignInPlatform = (typeof EXTERNAL_SIGN_IN_PLATFORMS)[number];

const RANDOM_BYTES = 32;

function randomValue(): string {
  return randomBytes(RANDOM_BYTES).toString("base64url");
}

/** A `link` belongs to the signed-in user and session that started it; a `signIn` to nobody yet. */
export type ExternalSignInStateOwner = { purpose: "link"; userId: string; sessionId: string } | { purpose: "signIn" };

export type CreateExternalSignInStateInput = ExternalSignInStateOwner & {
  provider: ExternalSignInProvider;
  platform: ExternalSignInPlatform;
};

export interface CreatedExternalSignInState {
  /** Sent to the provider as `state`. */
  state: string;
  /** Sent to the provider as `nonce`; the ID token must carry it back. */
  nonce: string;
  codeChallenge: string;
  /** Goes to the starting browser in an `httpOnly` cookie; the callback must present it again. */
  browserBinding: string;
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
  const browserBinding = randomValue();
  await client.query(
    `INSERT INTO external_sign_in_states
       (purpose, provider, platform, state_hash, nonce, code_verifier, browser_binding_hash, user_id, session_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.purpose,
      input.provider,
      input.platform,
      hashToken(state),
      nonce,
      codeVerifier,
      hashToken(browserBinding),
      input.purpose === "link" ? input.userId : null,
      input.purpose === "link" ? input.sessionId : null,
    ],
  );
  return {
    state,
    nonce,
    codeChallenge: createHash("sha256").update(codeVerifier, "utf8").digest("base64url"),
    browserBinding,
  };
}

export type ConsumedExternalSignInState = ExternalSignInStateOwner & {
  provider: ExternalSignInProvider;
  platform: ExternalSignInPlatform;
  nonce: string;
  codeVerifier: string;
};

/**
 * Marks the state used in one guarded statement (state hash, binding hash, unused, unexpired), so two racing callbacks
 * succeed at most once. `null` does not say which condition failed.
 */
export async function consumeExternalSignInState(
  client: Queryable,
  input: { state: string; browserBinding: string },
): Promise<ConsumedExternalSignInState | null> {
  const { rows } = await client.query<{
    purpose: string;
    provider: string;
    platform: string;
    nonce: string;
    code_verifier: string;
    user_id: string | null;
    session_id: string | null;
  }>(
    `UPDATE external_sign_in_states
        SET used_at = now()
      WHERE state_hash = $1 AND browser_binding_hash = $2 AND used_at IS NULL AND expires_at > now()
      RETURNING purpose, provider, platform, nonce, code_verifier, user_id, session_id`,
    [hashToken(input.state), hashToken(input.browserBinding)],
  );
  const row = rows[0];
  if (!row) return null;
  const common = {
    provider: assertKnownValue(EXTERNAL_SIGN_IN_PROVIDERS, row.provider, "external_sign_in_states.provider"),
    platform: assertKnownValue(EXTERNAL_SIGN_IN_PLATFORMS, row.platform, "external_sign_in_states.platform"),
    nonce: row.nonce,
    codeVerifier: row.code_verifier,
  };
  const purpose = assertKnownValue(EXTERNAL_SIGN_IN_PURPOSES, row.purpose, "external_sign_in_states.purpose");
  if (purpose === "signIn") return { purpose, ...common };
  const { user_id: userId, session_id: sessionId } = row;
  if (userId === null || sessionId === null) {
    throw new Error("An external_sign_in_states row of purpose link holds no user or session");
  }
  return { purpose, userId, sessionId, ...common };
}

/** Deletes states that expired over an hour ago, used or not. */
export async function handleExternalSignInStatesSweepTask(pool: Pool): Promise<{ deleted: number }> {
  const result = await withTransaction(pool, (client) =>
    client.query(`DELETE FROM external_sign_in_states WHERE expires_at < now() - interval '1 hour'`),
  );
  return { deleted: result.rowCount ?? 0 };
}
