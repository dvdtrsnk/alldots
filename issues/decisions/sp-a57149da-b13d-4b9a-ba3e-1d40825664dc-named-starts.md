# Named starts: what was decided, and why (what an entry of `exceptionDates` says; one remote event has one owner)

## Question

Which start does an entry of `exceptionDates` name once the series, the copy or the source changes, does it say that the day is given up, and who owns a remote event that a push wrote and a pass read first?

## What was shown on `ee367feeb`

| Case | Result |
| --- | --- |
| L1, N2, N3, N5; N4 | the regular meeting goes off with a cancelled extra date, by four ways into the same renaming; the renaming itself |
| N1 | the same without a renaming: an own rule reads the list by day |
| RULE2-1, N8, A4, A5 | a cancelled day of a second rule is back, whether an `EXDATE` or a cancelled override excluded it |
| A3 | a kept exclusion of a second rule hides the meeting once a rule set here gets that day |
| MS-DAY, N6, N7, ATTACH | a restored day is excluded, at Microsoft deleted, in the next source's calendar |
| A1a | an edit of that day is not sent and told as lost |
| A1b, A1b2 | another deleted day cancels it for all, after a restore that waited or was refused |
| N9, A1c | the next source's member sets the day back, and it is cancelled for all |
| ATTACH-MOVED | the same when the series moved in the member's own calendar before it was shared |
| MOVED | the same when the space's series moved around the restore |
| SIXTH-SOURCE, SIXTH-FOLLOWER | a provider's exception makes a live item of a day on the list, which the next source's calendar then excludes |
| STOP | the push of the trash wrote the list and stopped, the day is restored: cancelled for all, or excluded later |
| KEPT-CODE | a refused restore leaves no sign, so the next pass puts the day on the list |
| EXTRA | a restored 15:00 is written as the exception of the 9:00 meeting, which is gone from the source's calendar |
| EXTRA-AGAIN | that 15:00 trashed again excludes the 9:00 meeting for all |
| K8 | two overrides of one day |
| W5, W5b; F8b | two owners, and the trash of one cancels the Event of all; the older alert stays |
| L6 | **refuted.** A personal series is never moved to another calendar (`moveUnsupported`) |

With the entry taken off the list by hand at the restore ("OFF"), A1a, A1b, A1b2, A1c, N6, N7 (both orders) and N9 end right on the unchanged code, and a pass of the calendar that still has the `EXDATE` does not bring the entry back.

## Decision, Task 1

Entries are told apart by their start, and a day is on the list only while the space gives it up. Task 1 needs no new column: a refused restore keeps a code there is, and a restored exception of the provider's own gets the `occurrenceDate` an opened day has.

### Why the entry goes, and not one test "the space gave this day up" at every reader

One helper for the readers, "the list names the day and no live item stands for it", cannot be written, for two reasons.

- **`cancelGoneDays` has nothing to decide with.** It looks at live, plain items whose day the list names. When the source's member takes off an opened day, that is the stored state: the list names it, the item is live and plain, no push waits. After a refused or dropped restore it is the same state. The first has to be cancelled (`p38Days`, CONTROL "takes off an opened, plain day"), the second has to stay (A1b, A1b2). With the helper neither would ever be cancelled.
- **An override does not say what it stands for.** After a new start time an exception of the regular day names the former start, just as an extra date names another one. At the readers nothing tells them apart.

So the difference is made at the places that write, where it is known, and the readers stay as they are. There are six: the restore, the push of a restore, the push of a trash, a provider's exception, a pass or merge, and the attach.

A pass does not simply put the entry back: `mergeExceptionDates` leaves off what the base has and the Event does not. What needs a rule is a base that lacks it, and a push without the entry, which would tell Google and Microsoft that the day is back although they refused it. Points 4 (the pass) and 5 are for that.

### How an extra date is told from a moved day

An item that names another start and has an `occurrenceDate` was opened in the app, so it is a day of the rule. Without one the question is open until a push of the day runs. A trash of an extra date excludes exactly the start the item names, while the exclusion of a moved day moved with the series. A write is refused until a pass has read the trash, so the base has it by then.

- *Let the regular entry leave at every restore whose trash was sent.* Rejected, tried: beside a cancelled 9:00 the restored 15:00 took the exclusion of the 9:00 off the list as well, once `boundStartOf` keeps the 15:00 (EXTRA CONTROL fails in both cases with a sent trash).
- *Leave `boundStartOf` as it is and name the 9:00 meeting as a limit.* Rejected: somebody's meeting disappears, and nothing repairs it. A record of 2026-12-25 on the cancelled extra dates describes it ("In a space the restored day is an override of the regular occurrence, now and with B2") but not that the meeting is lost by it.
- *Tell them apart at the attach by the start alone.* Rejected: a day that moved with its series in the member's own calendar would stay excluded, although its `occurrenceDate` says what it is. `createRemote` writes one for a provider's own exception at the only moment it is known, the store of a sent restore.
- *Take the entry off in the personal calendar at the restore too.* Rejected: it needs points 4 and 5 again for personal pushes and passes, and a trial broke two cases of `calendarEventPush` ("sends nothing for a restore cancelled again"). There is no other source there, and `develop` keeps the entry.

### What was tried

Points 4 (the restore, its push, the push of a trash) and 7 were built in a copy of `ee367feeb`: A1, MOVED, STOP, EXTRA and EXTRA-AGAIN pass with their controls, and of `boundEventKeptDays`, `boundEventOccurrences`, `boundEventHeldDays`, `calendarCancelledExtraDates` and `boundSeriesTakeover` only `boundEventOccurrences` :682 fails, as the issue says. SERIES-PUSH CONTROL fails there, for point 5 was left out. In another trial with points 4 to 6, without EXTRA, the other cases pass as well and 19 integration suites with that one exception. Points 1 to 3, the rest of point 7 and Task 2 are read from the code.

### Relation to `sp-1dc992e5-…-cancelled-extra-dates.md`

B2 stays: the lines are read as they are, and a write drops an excluded extra date only when the list does not name it any more. Two places get a dated note: the row NAME-1 and NAME-2 of its table, where "the regular occurrence of the day is taken off" becomes "stays", and its second limit, whose last sentence no longer holds for a space.

- **Not A.** The record says of A: "Not tried, judged by reading". It had two halves: to rename only the exclusions at the former start, and to change what the adapters report. This takes the first and not the second. The first attempt had the second, which broke RESET-1 and STOP-1. The reasons against the first half do not hold any more: it spoke of "a line the app does not show", but the loss is the regular meeting; and the files belonged to two open issues, which are closed.
- **Not B1.** B1 kept every exclusion word for word, so that a day of a new rule was hidden. Here an exclusion the list does not name is kept only for a further rule and only at a start the new first rule does not have, and it leaves the list with the next rule set here (A3).
- **Not C.** Nothing is refused.

### Options considered

- *Leave out point 3 (a further rule).* The case needs a second `RRULE` and a rule set here, so few people meet it, but a cancelled meeting comes back for a whole space and nobody is told. The form chosen loses nothing for a rule that can be expanded; what remains is a rule another member's provider set that cannot be. It costs one function of the adapters and one of the transform.
- *Keep a further rule's exclusion at the former or the new time only.* Rejected: a rule with hours of its own does not move with the series, one without does. Writing both is right for each, and an exclusion without an occurrence does nothing.
- *Mark each entry with its kind.* Rejected: a new format in a property that every client, export and merge reads.
- *Repair MS-DAY in the Graph adapter.* Rejected: it cannot tell a trashed day, which must go, from a restored one.
- *Keep an other entry through a change to whole days.* Rejected: one line would have two kinds of value (KIND-1).

## Decision, Task 2

The push that wrote the event stores it as its owner, whatever a pass made of it in between. The pass's binding is a guess from the UID; the push knows.

- *Let the pass hold back an event that a waiting push writes.* Rejected: after the delete of a move the state is gone, and the new id is known only from the answer.
- *Keep the binding and remove the personal event.* Rejected: it has the page text, links or guests for which the pairing had left it alone.
- *F8b: take the values back when the last step fails.* Rejected: a worker that stops takes nothing back.
- *F8b: write the values after the pairing.* Rejected: a stop between the two loses them, as the copy is gone.
- *F8b: a flag instead of the id of the copy.* Rejected: it would have to be cleared in a further transaction that can fail too.
- *F8b: name it as a limit.* The architecture document and two handovers describe it, no decision record decided it, and the newer alert is gone without a word.
- *Two issues.* The Tasks share one file, `eventPushJob.ts`: Task 1 adds the `occurrenceDate` where `createRemote` stores a restore, and Task 2 rewrites that store. They stay one issue, as the controller allows four of the calendar, and are two commits.

## Open questions, with an answer

1. *What does Google do with an `EXDATE` whose day has a changed instance, or that meets no occurrence?* Not known. The first is written today for the calendar the day was trashed in, and it refuses that restore anyway. The second is taken as harmless.
2. *Does every writer keep exact times, now that an own rule reads them?* By reading yes: pass, merge, attach, split and purge.
3. *Can the list still name a live day?* In the limits above, and when a provider's rule replaces one changed here at the same moment, for its list stands alone then. The day is treated as today in these cases.
4. *Is `copied_from` an id of a personal item in a row of the space?* Yes, as `calendar_item_id` of `space_event_bindings` is. It is the member's own row.

## The reading of the record

An agent who did not write it read it twice against the code of `ee367feeb`, the second time with points 4 to 6 built in a copy. The first reading joined the losses of a restored day into one cause and widened the rule for a further `RRULE`; the second found the sixth writer, the stop between two writers, the missing code of a refused restore, the 9:00 meeting under a restored 15:00 and the use of `occurrenceDate`. Building the last two together showed that the regular entry must not leave at every sent trash, and EXTRA-AGAIN.

## Notes to add

The issue adds these to the records of the extra dates when its Task 1 is done; no sentence there is removed.

### 1. `issues/decisions/sp-1dc992e5-c401-4ec9-8faf-366769713f05-cancelled-extra-dates.md`

Under `## Evidence`, directly after the paragraph that begins "On CalDAV what the app holds is the same with B2 as now …":

> **Changed on <date> by `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`.** The row NAME-1, NAME-2 no longer holds: after a new start time the regular occurrence of the day stays, and the exclusion of the extra date keeps its own start. This is the first half of A, the renaming of only the exclusions at the former start; the reading of the provider's lines and B2 stay as decided here.

### 2. The same file

Under `## Decision and reason`, directly after the list item that ends "In a space the restored day is an override of the regular occurrence, now and with B2.":

> **Changed on <date> by `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`.** The last sentence no longer holds. In a space the restored extra date is written under its own start; as an override of the regular occurrence it took the regular meeting of that day out of the source's calendar.

### 3. `issues/handovers/sp-1dc992e5-c401-4ec9-8faf-366769713f05.md`

Directly after the list item that begins "**A cancelled extra date on a day that the rule has too.**" and ends "As before.":

> **Changed on <date> by `sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`.** This limit is gone: only an exclusion at the series' own start moves with it, and the regular occurrence of the day stays. For the same reason the second half of SEC-2 below is gone.

## Spec change

- New: `issues/items/sp-a57149da-b13d-4b9a-ba3e-1d40825664dc.md`, a child of sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the end of the line **Blocked by**:
  - old: `sp-0a576fc3-432b-4aa4-b699-1fb62708186f`
  - new: `sp-0a576fc3-432b-4aa4-b699-1fb62708186f, sp-a57149da-b13d-4b9a-ba3e-1d40825664dc`

Actor: `claude-delegated-by-david`, model `claude-opus-5-6`, 2026-12-25.
