---
schemaVersion: 1
id: "sp-edf4606c-c6a1-4396-aedc-e4a0577fdfbb"
title: "[shared-spaces-2 02/07] Notify users about space invitations and membership changes"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-416ed98c-6052-4797-abf9-a53ffd41450a"
assignees: []
milestone: null
createdAt: "2026-12-18T10:11:46.639Z"
updatedAt: "2026-12-18T12:48:09.595Z"
closedAt: "2026-12-18T12:48:09.595Z"
source: null
approval: {"specSha256":"90d0f7f1abde7e7901e285ec2f0a7bfceca7fb9bbf2fc8da865f1461f5a181fd","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-18T10:55:08.108Z"}
resolution: {"pullRequests":[],"commit":"129b0c62b6909f95510b71770c7c639e182553eb","at":"2026-12-18T12:48:09.595Z"}
---
**Blocked by:** sp-4a577834-4e66-4eb2-99eb-264d289cf18f

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic sp-416ed98c-6052-4797-abf9-a53ffd41450a. Epic 1 built space memberships and their
actions: `backend/packages/data/src/tenancy/spaceInvitations.ts` (`inviteToSpace`, `revokeSpaceInvitation`,
`acceptSpaceInvitation`, `declineSpaceInvitation`), `tenancy/spaceMembers.ts` (`changeSpaceMemberRole`,
`removeSpaceMember`, `transferSpaceOwnership`, `leaveSpace`) and `tenancy/spaceDeletion.ts` (`deleteSpace`),
served by `backend/services/alldots-api/src/spaceMembersHandler.ts` and `spacesHandler.ts`. An invitation is
mailed after the commit only when an account has the address, and the inviter's answer is the same either way.
Nobody is told in the app that they were invited, removed, given another role or handed the space, or that a space
they belong to was deleted.

Notifications are rows of the tenant table `notifications` (one recipient `user_id` per row, dedupe index over
`(tenant_id, user_id, source_table, source_id, kind, transition_instance)`), written only by `writeNotification`
(`packages/data/src/notifications/notify.ts`), which renders the title and body in the recipient's
`users.locale` from `notifications/i18n/en.json` and `cs.json` (`notification.<kind>.title`) and enqueues the push
fanout in the same transaction. The kinds are the closed list `NOTIFICATION_KINDS`
(`notifications/notificationKinds.ts`), mirrored by the baseline check `notifications_kind_check`, and every kind
has a `NOTIFICATION_KIND_POLICY` entry (category and push). `resolveNotificationsBySource`
(`notifications/notificationsStore.ts`) resolves the notifications of one source row. A user's notification list
and pushes read their personal tenant only, so every notification of this issue is written in the recipient's
personal tenant: the recipient sees it today, and no space content beyond the space's name leaves the space.

The program's rules: no query reads two tenants' rows, and an operation that touches a personal tenant and a space
runs one transaction in each scope, in sequence, and is idempotent so that a retry after a failure between them is
safe.

## Task

1. **Kinds.** Add the kinds `space_invitation`, `space_member_removed`, `space_role_changed` and `space_deleted` to
   `NOTIFICATION_KINDS`, `notifications_kind_check` and `NOTIFICATION_KIND_POLICY`, all in category `invites`;
   `space_invitation`, `space_member_removed` and `space_deleted` push, `space_role_changed` does not. Add their
   titles and bodies in English and Czech, naming the space (and the inviter for an invitation).
2. **Invitation.** After an invitation commits and only when an account has the address, write `space_invitation`
   to that user in their personal tenant (source `space_invitations`, the invitation id), linking to
   `?page=space-invitations`. A renewal of a pending invitation is a new transition of the same source and resolves
   the invitee's previous `space_invitation` of that invitation before writing the new one. The
   inviter's answer, its status and its timing class stay the same whether an account exists; a failure to write the
   notification is logged with the invitation id and never changes the answer. Accepting, declining or revoking the
   invitation resolves the invitee's notification in their personal tenant.
3. **Membership changes.** After the change commits, write in the personal tenant of the user concerned:
   `space_member_removed` when the owner removes them; `space_role_changed` when the owner changes their role and
   when a transfer makes them the owner (naming the new role); `space_deleted` to every other active member when the
   owner deletes the space. A member who leaves, and the owner acting on themselves, get nothing. Each notification
   names the space by the name it had before the change, read in the space's scope, and links to `?page=spaces`.
4. **Documentation.** Add a section "Membership notifications" after "Space provisioning" in
   `docs/architecture/tenancy-and-security.md`: these notifications, where they are written and that they keep the
   identical-answer rule.

## Touches

- backend/packages/data/src/db/migrations/0001_baseline.sql (`notifications_kind_check` only)
- backend/packages/data/src/notifications/notificationKinds.ts
- backend/packages/data/src/notifications/i18n/en.json, cs.json
- backend/packages/data/src/tenancy/spaceInvitations.ts, spaceMembers.ts, spaceDeletion.ts
- a new module under backend/packages/data/src/tenancy/ for writing these notifications, if one is needed
- backend/services/alldots-api/src/__tests__/spaceMembersRoutes.test.ts
- docs/architecture/tenancy-and-security.md (new section "Membership notifications")

## Scope

### In scope

- The four kinds, their texts and policies, writing and resolving them, and the documentation.

### Out of scope

- Notifications written inside a space and the merged notification list, badge and push of a member (issue 06 of
  this epic).
- Realtime delivery of membership changes to sockets (issue 05).
- A new notification category or preference switch.
- Notifying a member who leaves, or anyone about account deletion.
- Any client change.

## Acceptance criteria

- Inviting an address with an account writes one `space_invitation` to that user in their personal tenant;
  inviting an address without an account writes none; both answers are identical in status, body and timing class.
- Renewing a pending invitation leaves the invitee one unresolved `space_invitation`; accepting, declining or
  revoking it resolves that notification.
- A removed member gets `space_member_removed`, a member whose role the owner changed and a member who became owner
  by transfer get `space_role_changed`, and every other active member of a deleted space gets `space_deleted`, each
  in their personal tenant, in their own locale and naming the space.
- A member who leaves gets nothing, and the acting owner gets no notification about their own action.
- A failure while writing the invitation notification leaves the invitation recorded and the answer 202.
- No notification of this issue is written in a space tenant.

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
