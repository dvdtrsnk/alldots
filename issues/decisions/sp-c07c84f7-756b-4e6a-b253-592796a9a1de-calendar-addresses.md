# Where the organizer's calendar is known from

Correction of `sp-c07c84f7-756b-4e6a-b253-592796a9a1de` ([shared-spaces-11 11/13]), sections 3, 5 and 6, *Touches* and the acceptance criteria. Asked by the implementing thread, decided by the controller. It replaces the column `organizer_calendar` that `sp-c07c84f7-756b-4e6a-b253-592796a9a1de-copies-that-decide.md` names; the rule of that decision stays.

## Question

The record asked that a binding says whether its calendar is the organizer's own. `space_event_bindings` is a global table, and one transaction works in one tenant only. Where is the answer kept, and what holds where it cannot be read?

## Options considered

- A column of the binding. Rejected: when the source names another organizer, the answer changes for every other member's copy, and the sync of the source would have to know their addresses.
- The addresses in the binding. Rejected: the table is global, without row-level security, and holds no address of a person.
- Read the member's account each time. Rejected: it lies in their personal tenant, which a transaction of the space cannot read.
- **The addresses in a tenant table of the space, compared when the answer is needed.** Taken.

## Decision and reason

The behaviour is that of the record. The answer cannot go stale, because nothing stores it.

The facts and the addresses are invisible outside the space, and an Event whose facts are not seen looks open. A change of a member's role and the deletion of an account end bindings in another scope, so there a writable copy outside the organizer's calendar could have become the source. They therefore end the bindings and leave the choice to the pairing job of the space (`calendarSpaceEventPairing`), which chooses a late successor today already, and the choice refuses to run anywhere else. An Event that has no row in the space itself stays open, as section 2 says: every ordinary Event is one.

`sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c`, `sp-e06bf69e-f26f-49a1-90ff-653f7950f467` and the epic `sp-5c245428-a287-4510-a69a-8b09b356ad28` name the rule and not the column, and stay as they are.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`, in their order there:

```diff
-- **The organizer's own calendar.** A member's own invitation and an imported file of the meeting give no right to change it for everybody. The data cannot tell an imported copy from any other event of the account, so the rule asks where the copy lies: the binding says whether its calendar is the organizer's own (`organizer_calendar`), which holds when the organizer's address is one of the account's or the calendar's own id at the provider.
+- **The organizer's own calendar.** A member's own invitation and an imported file of the meeting give no right to change it for everybody. The data cannot tell an imported copy from any other event of the account, so the rule asks where the copy lies: its calendar is the organizer's own when the organizer's address is one of the account's or the calendar's own id at the provider.
+  - The answer is known for each active binding and is derived when it is asked: the space holds the addresses of each member's calendar that has a copy in it (`member_calendar_addresses`, a tenant table of the space, by member and calendar), and they are compared with the organizer. The member's attach, pairing, sync and move write them; they are deleted when the membership ends (section 5), and no route answers them. It is no column of `space_event_bindings`: that table is global and holds no address, and a stored answer would have to be written anew for every other member's copy when the source names another organizer.
-  - The sync keeps it right. It becomes true when the organizer becomes known or changes, whichever of the source's and the member's calendar is read first and also when the member's copy did not change since; it becomes false when another organizer is named. While it is not known, the copy does not qualify.
+  - It follows the organizer. It becomes true when the organizer becomes known or changes, whichever of the source's and the member's calendar is read first and also when the member's copy did not change since; it becomes false when another organizer is named. While the organizer is not known, or the addresses of the copy's calendar are not stored yet, the copy does not lie in the organizer's calendar.
+  - **Trap:** the facts and the addresses are readable in the space's own scope only; elsewhere the query finds no row. An Event whose facts cannot be read is never taken for an open one: whoever asks outside the space is refused with an error. Only an Event without a row in the space itself is open (section 2).
-A leave, a removal, a disconnected account, a lost calendar or a deleted copy ends the binding. The successor is, in this order: a writable `observer` that section 3 lets change the Event (as `sourceOfTruth`), any other `observer`, an `attendee` (both as `mirror`, to which nothing is written). So an invitation or an imported file never becomes a `sourceOfTruth`, at a meeting with guests either. The late takeover chooses the same way, and such a writable `observer` that is paired later replaces a `mirror`. Description and link stay as the Event has them and are not followed from a successor's copy. Without a successor the Event stays as it is, locked. A copy that its calendar deleted while nobody else has one marks the Event `cancelled` with everything in it, after the wait of *A deletion that is held*.
+A leave, a removal, a disconnected account, a lost calendar or a deleted copy ends the binding. The successor is, in this order: a writable `observer` that section 3 lets change the Event (as `sourceOfTruth`), any other `observer`, an `attendee` (both as `mirror`, to which nothing is written). So an invitation or an imported file never becomes a `sourceOfTruth`, at a meeting with guests either. The successor is chosen only in the space's own scope. What ends the bindings of a member (a leave, a removal, a change of their role to viewer, the deletion of their account, a lost account or calendar) may run in another scope. It only ends them and queues, in the same transaction, the existing job `calendarSpaceEventPairing` as a job of the space, once for each Event that lost its source (its target `eventId`). That job chooses the successor (`takeOverSpaceEventSource`), also when there is nobody to pair; until then the Event has no source and stays as it is. The end of a membership queues it for the former member too (its target `userId`), and it deletes their calendars' addresses. There is no new task. The late takeover chooses the same way, and such a writable `observer` that is paired later replaces a `mirror`. Description and link stay as the Event has them and are not followed from a successor's copy. Without a successor the Event stays as it is, locked. A copy that its calendar deleted while nobody else has one marks the Event `cancelled` with everything in it, after the wait of *A deletion that is held*.
-`docs/architecture/domain-calendar-tasks-and-media.md`: *Calendar bindings* (the role, the facts, the guard, the successor), *Subscribed events*. `docs/architecture/tenancy-and-security.md`: the three tables.
+`docs/architecture/domain-calendar-tasks-and-media.md`: *Calendar bindings* (the role, the facts, the guard, the successor), *Subscribed events*. `docs/architecture/tenancy-and-security.md`: the four tables.
-- backend/packages/data/src/calendar/sync/ (the readers of the source; the pairing; the answers of an attendee)
+- backend/packages/data/src/calendar/sync/ (the readers of the source; the pairing, its job `spaceEventPairingJob.ts` and `calendarAccountSyncEnqueue.ts`, which queues it; the answers of an attendee)
-- backend/packages/data/src/db/migrations/0001_baseline.sql (the role and its index, `event_calendar_facts`, `shared_companion_events`, `event_days_elsewhere`, the refusal of a push, `bound_event_push_state.detail_fields`)
-- backend/packages/data/src/tenancy/spaceExportTables.ts, backend/services/alldots-api/src/ (`routeMatrix/`, `__tests__/`)
+- backend/packages/data/src/db/migrations/0001_baseline.sql (the role and its index, `event_calendar_facts`, `member_calendar_addresses`, `shared_companion_events`, `event_days_elsewhere`, the refusal of a push, `bound_event_push_state.detail_fields`)
+- backend/packages/data/src/tenancy/{spaceExportTables,spaceMembers,membershipsStore}.ts, backend/services/alldots-api/src/ (`routeMatrix/`, `__tests__/`)
-- A file that names its importer as the organizer gives no right either. The organizer of the source becomes known, or becomes another, after the member's copy was paired: the copy in that organizer's calendar qualifies after the next sync of the two calendars in either order, the others do not, and before it none does.
+- A file that names its importer as the organizer gives no right either. The organizer of the source becomes known, or becomes another, after the member's copy was paired: the copy in that organizer's calendar qualifies after the next sync of the two calendars in either order, the others do not, and before it none does. Nor does a copy whose calendar's addresses are not stored yet.
-- The source's member leaves: the next member's copy takes over, without a write: at a meeting with guests a writable one in the organizer's calendar as `sourceOfTruth`, an invitation or an imported one only as `mirror`, whose member is still refused; with nobody left the Event stays with everything in it.
+- The source's member leaves: the next member's copy takes over, without a write: at a meeting with guests a writable one in the organizer's calendar as `sourceOfTruth`, an invitation or an imported one only as `mirror`, whose member is still refused. With nobody left the Event stays with everything in it. The same when the source's member becomes a viewer or deletes their account: a writable copy outside the organizer's calendar never becomes the `sourceOfTruth`, one in it does, once the space's job ran. Choosing a successor outside the space's scope is an error and changes nothing. After the job of a former member no address of theirs is left in the space.
-- The isolation suite covers the three tables and both sides of every permission.
+- The isolation suite covers the four tables and both sides of every permission.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
