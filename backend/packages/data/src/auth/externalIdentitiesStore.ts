import type { PoolClient } from "pg";
import { openSecret, sealSecret } from "@alldots/credentials";
import { getOrCreateTenantDataKey, getTenantDataKey } from "../credentials/tenantKeysStore.js";
import { assertKnownValue } from "../dbRowValidation.js";
import { ChokePointError } from "../errors.js";
import { deleteExternalSignInHandoffsOfIdentity } from "./externalSignInHandoffsStore.js";
import { EXTERNAL_SIGN_IN_PROVIDERS, type ExternalSignInProvider } from "./externalSignInStatesStore.js";

export class ExternalIdentityInUseError extends ChokePointError {
  constructor() {
    super(409, "external_identity_in_use", "This identity is linked to another account");
    this.name = "ExternalIdentityInUseError";
  }
}

export class ExternalProviderAlreadyLinkedError extends ChokePointError {
  constructor() {
    super(409, "external_provider_already_linked", "This account already has an identity of this provider");
    this.name = "ExternalProviderAlreadyLinkedError";
  }
}

function violatedUniqueIndex(err: unknown): string | null {
  if (typeof err !== "object" || err === null || !("code" in err) || err.code !== "23505") return null;
  return "constraint" in err && typeof err.constraint === "string" ? err.constraint : null;
}

export interface InsertExternalIdentityInput {
  userId: string;
  provider: ExternalSignInProvider;
  issuer: string;
  subject: string;
  emailAtProvider: string | null;
}

/**
 * The two unique indexes decide a conflicting link, so a concurrent link cannot slip past a lookup. Postgres aborts the
 * caller's transaction on either conflict, so the caller rolls it back. Answers the new identity's id.
 */
export async function insertExternalIdentity(client: PoolClient, input: InsertExternalIdentityInput): Promise<string> {
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO user_external_identities (user_id, provider, issuer, subject, email_at_provider)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [input.userId, input.provider, input.issuer, input.subject, input.emailAtProvider],
    );
    const row = rows[0];
    if (!row) throw new Error("The identity insert returned no row");
    return row.id;
  } catch (err) {
    const index = violatedUniqueIndex(err);
    if (index === "user_external_identities_issuer_subject_key") throw new ExternalIdentityInUseError();
    if (index === "user_external_identities_user_provider_key") throw new ExternalProviderAlreadyLinkedError();
    throw err;
  }
}

export interface ExternalIdentityRow {
  id: string;
  userId: string;
}

/** The identity a verified token's (`iss`, `sub`) names, read without a lock; `null` when nobody linked it. */
export async function findExternalIdentity(
  client: PoolClient,
  key: { issuer: string; subject: string },
): Promise<ExternalIdentityRow | null> {
  const { rows } = await client.query<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM user_external_identities WHERE issuer = $1 AND subject = $2",
    [key.issuer, key.subject],
  );
  const row = rows[0];
  return row ? { id: row.id, userId: row.user_id } : null;
}

/** `false` when the identity is no longer the user's. */
export async function markExternalIdentityUsed(client: PoolClient, identity: ExternalIdentityRow): Promise<boolean> {
  const { rowCount } = await client.query(
    "UPDATE user_external_identities SET last_used_at = now() WHERE id = $1 AND user_id = $2",
    [identity.id, identity.userId],
  );
  return rowCount === 1;
}

/** An identity as its user sees it among their sign-in methods. */
export interface LinkedExternalIdentity {
  id: string;
  provider: ExternalSignInProvider;
  emailAtProvider: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

/** The user's identities, oldest first. */
export async function listExternalIdentitiesForUser(
  client: PoolClient,
  userId: string,
): Promise<LinkedExternalIdentity[]> {
  const { rows } = await client.query<{
    id: string;
    provider: string;
    email_at_provider: string | null;
    created_at: Date;
    last_used_at: Date | null;
  }>(
    `SELECT id, provider, email_at_provider, created_at, last_used_at
       FROM user_external_identities
      WHERE user_id = $1
      ORDER BY created_at, id`,
    [userId],
  );
  return rows.map((row) => ({
    id: row.id,
    provider: assertKnownValue(EXTERNAL_SIGN_IN_PROVIDERS, row.provider, "user_external_identities.provider"),
    emailAtProvider: row.email_at_provider,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
  }));
}

/**
 * Deletes the identity if it is still the user's, after its handoffs, which reference it without a cascade; `false`
 * when it is not. The caller holds the user row `FOR UPDATE` (see `deleteExternalSignInHandoffsOfIdentity`).
 */
export async function deleteExternalIdentity(client: PoolClient, identity: ExternalIdentityRow): Promise<boolean> {
  await deleteExternalSignInHandoffsOfIdentity(client, identity.id);
  const { rowCount } = await client.query("DELETE FROM user_external_identities WHERE id = $1 AND user_id = $2", [
    identity.id,
    identity.userId,
  ]);
  return rowCount === 1;
}

/** A refresh token Apple issued to `clientId` (the services id of the browser flow or the app's bundle id). */
export interface AppleRefreshToken {
  clientId: string;
  token: string;
}

/** Binds a sealed refresh token to its tenant and identity, so the ciphertext opens on no other row. */
function refreshTokenAssociatedData(tenantId: string, identityId: string): Buffer {
  return Buffer.from(
    `alldots:external-identity-refresh-token:v1:${tenantId.toLowerCase()}:${identityId.toLowerCase()}`,
    "utf8",
  );
}

/**
 * Stores the refresh token on the user's Apple identity, sealed under the tenant data key (created if the tenant has
 * none). Runs in the tenant's scope, the only one that reaches `tenant_keys`, inside a transaction that holds the user
 * and tenant rows (`lockUserTenantBinding`) with the tenant active: a deletion's status change waits for its commit
 * (see docs/adr/2026-12-06-apple-refresh-tokens-defer-the-tenant-key-shred-until-revoked.md). `false` when the
 * identity is no longer the user's Apple identity.
 */
export async function storeAppleRefreshToken(
  client: PoolClient,
  input: { identityId: string; userId: string; refreshToken: AppleRefreshToken },
): Promise<boolean> {
  const key = await getOrCreateTenantDataKey(client);
  const sealed = await sealSecret(
    input.refreshToken.token,
    key.dataKey,
    refreshTokenAssociatedData(key.tenantId, input.identityId),
  );
  const { rowCount } = await client.query(
    `UPDATE user_external_identities
        SET refresh_token_ciphertext = $3, refresh_token_nonce = $4, refresh_token_client_id = $5
      WHERE id = $1 AND user_id = $2 AND provider = 'apple'`,
    [input.identityId, input.userId, sealed.ciphertext, sealed.nonce, input.refreshToken.clientId],
  );
  return rowCount === 1;
}

/** A stored Apple refresh token, opened, with the identity that holds it. */
export interface StoredAppleRefreshToken extends AppleRefreshToken {
  identityId: string;
}

/**
 * Every Apple refresh token the identities of `tenantId`'s users hold, opened with the tenant data key, oldest identity
 * first. Runs in the tenant's scope. Throws when tokens are stored but the tenant has no key: they can never be opened
 * again, which the deferred shred is meant to rule out.
 */
export async function listTenantAppleRefreshTokens(
  client: PoolClient,
  tenantId: string,
): Promise<StoredAppleRefreshToken[]> {
  const { rows } = await client.query<{
    id: string;
    refresh_token_ciphertext: Buffer;
    refresh_token_nonce: Buffer;
    refresh_token_client_id: string;
  }>(
    `SELECT i.id, i.refresh_token_ciphertext, i.refresh_token_nonce, i.refresh_token_client_id
       FROM user_external_identities i
       JOIN users u ON u.id = i.user_id
      WHERE u.tenant_id = $1 AND i.refresh_token_ciphertext IS NOT NULL
      ORDER BY i.created_at, i.id`,
    [tenantId],
  );
  if (rows.length === 0) return [];
  const key = await getTenantDataKey(client);
  if (key?.tenantId !== tenantId) {
    throw new Error("Apple refresh tokens are stored, but the tenant's data key is gone");
  }
  const tokens: StoredAppleRefreshToken[] = [];
  for (const row of rows) {
    const token = await openSecret(
      { ciphertext: row.refresh_token_ciphertext, nonce: row.refresh_token_nonce },
      key.dataKey,
      refreshTokenAssociatedData(tenantId, row.id),
    );
    tokens.push({ identityId: row.id, clientId: row.refresh_token_client_id, token: token.toString("utf8") });
  }
  return tokens;
}

/**
 * Forgets an identity's refresh token once Apple revoked it. `false` when the identity no longer holds one (cleared or
 * deleted since it was read), which is not an error: the token was revoked either way.
 */
export async function clearAppleRefreshToken(client: PoolClient, identityId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `UPDATE user_external_identities
        SET refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_client_id = NULL
      WHERE id = $1 AND refresh_token_ciphertext IS NOT NULL`,
    [identityId],
  );
  return rowCount === 1;
}
