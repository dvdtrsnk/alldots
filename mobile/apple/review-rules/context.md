This is the `mobile/apple/` platform of the Alldots monorepo (the repository
root, `backend/`, `web/`, `mobile/` and `mobile/android/` are separate
platforms with their own review-rules and are reviewed independently).
`mobile/apple/` holds two apps over shared core modules: `Alldots` for iPhone and
iPad (`Projects/App`, `Modules/Features/*`, `Modules/Core/NoteEditor`) and
`AlldotsMac`, a native macOS app with its own UI (`Projects/MacApp`,
`Modules/Mac/*`), not Mac Catalyst. CoreKit, DesignSystem, Dependencies and ItemMoves build
for both. Each target names its `AlldotsProject.Platform` (`.iOS`, `.mac` or
`.all`; minimums from `Tuist/ProjectDescriptionHelpers/ProjectConfiguration.swift`),
builds for arm64 only, in Swift 6 language mode with complete strict concurrency,
with Debug and Release configurations only. Tuist, pinned in `.tuist-version`,
generates the projects and the `Alldots` workspace from `Workspace.swift`, the
`Project.swift` manifests and `Tuist/ProjectDescriptionHelpers/`; the packages
(Factory as `FactoryKit`, NavigatorUI) are pinned in `Tuist/Package.swift` and
`Tuist/Package.resolved`. `scope.md` includes every file under `mobile/apple/`
(`**`). Screen logic and business decisions come from the Kotlin `SharedSDK`
framework built from `mobile/shared/`, reviewed by the `mobile/` platform; this
app renders their state, maps their effects to navigation, owns the copy and
handles each platform's UI. The Android app in `mobile/android/` renders the
same shared ViewModels, so the two apps are expected to behave alike
(`tasks/parity.md`). The modules:

- `Modules/Core/CoreKit` — the only module whose sources import `SharedSDK`,
  and only in `Sources/Shared/` (as `@preconcurrency internal import SharedSDK`),
  so no Kotlin type leaves it; its test target `CoreKitTests` is the only other
  importer. Per shared screen it has Swift value types and a `ScreenModel`
  typealias (`Sources/Models/`), a bridge class
  (`Sources/Shared/Shared<X>ScreenModel.swift`) that maps Kotlin state, actions
  and effects with internal static functions (`state(_:)`, `action(_:)` and,
  with effects, `effect(_:)`, under `// MARK: - Mapping`) and holds a
  `SharedViewModelLease`
  it closes in `deinit`, a method of `ScreenModelFactory` implemented by
  `SharedScreenModelFactory`, and a `Scripted<X>ScreenModel` alias of
  `ScriptedScreenModel` for previews and tests, which never starts the Kotlin
  runtime. Effects reach observers through `EffectQueue`: in every bridge whose
  ViewModel has effects, one task collects the Kotlin effect flow for the
  bridge's whole life (`EffectQueue(collecting:)`), so the Kotlin channel never
  drops an effect for a cancelled collector; each effect reaches exactly one
  observer once or waits for the next one, and a newer observer's stream ends
  the previous one. A bridge whose ViewModel's effect type is `Nothing`
  (`SharedDetailScreenModel`) has no queue and returns a stream that finishes
  at once. States reach observers through `relay`, one Kotlin collection per
  observer. A pre-compile phase runs `mobile/scripts/kmp-framework --build-only`.
- `Modules/Core/DesignSystem` — `Theme` tokens, `StatusView` (loading, empty,
  failure with retry), `inlineNavigationTitle()`, `listRowButton()` (the
  whole-row style of a `Button` in a `List`, which every such row uses) and
  `StatusIdentifiers`; it uses SwiftUI, and UIKit or AppKit only in the small files
  that `mobile/docs/architecture.md` lists. A view with unsent text marks itself
  with `holdsScreen(_:)`, so that its screen is not replaced (`ScreenHold`).
- `Modules/Core/Dependencies` — `SceneContainer`, the Factory container each
  scene creates, which registers the `ScreenModelFactory`.
- `Modules/Features/<Name>` (`<Name>FeatureTests` beside each; Account, Auth,
  Calendar, Collections, Inbox, Journal, Mail, Notes, Overview, Recordings, Semp,
  Sleep, Tasks) — per screen,
  `Sources/Layers/PresentationLayer/Screens/<X>Screen/` holds `<X>Screen.swift`
  and, for a screen with a shared ViewModel, `<X>ViewModel.swift`: an internal
  `@MainActor final class … : ObservableObject` over `any <X>ScreenModel`,
  created only inside the screen's `@StateObject(wrappedValue:)` autoclosure
  and observed in the screen's `.task`. The public surface is the
  `<Feature>ScreenFactory`, which takes a `makeModel` closure, and the routing
  protocol in `Sources/Routing/`; next to them are the module's identifiers
  enum, `Resources/Localizable.xcstrings` and `Tests/`.
- `Modules/Core/NoteEditor` — the note editor the Inbox, Journal, Notes and
  Tasks features use.
- `Modules/Core/ItemMoves` — the wording and the alert of the question before a move of an item
  (`ItemMoveView`), built for both apps, for features and Mac areas.
- `Projects/App` — the `Alldots` app target: `AlldotsApp` (one `WindowGroup`),
  `AppScene` (the selected tab in its own `@State`, and the view of every
  `AppDestination`), `SceneTabs` (the tabs of one signed-in session: a
  `TabView(selection:)` with a NavigatorUI `ManagedNavigationStack` per tab and
  the root `Navigator` in its own `@State`, built by static functions, with a
  destination provider that captures only the composition, weakly),
  `AppComposition` (one per scene: the screen model factory, the scene's `NavigationContext`, whose `push` skips
  the destination already on top of a stack as Android does, the routers, the
  version and build from `Bundle.main`), `NavigatorStackAdapter` (a tab's
  NavigatorUI stack, which remembers what it pushed to tell the stack's top),
  the routers in `Sources/Routing/` (`AppOverviewRouter`, `AppSempRouter` and one
  for each other feature), the Info.plist keys in `Project.swift`. The App Sandbox entitlements of the
  Mac app are `Projects/MacApp/Entitlements/AlldotsMac.entitlements` in Debug and
  `AlldotsMac-Release.entitlements`, the same plus Associated Domains and Sign in
  with Apple, in Release. A pre-compile phase runs
  `mobile/scripts/kmp-framework --embed`.
- `Modules/Mac/<Name>` and `Projects/MacApp` — the Mac app, described in
  `mobile/docs/architecture.md` (The Mac app): `MacKit` (`ScreenStore`,
  `MacDestination`, `MacNavigator`, `MacAreaPages`, page header, commands, styles),
  `MacShell` (the window around the pages), `MacNotes` (the note editor) and one
  module per area. They may import AppKit; an area never imports another area or
  an iPhone feature. The rules below about feature ViewModels, screen factories,
  routing protocols and NavigatorUI are the iPhone app's.
- `docs/auth-bridge.md` — the native-session bridge contract of issue #141,
  which no code implements yet.

The unit test bundles run hosted in their app, in the schemes `Alldots` (iOS
simulator) and `AlldotsMac` (macOS; the core modules' tests are in both):
`CoreKitTests` check every mapping branch of the bridges with Kotlin values
they build (`SharedMappingTests`) and drive the real Kotlin ViewModels through
the bridges (`SharedScreenModelTests`), the `<Name>FeatureTests` of the feature
modules use scripted models, and `AlldotsTests` cover the
routers and `NavigationContext` over a spy and a real `Navigator`
(`NavigationTests`), the real `AppScene` in a window, where each tab registers its
own stack, a route reaches the stack of its tab and a sheet is presented over it
(`AppSceneNavigationTests`), and that a closed scene
releases its composition (`SceneLifetimeTests`); only the
bundles of the apps themselves, `AlldotsTests` and `AlldotsMacTests`, link
against the app executable (`BUNDLE_LOADER`), and only `AlldotsTests` imports
NavigatorUI. The
XCUITest bundle `AlldotsUITests` (`Projects/App/UITests/`, its own
`AlldotsUITests` scheme, iOS simulator only) launches the app and walks its
flows by the identifiers the app and the features declare, compiling
`AppIdentifiers.swift` and the identifiers files of the Collections, Journal,
Overview, Semp and Sleep features
instead of importing their modules. Platform
conditionals sit in small DesignSystem modifiers such as
`Modules/Core/DesignSystem/Sources/View+InlineNavigationTitle.swift` (`#if os(iOS)`)
and `Modules/Core/DesignSystem/Sources/View+ListRowButton.swift` (`#if os(macOS)`),
and elsewhere in CoreKit, feature and app files that need an API only one
platform has; the iOS and macOS table of `mobile/docs/architecture.md` lists
the larger ones. Among the tests, the shared window helper
`Projects/App/Tests/Support/SceneWindow.swift` branches on the window type. The
decisions this platform is held to are
`docs/adr/2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core.md`,
`docs/adr/2026-12-26-mobile-both-apps-share-the-item-move-question-in-a-core-module.md`,
`docs/adr/2026-12-26-mobile-a-screen-with-unsent-text-is-not-replaced.md`,
`docs/adr/2026-12-24-mobile-the-mac-app-draws-its-control-layer-in-liquid-glass.md`
(`mobile/docs/mac-design.md` has its surfaces, tokens and checklist),
`docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md` (CoreKit's sources as the only production
importer of the framework, the tool choices),
`docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md`,
`docs/adr/2026-10-24-app-owned-mobile-navigation-through-feature-routers.md`,
`docs/adr/2026-10-24-mobile-copy-localized-natively-from-typed-state.md`,
`docs/adr/2026-10-24-mobile-backend-calls-through-shared-data-layer.md` and
`docs/adr/2026-10-24-monorepo-holds-backend-web-and-mobile.md`, next to the
repository-wide `docs/adr/2026-09-10-no-speculative-generality-beyond-issue-scope.md`.

`mobile/scripts/verify` runs the mechanical checks (`mobile/scripts/verify
[all|architecture|shared|android|apple]`). Its `architecture` step runs
`node mobile/scripts/architecture.mjs` with the policy in
`mobile/scripts/architecture-policy.json`; for this app it enforces the Tuist
dependencies and Swift imports of every target (`ARCH-APPLE`),
`import SharedSDK` only in CoreKit's sources and in `CoreKitTests`, the one
target whose policy entry allows it (`KMP-FRAMEWORK`), exactly one CoreKit
bridge per shared screen ViewModel, also one that extends `ScreenViewModel`
through another class, and `lease.close()` in the `deinit` of every bridge
(`VM-BRIDGE`), `NavigatorUI` imported only by the app target and its tests
(`AlldotsTests`) and by no `*ViewModel.swift` (`NAV-OWNERSHIP`), the identity
values of `ProjectConfiguration.swift` (`APPLE-IDENTITY`), a `<X>Screen.swift`
next to every `<X>ViewModel.swift` that sits directly in a folder below a
`Screens/` directory (`ORG-SCREEN`), and a String Catalog per
target with copy, each key with a translated, non-empty English and Czech value and
`en` as the source language (`COPY-PARITY`): the keys of an iPhone target match the
policy's copy keys, which Android's resources match too, and a target the policy marks
`catalogDefinesKeys`, as those of the Mac app are, names its own. `ORG-SCREEN` looks only into the folders directly below a
`Screens/` directory: a screen view or ViewModel anywhere else in a target's
sources, for example directly in `Sources/`, or several unrelated primary
types in one file pass it, and the review checks them
(`tasks/architecture.md`). Its `apple` step checks the Tuist version and the SwiftLint
version (`swiftlint_version` in `.swiftlint.yml`, 0.65.1), runs
`swiftlint lint --strict` (`.swiftlint.yml`, including the
`kmp_framework_outside_corekit` rule, which exempts CoreKit's `Sources` and
`Tests`), generates the workspace, builds Debug
and Release of `Alldots` for the iOS Simulator and an iOS device
(`generic/platform=iOS`) and of `AlldotsMac` for macOS, builds the
`AlldotsUITests` target for the iOS Simulator (`build-for-testing`, no device
needed), and runs the `AlldotsMac` scheme's tests on macOS
(`mobile/scripts/mac-tests`); only when the caller passes an iOS simulator does it run the
`Alldots` scheme's tests there and then the `AlldotsUITests` scheme, so without one
the iPhone app's tests do not run. No CI job runs it: the author runs `mobile/scripts/check-changed.mjs` on the Mac mini, which runs
only what the change touches and all of it when the build changed, with reserved
devices, before the pull request opens, and the pull request states each step. The tasks here therefore do
not re-derive across the tree what the checks enforce, but a violation the diff
itself shows is still reported under the task item that covers it, with the
check's rule ID.

Work is planned as a dependency DAG of GitHub issues, each fully
self-contained; an issue may be implemented in parallel with any other issue
it does not declare a dependency on (`.github/ISSUE_FORMAT.md`). A pull
request is expected to close exactly one such issue and implement only what
it describes.

This platform also reviews changes to its own `review-rules/` directory — the
rules, tasks, severities and scope enforced here — through
`tasks/review-rules.md`, which reports nothing for a pull request that does not
touch them.
