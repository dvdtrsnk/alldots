---
status: accepted
date: 2026-12-21
area: [mobile]
supersedes: []
superseded-by: null
---

# The Mac app is a target of its own with its own UI modules over the shared core

## Context

The Mac app was a native macOS build of the iPhone app's targets. Its screens are made for touch on one narrow
column: a tab bar, pushed screens and sheets. In a Mac window the same screens gave large empty lists, no way to have
two pages side by side, no keyboard navigation and no menu bar beyond the standard items.

The alternatives were to branch inside the iPhone screens (`#if os(macOS)` in most of them, so every change to one
app risks the other), Mac Catalyst (Kotlin/Native has no target for it), and a separate Mac UI. Everything that must
not differ, from the screen ViewModel down, is in the shared Kotlin layer already, and CoreKit exposes it as Swift
values, so a second UI repeats no rule.

## Decision

- `apple/Projects/MacApp` (target and scheme `AlldotsMac`, product name `Alldots`, bundle id `cz.alldots.app`) is the
  Mac app. `apple/Projects/App` (`Alldots`), `Modules/Features/*` and `Modules/Core/NoteEditor` build for iPhone and
  iPad only. CoreKit, DesignSystem and Dependencies build for both. This amends
  [[2026-10-24-kotlin-multiplatform-below-native-mobile-ui]], whose "one SwiftUI codebase" for iOS and macOS holds for
  those core modules only; its split between Kotlin and native UI stands.
- `apple/Modules/Mac/<Name>` are the Mac app's modules. `MacKit` holds what every page shares, `MacShell` the window
  around the pages, `MacNotes` the note editor, and every other module one area. An area depends on CoreKit,
  DesignSystem, MacKit and, where it embeds a note, MacNotes; never on another area or on an iPhone feature.
- These modules and the Mac app may import AppKit, where SwiftUI is not good enough for a Mac: text editing, scroll
  views, event monitors, windows and menus. The app runs on AppKit's life cycle with SwiftUI inside its windows.
- A page keeps its shared screen model in MacKit's `ScreenStore`, created in `@StateObject(wrappedValue:)`, instead of
  a ViewModel of its own that would only republish. The rules of
  [[2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting]] hold: one model per screen identity, observed in
  `.task`, closed when it is released.
- `MacDestination` names every page and is `Codable`, so tabs and their histories survive a relaunch. A page opens
  another only through the environment's `MacNavigator`, which the shell implements; the disposition says where. An
  area hands its pages to the app through `MacAreaPages`. This replaces, on the Mac, the feature routers and
  NavigatorUI of [[2026-10-24-app-owned-mobile-navigation-through-feature-routers]]; the app still owns navigation.
- Tests and previews of the Mac modules take their models from MacKit's `ScriptedScreenModelFactory`: a scripted model
  for what the test or preview is about, and for every other place the real, signed-out model over a session kept in
  memory. A page builds many models, and a script for each would only repeat what the real one answers anyway. Neither
  reaches the network or a store on the disk.
- The Mac's note editor is a text view of its own over the shared note, by the split of
  [[2026-11-19-apple-apps-edit-pages-with-a-native-note-editor]]: what a paste, a Markdown prefix or mark, a fold, an
  indent or a drop does to the blocks is decided in Kotlin (`NotePastedText`, `NoteInlineMarks`, `NoteOutline`), and
  the Mac code reads the pasteboard and draws. Two results differ from the iPhone on purpose, as a Mac is where text
  comes from other apps and is typed with marks: a paste keeps its formats (Paste and Match Style leaves them out), and
  a closing Markdown mark formats the text it ends. The iPhone asks for neither.
- One composition, with one Kotlin SDK, serves all windows of the Mac app; each window has its own navigation. The
  iPhone app keeps one composition per scene.
- The String Catalog of a Mac module names its own keys (`catalogDefinesKeys` in the architecture policy), each with
  an English and a Czech value; a thing the iPhone app names too has the same words.

## Consequences

- A screen that exists on both is written twice in SwiftUI. A change of behaviour belongs into Kotlin, where both get
  it; a change of a shared Swift value has two consumers.
- The iPhone app cannot break the Mac app's layout or the other way round, and neither has conditionals for the other.
- App-level code without UIKit or an iPhone screen (preview support, the undo registrar, the notification centre's
  port) stays in `Projects/App` and is compiled into the Mac app through its manifest's `sources`, file by file.
- The Mac app has no background tasks, silent pushes, system alarms, App Intents or document scanner.
