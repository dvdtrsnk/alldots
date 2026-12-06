import type { PoolClient } from "pg";
import { ChokePointError } from "../errors.js";
import type { ExternalSignInProvider } from "./externalSignInStatesStore.js";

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
