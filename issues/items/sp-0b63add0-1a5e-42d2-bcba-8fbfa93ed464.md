---
schemaVersion: 1
id: "sp-0b63add0-1a5e-42d2-bcba-8fbfa93ed464"
title: "[shared-spaces-1 05/08] Invite, accept, change and remove space members"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a"
assignees: []
milestone: null
createdAt: "2026-12-17T22:00:06.618Z"
updatedAt: "2026-12-18T05:26:01.889Z"
closedAt: "2026-12-18T05:26:01.889Z"
source: null
approval: {"specSha256":"c0ced9fd49d28c3d7c15a337928a80208c372122eef69dedd152128d86d1d063","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-17T22:12:37.865Z"}
resolution: {"pullRequests":[],"commit":"f401e3d7b57dc44f054491f8bcfc590136d2305d","at":"2026-12-18T05:26:01.889Z"}
---
**Blocked by:** sp-069dc49b-4a7e-4bc5-8109-30861db7842f

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6). Issues sp-6fd01aeb-6224-4a84-acd6-4045bf2480cc to sp-069dc49b-4a7e-4bc5-8109-30861db7842f delivered tenant kinds,
memberships (`tenant_memberships`: `tenant_id`, `user_id`, `role` owner/editor/viewer, `state`
active/left/removed, one active owner per tenant), the space profile, `createSpace` with
`POST /api/spaces` and `GET /api/spaces` (`backend/services/alldots-api/src/spacesHandler.ts`), and
requests that enter a space through `/api/spaces/<id>/api/<rest>` with the membership re-read
`FOR SHARE` in every transaction.

A space has exactly one member so far: its owner. The program's rules for membership: invitations go
to existing accounts only and the answer to the inviter is the same whether the address has an
account; the invitee accepts or declines while signed in to the account with that address; the owner
changes roles, removes members and transfers ownership; a member may leave; the owner cannot leave
without transferring ownership (deleting the space is issue 06). Membership rows are never deleted by
these actions, only their state changes, so keys that name a former member stay valid.

The existing account invitations (global table `invites`, `tenancy/invites.ts`, `inviteMail.ts`,
`NodemailerInviteMailer` wired in `serve.ts`, mail sent through `runAfterCommit`) create accounts and
are admin-only; they are not reused for spaces, but their mail rendering (`renderAuthMail`,
`sendMailWithTimeout`) and their "the mail goes out after the commit" rule are.

Lock order for every write of this issue, to keep the membership operations deadlock-free: the space's
`tenants` row `FOR UPDATE` first, then membership rows in `user_id` order, then invitation rows.

## Task

Every route of this issue is mounted with the route option of sp-0f2a5c3e-f28c-4791-b73a-f0689e507f2a
that runs its handler outside the caller's tenant scope.

1. **Invitations table.** Add the global table `space_invitations`: `id`, `tenant_id` (a space),
   `email` (normalized as `users.email` is), `role` (`editor` or `viewer`), `invited_by`, `created_at`,
   `expires_at` (14 days), `accepted_at`, `declined_at`, `revoked_at`; at most one pending invitation
   per `(tenant_id, email)`. Grants to `alldots_data` only; comment `alldots:tenancy=global`; listed in
   the tenancy catalog and privilege tests and in `docs/operations/database-roles.md`.
2. **Owner routes**, each refusing a caller who is not the space's active owner with 404 `not_found`
   for a non-member and 403 `space_owner_required` for another member:
   - `PATCH /api/spaces/:spaceId` updates `name`, `locale`, `color`, `icon` of the profile and the
     System settings `timezone` (an IANA zone), in the space's scope;
   - `POST /api/spaces/:spaceId/invitations` with `{ email, role }` answers 202 `{ ok: true }` in every
     case where the input is valid, records or replaces the pending invitation, and after the commit
     mails the invitee only when an account with that address exists; inviting a current active
     member, or the owner's own address, also answers 202 and changes nothing; a per-user throttle
     `spaceInvite` (50 per day) answers 429;
   - `GET /api/spaces/:spaceId/invitations` lists pending invitations (id, email, role, dates);
   - `POST /api/spaces/:spaceId/invitations/:invitationId/revoke`;
   - `GET /api/spaces/:spaceId/members` lists members of every state with `userId`, `displayName`,
     `email`, `role`, `state` (any active member may call it, not only the owner);
   - `PATCH /api/spaces/:spaceId/members/:userId` with `{ role: "editor" | "viewer" }`;
   - `POST /api/spaces/:spaceId/members/:userId/remove` sets `removed`;
   - `POST /api/spaces/:spaceId/ownership` with `{ userId }` makes an active member the owner and the
     previous owner an `editor`, in one transaction.
3. **Member routes:**
   - `GET /api/space-invitations` lists the caller's pending, unexpired invitations by the caller's
     current email, each with the space name (read in that space's scope), the inviter's display name
     and the role;
   - `POST /api/space-invitations/:invitationId/accept` and `…/decline`: an invitation that is not
     pending, expired, or addressed to another email answers 404 `not_found`; accepting creates the
     membership `active` with the invitation's role, or reactivates a `left`/`removed` row with that
     role;
   - `POST /api/spaces/:spaceId/leave` sets `left`; the owner gets 409 `space_owner_cannot_leave`.
4. **Mail.** A space invitation mail in the invitee's locale with the space name, the inviter's
   display name and a link to `/?page=space-invitations`; a failure is logged with the invitation id
   and `describeMailFailure` and does not change the answer.
5. **Documentation.** In `docs/architecture/tenancy-and-security.md` extend "Tenant kinds and
   memberships" with invitations, the owner rules, the lock order and the identical-answer rule.

## Touches

- backend/packages/data/src/db/migrations/0001_baseline.sql (table `space_invitations`, grants,
  comment)
- backend/packages/data/src/tenancy/membershipsStore.ts
- backend/packages/data/src/tenancy/spaceInvitations.ts (new)
- backend/packages/data/src/tenancy/spaceInvitationMail.ts (new) and its mail templates
- backend/packages/data/src/index.ts (exports)
- backend/packages/data/src/__tests__/tenancyCatalog.test.ts, leastPrivilegeRoles.test.ts,
  identityTablePrivileges.test.ts
- backend/services/alldots-api/src/spaceMembersHandler.ts (new)
- backend/services/alldots-api/src/app.ts (`createResourceRouteDefinitions`)
- backend/services/alldots-api/src/serve.ts (mailer wiring)
- backend/services/alldots-api/src/clientIpThrottle.ts (`spaceInvite`)
- backend/services/alldots-api/src/routeMatrix.ts and routeMatrix/spaceMembers.ts (new)
- tests for every route and the store
- docs/architecture/tenancy-and-security.md (section "Tenant kinds and memberships")
- docs/operations/database-roles.md (identity tables)

## Scope

### In scope

- The invitations table, the owner and member routes, the invitation mail and the documentation.

### Out of scope

- Deleting a space and the effect of account deletion (issue 06).
- Notifications or realtime events about membership changes (a later epic).
- Inviting an address without an account so that an account is created (excluded by the program).
- Any client change.

## Acceptance criteria

- An invitation to an address with an account and one to an address without an account produce the
  same response, status and timing class; only the first sends a mail and is listed to its invitee.
- The invitee accepts while signed in with the invited address and then reads the space through
  space-scoped paths with the invited role; a signed-in user with another address gets 404 for the same
  invitation id.
- An expired, revoked, declined or already accepted invitation answers 404 on accept.
- A removed member and a member who left get 404 on every space-scoped path; a new invitation and its
  acceptance reactivate them with the new role.
- An editor or viewer calling an owner route gets 403 `space_owner_required`; a non-member gets 404.
- After an ownership transfer the new owner passes owner routes, the previous owner is an editor, and
  the database still holds exactly one active owner; two concurrent transfers leave exactly one owner.
- The owner's leave answers 409 `space_owner_cannot_leave`.
- The owner's role change to `viewer` makes the member's next space-scoped write answer 403
  `space_read_only`, and the members list returns every state with the fields named in Task step 2.
- A profile update changes the name listed by `GET /api/spaces` and the time zone
  `getSystemTimezone` reads in the space.
- The 51st invitation of a user within a day answers 429 with `Retry-After`.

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
