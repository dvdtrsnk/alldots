---
status: accepted
date: 2026-11-29
area: [mobile]
supersedes: []
superseded-by: null
---

# An event's sheet has its own stack, which covers its tab's stack while it shows

## Context

An event had two places in the Apple app: its Podrobnosti sheet, which sets the event, and its page
(`MeetingScreen`), pushed onto a tab's stack, with its notes, recordings and transcripts. The page reached the
sheet through an Edit button and the sheet reached the page through a row that closed the sheet and pushed the
page. The owner asked for one sheet with a switch between the two at its top, opening on the Podrobnosti from
the Calendar and on the page from the Journal and the collections.

The page opens further screens (a transcript, the event's notes) and presents the Podrobnosti of a task, all
through `AppRecordingsRouter`, which pushes and presents on the stack of the tab it was made for
([[2026-10-24-app-owned-mobile-navigation-through-feature-routers]]). Inside a sheet those routes would land on
the tab's stack under the sheet, out of sight, and a second sheet presented over the tab's stack would replace
the event's sheet.

Rejected:

- Pushing what the page opens onto the tab under the sheet after closing the sheet. The person leaves the event
  for every transcript or note.
- Routers of their own for the sheet. Every screen the page reaches (the transcript, the notes and what they open
  in turn) would need a second router and a second set of `AppDestination` views that know they are in a sheet.

## Decision

- **One sheet.** `AppDestination.details` of an event is `EventSheet`, with a segmented switch in the bar
  between `EventSheetPage.details` (`ItemDetailsScreen`) and `.page` (`MeetingScreen`). `ItemDetailsTarget`
  names the page it opens on (`opening`); it is not part of the target's identity. `MeetingScreen` is no longer
  pushed (`AppDestination.meeting` is gone): every route to an event's page presents the sheet on its page.
- **The page's stack covers the tab.** The page sits in a NavigatorUI `ManagedNavigationStack` of its own. While
  the sheet shows it, `NavigationContext.cover(_:with:)` makes that stack the stack of the sheet's tab, so every
  existing router that pushes or presents on the tab does so inside the sheet. `uncover(_:from:)` gives the tab
  back the stack under it when the sheet goes; a sheet over that sheet covers in turn and gives back the sheet's
  stack, not the tab's. `dismissAllPresented()` also dismisses what the covered stacks present.
- **Scope.** Only the event's sheet covers its tab. Another sheet that needs to open screens inside itself uses
  the same pair of calls rather than a router of its own.

## Consequences

- The routers, `AppDestination` and the views `AppScene` provides stay as they are; what the page opens inside
  the sheet is the same view as on a tab.
- `NavigationContext.stack(for:)` names the stack that is in front for a tab, which is a sheet's while it covers
  the tab. `RecordingsNavigationTests` pin the cover, the nested cover and the dismissal.
- Android has no event sheet yet; when it gets one it decides its own presentation.
