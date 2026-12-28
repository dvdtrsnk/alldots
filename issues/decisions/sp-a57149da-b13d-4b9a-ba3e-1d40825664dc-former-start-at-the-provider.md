# A trashed exception keeps its former start at the provider

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): two rows of the state tables, the limits and two acceptance criteria that came with `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc-day-written-at-the-trash.md`. Asked by the implementing thread, decided by the controller.

## Question

The criteria ask that a trashed exception is cancelled "in the source's calendar" after its series got another start time. A push of the new start leaves the provider's own exception in the CalDAV resource under its former `RECURRENCE-ID`, with or without a trash. This is so on `develop` and the record lists it as out of scope. What do the criteria ask for?

## Options considered

- Move the `RECURRENCE-ID` of the exceptions along with the series. Rejected: the sync knows an exception by it, and *Out of scope* excludes this.
- Remove the exceptions of trashed days when the series is written. Rejected: a new rule for what a series' push deletes, for a leftover that is older than this issue and that the app does not show.
- **Assert what the app decides:** the day in the app, the list, and the `EXDATE` at the new start. Taken.

## Decision and reason

The stored day does what it is for: the app keeps the day cancelled, and the list and the `EXDATE` name it at the new start. Three results of the leftover are named as limits: the exception stays beside the `EXDATE`; a personal purge before the trash was sent lets the next pass bring the day back; a restore while the trash waits shows the day once and leaves the exception under the former start. None loses content.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, in their order there:

```diff
-| **a provider's own exception of a regular day is trashed, the series gets another start time, then the item is purged, or the series is attached, moved with its project or split**; nothing has sent or read the trash | the list gets the former start, and the meeting of that day is back | the regular start of the day at the new time is on the list; the day stays cancelled | new test, all four |
-| the same, restored instead, before or after its trash was sent | the day is shown and sent | as today; its entry leaves the list with the restore already | new test |
+| **a provider's own exception of a regular day is trashed, the series gets another start time, then the item is purged, or the series is attached, moved with its project or split**; nothing has sent or read the trash | the list gets the former start, and the meeting of that day is back | the regular start of the day at the new time is on the list; the day stays cancelled, but for a purge in a personal calendar before the trash was sent (*Limits that stay*) | new test, all four |
+| the same, restored instead, before or after its trash was sent | the day is shown and sent | as today; its entry leaves the list with the restore already. While the trash still waits, the exception keeps its former start at the provider (*Limits that stay*) | new test |
-- **An override keeps its `RECURRENCE-ID`** when the series gets another start time here, as on `develop`; the item has its content.
+- **An override keeps its `RECURRENCE-ID`** when the series gets another start time here, as on `develop`; the item has its content. So also in the resource of a CalDAV calendar: the provider's own exception of a day that was trashed before the move stays there under the former start, beside the `EXDATE` at the new one. The app shows the day cancelled.
+- **A personal purge before the trash was sent:** the provider's own exception is trashed in a personal calendar, its series gets another start time, and the item is purged while the trash still waits. The purge takes the waiting deletion with it, so the next pass finds the exception and shows the day again, at the exception's own time. It takes a purge within seconds, or a push that keeps failing. Nothing is lost, and the person can cancel the day.
+- **A restore while the trash still waits,** after the series got another start time: the day is shown once, at its own time, and its exception stays in the CalDAV resource under the former start.
-- [ ] New tests, each failing without the stored day: a weekly series at 9:00, the provider's own exception of day D is trashed, the series is moved to 10:00, then (a) the item is purged by hand, (b) by the sweep, (c) the series is split, (d) it is attached to a space, (e) it is moved with its project. D stays cancelled each time, in the app and in the source's calendar after the next push of the series and a pass, and the list names D at 10:00. (a) in a space and personally.
+- [ ] New tests, each failing without the stored day: a weekly series at 9:00, the provider's own exception of day D is trashed, the series is moved to 10:00, then (a) the item is purged by hand, (b) by the sweep, (c) the series is split, (d) it is attached to a space, (e) it is moved with its project. After the next push of the series and a pass D is cancelled in the app each time, the list names D at 10:00, and the source's calendar has the `EXDATE` of D at 10:00. The exception the CalDAV resource keeps under 9:00 is a limit, so no test asserts that it is gone. (a) in a space, and personally once the trash was sent.
-- [ ] The same exception restored, before and after the series was moved, with its trash waiting and sent, in a space: D is live, not on the list, and in the source's calendar once, under the regular start; the item has no `occurrenceDate` after the push. Restored in a personal calendar after a pass had trashed it, with the content of its series: it is sent. Moved between its trash and its restore there, then shared: a later source's calendar does not exclude D.
+- [ ] The same exception restored, before and after the series was moved, with its trash waiting and sent, in a space: D is live and shown once, and not on the list; the item has no `occurrenceDate` after the push. In the source's calendar D is there once, under the regular start, unless the series was moved while the trash still waited (*Limits that stay*). Restored in a personal calendar after a pass had trashed it, with the content of its series: it is sent. Moved between its trash and its restore there, then shared: a later source's calendar does not exclude D.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
