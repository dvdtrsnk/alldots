# Live sync between two devices: QA scenarios

Two iOS simulators (A and B) are signed in to the same account on the same server. Every scenario makes one change
on A and watches B, which shows the named screen and is not touched. B must show the change by itself, without
pull-to-refresh, leaving the screen or going to the background.

- **Reasonable time**: the change shows on B within 5 s of A's write being confirmed (A shows it saved). Over 5 s
  but within 15 s is SLOW; nothing after 30 s is FAIL.
- **Result**: PASS, SLOW, FAIL, BLOCKED (cannot be performed), NOT RUN. A regression run walks every scenario again,
  including those that passed before.
- Unless a scenario says otherwise, B stays on the screen, in the foreground, with the socket connected.
- "Open on B" means B shows the screen before A makes the change; nothing is reopened afterwards.

## C: Calendar (B on the Calendar tab, day or week showing the date A changes)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| C01 | Create a timed event today | The event appears at its time |
| C02 | Rename that event | The new title shows |
| C03 | Move the event to another hour (edit start/end) | The block moves |
| C04 | Drag the event to another hour in the day view | The block moves |
| C05 | Change the event to all-day | It moves to the all-day row |
| C06 | Change it back to timed | It leaves the all-day row |
| C07 | Move the event to tomorrow | It disappears from today; tomorrow (B navigates after) shows it |
| C08 | Delete the event | It disappears |
| C09 | Create a task with a date today | The task appears |
| C10 | Complete the task | It shows as done |
| C11 | Uncomplete the task | It shows as open again |
| C12 | Rename the task | The new title shows |
| C13 | Reschedule the task to another time | It moves |
| C14 | Delete the task | It disappears |
| C15 | Create a repeating event (daily) | Today's occurrence appears; the next days too |
| C16 | Edit one occurrence only | Only that occurrence changes |
| C17 | Create a repeating task and complete today's occurrence | That occurrence is done, the series stays |
| C18 | Skip an occurrence of a repeating task | The occurrence disappears |
| C19 | Hide a calendar in the calendars sheet | Its events disappear on B only if visibility is per account; record what happens |
| C20 | Change a calendar's colour | Events on B take the new colour |
| C21 | Change the event's location / notes | Opening the event on B afterwards shows them (no stale cache) |
| C22 | Create an event on a day B does not show, B then navigates there | The event is there |
| C23 | Five quick changes in a row (create, rename, move, rename, delete) | B ends in the same state as A |

## D: Item details sheet open on B

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| D01 | Rename the event whose sheet is open on B | The sheet's title changes |
| D02 | Change the time of that event | The sheet's time changes |
| D03 | Complete the task whose sheet is open on B | The sheet shows it done |
| D04 | Change the task's date / repeat rule | The sheet shows the new value |
| D05 | Delete the item whose sheet is open on B | The sheet closes or says the item is gone; no crash, no stale edit possible |
| D06 | Add an attendee to the event open on B | The attendee shows |

## A: Agenda (B on the calendar's agenda/list)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| A01 | Create an event in the agenda's range | It appears in order |
| A02 | Rename it | The title changes |
| A03 | Delete it | It disappears |

## T: Tasks screen (B on the Tasks list)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| T01 | Create a task | It appears |
| T02 | Rename a task | The title changes |
| T03 | Complete a task | It shows done or leaves the open list |
| T04 | Uncomplete it | It is back |
| T05 | Delete a task | It disappears |
| T06 | Assign a task to a project | Its project shows |
| T07 | Change a task's due date | The date changes / it moves between groups |

## P: Projects (B on the Projects collection or a project page)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| P01 | Create a project (B on the Projects list) | It appears |
| P02 | Rename a project (B on the list) | The name changes |
| P03 | Change a project's status / a property (B on the list) | The value changes |
| P04 | Delete / archive a project (B on the list) | It disappears |
| P05 | Rename the project open on B | The project screen's title changes |
| P06 | Change a property of the project open on B | The field changes |
| P07 | Add a task to the project open on B | The task appears under the project |
| P08 | Complete a task of the project open on B | It shows done |
| P09 | Delete the project open on B | B leaves the screen or says it is gone, no crash |

## N: Project notes / note pages (B with the note open, nothing typed on B)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| N01 | Type a new paragraph in the project's note | The paragraph shows |
| N02 | Edit an existing line | The line changes |
| N03 | Delete a line | It disappears |
| N04 | Add a checklist item and tick it | It shows ticked |
| N05 | A long burst of typing (several sentences) | B ends with the full text |
| N06 | B shows the project page (summary of the note), A edits the note | The summary/preview changes |
| N07 | Both type in different lines at nearly the same time | Both lines are kept on both devices (three-way merge) |
| N08 | Both edit the same line | No text is lost silently; both devices end with the same text |
| N09 | B has unsaved typing, A edits another line | B keeps its typing and gets A's line after its own save |

## J: Journal / daily notes (B on the Journal tab, today)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| J01 | Write in today's daily note | The text shows on B |
| J02 | Edit a line of today's note | The line changes |
| J03 | Delete text from today's note | It disappears |
| J04 | Write in yesterday's note, B shows yesterday | The text shows |
| J05 | Lists around the page (today's tasks/events in the journal) change on A | B's lists change |
| J06 | The weekly / monthly note is edited on A while B shows that period | It shows |
| J07 | Create today's note on A when it did not exist and B shows the empty day | B shows the note |

## O: Overview (B on the Overview tab)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| O01 | Create a project | It appears in the projects section |
| O02 | Rename a project | The name changes |
| O03 | Delete a project | It disappears |
| O04 | Process/dismiss an Inbox card | The Inbox count changes |
| O05 | Create an item in a collection (e.g. a person) | The collection's count changes, if shown |

## L: Collections and items (people, companies, books...)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| L01 | Create a person (B on People) | It appears |
| L02 | Rename a person (B on People) | The name changes |
| L03 | Delete a person (B on People) | It disappears |
| L04 | Edit a field of the person open on B | The field changes |
| L05 | Relate the person to a project (B on that person) | The relation shows |
| L06 | Edit the note page of an item open on B | The text shows |

## I: Inbox (B on the Inbox)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| I01 | Accept / process a card | It disappears |
| I02 | Dismiss a card | It disappears |
| I03 | A new card arrives (capture on A) | It appears |

## M: Mail (B on the mail thread list or a thread)

| ID | Change on A | Expected on B |
|----|-------------|---------------|
| M01 | Mark a thread read | It shows read |
| M02 | Archive / delete a thread | It disappears |
| M03 | Thread open on B is marked read/unread on A | The thread shows it |

## R: Reconnect, background, lifecycle

| ID | Situation | Expected on B |
|----|-----------|---------------|
| R01 | B in the background, A changes an event, B comes back | B shows the change within 5 s of coming back |
| R02 | B in the background, A edits a project, B comes back on the Projects list | The change shows |
| R03 | B in the background, A edits the daily note, B comes back to it | The text shows |
| R04 | B offline (network cut) while A changes things, then online | B catches up after reconnect |
| R05 | B left idle 2+ minutes, then A changes an event | B still updates (socket alive) |
| R06 | B on one tab, A changes data of another tab, B switches tab | The other tab shows current data at once |
| R07 | A signs out | B is unaffected and still updates from server changes |
| R08 | B launched cold after A's changes | Everything is current |

## X: Both directions and regression

| ID | Situation | Expected |
|----|-----------|----------|
| X01 | Repeat C01, C08, P01, N01, J01 from B to A | The same results on A |
| X02 | A writes, A's own screen | A shows its own change at once and does not flicker back |
| X03 | Rapid edits on both devices for a minute in the calendar | Both converge to the same state |
