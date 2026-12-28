# Corrections of what a restore stores, of the existing assertions and of the files

Correction of `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` ([shared-spaces-10 37/39]): one sentence of Task point 3, `## Touches` and *Existing assertions*. No rule of the Task changes. Asked by the implementing thread; checked against Task points 2, 3 and 5 to 7, the states and the thread's tests at `46b2c6b65` by reading.

## Question

1. What does the row of a kept day have after the item of the space took the merge?
2. Which existing assertions state what this issue changes, besides those named?
3. Which files does the Task need besides those named?

## Decision and reason

1. The merged values in all three: the item's fields, and the shared fields of the kept version and of its base. With the item's fields alone a repeat still sees that the member's version differs from its base, and that the item differs from it too: a conflict that was decided and told already. Point 3 says "a repeat sees no conflict any more", which only this makes true. What the member has for themselves in the kept version stays as it was.
2. The eight rows added to the table. Each follows from the point named in it, and none is a new rule.
3. The files added to the list. Functions move because `max-lines` refuses longer files, and the inventory of a moving project must classify each table and column that holds an id or JSON.

**Not taken: a fourth correction**, "An observer's exception that no state exists for, of a day that is in the trash, gets none until the day is live". Without a state the calendar goes on and nobody knows the version any more. Point 5 has the case already: a version that meets an item in the trash is left, also one that is read for the first time, whether the trash waits, was sent or failed. A run on `46b2c6b65` and on `4c5a1d093` showed what happens instead: an editor's copy, and the source member's second one once the trash was sent, makes a new item of the trashed day, which is in the space twice after the restore; the second copy's version is never offered while the trash waits. That is for the implementation to end, not for the record to allow.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-0a576fc3-432b-4aa4-b699-1fb62708186f.md`, in their order there:

```diff
-   - With the item written, the row's item fields become the merged ones, in a transaction of the member before the provider is asked. So a person who sets a title back while the provider does not answer keeps theirs at the next attempt. The notices of the merge are written in this transaction, for a repeat sees no conflict any more. A restored day has no state, so the row has a nonce as a state has, and the record of the item's write is open until this transaction renews it.
+   - With the item written, the row's item fields, and the shared fields of the kept version and of the kept base, become the merged ones, in a transaction of the member before the provider is asked. So a person who sets a title back while the provider does not answer keeps theirs at the next attempt. The notices of the merge are written in this transaction, for a repeat sees no conflict any more. A restored day has no state, so the row has a nonce as a state has, and the record of the item's write is open until this transaction renews it.
-- `backend/packages/data/src/calendar/sync/`: `boundEventPushJob.ts` (`keepDay`, `planPush`, `takeRemoteVersion`), `boundEventDayPush.ts` (`createDay`), `boundEventOverwritten.ts` (`boundDayFields`, `notifyOverwritten`), `boundEventSync.ts` (`writeInSpace`, `takeException`, `pendingPushTo`, `cancelGoneDays`), `boundEventDay.ts` (`takenFields`), `boundEventMove.ts` (`carryFields`, `passOnWaitingChanges`, `settleNamedDay`), `boundEventPass.ts` (`applyBoundOperation`), `boundEventReplacement.ts` (`replaceMaster`), the records (`boundEventSyncRecord.ts`, `boundEventSyncRecordStore.ts`, `boundEventSyncResume.ts`), `calendarSyncApply.ts` (`preparePass`), `boundEventPushStore.ts`, `calendarSyncStore.ts` (`KeptDay` and its writers), the adapter interface, `caldavAdapter.ts` and `caldavIcal.ts`
+- `backend/packages/data/src/calendar/sync/`: `boundEventPushJob.ts` (`keepDay`, `planPush`, `takeRemoteVersion`), `boundEventDayPush.ts` (`createDay`), `boundEventOverwritten.ts` (`boundDayFields`, `notifyOverwritten`), `boundEventSync.ts` (`writeInSpace`, `takeException`, `pendingPushTo`, `cancelGoneDays`), `boundEventDay.ts` (`takenFields`), `boundEventMove.ts` (`carryFields`, `passOnWaitingChanges`, `settleNamedDay`), `boundEventPass.ts` (`applyBoundOperation`), `boundEventReplacement.ts` (`replaceMaster`), the records (`boundEventSyncRecord.ts`, `boundEventSyncRecordStore.ts`, `boundEventSyncResume.ts`), `calendarSyncApply.ts` (`preparePass`), `boundEventPushStore.ts`, `calendarSyncStore.ts`, `calendarSyncSchemas.ts`, `boundEventPatch.ts`, `remoteEventPatch.ts`, `boundEventCopy.ts`, `boundEventReturn.ts`, the adapter interface (`adapter.ts`), `caldavAdapter.ts`, `caldavClient.ts` and `caldavIcal.ts`
+- new there: `boundEventKeptDayStore.ts` (the kept days and their writers), `boundEventLeft.ts` (a version that is left) and `boundEventSyncTypes.ts`; to these and to `boundEventCancellation.ts`, `boundEventOccurrences.ts`, `boundEventPassStates.ts` and `boundEventSyncResume.ts` functions and types move from files that would pass the `max-lines` rule
-- `backend/packages/data/src/notifications/`: `i18n/en.json`, `i18n/cs.json`, `notificationFanoutJob.ts`
+- `backend/packages/data/src/notifications/`: `i18n/en.json`, `i18n/cs.json`, `notificationFanoutJob.ts`, `notify.ts` (a body parameter that lists values)
+- `backend/packages/data/src/projectTransfer/parts/events.ts` and `tenancy/spaceExportTables.ts`: how a moving project and a space's export treat the new table, and the former the new column of the records
+| `boundEventHeldDays`, "goes on naming an item in a trash that waits, …", 2 cases | the state has the new version, 11:00 | the state names the same item and has 09:00 as its merge base, with 11:00 as `provided` (5) |
+| `boundEventKeptDays`, "leaves the series to the next pass when the pass read its state before" | the pass stores nothing, for the trash changed the state it had read | the kept day is no part of the state: the pass stores what it read, and the row stays (2) |
+| `boundEventKeptDays`, "is not for another change of the day than its restore" | after a restore that ended, an edit of the day sends the series' values | the push is still that of the restore, so the edit goes out with the member's own values, and the row goes (6) |
+| `boundCalendarSyncRaces`, "gives the provider's change to a later pass when its push fails for good" | the next pass applies the provider's version | the pass leaves it to that push, which ends `merged`; the space ends the same (6) |
+| `boundEventDayBase`, "stays away when its copy becomes the source …", 2 cases | after the change the state is `own` and `held` | neither: it names the trashed item, for which the version is left (5). The day stays away as before |
+| `boundEventDayBase`, "stays beside the new source's next time when the former source still had the day as an exception" | nobody told | told once: that exception gave the day a time of its own, 10:00, which the new source's calendar never had (7). "… had set the day back before that" stays silent |
+| `boundEventDayBase`, "stays when it was never sent" and "stays when its push after the takeover sent nothing" | `09:00 Retro` before the member sets the day back | `15:00 Retro`: the time was left while the title waited, and comes once nothing waits (5). The end, `09:00 Retro` and nobody told, stays |
+| `boundEventPersonFields`, "… that the source's calendar refused stays when the event moves to the member's other copy", 2 cases | the refused time stays, unsent | the change goes on to that copy (6), whose time, 15:00, replaces it in the push; told once |
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-25
