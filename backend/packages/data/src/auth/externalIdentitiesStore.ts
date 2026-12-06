import type { PoolClient } from "pg";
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
 * caller's transaction on either conflict, so the caller rolls it back.
 */
export async function insertExternalIdentity(client: PoolClient, input: InsertExternalIdentityInput): Promise<void> {
  try {
    await client.query(
      `INSERT INTO user_external_identities (user_id, provider, issuer, subject, email_at_provider)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.userId, input.provider, input.issuer, input.subject, input.emailAtProvider],
    );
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
