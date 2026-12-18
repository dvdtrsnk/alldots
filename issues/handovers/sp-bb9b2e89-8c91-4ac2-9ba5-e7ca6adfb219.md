# Handover: exit check of epic 1 and the plan of epic 2

Repository-Issue: sp-bb9b2e89-8c91-4ac2-9ba5-e7ca6adfb219

## Exit check of sp-ab49645e-ba49-4b6e-a363-5e819e1bb13a

Checked against `origin/feature/shared-spaces` at `ae09d43cd` (the merge of PR #2219), on the Mac mini, after
`pnpm install --frozen-lockfile` and `pnpm -r run build` in `backend/`. Unit: `routeMatrixCoverage.unit.test.ts`,
`adapter/__tests__/routeTable.unit.test.ts`, `packages/shared/src/__tests__/tenantScope.unit.test.ts` — 61 passed.
Integration (20 files, 1628 tests): `spacesRoutes`, `spaceMembersRoutes`, `spaceRequests`, `tenantIsolationRoutes`,
`tenantIsolationRealtime`, the three `tenantIsolationJobs` (api, agents, transcribe), `routeMatrix`, `spaceDeletion`,
`spaceMemberScope`, `tenantUser`, `spaceCallSites`, `spaceProvisioning`, `tenantMemberships`, `deleteAccount`,
`tenantPurge`, `remindersResync`, `tenancyCatalog`, `tenantDeletionReplay` — 1627 passed, 1 failed:
`routeMatrix.test.ts` "rejects unauthenticated access to ai usage report" with `fetch failed / SocketError: other side
closed` while the 20 files ran in parallel. The file alone passed 284 of 284 three times in a row; the failure is a
client socket closed under load, not an assertion (see "For the controller").

| Exit criterion | Evidence | Result |
| --- | --- | --- |
| Every behavior of the epic is covered by a passing test named in a handover | Create and list with role: `spacesRoutes.test.ts` ("creates an active space whose only member is the caller as owner…", "lists the active spaces the caller is an active member of…"). Invite with the identical answer, role change, removal, transfer, profile and time zone, accept, decline, leave: `spaceMembersRoutes.test.ts` ("answers an address with an account and one without in the same way…", "makes a demoted member's next space-scoped write answer 403…", "makes the chosen member the owner…", "changes the name listed by GET /api/spaces and the time zone the space reads", "lets the invitee accept…", "lets the invitee decline…", "lets a member leave… refuses the owner with 409…"). Delete: `spaceMembersRoutes.test.ts` "DELETE /api/spaces/:spaceId" and `spaceDeletion.test.ts` "deleteSpace". Member reads and search, editor writes, viewer 403 `space_read_only`, one 404 for non-member, former member and unknown space: `spaceRequests.test.ts` and the space form of every route in `tenantIsolationRoutes.test.ts`. Account deletion (alone-owned spaces deleted, refusal with other active members, memberships ended): `spaceDeletion.test.ts` "account deletion of an owner" / "of a member" and `spaceMembersRoutes.test.ts` "account deletion with spaces". Tenant user lookup fails loudly, language reads the space locale: `tenantUser.test.ts` "the tenant lookups in a space tenant", `spaceCallSites.test.ts`. All named in the handovers of sp-0f2a5c3e, sp-0b63add0, sp-069dc49b, sp-9b9c046d, sp-67fd9d02 and sp-874fc903; all pass. | Met |
| The route matrix declares for every API route whether it serves spaces, and the isolation suite passes for every route | `RouteMatrixEntry.space` with `routeMatrixCoverage.unit.test.ts` comparing it to every mounted custom and resource route (passes); `tenantIsolationRoutes.test.ts` "the space form of every route" sends every `surface: "api"` entry in its space form to five callers and requires one `SPACE_CASES` entry per entry that declares `space` (passes); `tenantIsolationRealtime`, `tenantIsolationJobs`, `spaceMemberScope` pass. | Met |
| `tenancy-and-security.md` and `database-roles.md` describe tenant kinds, memberships, the space-scoped path, the membership check and the role checks as the code implements them | `docs/architecture/tenancy-and-security.md`: "Tenant kinds and memberships" (kinds, `tenant_memberships`, one active owner, invitations, owner rules, lock order, the four classes of tenant-user lookups), "Space provisioning", "Trusted tenant sources" (the space named by the path once the membership is read), "Requests in a space" (path, edge check, per-transaction `FOR SHARE` re-read including the `active` space, viewers refused at the route and in the choke point); `docs/operations/database-roles.md` "Identity tables" (grants of `tenant_memberships` and `space_invitations`: `alldots_data` only, nothing to `alldots_side`). Read against `membershipsStore.ts`, `authActions.ts` (`resolveSpaceIdentity`), `db/pool.ts` (`lockScopeMember`, `assertMemberMayWrite`) and the baseline grants. | Met |

No criterion is unmet, so the next epic starts with no defect issue.

## The next epic

Epic 2, "Working inside a space": **sp-416ed98c-6052-4797-abf9-a53ffd41450a**, a child of the program epic.

| # | Issue | Blocked by |
| --- | --- | --- |
| 01 | sp-4a577834-4e66-4eb2-99eb-264d289cf18f Open the remaining content routes to spaces | none |
| 02 | sp-edf4606c-c6a1-4396-aedc-e4a0577fdfbb Notify users about space invitations and membership changes | 01 |
| 03 | sp-7e88216a-df6f-4a4c-abc5-9f6dd8595539 Attribute changes to members and assign tasks to members | 01, 02 |
| 04 | sp-ad908dd5-3fcc-4cb0-a6ba-f0239797d674 Keep each member's personal values on shared objects | 03 |
| 05 | sp-9f78d827-df7e-4684-a384-5af1a06d2dd2 Let realtime sockets follow memberships | 01, 03, 04 |
| 06 | sp-9828a42a-b2e0-4c0a-95da-7eda6b38d3d9 Deliver notifications, pushes and reminders to space members | 01–05 |
| 07 | sp-33f5ceb4-ed1c-4de6-b223-1ba6cb1c5ca9 Check the epic's exit criteria and plan the next epic (planning) | 01–06 |

The first ready issue is **01** (sp-4a577834-4e66-4eb2-99eb-264d289cf18f). The epic is one chain, 01 → 02 → 03 → 04 →
05 → 06, because no two of its issues may be eligible at once with overlapping `## Touches`: 02 shares
`docs/architecture/tenancy-and-security.md` with 01, 03 and 04 and `0001_baseline.sql` with 03 and 04, and 01, 03, 04, 05
and 06 share `tenantIsolationRoutes.test.ts` (`SPACE_CASES`), `itemWrites.ts`, `spaceMemberErasure.ts` and the key list
of `spaceDeletion.test.ts`. The review of the first pull request found the 01/02 overlap; the edges 02 → 01 and
03 → 02 were added and both issues approved again.

## Roadmap changes

Recorded in the program epic's Roadmap and in `issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`:

- Epic 2 also opens the content routes epic 1 left personal-only (schema, views, value links, pages, page Markdown,
  trash, schema projection, files and blobs, the change feed, notifications, reminders). Working inside a space needs
  them, and the clients of epic 3 call them. Recordings stay with transcripts in epic 4.
- The space's time zone and locale were delivered by epic 1 (`PATCH /api/spaces/:spaceId`, `getTenantLocale`, the space's
  System settings time zone); epic 2 plans nothing for them.
- The member's switch for showing a space item in their Today and timeline moves to epic 4, where Today across tenants
  is built.

## Decisions

Delegated product decisions (attribution and its erasure, the `member` type and assignments of former members, the
contents of the personal layer, who is notified and under which preferences) are in
`issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md` and in the program epic's Decisions, marked delegated.
None of the program's listed open decisions is needed by epic 2; all four stay open for epics 4, 6 and 7.

## Audit and approval

`define-behavior` Phase 5 ran with two independent auditors per round, two rounds. Round 1: two blocking findings (the
titles of 01 to 06 were shifted by one at creation; no issue built the epic's job-isolation exit criterion) and six
advisory ones, every one with a proof verified against the code (the badge counts approvals, invitations and Inbox
cards, not notifications; a renewed invitation would leave two unresolved notifications; the visit case of the route
isolation suite needs the calling member; missing criteria for dismissal, facets and system reads). All were fixed with
the smallest edit. Round 2: both auditors confirmed every fix and reported the same advisory finding (no criterion for
the new job isolation cases of 06), added as one criterion. All seven issues are approved as
`claude-delegated-by-david`; no advisory finding is left open. The record is in
`issues/decisions/sp-416ed98c-6052-4797-abf9-a53ffd41450a.md`.

## For the controller

- Defects found while planning, folded into epic 2 issues rather than separate ones: the badge refresh job key
  `badge-refresh:<userId>` with `jobKeyMode: "replace"` lets a refresh enqueued in a space (the owner's badge of pending
  approvals, `appModulesStore.ts`) replace a pending personal refresh of the same user, which the space job then drops
  (issue 06, Task step 2); item, relation and schema invalidations name the acting user, which in a space would hide a
  member's write from the other members once sockets follow spaces (issue 05, Task step 1); notifications written to a
  space's owner are pushed but never listed (issue 06, Task step 1).
- Not program scope, proposed for `develop` (they reach the program at the next epic-boundary merge of `develop`):
  `appModulesLeakMatrix.test.ts` (about 245 s) is missing from
  `backend/packages/data/src/testSupport/integrationFileDurations.json`, so the duration-balanced sharding puts it on top
  of a full shard (shard 7 takes about 27 minutes); `linkRulePropagation.test.ts` intermittently deadlocks or times out
  on the base; and `routeMatrix.test.ts` lost one request to `SocketError: other side closed` under a parallel local run
  (once in four runs of the file).
- Epic 2's issues are large program-scale slices with a long chain; 04 (personal values) and 05 (sockets) are the
  biggest review surfaces.
