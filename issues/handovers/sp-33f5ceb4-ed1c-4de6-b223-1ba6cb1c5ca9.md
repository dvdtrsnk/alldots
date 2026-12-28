# Handover: exit check of epic 2 and the plan of epic 3

Repository-Issue: sp-33f5ceb4-ed1c-4de6-b223-1ba6cb1c5ca9

## Exit check of sp-416ed98c-6052-4797-abf9-a53ffd41450a

Checked against `origin/feature/shared-spaces` at `b93d0b31d` (the merge of PR #2230, `develop` merged in at the epic
boundary), on the Mac mini, after `pnpm install --frozen-lockfile` and `pnpm -r run build` in `backend/`. Unit:
`routeMatrixCoverage.unit.test.ts`, `routeMatrixInventory.unit.test.ts`, `membershipSignal.unit.test.ts`,
`realtimeHook.unit.test.ts` — 42 of 42 passed. Integration, 20 files run together: `tenantIsolationRoutes`,
`tenantIsolationRealtime`, the three `tenantIsolationJobs` (api, agents, transcribe), `spaceMemberScope`,
`spaceContentListeners`, `spaceRequests`, `spaceMembersRoutes`, `memberAttributionRoutes`, `memberAttribution`,
`personalValuesRoutes`, `personalValues`, `membershipSignal`, `notificationsInSpace`, `spaceDeletion`, `routeMatrix`,
`docSync`, `syncServer`, `tenancyCatalog` — 1695 of 1695 passed.

| Exit criterion | Evidence | Result |
| --- | --- | --- |
| Every behavior above is covered by a passing test named in an issue handover | Content routes: an editor's writes of databases, properties, options, views, pages, trash restore, files and blobs, a viewer's 403 `space_read_only` and a non-member's 404 — `tenantIsolationRoutes.test.ts` "the space form of every route" (a `SPACE_CASES` entry per route that declares `space`) and `spaceContentListeners.test.ts` ("creates the Files item and its blob in the space…", "a viewer … stores nothing when it uploads", "replaces and inserts in the space…", "a user who is no member"), handover of sp-4a577834. Attribution in both tenant kinds, none for system writes — `memberAttribution.test.ts` ("names the creating member and the member of each later update in a space", "names the session user of a personal tenant", "records no user for a write with no acting member…", "page attribution") and `memberAttributionRoutes.test.ts`, handover of sp-7e88216a. Assignees: Tasks of a space only, active members only, the `in` / `is_empty` filter — `memberAttribution.test.ts` "the member property" and `memberAttributionRoutes.test.ts` "assignees". Personal layer per member, a viewer sets their own, an item write naming one refused — `personalValues.test.ts` (each member's own values, the personal route, pins, the item write in a space, the purge) and `personalValuesRoutes.test.ts`, handover of sp-ad908dd5. Sockets of every active space labelled with the space, nothing after leaving, removal or deletion, live documents and a viewer's refused update — `tenantIsolationRealtime.test.ts` "writes in a space" ("tells the owner, the editors and the viewers of an editor's write, with the space, and no other socket", "stops the frames of the space for that member's open socket and closes their documents of it, without a reconnect", "stops the frames of a space once it is deleted", "starts the frames … whose invitation is accepted…", "applies a role change to the next document update of an open socket", "drops a doc:open naming a space the user is no member of…") and `docSync.test.ts` "createDocSyncRegistry in a space", handover of sp-9f78d827. Notifications: membership notifications to the user concerned — `spaceMembersRoutes.test.ts` "membership notifications" (handover of sp-edf4606c); the merged list, badge, push policy, dismissal, reminders per member and `task_assigned` — `notificationsInSpace.test.ts` (21 tests), handover of sp-9828a42a. All pass. | Met |
| The route matrix declares `space` for every route this epic opens, and the isolation suites pass with the new routes, personal values, socket recipients and notification delivery | `routeMatrix/` entries with `space` checked against every mounted route by `routeMatrixCoverage.unit.test.ts` (passes); `tenantIsolationRoutes.test.ts` "has a case for exactly the entries that declare a space" with the `SPACE_CASES` of the routes opened by sp-4a577834, the personal route (sp-ad908dd5), `getSyncChanges` (sp-9f78d827), the visit and reminders routes (sp-9828a42a); `tenantIsolationRealtime.test.ts` "writes in a space" and "catching up in the space"; `tenantIsolationJobs.test.ts` "space tenants" with the fanout, badge refresh, push dismiss and reminders resync jobs; `spaceMemberScope.test.ts`. All pass. | Met |
| `tenancy-and-security.md` and the other documents describe the opened routes, attribution, the `member` type, personal values, socket recipients and notification delivery as the code implements them | `docs/architecture/tenancy-and-security.md`: "Requests in a space" (the served route families, the content listeners, `openRequestScope`, the blob key prefix), "Acting user", "Membership notifications", "Notifications in a space" (list, read state, badge, push, assignment, reminders); `data-model-and-writes.md`: attribution under Storage, the `member` type and personal properties under Properties; `edges-io-and-errors.md`: "Channels and tenant envelope", "Payloads", "Catch-up after a reconnect" (the space's change feed); `domain-calendar-tasks-and-media.md` "Reminders and resync pushes". Read against `requestScope.ts`, `itemWrites.ts`, `personalValueOps.ts`, `syncServer.ts`, `realtimeHook.ts`, `userNotifications.ts`. The enumeration in "Requests in a space" does not list the change feed, the reminders feed and the notification visit; each is described in its own section named above. | Met |

No criterion is unmet, so epic 3 starts with no defect issue.

## The next epic

Epic 3, "Spaces in the clients": **sp-b78c0c97-aa59-446a-b327-2555d4e80c60**, a child of the program epic.

| # | Issue | Blocked by |
| --- | --- | --- |
| 01 | sp-1c09b0dd-0982-4def-a194-043460331b4d Manage spaces and answer invitations on the web | none |
| 02 | sp-9250a4c3-51cb-450d-8ccc-93c37c45888f Manage spaces and answer invitations in the Apple app | none |
| 03 | sp-ed7c1b6c-f746-4296-8a0f-b4060e5d2200 Scope the shared data layer's requests, kept data and sync to a space | 02 |
| 04 | sp-33e5f266-2876-46ac-b970-dda3278184f9 Work in a space's projects, tasks, collections and pages in the Apple app | 03 |
| 05 | sp-47ac4f5c-c008-4c15-aa71-0fcd53bb4fb0 Show members on a space's shared objects in the Apple app | 04 |
| 06 | sp-1412f308-8545-41cd-a779-c7ec3846773e Check the epic's exit criteria and plan the next epic (planning) | 01–05 |

The first ready issues are **01** (sp-1c09b0dd-0982-4def-a194-043460331b4d) and **02**
(sp-9250a4c3-51cb-450d-8ccc-93c37c45888f); they touch only `web/` and only `mobile/` respectively and can run at once.
The mobile issues form one chain, 02 → 03 → 04 → 05: each needs the previous one's capability (the spaces list, the
scoped data layer and the space content SDK, the space screens), and they share `HomeSDK.kt`, `DeviceNotifications.kt`,
the CoreKit factory and `mobile/scripts/architecture-policy.json`. 04 also changes `GET /api/schema` in the backend.

## Roadmap changes

Recorded in the program epic's Roadmap ("Changes" of 2026-12-18, epic 2) and in
`issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`:

- The web has no content screens, so epic 3 gives it the pages for managing spaces and answering invitations that the
  membership notifications already link to; the Apple app gets management and content.
- Android hosts no content screens and the Apple-first ADRs list every real shared ViewModel `appleOnly`, so this
  program builds no Android screens; every new space ViewModel is `appleOnly`.
- The task routes `/api/tasks/*` (recurrence, series, day time, host events; habits stay personal) stay personal-only in
  epic 3 and move to epic 4, which builds the timeline and the space calendar; so do the device's own reminders of a
  space's tasks and events, which the device plans from calendar entries it keeps.

## Decisions

Delegated product decisions (which clients, where a space appears in the Apple app, a space's content in the offline set
and its deletion when the space is lost, personal writes routed by the schema's `personal`, naming members from the
members list, the task features of a space) are in `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md` and in
the program epic's Decisions, marked delegated. None of the program's listed open decisions is needed by epic 3; all four
stay open for epics 4, 6 and 7.

## Audit and approval

`define-behavior` Phase 5 ran with two independent auditors per round, two rounds. Round 1: one blocking finding reported
by both (issue 01 parsed `details.spaceIds` of a refused account deletion without naming the spaces, as the epic's
behavior asks), one reported by both as blocking and advisory (issue 04's criterion asked `AlldotsTests`, which have no
server seam, to edit and create content), and four advisory ones whose proofs were verified (issue 05's read-back in
`AlldotsTests`; issue 02's 404 invitation without a Task step and its pointer to a nonexistent "screen inventory"; issue
03's space overview without a criterion). All were fixed with the smallest edit. Round 2: both auditors confirmed every fix
and reported the same advisory finding (issue 05 asked for an `AlldotsTests` case on "Assigned to me" that no criterion
checked), fixed with one clause. All six issues are approved as `claude-delegated-by-david`; no advisory finding is left
open. The record is in `issues/decisions/sp-b78c0c97-aa59-446a-b327-2555d4e80c60.md`.

## For the controller

- Mobile issues need devices: each records `mobile/scripts/check-changed.mjs` on a simulator and an emulator reserved
  through `bb device-lab`. The Mini has Xcode 27.2 selected.
- `AlldotsTests` run the real `SharedScreenModelFactory` with no server seam, so the issues assign everything that reads or
  writes data to shared tests and keep `AlldotsTests` to navigation over scripted models.
- 03 (the scoped data layer) is the largest review surface of the epic: it touches the offline layer's keys, the write
  queue, its projections and the sync socket, all of which have their own ADRs.
- Off-program flakes seen so far, proposed for `develop`: those of the epic-1 planning handover
  (`appModulesLeakMatrix.test.ts` missing from `integrationFileDurations.json`, `linkRulePropagation.test.ts`
  deadlocks, `routeMatrix.test.ts` `SocketError: other side closed` under load), `databasesHandler.test.ts` HTTP parse
  error under load (handover of sp-9f78d827), and `sempMessageTask.test.ts` (alldots-agents), which occasionally swaps the
  order of two queue items. None failed in this exit check.
