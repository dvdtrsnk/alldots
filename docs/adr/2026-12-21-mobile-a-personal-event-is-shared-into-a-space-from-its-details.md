---
status: superseded
date: 2026-12-21
area: [mobile]
supersedes: []
superseded-by: 2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown
---

# A personal event is shared into a space from its details

## Context

The server moves an event of a member's internet account calendar, the whole series for an occurrence or an exception,
into a space (`POST /api/events/:id/attach-to-space` with `{ spaceId, projectId, privateDetails }`). It answers the
space and the id the event has there, and refuses with `404` for a non-member, `403 space_read_only` for a viewer,
`409 event_not_attachable` with a `details.reason` (`notAccountCalendar`, `readOnlyCalendar`, `invitation`,
`linkedContent`) and `400` for a project that is not one of the space's. The personal event is gone afterwards. The
Podrobnosti sheet of an event reads its project, people, files and company but not its calendar, and its shared
ViewModel works over one tenant's repositories.

## Decision

- **The offer is decided in the shared ViewModel.** The event's `calendar` relation is read with its `kind` and
  `readOnly`, and `WorkItem.onWritableAccountCalendar` says whether it is an account calendar that takes changes.
  `ItemDetailsState.canShare` is that, for an event of the personal tenant only, and `shareSpaces` lists the spaces
  where the person is an owner or an editor, read once the item loaded. The native sheet offers "Share to a space" when
  both say so and decides nothing else.
- **The call is a port of its own.** `EventSharingRepository.share` answers `EventShareOutcome`: `Shared` with the
  space and the space event's id, or `Refused` with an `EventShareRefusal` (`NOT_FOUND`, `SPACE_READ_ONLY`,
  `NOT_ACCOUNT_CALENDAR`, `READ_ONLY_CALENDAR`, `INVITATION`, `LINKED_CONTENT`, `PROJECT_NOT_IN_SPACE`). A `409` with a
  reason the app does not know, and every other failure, stay their `FailureKind`. `EventSharing` composes the port
  with the spaces list and, for the projects of the space being picked, the catalog of that space's own api
  (`HomeSDK.space(id).catalog`), so the projects are the space's and not the person's.
- **A refusal changes nothing.** The ViewModel keeps the event as it was and shows the reason in `shareRefusal`; a
  failure that is no refusal is the sheet's notice. Success announces the change to the open lists and emits
  `SharedToSpace(spaceId, eventId)`.
- **The app closes the sheet and opens the space's.** `ItemDetailsRouting.showSharedEvent` leaves the sheets of the tab
  and presents the event sheet of the space event, so the person lands on what they just shared.
- **Sharing asks first.** The Apple sheet picks the space, optionally one of its projects and whether the description
  and link stay private, and confirms that the event leaves the personal calendar in Alldots.

## Alternatives considered

- *Reading the calendar from the calendars list in the ViewModel.* It would need the calendar repository and the
  merge of tenants for one boolean the item's own relation already gives.
- *A ViewModel for the share sheet.* The sheet holds a pick and a request that belong to the one event the sheet
  edits; a second ViewModel would have to be given the event's id and its refusals.
- *Listing the projects of every space with the spaces.* One request per space for each event details that is opened.

## Consequences

- A new `409` reason is a new `EventShareRefusal`, a message in the Tasks catalog and a case of the Swift `switch`es.
- An occurrence stored without a `calendar` relation of its own is not offered.
