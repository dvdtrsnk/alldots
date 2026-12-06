import * as oidc from "openid-client";
import type { Pool } from "pg";
import { withTransaction } from "../db/pool.js";
import {
  clearAppleRefreshToken,
  listTenantAppleRefreshTokens,
  type AppleRefreshToken,
} from "./externalIdentitiesStore.js";
import type { ExternalIdentityProviderRegistry } from "./externalIdentityProviders.js";
import { logger } from "./logger.js";

/** Revokes a refresh token at Apple; rejects when Apple could not be told, so the caller retries. */
export interface AppleTokenRevoker {
  revokeRefreshToken(refreshToken: AppleRefreshToken): Promise<void>;
}

/** Without Apple's configuration nothing can be revoked: every revocation rejects, so a purge holding tokens retries. */
export const unconfiguredAppleTokenRevoker: AppleTokenRevoker = {
  revokeRefreshToken: () => Promise.reject(new Error("Sign in with Apple is not configured to revoke tokens")),
};

/**
 * `POST` to the `revocation_endpoint` of Apple's discovery (`https://appleid.apple.com/auth/revoke`) with
 * `token_type_hint=refresh_token`, authenticated as the client the token was issued to with the signed client secret
 * of `appleClientSecretPost`, through the registry's fetch (15-second timeout). `200` revokes; Apple's `invalid_grant`
 * says the token is no longer valid, which counts as revoked. Any other answer or a network failure rejects.
 */
export function createAppleTokenRevoker(providers: ExternalIdentityProviderRegistry): AppleTokenRevoker {
  return {
    async revokeRefreshToken(refreshToken) {
      const configuration = await providers.appleConfigurationForClient(refreshToken.clientId);
      try {
        await oidc.tokenRevocation(configuration, refreshToken.token, { token_type_hint: "refresh_token" });
      } catch (err) {
        if (err instanceof oidc.ResponseBodyError && err.error === "invalid_grant") {
          logger.info({ clientId: refreshToken.clientId }, "apple_token_already_invalid");
          return;
        }
        throw err;
      }
    },
  };
}

/**
 * The purge's revocation step, in the tenant's scope and before its data key is deleted
 * (docs/adr/2026-12-06-apple-refresh-tokens-defer-the-tenant-key-shred-until-revoked.md): every Apple refresh token of
 * the tenant's users is opened, revoked outside any transaction, then cleared from its identity, one at a time, so a
 * failure leaves only the tokens not yet revoked for the next run. The first failure rejects; a token is never logged.
 * Answers how many were revoked.
 */
export async function revokeTenantAppleRefreshTokens(
  pool: Pool,
  tenantId: string,
  revoker: AppleTokenRevoker,
): Promise<number> {
  const tokens = await withTransaction(pool, (client) => listTenantAppleRefreshTokens(client, tenantId));
  for (const stored of tokens) {
    await revoker.revokeRefreshToken({ clientId: stored.clientId, token: stored.token });
    await withTransaction(pool, (client) => clearAppleRefreshToken(client, stored.identityId));
  }
  return tokens.length;
}
