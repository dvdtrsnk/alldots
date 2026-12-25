# Corrections of what the excluded starts touch and prove

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): the sentence on its proofs, `## Touches`, and the cases L12 and N8 in `sp-ae14697f-8dc3-4810-a02a-e5e8a6230913-proofs.md`. No rule of the Task changes. Asked by the implementing thread.

## Question

1. Which files does "No route answers it" of `copied_from` need besides those named?
2. What does N8 expect of a cancelled day of a further rule when the series starts at another time?
3. What does L12 expect of a cancelled extra date when the series starts at another time?

## Decision and reason

1. `tenancy/tenantExportJob.ts` and `docs/architecture/tenancy-and-security.md`. An export writes every column of `member_property_values` that `EXPORT_EXCLUDED_COLUMNS` does not name, and the document lists the columns of the table.
2. An exclusion at the former and at the new time. Point 3 of Task 1 and the state table say so already; the case named the new time alone. Its CONTROL stays.
3. The `RDATE` stays **and** the exclusion at its own start stays beside it: "it stays, cancelled" in the state table. The case expected no `RDATE`, which was the result of the renaming that point 1 of Task 1 ends.
   - The helper `later` of the case gave the adapter every exclusion at the new time. That is not what the app gives after point 1, so it moves only those at the series' own start.
   - To expect the `RDATE` alone is not enough. With the former helper the resource gets `RDATE:20261212T140000Z` with `EXDATE;TZID=Europe/Prague:20261212T100000`: the date is there and nobody excludes it any more, so the cancelled meeting is back, and such a test passes.
   - Run on `4c5a1d093` with the helper as it is written here, the adapter gives both lines as expected. So L12 is a case of what the adapter must keep doing; that the app gives it this list is shown by `calendarCancelledExtraDates.test.ts` and the tests of `exclusionsAt`. A committed test takes the list from `exclusionsAt` rather than from a helper of its own.
   - SEC-2 uses the same helper. With it the `RDATE` stays through the second start, as `### Out of scope` of the issue says of its second half. The exclusion that has lost its seconds stands beside it, which is the first half and stays a known limit.

## Spec change

`issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`:

```diff
-**The proofs** fail on `ee367feeb`, but for the cases named CONTROL, OFF or OBSERVED. A test name in the tables is a case of one of these files; a number after it is how many cases it has.
+**The proofs** fail on `ee367feeb`, but for the cases named CONTROL, OFF or OBSERVED, and L12, which shows that the adapter is right once the list keeps the entry. A test name in the tables is a case of one of these files; a number after it is how many cases it has.
-- Task 2: `calendar/sync/eventPushJob.ts` (the store of `createRemote` and `moveRemote`), `spaceEventPairingJob.ts`, `calendarSyncStore.ts`; `personalValues/memberPropertyValuesStore.ts`, `chokePoint/personalValueOps.ts`; `db/migrations/0001_baseline.sql` (`copied_from`)
+- Task 2: `calendar/sync/eventPushJob.ts` (the store of `createRemote` and `moveRemote`), `spaceEventPairingJob.ts`, `calendarSyncStore.ts`; `personalValues/memberPropertyValuesStore.ts`, `chokePoint/personalValueOps.ts`; `db/migrations/0001_baseline.sql` (`copied_from`); `tenancy/tenantExportJob.ts` (`EXPORT_EXCLUDED_COLUMNS`)
+- `docs/architecture/tenancy-and-security.md`: the columns of `member_property_values`, and that an export leaves out `copied_from`
```

`issues/decisions/sp-ae14697f-8dc3-4810-a02a-e5e8a6230913-proofs.md`:

```diff
-  /** A later start as the app gives it: every exclusion at the new time. */
+  /** A later start as the app gives it: the exclusions at the series' own start move with it, any other stays. */
-    const { exceptionDates } = fieldsOf(text);
+    const { exceptionDates, timeFrom } = fieldsOf(text);
-      exceptionDates: exceptionDates?.map((start) => (start.includes("T") ? `${start.slice(0, 10)}T${time}` : start)) ?? null,
+      exceptionDates:
+        exceptionDates?.map((start) => (start.slice(11) === timeFrom ? `${start.slice(0, 10)}T${time}` : start)) ?? null,
-    expect(schedule(moved).filter((line) => line.startsWith("RDATE"))).toEqual([]);
+    expect(linesOf(veventsOf(moved)[0], "RDATE", "EXDATE")).toEqual([
+      "RDATE:20261212T140000Z",
+      "EXDATE;TZID=Europe/Prague:20261212T150000",
+    ]);
-    { what: "wed, thu at 10:00", patch: { ...WITH_THURSDAY, timeFrom: "10:00", timeTo: "10:30" }, kept: "T100000" },
+    { what: "wed, thu at 10:00", patch: { ...WITH_THURSDAY, timeFrom: "10:00", timeTo: "10:30" }, kept: "T090000,20261211T100000" },
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
