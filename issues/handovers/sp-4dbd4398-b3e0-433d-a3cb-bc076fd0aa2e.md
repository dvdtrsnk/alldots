# Handover: leave a disabled app module's problems and notifications out of what the person sees

Implementation commits on `am/13`, in order: `898a817d5` (the helper, the status report, the notification store, the
fanout and realtime comments), `0bd476e6b` (tests), `2f03f9f53` (docs, the write-safety baseline, two comment
corrections). `2f03f9f53` is the last implementation commit.

A database whose `owner_module_id` belongs to an app module that is off (no row counts as off) is **closed**, as in the
blockers. A Semp problem whose source item lies in a closed database, and the `automation_error` and `semp_problem`
notifications that name such an item or such a problem, are no longer shown to the person: not in the status report, its
summary, the Overview, the profile, the unread list, the resolved list, by id, by a visit, by the push job or by a
realtime frame. Nothing is resolved, deleted or marked read, so everything shows as it was once the app module is on.

## What was delivered

### Helper: `backend/packages/data/src/appModules/closedProblemSources.ts` (new, not exported from the package index)

```ts
problemSourceClosedSql(problemAlias: string): string       // boolean SQL expression over a `semp_problems` alias
notificationSourceClosedSql(notificationAlias: string): string  // boolean SQL expression over a `notifications` alias
```

Both read the switch rows through `appModuleClosedSql(..., "")`, so without a lock, like the listings of the blockers.
A problem is closed when its `source_table` is `item_automation` (the Library metadata job and the transcription job
write it with the item id as `source_id`) and that item's database is closed. A notification is closed when it is an
`automation_error` of `item_automation` whose `source_id` is such an item, or a `semp_problem` of `semp_problems` whose
`source_id` is a problem that is closed in that sense. Every other notification and problem is never closed. The
expressions correlate `tenant_id` of the notification, the problem, the item and the database, so a connection that sees
several tenants (a superuser pool) reads each tenant's own switch. `notifications.source_id` is text, so it is read as a
UUID only when it is one (`uuidOrNullSql`), which also lets the primary key of `items` and `semp_problems` serve the join.

`appModules/closedItemPaths.ts`: `uuidOrNullSql(expression)` is exported and `parentItemIdSql` is now built on it
(the SQL it produces is unchanged).

### Status report: `semp/sempStatusReport.ts`

The query of the active stored problems adds `AND NOT <problemSourceClosedSql("p")>`. Everything derived from that list
follows: `problems`, `activeCount`, the services' state (`serviceState`), `problemKinds` and therefore
`readSempStatusSummary` (the summary and its banner), the Overview `problemCount` and the profile `problemCount`. The
stored row stays active; nothing resolves it.

### Notifications: `notifications/notificationsStore.ts`

One constant `NOT_CLOSED_SQL = NOT <notificationSourceClosedSql("n")>`, added to the queries (each now aliases
`notifications` as `n`):

- `listUnreadNotificationsForUser` (`GET /api/notifications/unread`): the list, and the count a client takes of it, leave
  the notification out. The 500-row cap applies after the filter.
- `markAllNotificationsRead`: the sweep does not select a hidden notification, so it stays unread and is not in the
  returned rows or the read-state realtime event.
- `visitNotification`: both the `UPDATE` and the re-read leave it out, so a visit answers `null` (404 `not_found`, as
  for an unknown id) and does not read it.
- `listResolvedNotificationIds` (`GET /api/notifications/resolved`): a resolved hidden notification is not listed; it is
  listed once the app module is on, because the listing is by `resolved_at`, so a client that asks from an earlier time
  gets it.
- `getNotificationById(client, id)`: answers `null` for a hidden notification. Its two callers are the push job and the
  realtime server, so one filter covers both (see below). `resolveNotificationsBySource` is not changed: a hidden
  notification is still resolved with its source.

### Push: `notifications/notificationFanoutJob.ts` (comments only)

`handleNotificationFanoutTask` reads the notification through `getNotificationById` and returns on `null` before it reads
preferences, holds for the sleep window, claims any `push_deliveries` row or sends. A job that was held and re-enqueued
for the wake time runs the same check again. Enabling the app module later queues no new job. The check is made once, at
the start of the run, without a lock: a run past it sends.

### Realtime: `packages/realtime/src/syncServer.ts` (one comment)

`forwardNotification` fetches through `getNotificationById`, so no `notification` frame (created or read-state) is sent
for a hidden notification. Only the comment on the existing `if (!notification) return` changed.

### Docs

`docs/architecture/data-model-and-writes.md`, _App modules_: one bullet, _Problems and notifications_.

### Not changed on purpose

- `readSempResolvedRecent` (`semp/sempStatusResolved.ts`), see the follow-ups.
- The `transcription` service entry of the status report and its queue counts (`detail`), which are not problems.
- `transcriptionFailed` problems specifically (out of scope; they follow from the same rule once the Transcripts
  database belongs to an app module, because they are `item_automation` problems of the recording's or transcript's item).
- Every other notification kind.

## Fixtures and helpers

No new shared fixture. The tests use `setAppModulesForTest(pool, tenantId, modules)` from
`backend/packages/data/src/testSupport/appModuleFixtures.ts` (re-exported by `testSupport/testDb.ts`), which sends the
production `PATCH /api/app-modules` handler. Local helpers of `appModulesProblems.test.ts` (`buildWorld`,
`failMetadataJob`, `notificationsOf`) are in that file; `failMetadataJob` enqueues the metadata job as the Library does
and runs `handleProcessLibraryMetadataTask` with a fetcher that throws, so the problem and both notifications are
written by production code.

## Existing tests changed, and why

None. The 43 existing test files that read problems or notifications, or that exercise the push job and the realtime
notification path (see Verification), pass unchanged.

## Tests added

- `backend/packages/data/src/__tests__/appModulesProblems.test.ts` (19 tests, real Postgres, a runtime-role pool, two
  tenants each with a Book and a Movie whose metadata jobs failed and a backup problem that names no item):
  - problems: the Book problem is in the report and in the four counts (status report, status summary, Overview,
    profile; a table) while Books is on; with Books off it leaves each of them and the other problems stay; with Books on
    again the report equals the report taken before, entry by entry; the stored row stays active; the Movie problem and
    the backup problem stay listed whichever app module is off; the switch of one tenant does not change the other's
    report or counts.
  - notifications: all five are listed unread; with Books off the two Book notifications leave the unread list and come
    back unread and unchanged; mark-all-read returns and reads only the three visible ones and leaves the Book ones
    unread; a visit of a hidden one answers `null` and leaves it unread, a visit of a visible one reads it, and it works
    once Books is on; `getNotificationById` is `null` for a hidden one; `resolveNotificationsBySource` resolves a hidden
    notification and the resolved list shows it only once Books is on; two tenants on the runtime pool and on a superuser
    pool that sees both, in both switch directions.
  - push: with Books on the problem of a Book is pushed once (a positive control) and its `automation_error` is not (its
    policy has `push: false`); a failure whose job was running when Books was switched off writes a new problem and a new
    `automation_error`, and `handleNotificationFanoutTask` sends nothing and claims no `push_deliveries` row for either;
    after Books is switched on both are listed unread, and fanning the problem out again sends once; the problem of a
    Movie is still pushed with Books off.
- `backend/packages/realtime/src/__tests__/closedNotificationFrames.test.ts` (1 test, a real sync server and socket and
  the production realtime hooks): with Books off the `automation_error` of a Book is written and no frame arrives while a
  control notification's frame does; with Books on a new one arrives.
- Mutation checks I ran (each reverted afterwards): removing the problem filter and making `NOT_CLOSED_SQL` a constant
  `true` failed 14 of the 19 tests; making only the `automation_error` branch never closed failed 7, only the
  `semp_problem` branch 6; the constant `true` failed the realtime test (the Book's frame arrived).

## Trace

| Task / criterion                                                                         | Delivered in                                                                       | Proven by                                                                                      |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1 problems out of the report and its count                                               | `sempStatusReport.ts`, `closedProblemSources.ts`                                   | `appModulesProblems.test.ts` problems block (report, summary, Overview, profile)               |
| 2 notifications out of the list and the unread count                                     | `notificationsStore.ts`                                                            | notifications block (unread list, mark-all-read, visit, by id, resolved, two tenants)          |
| 2 not pushed while disabled                                                              | `getNotificationById` read by `notificationFanoutJob.ts`                           | push block (a job that raised them while off; control and positive cases)                      |
| 3 nothing resolved, deleted or read                                                      | read-only SQL; `markAllNotificationsRead` and `visitNotification` skip hidden rows | stored row stays active; hidden ones stay unread; report and list equal after the switch is on |
| AC1 Book problem absent from report and `problemCount`, present again unchanged          | as Task 1                                                                          | report equality before and after; four counts                                                  |
| AC2 new `automation_error` not pushed, absent from list and count, listed unread when on | as Task 2                                                                          | push block, list after the switch is on                                                        |
| AC3 open databases behave as before                                                      | the expressions are false for them                                                 | Movie and backup problems and notifications while Books is off; Movie problem pushed           |
| realtime frame (follows from "pushed to the person")                                     | `getNotificationById` read by `syncServer.ts`                                      | `closedNotificationFrames.test.ts`                                                             |

## Deviations from the issue

1. **A helper file outside the Touches**: `appModules/closedProblemSources.ts`, because the report and the notification
   store share the SQL (a notification of a problem needs the problem's expression). `closedItemPaths.ts` also changed
   (`uuidOrNullSql` extracted so the same regex is not written twice).
2. **`notificationFanoutJob.ts` changes in comments only.** The check is in `getNotificationById`, which the push job and
   the realtime server both call, so a hidden notification sends no push and no frame by one filter. The realtime
   server's `syncServer.ts` and its new test file are outside the Touches for that reason.
3. **More than the list and the count is hidden**: the resolved list, a visit by id, `getNotificationById` and
   mark-all-read also leave out a hidden notification. A visit that returned the row would hand out its title and link,
   and mark-all-read that read it would change it ("nothing is marked read").
4. **"The unread count" has no server-side figure**: a client counts the unread list, which the change filters.
   `loadBadgeCounts` counts approvals, invitations and Inbox items, not notifications.
5. **`.github/scripts/write-safety-baseline.json` is refreshed**: the text of the `UPDATE`s of `visitNotification` and
   `markAllNotificationsRead` changed, which changes their fingerprints (two entries of `notificationsStore.ts` became
   one; the bulk sweep of `markAllNotificationsRead` is a legitimate zero-row case).

## Things a follow-up needs to know (not done here, out of scope)

- **`resolvedRecent` is not filtered.** `readSempResolvedRecent` lists problems resolved in the last seven days; a
  resolved `libraryAutomation` problem renders the _database's name_ (for example Books) in its title and a resolved
  `transcriptionFailed` one the item's name, and both are still listed while their app module is off. The Task names the
  active problems only. The leak matrix (issue 14) or a follow-up should filter its `SELECT FROM semp_problems` with
  `NOT problemSourceClosedSql(...)` (the same alias convention as the report), which also covers the item-sourced
  `transcriptionFailed` rows.
- A problem whose source item no longer exists is not closed (there is no database to look up) and stays listed.
- The two expressions read the switches without a lock, as the listings do; the push job checks once at its start.
- `getNotificationById` now answers `null` for a hidden notification. A new caller that needs the raw row (an operator
  tool) must not use it.
- With the Transcripts app module (a later issue) nothing here needs to change for `transcriptionFailed` problems or
  their `automation_error` notifications: they are `item_automation` rows of the recording's or transcript's item.

## Verification

All commands run in `/Users/davidtresnak/.bb/thread-storage/thr_wjc3ay93vv/wt/13/backend`, `ALLDOTS_TEST_WORKERS=2` for tests.

- `pnpm run lint`: PASS
- `pnpm run format:check`: PASS
- `pnpm run build`: PASS
- `pnpm run check:boundaries`: PASS (no dependency violations)
- `pnpm run check:write-safety`: PASS after `--update-baseline` (see deviation 5)
- `npx vitest run --config vitest.integration.config.ts` on 45 files (43 existing, 2 new): PASS, 1611 tests. The files: the two new ones, the
  tests that read the status report, summary, Overview or profile (`sempStatusReport`, `sempStatusSummary`,
  `sempStatusServices`, `sempStatusResolved`, `overviewSummary`, `profileAccountSummary`, `accountHandler`,
  `accountProfile`, `tenantIsolationRoutes`), the notification store and push tests (`notificationsStore`,
  `notificationFanoutJob`, `notify`, `sleepMuteFanout`, `pushDismissJob`, `pushBadgeRefresh`, `sempProblemNotification`,
  `calendarChangeNotifications`, `invitationNotification`, `guidanceNotificationWriter`, `notificationsHandler`,
  `sleepResyncWritePaths`), the realtime tests that forward notifications (`syncServer`, `realtime`,
  `closedDatabaseFrames`, `tenantIsolationRealtime`, `realtimeWiring`) and the producers of problems
  (`sempProblemsProducers`, `sempProblemsRecovery`, `library`, `libraryCoverRetry`, `transcriptionProblems`), plus the
  other files that name the changed functions (`publicSurface`, `tenantPurge`, `tenantForeignKeys`, `mailSendApproval`,
  `calendarAccountSync`, `aiBudgetResetJob`, `appModulesTrash`, `startupRepair`, `gateway`, `approvalRequestsHandler`,
  `bespokeListenerTenantScope`, `tenantIsolationJobs`).
- `npx vitest run --config vitest.e2e.config.ts services/alldots-api/src/__tests__/reconnect.e2e.test.ts`: PASS, 4 tests.
- No `*.unit.test.ts` file imports the changed code; the unit tier was not run.
- Nothing under `web/` or `mobile/` changed, so neither was run.
