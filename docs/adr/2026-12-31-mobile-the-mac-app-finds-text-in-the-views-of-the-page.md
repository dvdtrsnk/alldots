---
status: accepted
date: 2026-12-31
area: [mobile]
supersedes: []
superseded-by: null
---

# The Mac app finds text in the views of the page

## Context

The Mac app searches the page in front for text (⌘F). Its pages are SwiftUI views and AppKit views of many areas, and
none of them hands out the text it shows.

## Decision

The search reads what the page has on screen: it walks the AppKit view tree for text views and fields, and the app's
own accessibility tree for what SwiftUI draws. SwiftUI builds that tree only once `AXEnhancedUserInterface` is set, which
AppKit offers no API for, so the messages are sent by their names. `MacAccessibilityDemand` is the only writer of the
attribute and counts its users. Matches are marked in an overlay over the window.

The alternative, each page handing its searchable text and the places of it to the search, was rejected: every page of
every area would repeat what it already draws, and a page that forgot would be silently unsearchable.

## Consequences

- A new page is searchable without code of its own, as far as it tells its text to accessibility.
- Text in web views is not found, nor what a lazy list has not laid out; the search scrolls on to lay out more.
- Password fields are never read.
- The search depends on an attribute Apple does not document; if it stops working, SwiftUI text is not found while
  AppKit text still is.
