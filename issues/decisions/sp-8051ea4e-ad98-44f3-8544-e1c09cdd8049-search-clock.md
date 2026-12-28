# Whose clock the search names an event on

Correction of `sp-8051ea4e-ad98-44f3-8544-e1c09cdd8049` ([shared-spaces-10 19/19]): the Task, `## Touches`, the scope and the
acceptance criteria.

## Question

1. The record converts a space's match from the space's clock to the person's and says that `/api/search` answers on the space's
   clock. For an event with its own `timeZone` it answers the stored wall clock of that zone. In a space on UTC, an event of
   09:00-10:00 in Prague is on the agenda of a person in Prague at 09:00-10:00 and in the search at 10:00-11:00, and near midnight
   on the wrong day. Does this issue repair the answer of the server, or is it a known limit?
2. "The clock is asked only for the spaces that have a match": also for a space whose matches have no day?
3. A throwaway test of the first point showed that an event with the zone `+02:00` makes the search fail, and the timeline as well. Is
   that caught in the search, or repaired where the zone is read?

## Options considered

1. The clock of the subtitle:
   - *A known limit.* Rejected. A timed event that a member attaches to a space always carries its zone, so a space in another
     zone than its events is an ordinary case, and the new search would show a wrong time next to the agenda's right one.
   - *Send the event's zone and convert in the app.* Rejected: a new part of the answer for every client, while the Overview and an
     agent would still read the wrong clock.
   - *Convert in `/api/search`.* Chosen. `domain-calendar-tasks-and-media.md` already has the rule: readers convert to the tenant's
     wall clock before they compare or show anything. The search is a reader that did not.
   - *Leave an event that cannot be converted out of the answer, as the timeline does.* Rejected: the search would not find an event
     that is there, and `total` would not match the results.
2. The spaces whose clock is asked:
   - *Every space with a match.* Rejected: a match without a day is not shown, so its space would be named as missing for nothing.
   - *Those that have a match with a day.* Chosen.
3. The fixed offset:
   - *Catch the error in the search only.* Rejected: the agenda of everyone who sees the event would still fail.
   - *Refuse it in `readEventTimeZone` only.* Rejected: the same function judges what the sync writes, so the sync would skip the Google
     event, and the person would not see it at all.
   - *Refuse it in `readEventTimeZone` and in `validZone` of the Google adapter, by one shared rule.* Chosen: three small edits.
   - *Use the rule for subscribed calendars and invitations too.* Rejected here. An offset as the `TZID` of one event fails the import of
     that calendar, but nothing else; it is a defect of its own, for a follow-up. An invitation reads the instant correctly.

## Decision

All three points are adopted, the third with the Google adapter.

## Reason

**Everybody who reads the subtitle wants the tenant's clock.** `searchItemGroups` has one caller, the `search` operation. It serves
`GET /api/search` and the agents' tool. The app's Overview, its Calendar tab and the Mac's palette show the parts as they come. The web
app and the Android app do not call the search, and no export does. An agent that finds an event and then changes its time writes the
tenant's wall clock (`zonedEventEditTransform`), so it has to read the same clock. In a person's own tenant the answer gets right too,
for an event their calendar holds in another zone.

**The tenant's zone.** It is read for each search and nothing converted is stored, so a change holds at once. A tenant without the
setting has the default zone that every other reader takes, and an invalid zone is refused when it is written.

**The fixed offset.** `IANAZone.isValidZone("+02:00")` is true, while `assertValidTimezone`, which every conversion calls, refuses it. An
editor cannot store it: `timeZone` is refused for every writer but the calendar's own (`owner_violation`), and a card confirmed into a space
gives the zone of a tenant, which is validated. The Google adapter accepts it from an event or a calendar; whether Google ever sends one is
not known. In the throwaway test the sync stored it, and then the timeline, the reminders and an edit of the event's time failed with a
`ValidationError`. With the two functions changed the timeline and the reminders answered, the edit was accepted, the sync was refused, and
an event of 09:00 at `+02:00` in a calendar in Prague was read as 08:00 in Prague in November, the same instant. The tests of the
timeline, the agenda, the series, the search, the Google adapter and the account sync passed. The one of 400 events, which measures
time, failed once on the busy machine and passed when it ran alone.

Every caller of `readEventTimeZone` already handles `undefined`, for an unknown zone name:

| Caller | With `undefined` |
| --- | --- |
| timeline, agenda, reminders | the event is left out and logged |
| calendar feed, expansion and materialization of a series | no entry, no occurrence |
| an edit of the times | stored as given |
| reset of an occurrence, exceptions and answers of a bound series, a push | the tenant's zone, or the exception's own |
| the check of a write | refused |

The CalDAV and Graph adapters ask for a `/` in the name, so they never answer an offset.

**The cost.** Two short statements for a group that has such an event, and none otherwise. The median of 60 searches with 50 results in
the test database was 9 to 12 ms without a zone and 17 to 20 ms with 50 events in another zone.

The throwaway test ran `readZonedSchedule` in `buildSubtitleParts` with a tenant in Prague:

| Stored | Answered |
| --- | --- |
| 2026-10-16 09:00-10:00, New York | 2026-10-16 15:00-16:00 |
| 2026-10-16 22:00-23:00, New York | 2026-10-17 04:00-05:00 |
| 2026-10-16 03:00-04:00, Tokyo | 2026-10-15 20:00-21:00 |
| 2026-10-16 17:00-18:00, New York | 2026-10-16 23:00-24:00 |
| all day with a zone; no zone; an unknown zone; an unreadable day; `+02:00` once it counts as unreadable | as stored |

The 42 existing cases of `searchItemsQuery.test.ts` passed with it, and `check:boundaries` found nothing. The app reads `24:00` as the end
of a day already (`ClockTime`).

## Exact changes

### sp-8051ea4e-ad98-44f3-8544-e1c09cdd8049

Old:

```text
  space before the matches are grouped by day and sorted. An all-day match names a day and is not moved. The
```

New:

```text
  space before the matches are grouped by day and sorted. That holds for an event with its own `timeZone` only with the change of
  `/api/search` below. An all-day match names a day and is not moved. The
```

Old:

```text
  answered for the other kind is shown. The clock is asked only for the spaces that have a match; a space whose clock is not
  known is left out with all its matches and named. A failed personal search fails the search, as today.
```

New:

```text
  answered for the other kind is shown. The clock is asked only for the spaces that have a match with a day; such a space whose clock
  is not known is left out with all its matches and named. A failed personal search fails the search, as today.
```

Added:

```text
**`/api/search` names the day and the times of an event on its tenant's clock.** Today the subtitle has the stored values, which for
an event with its own `timeZone` are the wall clock of that zone.

- An event with a start time and its own `timeZone` is converted as the timeline converts it (`readZonedSchedule`, which uses
  `scheduleInTenantZone`): the day, the start and the end, an end at midnight as `24:00`. An all-day event, an event without a zone and
  a task stay as stored.
- An event whose zone, day or times cannot be read keeps its stored values and does not fail the search.
- The tenant's zone is read with `getCalendarClock` once for a group of results, and only when one of them is an event with its own
  zone. Nothing converted is stored, so a changed zone of the tenant holds from the next search on.

**A fixed offset is no zone of an event.** `readEventTimeZone` accepts `+02:00`, which its comment and the architecture document
exclude and every conversion refuses with an error. Only the calendar sync can store it, from a Google event; one such event then
fails the timeline, the agenda and the reminders of everyone who sees it.

- `readEventTimeZone` answers a fixed offset with `undefined`, like any unknown zone, by the rule of `assertValidTimezone`, which both
  share. So the timeline, the agenda and the reminders leave the event out, the search keeps its stored values, and a write of such a
  zone is refused.
- `validZone` of the Google adapter follows the same rule, so an event that comes with an offset is stored at the same instant on the
  clock of its calendar's zone. Without this the sync would skip the event. The CalDAV and Graph adapters accept no offset already.

```

Added:

```text
- `backend/packages/data/src/search/searchSubtitleParts.ts`, `searchItemsQuery.ts` (when the zone is read there) and
  `backend/packages/data/src/calendar/timelineRead.ts` (exports `readZonedSchedule`)
- `backend/packages/data/src/timezone.ts` (the shared rule), `backend/packages/data/src/calendar/syncedEventFields.ts`
  (`readEventTimeZone`) and `backend/packages/data/src/calendar/sync/adapters/google/googleCalendarMapping.ts` (`validZone`)
- `backend/packages/shared/src/genericOperations/schemas.ts`: the comment of the subtitle's parts says whose clock they are on
- `backend/packages/data/src/__tests__/searchItemsQuery.test.ts`, `syncedEventTimes.test.ts` and `googleCalendarAdapter.test.ts`
- `docs/architecture/domain-calendar-tasks-and-media.md`, *Event times and zones*: the sentence "Readers convert to the tenant's wall
  clock before they compare or show anything" names the search's subtitle too, and that it keeps the stored values of an event it
  cannot read
```

Old:

```text
The iPhone and iPad app through the shared code. The Mac's calendar search uses the same ViewModel; the Mac app has no screens
for spaces and its SDK is composed without them, so its search stays as it is.
```

New:

```text
The iPhone and iPad app through the shared code, the subtitle of an event in `/api/search`, which every search reads, and a fixed
offset as the zone of an event. The Mac's calendar search uses the same ViewModel; the Mac app has no screens for spaces and its SDK
is composed without them, so it asks the personal tenant only, as today.
```

Old:

```text
- The backend: `/api/search` is served in a space already.
- The Overview's search: the times in its results stay as the server sends them, and its notice of a space that did not answer
  stays hidden when nothing was found.
```

New:

```text
- The backend, except the subtitle of an event and the fixed offset (Task): `/api/search` is served in a space already.
- A fixed offset as the `TZID` of an event in a subscribed calendar, which fails the import of that calendar only.
- The Overview's search: the times in its results stay as the server sends them, those of a space on the space's clock, and its
  notice of a space that did not answer stays hidden when nothing was found.
```

Old:

```text
- A space whose search fails for both kinds, and one with a match whose clock is not known, are left out and named once; a space
  that fails for one kind is named and its matches of the other are shown; when nothing else matches, the phase is `EMPTY` and
  `unavailableSpaces` still names them. Ending the search shows the names of the agenda's own missing spaces again.
```

New:

```text
- A space whose search fails for both kinds, and one that has a match with a day and whose clock is not known, are left out and
  named once; a space that fails for one kind is named and its matches of the other are shown; when nothing else matches, the phase is
  `EMPTY` and `unavailableSpaces` still names them. Ending the search shows the names of the agenda's own missing spaces again.
```

Added:

```text
- In `searchItemsQuery.test.ts`: an event with a `timeZone` other than the tenant's is answered with the day and the times of the
  tenant's clock, also when that is another day and when it ends at the tenant's midnight; an all-day event, an event without a zone and a
  task are answered as stored. An event with an unreadable zone, day or time and one with the stored zone `+02:00` are answered with
  their stored values, next to a converted one in the same answer.
- In `syncedEventTimes.test.ts`: with an event stored with the zone `+02:00` next to a readable one, the timeline and the reminders answer
  with the readable one, and a change of the stored one's time is accepted. The calendar sync is refused when it stores `+02:00`.
- In `googleCalendarAdapter.test.ts`: an event whose `timeZone` is `+02:00` is read at the same instant in its calendar's zone.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
