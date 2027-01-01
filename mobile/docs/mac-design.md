# The look of the Mac app

This is the design of `mobile/apple/Modules/Mac/*` and `mobile/apple/Projects/MacApp`. It says which surface is
glass, which is content, the values both use, and what MacKit has for them. The decision behind it is
[`docs/adr/2026-12-24-mobile-the-mac-app-draws-its-control-layer-in-liquid-glass.md`](../../docs/adr/2026-12-24-mobile-the-mac-app-draws-its-control-layer-in-liquid-glass.md);
how the app is built is in [`architecture.md`](architecture.md) (The Mac app).

## Principles

1. **Glass is the control layer.** The sidebar, the tab strip, header buttons, the palette, menus, popovers and bars
   that float are glass. Lists, notes, tables, the calendar grid, cards and mail bodies are not.
2. **Content runs under the controls.** A page that scrolls fills the window's height. The controls are laid over it
   and the page is told, through the safe area, where they are.
3. **No glass on glass.** Inside glass a selection, a chip or a field is a fill, never another glass shape.
4. **Native first, through MacKit.** A control macOS has is the system's: buttons, segments, search fields, toggles,
   menus. MacKit names which one a place takes and at what size; an area draws none and has no material, shadow,
   floating capsule or button style of its own. What MacKit draws itself is listed under Components with the reason.
5. **The look changes, the app does not.** Places, order, copy, shortcuts, accessibility identifiers, focus, drag and
   drop and window restoring are the same in every appearance.
6. **The brand stays.** Warm paper, near-black dark mode, `Theme.Colors.appAccent` for what is chosen or primary (a
   selected segment is neutral, as on the iPhone) and `Theme.Colors.today` for today. Glass is tinted with these
   colours, never with the accent.

## Layers

From the back to the front:

| Layer | What is in it | Material |
| --- | --- | --- |
| 0 Page | `MacColors.page`, `MacPaper` | opaque, reaches under every bar and the sidebar |
| 1 Content | text, rows, cards, tables, grids, web views | opaque or no fill; cards are `macCard` |
| 2 Bars | tab strip, page header, a page's own bar | no fill; the scroll edge effect of the page separates them |
| 2 Controls in bars | history, tab track, header actions, Semp button | glass, `.control` |
| 2 Sidebar | the sidebar of the main window and of Settings | glass, `.sidebar` |
| 3 Floating bars | notices, selection bar, toasts, take bar, composer | glass, `.bar` |
| 4 Panels | palette, quick create, move project, slash menu, floating calendar columns, slid-in sidebar | glass, `.panel` or `.sidebar` |
| 4 System | popovers, menus, sheets, alerts | the system's glass; no background of ours |

The peek and the Semp panel are pages. They are opaque in both forms: a hairline separates them while they stand beside
the page, a shadow while they float over it. Their buttons are glass like those of any page header.

## Tokens

Every value lives in `MacKit/Sources/Style`. A literal colour, radius, shadow or font in an area is a defect where one
of these tokens is meant for the place, unless the table of the areas names it. Symbols, avatars, the numbers of small
calendars and the marks of charts and of the dial have sizes of their own.

### Colours (`MacColors`)

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `page` | `#FDFCFB` | `#151618` | behind a page |
| `sidebar` | `#F4F2EE` | `#0E0F10` | the tint of sidebar glass |
| `floating` | `#FFFFFF` | `#232427` | a card, a field on a page, the tint of panel and bar glass |
| `raised` | white, 95 % | white, 16 % | the active tab |
| `actionBar` | `#EFEDEA` | `#323337` | the opaque capsule of actions in a panel |
| `selection` | `#164A78` | `#4277AC` | the chosen day or period, under white text; the accent, in dark deeper by what the text needs |
| `segment` | `#FFFFFF` | `#5A5A5F` | the selected segment, neutral as on the iPhone |
| `separator` | primary, 9 % | primary, 9 % | hairlines |

`text` and `secondaryText` are the same colours as `NSColor`, for the text of an AppKit view.

Accent, today, destructive, sleep and project colours come from `Theme.Colors` and `MacProjectColors`.

### Glass (`MacGlassRole`)

| Role | Glass | Why |
| --- | --- | --- |
| `.control` | `.regular.interactive()` | small shapes with symbols; reacts to a press |
| `.bar` | `.regular` tinted `floating` at 50 % in light and 75 % in dark, with a hairline in `separator` | text over moving content; in light the rim and the shadow of glass this white do not show on the page |
| `.panel` | the same without the hairline | long text; the thinnest tint at which `.secondary` on a selected row keeps 4.5 to 1 over saturated and black content |
| `.sidebar` | `.regular` tinted `sidebar` at 65 % | the warm paper of the brand; untinted it is white or grey |

`Glass.clear` is not used. Nothing uses the accent as a glass tint: the one primary action of a form is
`.macButton(.primary)`, which is opaque.

### Measures (`MacMetrics`)

| Token | Value | |
| --- | --- | --- |
| `tabStripHeight` | 42 | glass inside is 30 high |
| `paneBarHeight` | 36 | the tabs of one pane |
| `pageHeaderHeight` | 40 | glass inside is 28 high |
| `rowHeight`, `tallRowHeight` | 28, 32 | |
| `paletteRowHeight` | 40 | |
| `readingWidth`, `readingMargin` | 760, 40 | |
| `Glass.strip`, `Glass.group`, `Glass.bar` | 30, 28, 40 | heights of glass shapes |
| `Spacing.tiny`, `.small`, `.medium`, `.large` | 4, 8, 12, 24 | |

The traffic lights are centred in `tabStripHeight`, the first one 14 from the leading edge.

### Radii (`MacMetrics.Radius`)

| Token | Value | Use |
| --- | --- | --- |
| `small` | 6 | a field in a row, a key cap, a fill inside a card |
| `row` | 8 | a row of a list or of the sidebar |
| `medium` | 10 | a thumbnail, a highlight, a notice or a drop mark that is not a card |
| `card` | 16 | a card, and what shares its corner |
| `large` | 16 | a floating panel, a bar of more than one line, the slid-in sidebar |
| `palette` | 24 | the palette, quick create, move project, the sign-in card |

Buttons, search fields, chips, segments, tabs and one-line bars are capsules, a button with only a symbol is a circle;
the system squares segments below `.large`.
A shape that shares a corner with its container is concentric: its radius is the container's minus the gap
(`ConcentricRectangle` with `.containerShape` does it). A row that never meets a corner of its container keeps `row`; in
the palette it is 12.

### Type (`MacTypography`)

`pageTitle` 28 bold, `panelTitle` 21 bold for the same title in a panel at the side, `sectionTitle` 17 semibold,
`body` 13, `bodyStrong` 13 medium, `caption` 11.5, `groupHeader` 11.5 semibold, `paletteField` 22 regular,
`paletteRow` 14, `reading(scale:)`. The selected row of a sidebar is
semibold. Text on glass is `.primary` or `.secondary`; `.tertiary` is for symbols and hints only. Inside glass the
system draws `.secondary` too faint to read, so `macGlass` sets it to primary at 80 % and `.tertiary` to 45 %. The
system's buttons fill themselves with the last of these levels, which at 45 % looks disabled; `macButton` gives them
10 % there.

### States

| State | Look |
| --- | --- |
| hover | primary, 5 % (`Fill.hover`) |
| selected | primary, 9 % (`Fill.selected`) |
| pressed | primary, 12 % (`Fill.pressed`); glass of role `.control` adds its own reaction |
| active tab | `raised` |
| selected segment | the system's, in `segment` |
| keyboard focus | the system's focus ring |
| drop target | accent stroke of 2, accent fill of 8 % |
| disabled | the system's |

A selection is neutral in every list, also in the inbox and in tables. The accent marks a checked box, a chosen day,
the table cell the keyboard is in, a link and the primary action.

### Motion

`MacMetrics.animation` (ease out, 0.16 s) is the default. `MacMetrics.panelAnimation` (spring, 0.22 s, no bounce) opens
panels and the slid-in sidebar: a panel scales from 0.96 at its top edge while it fades in. Both are nil with Reduce
Motion, and a panel then appears without scaling. Glass is not held at partial opacity: it loses its blur until the
fade ends, so a fade of glass is never longer than these.

What has a time of its own:

- A task's mark springs when it is checked. The pages and the axis of the journal follow a spring, and so do the turns
  of the calendar. The capsule of the axis grows and shrinks over 0.25 s. Each of them stands still with Reduce Motion.
- The chosen card of the inbox (0.12 s), the light on tasks that just came (0.5 s), the arrow of a swipe (0.15 s) and
  what shows under the pointer (0.1 to 0.12 s) only fade.

### Shadows

Glass has the shadow the system gives it and gets no other. An opaque place that floats (the peek, the Semp panel)
has `MacMetrics.Shadow.place`: black 20 %, radius 16, x -3. A dragged row or card has `Shadow.drag`: black 18 %,
radius 8, y 3. `macShadow(_:)` draws them. Content at rest has none.

## Bars and the safe area

This is how content gets under the controls.

- `MacShellView` lays the pages over the whole window. The strip and the sidebar are above them.
- `MacPagesHost` takes `bars: MacBarInsets` (the height of the strip, and the width of the sidebar where the place
  touches it) and `MacPagesView` gives them to the front page's hosting view as `additionalSafeAreaInsets`. They are
  all a page gets: `MacPagesView` answers with no `safeAreaInsets` of its own, because the title bar's inset is 32 in a
  window and 0 in full screen, and AppKit does not lay the page out when only that changes. The peek and the Semp panel
  get the top only. A new place that shows pages passes its `bars`; a page never adds the strip or the sidebar itself.
- `macPage` puts the header in with `safeAreaBar(edge: .top, spacing: 0)` and sets
  `scrollEdgeEffectStyle(.hard, for: .top)` and `(.soft, for: .bottom)` for everything below it. `.hard` is explicit:
  outside a system toolbar `.automatic` draws nothing, and under `.soft` the breadcrumb is not readable. One hard edge
  covers the strip, the header and the bars under it. A scroll view of a page takes `macEdgeOnceScrolled()`, as
  `MacReadingPage` does by itself: it draws the edge only once content is beneath, so that at rest nothing parts the
  page from its own bars.
- A bar an area pins under the header goes in with `macPageBar`, one at the bottom with `macBottomBar`. Bars stack.
- Backgrounds reach under the bars. `Color` and other shape styles do so by themselves; a view such as `MacPaper`
  needs `.ignoresSafeArea()`.

What SwiftUI does with this:

| Content | Behaviour |
| --- | --- |
| `ScrollView`, `List` | full height, content inset by every bar, also at the leading edge |
| `scrollTo`, `ScrollPosition`, `defaultScrollAnchor` | land beside the bars; nothing to correct |
| `onScrollGeometryChange` | `containerSize` is without the bars, `visibleRect` with what is under them, `contentOffset.y` starts at `-contentInsets.top` |
| a `ScrollView` in a column of an `HStack` | insets for its own column |
| `NSScrollView`, `NSTableView`, `WKWebView` in a representable | no insets and no edge effect; laid out between the bars |

Auto-scroll while dragging measures from `contentInsets.top`, not from the top of the viewport.

**Pages that stay between the bars.** A view that scrolls in two directions, has headers of its own, or is AppKit
takes `macKeepsClearOfBars()`: a hairline under the bars, and no content beneath the strip or the sidebar.

| Page | Edge |
| --- | --- |
| start, tasks, task and event details, habits, notes, sleep, recordings, transcript, Semp, mail, inbox, invitations, trash, settings | content flows under the bars |
| collection as gallery, item page | flows |
| collection as table or board, calendar (all four views), journal diary, the message editor | keeps clear |

**Hit testing.** A bar is one hit target from edge to edge (`macPageBar` and the header do this), so a click in an
empty part of it never reaches a row beneath, also when the row's mouse is an `NSView` (`MailRowMouse`).
`MacWindowDragArea` stays behind the strip's glass; `MacTabMouse` stays over each tab inside it.

## Components

MacKit has these. The signatures are the contract between the foundation and the areas.

```swift
// Style/MacGlass.swift
public enum MacGlassRole: Sendable { case control, bar, panel, sidebar }

extension View {
    /// The one way to draw glass in the Mac app.
    public func macGlass(_ role: MacGlassRole, in shape: some Shape = .capsule) -> some View
    /// The same for a panel in a window of its own that never is the key one.
    public func macPanelGlass(_ role: MacGlassRole, in shape: some Shape = .capsule) -> some View
}

/// Buttons of the kind `.icon` in one capsule of glass. Nothing shows while it has no content.
public struct MacGlassGroup<Content: View>: View {
    public init(@ViewBuilder content: () -> Content)
}
extension View {
    /// Takes a view of a group out of the capsules, in its place, because it brings a shape of its own.
    public func macApart() -> some View
}

/// The bar that floats over a page: a notice, a selection, a toast, a jump button with text.
public struct MacFloatingBar<Content: View>: View {
    public init(@ViewBuilder content: () -> Content)
}

// Page/MacPageBar.swift
extension View {
    /// Pins `bar` under the page header; the content scrolls beneath it.
    public func macPageBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View
    /// Pins `bar` at the bottom of the page; the content scrolls beneath it.
    public func macBottomBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View
    /// Lays the view out between the bars, with a hairline under them.
    public func macKeepsClearOfBars() -> some View
}

// Style/MacSearchField.swift
/// The system's search field. Return calls `onSubmit`.
public struct MacSearchField: View {
    public init(text: Binding<String>, prompt: String, onSubmit: (@MainActor () -> Void)? = nil)
}

// Style/MacSegments.swift
extension View {
    /// Draws a `Picker` as the system's segments, as wide as its words or as its place.
    public func macSegments(_ size: ControlSize = .large, fills: Bool = false) -> some View
}

// Style/MacButtons.swift
/// Which of the system's buttons a button, a toggle or a menu is.
public enum MacButtonKind {
    case icon, rowIcon, quiet, primary, second(tint: Color? = nil), chip(tint: Color? = nil), glass, glassIcon
}
extension View {
    public func macButton(_ kind: MacButtonKind) -> some View
}

// Style/MacSurfaces.swift
extension View {
    /// A card of the content: `floating`, a hairline, no shadow.
    public func macCard(radius: CGFloat = MacMetrics.Radius.card) -> some View
    /// A chip: a value, a filter, a person, a file.
    public func macChip(tint: Color? = nil, isSelected: Bool = false) -> some View
}
/// A key in the footer of a panel.
public struct MacKeyCap: View {
    public init(_ key: String)
}
// Sharing/MacInvitationView.swift
/// One waiting invitation to a project, the same in the sidebar and in the settings.
public struct MacInvitationView: View {
    public init(
        _ invitation: ProjectInvitationRow, isAnswering: Bool, isDisabled: Bool,
        accept: @escaping () -> Void, decline: @escaping () -> Void
    )
}
```

Rules for them:

- `macPage`, `macNotice`, `macPopover`, `macRow` and `MacReadingPage` keep their signatures. `macPage` wraps `actions`
  and the "…" menu in one `MacGlassGroup` and draws the Semp button as a circle beside it. In a panel at the side the
  close, open, back and step buttons are a group at the leading edge.
- `actions` holds buttons with symbols. An action with text stands among them, in its order, as
  `.macButton(.glass).macApart()`. A state such as "Saving" goes into the optional `status:` slot of `macPage`, which
  stands before the group as plain content. "Today" between its two arrows is `.macButton(.quiet)` in the group, as the
  three read as one control. A header has at most three glass shapes.
- `macButton` stands on the button, the menu or the toggle, or on what holds several. It is a modifier and not a
  `ButtonStyle`, because a `Menu` ignores a style that is not the system's own. It sets no label style.
  The label of a `Menu` is one image and one text at most, the image first: a shape is not shown, a second image
  belongs into the text (`Text(Image(…))`), and a symbol keeps a colour only with `.symbolRenderingMode(.palette)`.

  | Kind | System style | Height | Use |
  | --- | --- | --- | --- |
  | `.icon` | `.accessoryBar`, circle | 28 | a symbol in a bar, a header or a glass group; its fill shows under the pointer |
  | `.rowIcon` | `.accessoryBar`, circle | 24 | a symbol in a row or a tab |
  | `.quiet` | `.accessoryBar`, capsule | 24 | a text action; with a `Toggle` in `.toggleStyle(.button)` a search scope |
  | `.primary` | `.borderedProminent`, accent | 28 | the one primary action |
  | `.second(tint:)` | `.bordered` | 28 | a second action beside it, a button on a card, or a `Toggle` that is on in the accent |
  | `.chip(tint:)` | `.bordered`, small | 20 | a `Menu` that changes a value |
  | `.glass`, `.glassIcon` | `.glass`, capsule or circle | 28 | a button that floats alone over a page |

- The text of a system button stays on one line and is cut where there is no room. A button whose words are a sentence
  is `.buttonStyle(.plain)` with `macRow()` on its label, which wraps.
- An `NSTextView` or `NSTextField` that can stand on glass writes in `MacColors.text` and `MacColors.secondaryText`:
  `labelColor` and `secondaryLabelColor` are paler there.
- A popover on a button is a `macPopover`: a raw `.popover` hands the button's style, size and tint on to its content.
- `MacSearchField`, `macSegments`, `macChip` and every kind but the glass ones are fills, so they work on a page, in a
  bar and in a panel. `.glass` and `.glassIcon` never lie on glass.
- `macSegments` takes a `Picker` whose texts have a `tag`, and an optional selection while nothing is chosen. Where the
  Czech words do not fit at `.large`, it takes `.regular` or `.small`. Several actions that read as one, such as Today
  between its arrows on a page, are a `ControlGroup`.
- MacKit draws these itself: the capsule of `MacGlassGroup`, since the system joins buttons on glass only in a window
  toolbar; `MacFloatingBar`, which the system does not have; the raised tab in the strip, since the system's tabs
  belong to whole windows; and the label of `macChip`, which is a value and not a button.
- `MacFloatingBar` is a capsule for one line and has radius `large` for more. The caller places it: an overlay at the
  bottom with 16 around it when it comes and goes, `macBottomBar` when it stays.
- Glass shapes next to each other (the strip, a header) share one `GlassEffectContainer`.
- `macGlass` is not on a view in a `ForEach` of a list, nor on anything a scroll view moves.
- A panel in a window of its own that never is the key one (`NSPanel`, transparent, borderless) uses `macPanelGlass`:
  the system draws glass there as in an inactive window, grey and without its shadow. The panel keeps `hasShadow`.

## The window

| Surface | Look | Stays |
| --- | --- | --- |
| Sidebar | square `.sidebar` glass from edge to edge of the window's height, the paper beneath it; rows radius `row`, 8 from the edges; selected row semibold; the rows fade out over the footer, which has no line | rows, order, counts, drag and drop, widths, resize handle and its identifier |
| Hidden sidebar | slides in as a `.sidebar` panel, radius `large`, 8 from the window's edges, the traffic lights inside it | the 6 pt edge that calls it, leaving hides it |
| Tab strip | no fill, no line; history capsule, one capsule track with the workspaces on `Fill.hover`, round glass buttons for a new workspace and a split | widths of `MacTabLayout`, dragging, closing, middle click, menu, scrolling |
| Pane tab bar | under the strip, `paneBarHeight`, shown when the workspace is split or the pane has more than one tab: the same track and "+", and in a split an "×" that closes the pane; the front tab of a pane without the keyboard is not raised | the same, and pinning |
| Pane divider | a 1 pt separator that a drag moves, a double click evens out | widens one pane at the cost of the other |
| Active tab | a `raised` capsule inside the track, 2 from its edge; others show a hover fill | icon and title |
| Page header | breadcrumb as text without a fill, the page's own title medium; glass groups at the trailing edge | crumbs, actions, menu, identifiers |
| Peek, Semp panel | opaque pages under the strip | widths, inline or floating, resize handles, staying mounted |
| Full screen | the same; the strip starts at the leading edge | |
| Unfocused window | the system dims glass and traffic lights; nothing is done by hand | |
| Settings window | the same sidebar glass; the detail's header is a `macPageBar`; no gradient drawn by hand | size, order, search |

### The palette

- 720 wide, radius `palette`, `.panel` glass, at 12 % of the window's height. The scrim is black at 5 %: it takes the
  click that closes, it does not hide the page.
- The field is 60 high with `paletteField` type and no line under it. The scopes are toggles of the kind `.quiet`,
  the system's scopes of a search, 8 from the edges, so that their names stand over the icons of the rows.
- Rows are 40 high (taller with a snippet), icon 26, title `paletteRow`; the selection is a fill of radius 12, 8 from
  the edges. An icon without a colour stands on a tile of `Fill.hover`.
- The list is as high as its rows, and does not get lower while an answer is awaited. It is up to 456 high, less where the
  panel would come closer than 16 to the window's bottom edge (the smallest window is 600 high), and it ends at the
  panel's bottom edge; there is no footer behind a line. It has a `safeAreaPadding(.bottom, 64)`, so the last row and a
  row the arrows reach stop clear of the actions.
- The list has no scroll bar. Rows fade out in 8 under the field and the scopes, and before they reach the actions: a
  mask on the list is opaque down to 64 above the bottom and clear from 44. The system's soft edge is not used here:
  inside a panel it draws a line and square corners.
- The actions float at the trailing end, 10 from the panel's edges: a capsule 36 high, filled with `actionBar`, with a
  stroke of primary at 12 %. It holds "Open" in `.primary` with its key and, after a divider, "New tab" in `.secondary`
  with its key. Both are buttons that do what their keys do. The fill is opaque and not glass, as the capsule lies in
  the panel's glass; with Increase Contrast its stroke is 40 %.
- The other hints (move, kind, close) stand at the leading end in `.secondary` without a shape. Each key is a
  `MacKeyCap`. The hints and when they show do not change.
- `SharedProjectMark` stands behind the title of a shared project; a last line of the list, which the arrows do not
  reach, names the shared projects that could not be searched.
- Sections, scopes, keys, recents and identifiers stay. The field takes the keyboard while the panel opens, so the panel
  starts at an opacity of 0.01, never 0.
- Quick create (560) and move project (520) use the same panel and keep their own buttons. The field and the rows of
  move project are those of the palette, in a list up to 320 high.

## The areas

"Replaced by" names the private look that goes away. What a row does not name keeps its layout and only takes the
tokens.

| Area | Changes | Replaced by MacKit | Stays |
| --- | --- | --- | --- |
| Calendar | what marks the present is `Theme.Colors.today`, as on the iPhone; a calendar is shown or hidden by a round mark; a closed task or event is quiet in the grid and the lists, not struck through, and its editor strikes its title as item details do; the title bar is the first row of the page, between the bars; calendars and search columns are plain columns beside the grid and `.panel` glass over it in a narrow window | the segmented control and search field drawn by hand | the grid, its AppKit views, colours of calendars, badge, popover anchors, dragging out to Semp |
| Tasks | tabs, count and filters are a `macPageBar`; the answer bar is a `macBottomBar` | `NoticeBar`, tabs built from `macRow`, `.bar` and material fills | the list, dragging, sections |
| Collections | title, filters and controls stand over the items; the gallery flows, table and board keep clear; the selection bar is a `MacFloatingBar`; `SharedProjectMark` stands behind the name of a shared project; "Only for you" on its page has the looks of the related collections; a line under the filters names the shared projects that could not be read | `CollectionSelectionBar`'s material, `ValuePill`, `RelatedButtonStyle`, raw `.popover` | table columns, sticky titles, the cursor, colours of values |
| Inbox | the capture box and counter are a `macPageBar` of the list column; the decision bar is a `macBottomBar` of the detail | `inboxFloating()`, `InboxOutlineButtonStyle`, the accent selection | list and detail side by side, the keyboard keeper |
| Habits | cards and titles take the tokens | `habitCard()` | the marks and their colours |
| Notes | the format bar and the slash menu are `.bar` and `.panel` glass in their panels; the bar stays below the page header | `noteFloatingCard`, `NoteToolStyle`'s fills | the editor, selection, keys, block handles |
| Mail | the list's header is a `macPageBar` of its column; the folder drawer is `.sidebar` glass without a dark scrim; the compose window keeps clear of its own bottom bar | `MailOutlineButtonStyle`, `MailNotice`, chip fills, the material of suggestions | columns, row mouse, web views and the colours of mail bodies |
| Journal | the diary keeps clear of the page header; the day axis over it is `.sidebar` glass in a `.rect` without its rim, with a hairline while text is under it, which lets the paper through, because AppKit pages scroll under it | card and form fills | pager, swipe, `topInset`, day texts |
| Semp | the composer is `.bar` glass, radius 22, in a `macBottomBar`; the jump button is a `.glassIcon`; the toast a `MacFloatingBar` | `sempCard`, `SempOutlineButtonStyle`, literal radii | the timeline's anchoring, the chat column, approvals |
| Sharing | a system sheet without a background of ours, with the rows of a grouped form | | |
| Settings | see The window; the trash notice is a `MacFloatingBar`; the sign-in card is `macCard(radius: Radius.palette)` | own primary button, usage chips, the gradient | forms, sheets, order |
| Sleep | cards and titles take the tokens | `sleepCard` | the dial and its colours |
| Recordings | the take bar in the window and in its panel and the player bar are `.bar` glass; the follow button is a `.glass` | `TintedButtonStyle`, three capsule recipes | wave, transcript, panel behaviour |

Semp's timeline decides "at the end" by the distance from `visibleRect.maxY` to the content's end. With a
`macBottomBar` the rect includes what is under the composer, so the bar's height belongs into the comparison.

## Accessibility

- Reduce Transparency: `macGlass` covers its glass with the opaque colour of its tint, because the system's own keeps
  a tinge of the colours under it. Nothing else replaces glass by hand.
- Increase Contrast: the system outlines its controls. Every shape of `macGlass`, and inside it `raised`, `macCard` and
  `macChip`, has a primary stroke of 1 at 40 %; it is 2 on a selected chip, which tells it from the others.
- Show Borders: the system's buttons follow it by themselves.
- Reduce Motion: `MacMetrics.animation` and `panelAnimation` are nil, and with them every slide. An animation with a
  curve of its own asks for `accessibilityReduceMotion` itself; only a short fade under the pointer or of the arrow of a
  swipe does not have to.
- A selection is never shown by colour alone: rows have a fill and the `.isSelected` trait, segments the
  system's shape and trait.
- A control that shows on hover has a second way: a menu, a key or an accessibility action.
- Text on glass has a contrast of at least 4.5 to 1 over the page, a white mail and a saturated calendar.

## Performance

- At most about ten glass shapes in a window. A list of glass shapes is a defect.
- Do not put glass into a view that is redrawn while it scrolls, and do not animate a blur or a tint.
- Rows under the bars are drawn too, and every step of a scroll looks for the pointer in each row that is drawn. The
  task list keeps the pointer from its rows while fingers move it (`TaskListScroll`).
- `MacPagesView` changes the insets only when they differ: setting them lays the page out.
- The page behind keeps its hidden hosting view; it gets the insets when it comes forward.

## macOS 26 and 27

The app has one geometry on both: a sidebar at the window's edge, as macOS 27 has it. Everything above exists in
macOS 26.0. An API of macOS 27 goes behind `if #available(macOS 27, *)` with the look of 26 as the other branch, and
only in MacKit or MacShell.

## Checklist for a review

Do:

- [ ] A control macOS has is the system's, through `macButton`, `macSegments` or `MacSearchField`.
- [ ] Every glass shape comes from `macGlass`, `macPanelGlass`, `MacGlassGroup`, `MacFloatingBar`, `.macButton(.glass)`
  or `.macButton(.glassIcon)`.
- [ ] A bar over scrolling content is a `macPageBar` or a `macBottomBar`.
- [ ] A page with its own headers, two scroll directions or an AppKit scroll view uses `macKeepsClearOfBars()`.
- [ ] Radii, spacing, fonts, fills and shadows are tokens.
- [ ] Identifiers, shortcuts, focus and copy are unchanged in the diff.
- [ ] Screens were looked at in light and dark, and with a full scroll at the top edge.

Do not:

- [ ] `glassEffect`, `NSGlassEffectView`, `NSVisualEffectView` or a `Material` in an area.
- [ ] Glass on content: a row, a card, a cell, a chip in a list.
- [ ] Glass inside glass, or a glass bar over a glass panel at rest.
- [ ] A background, a shadow or a stroke on a popover, a menu or a sheet.
- [ ] A shadow under glass, or on content at rest.
- [ ] The accent as a tint of glass, or as the fill of a selected row.
- [ ] A fixed top padding that repeats the height of a bar.
- [ ] A text and a symbol button in one glass capsule, except "Today" between its two arrows.
- [ ] A `ButtonStyle`, a segmented control or a search field drawn in an area.
