---
status: accepted
date: 2026-12-24
area: [mobile]
supersedes: []
superseded-by: null
---

# The Mac app draws its control layer in Liquid Glass

## Context

The Mac app draws its window with flat, opaque surfaces: a sidebar and a tab strip in one colour, a line, a page header
and the page below them. No content passes beneath a control. The areas added what they missed: four looks of a
floating bar, three search fields, three looks of tabs, and cards, chips and outline buttons per module.

macOS 26 brought Liquid Glass and macOS 27 refined it: sidebars reach the window's edges, and a bar with text over
scrolling content has a uniform, hard edge. Apple keeps glass to the layer of controls and navigation. The deployment
target is macOS 26.0. The window has a tab strip with a mouse of its own, a sidebar that hides and slides in, and
pages that stay mounted in hosting views, and none of that may change.

The alternatives, tried in prototypes:

- **The system's containers** (`NavigationSplitView` or `NSSplitViewController` with `NSToolbar`). They give the
  sidebar and the edge effect for free, but they own the sidebar's hiding, width and resizing and the toolbar's mouse,
  so the shell's own behaviour would have to be built again around them.
- **`NSGlassEffectView`**. It samples the same content as SwiftUI's glass, and its nested hosting view takes over the
  title bar's safe area, which moves its content.
- **Glass over a page that stays below the bars**. It needs no change in the pages, but there is nothing for the glass
  to show.

## Decision

- Glass is the sidebar, the controls in the bars, floating bars and panels. Content is never glass, and glass never
  lies on glass. `mobile/docs/mac-design.md` names each surface, the tokens and the rules a reviewer checks.
- The Mac app draws glass with SwiftUI's `glassEffect`, only through MacKit (`macGlass` and the components built on
  it). The system draws popovers, menus and sheets. An area adds no material, shadow or floating shape of its own, with
  one exception: the bar material of the journal's day axis, under which AppKit pages scroll.
- A control macOS has is the system's own: buttons, segments, search fields, toggles and menus. MacKit chooses the
  system style, shape and size for each place (`macButton`, `macSegments`, `MacSearchField`) and draws only what the
  system lacks outside a window toolbar: the capsule that joins the buttons of a header, the floating bar, the tabs in
  the strip and the chip of a value.
- The shell keeps its own sidebar and strip. It lays the pages over the whole window and tells each page's hosting view
  through `additionalSafeAreaInsets` where the bars are. `macPage` adds the header with `safeAreaBar` and asks for the
  hard scroll edge at the top. An area pins its own bars the same way (`macPageBar`, `macBottomBar`).
- AppKit scroll views, web views and views with headers of their own get neither insets nor the edge effect from
  SwiftUI. Such a page stays between the bars (`macKeepsClearOfBars()`).
- The geometry is that of macOS 27 on both systems: the sidebar reaches the window's edges. The glass
  of the sidebar, of panels and of floating bars is tinted with the app's own surface colours, so the brand's warm white
  and near black stay; the small controls in the bars are untinted.
- DesignSystem, which the iPhone app shares, does not change.

## Consequences

- Scrolling code sees the bars as insets: `contentOffset` starts below zero and `visibleRect` includes what is under a
  bar. Code that measured from the top of the viewport adds the inset.
- The calendar, the journal, tables and boards have a hard edge where the other pages scroll under the bars.
- A new floating element is a MacKit component first. That costs a change in a shared module and saves the next look.
- Reduce Transparency, Increase Contrast and unfocused windows are handled by the system for glass and for its
  controls, and by MacKit for the fills it draws inside glass.
- The look of a control follows the system's releases. Its width is the system's too, so a place that is short of room
  takes a smaller control size, not a control of its own.
