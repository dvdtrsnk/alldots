---
schemaVersion: 1
id: "sp-85f70ad8-cc19-4e9d-b41d-ac5dc4f010db"
title: "[event-attendance 02/02] Show attendance and answer from the Apple event sheet"
kind: "implementation"
state: "open"
stateReason: null
labels: ["spec:proposed"]
parent: null
assignees: []
milestone: null
createdAt: "2026-12-03T08:51:22.020Z"
updatedAt: "2026-12-03T08:51:22.020Z"
closedAt: null
source: null
approval: null
resolution: null
---
**Blocked by:** sp-e96b1e6f-0439-49d5-a5c2-1e8b9d175eb7

## Context

The native iOS Calendar shows, for a meeting someone else organizes, an "Invited (N)" section with the organizer and each attendee's answer, and a bottom bar Accept / Maybe / Decline that, for a recurring meeting, asks whether the answer is for this event only or all events. The Alldots event sheet shows only a comma-joined list of the people linked by hand ("Attendees"). The blocking issue delivers `GET /api/calendar/events/:id/attendance` and `POST /api/calendar/events/:id/attendance/respond` (see its handover). Per the Apple-first ADR, Android follows in its own change; web has no calendar.

## Task

1. Shared data and domain (`mobile/shared`): an `EventAttendance` domain type (organizer, attendees with name, address, a typed status `ACCEPTED | TENTATIVE | DECLINED | NEEDS_ACTION | UNKNOWN` and `isSelf`, `canRespond`, `recurring`) and a repository reading the attendance route and sending the respond route (`onlyOccurrence`), the respond call going through the offline write queue like the invitation answer.
2. `ItemDetailsViewModel` for an Event loads the attendance with the item and on reload; its state carries it plus the answer being sent; a new action answers with the reply and whether it is for this occurrence only. The answer shows at once and stays shown until a reload returns it or the screen is left; a failed send shows the existing failure.
3. Apple `ItemDetailsScreen` for an Event with attendees: an "Invited (N)" section above the people row (renamed "People"), with the organizer row (name, "Organizer") and each attendee with a status symbol (accepted, declined, maybe, no answer), and a page listing all of them when there are more than four; when `canRespond`, a bottom bar Accept / Maybe / Decline marking the current answer; for a `recurring` Event a confirmation asking "This event only" or "All events". Copy in English and Czech String Catalogs; accessibility identifiers for the section, the bar and its buttons.
4. CoreKit bridge mapping and tests on every layer the ViewModel and screen changes touch.

## Touches

- `mobile/shared/domain`, `mobile/shared/data` (attendance repository, DTOs, offline route), `mobile/shared/presentation` (`ItemDetails*`), `mobile/shared/umbrella` wiring
- `mobile/apple/Modules/Core/CoreKit` (models, shared mapping, tests)
- `mobile/apple/Modules/Features/Tasks` (`ItemDetailsScreen*`, String Catalog, identifiers, tests)
- `mobile/scripts/architecture-policy.json` if the Apple-first exemptions need the new copy

## Scope

### In scope

- Showing a synced Event's attendance and answering it from the event sheet on iOS and macOS.

### Out of scope

- Android, web.
- "Send e-mail to all", "Send message to all", "Propose new time".
- Changes to the Invitations sheet.

## Acceptance criteria

- An Event with attendance shows "Invited (N)" with N the attendee count, the organizer row and a status symbol per attendee; an Event without attendees shows no section.
- With `canRespond`, the bar shows and marks the current answer; tapping an answer on a single Event sends it for the series; on a recurring Event it asks first and sends `onlyOccurrence` per the choice.
- The chosen answer is shown at once and survives a reload that still returns the old one; a reload with the new answer keeps it.
- The shared tests cover the mapping of every status and the ViewModel's load, answer, failure and reload paths; CoreKit tests cover the bridge mapping; the feature tests cover the section and the bar.
