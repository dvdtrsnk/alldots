# Decision: sp-67069851-d27d-47bf-bc7d-8823a0b392a8 (what the review of the whole program leaves to repair)

## Question

Before the final pull request to `develop` the program was read once more as one change: `feature/shared-spaces` at `43fb64026`,
with sp-365b935d-d77d-4987-a797-f7148b433a72 merged in, against `develop` at `2a53d4479`. 36 readers by area and 8 that tried to refute read it. No path was found by which
a person reaches a space that is not theirs or another member's own values. Four findings of medium severity stand, and some smaller ones. Which
of them block the end of the program, and how are they repaired?

## Options considered

- **Record all of them as known limits.** Rejected. Each of the four is met in ordinary use: a member loses a reminder without a word (B1), a file over 16 MB
  cannot be added to a space (B2), an accepted proposal removes a member's weekly series (B3), and a dropped bubble breaks Semp's chat until it is taken off (B4).
- **One issue for the four.** Rejected. They touch different code and can be built at the same time.
- **Four issues of epic 10 that block the planning issue.** Chosen, on the word of the owner's controller.

## Decision

| Issue | Repairs |
| --- | --- |
| sp-83e91358-c065-4491-b18f-ad3eeb56ccb3 (20) | B1: the members' values of a stored day of a repeating task, in both writers |
| sp-f8dbe102-1019-4e6f-b911-815286990e81 (21) | B3: no merge of a repeating event with a single one. It also wrote down a limit, a merged copy that takes over from the same member's binding shared with details and brings its own details into the space. That limit is withdrawn (see *A merged copy keeps its details*) |
| sp-bd29d3b4-2f76-4dd6-9bf9-092cd002a830 (22) | B2: the proxy's limit for a space's files, and the operator's step on the host |
| sp-204c9996-c237-40a4-9e9b-395049ed5881 (23) | B4, and three smaller findings of the app: the times of an event of another zone, the text for an item whose card is in a space, and an event's fields that look editable to a viewer |

- **B1.** All personal values are copied, `timelineVisibility` too, because the timeline has no fallback to the series for a task. The values are those of the series' current
  task, also in the rollover that leaves the series on a later task: that is where a series' values live (sp-63df3d36-babe-435b-8689-93c1b0eafe51), and `assignees` come from there too.
  A value changed on the series later follows into the stored days (see *Corrections from the implementation*).
- **B3.** The rule stands in the search for proposals and in the accept, not in the pairing by UID: two copies with one UID are one meeting, and a copy left
  personal would show it twice. The decision sp-0b0d3493-4777-4609-95c4-58d68e62d518 took a wrong proposal to cost nothing; that is true of a dismissed one only. The rules of
  two series are not compared, since a fixed rule and a provider's `RRULE` have no common form: a limit.
- **The times of an event of another zone** are repaired in the shared layer for personal and space events alike, not for spaces alone. It is a contained change of
  one repository: it has every value it needs from its own api, the conversion exists, and the server already reads an edit as the tenant's clock. The one further place is the
  projection of a queued edit, which would otherwise be converted twice.
- **The refused edit of a captured item** gets a true text, no new action. Returning a card from the Journal trashes items in a space and needs a confirmation of its own.
- Everything else of the review is a known limit or a follow-up and is recorded with the exit check of this issue.

This issue stays open, is blocked by the four and is approved again.

## Spec change

- New: `issues/items/` with the four ids above, children of sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the end of the line **Blocked by**:
  - old: `sp-8051ea4e-ad98-44f3-8544-e1c09cdd8049`
  - new: `sp-8051ea4e-ad98-44f3-8544-e1c09cdd8049, sp-83e91358-c065-4491-b18f-ad3eeb56ccb3, sp-f8dbe102-1019-4e6f-b911-815286990e81, sp-bd29d3b4-2f76-4dd6-9bf9-092cd002a830, sp-204c9996-c237-40a4-9e9b-395049ed5881`

## Audit

Phase 5 of `define-behavior`: two independent auditors on `claude-opus-5-6`, one round, as the controller set it. Each finding was raised by one
of them and checked against the code before the edit.

- **Blocking**, sp-204c9996-c237-40a4-9e9b-395049ed5881: the projection of a queued change was to drop the item's `timeZone`. `updateFollowing` patches a series with its times and last day
  only, so the day would have stayed in the event's zone with times in the tenant's. Now the projection converts as the server does, and a criterion covers
  that edit.
- **Advisory**, sp-bd29d3b4-2f76-4dd6-9bf9-092cd002a830: no criterion named the operator's step of the handover. Added.

Both issues were approved again. No issue grew by more than 7 %.

## Corrections from the implementation

Two implementers asked for changes. Both issues were changed and approved again.

- **sp-83e91358-c065-4491-b18f-ad3eeb56ccb3.** This decision first left a later change of the series out, as a limit. That was wrong: the move of the series keeps the rows a stored day has, so
  the old copy became the value of the whole rest of the series, and a note that was deleted or a reminder that was turned off came back on every later day. Before the copy they stayed away.
  - Not copying when the series moves was rejected: a value cleared for one day would then be gone from the whole series.
  - The proposal reached open occurrences only. A test showed the same return through a day that was closed ahead and opened again (stored `done`, the values changed on the series' task,
    opened, the occurrence before it completed), so the hook reaches every later occurrence. With that rule the test passed for both.
  - The review of pull request #2418 found a race that the first rule of the locks left open. A rollover that closes another open occurrence never locked the series' current task. It could copy the old
    values, move the series and commit after a member's write on that task had begun and before the hook read where the series stands. The rollover now locks the current task before it creates an occurrence.
    It fails instead of waiting, because it holds the closed occurrence and the series row while a completion, a skip, an edit of the series or a trash holds the task and waits for them.
    A run that fails keeps what it has done, one occurrence per transaction, and the job runs up to three times with a growing pause. Only a task held at the moment of each run would end it as `failed`,
    and the next night would then do the rest. That is the bound an existing latest occurrence has today.
- **sp-204c9996-c237-40a4-9e9b-395049ed5881.** The end of a one-day event over midnight belongs to the conversion and is now in the Task. The day of an edit of the following occurrences stays a
  limit, although an ordinary edit can meet it: a weekly event at 18:00 in New York, moved in Prague from 00:00 to 23:00 of the same day, goes to the day before for the rest of the series, and this week's occurrence is gone.
  - It takes a repeating event of another zone that no member's calendar holds any more, since a series of an account calendar or one bound to it refuses the split. The wrong day is shown after the save,
    and a second edit sets it right.
  - Sending the `date` alone is no repair. The split shifts the rule by the days of `to`, so `to` has to be a day of the event's zone, which the app learns only by reading the series first. The calendar's own
    move of the following occurrences (`HttpCalendarRepository.rescheduleFollowing`, the same on `develop`) sends the shown day as `to` and has the defect without any change of the day.
    A repair belongs in one place for both, most likely the server's split.

## A merged copy keeps its details

Added on 2026-12-24. The controller withdrew the decision to document this and not repair it, because the owner puts quality before speed. New issue: sp-d3ec0718-51e7-466c-a391-c83222c0ff5d (24).

**The defect.** A member shared an event with its details and accepted the merge of another event of theirs. When that copy takes over as the source of truth it inherits the shared details of the ended binding. Tests at `3f3c73611`
showed for each of the three ways of a takeover: a moved day of the copy, or a change of its text at the provider, puts the member's own description and link into the space, and any
change of the event in the space writes the space's over them at the provider. The takeover itself writes nothing.

**No decision asks for it.** `sp-0b0d3493-4777-4609-95c4-58d68e62d518` (section 5) has a successor inherit `private_details` to keep private details out of the space, and sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 limited that to the same member. Neither spoke
of a merged copy. This narrows both: a merged copy inherits nothing.

| Question | Decision | Reason |
| --- | --- | --- |
| Does the schema remember it? | Yes: `space_event_bindings.merged`, in the baseline | No one transaction reads the UID of the copy, in the member's own tenant, and that of the Event, in the space, and the successor is chosen in either. A comparison of the two was rejected for that |
| The space's description and link at the takeover | They stay | The member shared them on purpose and other members may have edited them |
| What the member sees | The space's in the app, their own in their calendar | As with every private binding. No client changes, and no way to share the copy's details is added: the member writes into the space what they want to share |
| Pairs merged already | Nothing | The backend assumes the first version, so no such data is carried over |
| A copy with the Event's UID | As today, and the document names the limit | The same loss was measured there when the copy's text differs. But the UID says that it is the event the member shared, a text changed together with a move comes into the space on purpose (sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128), and a private successor would end the write of the shared description to a member who sees one calendar through two accounts and disconnects the first |

The planning issue is blocked by it too and is approved again.

**Audit.** One independent reader on `claude-opus-5-6` read the record against the code. No blocking finding, and no further way for the text of a merged copy into the space or for a write over it. Seven advisory corrections were made, among them: the
table of successors goes by the mark and not by the UID, since an event with the Event's UID can take the place of a merged one in its calendar; the lookup of the merge proposals' job pairs by UID too; and two more sentences of the document change.

**Corrections from the implementation.** The issue was changed and approved again. Two sentences of *Writing a bound Event through* change too: they call the description and the link the member's private note, and have the next
change send a dropped one, and neither holds once a merged copy is the source. `boundEventHandover.test.ts` stays as it is, because a member of its world has one calendar and cannot hold both copies; the tests of the three takeovers belong in
`boundObserverContent.test.ts`. A known limit is added: of two endings that overlap, the one that waited can count as the earlier, so a later copy with the Event's UID can take the shared source's value. A merged copy never does.

## Actor

`claude-delegated-by-david`, decided by `claude-opus-5-6` on 2026-12-24. The proofs are in
`issues/decisions/sp-67069851-d27d-47bf-bc7d-8823a0b392a8-program-review-proofs.md`.
