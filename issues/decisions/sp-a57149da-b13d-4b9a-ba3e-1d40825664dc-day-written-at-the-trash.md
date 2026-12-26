# The trash writes down which day an exception stands for

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): point 4 of Task 1, its state tables, `## Touches`, the documents, three limits and the acceptance criteria. Decided by the controller, asked by the implementing thread.

## Question

A provider's own exception has no `occurrenceDate` and names its start. What a trashed item leaves on the list asks whether that start is a regular one of the series **now**. When the series got another start time after the trash, it is not, and the purge, the attach, the move of a project and the split list the former start: the cancelled day is back. How is the day kept?

## Options considered

- Leave it as the limit the record named. Rejected: the cancellation is lost without a word, and epic 10 asks that no reachable loss stays open.
- Let the purge answer the regular day for every item that names another start. Rejected: a trashed extra date at 15:00 would take away the live 9:00 meeting again (`sp-a57149da-b13d-4b9a-ba3e-1d40825664dc-purged-extra-date.md`).
- Move the start that trashed items name along with their series. Rejected: the write of a series would have to change items in the trash, and the start is what the provider knows the exception by.
- **Store the day at the trash.** At that moment the start and the series still belong together, so the two cases can be told apart. Taken.

## Decision and reason

The trash stores the day in the item's `occurrenceDate`, when the item names a regular start of its series. It is written after the row went to the trash and without hooks, so no calendar and no list of a person's changes sees it.

- The key also says "no provider holds this item". For an item in the trash nobody asks that. After a restore in a space it is right as well: the exception was deleted, or the restore's push finds it and takes the day off, which the code does for every restored day there. In a personal calendar the day stays, and whether a provider holds the item is read from its remote state.
- Taking the day off at the restore was considered and rejected: an opened day of a synced series has a start and a day too, and the two could not be told apart.
- One limit goes with it: an exception that is trashed, whose series then moves, and that is restored and shared after that. One stays in a narrower form: an exception that was live when its series moved names the former start already when it is trashed.

## 10/37

No contradiction. "A trashed item is not written" and "A space Event in the trash is not written" (sp-0a576fc3-432b-4aa4-b699-1fb62708186f) speak of the passes, which write nothing to it here either; the day is written by the trash itself, in its own transaction. What 37 keeps and compares are the shared fields, and the day is none of them. Its record does not change.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, in their order there:

```diff
+   - *What the trash writes down.* When an occurrence item goes to the trash without an `occurrenceDate` and names a regular start of its series (`isRegularStartOf`, with the series as it is then), a delete hook stores that day as its `occurrenceDate` in the same transaction (`calendar/cancelledOccurrences.ts`). So `regularDayOf` stays right when the series gets another start time while the item is in the trash. It holds for every way into the trash and every writer, in a space and personally; the series' row is held already (`seriesOccurrenceDeletePreLockHook`), and a series that is in the trash itself is read all the same. An item that names any other start gets nothing: an extra date keeps its own.
+     - The day is no change of the event: nothing is recorded for a push, no field counts as written by a person, no version of a calendar is compared with it. The item is in the trash by then, so it is written with `setTrashedItemProperty`, which runs no hook, and not in a pre-lock hook, which may change nothing and also runs when an agent's request is only judged.
+     - The restore leaves the day on the item. It is then what an opened day is that was trashed and restored: in a space the push that writes it, or finds the calendar's exception, takes the day off again (`markSentDay`, `markHeldDay`), as does the calendar's exception. In a personal calendar it stays, as `createRemote` stores it.
+     - **Trap:** `eventPushItemRestoreHook` sends no occurrence that has an `occurrenceDate`, no state and nothing of its own (`isUnchangedOccurrence`). An exception of the provider's that a pass had trashed is sent today when it is restored, whatever it holds, and stays so.
-| the same, but the series moved between the trash and the restore of the provider's own exception | the same | as today, limit | – |
+| the same, but the series moved between the trash and the restore of the provider's own exception | the same | stays: the trash wrote down which day the item stands for | new test |
+| **a provider's own exception of a regular day is trashed, the series gets another start time, then the item is purged, or the series is attached, moved with its project or split**; nothing has sent or read the trash | the list gets the former start, and the meeting of that day is back | the regular start of the day at the new time is on the list; the day stays cancelled | new test, all four |
+| the same, restored instead, before or after its trash was sent | the day is shown and sent | as today; its entry leaves the list with the restore already | new test |
+| the source's calendar brings a new exception of that day, equal to the trashed item, while the trash waits | a version left at the trashed item, or a new item | it is the trashed item's and goes with its trash, as for an opened day | by reading (`trashedItemOf`) |
-- Task 1, `backend/packages/data/src/calendar/`: `syncedEventFields.ts`, `eventSeries.ts`, `cancelledOccurrences.ts` (with `cancelledOccurrencePurgeHook` and `readCancelledDays`), `calendarBinding.ts`, `eventSeriesFuture.ts` (as a caller of `readCancelledDays`); `sync/`: `eventMerge.ts`, `remoteEventPatch.ts`, `boundEventMove.ts`, `boundEventOverwritten.ts`, `boundEventPushJob.ts`, `boundEventPushStore.ts`, `boundEventDayPush.ts`, `boundEventSync.ts`, and `eventPushJob.ts` (`createRemote`, the `occurrenceDate` alone); `sync/adapters/`: `caldav/caldavIcal.ts`, `google/googleCalendarMapping.ts` and the function both use; `domainWriteHooks.ts` (the restore hook)
+- Task 1, `backend/packages/data/src/calendar/`: `syncedEventFields.ts`, `eventSeries.ts`, `cancelledOccurrences.ts` (with `cancelledOccurrencePurgeHook`, `readCancelledDays` and the delete hook), `calendarBinding.ts`, `eventSeriesFuture.ts` (as a caller of `readCancelledDays`); `sync/`: `eventMerge.ts`, `remoteEventPatch.ts`, `boundEventMove.ts`, `boundEventOverwritten.ts`, `boundEventPushJob.ts`, `boundEventPushStore.ts`, `boundEventDayPush.ts`, `boundEventSync.ts`, and `eventPushJob.ts` (`createRemote`, the `occurrenceDate` alone), `eventPushHooks.ts` (the restore); `sync/adapters/`: `caldav/caldavIcal.ts`, `google/googleCalendarMapping.ts` and the function both use; `domainWriteHooks.ts` (the restore and the delete hook); `chokePoint/itemsStore.ts` (the comment of `setTrashedItemProperty` names its callers)
+| 208, 307 | who writes `occurrenceDate`; an item that has it "is none the provider holds, until … its restore, was written there" | the trash writes it too, on an item that names a regular start of its series; such an item is one the provider holds or held until its restore is sent |
-- **A provider's own exception whose series got another start time between its trash and its restore in the member's own calendar,** shared after that: it names the former start and has no `occurrenceDate`, like an extra date beside a cancelled meeting, and at the attach nothing stored tells the two apart. The entry stays on the list, so a later source's calendar excludes the day. It is still in the space and in the member's calendar.
-- **A provider's own exception that was trashed before its series got another start time,** when no push has sent the trash and no pass has read it: its purge, the attach or a split lists the former start, as for an extra date, and the meeting of that day is shown again. Nothing is lost, and the person can cancel it. The other way round a live meeting would be gone. Once the trash was sent or read, the list names the regular day itself.
-- **A refused restore in a personal calendar** is trashed again when the provider takes off another day (`trashGoneDays`). The same on `develop`, for the person who owns the calendar alone.
+- **A provider's own exception that was live when its series got another start time, and is trashed after that,** when no push has sent the trash and no pass has read it: it names the former start, so the trash writes down no day. Its purge, the attach, the move of a project or a split lists that start, as for an extra date, and the meeting of that day is shown again. Nothing is lost, and the person can cancel it. The other way round a live meeting would be gone. Once the trash was sent or read, the list names the regular day itself.
+- **A refused restore in a personal calendar,** of an opened day or of the provider's own exception, is trashed again when the provider takes off another day (`trashGoneDays`). The same on `develop`, for the person who owns the calendar alone.
+- [ ] New tests, each failing without the stored day: a weekly series at 9:00, the provider's own exception of day D is trashed, the series is moved to 10:00, then (a) the item is purged by hand, (b) by the sweep, (c) the series is split, (d) it is attached to a space, (e) it is moved with its project. D stays cancelled each time, in the app and in the source's calendar after the next push of the series and a pass, and the list names D at 10:00. (a) in a space and personally.
+- [ ] A table over the ways into the trash: a person, an approved request of an agent, the trash of the calendar, "this and following", a pass that finds the exception gone, the cleanup of a disconnected account. Each time the item in the trash has the day. An extra date, an exception that names a former start and an item with a day of its own are unchanged by it. No push is recorded or queued because of the day, and no field counts as written by a person.
+- [ ] The same exception restored, before and after the series was moved, with its trash waiting and sent, in a space: D is live, not on the list, and in the source's calendar once, under the regular start; the item has no `occurrenceDate` after the push. Restored in a personal calendar after a pass had trashed it, with the content of its series: it is sent. Moved between its trash and its restore there, then shared: a later source's calendar does not exclude D.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
