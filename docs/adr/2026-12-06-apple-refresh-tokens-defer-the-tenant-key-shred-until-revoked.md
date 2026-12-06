---
status: accepted
date: 2026-12-06
area: [backend]
supersedes: []
superseded-by: null
---

# Apple refresh tokens defer the tenant key shred until they are revoked

## Context

Apple requires an app that offers Sign in with Apple and account deletion to revoke the person's Apple tokens when the
account is deleted (`POST https://appleid.apple.com/auth/revoke`). Revoking needs a token Apple issued to the client,
so the refresh token of the code exchange is kept on the identity, sealed under the tenant data key like every other
tenant secret (`docs/architecture/tenancy-and-security.md`, "Third-party secrets").

Account deletion starts in `beginTenantDeletion`, which moves the tenant to `deleting` and deletes its `tenant_keys`
row in the same transaction: the crypto-shred that makes every tenant-sealed secret unreadable at once. The tenant purge
job erases the rest later and retries a failed step. Apple's endpoint is a network call that can fail, so it belongs in
the purge, which retries, not in the deletion request's transaction. But once the key is shredded the purge can no
longer open the tokens it must revoke.

The alternatives were: revoke inside the deletion request (a network call in the transaction, no retry, a failed Apple
blocking the deletion request); seal the tokens under the master key or a second key that survives the shred (a new
key hierarchy for one value); or re-seal them somewhere at deletion start (the same, with plaintext handled twice).

## Decision

- `beginTenantDeletion` deletes the tenant's `tenant_keys` row only when no identity of the tenant's users holds an
  Apple refresh token (`user_external_identities.refresh_token_ciphertext IS NOT NULL`). Otherwise the key stays, and
  the tenant is `deleting` as before: its sessions are revoked and every route refuses it.
- The purge, in the tenant's scope and before its own `DELETE FROM tenant_keys`, opens each Apple refresh token of the
  tenant's users, revokes it at Apple with the client id it was issued to, and then clears it from its identity, one
  token at a time. A failed revocation fails the purge step; the next run revokes the tokens still stored and goes on.
  Apple's `invalid_grant` counts as revoked. Only then does the purge delete the key.
- A token is stored only while the tenant is active, under the tenant row lock that `beginTenantDeletion`'s status
  change waits for (`lockUserTenantBinding` takes `tenants` `FOR SHARE`; `transitionTenantStatus` `UPDATE`s it). So a
  token committed before the deletion is seen by the deletion's check, which runs after its status change, and no token
  is stored once the tenant is `deleting`.

## Consequences

- A tenant with an Apple identity keeps its data key from the deletion request until the purge has revoked its tokens:
  normally until the next purge run (every minute), longer while Apple cannot be reached. During that time the tenant's
  secrets stay readable by the processes that hold the master key; nothing serves the tenant any more.
- A tenant without Apple tokens is shredded at deletion start, as before.
- A token found without its key (impossible by this ordering) fails the purge step for an operator to look at, rather
  than being skipped silently.
- Another secret that must be used during the purge would follow the same rule: it defers the shred while it is
  stored, and the purge clears it before deleting the key.
