---
schemaVersion: 1
id: "sp-4f4d8c0f-cf6a-46ff-a37f-6b28ea95dc75"
title: "[shared-spaces-8 16/25] End a suspended member's calendar feed, and show a space's calendar completely and without cancelled reminders"
kind: "implementation"
state: "closed"
stateReason: "completed"
labels: ["spec:approved"]
parent: "sp-0ab21926-948a-400e-a70d-c16a7554ead6"
assignees: []
milestone: null
createdAt: "2026-12-22T12:36:49.618Z"
updatedAt: "2026-12-22T15:23:50.585Z"
closedAt: "2026-12-22T15:23:50.585Z"
source: null
approval: {"specSha256":"4251f5d839715d9a4dc9f40e26b2cd4f6e3bbe6a0eed98542fd6243565f6d2da","source":"repository","actor":"claude-delegated-by-david","at":"2026-12-22T12:43:06.750Z"}
resolution: {"pullRequests":[],"commit":"b14d96d5797d2c8623621bc3e3fa877ba216d031","at":"2026-12-22T15:23:50.585Z"}
---
**Blocked by:** none

## Context

Part of the shared spaces program (sp-8f57fc03-6223-440a-a6b1-525a9f722da6), epic
sp-0ab21926-948a-400e-a70d-c16a7554ead6. An independent review of the program's merged code found three defects in how
a space's calendar leaves the server: in the iCalendar feed that a member follows through a secret link, and in the
reminders. All three were proven with an integration test on the runtime-role pool. Paths are under
`backend/packages/data/src/` unless they say otherwise.

**A suspended account keeps reading the space.** `GET /api/calendar/feeds/<token>` needs no session: the token is the
credential. `serveSpaceCalendarFeed` (`calendar/spaceCalendarFeed.ts`) finds the link's member with
`findCalendarFeedOwner` (`tenancy/spaceCalendarFeedsStore.ts`), which reads `space_calendar_feeds` alone, and then
checks the membership and the status of the space with `getActiveSpaceMembership`. Nothing reads the status of the
member's own account. `suspendAccount` (`tenancy/accountsAdminStore.ts`) sets the personal tenant to `suspended` and
revokes the sessions and push subscriptions; the membership stays `active` and the link's row stays. So the link of a
suspended account answers 200 with the names, places and descriptions of the space's events, including events created
after the suspension, for as long as the account and the membership exist. The suspended person cannot revoke it
either, as their session answers 401. For a session the rule is recorded: a suspension stops the next request
(`docs/architecture/tenancy-and-security.md`, *Sessions and login*). The feed link is a credential of the same account
and escapes it.

**The feed drops the later occurrences of a repeating event.** The feed promises one `VEVENT` per occurrence from 30
days back to 365 days ahead (`issues/decisions/sp-d67c6628-1b53-4d47-a4a0-fd6185c67c39.md` section 6).
`readSpaceCalendarFeed` reads that window with one `readCalendarTimeline` call, and `expandEventOccurrences`
(`calendar/eventOccurrences.ts`) keeps the first `MAX_OCCURRENCES_PER_SERIES` (100) entries of each series. That cap
was made for the timeline, whose route bounds a range to 93 days; the feed reads 396 days. A daily series therefore
ends about 69 days ahead in the subscriber's calendar, and any series with more than 100 occurrences in the window
ends early. The feed writes no `RRULE`, so the calendar app cannot fill the gap, and nothing tells the member. The
test `__tests__/spaceCalendarFeed.test.ts` asserts the cut: 100 entries of a weekday series.

**A cancelled event still reminds.** When the provider deletes a bound event, `cancelEvent`
(`calendar/sync/boundEventSync.ts`) sets the system-owned `cancelled` on the space Event, and on its exceptions when
it is a series. The Event is not trashed and the members' own `alertMinutes` stay. Before the program a provider's
deletion always trashed the Event, and the readers of reminders still assume that:

- `reminderInputs` (`calendar/timelineRead.ts`) gives a cancelled entry the member's `alertMinutes` and
  `travelMinutes` next to `status: "cancelled"`. The mobile app plans its notifications from exactly these two fields
  and does not look at the status (`PlanDeviceReminders`, `mobile/shared/domain`), so every member with an alert is
  reminded of a cancelled meeting, and of each remaining occurrence of a cancelled series;
- `toReminder` (`calendar/remindersFeedRouteHandler.ts`) passes a fixed `cancelled: false` to `computeReminderFireAt`,
  which does suppress a cancelled item, so `GET /api/calendar/reminders` lists the event too;
- `FIRE_TIME_KEYS` (`calendar/remindersResyncHooks.ts`) lacks `cancelled`, so the cancellation wakes no device and a
  notification that is already planned fires.

The recorded rule is that nothing fires for a cancelled occurrence (sp-1601c9f8-0a3e-473e-9370-1c47f71ad0aa); for a
personal event the same deletion empties the reminders and wakes the device.

## Task

1. **A link works only while its member's account is active.** `findCalendarFeedOwner` returns the member only when
   the tenant of the member's `users` row has the status `active`; any other status is `null`, which already becomes
   the uniform 404. Do not add the check to `getActiveSpaceMembership`: the sync, bindings and merge proposals share
   it. A read that passed the check before the suspension committed may finish, as an authenticated request does.
   - Decision (delegated): the link's row stays, so the same link answers again after the account is reactivated.
     Suspension is reversible and leaves the membership alone; the member can still replace or revoke the link. Do not
     delete rows in `suspendAccount`.
   - State the condition in the docstrings of `findCalendarFeedOwner`, `serveSpaceCalendarFeed` and
     `createCalendarFeedRequestListener`.
2. **The feed holds every occurrence of its window.** The caller of the timeline chooses the cap per series: an optional
   field of the input of `readCalendarTimeline`, carried by `CalendarTimelineContext` and `EventOccurrenceRange` to the
   cut in `expandEventOccurrences`, with `MAX_OCCURRENCES_PER_SERIES` as its default. The feed passes a named constant
   of its own.
   - Decision (delegated): the feed's bound is 1000 entries per series. A rule gives at most one date a day, so the
     window holds 396 plus the few that began before it or were moved into it; the bound only guards against stored
     nonsense. The read that reaches it logs a warning with the series' id and no content.
   - Keep the single timeline read; do not read the window in slices, which would repeat every source on each poll. Do
     not raise the shared constant. The timeline route, the agenda, the agent tool, the reminders feed and
     `nextOccurrenceDate` keep 100, and the source of subscribed events keeps its own cut.
   - Correct the assertion of 100 entries in `spaceCalendarFeed.test.ts` to the real count.
3. **A cancelled event reminds nobody.** Decision (delegated): fix it on the server alone, which also corrects the
   installed apps.
   - `reminderInputs` answers `null` for both `alertMinutes` and `travelMinutes` of an Event whose `cancelled` is
     `true`. Virtual occurrences copy their series' entry and stored ones carry their own `cancelled`, so both follow.
     The entry keeps its status, and the feed keeps `STATUS:CANCELLED`.
   - `toReminder` passes whether the entry is a cancelled Event instead of the constant, and its comment says what is
     true.
   - `cancelled` joins `FIRE_TIME_KEYS`, so the write that cancels queues the debounced resync of the space in its own
     transaction.
   - The members' values in `member_property_values` stay as they are, and the item routes and the details sheet still
     show them.
4. **Documents.**
   - `docs/architecture/tenancy-and-security.md`, *Secret links*: a link whose member's account is not `active` answers
     the same 404, and answers again after a reactivation.
   - `docs/architecture/domain-calendar-tasks-and-media.md`: *Space calendar feed* (the same condition; the feed is not
     subject to the timeline's 100 entries, and its own bound); *Calendar timeline* (100 is the default of the cap; the
     reminder inputs of a cancelled Event); *Reminders and resync pushes* (a cancelled Event is not listed; `cancelled`
     among the keys that queue a resync).
5. **Tests.** Integration tests for the acceptance criteria. The cancellations come from a real sync pass over the fake
   provider (`testSupport/accountCalendarFixture.ts`), never from a direct write of `cancelled`.

## Touches

- backend/packages/data/src/tenancy/spaceCalendarFeedsStore.ts (`findCalendarFeedOwner`)
- backend/packages/data/src/calendar/spaceCalendarFeed.ts
- backend/packages/data/src/calendar/eventOccurrences.ts
- backend/packages/data/src/calendar/timelineRead.ts (`reminderInputs`, the input and context of `readCalendarTimeline`)
- backend/packages/data/src/calendar/timelineSources.ts (`CalendarTimelineContext`)
- backend/packages/data/src/calendar/remindersFeedRouteHandler.ts (`toReminder`)
- backend/packages/data/src/calendar/remindersResyncHooks.ts (`FIRE_TIME_KEYS`)
- backend/services/alldots-api/src/calendarFeedHandler.ts (one docstring)
- backend/packages/data/src/__tests__/spaceCalendarFeed.test.ts
- backend/packages/data/src/__tests__/cancelledSpaceEventReminders.test.ts (new; sp-197efb98-a596-4332-9cb8-2b6b0615c957 edits
  `boundCalendarSync.test.ts`)
- backend/services/alldots-api/src/__tests__/calendarFeedHttp.test.ts
- docs/architecture/tenancy-and-security.md (*Secret links* only)
- docs/architecture/domain-calendar-tasks-and-media.md (*Calendar timeline*, *Space calendar feed*, *Reminders and
  resync pushes* only; other open issues edit *Calendar bindings*)

## Scope

### In scope

- The account's status on the feed link, the feed's cap per series, and the reminders of an Event marked `cancelled`.

### Out of scope

- `calendar/sync/boundEventSync.ts` and `calendar/materializeEventOccurrence.ts`, which sp-35b9d46a-0b26-45fe-a2b7-b25cadad2a10 changes. An occurrence
  that a member stores out of a series that is already cancelled starts without `cancelled`; this issue does not
  change that.
- The mobile apps: no change of `PlanDeviceReminders`, no release needed.
- Deleting links on suspension, and any other change of `suspendAccount` or `reactivateAccount`.
- Deleting accounts and spaces, and the feed rows they erase (sp-5c296bba-e8c5-4546-9ec0-e3b8f1cdc469).
- The entries of subscribed calendars (`calendar/timelineSubscribedEventSource.ts`).
- An `RRULE` in the feed, crossing out cancelled events in the calendar views, and bringing a cancelled event back.

## Acceptance criteria

- After `POST /api/admin/accounts/:userId/suspend` for a member with a link that read 200, the link answers 404 with the
  same body and headers as an unknown token, also after another member adds an event (HTTP integration test on the
  runtime-role pool, next to the replaced, revoked, left and removed links; it fails without the fix).
- In the same test the links of the space's other members still answer 200 with the events, and after
  `POST /api/admin/accounts/:userId/reactivate` the suspended member's link answers 200 again.
- A feed read at 2026-12-01 of a space with an open-ended daily series that began before the window holds 396 `VEVENT`s
  of it, one for each day from 2026-11-01 to 2027-12-01, 2027-06-01 and 2027-12-01 included (integration test).
- An open-ended Monday-to-Friday and an open-ended Tuesday-and-Thursday series each have a `VEVENT` for every rule date
  in the window. The existing Standup test expects 261 entries, the weekdays from 2026-12-02 to 2027-12-01
  (integration tests).
- `readCalendarTimeline` without the new field still returns at most 100 entries per series, and the existing tests of
  the cap in `eventOccurrences.test.ts` pass unchanged.
- After the provider deletes a bound single event and a pass runs, `GET /api/calendar/reminders` in the space lists it
  for no member, neither the one whose calendar it came from nor another who set their own alert (integration test).
- After the provider deletes a bound series, the reminders list none of its occurrences, neither a virtual one nor a
  stored exception. When it deletes one exception only, that occurrence no longer reminds and the others still do
  (integration tests).
- The space's timeline still returns the cancelled entries with the status `cancelled`, now with `alertMinutes` and
  `travelMinutes` `null`; a live event of the same space keeps the member's values and still reminds (integration test).
- The pass that cancels leaves one `reminders-resync:<space id>` job; a second pass without a change at the provider
  queues none once that job is gone (integration test).
- The members' stored `alertMinutes` and `travelMinutes` of the cancelled Event are the same before and after, and the
  feed still writes `STATUS:CANCELLED` for it (integration test).
- The named document sections state the behaviour above.

## Execution

- Model: `claude-opus-5-6`.
- The program integrates on the branch `feature/shared-spaces`. Work in a worktree created from
  `origin/feature/shared-spaces`; the pull request targets `feature/shared-spaces`, never `develop`.
- Load `implement-issue` first, then the topic skills the Task touches.
- Write the failing test of a defect first and see it fail for the reason the Context gives, then fix the code.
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
