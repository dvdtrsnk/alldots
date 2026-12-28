# Who answers a meeting in a space, and what lifts the guest lock

Correction of `sp-c07c84f7-756b-4e6a-b253-592796a9a1de` ([shared-spaces-11 11/13]): sections 2 and 3 of the Task and two criteria. Asked and decided by the controller, checked by reading the implementation at `76f55855c`.

## Question

1. The record let only a member with an `attendee` binding answer. The implementation lets a member answer through their own copy also when the binding is a `mirror` or a former source that is an `observer`. Which holds?
2. The record said that the last guest gone changes the lock, and next to it that the lock ends with the sharing only. Does a `mirror` lift the lock `guestsInvited`?

## Options considered

- Answering by the role `attendee` only. Rejected: the owner who shared a meeting they are invited to has a `mirror`, and would lose the right to answer their own invitation.
- **Answering by the member's own copy.** Taken.
- A `mirror` lifts the guest lock when its copy shows no guest. Rejected: an invited member's copy can hide the other guests, and an imported file says what its owner wrote. The lock would fall, and every editor could change a meeting whose guests nobody tells.
- **Only the sync of a `sourceOfTruth` lifts it; a `mirror` changes the shown guests.** Taken.

## Decision and reason

The answer is the member's own, goes out of their own calendar and touches nobody else's. It gives no right to change the meeting or its guests. The implementation does both already (`getActiveAnsweringBinding`, `nextLock`), so nothing in it changes.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`, in their order there:

```diff
-- A meeting in which the source's account is only an attendee is `organizedByOthers`; else one of a read-only calendar is `readOnlyCalendar`; else one with a guest besides the account is `guestsInvited`. A sync that finds the first guest of an open Event, or that the last one is gone, changes the lock in the transaction that applies the change.
-- The lock outlives its source. It ends with the sharing only.
+- A meeting in which the source's account is only an attendee is `organizedByOthers`; else one of a read-only calendar is `readOnlyCalendar`; else one with a guest besides the account is `guestsInvited`. A sync of the source that finds the first guest of an open Event, or that the last one is gone, changes the lock in the transaction that applies the change.
+- The lock outlives its source. `organizedByOthers` ends with the sharing only, `readOnlyCalendar` also when it becomes `organizedByOthers`. `guestsInvited` ends when the sync of a `sourceOfTruth` finds that the last guest is gone.
+- **A `mirror` lifts no lock.** What its own copy shows changes the organizer and the attendees that members read, and can add a lock. That it shows no guest proves nothing: an invited member's copy can hide the other guests, and an imported one says what its owner wrote.
-- Whoever has only an `attendee` binding answers the meeting and changes nothing else: `GET` and `POST .../attendance` of `eventAttendanceRouteHandlers.ts` work in a space for a member through their own bound state. Every other member reads organizer and attendees from the facts, with `canRespond`, `canInvite` and `canRemove` false. Until sp-e06bf69e-f26f-49a1-90ff-653f7950f467 nobody changes the guests of a bound Event through the space: `POST .../attendance/invitees` is refused for every member (`403 calendar_event_locked` with the reason where the table refuses the reader, else `409 conflict`), and `canInvite` and `canRemove` are false for every member.
+- **Answering.** A member whose own calendar holds a copy in which they are an attendee may answer the meeting, and that right changes nothing else: `GET` and `POST .../attendance` of `eventAttendanceRouteHandlers.ts` work in a space for them through that copy. The answer is their own and goes out of their own calendar.
+  - The role of their binding does not decide: it is an `attendee`, a `mirror`, or the `observer` a former source of an `organizedByOthers` Event became. What decides is the copy: one of the account's addresses is among its attendees, somebody else organizes it and its calendar can be written. A member whose binding is the `sourceOfTruth` answers in their own calendar, not in the space.
+  - Every other member has `canRespond`, `canInvite` and `canRemove` false. Without a copy that names them they read organizer and attendees from the facts.
+  - Nobody invites or removes a guest through such a copy.
+- **Guests.** Until sp-e06bf69e-f26f-49a1-90ff-653f7950f467 nobody changes the guests of a bound Event through the space: `POST .../attendance/invitees` is refused for every member (`403 calendar_event_locked` with the reason where the table refuses the reader, else `409 conflict`), and `canInvite` and `canRemove` are false for every member.
+- **Who answers.** A member whose own calendar, one that can be written, holds a copy of a meeting somebody else organizes in which they are an attendee has `canRespond` true, also when their binding is a `mirror`, or the `observer` they became when the organizer's own copy took over; the answer reaches the provider through their account only. Every other member has `canRespond`, `canInvite` and `canRemove` false, among them one whose copy does not name them, one with a copy in a read-only calendar and the member of the `sourceOfTruth`. `canInvite` and `canRemove` are false for the answering member too.
+- **The guest lock.** The sync of a `sourceOfTruth` that finds the last guest gone lifts `guestsInvited` in the transaction that applies the change. The sync of a `mirror` whose copy shows no guest leaves the lock.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
