# Which copy of a meeting decides about it

Correction of `sp-c07c84f7-756b-4e6a-b253-592796a9a1de` ([shared-spaces-11 11/13]), sections 3 and 5 and the acceptance criteria, and of `sp-e06bf69e-f26f-49a1-90ff-653f7950f467` ([shared-spaces-11 17/17]), section 1 and two criteria. Asked by the implementing thread, decided by the controller for the owner.

## Question

A member can put a copy of a meeting into their own calendar: an invitation, or a file they import, with any content and any version number. May such a copy change the meeting in the project for everybody, by a sync or by a change its owner makes there? Until now the record let any member's sync move a meeting that others organize, and any writable copy change one with guests.

## Options considered

- Let the copy with the highest `SEQUENCE` win. Rejected: its owner can write any number into it.
- Mark imported copies and refuse only those. Rejected: in a connected account an imported event looks like any other, and no provider says how it came there.
- Refuse every member except the source's at a meeting with guests. Rejected: a colleague who may write to the organizer's calendar can change the meeting there already, and the owner wants the same in the project.
- Let no such copy follow as a `mirror` either. Rejected: a meeting whose source's member left would stand still although an invited member still gets its changes. Nothing is written to a provider from a `mirror`.
- **Ask whether the copy lies in the organizer's own calendar,** for `guestsInvited` as for `organizedByOthers`. Taken.

## Decision and reason

The calendar fields of a meeting are changed only by a person who has access of their own to the calendar it is organized in. Where a copy lies can be decided from stored data; how it came there cannot. The organizer is the one the source names, since a file can name its importer. An unknown organizer means no right.

The earlier decisions on shared projects say "a member with a writable copy" (`sp-8f57fc03-6223-440a-a6b1-525a9f722da6-shared-projects.md`, section 6). For a meeting with an organizer that is from now on a writable copy in the organizer's calendar. Three limits are named in section 5: a `mirror` is believed, some shared calendars are not recognized as the organizer's, and an account is believed about its address.

`sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c`, `sp-0a576fc3-432b-4aa4-b699-1fb62708186f` and `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc` say nothing else and stay as they are.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`, in their order there:

```diff
-| name, date, times, zone, place, description, link, repetition and its end, `calendar`, trash, restore | a member with their own active binding of the Event that is `sourceOfTruth`, or `observer` with `writable` and the Event's UID, and for `organizedByOthers` only when the calendar the copy lies in is the organizer's own (else anybody who imports the invitation as a file would decide about the meeting); else `403 calendar_event_locked` with `details.reason` the lock |
+| name, date, times, zone, place, description, link, repetition and its end, `calendar`, trash, restore | a member with their own active binding of the Event that is `sourceOfTruth`, or `observer` with `writable` and the Event's UID. For `organizedByOthers` (either role) and for `guestsInvited` (the `observer`) only when the copy lies in the organizer's own calendar, as said below; else `403 calendar_event_locked` with `details.reason` the lock |
+- **The organizer's own calendar.** A member's own invitation and an imported file of the meeting give no right to change it for everybody. The data cannot tell an imported copy from any other event of the account, so the rule asks where the copy lies: the binding says whether its calendar is the organizer's own (`organizer_calendar`), which holds when the organizer's address is one of the account's or the calendar's own id at the provider.
+  - The organizer is the one the Event's facts name, thus the source's. **Trap:** never the one the copy names itself, for a file can name its importer.
+  - The sync keeps it right. It becomes true when the organizer becomes known or changes, whichever of the source's and the member's calendar is read first and also when the member's copy did not change since; it becomes false when another organizer is named. While it is not known, the copy does not qualify.
+  - A colleague with the right to write to the organizer's calendar qualifies. For `readOnlyCalendar`, where nobody is invited, a writable copy of the Event is enough.
+- **What a sync brings into a locked Event.** Its source's changes, and those of an `observer` that the table lets change it. Every other copy changes nothing, however late the version (`SEQUENCE`) it names: its owner can make that up. One function answers this for the sync, and the write guard and the successor follow the same rule.
-A leave, a removal, a disconnected account, a lost calendar or a deleted copy ends the binding. The successor is, in this order: a writable `observer` that section 3 lets change the Event (as `sourceOfTruth`), any other `observer`, an `attendee` (both as `mirror`). The late takeover chooses the same way, and such a writable `observer` that is paired later replaces a `mirror`. Description and link stay as the Event has them and are not followed from a successor's copy. Without a successor the Event stays as it is, locked. A copy that its calendar deleted while nobody else has one marks the Event `cancelled` with everything in it, after the wait of *A deletion that is held*.
+A leave, a removal, a disconnected account, a lost calendar or a deleted copy ends the binding. The successor is, in this order: a writable `observer` that section 3 lets change the Event (as `sourceOfTruth`), any other `observer`, an `attendee` (both as `mirror`, to which nothing is written). So an invitation or an imported file never becomes a `sourceOfTruth`, at a meeting with guests either. The late takeover chooses the same way, and such a writable `observer` that is paired later replaces a `mirror`. Description and link stay as the Event has them and are not followed from a successor's copy. Without a successor the Event stays as it is, locked. A copy that its calendar deleted while nobody else has one marks the Event `cancelled` with everything in it, after the wait of *A deletion that is held*.
+
+**Known limits.**
+
+- A `mirror` is believed like any source: when the source's member leaves and an invited member's copy, or an imported one, takes over, its changes are the Event's, also ones its owner made up. It gives that member no right to change the Event in the project, and a copy in the organizer's calendar replaces it.
+- A calendar whose provider names no address as its id (CalDAV, Microsoft) is the organizer's own only for an account that has the organizer's address. A colleague who writes to such a shared calendar through their own account is refused.
+- Whose address an account has is what the account says. A member who connects a server of their own under the organizer's address counts as the organizer.
-- A member who has the same event in a shared calendar with the right to write changes its time: their account writes it once, no other account does, and everybody sees it. One with a read-only copy, an invitation, or an imported file of the invitation in a writable calendar is refused; the invited one answers, and only their answer reaches their provider.
-- **Private details stay.** A member with a writable copy has a description and a link of their own in it, on the series and on one day of it. They change only the description in the space, then only the link, then the time, each on the series and on that day: the provider gets the changed field and keeps the member's own value of the other one and of the other item; the same when the push meets a newer version and is repeated. After the next sync no value of theirs is in the space.
-- The organizer moves the meeting at the provider: the Event in the project follows, once, through whichever member's sync comes first. A cancellation there marks it `cancelled` and keeps its page, recordings and files.
-- The source's member leaves: the next member's copy takes over, without a write; with nobody left the Event stays with everything in it.
+- A member who has the same event in the organizer's calendar, shared with them with the right to write, changes its time: their account writes it once, no other account does, and everybody sees it. One with a read-only copy, an invitation, or an imported file of the meeting in a writable calendar is refused; the invited one answers, and only their answer reaches their provider. Both sides for `organizedByOthers` and for `guestsInvited`.
+- A file that names its importer as the organizer gives no right either. The organizer of the source becomes known, or becomes another, after the member's copy was paired: the copy in that organizer's calendar qualifies after the next sync of the two calendars in either order, the others do not, and before it none does.
+- A table over the copy (`attendee`, `observer`; writable, read-only; in the organizer's calendar or not) and the lock: a change in that calendar with a higher `SEQUENCE` writes the Event exactly where the member may change it, and nowhere else. The same for the change a member tries in the project.
+- **Private details stay.** A member with a writable copy that section 3 lets change the Event has a description and a link of their own in it, on the series and on one day of it. They change only the description in the space, then only the link, then the time, each on the series and on that day: the provider gets the changed field and keeps the member's own value of the other one and of the other item; the same when the push meets a newer version and is repeated. After the next sync no value of theirs is in the space.
+- The organizer moves the meeting at the provider: the Event in the project follows, once, when the source's calendar brings it, or a writable copy in the organizer's calendar before it. The copy of another invited member, or an imported one, changes nothing. A cancellation there marks it `cancelled` and keeps its page, recordings and files.
+- The source's member leaves: the next member's copy takes over, without a write: at a meeting with guests a writable one in the organizer's calendar as `sourceOfTruth`, an invitation or an imported one only as `mirror`, whose member is still refused; with nobody left the Event stays with everything in it.
```

The exact old (`-`) and new (`+`) lines of `issues/items/sp-e06bf69e-f26f-49a1-90ff-653f7950f467.md`, in their order there:

```diff
-- **Their binding.** They are an active owner or editor with an active binding of the Event's series that is `sourceOfTruth`, or `observer`, writable and with the Event's own UID; for `organizedByOthers` only when the calendar their copy lies in is the organizer's own. This is `ALLOWS_CHANGE_SQL` (`calendar/calendarLockRead.ts`), used and not written again. **Trap:** an Event without a lock is asked the same question, and there it has no row of `event_calendar_facts` for the condition to join. The switch "write members' changes to my calendar" opens guests to nobody: it lets others change what an open Event holds, not write to people in its member's name.
+- **Their binding.** They are an active owner or editor with an active binding of the Event's series that is `sourceOfTruth`, or `observer`, writable and with the Event's own UID; for `organizedByOthers`, and for an `observer` of `guestsInvited`, only when their copy lies in the organizer's own calendar. This is `ALLOWS_CHANGE_SQL` (`calendar/calendarLockRead.ts`), used and not written again. **Trap:** an Event without a lock is asked the same question, and there it has no row of `event_calendar_facts` for the condition to join. The switch "write members' changes to my calendar" opens guests to nobody: it lets others change what an open Event holds, not write to people in its member's name.
-- A table over the member's binding (source, writable observer, read-only observer, observer of another UID, `attendee`, `mirror`, none, a viewer) and the Event (no lock, `guestsInvited`, `organizedByOthers` with and without the organizer's own calendar, `readOnlyCalendar`): `canInvite`, `canRemove` and what the route answers agree in every cell, and a refused request leaves source, queue and provider untouched.
+- A table over the member's binding (source, writable observer, read-only observer, observer of another UID, `attendee`, `mirror`, none, a viewer) and the Event (no lock, `guestsInvited` and `organizedByOthers` each with and without the organizer's own calendar, `readOnlyCalendar`): `canInvite`, `canRemove` and what the route answers agree in every cell, and a refused request leaves source, queue and provider untouched.
-- An editor whose own writable calendar has the meeting invites a guest where the provider lets their account: their binding is the source before the job runs, and the only call goes through their account.
+- An editor with a writable copy that section 1 lets invite (at a meeting with guests one in the organizer's calendar) invites a guest where the provider lets their account: their binding is the source before the job runs, and the only call goes through their account.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
