# sp-edf4606c-c6a1-4396-aedc-e4a0577fdfbb — [shared-spaces-2 02/07] Notify users about space invitations and membership changes

Repository-Issue: sp-edf4606c-c6a1-4396-aedc-e4a0577fdfbb

## Delivered behavior

- **Kinds**: `space_invitation`, `space_member_removed`, `space_role_changed` and `space_deleted` in
  `NOTIFICATION_KINDS`, `notifications_kind_check` and `NOTIFICATION_KIND_POLICY`, all category `invites`; all push
  except `space_role_changed`. Titles, bodies and the role labels (`notification.spaceRole.*`) in `en.json` and `cs.json`.
- **Writer module**: `tenancy/spaceNotifications.ts`. Every notification is written through `writeNotification` in the
  recipient's personal tenant (`runInTenant(users.tenant_id)` + `withTransaction`), after the commit of the change.
- **Invitation**: `inviteToSpace` writes `space_invitation` (source `space_invitations`, the invitation id, transition
  instance = the term's `created_at` as text) after the commit for an address with an account only, in the background
  like the mail, so status, body and timing are unchanged. The write resolves the invitee's earlier notification of the
  invitation first and locks the invitation row `FOR SHARE` when the term is still pending (skipped otherwise), so an
  answer that commits first leaves nothing to resolve and a later one waits for the write. Accept and decline resolve
  the invitee's notification after their commit (awaited, failure logged); revoke resolves it in the background.
- **Membership**: `removeSpaceMember` -> `space_member_removed`; `changeSpaceMemberRole` and the new owner of
  `transferSpaceOwnership` -> `space_role_changed` naming the new role; `deleteSpace` -> `space_deleted` to every other
  active member, named by the profile name read in the space's scope before the commit. Leave and the acting owner get
  nothing. Other kinds use source `tenants` / space id and a fresh `randomUUID()` transition. A failure per recipient is
  logged with space, user and kind and never changes the answer.
- **Docs**: "Membership notifications" after "Space provisioning" in `docs/architecture/tenancy-and-security.md`.

## Deviations and notes

- **Not in Touches**: `services/alldots-api/src/__tests__/tenantIsolationRealtime.test.ts` (its space fixture invites
  and accepts B's user; B's socket now also receives the invitation notification frames, so the fixture waits for the
  notification and discards its two frames) and `notificationKindPolicy.unit.test.ts` (lists the kinds and the pushed ones).
- The invitation notification is written outside the inviter's request, so a test that reads it waits for it.
- Not covered by a test: the log line of a failed invitation notification (the failure test asserts the 202, the recorded
  invitation and that no notification exists).

## Verification

- `pnpm run lint`, `format:check`, `build`, `check:boundaries`, `check:write-safety` in `backend/`.
- Unit tier of `services/alldots-api` and `packages/data` (196 files, 3543 tests).
- Integration: `spaceMembersRoutes.test.ts` (71 tests), `tenantIsolationRealtime.test.ts` (61), `spaceDeletion`, `spaceMemberScope`,
  `spacesRoutes`, `spaceCallSites`, `notify`, `notificationsStore`, `sempProblemNotification`, `tenantPurge`, `publicSurface`.

## Notes for dependants

- Notifications of this issue live in personal tenants only; the merged list, badge and push of a member (issue 06) read
  them from there.
- A new membership notification is one `notifyMembershipChange` call after the change's commit, from a system scope.
