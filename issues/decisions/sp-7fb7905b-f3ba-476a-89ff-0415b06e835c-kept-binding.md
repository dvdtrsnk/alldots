# The binding that a new copy keeps

Correction of `sp-7fb7905b-f3ba-476a-89ff-0415b06e835c` ([shared-spaces-10 33/33]): Tasks 1 to 3, `## Touches`, the scope and the acceptance criteria. Asked by the
implementing thread when the code was done.

U is the UID of the space Event, V that of the copy a member merged into it, which is the Event's source of truth.

## Question

1. Is the source found by the mark `merged`, or by its UID?
2. A copy with the UID V appears in a calendar whose copy with the UID U the same pass deletes. Which binding does it get? What becomes of its private description and link when that binding is not `merged`?
3. Does Task 3 name every sentence of the architecture that the change makes untrue?
4. Which Events does the limit of a member who is the source of several Events cover?
5. Which functions do the Touches lack?

## Options considered

1. The source:
   - *By the mark.* Rejected. A new copy that keeps a binding by point 2 is the source without the mark. The member's next move of it would cancel the Event for the whole space, which is what this issue repairs.
   - *By the UID of its copy, which is not the Event's.* Chosen.
2. The binding:
   - *A second one in the same calendar.* Impossible: an Event has at most one active binding per member and calendar.
   - *Leave the new event a personal Event.* Rejected: the deletion of the source's copy then cancels the Event.
   - *Take over the state of the deleted copy too, as an event with the same UID does.* Rejected: every difference between the two events would count as a change the member made.
   - *End the binding and make a new one, `merged`.* Tried, and it works in the tests. Rejected: when a handover has made the binding the source meanwhile, ending it here leaves the Event without a source, as this step makes no handover. It buys nothing, since the details are
     private on the kept binding too.
   - *Keep the binding as it is, its role included*, as asked. Rejected for the role, see the reason.
   - *Keep the binding, with the role a new one would have.* Chosen.
3. *Leave the two places to the reader.* Rejected: the sentence on the waiting intents and the one on several Events become untrue. *Name them.* Chosen.
4. *Keep "through copies with one UID".* Rejected: the copies of the two Events can also have different UIDs, when the UID of one is the other Event's own. *Name the UID of the moved copy.* Chosen.
5. *Leave them out.* Rejected: Touches bound the change. *Add them.* Chosen.

## Decision

Points 1, 3, 4 and 5 are adopted as asked. Point 2 is adopted with one change: the kept binding gets the role of the new event. The reason why its details stay private is written into Task 2. Three criteria are added. The sentence on the preference among several
Events says which of two sources comes first.

## Reason

Read in the code of the implementing branch at `d9a26d71a` and `763a147b8`, and tried there in throwaway tests that are not committed.

**The role.** A member is the source of the Event through V in one calendar. In another they have an invitation of someone else with the UID U, whose binding is `attendee`. They delete the invitation and move their own copy into its place. With the binding kept as
it is, the pass finds the member's binding, but an `attendee` binding never becomes the source, so the deletion of the old copy cancels the Event for every member and ends all bindings. The test showed this in one pass and in two. With the role taken from the new
event the Event stood and the time changed with the move arrived, in both orders, and the other tests of `boundEventMergedMove.test.ts` and `boundEventPairing.test.ts` passed. The role is part of what a new binding is made with, so the kept one then agrees with the
binding the same event would get in an empty calendar. In the other direction a new event that is an invitation gets `attendee`, as it would there. A binding that a handover made the source meanwhile stays the source.

An event that takes over from a deleted one with the same UID (`replaceMaster`) is not changed: the two are one event of one organizer, so the role is the same.

**The description and the link.** Issue `sp-d3ec0718-51e7-466c-a391-c83222c0ff5d` promises that those of a merged copy never enter the space. They do not on a kept binding either:

- `private_details` is false only where the member who attaches the Event chose so, and that writes a `sourceOfTruth` binding alone (`calendarBinding.ts`). Both places that pair a copy insert true. No statement turns a source into an `observer` or an `attendee`. So a binding
  that is not the source always has true, and the deleted copy is not the source, which is the copy with the UID V.
- When the source moves, `moveSourceToOwnCopy` gives the successor the value of the ended source, or true when it is `merged`. The ended source is a merged copy, or a kept binding that got its value in this way. Both are true.
- The known limit of that issue, two endings that overlap, needs an ending of the source that began before the merged copy became the source and still waits after a later pass has paired the new copy. It would wait only for the rows that the takeover holds, so it
  comes first.

The implementing thread wrote the test that a criterion now asks for: "keeps its description and link out of the space in the place of a copy that was not merged, though the member shared the Event with its details" (`boundEventMergedMove.test.ts`). A throwaway test
agreed: neither the first texts nor the later ones reached the space, and a push of the space's place, description and link left the provider's texts as they were.

One case stays as it is: a provider that changes the UID of the shared copy in place. That copy is the one the member chose to share, and a new copy that keeps a binding and takes over from it keeps that choice. It is no merged copy.

**The preference.** The code puts an Event that has the UID itself, and that the member is the source of, before one whose source's copy has it. "A merged source counts as one" left the order between the two open.

No other open record names these functions but `sp-47e8b1cf-e899-4fe2-92c8-e6d79e080a23`, which blocks this one, and nothing in it speaks of the binding in this case.

## Exact changes

### sp-7fb7905b-f3ba-476a-89ff-0415b06e835c

Old:

```text
1. **The new copy of a merged source is paired.** When a pass reads a new series master or single event whose UID is the stored one of a copy (`base_snapshot.icalUid` of its state) that belongs to the same member and is the `merged`
   `sourceOfTruth` of a live, not `cancelled` space Event, the new remote event is paired with that Event as a copy with the Event's UID is today: its exceptions with it, in the same pass as the deletion or in an earlier one, in every calendar in which such a
   copy would be. The new binding is `merged` and its `private_details` are true. The deletion then finds it, and the source moves.
```

New:

```text
1. **The new copy of a merged source is paired.** When a pass reads a new series master or single event whose UID is the stored one of a copy (`base_snapshot.icalUid` of its state) that belongs to the same member and is the
   `sourceOfTruth` of a live, not `cancelled` space Event that has another UID, the new remote event is paired with that Event as a copy with the Event's UID is today: its exceptions with it, in the same pass as the deletion or in an earlier one, in every
   calendar in which such a copy would be. A new binding is `merged` and its `private_details` are true. When the new event appears in a calendar whose copy of the Event, one with another UID than the new event's, the same pass deletes, it keeps that copy's
   binding, `merged` or not, with the role a new binding would have, and is paired beside the source in every other way, so what the member changed with the move comes along. The deletion of the source's copy then finds the binding, and the source moves.
```

Old:

```text
   - The preference among several Events with the UID stays: the Event the member is the source of comes first, and a merged source counts as one.
```

New:

```text
   - The role of a kept binding is `attendee` when the new event is an invitation of someone else, and `observer` otherwise, whatever it was for the deleted copy; a binding that became the `sourceOfTruth` meanwhile stays it. Else the
     deletion of an invitation would leave an `attendee` binding, which never becomes the source, and the move would cancel the Event.
   - The preference among several Events with the UID stays: an Event the member is the source of comes first. Among those, one that has the UID itself comes before one whose source's copy has it.
```

Added:

```text
   On a kept binding too: only a `sourceOfTruth` binding can share its details, so that of the deleted copy has `private_details` true, and it keeps them when it takes over from the source, whose details are private.
```

Old:

```text
   `calendarBindingStore.ts`: also a binding made for the new copy of a merged source.
```

New:

```text
   `calendarBindingStore.ts`: also a binding made for the new copy of a merged source. Further, in *Pairing at the sync* the binding that the new copy keeps, and its role; in *Writing a bound Event through* the sentence that only a move to a copy with the
   Event's UID records the waiting intents under the new binding, which holds for a copy with the UID of the deleted one too; and in *A move between the source member's own calendars* the limit of a member who is the source of several Events.
```

Old:

```text
- `backend/packages/data/src/calendar/sync/`: `boundEventPass.ts` (`pairRemoteEvents`, `pairOne`), `boundEventPairing.ts` (`findSpaceEventsByUid`, `SpaceEventMatch`), `boundEventMove.ts` (`carryOverMove`), and
  `calendarSyncStore.ts` or `../calendarBindingStore.ts` for the lookup over all of the member's calendars
```

New:

```text
- `backend/packages/data/src/calendar/sync/`: `boundEventPass.ts` (`pairRemoteEvents`, `pairOne`), `boundEventPairing.ts` (`findSpaceEventsByUid` and the readers it calls, `SpaceEventMatch`, and
  the comment of `takesPlaceOf`), `boundEventMove.ts` (`carryOverMove`), `calendarSyncStore.ts` or `../calendarBindingStore.ts` for the lookup over all of the member's calendars, and `../calendarBindingStore.ts` for the role of a kept binding
```

Old:

```text
- A member who is the source of several Events through copies with one UID, in one space or several. The new copy goes to one of them, and moving the copy of another still cancels that one, as the architecture says for several spaces.
```

New:

```text
- A member who is the source of several Events when the UID of a copy they move stands for more than one of them, as the Event's own or as that of the source's copy, in one space or several. The new copy goes to one of them, and moving the copy of another still cancels that one, as the architecture says for several spaces.
```

Added:

```text
- The new copy appears in a calendar whose copy with the UID U the same pass deletes, for a single Event and for a series: the Event stands, and its source is the new copy on the binding of the deleted one, not `merged`, with private details. What the
  member changed with the move is in the space and nothing else is, and the new copy can be moved again. Fails today.
- The same after the member shared the Event with its details: neither the description and link the new copy has nor a later change of them is in the space, and a push of another change leaves them as they are at the provider. Fails today.
- The same when the deleted copy is an invitation of someone else, so that its binding is `attendee`, in one pass and in two passes with the new copy first: the Event stands and its source is the new copy. Fails today.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-24
