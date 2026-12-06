import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import type { Queryable } from "../db/pool.js";
import type { ExternalIdentityRow } from "./externalIdentitiesStore.js";
import type { NativeExternalSignInPlatform } from "./externalSignInStatesStore.js";
import { hashToken } from "./token.js";

const HANDOFF_CODE_BYTES = 32;

/** The PKCE S256 transform (RFC 7636 §4.2) an app applies to its handoff verifier. */
export function handoffChallengeOf(verifier: string): string {
  return createHash("sha256").update(verifier, "utf8").digest("base64url");
}

export interface CreateExternalSignInHandoffInput {
  identity: ExternalIdentityRow;
  platform: NativeExternalSignInPlatform;
  /** The challenge the app sent when it started; only the matching verifier redeems the code. */
  handoffChallenge: string;
}

/**
 * Stores the SHA-256 of a new one-time code for the identity's user and returns the code, valid for two minutes. The
 * identity row is read `FOR KEY SHARE` by the insert itself: `null`, writing nothing, when it is no longer the user's.
 */
export async function createExternalSignInHandoff(
  client: PoolClient,
  input: CreateExternalSignInHandoffInput,
): Promise<string | null> {
  const code = randomBytes(HANDOFF_CODE_BYTES).toString("base64url");
  const { rowCount } = await client.query(
    `INSERT INTO external_sign_in_handoffs (code_hash, handoff_challenge, platform, user_id, identity_id)
     SELECT $1, $2, $3, user_id, id
       FROM user_external_identities
      WHERE id = $4 AND user_id = $5
        FOR KEY SHARE`,
    [hashToken(code), input.handoffChallenge, input.platform, input.identity.id, input.identity.userId],
  );
  return rowCount === 1 ? code : null;
}

/**
 * Marks the handoff used in one guarded statement (code hash, platform, challenge of the verifier, unused, unexpired),
 * so a code redeems at most once. `null` does not say which condition failed.
 */
export async function consumeExternalSignInHandoff(
  client: Queryable,
  input: { code: string; verifier: string; platform: NativeExternalSignInPlatform },
): Promise<ExternalIdentityRow | null> {
  const { rows, rowCount } = await client.query<{ identity_id: string; user_id: string }>(
    `UPDATE external_sign_in_handoffs
        SET used_at = now()
      WHERE code_hash = $1 AND platform = $2 AND handoff_challenge = $3 AND used_at IS NULL AND expires_at > now()
      RETURNING identity_id, user_id`,
    [hashToken(input.code), input.platform, handoffChallengeOf(input.verifier)],
  );
  // Zero rows is the refusal; the unique code hash allows no more than one.
  const row = rowCount === 1 ? rows[0] : undefined;
  return row ? { id: row.identity_id, userId: row.user_id } : null;
}

/** Deletes handoffs that expired over an hour ago, used or not. */
export async function deleteExpiredExternalSignInHandoffs(client: Queryable): Promise<number> {
  const { rowCount } = await client.query(
    `DELETE FROM external_sign_in_handoffs WHERE expires_at < now() - interval '1 hour'`,
  );
  return rowCount ?? 0;
}
