# Cancelled extra dates

Correction of `sp-1dc992e5-c401-4ec9-8faf-366769713f05` ([shared-spaces-10 32/32]): the Task, `## Touches`, the scope and the acceptance criteria. Asked by the controller of the program, after the first attempt (pull request #2447, head `77a81a3d1`) ended blocked: each of
five rounds of review found a new defect in how the exclusion of an extra date (`RDATE`) is read and written.

## Question

How does a write of the schedule keep the lines of a series that the Events model does not hold, without making any ordinary flow worse than it is now?

Why the first attempt did not end: it kept the exclusion of an extra date at the provider. A pass reads such an exclusion into `exceptionDates`, and everything behind the adapters (the merge, a new start time, a new rule, the reset of a day) takes each entry there for a day of the rule.
So the attempt began to leave it out of the reading, which removed the one sign by which the sync knows that an extra date was cancelled.

## Options

| | Way | Result |
|---|---|---|
| A | The first attempt, widened: a new start time renames only the exclusions at the former start (`syncedEventFields.ts`, `eventMerge.ts`, `remoteEventPatch.ts`, `boundEventMove.ts`), and the adapters report the exclusion of an extra date again | Not tried, judged by reading. It teaches four more places what an extra date is, for a line the app does not show, in files that sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 and sp-7fb7905b-f3ba-476a-89ff-0415b06e835c change |
| B1 | Reading as now. A write keeps the extra dates and their exclusions word for word | Tried. The kept exclusion is read again. After a new rule the calendar hides the regular occurrence of that day, since it compares the exclusions of its own rules by day, and the next new time takes it off at the provider. Both are worse than now |
| B2 | Reading as now. A write keeps every extra date, but one that is excluded and that the write would bring back, since the Event's list does not name it any more | Tried and chosen |
| C | Reading as now. A write of the schedule of such a series is refused as `unsupported` | Tried. The app shows the new time, or the day as cancelled. The provider keeps the old state, the push ends as `failed`, and nobody is told. This is worse than now for every member who moves such a meeting |

## Evidence

One file of flows, run in a space and in the personal calendar, against the CalDAV server of the tests and a Google fake with instances: an extra date on a day of the rule and on another day, excluded by an `EXDATE`, by one in UTC, as a cancelled instance or override, or removed; with and without a
version of its own; then a new length, start time, whole days, a new rule, a cancelled day, a trash and a restore, also after a push that stopped, with a new reading in between. Each step compares the days at the provider and what the app holds. "Now" is `b0a2e2fa7`.

| Flow | Now | #2447 | B1 | B2 |
|---|---|---|---|---|
| Google: a new time, a new rule or one cancelled day, and `RDATE`, `EXRULE` or a second `RRULE` | lines lost | kept | kept | kept |
| CalDAV: a second `RRULE` | lost | kept | kept | kept |
| CalDAV: a cancelled extra date, then a new time | it is back | cancelled | cancelled | cancelled |
| RESET-1: a cancelled extra date that has a version of its own | kept as cancelled | **the regular occurrence is written over it** | as now | as now |
| STOP-1: that version trashed in a space, the push stops, the day is restored | sent | sent, by a further change in `boundEventPushJob.ts` | as now | as now |
| An excluded extra date on a day of the rule, then a new rule and a new reading | the day is shown | shown | **the day is hidden** | as now |
| NAME-1, NAME-2: an excluded extra date on a day of the rule, then a new time | the regular occurrence of the day is taken off | stays | taken off, also after a new rule in between | as now |
| KIND-1: a new kind (whole days, a time) | one kind per write | one kind | one kind | as now: nothing foreign is left to mix |
| DAY-1: an extra date beside an excluded day of the rule, a new time, whole days, a time | Google: lost. CalDAV: kept | kept | kept | kept |

On CalDAV what the app holds is the same with B2 as now in each of the 366 steps compared; at the server the difference is that cancelled extra dates do not come back. On Google the app differs only where an exclusion is written in UTC, which is read at its right start. The flows that the
attempt broke hold on `b0a2e2fa7` and with B2. With B2 pass the tests of the CalDAV adapter, `boundEventKeptDays`, `occurrenceReset`, `boundCalendarWriteThrough`, `calendarEventPush`, `boundEventOverwrittenPush`, `boundEventCalendarMove`, `boundEventSeriesFuture`,
`boundEventOccurrences`, `calendarPushReadsProvider`, `boundSeriesTakeover`, `calDavUnfinishedPass` and `calendarUnsentCopies`, unchanged. Of the Google adapter's three cases change, by the read that now comes first.

> **Changed on 2026-12-25 by `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`.** The row NAME-1, NAME-2 no longer holds: after a new start time the regular occurrence of the day stays, and the exclusion of the extra date keeps its own start. This is the first half of A, the renaming of only the exclusions at the former start; the reading of the provider's lines and B2 stay as decided here.

## Decision and reason

B2.

- A cancelled extra date is no day for anybody. Taking it out changes nothing that a calendar shows, and leaves no exclusion behind that the rest of the sync would misunderstand. So there is no mixed line and nothing to change in the reading.
- It goes only at the write that would bring it back. While the Event's list names its start (another length, another cancelled day), the date and its exclusion stay, and so does the way back for a member who restores it.
- The change stays in the two adapters and shares no code file with sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23 and sp-7fb7905b-f3ba-476a-89ff-0415b06e835c.
- The correction of the zone of an exclusion at Google stays. Tried alone, it changes what is read only for a value in UTC or in another zone, and repairs a loss of its own: the excluded day came back with the next write. CalDAV and Microsoft read it so already.
- An extra date that Google cancelled as an instance is left alone. The Event's list still names such a start after the day was restored, so it does not tell whether the date is cancelled, and a further read for each extra date is not worth it for a doubt about Google that no test here can settle.
- The column for a rule that is removed here goes. The app cannot remove a rule.

Two flows are worse than now on a CalDAV server, and are named as limits because each needs an exact order of rare steps:

- A series is moved to exactly the start of a live extra date, on a day it excludes itself, and away again. That extra date is lost.
- An extra date with a version of its own is trashed in the personal calendar, the series gets another start time or rule, and the day is restored after that. The resource has the restored version as an override, with its text and time, but the date it belongs to is not in the list any more. In a space
  the restored day is an override of the regular occurrence, now and with B2.

> **Changed on 2026-12-25 by `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`.** The last sentence no longer holds. In a space the restored extra date is written under its own start; as an override of the regular occurrence it took the regular meeting of that day out of the source's calendar.

An independent reader checked the record, the decision and the raw results. From this come the condition that the Event's list does not name the date any more, the rule for a further `RRULE` of an Event without a rule, and the wider limit for a change between timed and all-day.

## What can be used of #2447

The next work starts from `feature/shared-spaces`, not from that branch.

- `33701c957`, in parts. Of the Google adapter the read before the write, `writeOnto` and the conflicts, without the look for the calendar's zone. Of `googleCalendarMapping.ts` the correction in `icalValueLocalStart`, `recurrenceLine`, `firstRuleOf`, `GoogleEventBody` and the condition that leaves `recurrence` out.
  Of `caldavIcal.ts` `writeRule`, and `extraDateStarts` as a model for the reading of an `RDATE` value. `keptRecurrenceLines` follows the new table; `removeReplacedExdates` goes.
- Of the tests at the head, 119 of 134 cases of `googleCalendarAdapter.test.ts` and 56 of 64 of `caldavIcal.unit.test.ts` pass with B2 as they are. The others expect a kept exclusion, the changed reading or a removed rule, and are rewritten to the new table or left out.
- Not used: `780b6c402`, `36576469b`, `f77323095`, `20a5d441e`, `74483455d` (the kept exclusion and the changed reading), `097a2b8c4` and `04537ee94` (the push of a restore, which only the changed reading broke), and the records.

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
