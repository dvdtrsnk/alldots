---
status: accepted
date: 2026-12-03
area: [backend]
supersedes: []
superseded-by: null
---

# Attendees of a synced Event are changed through its provider

## Context

[[2026-12-03-a-synced-event-attendance-is-read-from-its-provider-snapshot]] made the provider the only writer of a
synced meeting's attendance: the apps read it from `base_snapshot` and answer it through the provider. The apps now also
invite people and remove them, as the native iOS Calendar does, from the People database or by a free address. An Event
outside an account calendar already invites its linked people by iMIP: an `invitation` on the `people` edge and a
REQUEST or CANCEL e-mail from one of the tenant's mailboxes (`calendarSendEventInvitation`).

An iMIP REQUEST for an Event that an iCloud, Google or Microsoft calendar holds would be a second organizer message
next to the provider's own scheduling: the invitee gets two invitations of one `UID`, answers one of them, and the
provider never learns of the attendee, so the next sync pass shows a list without them.

## Decision

- **An Event in an account calendar is changed at the provider.**
  `POST /api/calendar/events/:id/attendance/invitees` (`{ add?, remove?, onlyOccurrence?, mailboxId? }`, at most 50
  addresses each) checks the change against the account's rights and queues `calendarAttendeesChange` (queue
  `calendar-attendees:<eventItemId>`, so one Event's changes run in the order they were queued; 5 attempts). The job
  calls the adapter's `changeAttendees` with no transaction open, the provider sends the invitations and
  cancellations, and the next sync pass brings the list back. Nothing is stored here; a change given up is only logged.
  The attendance ADR's single writer is extended, not replaced: the provider still writes the attendance, and this
  route only asks it to.
- **Rights follow the provider** (`attendeeRights`). The organizer (the snapshot's organizer is one of the account's
  addresses, or there is none) may invite and remove. A guest may invite only where the provider lets guests invite:
  Google unless the organizer turned `guestsCanInviteOthers` off, Microsoft by forwarding the meeting; never on CalDAV.
  A guest never removes, and nobody changes a read-only calendar. The job checks the rights again, since they can change
  between the route and the job.
- **Per provider.** CalDAV adds `ATTENDEE` lines (`RSVP=TRUE`, `NEEDS-ACTION`) to the master and every override, or
  only to the override of one occurrence (added as a copy of the master when missing), and writes the resource with
  `If-Match` for the server's implicit scheduling (RFC 6638) to send. Google patches the whole `attendees` list with
  `sendUpdates=all` and `If-Match`. Graph patches `attendees` with `If-Match` as the organizer and posts `forward` as
  a guest. One occurrence of a series is changed on the provider's instance at its original start.
- **An Event outside an account calendar keeps the iMIP path.** The same route invites the named People item at the
  address chosen (it must be one of the person's e-mails), from the only mailbox with an address or the one named, and
  withdraws an invitation by deleting its edge with a CANCEL; it answers 200 and has no occurrence of its own.
  `PUT /api/events/:id/people` with `sendInvites` and `POST /api/events/:id/people/:personId/invite` refuse an Event in
  an account calendar with 409 `syncedEvent`.

## Alternatives considered

- **iMIP from a mailbox for synced Events too.** Two organizer messages of one `UID`, and a provider that never lists the
  invitee.
- **Storing the requested attendees until the pass confirms them.** A second copy of the provider's list with its own
  reconcile; the apps show what they sent until a read returns it, as they do for answers.
- **Contacts on the device (iCloud phone-number invitations).** The backend sees only addresses; a phone number is
  resolved to a person in the apps, or the apps offer a message with a link instead.

## Consequences

- A change appears in the attendance after the job and the following pass; a refused or given-up change disappears from
  the apps on their next read, with only a log line here.
- Whether an organizer's CalDAV write sends invitations depends on the server's scheduling; iCloud's is to be confirmed
  with one real invitation before release.
- A free address cannot be invited to an Event outside an account calendar: it needs a People item first.
