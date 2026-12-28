# The guests of a connected event get an issue of their own

Correction of `sp-c07c84f7-756b-4e6a-b253-592796a9a1de` ([shared-spaces-11 11/13]), section 3, *Out of scope* and the acceptance criteria. Asked by the implementing thread, decided by the controller.

## Question

Section 3 lets the member of the `sourceOfTruth` invite and remove guests "at the provider, as in a personal calendar". Does a member do that from the project, and does this issue build it?

## Decision and reason

A member does it from the project, but sp-e06bf69e-f26f-49a1-90ff-653f7950f467 builds it. The personal job `calendarAttendeesChange` plans from the state of a personal event, which a bound Event does not have. A bound change needs a job that crosses from the space into the member's personal tenant, a handover of the source before it, and a return and a handover that wait for it. Until then the route refuses and `canInvite` and `canRemove` are false, so that nobody is offered what would not be sent.

sp-e06bf69e-f26f-49a1-90ff-653f7950f467 is blocked by this issue and by sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c, which changes the same route. It is added at the front of `Blocked by` of sp-5ba81059-535d-4c56-b30e-f5b11f5880d3 and sp-74f39d4c-d2c0-45d2-b09e-6233d35aacfd; nothing else in those two changes. The clients follow the two flags and need no change.

## Spec change

The exact old (`-`) and new (`+`) lines of `issues/items/sp-c07c84f7-756b-4e6a-b253-592796a9a1de.md`, in their order there:

```diff
-| name, date, times, zone, place, description, link, repetition and its end, `calendar`, trash, restore, guests | a member with their own active binding of the Event that is `sourceOfTruth`, or `observer` with `writable` and the Event's UID, and for `organizedByOthers` only when the calendar the copy lies in is the organizer's own (else anybody who imports the invitation as a file would decide about the meeting); else `403 calendar_event_locked` with `details.reason` the lock |
+| name, date, times, zone, place, description, link, repetition and its end, `calendar`, trash, restore | a member with their own active binding of the Event that is `sourceOfTruth`, or `observer` with `writable` and the Event's UID, and for `organizedByOthers` only when the calendar the copy lies in is the organizer's own (else anybody who imports the invitation as a file would decide about the meeting); else `403 calendar_event_locked` with `details.reason` the lock |
-- Whoever has only an `attendee` binding answers the meeting and changes nothing else: `GET` and `POST .../attendance` of `eventAttendanceRouteHandlers.ts` work in a space for a member through their own bound state. Every other member reads organizer and attendees from the facts, with `canRespond`, `canInvite` and `canRemove` false. Guests are invited and removed only by the member of the `sourceOfTruth`, at the provider, as in a personal calendar.
+- Whoever has only an `attendee` binding answers the meeting and changes nothing else: `GET` and `POST .../attendance` of `eventAttendanceRouteHandlers.ts` work in a space for a member through their own bound state. Every other member reads organizer and attendees from the facts, with `canRespond`, `canInvite` and `canRemove` false. Until sp-e06bf69e-f26f-49a1-90ff-653f7950f467 nobody changes the guests of a bound Event through the space: `POST .../attendance/invitees` is refused for every member (`403 calendar_event_locked` with the reason where the table refuses the reader, else `409 conflict`), and `canInvite` and `canRemove` are false for every member.
-- Guests invited by mail from Alldots, and meetings that came as a mail (sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c). Screens (epic 12). The route `attach-to-space`, whose refusals stay.
+- Guests invited by mail from Alldots, and meetings that came as a mail (sp-19132209-9180-4f4c-8cf1-d49fd8c6e73c). Screens (epic 12). The route `attach-to-space`, whose refusals stay. Changing the guests of a bound Event through the space (sp-e06bf69e-f26f-49a1-90ff-653f7950f467).
-- An invited editor adds a recording, a transcript, a file, a task, a person and text on the page of each of these Events; changing its name, date, times, zone, place, description, link, repetition or guests, trashing or restoring it, or moving it to another calendar is `403 calendar_event_locked` with the reason for everybody whose own binding section 3 does not allow it: for the owner of the project as well at a foreign meeting and an event of a read-only calendar. Their own meeting with guests the owner changes as before, and an editor without such a binding is refused there.
+- An invited editor adds a recording, a transcript, a file, a task, a person and text on the page of each of these Events; changing its name, date, times, zone, place, description, link or repetition, trashing or restoring it, or moving it to another calendar is `403 calendar_event_locked` with the reason for everybody whose own binding section 3 does not allow it: for the owner of the project as well at a foreign meeting and an event of a read-only calendar. Their own meeting with guests the owner changes as before, and an editor without such a binding is refused there. Inviting or removing a guest is refused for every member, `409 conflict` for one who may change the rest, and queues nothing; `canInvite` and `canRemove` are false for every member.
```

## Actor and model

- Actor: `claude-delegated-by-david`
- Model: `claude-opus-5-6`
- Date: 2026-12-26
