# An existing test excludes a day at a time the series does not have

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): `## Touches` and the acceptance criterion on the existing assertions. No rule of the Task changes. Asked by the controller for the implementing thread.

## Question

`nextOccurrenceDate.unit.test.ts`, "gives a series with exception dates its last day it does not exclude once it has ended", has a series at 9:00 with an own rule that excludes `2026-10-21` and `2026-10-20T08:00`, and expects 2026-10-19. May its input change? Are there more such tests?

## Decision and reason

Yes. By point 2 of Task 1 the days of the regular entries alone are excluded, and 8:00 is no start of this series. So the 20th has its meeting, and the test as it stands gets that day. The test is about the last day that is left when a series has ended, not about an entry at another time, so its input names the start and its expected day stays. What an entry at another time does under an own rule is shown by the proofs and tests of this issue.

It is the last one. Every existing test of `backend/`, `web/` and `mobile/` that gives a series exception dates was looked up, and the time of each entry compared with that of its series. In all others they agree, or the entry is a bare day, a list the reader refuses, or an extra date that is meant to be another start (`calendarCancelledExtraDates.test.ts`, which the state table names). `web/` and `mobile/` have none. Run on the implementing branch at `7855a7bae`: of the unit tests of `backend/packages/data` that concern events this one alone fails, and the four integration files that give a series with an own rule exception dates pass (`nextOccurrenceDateTransform`, `eventSeriesFuture`, `occurrenceProposalTarget`, `transcriptOccurrenceMatch`; 91 tests).

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, in their order there:

```diff
-- the tests named here, among them `backend/packages/data/src/__tests__/googleCalendarAdapter.test.ts`; `issues/decisions/` and `issues/handovers/` (this issue's own, and the dated notes in those of sp-1dc992e5-c401-4ec9-8faf-366769713f05)
+- the tests named here, among them `backend/packages/data/src/__tests__/googleCalendarAdapter.test.ts` and `backend/packages/data/src/calendar/__tests__/nextOccurrenceDate.unit.test.ts`; `issues/decisions/` and `issues/handovers/` (this issue's own, and the dated notes in those of sp-1dc992e5-c401-4ec9-8faf-366769713f05)
-- [ ] Three assertions change. `boundEventOccurrences.test.ts` :682, "sends a day restored after its cancellation was sent, …" (2 cases): the list of the space's series is empty instead of `[START]`; the provider's (:681) stays. `calendarSpaceEventPairing.test.ts` :1168, "stay as a first run wrote them when the copy changes before the retry": `{ alertMinutes: 15, travelMinutes: 45 }`, with a name that says so. `googleCalendarAdapter.test.ts`, "a series with a second rule", "keeps it when its start time changes here": after the second rule also `EXDATE;TZID=America/New_York:20261202T090000`, the start at the former time (point 3). The other cases of that table, and the other three changes of the series with a second rule, stay.
+- [ ] Three assertions change, and the input of a fourth. `boundEventOccurrences.test.ts` :682, "sends a day restored after its cancellation was sent, …" (2 cases): the list of the space's series is empty instead of `[START]`; the provider's (:681) stays. `calendarSpaceEventPairing.test.ts` :1168, "stay as a first run wrote them when the copy changes before the retry": `{ alertMinutes: 15, travelMinutes: 45 }`, with a name that says so. `googleCalendarAdapter.test.ts`, "a series with a second rule", "keeps it when its start time changes here": after the second rule also `EXDATE;TZID=America/New_York:20261202T090000`, the start at the former time (point 3). The other cases of that table, and the other three changes of the series with a second rule, stay. `nextOccurrenceDate.unit.test.ts`, "gives a series with exception dates its last day it does not exclude once it has ended": the series at 9:00 excludes `2026-10-20T09:00` instead of `2026-10-20T08:00`, which names no start of it any more (point 2); the expected day stays.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
