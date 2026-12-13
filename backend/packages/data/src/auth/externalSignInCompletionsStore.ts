import { openSecret, sealSecret } from "@alldots/credentials";
import { getOrCreateTenantDataKey, getTenantDataKey } from "../credentials/tenantKeysStore.js";
import type { Queryable } from "../db/pool.js";
import { assertKnownValue } from "../dbRowValidation.js";
import type { AppleRefreshToken } from "./externalIdentitiesStore.js";
import {
  EXTERNAL_SIGN_IN_PROVIDERS,
  type ExternalSignInProvider,
  type NativeExternalSignInPlatform,
} from "./externalSignInStatesStore.js";
import { handoffChallengeOf } from "./externalSignInHandoffsStore.js";
import { generateOpaqueToken, hashToken } from "./token.js";

const COMPLETION_PURPOSES = ["link", "reauthenticate"] as const;
type CompletionPurpose = (typeof COMPLETION_PURPOSES)[number];

export interface CreateExternalSignInCompletionInput {
  purpose: CompletionPurpose;
  provider: ExternalSignInProvider;
  platform: NativeExternalSignInPlatform;
  /** The challenge the app sent when it started; only the matching verifier redeems the code. */
  handoffChallenge: string;
  userId: string;
  sessionId: string;
  identity: { issuer: string; subject: string; email: string | null };
  /** Apple's refresh token of the exchange; only a `link` keeps one. */
  refreshToken: AppleRefreshToken | null;
}

/** Binds a sealed refresh token to its tenant and completion, so the ciphertext opens on no other row. */
function refreshTokenAssociatedData(tenantId: string, codeHash: string): Buffer {
  return Buffer.from(
    `alldots:external-sign-in-completion-refresh-token:v1:${tenantId.toLowerCase()}:${codeHash}`,
    "utf8",
  );
}

/**
 * Stores a verified identity for the state's user and session, to be written by whoever redeems the returned one-time
 * code with the state's verifier; valid for two minutes. Only the SHA-256 of the code is stored. An Apple refresh token
 * is sealed under the tenant data key (created if the tenant has none), so the caller runs in the user's tenant scope
 * with the user and tenant rows locked and the tenant active.
 */
export async function createExternalSignInCompletion(
  client: Queryable,
  input: CreateExternalSignInCompletionInput,
): Promise<string> {
  const { token: code, tokenHash: codeHash } = generateOpaqueToken();
  let sealed: { ciphertext: Buffer; nonce: Buffer; clientId: string } | null = null;
  if (input.refreshToken !== null) {
    const key = await getOrCreateTenantDataKey(client);
    const secret = await sealSecret(
      input.refreshToken.token,
      key.dataKey,
      refreshTokenAssociatedData(key.tenantId, codeHash),
    );
    sealed = { ciphertext: secret.ciphertext, nonce: secret.nonce, clientId: input.refreshToken.clientId };
  }
  await client.query(
    `INSERT INTO external_sign_in_completions
       (code_hash, purpose, provider, platform, handoff_challenge, user_id, session_id, issuer, subject,
        email_at_provider, refresh_token_ciphertext, refresh_token_nonce, refresh_token_client_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      codeHash,
      input.purpose,
      input.provider,
      input.platform,
      input.handoffChallenge,
      input.userId,
      input.sessionId,
      input.identity.issuer,
      input.identity.subject,
      input.identity.email,
      sealed?.ciphertext ?? null,
      sealed?.nonce ?? null,
      sealed?.clientId ?? null,
    ],
  );
  return code;
}

export interface ConsumedExternalSignInCompletion {
  purpose: CompletionPurpose;
  provider: ExternalSignInProvider;
  issuer: string;
  subject: string;
  email: string | null;
  refreshToken: AppleRefreshToken | null;
}

interface ExternalSignInCompletionRow {
  purpose: string;
  provider: string;
  issuer: string;
  subject: string;
  email_at_provider: string | null;
  refresh_token_ciphertext: Buffer | null;
  refresh_token_nonce: Buffer | null;
  refresh_token_client_id: string | null;
}

/**
 * Deletes the completion in one guarded statement (code hash, platform, challenge of the verifier, user, session,
 * unexpired), so a code redeems at most once and only for the session that started the flow. A refresh token is opened
 * with the tenant data key, so the caller runs in the user's tenant scope. `null` does not say which condition failed.
 */
export async function consumeExternalSignInCompletion(
  client: Queryable,
  input: {
    code: string;
    verifier: string;
    platform: NativeExternalSignInPlatform;
    userId: string;
    sessionId: string;
  },
): Promise<ConsumedExternalSignInCompletion | null> {
  const codeHash = hashToken(input.code);
  const { rows, rowCount } = await client.query<ExternalSignInCompletionRow>(
    `DELETE FROM external_sign_in_completions
      WHERE code_hash = $1 AND platform = $2 AND handoff_challenge = $3 AND user_id = $4 AND session_id = $5
        AND expires_at > now()
      RETURNING purpose, provider, issuer, subject, email_at_provider, refresh_token_ciphertext,
                refresh_token_nonce, refresh_token_client_id`,
    [codeHash, input.platform, handoffChallengeOf(input.verifier), input.userId, input.sessionId],
  );
  // Zero rows is the refusal; the unique code hash allows no more than one.
  const row = rowCount === 1 ? rows[0] : undefined;
  if (!row) return null;
  let refreshToken: AppleRefreshToken | null = null;
  if (
    row.refresh_token_ciphertext !== null &&
    row.refresh_token_nonce !== null &&
    row.refresh_token_client_id !== null
  ) {
    const key = await getTenantDataKey(client);
    if (key === null) throw new Error("A completion holds a sealed refresh token, but the tenant's data key is gone");
    const secret = await openSecret(
      { ciphertext: row.refresh_token_ciphertext, nonce: row.refresh_token_nonce },
      key.dataKey,
      refreshTokenAssociatedData(key.tenantId, codeHash),
    );
    refreshToken = { clientId: row.refresh_token_client_id, token: secret.toString("utf8") };
  }
  return {
    purpose: assertKnownValue(COMPLETION_PURPOSES, row.purpose, "external_sign_in_completions.purpose"),
    provider: assertKnownValue(EXTERNAL_SIGN_IN_PROVIDERS, row.provider, "external_sign_in_completions.provider"),
    issuer: row.issuer,
    subject: row.subject,
    email: row.email_at_provider,
    refreshToken,
  };
}

/** Deletes completions that expired, redeemed or not, and returns how many. */
export async function deleteExpiredExternalSignInCompletions(client: Queryable): Promise<number> {
  const { rowCount } = await client.query("DELETE FROM external_sign_in_completions WHERE expires_at < now()");
  return rowCount ?? 0;
}
