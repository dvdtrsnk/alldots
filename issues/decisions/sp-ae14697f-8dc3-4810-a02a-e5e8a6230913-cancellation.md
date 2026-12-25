# Decision: sp-ae14697f-8dc3-4810-a02a-e5e8a6230913 (what counts as a cancellation)

## Question

The exit check of the last epic of the shared spaces program named several losses as known limits. Its review refused that: exit criterion 3 asks that no reachable loss stays open. Which of them are losses, and when does the deletion of one member's copy cancel an Event for everybody?

## Decided by the controller of the program (2026-12-25)

- The criterion stays as it is. A loss of somebody's data that a person can reach and that does not repair itself is no limit. A limit may stay when nothing is lost for good, when the person is told, when a provider gives no information that could tell the cases apart, or when an older decision record decided it by name.
  The earlier sentence that races of moments are only named is withdrawn for such a loss.
- Each case is shown by a test on `ee367feeb` or refuted, and the shown ones are repaired by cause, in at most four issues of the calendar that build on each other and one of the clients. This one comes first, since its cases take an Event from every member.
- **F1, "this and following" at the provider:** not repaired in full. A series that ends at the provider is a real change of the source, and to bind the new series is a feature. The source's member is told, by an existing kind of notification; the binding is a named follow-up. The existing merge proposal cannot offer the new series without new
  rules: it compares a personal Event with a live space Event of the same time, and the space's series ends before the new one starts. The member can share the new series, which the notification links to.
- **F5, the pins of a project that is set done or archived:** no loss. `develop` removes the pin on purpose and refuses a new one ("A finished or archived project cannot be pinned", `unpinTerminalProject` in `projects/projectWriteTransform.ts`); in a space the same holds for every member's pin.
- Where a reading can be a cancellation for everybody or a move, waiting one sync is preferred to cancelling at once. A true cancellation must still arrive.

## What was shown

| Case | Result on `ee367feeb` |
| --- | --- |
| A3-D1, the new address of a moved copy is listed and cannot be read in that pass | cancelled in 12 of 12 forms, also on a server **with** a sync token. The sentence in `sp-67069851-d27d-47bf-bc7d-8823a0b392a8-merged-source-moved.md` that it needs one without is wrong and gets a note |
| F2, a move to another account, the deletion read first | cancelled; the control with the other order stands |
| F3, the deletion is taken back at the provider, with the same or a new id | stays cancelled; the event is personal |
| W2 (RACE-1 of sp-1ca41df3), a series trashed and restored during a fetch | cancelled, by a full fetch and by any pass that lists the series: the stale answer binds the deleted copy as the source again |
| M1 (LATE-1), M2 (CLAIM-2), M4: the new copy was listed before, takes the place of another copy, or its calendar has the member's invitation | cancelled; each control stands |
| W3, the new copy is in a read-only calendar | cancelled |
| RACE-2, two accounts' passes at once | the change made with the move is lost |

The tests are in `sp-ae14697f-8dc3-4810-a02a-e5e8a6230913-proofs.md`.

## Decision

- **Hold the deletion** until every account of the member was read. F2, A3-D1 and the unread half of the others follow from this one rule, and the machinery that moves a source to another copy does the rest, only later.
- **Then another writable copy of the member speaks against a cancellation** (M1, M4, and TWO-1 of sp-7fb7905b, where it stands for another Event): the source ends as when a calendar goes away. This ends "a copy that is not the source gets no second one" as a reason to cancel (LATE-1 of sp-7fb7905b).
- **Take a cancellation back** when the copy that caused it returns (F3). It is also the net under the first rule: an account that failed, or a provider that lists a moved event late, no longer cancels for good.
- **The pass alone decides.** Today a push may take the deletion too, by a confirmed mark. Two places would need the same conditions, and pushes and passes would wake each other.
- **RACE-2 and W2 are reads that are older than a write made here,** M2 and TWO-1 an order in which a pass looks; each is repaired at its place. This replaces the limit RACE-1 of sp-1ca41df3 and CLAIM-2 of sp-7fb7905b.
- **W3 stays,** with a reason it did not have before: a read-only copy or an invitation does not say that the member moved the event, and the space's own feed is such a copy.

## Options considered

- *Cancel at once and only take it back later.* One rule less, but every move that is read in the wrong order would show the Event as cancelled to all, tell members that their waiting changes are lost, end the bindings of all and leave copies merged under another UID apart.
- *Only hold.* A deletion that the member takes back an hour later would stay final.
- *Hold for as long as any copy is left, a read-only one and an invitation included.* This was the first draft. Its reader, who had not found the cases, refuted it by reading and by a test: two held copies of one UID keep each other alive; the space's own feed keeps the Event alive for good; and an Event held for good has a source nobody can write to, so with the
  switch off nobody but the member who believes it deleted could change or trash it.
- *End the source at once when the deletion is read, and cancel later if nothing comes.* Rejected: another member's copy would take over, and the cancellation would never arrive.
- *One condition per case* (retry for A3-D1, a look into the personal Events for M1, an order of the lookup for F2). Rejected: earlier rounds repaired single states here, and each time the next reader found the neighbour.
- *Ask the provider for the UID in every calendar instead of waiting.* Not every provider can search by UID, and a request per calendar and deletion costs more than a pass that runs anyway.
- *Bind the returning copy as the source in the transaction that clears `cancelled`, or after it.* Rejected: a trash or another takeover in between would leave an active source on a dead Event or fail the pass. Paired as a follower, it is made the source by the takeover every pass makes.
- *Clear `cancelled` on every day the returned copy has.* Rejected: a day an observer's calendar had taken off before, or one outside the window, would live again. The cancellation records which items it marked.

## The reading of the record

An agent that had not found the cases read the record against the code twice before it was approved. The first draft had 17 defects, most of them by the hold without an end; the second had six gaps, all in the text now, and it would approve the record with them.

## The limits that stay

They are listed in the issue with their reasons.

## Spec change

- New: `issues/items/sp-ae14697f-8dc3-4810-a02a-e5e8a6230913.md`, a child of sp-dc56e57f-ac91-4f54-be09-215b7b2a0ff8.
- `issues/items/sp-67069851-d27d-47bf-bc7d-8823a0b392a8.md`, the end of the line **Blocked by**:
  - old: `sp-15a28746-493c-4d6d-87fc-88379eeab74f`
  - new: `sp-15a28746-493c-4d6d-87fc-88379eeab74f, sp-ae14697f-8dc3-4810-a02a-e5e8a6230913`

Actor: `claude-delegated-by-david`, model `claude-opus-5-6`, 2026-12-25; the section "Decided by the controller" by the controller of the program under the Autonomy section of `issues/README.md`.
