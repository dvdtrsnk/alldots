---
status: accepted
date: 2026-12-21
area: [mobile]
supersedes: []
superseded-by: null
---

# Pushed screens list their trailing bar items through the design system

## Context

A screen the app pushes on a tab's NavigatorUI stack puts its action buttons and menus in the navigation bar. With
SwiftUI's `.toolbar` those items are handed to the pushed controller's `UINavigationItem` only after SwiftUI has laid
the screen out, so on a loaded or busy main thread the bar of the incoming screen is empty while the push slides and
its icons appear after it ended: on Tasks, in the measured simulator runs, the icons were complete at the end of the
slide in one run of three and 400 ms after it in the others, and on a project's detail 220 ms after. Mail's bar was
the exception. The system Calendar and Journal fill their bars from the first frame, because they hand UIKit the items
before the push.

NavigatorUI is SwiftUI over `NavigationStack(path:)` in 1.4.6 and in 2.1.5, the newest release; it has no UIKit
controller or delegate of its own and nothing in 2.x concerns toolbars, so a newer version does not change when a
toolbar reaches the bar. The version moved from 1.4.6 to 2.1.5 in the same change; the app's use of it needed no code
change.

Measured in the app on the iOS simulator, as the time from the start of the push to its icons all being drawn, with the
slide at about 480 ms:

| Approach | Result |
|---|---|
| SwiftUI `.toolbar` (NavigatorUI 1.4.6 and 2.1.5) | 480 or 900 ms on Tasks, never reliably at the slide's end |
| UIKit bar buttons set in `viewWillAppear` of a controller in the screen's background | 483, 500, 504 ms on Tasks; the best of the variants |
| The same in `didMove(toParent:)` | 517 to 650 ms |
| A hosted SwiftUI `customView` | 466 to 806 ms |
| The same in `viewDidAppear` | 756 ms and later |
| A `UINavigationControllerDelegate` proxy that seeds the items in `willShow` | the push no longer animates |
| Removing the depth state, the Semp bubble, the covered marker or the banner | inside the noise |

Rejected: a delegate proxy (it breaks the push the stack animates), a replacement for NavigatorUI's stack (navigation
stays on NavigatorUI), and setting items in `didMove` or `viewDidAppear` (later than `viewWillAppear` for no gain).

## Decision

- **Pushed screens use `trailingBarItems(_:)`.** A screen that NavigatorUI pushes on a tab's stack lists the buttons
  and menus of the trailing side of its bar as `[BarItem]` (DesignSystem: `BarItem` with `BarMenuEntry` for a menu's
  actions, checkmarks, inline groups and submenus) and passes them to `.trailingBarItems(_:)` on the screen's root
  `body`, not on its loaded content, so the items belong to the screen from its first frame. A screen that has
  `trailingBarItems` has no `.toolbar` for the trailing side. The title stays SwiftUI's (`navigationTitle`,
  `navigationSubtitle`): it already reaches the bar at the start of the push.
- **One list per screen.** The screen that owns the bar returns all of its items from one place and no view below it
  adds another list: two lists would write the same `navigationItem`. A child that needs a button of the bar hands its
  state up (a binding, an observed object), as a project's settings and the note editor's check are handed to
  `ItemScreen`.
- **The iOS side is one file.** `TrailingBarItemsBridge.swift` is the third UIKit file of DesignSystem's kind that
  this app allows: wrapped whole in `#if os(iOS)`, UIKit reached through `import SwiftUI`, it holds a
  `UIViewControllerRepresentable` in the screen's background whose controller writes
  `navigationItem.rightBarButtonItems` of the controller the stack pushed, in `viewWillAppear` and whenever the items'
  signature (everything but their closures) changes, so a refresh that changes nothing the bar shows leaves an open menu
  alone. The items are `UIBarButtonItem`s in the label colour (a prominent item keeps the accent), with the item's id as
  accessibility identifier. On macOS `trailingBarItems` is a SwiftUI `.toolbar` over the same list, so a screen has no
  `#if`.
- **Sheets keep `.toolbar`.** The rule is for screens pushed on a stack. A sheet's own `NavigationStack`, a principal
  item and the cancel and confirmation items of a form are SwiftUI's.
- **Navigation stays on NavigatorUI.** Nothing here pushes, pops or reads the stack.

## Consequences

- A menu is declared as data, not as SwiftUI views, so a pushed screen's menu cannot hold arbitrary views: it has
  actions, choices, inline groups and submenus. A feature that needs more declares it in `BarMenuEntry` first.
- The bar's buttons are UIKit on iOS and SwiftUI on macOS, drawn from one list; the two renderings are kept equal by
  `BarItemTests` for the list and by looking at both for the drawing.
- `trailingBarItems` writes through UIKit's `navigationItem`, which SwiftUI may also write when the same screen has a
  `.toolbar` with items; that is why one screen uses one of them.
- SwiftUI can replace the bridge's controller while the buttons it set stay in the bar, as it does when a collection's
  search opens and closes, so the buttons hold the closures they run themselves and not the controller. A screen whose
  bar is hidden for a while keeps its items rather than clearing them.
- The bridge finds the pushed controller by walking up from its own to the ancestor under the navigation controller; if
  a future SwiftUI no longer hosts a screen under it, the items stop appearing and the bridge's file is the one to
  change.
