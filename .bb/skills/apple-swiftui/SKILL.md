---
name: apple-swiftui
description: "How the Apple apps under mobile/apple are written - the iPhone/iPad app and the native Mac app (its own target and UI modules, Modules/Mac) over shared core modules, no UIKit in the iPhone app and AppKit only in the Mac app, CoreKit as the only door to Kotlin, feature ViewModels created once in the @StateObject autoclosure, String Catalogs, accessibility identifiers, the Tuist module recipe, SwiftLint and both destinations verified. Load this BEFORE changing Swift, a Tuist manifest, a String Catalog or SwiftLint config under mobile/apple. Triggers on: mobile/apple/, @StateObject, ObservableObject, @Observable, @State, #Preview, .task, #if os(, UIKit, AppKit, Modules/Mac/, Projects/MacApp, MacKit, ScreenStore, MacDestination, MacNavigator, ScreenModel, ScriptedScreenModel, *ScreenFactory, *Routing, *Identifiers, accessibilityIdentifier, StatusView, listRowButton, XCUITest, Localizable.xcstrings, Project.swift, Workspace.swift, AlldotsProject, ProjectConfiguration.swift, tuist, xcodebuild, FactoryKit, NavigatorUI, swiftlint. Skip only when nothing in mobile/apple/ changes."
---

# Two native apps over one shared core.

Recorded as ADRs: `docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md`
(CoreKit's sources as the only production code importing the framework, the
tool choices),
`docs/adr/2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core.md`
(the Mac app) and
`docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md`
(`ObservableObject` and the `@StateObject` autoclosure).

Load `shared-viewmodel` for the CoreKit bridge and the screen contract,
`mobile-navigation` for routers and stacks, and `mobile-verify` for the
commands.

## 0. The Mac app

`Projects/MacApp` (scheme `AlldotsMac`) and `Modules/Mac/*` are the Mac app. Read
"The Mac app" in `mobile/docs/architecture.md` first. One `MacAppComposition` with
one Kotlin SDK serves every Mac window. Each window has its own navigation and takes its
screen models from `ScreenModelFactory.forWindow()`, so what it gives to Semp stays in
that window. In a Mac area: pages in `<Area>Pages: MacAreaPages`, state in a `ScreenStore` made in
`@StateObject(wrappedValue:)`, navigation only through `@Environment(\.macNavigator)`,
`.macPage(…)` on each page, menu commands with `.macCommands`, single keys with
`.onMacKeyDown`/`.macListKeys`. AppKit is only for what SwiftUI does not serve well on a
Mac (text editing, scroll views, event monitors, windows, menus); another area or an
iPhone feature is never imported. Tests run with `mobile/scripts/mac-tests <Bundle>`.

What of the rest holds for the Mac app:

- §1 (except its rules on pushed screens and on `AppScene`), the String Catalogs and
  `Theme` tokens of §4, the file layout of §5 and §7 hold.
- The module table of §2, all of §3, the screen factories, routers and preview
  routers of §5 and the recipe of §6 are the iPhone and iPad app's. What a Mac module
  may import is the graph in `mobile/docs/architecture.md` and `apple.targets` of
  `mobile/scripts/architecture-policy.json`.
- A Mac identifier needs no Android tag of the same value, and loading, empty and
  failed show in `MacStatusView`.
- A new Mac module copies `Modules/Mac/MacSettings/Project.swift` (`platform: .mac` on both
  targets, `MacNotes` only where it embeds a note). It goes into `projects` and the
  `AlldotsMac` scheme's test action in `Workspace.swift`, into the dependencies of
  `Projects/MacApp/Project.swift`, into the policy, and its `<Area>Pages` into
  `MacAppComposition.areas`.

## 1. The core modules build for both platforms

A target names its `AlldotsProject.Platform`: `.iOS` (the default) for the iPhone
app and its modules, `.mac` for the Mac app's, `.all` for CoreKit, DesignSystem,
Dependencies and ItemMoves (minimums iOS 27.0 and macOS 26.0 from
`Tuist/ProjectDescriptionHelpers/ProjectConfiguration.swift`). Everything builds arm64
only (`ProjectConfiguration.architectures`, the `ARCHS` of every project and of
the Swift packages) and compiles in Swift 6 with complete strict concurrency. The
Mac app is native, not Mac Catalyst, because Kotlin/Native has no Catalyst target.

- In a core module write a platform conditional only where iOS and macOS really diverge, and
  wrap a view-level one in one small view modifier in `DesignSystem` so screens
  stay free of `#if`. Such modifiers are, among others,
  `inlineNavigationTitle()` in
  `Modules/Core/DesignSystem/Sources/View+InlineNavigationTitle.swift`
  (`#if os(iOS)`), because a macOS window has no large title to replace, and
  `listRowButton()` in `Modules/Core/DesignSystem/Sources/View+ListRowButton.swift`
  (`#if os(macOS)`), because a `Button` in a macOS `List` keeps the bordered
  push button style and reacts only on its capsule, while on iOS the whole row
  already reacts and highlights (§3).
- Tests that host a view in a real window are the one exception: the window
  type differs (`NSWindow` on macOS, `UIWindow` on iOS), so the app's tests
  keep their `#if os(macOS)` in the shared window helper
  `Projects/App/Tests/Support/SceneWindow.swift`, which reaches both types
  through `import SwiftUI` alone. Other places exist where an API is on
  one platform only; the iOS and macOS table of `mobile/docs/architecture.md`
  lists the larger ones.
- No `import UIKit` anywhere and no `import AppKit` outside the Mac app
  (`apple.macSystemModules` of the policy); use SwiftUI and Foundation. Why:
  every type in a core module must compile for both. `ARCH-APPLE`
  allows only the system modules that `mobile/scripts/architecture-policy.json`
  lists in `apple.systemModules`, and in the Mac app those of
  `apple.macSystemModules` too, so either import fails it.
- A screen pushed on a tab's stack lists the trailing items of its navigation bar with
  `.trailingBarItems([BarItem])` from DesignSystem on its root `body`, never with `.toolbar`: the items are in the
  bar from the first frame of the push on iOS and a toolbar on macOS (the ADR
  `2026-12-21-mobile-pushed-screens-list-their-trailing-bar-items-through-the-design-system`). Sheets keep
  `.toolbar`. One screen has one list, so a child hands its state up to the screen that owns the bar.
- Prefer SwiftUI API that both platforms have over a branch per platform:
  `AboutScreen` places its Done button with the semantic
  `ToolbarItem(placement: .confirmationAction)`, which builds for both.
- Each window of the iPhone and iPad app is one `AppScene` with its own
  `AppComposition`, so its windows share neither screen models nor navigation. Keep anything a scene creates
  inside its composition, never in a global. The one exception is the root
  NavigatorUI `Navigator`, which `SceneTabs`, the view of the tabs of a signed-in
  session, holds in its own `@State` for as long as those tabs live, and no
  closure handed to NavigatorUI may capture `self` (`mobile-navigation` §3):
  otherwise a closed window keeps its composition and Kotlin SDK alive.

## 2. Modules and what each may import

| Target (project path) | Holds | Depends on |
|---|---|---|
| `CoreKit` (`Modules/Core/CoreKit`) | the only sources that import `SharedSDK`; `ScreenModel`, the Swift screen values, the `Shared*ScreenModel` bridges, `ScreenModelFactory`, `SharedScreenModelFactory`, `ScriptedScreenModel`, `EffectQueue` | no project dependency; its `kmp-framework` phase builds `SharedSDK` and `OTHER_LDFLAGS` links it |
| `DesignSystem` (`Modules/Core/DesignSystem`) | `Theme` tokens (`Theme.Opacity.pressed` among them), `StatusView`, `StatusIdentifiers`, `inlineNavigationTitle()`, `listRowButton()`, the `state.*` strings | nothing |
| `Dependencies` (`Modules/Core/Dependencies`) | `SceneContainer`, the Factory container of one scene | CoreKit, `FactoryKit` |
| `NoteEditor` (`Modules/Core/NoteEditor`) | the note editor the Inbox, Journal, Notes and Tasks features use | CoreKit, DesignSystem |
| `ItemMoves` (`Modules/Core/ItemMoves`) | the question before a move of an item: `ItemMoveText`, `itemMoveQuestion` | CoreKit, DesignSystem |
| `<Name>Feature` (`Modules/Features/<Name>`: Account, Auth, Calendar, Collections, Inbox, Journal, Mail, Notes, Overview, Recordings, Semp, Sleep, Tasks) | screens, feature ViewModels, routing protocol, identifiers, strings | CoreKit, DesignSystem; NoteEditor for Inbox, Journal, Notes and Tasks; ItemMoves for Collections, Recordings and Tasks |
| `Alldots` (`Projects/App`) | `AlldotsApp`, `AppScene`, `AppComposition`, navigation, routers | CoreKit, Dependencies, DesignSystem, every feature, `NavigatorUI` |

Test targets (`CoreKitTests`, `DesignSystemTests`, `ItemMovesTests`, `NoteEditorTests`,
`<Name>FeatureTests`, `AlldotsTests`) depend on the target they test, the feature tests and `ItemMovesTests` on CoreKit
too, and `AlldotsTests` on `NavigatorUI`, because `NavigationTests` and
`AppSceneNavigationTests` drive the app's real stacks. `CoreKitTests` is the
only test target that imports `SharedSDK`: `SharedMappingTests` builds Kotlin
values for the bridges' mappings. `AlldotsUITests` depends on the app it
launches (`appUnderTest` in the policy) but imports nothing of it: it finds
elements by identifier, and compiles `Sources/AppIdentifiers.swift` and the
identifiers files of the Collections, Journal, Overview, Semp and Sleep features
one file each through its `sources:`. An identifier file therefore imports no module of the app;
`ARCH-APPLE` checks a borrowed file's imports against the borrowing target. A
feature never imports another feature, `NavigatorUI`, `FactoryKit` or
`SharedSDK`. The
`ARCH-APPLE` rule of `mobile/scripts/architecture.mjs` compares every `import`
in Sources and Tests and every Tuist dependency with
`mobile/scripts/architecture-policy.json`, because Xcode compiles an undeclared
import inside one workspace without complaint. `KMP-FRAMEWORK` and the
SwiftLint rule `kmp_framework_outside_corekit` keep `SharedSDK` inside
CoreKit's `Sources` and `Tests`.

## 3. A screen over a shared ViewModel

A feature's screen files sit under
`Sources/Layers/PresentationLayer/Screens/<X>Screen/`. `ORG-SCREEN` checks only
that a `<X>ViewModel.swift` directly in a folder below `Screens/` has its
`<X>Screen.swift` next to it; a screen or ViewModel anywhere else passes it,
and the review reports it (`mobile/apple/review-rules/tasks/architecture.md`).

- `<X>ViewModel.swift`: `@MainActor final class XViewModel: ObservableObject`,
  internal. It holds `private let model: any XScreenModel` and the router,
  sets `@Published private(set) var state` from `model.state` in `init`,
  applies changes in `func observe() async` through
  `model.observe(onState:onEffect:)` with `[weak self]`
  (`observe(onState:)` when the effect type is `Never`), forwards each intent
  with `model.send(_:)`, and maps each effect to a router call in a private
  `route(_:)`. No protocol, `Impl` or mock: previews and tests use the
  `Scripted*ScreenModel` typealiases from CoreKit instead.
- `<X>Screen.swift`: an internal `struct XScreen: View` with
  `@StateObject private var viewModel: XViewModel` and
  `init(viewModel: @autoclosure @escaping () -> XViewModel) { _viewModel = StateObject(wrappedValue: viewModel()) }`.
  Its `body` ends with `.task { await viewModel.observe() }`.
- `Sources/<Name>ScreenFactory.swift`: the public `@MainActor enum` the app
  calls. Each screen function takes
  `makeModel: @escaping @MainActor () -> any XScreenModel` and the router, and
  returns `XScreen(viewModel: XViewModel(model: makeModel(), router: router))`,
  so `makeModel()` runs inside the autoclosure, once per screen identity.

Never create a screen model in `body`, in a destination builder outside that
autoclosure, or in an `@State` initial value; never replace the
`ObservableObject` with `@Observable` plus `@State` (the hosting ADR records
why: every view init would create a Kotlin ViewModel). Keep private `@State`
for view-local UI state, `let` for read-only inputs, `@Binding` for real
write-back, and `@ObservedObject` for an object a child observes but does not
own.

A screen with no decisions has no ViewModel: it takes its inputs as parameters and
dismisses itself through `@Environment(\.dismiss)`.

Every list row that is a `Button` gets `.listRowButton()` from DesignSystem,
before its `.accessibilityIdentifier(...)`, as `OverviewRow`
does: `Button(...) { viewModel.select(row) }.listRowButton()`.
On macOS it makes the whole row's width react to a click; on iOS it keeps the
system row highlight; the button keeps its accessibility trait on both. Arrow
keys and Return do not move through a macOS list; that would need
`List(selection:)` and is not done today.

## 4. Copy, identifiers, status and tokens

- Every user-visible string comes from the module's
  `Resources/Localizable.xcstrings` (source language `en`, every key
  translated to `cs`): `Text("overview.title", bundle: .module)` or
  `String(localized: "failure.unavailable", bundle: .module)` inside a module.
  A string with arguments keeps its plain dotted key and formats afterwards:
  `String(format: String(localized: "overview.profile.problems", bundle: .module), locale: .current, count)`
  (catalog value `Profile and settings. Problems with Semp: %lld`). The app target's strings use the
  main bundle (`Tab("tab.overview", systemImage: "list.bullet.rectangle", value: …)`). Load
  `canonical-keys` before adding a key.
- Each module declares its accessibility identifiers in one internal enum
  (`StatusIdentifiers`, `AppIdentifiers`, `OverviewIdentifiers`,
  `SleepIdentifiers`, …). Each value equals the Android test tag of the same
  element; a screen's root applies
  `.accessibilityElement(children: .contain)` and its identifier. The one
  Android tag without an Apple counterpart, `detail.back`, has no identifier
  here, because the back button belongs to the system navigation stack.
- Loading, empty and failure use `StatusView(.loading)`,
  `.empty(message:systemImage:)` and `.failure(message:retry:)`. A failure's
  text is `FailureKind.message(for:)`
  (`Modules/Features/Overview/Sources/Extensions/FailureKind+Message.swift`), which
  gives `failure.unexpected` for `nil`.
- Colors, spacing and fonts come from `Theme` in DesignSystem, not literals.

## 5. Access, previews and file layout

- A feature makes public only its `<Name>ScreenFactory` and its
  `<Name>Routing` protocol; screens, ViewModels and identifiers stay internal,
  and tests reach them with `@testable import`.
- Previews are `#Preview` blocks at the end of the screen file over
  `Scripted*ScreenModel` and the internal `Preview<Name>Router` from
  `Sources/Routing/<Name>Routing.swift`, inside a `NavigationStack` when the
  screen is shown in one. They never create `SharedScreenModelFactory`, so
  they never start the Kotlin runtime.
- One primary type per file, named after it. MARK sections in the order the
  existing files use: a view has `Dependencies`, `Init`, `Body`, then
  `// MARK: - Subviews` as a `private extension`, then `// MARK: - Preview`;
  a ViewModel has `Dependencies`, `Published Properties`, `Init`, `Methods`,
  then `// MARK: - Private`; a production type's conformance to one of the
  app's own protocols (`ScreenModel`, `ScreenModelFactory`, `StackNavigating`,
  a `*Routing`) goes into an extension under `// MARK: - Protocol conformance`
  (the bridges, the factory, the stack adapter, the app routers), while
  SwiftUI and Foundation protocols such as `View` or `ObservableObject` and the
  preview doubles stay on the declaration (`AppDestination` adds NavigatorUI's
  `NavigationProvidedDestination` in its own marked extension).
  SwiftLint's custom rules `marked_extension` and
  `no_newline_after_class_declaration` check part of this.

## 6. The Tuist module recipe

A new module copies `Modules/Features/Semp/Project.swift`:

- `Project(name: "<Name>Feature", options: .options(automaticSchemesOptions: .disabled), settings: AlldotsProject.moduleSettings(loadsKotlinFramework: true), targets: […], resourceSynthesizers: [])`.
  `loadsKotlinFramework` is `true` for every module that imports CoreKit,
  directly or through another module, because it then loads the framework's
  Swift module and needs its search path. `resourceSynthesizers: []` keeps
  Tuist from generating string accessors; copy is read by key
  (`docs/adr/2026-10-24-mobile-copy-localized-natively-from-typed-state.md`).
- `AlldotsProject.framework("<Name>Feature", dependencies: [.project(target: "CoreKit", path: "../../Core/CoreKit"), .project(target: "DesignSystem", path: "../../Core/DesignSystem")], resources: ["Resources/**"])`.
- `AlldotsProject.tests("<Name>FeatureTests", for: "<Name>Feature", dependencies: [.project(target: "CoreKit", path: "../../Core/CoreKit")])`.
  Every unit test bundle runs inside `Alldots.app`, which embeds the Kotlin
  framework; `AlldotsProject.tests` sets `TEST_HOST` per SDK and
  `BUNDLE_LOADER` only for the apps' own bundles, `AlldotsTests` and
  `AlldotsMacTests`. The XCUITest bundle
  `AlldotsUITests` is not hosted: it launches the app.
- Add the project path to `projects` in `mobile/apple/Workspace.swift` and the
  test target to the `Alldots` scheme's test action there, then add the
  framework to the app's dependencies in `Projects/App/Project.swift`.
  `.swiftlint.yml` already includes `Modules/*/*/Sources`,
  `Modules/*/*/Tests` and `Projects/*/UITests`.
- When the UI tests drive the new feature, add its
  `../../Modules/Features/<Name>/Sources/<Name>Identifiers.swift` to the
  `sources` of `AlldotsUITests` in `Projects/App/Project.swift`, one file, not
  a glob, and the flow to `Projects/App/UITests/`. The `AlldotsUITests`
  scheme in `Workspace.swift` runs that one bundle.
- Only CoreKit and the app have a `kotlinFrameworkScript` phase, and only they
  set `kotlinFrameworkScriptSettings` (`ENABLE_USER_SCRIPT_SANDBOXING = NO`).
  A new module needs neither.

Identity and minimum versions live in `ProjectConfiguration.swift` and must
equal `mobile/gradle/project.properties` (`APPLE-IDENTITY`). The architectures
live there too (`ProjectConfiguration.architectures`, `arm64`), used by
`AlldotsProject.projectSettings` and `Tuist/Package.swift`; they must match the
Kotlin Apple targets and the check in `mobile/scripts/kmp-framework`, which
`APPLE-IDENTITY` does not compare. Never write an `ARCHS` or deployment-target
value outside `Tuist/ProjectDescriptionHelpers/`. External packages
are pinned exactly in `Tuist/Package.swift` (Factory 2.5.1 as `FactoryKit`,
NavigatorUI 2.1.5), and `Tuist/Package.resolved`, which `mobile/.gitignore`
keeps in the repository, records the resolved revisions.

## 7. Verify both destinations

`mobile/scripts/verify apple` checks the Tuist version against
`mobile/apple/.tuist-version` and the SwiftLint version against
`swiftlint_version` in `mobile/apple/.swiftlint.yml` (0.65.1), runs
`swiftlint lint --strict`, `tuist install`
and `tuist generate --no-open`, builds the `Alldots` scheme in Debug and
Release for `generic/platform=iOS Simulator` and `generic/platform=iOS` (the
iPhone build, with the `iosArm64` Kotlin framework; no device and no signing)
and the `AlldotsMac` scheme for `generic/platform=macOS`, builds the `AlldotsUITests` target for the iOS
Simulator (`build-for-testing`, no device), and runs the `AlldotsMac` scheme's
tests on this Mac (`mobile/scripts/mac-tests`); with `--ios-simulator <UDID>` it also
runs the `Alldots` scheme's tests on a simulator you reserved, then the
`AlldotsUITests` scheme there. Without that flag the iPhone app's tests do not run.

- A full Xcode is required. On this Mac it is `/Applications/Xcode.app` while
  `xcode-select` points at the Command Line Tools, so export
  `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` (or
  `eval "$(bb device-lab env)"`) for `tuist`, `xcodebuild` and `swiftlint`;
  `verify` exports it itself when `xcodebuild -version` fails. Never run
  `sudo xcode-select`. A `swiftc -typecheck` is not an Apple build.
- Fix SwiftLint findings in the code. Do not add `swiftlint:disable` or edit
  `.swiftlint.yml` without an explicit decision in the issue.
- Report the macOS app's runtime as not verified when you could not launch and
  look at it (a process without Screen Recording permission cannot take a
  screenshot), instead of inferring it from the iOS run.

## Before committing, check

The items on screens, routers, previews and the table of §2 are the iPhone and iPad
app's; §0 says what a Mac area checks instead.

- [ ] No `UIKit` import, and `AppKit` only in the Mac app; every `#if os(...)` exists because the
      platforms really differ, a view-level one sits in a small DesignSystem
      view modifier.
- [ ] Every list row that is a `Button` uses `.listRowButton()`.
- [ ] A pushed screen's trailing bar items are one `.trailingBarItems(...)` list on its root `body`, not a
      `.toolbar`.
- [ ] No new import or Tuist dependency outside the table in §2; `SharedSDK`
      only in CoreKit's Sources and Tests.
- [ ] No closure handed to NavigatorUI captures the view that holds the root
      navigator (`SceneTabs`), and neither the composition nor `AppScene` holds it.
- [ ] Every feature ViewModel is created only inside its screen's
      `@StateObject` autoclosure, through the feature's screen factory.
- [ ] Every new string is in the module's String Catalog in `en` and `cs`;
      every new identifier is in the module's `*Identifiers` enum and, in the
      iPhone and iPad app, equals the Android tag.
- [ ] Previews use `Scripted*ScreenModel` and preview routers.
- [ ] A new module is in `Workspace.swift` (project and scheme test target)
      and in the app's dependencies.
- [ ] `mobile/scripts/verify apple` passed for both destinations, and the
      report says whether the simulator tests and the UI tests ran.
