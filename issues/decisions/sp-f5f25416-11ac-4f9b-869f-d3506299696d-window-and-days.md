# The window and the days of two series

Correction of `sp-f5f25416-11ac-4f9b-869f-d3506299696d` ([shared-spaces-10 28/30]): the Task, `## Touches`, the scope and the acceptance criteria. Asked by the implementing
thread after four independent reviews of the finished code.

## Question

1. The window begins at the earlier first day of the two series. Is that right, and is the comparison bounded in every state?
2. The table says that an end which the other series "does not have at the same day" keeps two series apart. Is that right for two ends
   on different days between which no occurrence lies?
3. The table is silent on first days far apart and on a series that is cancelled as a whole. What becomes of them?
4. Which pairs with a changed day are proposed and refused by the accept?
5. The pairing job hands over the member and not only their id. Do the Touches allow it?
6. A sync pass stores a series and its exceptions in different batches. Is a proposal job that runs between them repaired here?

## Options considered

1. The window:
   - *Keep it.* Rejected. A day moved to before the first day of its series lies outside, so it is neither compared nor missed. And when
     the space series is moved to begin in the year 9990, its days and those of the personal series are listed until then.
   - *Keep the beginning and compare one year at a time.* Rejected: two series that agree for thousands of years are still read to the
     end.
   - *Begin a year before today and do not compare first days more than two years apart.* Chosen.
   - *Also refuse a rule that is padded or counts from centuries ago.* Rejected here, see the reason; it is named in the scope.
2. *Keep the text* contradicts the first row, "the same days, in whichever kind of rule each is written". Rejected. *Ask whether the other
   one still takes place after the end.* Chosen.
3. *Leave both to the reader.* Rejected: each row of the table needs a case. *Not alike.* Chosen for both, with the answer of the accept.
4. *"Only the personal series has a changed occurrence".* Rejected: the space can have a changed one too, without the `recurrenceId` that the
   pairing needs. *Name the condition of `judgeCopy`.* Chosen, with "live", as `listSeriesOccurrences` reads them.
5. *Read the role again in the proposals.* Rejected: one more read for what the job has. *Allow it.* Chosen.
6. *Queue the proposals at the end of the pass.* Rejected: the sync belongs to another issue, and the accept compares again.
   *Name it as a limit.* Chosen, with what an accept between the two batches compares.

## Decision

All six points are adopted. The third and the fourth are more exact than asked, the sixth has one sentence more, and the scope names the
padded rule.

## Reason

**The window is bounded.** Let `from` be a year before today, and count a first day before it as `from`. The two first days are then at most
two years apart, and the window ends two years after the later one or after today. No series has a day of its rule before its first day, so
its rule is listed over at most four years. A window from today to the year 9992 is long only in the calendar: both series begin at its end.
A rule gives a day at most once, for no part of the supported subset repeats within a day. Measured with first days in the years 1, 1970, 2025
to 2027 and 9988 to 9999, alone and in pairs:

| | Days listed | Time |
| --- | --- | --- |
| a daily RRULE or a rule of the app, any first days | at most 1,462 | 1 to 16 ms |
| the same with `COUNT=999999` from 1970 or later | at most 1,462 | under 25 ms |
| a daily rule of the app until 9992, as the old window reads it | 2.9 million | 6 s for one reading of one series |

The implementing thread measured 91 to 112 s for one accept with the old window, in which the process answered nobody.

A pair that the new rule leaves uncompared has a proposal only when one of the two was moved by years after it. The refusal loses nothing:
the member keeps both entries.

**A padded rule is not a matter of the window.** `recurrence` takes a list of days without a largest length, and a request may have 1 MB. A rule
that names one day 499,000 times held the process for 2.3 s in one comparison, for 1.3 s while it was stored and for 0.25 s in each view of
two months of the calendar. An RRULE of 2,000 characters that repeats one weekday, with `COUNT` and a first day in the year 1, takes 10 s in a
view of the calendar already; only a provider can bring it. Both belong to the reading of a rule, which every reader shares: at most seven
weekdays and 31 days of a month in the schema of the app's rule, and each value once in the reading of an RRULE. That is a follow-up of its
own, and this change does not touch those files.

**A cancelled series.** The search for proposals leaves it out on both sides. The accept already answers `spaceEventGone` for a space series
that was cancelled since (`readSpaceEvent`); for a personal one
nothing asks it today.

**The batches.** `calendarSyncApply.ts` orders the series of a calendar before its exceptions and applies 25 operations a transaction, each of
which queues the proposal job of the Events it created. An exception is no candidate itself, so its batch does not look for the series again.

## Exact changes

### sp-f5f25416-11ac-4f9b-869f-d3506299696d

Old:

```text
   *The window* begins at the later of the earlier first day of the two series and the day one year before today, and ends two years after the latest of the two first days and today. In a proposal both have the same first
   day; by the accept one may have moved. "Today" is the day in the member's time zone. One year back and two years ahead is what the first sync of a calendar reads (`syncWindow`), so further out a provider's cancelled days are not known for certain.
```

New:

```text
   *The window* begins one year before today and ends two years after the latest of the two first days and today. In a proposal both have the same first day; by the accept one may have moved. When the two first days, one that
   lies before the window counted as its beginning, are more than two years apart, the series are not alike and no days are compared. An occurrence can be moved to a day before the first day of its series, so the window does
   not begin there; and a first day can be stored in the year 9999, so the days until then are never listed. "Today" is the day in the member's time zone. One year back and two years ahead is what the first sync of a calendar reads (`syncWindow`), so further out a provider's cancelled days are not known for certain.
```

Old:

```text
   | An end in the window (`UNTIL`, `COUNT`, `recurrenceEnd`, or a series that was split) that the other one does not have at the same day | not alike |
```

New:

```text
   | An end in the window (`UNTIL`, `COUNT`, `recurrenceEnd`, or a series that was split) after which the other one still takes place in it | not alike |
```

Added:

```text
   | First days more than two years apart, as *The window* counts them | not alike |
   | A series that is cancelled as a whole | not alike: it takes place on no day. The accept answers `spaceEventGone` for a cancelled space series, as today, and `notPairable` for a personal one |
```

Old:

```text
   member's own values that `writeMemberValues` stored in the space before it (`response`, alert and travel time) stay, as for every refusal there today, and nothing else is written. The more exact answers come first, as today: 404 for a proposal that is not open, and
   `linkedContent`. The days of the space series are those read in the space at the start of the accept, for the transaction that pairs runs in the member's own tenant; a change of the space series after that reading
```

New:

```text
   member's own values that `writeMemberValues` stored in the space before it (`response`, alert and travel time) stay, as for every refusal there today, and nothing else is written. The more exact answers come first, as today: 404 for a proposal that is not open,
   `spaceEventGone` and `linkedContent`. The days of the space series are those read in the space at the start of the accept, for the transaction that pairs runs in the member's own tenant; a change of the space series after that reading
```

Old:

```text
- `backend/packages/data/src/calendar/`: `eventMergeProposals.ts`, `eventMergeProposalAccept.ts`, the expansion of a series' days beside `eventOccurrences.ts`, and `sync/spaceEventPairingJob.ts` only for what it hands over about the space Event
```

New:

```text
- `backend/packages/data/src/calendar/`: `eventMergeProposals.ts`, `eventMergeProposalAccept.ts`, the expansion of a series' days beside `eventOccurrences.ts`, and `sync/spaceEventPairingJob.ts` only for what it hands over about the space Event and the member
```

Added:

```text
- Exceptions that a later batch of the same sync pass stores. A pass stores the series of a calendar first and its exceptions after them, 25 events a batch, and the proposal job of the first batch can run in between. It then
  compares the series without its exceptions: a proposal can be missed until the pairing job of the space Event runs again, or be made and refused by the accept, which compares again. An accept between the two batches
  compares what is stored by then.
- A rule that names one day hundreds of thousands of times, or an RRULE with a `COUNT` that begins centuries ago. Reading it takes seconds in the calendar's own view as well, so a limit belongs where a rule is stored and read.
```

Old:

```text
- Two series with the same days get a proposal and can be merged, for both triggers (except where only the personal series has a changed occurrence, whose accept is refused as today): with one RRULE; with two that are written differently; and with a rule of the app in the space and an RRULE in the member's calendar.
```

New:

```text
- Two series with the same days get a proposal and can be merged, for both triggers (except where a changed occurrence of the personal series has no live occurrence item with its `recurrenceId` in the space, whose accept is refused as today): with one RRULE; with two that are written differently; and with a rule of the app in the space and an RRULE in the member's calendar.
```

Old:

```text
- An open proposal whose series agreed when it was made is refused with 409 `event_not_mergeable`, `notPairable`, after the space series got another rule, after it was moved to begin a week later, after the personal series got another rule, and after the personal series lost a day between the
```

New:

```text
- An open proposal whose series agreed when it was made is refused with 409 `event_not_mergeable`, `notPairable`, after the space series got another rule, after it was moved to begin a week later and after it was moved to begin in the year 9999, after the personal series got another rule, and after the personal series lost a day between the
```

Old:

```text
- A daily series that differs from the other on one day after its first hundred is not alike.
```

New:

```text
- A daily series that differs from the other on one day after its first hundred is not alike. Nor are two series of which one has its first occurrence moved to a day before the series begins and the other to another such day.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
