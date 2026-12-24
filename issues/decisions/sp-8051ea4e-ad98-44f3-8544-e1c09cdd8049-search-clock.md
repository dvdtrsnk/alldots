# Whose clock the search names an event on

Correction of `sp-8051ea4e-ad98-44f3-8544-e1c09cdd8049` ([shared-spaces-10 19/19]): the Task, `## Touches`, the scope and the
acceptance criteria.

## Question

1. The record converts a space's match from the space's clock to the person's and says that `/api/search` answers on the space's
   clock. For an event with its own `timeZone` it answers the stored wall clock of that zone. In a space on UTC, an event of
   09:00-10:00 in Prague is on the agenda of a person in Prague at 09:00-10:00 and in the search at 10:00-11:00, and near midnight
   on the wrong day. Does this issue repair the answer of the server, or is it a known limit?
2. "The clock is asked only for the spaces that have a match": also for a space whose matches have no day?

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

## Decision

Both points are adopted. Added to the first: a value that cannot be converted never fails the search.

## Reason

**Everybody who reads the subtitle wants the tenant's clock.** `searchItemGroups` has one caller, the `search` operation. It serves
`GET /api/search` and the agents' tool. The app's Overview, its Calendar tab and the Mac's palette show the parts as they come. The web
app and the Android app do not call the search, and no export does. An agent that finds an event and then changes its time writes the
tenant's wall clock (`zonedEventEditTransform`), so it has to read the same clock. In a person's own tenant the answer gets right too,
for an event their calendar holds in another zone.

**The tenant's zone.** It is read for each search and nothing converted is stored, so a change holds at once. A tenant without the
setting has the default zone that every other reader takes, and an invalid zone is refused when it is written.

**The event's zone.** `+02:00` passes `readEventTimeZone`, which also judges what is written, and is refused by the conversion with a
`ValidationError`. In a throwaway test one such event made the whole search fail. So the record has the stored values kept for it.

**The cost.** Two short statements for a group that has such an event, and none otherwise. The median of 60 searches with 50 results in
the test database was 9 to 12 ms without a zone and 17 to 20 ms with 50 events in another zone.

The throwaway test ran `readZonedSchedule` in `buildSubtitleParts` with a tenant in Prague:

| Stored | Answered |
| --- | --- |
| 2026-10-16 09:00-10:00, New York | 2026-10-16 15:00-16:00 |
| 2026-10-16 22:00-23:00, New York | 2026-10-17 04:00-05:00 |
| 2026-10-16 03:00-04:00, Tokyo | 2026-10-15 20:00-21:00 |
| 2026-10-16 17:00-18:00, New York | 2026-10-16 23:00-24:00 |
| all day with a zone; no zone; an unknown zone; `+02:00`; an unreadable day | as stored |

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
- An event whose zone, day or times cannot be read or converted keeps its stored values. It never fails the search, also not with a zone
  such as `+02:00`, which `readEventTimeZone` accepts and the conversion refuses.
- The tenant's zone is read with `getCalendarClock` once for a group of results, and only when one of them is an event with its own
  zone. Nothing converted is stored, so a changed zone of the tenant holds from the next search on.

```

Added:

```text
- `backend/packages/data/src/search/searchSubtitleParts.ts`, `searchItemsQuery.ts` (when the zone is read there) and
  `backend/packages/data/src/calendar/timelineRead.ts` (exports `readZonedSchedule`)
- `backend/packages/shared/src/genericOperations/schemas.ts`: the comment of the subtitle's parts says whose clock they are on
- `backend/packages/data/src/__tests__/searchItemsQuery.test.ts`
- `docs/architecture/domain-calendar-tasks-and-media.md`, *Event times and zones*: the sentence "Readers convert to the tenant's wall
  clock before they compare or show anything" names the search's subtitle too, and that it keeps the stored values of an event it
  cannot convert
```

Old:

```text
The iPhone and iPad app through the shared code. The Mac's calendar search uses the same ViewModel; the Mac app has no screens
for spaces and its SDK is composed without them, so its search stays as it is.
```

New:

```text
The iPhone and iPad app through the shared code, and the subtitle of an event in `/api/search`, which every search reads. The Mac's
calendar search uses the same ViewModel; the Mac app has no screens for spaces and its SDK is composed without them, so it asks the
personal tenant only, as today.
```

Old:

```text
- The backend: `/api/search` is served in a space already.
- The Overview's search: the times in its results stay as the server sends them, and its notice of a space that did not answer
```

New:

```text
- The backend, except that the subtitle of an event names its day and times on its tenant's clock: `/api/search` is served in a space
  already.
- The Overview's search: the times in its results stay as the server sends them, those of a space on the space's clock, and its notice of a space that did not answer
```

Old:

```text
- A space whose search fails for both kinds, and one with a match whose clock is not known, are left out and named once; a space
```

New:

```text
- A space whose search fails for both kinds, and one that has a match with a day and whose clock is not known, are left out and named once; a space
```

Added:

```text
- In `searchItemsQuery.test.ts`: an event with a `timeZone` other than the tenant's is answered with the day and the times of the
  tenant's clock, also when that is another day and when it ends at the tenant's midnight; an all-day event, an event without a zone and a
  task are answered as stored. An event with an unreadable zone, day or time and one with the zone `+02:00` are answered with their stored
  values, next to a converted one in the same answer.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
