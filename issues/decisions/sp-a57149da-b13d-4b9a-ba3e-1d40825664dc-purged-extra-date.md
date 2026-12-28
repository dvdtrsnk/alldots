# A trashed extra date leaves its own start on the list

Correction of `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` ([shared-spaces-10 38/39]): point 4 of Task 1, its state table, `## Touches`, the documents, one limit and one acceptance criterion. Decided by the controller, asked by the implementing thread.

## Question

An extra date at 15:00, on a day of a series at 9:00, is trashed. Its purge (by hand or by the sweep after 30 days) and the attach of its series put the day on the list at the time of the series, 9:00. So the live 9:00 meeting is taken out of the space and, with the next push of the series, out of the source's calendar. Which start belongs on the list?

## Decision and reason

The start of the item itself: the regular one for an item that stands for the regular day, else the start it names.

- It is the rule of point 4 for the push of a trash (`cancelDay`): "the trash of an extra date must not exclude the regular meeting". A purge says nothing new, it only hands over what the trashed item kept.
- `readCancelledDays` has two more callers with the same fault, the move of a project and the split of a series. As the function answers starts from now on, they get it right with the attach and need no rule of their own.
- Whether a live item stands for the day is asked by the start, too. By the day, an opened live 9:00 would keep the cancelled 15:00 off the list, and it would come back.
- `listedStartOf` alone is not enough: it answers the regular start when the list does not name the item's start yet, which is so for a trash that nothing has sent or read. An item that names another start and has no `occurrenceDate` can then also be an exception from before the series got another start time. Its cancelled meeting is shown again, which a person sees and can cancel; the other choice takes away a live meeting. This is a named limit.

One file is added for Task 2: the move of a project stops at a column it has no class for ("The move of a project does not know: column member_property_values.copied_from", 16 cases of `projectMoveEvents.test.ts` on `7855a7bae`). It builds the rows of `member_property_values` anew from the values, so the mark stays behind, which is right: it names a personal Event of a pairing in the space that is left.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, in their order there:

```diff
-   The six writers:
+   The seven writers:
+   - *what a trashed item leaves on the list*: `cancelledOccurrencePurgeHook` (a purge by hand and the sweep after 30 days alike, in a space and personally) and `readCancelledDays`, which the attach, the move of a project and the split of a series read. Each adds the start of the item itself: the regular start for one that stands for the regular day (`regularDayOf`), else exactly the start it names, also when the list does not name that yet (there `listedStartOf` alone would answer the regular start). So `readCancelledDays` answers starts instead of days, and they are added as `exceptionDatesWithStart` does. A live item keeps a start off by the start it stands for, not by its day: with a live 9:00 the trashed 15:00 is listed, and the 9:00 is not.
-| purge or push of a cancelled day that has an other entry too | the entry is replaced (`exceptionDatesWith`) | as today in the list; at the provider an extra date goes by B2, a further rule's stays by point 3 | by reading |
+| purge or push of a cancelled regular day that has an other entry too | the entry is replaced (`exceptionDatesWith`) | as today in the list; at the provider an extra date goes by B2, a further rule's stays by point 3 | by reading |
+| **a trashed extra date at 15:00 is purged, by hand or by the sweep; the 9:00 is live**, opened or not | the 9:00 comes onto the list (`cancelledOccurrencePurgeHook`), and with an opened 9:00 nothing does | the list gets 15:00; the 9:00 stays in the space and in the source's calendar | new test |
+| **a series with a trashed extra date at 15:00 is shared (attach, move of a project) or split; the 9:00 is live**, opened or not | the same (`readCancelledDays`) | the same | new test, by the attach; the others by reading, as they call the same function |
+| the purge of a trashed regular day, or its attach | the regular start is on the list | as today | `seriesCancelledDays`, `calendarBinding` |
-- Task 1, `backend/packages/data/src/calendar/`: `syncedEventFields.ts`, `eventSeries.ts`, `cancelledOccurrences.ts`, `calendarBinding.ts`; `sync/`: `eventMerge.ts`, `remoteEventPatch.ts`, `boundEventMove.ts`, `boundEventOverwritten.ts`, `boundEventPushJob.ts`, `boundEventPushStore.ts`, `boundEventDayPush.ts`, `boundEventSync.ts`, and `eventPushJob.ts` (`createRemote`, the `occurrenceDate` alone); `sync/adapters/`: `caldav/caldavIcal.ts`, `google/googleCalendarMapping.ts` and the function both use; `domainWriteHooks.ts` (the restore hook)
-- Task 2: `calendar/sync/eventPushJob.ts` (the store of `createRemote` and `moveRemote`), `spaceEventPairingJob.ts`, `calendarSyncStore.ts`; `personalValues/memberPropertyValuesStore.ts`, `chokePoint/personalValueOps.ts`; `db/migrations/0001_baseline.sql` (`copied_from`); `tenancy/tenantExportJob.ts` (`EXPORT_EXCLUDED_COLUMNS`)
+- Task 1, `backend/packages/data/src/calendar/`: `syncedEventFields.ts`, `eventSeries.ts`, `cancelledOccurrences.ts` (with `cancelledOccurrencePurgeHook` and `readCancelledDays`), `calendarBinding.ts`, `eventSeriesFuture.ts` (as a caller of `readCancelledDays`); `sync/`: `eventMerge.ts`, `remoteEventPatch.ts`, `boundEventMove.ts`, `boundEventOverwritten.ts`, `boundEventPushJob.ts`, `boundEventPushStore.ts`, `boundEventDayPush.ts`, `boundEventSync.ts`, and `eventPushJob.ts` (`createRemote`, the `occurrenceDate` alone); `sync/adapters/`: `caldav/caldavIcal.ts`, `google/googleCalendarMapping.ts` and the function both use; `domainWriteHooks.ts` (the restore hook)
+- Task 1, `backend/packages/data/src/projectTransfer/parts/events.ts`: the other caller of `readCancelledDays`
+- Task 2: `calendar/sync/eventPushJob.ts` (the store of `createRemote` and `moveRemote`), `spaceEventPairingJob.ts`, `calendarSyncStore.ts`; `personalValues/memberPropertyValuesStore.ts`, `chokePoint/personalValueOps.ts`; `db/migrations/0001_baseline.sql` (`copied_from`); `tenancy/tenantExportJob.ts` (`EXPORT_EXCLUDED_COLUMNS`); `projectTransfer/parts/itemsClasses.ts` (the class of `copied_from`: the move of a project builds the rows anew without the mark, so no id of a personal Event crosses)
+| 220 | the purge "puts its day on the `exceptionDates` of its series …, at the time the series starts then" | the start of the item: that for a regular day, its own for an extra date. The same where the attach, the move of a project and the split say which cancelled days they take |
+- **A provider's own exception that was trashed before its series got another start time,** when no push has sent the trash and no pass has read it: its purge, the attach or a split lists the former start, as for an extra date, and the meeting of that day is shown again. Nothing is lost, and the person can cancel it. The other way round a live meeting would be gone. Once the trash was sent or read, the list names the regular day itself.
+- [ ] Two new tests: a trashed extra date at 15:00 is purged, and a series with one is attached to a space. The list names 15:00 and not the 9:00. After the next push of the series and a pass the 9:00 of that day is live in the space and in the source's calendar, and the 15:00 is in neither.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
