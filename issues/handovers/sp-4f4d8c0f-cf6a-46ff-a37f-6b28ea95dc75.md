# Handover for sp-4f4d8c0f-cf6a-46ff-a37f-6b28ea95dc75

Repository-Issue: sp-4f4d8c0f-cf6a-46ff-a37f-6b28ea95dc75

## Delivered behavior

- **A calendar feed link follows its member's account** (`tenancy/spaceCalendarFeedsStore.ts`): `findCalendarFeedOwner`
  joins the member's `users` row and its tenant and answers `null` unless that tenant is `active`, which the public
  listener turns into the uniform 404. The link's row stays, so the same link answers again after a reactivation.
  `getActiveSpaceMembership` and `suspendAccount` are unchanged.
- **The feed holds every occurrence of an Event series in its 396 days**: `readCalendarTimeline` takes an optional `maxEntriesPerSeries`,
  carried by `CalendarTimelineContext` to the cut in `expandEventOccurrences`. Without it the cap stays
  `MAX_OCCURRENCES_PER_SERIES` (100) and nothing is logged. The feed passes 1000 (`MAX_FEED_ENTRIES_PER_SERIES`); a series
  that reaches a cap a caller set is logged as a warning with `seriesId` and `maxEntries`.
- **A cancelled Event reminds nobody**: `reminderInputs` answers `null` for `alertMinutes` and `travelMinutes` of an Event
  whose `cancelled` is `true`, `toReminder` passes the entry's cancelled status, and `cancelled` is one of
  `FIRE_TIME_KEYS`, so the write that cancels queues the space's reminders resync. The stored member values and the
  feed's `STATUS:CANCELLED` stay. The installed apps need no release.
- `fold` (`calendar/icalendarWriter.ts`) counts octets with `Buffer.byteLength`: the feed repeats a series' description in
  each entry, so folding dominates a poll. The output is the same.
- **Documents**: *Secret links* (`tenancy-and-security.md`); *Calendar timeline*, *Space calendar feed*, *Reminders and
  resync pushes* (`domain-calendar-tasks-and-media.md`).

## Tests

- `packages/data/src/__tests__/cancelledSpaceEventReminders.test.ts` (new): single event, series with a stored exception,
  one deleted exception and the resync job, each cancelled by a sync pass over the fake provider.
- `spaceCalendarFeed.test.ts`: whole-window series with a fixed and a raw rule, the 1000 bound.
- `services/alldots-api/src/__tests__/calendarFeedHttp.test.ts`: suspend and reactivate through the admin routes.

## Known limits

- An occurrence that a member stores out of an already cancelled series starts without `cancelled`, so it can remind
  again; the issue leaves this to `calendar/materializeEventOccurrence.ts`.
- Cancelling a series takes the space's resync job key before the rows of its exceptions, so a member's write of their own
  alert on such an exception at that moment can end one of the two transactions with `40P01`. An API write is retried;
  the pass rolls back and a later one repeats it. Locking the rows first belongs in `calendar/sync/boundEventSync.ts`.
- The calendar push of a bound Event (`calendar/sync/boundEventPushJob.ts`) does not read the status of the member's
  account, so a suspended member's calendar still receives a space's changes when it is the source. Read in the code, not
  tested.
- Subscribed calendars keep their own cut of 100 entries per series (`calendar/timelineSubscribedEventSource.ts`).
- A space's timeline, and so its feed, fails when the space holds a recurring subscribed event: `applyMemberDay`
  (`calendar/timelineMemberDay.ts`) looks its `<row id>@<date>` entry id up as a uuid. No code creates a calendar of kind
  `subscription` and a member's write of `kind` is refused, so no space holds one. Whoever adds that has to fix it.
