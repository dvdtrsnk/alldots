# The former start of a series with a second rule at Google

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): `## Touches` and the acceptance criterion on the existing assertions. No rule of the Task changes. Asked by the implementing thread.

## Question

`googleCalendarAdapter.test.ts` moves a series with `RRULE:FREQ=WEEKLY;BYDAY=WE`, `RRULE:FREQ=MONTHLY;BYDAY=1FR` and one excluded Wednesday, 2026-12-02, from 9:00 to 10:00. It expects the exclusion at 10:00 alone. Does point 3 of Task 1 keep the one at 9:00 beside it?

## Decision and reason

Yes. All three conditions of point 3 hold for the 9:00: a further `RRULE` stays, no `RDATE` has that start, and the first rule as written has no occurrence at it, since it starts at 10:00 by then. The start at the new time is in the written list already, so only the former one is added.

- The second rule has no occurrence on that Wednesday, so the exclusion does nothing here. Point 3 does not ask whether a further rule has the start: it may be one that cannot be expanded, or have hours of its own, and "an exclusion that meets no occurrence does nothing".
- It does not come back to hide the meeting. In the space the 9:00 is an entry of another start than the series', which names no regular day (points 1 and 2). When the series moves back to 9:00, that entry goes, being exactly at the new time, and the adapter drops the exclusion unless the list names it, since the first rule has an occurrence there then.
- The other changes in that table do not move the series, so no start is a former one: a day that is back is one the first rule has, and is not kept.

The suite ran on the implementation at `b5e3bd631`: 134 of 135 cases pass, and this one fails with the added line alone.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, in their order there:

```diff
-- the tests named here; `issues/decisions/` and `issues/handovers/` (this issue's own, and the dated notes in those of sp-1dc992e5-c401-4ec9-8faf-366769713f05)
+- the tests named here, among them `backend/packages/data/src/__tests__/googleCalendarAdapter.test.ts`; `issues/decisions/` and `issues/handovers/` (this issue's own, and the dated notes in those of sp-1dc992e5-c401-4ec9-8faf-366769713f05)
-- [ ] `calendarCancelledExtraDates`, `boundSeriesTakeover`, `seriesCancelledDays`, `occurrenceReset`, `eventMerge.unit`, `caldavIcal.unit`, `boundEventHeldDays`, `boundEventSecondCopyDay`, `boundEventMergedMove`, `boundEventCalendarMove`, `boundEventPairing`, `boundEventHandover`, `boundEventKeptDays`, `boundEventOverwrittenPush`, `boundCalendarWriteThrough`, `calendarBinding` and `calendarEventPush` need no change for this issue beyond what the two issues before changed in them. (Trials of points 4 to 6 and of `boundStartOf` on `ee367feeb` ran 19 integration suites, with the one exception below; the unit suites, points 1 to 3 and Task 2 are read from the code.)
-- [ ] Two assertions change. `boundEventOccurrences.test.ts` :682, "sends a day restored after its cancellation was sent, …" (2 cases): the list of the space's series is empty instead of `[START]`; the provider's (:681) stays. `calendarSpaceEventPairing.test.ts` :1168, "stay as a first run wrote them when the copy changes before the retry": `{ alertMinutes: 15, travelMinutes: 45 }`, with a name that says so.
+- [ ] `calendarCancelledExtraDates`, `boundSeriesTakeover`, `seriesCancelledDays`, `occurrenceReset`, `eventMerge.unit`, `caldavIcal.unit`, `boundEventHeldDays`, `boundEventSecondCopyDay`, `boundEventMergedMove`, `boundEventCalendarMove`, `boundEventPairing`, `boundEventHandover`, `boundEventKeptDays`, `boundEventOverwrittenPush`, `boundCalendarWriteThrough`, `calendarBinding` and `calendarEventPush` need no change for this issue beyond what the two issues before changed in them. (Trials of points 4 to 6 and of `boundStartOf` on `ee367feeb` ran 19 integration suites, with the first exception below; the unit suites, points 1 to 3 and Task 2 are read from the code.)
+- [ ] Three assertions change. `boundEventOccurrences.test.ts` :682, "sends a day restored after its cancellation was sent, …" (2 cases): the list of the space's series is empty instead of `[START]`; the provider's (:681) stays. `calendarSpaceEventPairing.test.ts` :1168, "stay as a first run wrote them when the copy changes before the retry": `{ alertMinutes: 15, travelMinutes: 45 }`, with a name that says so. `googleCalendarAdapter.test.ts`, "a series with a second rule", "keeps it when its start time changes here": after the second rule also `EXDATE;TZID=America/New_York:20261202T090000`, the start at the former time (point 3). The other cases of that table, and the other three changes of the series with a second rule, stay.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
