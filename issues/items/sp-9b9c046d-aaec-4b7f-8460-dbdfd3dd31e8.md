---
schemaVersion: 1
id: "sp-9b9c046d-aaec-4b7f-8460-dbdfd3dd31e8"
title: "[shared-spaces-1 06/08] Delete spaces and handle account deletion of members and owners"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a"
assignees: []
milestone: null
createdAt: "2026-12-17T22:00:06.754Z"
updatedAt: "2026-12-18T06:55:55.463Z"
closedAt: "2026-12-18T06:55:55.463Z"
source: null
approval: {"specSha256":"d74300eef0958ce42dc04e2679838d284687d9665e6327717b6263aa10c2626f","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-17T22:12:37.945Z"}
resolution: {"pullRequests":[],"commit":"b6b8f0ec422062b4eb15208b955d22695e1c2f61","at":"2026-12-18T06:55:55.463Z"}
---
**Blocked by:** sp-0b63add0-1a5e-42d2-bcba-8fbfa93ed464

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Issues sp-6fd01aeb-6224-4a84-acd6-4045bf2480cc to sp-0b63add0-1a5e-42d2-bcba-8fbfa93ed464 delivered spaces,
memberships with their states, invitations, ownership transfer and requests that enter a space.

Deletion knows only personal tenants today (`backend/packages/data/src/tenancy/`):

- `beginTenantDeletion(client, tenantId)` (`deleteAccount.ts`) runs in the tenant's scope, moves the
  tenant to `deleting` through `transitionTenantStatus`, revokes the sessions and push subscriptions of
  every `users` row of the tenant, deletes `tenant_keys` unless a user's identity holds an Apple
  refresh token, and publishes `publishTenantDeactivated`;
- `deleteOwnAccount` and `deleteAccountAsAdmin` resolve the tenant from `users.tenant_id`;
- `tenantPurgeJob.ts` erases `deleting` tenants: bytes, then every `alldots:tenancy=tenant` table in
  foreign-key order, then `finalise`, which deletes the identity rows of the tenant's users, the users,
  inserts the `tenant_deletions` tombstone and deletes the `tenants` row;
  `replayTenantDeletions` relies on one user per tenant.

The program's rules: deleting a space erases it through the tenant purge; deleting an owner's account
requires the owner to transfer or delete each space that has other active members first; a space
without other active members is deleted with the account; deleting a member's account ends that
member's memberships and the content they wrote stays in the space.

## Task

1. **Delete a space.** `DELETE /api/spaces/:spaceId`, mounted with issue 03's route option (owner only: 403 `space_owner_required` for
   another member, 404 for a non-member) requires the space name in the body as confirmation (400
   `validation_failed` otherwise), then in one transaction moves the space to `deleting` and publishes
   the deactivation. `beginTenantDeletion` handles a space: no sessions or push subscriptions to
   revoke, and the tenant key is deleted at once. From that moment every space-scoped request answers
   404 and `GET /api/spaces` no longer lists it.
2. **Purge a space.** The purge erases a `deleting` space like a personal tenant, deletes its
   `tenant_memberships`, `space_invitations` and `space_profiles` rows, deletes no user, and writes the
   tombstone. `replayTenantDeletions` and every query that assumed one user per tenant handle a space.
3. **Account deletion with spaces.** `deleteOwnAccount` and `deleteAccountAsAdmin`:
   - refuse with 409 `space_ownership_pending` and `details.spaceIds` while the user is the active
     owner of a space with another active member;
   - otherwise begin the deletion of every space the user owns alone in its own idempotent transaction
     in that space's scope, after every refusal of the account deletion (the 409, the last active
     admin, re-authentication and the password hash) has passed, in sequence before the personal
     tenant's deletion transaction, from a
     request scope that is not the personal tenant (issue 03's route option), and set every other
     membership of the user to `removed`;
   - the purge of the personal tenant then deletes the user's membership rows in spaces together with
     the per-user rows that reference them, so that no key blocks the purge.
4. **Documentation.** In `docs/architecture/tenancy-and-security.md` update "Account deletion and
   purge" for spaces and for an account that belongs to spaces.

## Touches

- backend/packages/data/src/tenancy/deleteAccount.ts
- backend/packages/data/src/tenancy/tenantPurgeJob.ts
- backend/packages/data/src/tenancy/tenantPurgeOrder.ts (only if the order needs it)
- backend/packages/data/src/tenancy/membershipsStore.ts
- backend/services/alldots-api/src/spacesHandler.ts (the delete route)
- backend/services/alldots-api/src/accountHandler.ts and adminHandler.ts (the route option of the account
  deletion routes and the 409 answer)
- backend/services/alldots-api/src/routeMatrix/spaces.ts
- backend/packages/data/src/__tests__/deleteAccount.test.ts, tenantPurge.test.ts,
  tenantDeletionReplay.test.ts and new tests
- docs/architecture/tenancy-and-security.md (section "Account deletion and purge")

## Scope

### In scope

- Deleting and purging spaces, account deletion with spaces, and the documentation.

### Out of scope

- Exporting a space (a later epic).
- Notifying members about a deleted space (a later epic).
- Any client change.

## Acceptance criteria

- After `DELETE /api/spaces/:spaceId` by the owner with the right name, every member gets 404 on every
  space-scoped path, the space is not listed, and the purge leaves no row of the space in any tenant
  table, no membership, invitation or profile row, and a tombstone.
- A wrong or missing confirmation name answers 400 and deletes nothing; an editor gets 403, a
  non-member 404.
- An owner of a space with another active member cannot delete their account (409
  `space_ownership_pending` naming the space), by themselves or through the admin route.
- Deleting the account of an owner whose spaces have no other active member deletes those spaces; their
  purge completes.
- Deleting a member's account removes them from every space; the items they created remain in the
  space; the purge of their personal tenant completes.
- Purging a personal tenant without spaces behaves as before (the existing purge and replay tests pass
  unchanged).

## Execution

- Model: `claude-sonnet-5-5`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Independent parts of the Task may be split across subagents or a workflow. This issue's thread
  integrates their work, runs the checks of `implement-issue` §4 and owns the pull request.
- Land with the `finish` skill, reading every `develop` in it as `feature/shared-spaces` (rebase, comparisons,
  pull request base, up-to-date check). That branch has no branch protection, so merge only when every
  check `docs/operations/required-checks.md` requires on `develop` is green on the head commit and the
  review bot's verdict has no blocking finding. The owner authorized finishing and merging program
  issues on these terms (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process).
- When the Task cannot be delivered as written, stop as `implement-issue` §6 says and report BLOCKED
  with the reason and the smallest specification correction; the controller decides it under the
  Autonomy section of `issues/README.md` and retries. Never ask the owner.
