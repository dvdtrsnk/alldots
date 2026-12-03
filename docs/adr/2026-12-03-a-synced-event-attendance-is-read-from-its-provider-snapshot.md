---
status: accepted
date: 2026-12-03
area: [backend]
supersedes: []
superseded-by: null
---

# A synced Event's attendance is read from its provider snapshot

## Context

A meeting in a synced account calendar (iCloud and other CalDAV servers, Google, Microsoft Graph) has an organizer and
attendees, each with an answer. The calendar sync already keeps them in `event_remote_state.base_snapshot`, the
provider's version of the Event as last applied, so it can tell the account's own answer apart and create an Invitations
row while that answer is NEEDS-ACTION. The apps now show who is invited and how each attendee answered, and let the
account answer the whole meeting or, for a series, one occurrence, as the native iOS Calendar does.

Two models already hold people of an Event: the user-owned `people` participant edges (Events `people` ↔ People), whose
`invitation` metadata tracks the invitations the account sends as organizer, and the Invitations rows, one per meeting the
account is invited to. Neither holds the other attendees of a meeting someone else organizes.

## Decision

- **Read, not stored.** `GET /api/calendar/events/:id/attendance` reads a synced Event's organizer and attendees from its
  `base_snapshot` at request time. They are not written as `people` edges or People items, and the response names each
  attendee by the provider's name and address, with `isSelf` for the account's own addresses. The provider is the only
  writer of a meeting's attendance; the next sync pass brings its changes.
- **One invitation per meeting, created on an answer.** Answering
  (`POST /api/calendar/events/:id/attendance/respond`) finds or creates the meeting's Invitations row with the sync's
  own lookup (the row linked to the series or single Event, else one of the same `UID`, under the `UID` advisory lock)
  and then answers it as `POST /api/calendar/invitations/:id/respond` does. A meeting answered elsewhere therefore gets
  its row when the account answers it again here, holding the earlier answer, without a notification.
- **An occurrence's answer goes to the provider only.** An answer to one occurrence of a series is queued as the
  meeting's `calendarInvitationRespond` job with the occurrence's `recurrenceId` (its original start in the series' zone)
  and the job key `calendar-invitation-respond:<invitation>:<recurrenceId>`. It does not change the invitation's
  `status`, which stays the answer to the series. The provider holds the occurrence's answer (CalDAV in the override
  `VEVENT` of that `RECURRENCE-ID`, Google and Graph on the series' instance), and the next sync pass brings it back as
  the override's snapshot. A failed occurrence answer is logged and withdraws nothing.

## Alternatives considered

- **Attendees as `people` edges.** Every attendee would need a People item, the edge hook allows an organizer edge only
  for the account's own person, and two writers (the sync and the user) would own the same edges. The user's people
  stay the user's.
- **An attendee table filled by the sync.** It would copy what `base_snapshot` already holds, with a second place to
  keep current on every pass.
- **Storing an occurrence's answer locally.** It needs a new table or a per-occurrence Invitations row while the
  provider already keeps the answer per occurrence; the apps show the answer they sent until a read returns it.

## Consequences

- A meeting's attendance is as fresh as the account's last sync pass, and an Event outside an account calendar has none.
- Between an answer and the next pass, the attendance still shows the provider's previous answer; the apps show the
  answer they sent until a read returns it.
- An answer the invitation already holds is sent again when the provider shows another one (the account answered
  elsewhere since), so the provider ends with the answer given here.
- A CalDAV participant's address is the `mailto:` value, else the `EMAIL` parameter, which iCloud sends with a principal
  path as the value. A snapshot stored before that rule keeps no address for such a participant until its resource is
  fetched again.
