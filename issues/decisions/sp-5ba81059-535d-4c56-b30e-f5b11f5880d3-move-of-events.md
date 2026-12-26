# Two corrections of the move of events

Correction of `sp-5ba81059-535d-4c56-b30e-f5b11f5880d3` ([shared-spaces-11 08/09]): one more part of the Task, *Touches*, the documents and two criteria, and one line on how the preview counts mail threads. Found by the gate of epic 10 (sp-67069851-d27d-47bf-bc7d-8823a0b392a8), checked by reading `feature/shared-spaces` at `5afdc4375`, decided by the controller.

## Question

The transfer code of epic 11 has two defects: a restored day arrives in the space live and excluded, and a return forgets a version of the owner's that waits for its merge. Nothing starts this code before the routes of this issue. Where are they repaired, and how?

## Options considered

- An issue of its own. Rejected: it would have to block this one and touches three lines of files this one changes too.
- In the open pull requests of epic 11. Rejected: none of them changes these places for this reason, and each has its own review running.
- For the return, clear the calendar's cursor only. Rejected as not enough: the return queues a waiting push at once, and that push writes without an ETag, thus over the version, before a pass can bring it.
- For the return, apply the waiting version in the move. Rejected: it would be a second place that merges.
- **In this issue; the list as the attach builds it; the marks of the merge kept and the cursor cleared.** Taken.

## Decision and reason

The attach has the right rule for the list already, so the move uses the same function. The personal sync knows a state that waits for its merge, and its push reads the provider's version before it writes; the returned state only has to say that it is one. The cleared cursor covers the versions that no push merges.

The preview counts mail threads with the function the move itself uses, `listProjectMailThreadIds` of sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce, so a thread with nothing to copy is not promised.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-5ba81059-535d-4c56-b30e-f5b11f5880d3.md`, in their order there:

```diff
+  - mail threads are counted with `listProjectMailThreadIds` of sp-cfcf11ff-9a98-4a28-a40d-3ff5eea00bce (`projectTransfer/shareMail.ts`): only those with a message that is copied;
+### 5a. Two corrections of the move of events
+
+Both are in code that nothing starts before these routes, so they are right before a route serves anything.
+
+- **A restored day arrives excluded.** A day the person trashed and restored stays on the `exceptionDates` of their personal series. `readLeftOutDays` (`projectTransfer/parts/events.ts`) takes that list over, so the day is live in the space and left out at once. When the calendar of a member at Microsoft becomes the source, the push of the series deletes the live meeting there (`deleteExcludedOccurrences`). The list of the space's series is `listedDaysOfSeries` over the master, the days left out and the live days that move, as the attach builds it (`spaceExceptionDates`, `calendar/calendarBinding.ts`). `cancels` is asked of a list built in the same way, else a restored day the provider does not leave out makes the move send its deletion. A day that belongs to another project stays left out, as sp-c07c84f7-756b-4e6a-b253-592796a9a1de says.
+- **A return forgets a version that waits for its merge.** A bound state can hold, without an ETag, the base of a merge as its fields, beside it the version the provider sent (`awaitsMerge`, `provided`, sp-0a576fc3-432b-4aa4-b699-1fb62708186f). `insertReturnedEventRemoteState` (`calendar/sync/returnedRemoteStateStore.ts`) drops both marks, and `followAgain` (`projectTransfer/parts/eventsReturn.ts`) lets the calendar's cursor stand. Then no pass brings the version again, and a push writes over it without reading it, for without an ETag the write is not conditional.
+  - The personal state keeps `awaitsMerge` and `provided`, which the personal sync knows (`adoptLocalOccurrence`): a push then reads the event and merges (`mergeWithRemote`). The other marks of a binding go, as today.
+  - `followAgain` clears the cursor of the calendar also for a state it used that has no ETag, so the next pass brings the version when no push does.
+  - **Trap:** the cursor alone is not enough. The return hands a waiting push over and queues it at once (`handOverPushes`), before any pass, and a pass leaves an event with a waiting push alone.
+
-`docs/architecture/edges-io-and-errors.md` or the section that lists the space routes in `docs/architecture/tenancy-and-security.md`: the routes, the limits, the members' list, *Membership notifications*.
+`docs/architecture/edges-io-and-errors.md` or the section that lists the space routes in `docs/architecture/tenancy-and-security.md`: the routes, the limits, the members' list, *Membership notifications*. `docs/architecture/domain-calendar-tasks-and-media.md`: what the move of a project does with a restored day and the return with a version that waits for its merge (section 5a).
-- docs/architecture/tenancy-and-security.md, docs/architecture/edges-io-and-errors.md
+- backend/packages/data/src/calendar/sync/returnedRemoteStateStore.ts
+- docs/architecture/{tenancy-and-security,edges-io-and-errors,domain-calendar-tasks-and-media}.md
+- **A restored day.** A weekly series in the owner's calendar, and one in no calendar, each with a day that was trashed and restored, one that is still cancelled and, for the one in the calendar, one that belongs to another project. After the share the restored day is live once and not on the list of the space's series, and the other two are on it; the move queues nothing for the restored day, also when the provider does not leave it out. The copy of a member at Microsoft becomes the source and the series is changed: the fake provider has seen no deletion of the restored day. By reading, it fails today.
+- **A version that waits, on a return.** The owner changed a day of a series at the provider while a change of the space waited for its push, and a pass has left that version to the merge; then the sharing ends. With the push still waiting: it merges, so a field that only the owner changed at the provider and one that only the space changed are both in both places, and of a field both changed the provider's value stands and the owner is told once. With the push `failed`, and with a version that no push waits for: the next pass brings the owner's version, without a change at the provider. A later edit loses nothing of it. An event without such a version gives no listing in full. By reading, each fails today but for the last.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
