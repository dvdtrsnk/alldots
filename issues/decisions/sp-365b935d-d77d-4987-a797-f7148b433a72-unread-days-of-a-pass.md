# The ETag of a CalDAV series that a pass reads without its days

Correction of `sp-365b935d-d77d-4987-a797-f7148b433a72` ([shared-spaces-10 17/18]): Task items 2, 3 and 4, `## Touches`,
`### Out of scope` and the acceptance criteria.

## Question

The isolation pass of the issue confirmed two losses that no line of its Task repairs. In both a sync pass stores a
CalDAV series with the ETag of the whole resource while a day in it was not read. A push of that day is then accepted
and replaces what the member changed in their calendar app, and nobody is told.

- `PASS-1`: the pass stops after it stored the series and before it stored the days.
- `PASS-2`: a full fetch did not list the series, and the pass asked for it alone (`resolveUnlistedEvents`).

The program's controller decided that `PASS-1` gets no issue in this program. Task item 4 asks for one. May `PASS-2` be
left out in the same way, or is it repaired here?

Read and tried against the implementer's branch at `3e084318c` and the repair that lies uncommitted in that worktree.

## Options considered

- *An issue in this program for `PASS-1`.* Rejected by the controller: it needs a crash, a database error or a
  superseded pass between two transactions, and `develop` has it too.
- *Repair `PASS-1` here.* Rejected: it changes how `boundEventPass.ts` and the batches of the personal apply store every
  CalDAV series.
- *Leave `PASS-2` out with `PASS-1`, as first proposed.* Rejected: it needs no crash, only a server that leaves a series
  out of an answer, and the mark of this issue repairs it with one expression.
- *Repair `PASS-2` where the apply stores the answer.* Rejected: the apply would still see another ETag than the stored
  one. `isNewSeriesVersion` would start the count of refused attempts of a day again in every pass, and a push that
  cannot succeed would never end.
- *Store the ETag of the resource when the answered series has no day in the window any more.* Rejected: a member who
  moves a series and one of its days beyond the window would lose the move of that day.
- *Repair `PASS-2` where the pass reads the series, and leave the notification as it is.* Rejected: see *Reason*, the
  last paragraph.
- *Repair `PASS-2` where the pass reads the series, and give the notification no ETag.* Chosen.

## Decision

`PASS-2` is repaired in this issue, with a test. The exception in Task item 4 names `PASS-1` only. The notification of a
marked series carries no ETag, which the proposal did not have.

## Reason

**It is reachable.** Only a server with a sync token fetches in full; one without is compared by its ETags and never
gets there. A full fetch follows an expired token, any deletion in the calendar and any change of a recurring Event in
it. The series is missing when the server's `calendar-multiget` leaves the resource out or its `calendar-query` does not
name it. An incremental answer that leaves it out loses nothing: the token stays. After an unanswered
`calendar-multiget` the next pass fetches in full again and reads the days when the server answers then. When the
`calendar-query` left the series out, the new token is stored, and no pass reads the days until something else causes a
full fetch. So "the next pass repairs it" does not hold in general.

**The repair holds.** Throwaway tests in a space and in a personal calendar, with a member who changed the series and
moved one of its days, and a push of that day after the pass:

| The server | Before | With the repair |
| --- | --- | --- |
| leaves the resource out of one answer | `sent`; the member's time and note are gone | `seriesChanged`, then `merged` with both changes |
| leaves it out of every answer, or never lists it | `sent`; the same loss | `seriesChanged` four times, then `conflict`; nothing at the provider changes |
| no longer lists it, for the member moved it beyond the window | `sent`; the same loss for a day the member had moved | the push of the series is `merged`; that of a day waits, then ends as `conflict` |

No push and no pass went on without end: a kept ETag is not a new version, so the attempts are counted to their limit. A
trash of the whole series is sent as before.

**What it costs.** A day the member had not touched, of a series beyond the window that holds another changed day, was
sent before and ends as `conflict` now. The adapter's answer does not say which days are changed, so the two cannot be
told apart. The record has the same limit after a merge already; Task item 3 now names both ways into it. A change that
is not sent and is shown as a conflict is better than one that silently replaces the member's. The window reaches from
one year ago to two years ahead.

**The notification.** In a personal calendar the notification of a change is deduped by the ETag of the version. With
the former ETag two further changes of the series, each read alone, wrote no notification at all in the test. Without an
ETag the notification is deduped by its content (`transitionInstanceOf`), and each change was told once; a repeated
pass told nothing again. A space has no such notification.

With the implementer's repair and this change `boundCalendarWriteThrough`, `calendarEventPush`, `calendarAccountSync`,
`caldavAdapter` and `boundEventCalendarMove` passed, 487 of 487 cases.

## Exact changes

### sp-365b935d-d77d-4987-a797-f7148b433a72

Old:

```text
   `remoteEventSchema` (`calendarSyncSchemas.ts`) accepts the mark and `baseSnapshotSchema` omits it: it is never stored. A sync pass
   and the read of a series for a deleted exception (`readSeriesOnDays`) take a marked answer as they take one today.
```

New:

```text
   `remoteEventSchema` (`calendarSyncSchemas.ts`) accepts the mark and `baseSnapshotSchema` omits it: it is never stored. The read
   of a series for a deleted exception (`readSeriesOnDays`) takes a marked answer as it takes one today: it stores no ETag. A sync pass
   that asks for a series its full fetch did not list (`resolveUnlistedEvents`) hands a marked answer on with the ETag it had stored
   before, so the apply stores that one.
```

Added:

```text
   | a pass reads a series alone that its full fetch did not list, the resource holds live overrides | the former one, at both stores |
   | the same, the resource holds none | the new one, as today |
```

Old:

```text
   - "The former ETag" is the one the state has when the answer is stored, read under the account's guard, not the one the push
     began with.
```

New:

```text
   - "The former ETag" of a push is the one the state has when the answer is stored, read under the account's guard, not the one the push
     began with. That of a pass is the one it asked with: if a push stores another one meanwhile, the older one only makes the next push of
     a day wait.
```

Added:

```text
   - A notification of a change in a personal calendar is told apart from an earlier one by the ETag. One that such a pass writes for a
     marked series carries no ETag (`applyBatch` in `calendarSyncApply.ts`), so its content tells it apart, as for a provider without
     ETags. With the former ETag a further change of the series would not be told.
```

Old:

```text
   | **CalDAV** in *Adapters*, "A new override written for that start takes the cancelled one's place" | a new override is a copy of the series, and when it leaves out the `DISPLAY` alarms; the mark of `getEvent` and why the ETag is kept |
```

New:

```text
   | **CalDAV** in *Adapters*, "A new override written for that start takes the cancelled one's place" | a new override is a copy of the series, and when it leaves out the `DISPLAY` alarms; the mark of `getEvent` and why a push and a pass keep the ETag |
```

Added:

```text
   | the reads after a full fetch, "an answered Event is applied like a listed one" | a series whose answer is marked keeps its former ETag |
   | the notifications of calendar changes, "The dedupe instance is the kind plus the provider's etag" | a marked series counts as one without an ETag |
```

Old:

```text
   | the limits of the days of a series | on CalDAV a trash of a day whose own version no pass has read waits for the pass, which brings the day as a new item, and then ends as `conflict` with nothing sent; a series with no day in the sync window on a server with a sync token is read by no pass, so after a merge a push of one of its days ends as `conflict` |
```

New:

```text
   | the limits of the days of a series | on CalDAV a trash of a day whose own version no pass has read waits for the pass, which brings the day as a new item, and then ends as `conflict` with nothing sent; a series with no day in the sync window on a server with a sync token is read by no pass, so after a merge, or after the pass that read it alone when the member moved it out of the window, a push of a day without a stored version ends as `conflict` with nothing sent, while the resource holds live overrides; the same holds while the server leaves the series out of its answers |
```

Old:

```text
   epic's planning issue sp-67069851-d27d-47bf-bc7d-8823a0b392a8. The record `issues/decisions/<this issue's id>.md` names the commits, the
```

New:

```text
   epic's planning issue sp-67069851-d27d-47bf-bc7d-8823a0b392a8. One exception is decided: a pass that stops after it stored a CalDAV
   series with the ETag of its resource and before it stored the days gets no issue in this program. `develop` has the same loss; the
   handover names it with its repair as a follow-up after the program. The record `issues/decisions/<this issue's id>.md` names the commits, the
```

Old:

```text
- `backend/packages/data/src/calendar/sync/calendarSyncApply.ts` (the held cursor)
```

New:

```text
- `backend/packages/data/src/calendar/sync/calendarSyncApply.ts` (the held cursor, the notification of a marked series)
- `backend/packages/data/src/calendar/sync/calendarAccountSyncJob.ts` (`resolveUnlistedEvents`)
```

Added:

```text
- The ETag a sync pass leaves when it stops between a CalDAV series and its days: a follow-up after the program (Task 4).
```

Added:

```text
- On a server with a sync token, in a space and in a personal calendar: a member moves a day and changes the series, and the pass, which has to
  fetch in full because the token expired, gets no answer for the resource and asks for the series alone. The series' change arrives here, its
  stored ETag stays, and a push of that day waits as `seriesChanged` with the member's time and note untouched. After the next pass
  that reads the resource both changes are in the day, here and at the provider.
- In a personal calendar two changes of a series that has a changed day, each read in that way, are told by one notification each.
```

Old:

```text
- The record of the pass exists and the full isolation suite passed on the commit it names.
```

New:

```text
- The record of the pass exists and the full isolation suite passed on the commit it names. Each confirmed finding is fixed or has the outcome
  Task 4 names; the pass that stops between a CalDAV series and its days is in the handover as a follow-up after the program, without an issue.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
