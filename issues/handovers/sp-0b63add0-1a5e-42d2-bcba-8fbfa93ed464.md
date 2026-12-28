# Handover: invite, accept, change and remove space members

Repository-Issue: sp-0b63add0-1a5e-42d2-bcba-8fbfa93ed464

**Table.** `space_invitations` (global, `alldots_data` only): `id`, `tenant_id`, `email`, `role` (`editor`/`viewer`), `invited_by`, `created_at`, `expires_at`, `accepted_at`, `declined_at`, `revoked_at`. A partial unique index `(tenant_id, email)` over the unresolved rows (neither accepted, declined nor revoked, expired or not) holds the one pending slot. `invited_by` is `NOT NULL` with a key to `users (id)` and the `(tenant_id, invited_by)` twin to `tenant_memberships` that the tenancy catalog requires; the twin count in `tenancyCatalog.test.ts` is now 40. It is listed in the catalog, privilege tests and `docs/operations/database-roles.md`.

**Code.**
- `tenancy/membershipsStore.ts` owns every write of `tenant_memberships` now: `lockSpaceForMembershipChange`, `lockSpaceMemberships`, `requireSpaceOwner` / `requireActiveSpaceOwner` (404 for a non-member, 403 `space_owner_required`), `setMembershipRole`, `endMembership`, `activateMembership` (insert, or reactivate a `left`/`removed` row; an `active` row is left as it is) and `listSpaceMembers`.
- `tenancy/spaceMembers.ts`: members list, role change, removal, ownership transfer, leave. Targets that are not active members are 404; the owner as a target is 409 `space_member_is_owner`; the owner leaving is 409 `space_owner_cannot_leave`.
- `tenancy/spaceInvitations.ts`: `inviteToSpace` (an upsert on the pending slot, so a new invitation of an address renews the pending one with the new role and a new 14-day term; an active member and the owner's address change nothing; the mail is queued with `runAfterCommit` only for an address with an account), pending list, revoke, the invitee's offers (space name read in the space's scope), accept, decline.
- `tenancy/updateSpace.ts`: `parseSpaceUpdate` (unknown fields and an empty update are 400) and `updateSpace`, one transaction in the space's scope; the time zone goes through `updateItemWithClient` on the System settings item.
- `tenancy/spaceInvitationMail.ts` and the `mail.spaceInvitation.*` entries of the auth catalogs (en, cs); the link is `<origin>/?page=space-invitations`. `serve.ts` wires `NodemailerSpaceInvitationMailer` next to the account invitation mailer through `AppOptions.spaceInvitationMailer`.
- `alldots-api/src/spaceMembersHandler.ts`: 12 routes, all `crossTenant`, listed in `routeMatrix/spaceMembers.ts` (tenancy `account`). `spaceInvite` is 50 a day per user. New exports go through `tenancy/provisioning.ts`, which `index.ts` now re-exports with `export *`.

**Decisions.**
- The first lock is `FOR NO KEY UPDATE` on the space's `tenants` row, not `FOR UPDATE` as the issue says. A request holds its membership `FOR SHARE` from its first statement and takes `FOR KEY SHARE` on `tenants` through the foreign key of every row it writes; a `FOR UPDATE` on `tenants` followed by the membership lock deadlocks with it. The order is otherwise the issue's: tenants row, membership rows by `user_id`, invitation rows. Decline touches only its invitation row.
- A role change, removal or transfer that names the owner is 409 `space_member_is_owner` (the issue leaves it open).
- `GET /api/space-invitations` returns `id`, `spaceName`, `inviterName` (display name, else the inviter's address), `role`, `createdAt`, `expiresAt`; the pending list of the owner returns `id`, `email`, `role`, `createdAt`, `expiresAt`. Revoke, accept, decline, remove, role change, ownership and leave answer 200 `{ ok: true }`; `PATCH /api/spaces/:spaceId` answers 200 with the space summary.

**For the next issues.**
- Deleting a space (issue 06) has to delete `space_invitations` rows before the memberships and the tenant: both keys have no cascade.
- Account deletion: `space_invitations.invited_by` keys to `users` with no cascade.

**Verification.** `lint`, `format:check`, `build`, `check:boundaries`, `check:write-safety` and the whole unit tier pass in `backend/`. Integration: `spaceMembersRoutes` (51 tests, new), `tenantIsolationRoutes` (12 new cases), `routeMatrix`, `tenancyCatalog`, `publicSurface`, `leastPrivilegeRoles`, `identityTablePrivileges`, `tenancyInvariants`, `tenantPurge`, `spacesRoutes`, `spaceRequests`. Unit: `authMailCatalog`, `clientIpThrottle`, `routeMatrixCoverage`.
