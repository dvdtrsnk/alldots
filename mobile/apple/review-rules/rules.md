- Two apps over one core: the iPhone and iPad app (`Projects/App`,
  `Modules/Features/*`, `Modules/Core/NoteEditor`) and the Mac app
  (`Projects/MacApp`, `Modules/Mac/*`) share CoreKit, DesignSystem,
  Dependencies and ItemMoves, which build for both. In those four a platform check used where
  a shared abstraction would do is a finding, not a style nitpick; a new
  `#if os(macOS)` branch in an iPhone module is one too, because the module does
  not build for the Mac. The files of `Projects/App` that
  `Projects/MacApp/Project.swift` lists in its `sources` build for both, so a platform
  check there is legitimate where the platforms really differ; one used where the same
  code would work on both is item 2 of `tasks/architecture.md`.
  (`docs/adr/2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core.md`)
- In the Mac app a page keeps its screen model in MacKit's `ScreenStore`, created in
  `@StateObject(wrappedValue:)` and followed with `.observing`; it opens other pages
  only with the environment's `MacNavigator`; an area imports neither another area
  nor an iPhone feature, and registers its pages in its `MacAreaPages`. This keeps
  one owner of navigation and of a model's lifetime, and areas that can change apart.
  They may use AppKit where SwiftUI does not serve a Mac well; elsewhere it is used only
  where SwiftUI has no API, as `tasks/apple-multiplatform.md` item 6 says. A test or a preview takes its models
  from MacKit's `ScriptedScreenModelFactory`: a scripted one for what it is about, and
  for the rest the real signed-out model over a session in memory. The rules below about feature ViewModels, routing
  protocols, NavigatorUI, Android's identifiers and Android's copy keys are the iPhone app's.
  (`docs/adr/2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core.md`)
- No new abstraction, helper, or config flag beyond what the current issue's
  Task asks for — flag speculative generality the same way the project's
  own contribution guidance treats it: a smell, not a virtue.
  (`docs/adr/2026-09-10-no-speculative-generality-beyond-issue-scope.md`)
- State that talks to the backend goes through the shared Kotlin data layer,
  reached through the CoreKit bridges — no view, view model, CoreKit bridge or
  app code opening its own `URLSession` request or using another HTTP client.
  (`docs/adr/2026-10-24-mobile-backend-calls-through-shared-data-layer.md`)
- Secrets, tokens, and credentials never appear in a log call, a committed
  file, or hardcoded in source — use Keychain for anything sensitive at
  rest.
- SwiftUI views keep `body` scannable: extract multi-line or nested sections
  into `private extension` subviews rather than growing `body` itself.
- A PR that introduces a genuinely new architectural pattern not covered by an
  existing rule here or by an ADR must add one under `docs/adr/` (see
  `docs/adr/README.md` for the format) — a new cross-cutting pattern with no ADR
  and no rule covering it is a medium-severity finding.
- A finding needs evidence: the changed line, the caller, consumer or owner you
  read, and the concrete consequence; a name or keyword match alone is not
  evidence. When the task item names a rule ID, start the description with it
  (`SHARED-VM: …`). The three mobile platforms (`mobile/`, `mobile/android/`,
  `mobile/apple/`) use the same rule IDs, so one defect class reads the same on
  each of them and a fix can find its parallel copies.
- Only CoreKit's sources import `SharedSDK`, besides `CoreKitTests`, which
  builds Kotlin values to test the bridges' mappings; features, `DesignSystem`,
  `Dependencies` and the app, and their tests, see CoreKit's Swift value types
  and `ScreenModel` protocols, never a Kotlin type. A feature depends only on core modules (CoreKit,
  `DesignSystem`, `ItemMoves`, `NoteEditor`, as `mobile/scripts/architecture-policy.json` allows each),
  never on another feature or the app. Business outcomes come from the shared
  ViewModels: Swift code formats, renders and handles platform UX, and does not
  re-derive validation, ordering or what a failure means.
  (`docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md`)
- A feature's screen ViewModel is a `@MainActor final class … : ObservableObject`
  that republishes the state of `any <X>ScreenModel`, forwards intents and turns
  effects into calls on its injected routing protocol. It is created only
  inside the screen's `@StateObject(wrappedValue:)` autoclosure — the
  `<Feature>ScreenFactory` passes a `makeModel` closure down to it — so the
  Kotlin ViewModel behind it is created once per screen identity; not
  `@Observable` with `@State`, whose initial value SwiftUI evaluates on every
  view initialization. Observation runs in the screen's `.task`.
  (`docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md`)
- Every CoreKit bridge holds a `SharedViewModelLease` and closes it in `deinit`
  and nowhere else. A bridge whose ViewModel has effects delivers them through
  `EffectQueue(collecting:)`, whose one collecting task lives as long as the
  bridge; a bridge whose effect type is `Nothing` returns a stream that
  finishes at once (`SharedDetailScreenModel`). States go through `relay`. The
  Kotlin–Swift mappings are internal static functions that `CoreKitTests`
  check branch by branch. The iPhone app's previews and feature tests use
  `ScriptedScreenModel` and never start the Kotlin runtime; in the Mac app only
  `ScriptedScreenModelFactory`'s signed-out models do.
  (`docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md`)
- Features declare routing protocols and the app implements them on the
  scene's `NavigationContext` and its NavigatorUI stacks; a feature never
  imports NavigatorUI, owns a navigation path or presents another feature's
  screen. Navigation state belongs to one scene, so two windows never share it.
  `SceneTabs`, the view of the tabs of a signed-in session, holds the root
  navigator in its `@State`, so that the navigator lives as long as the tabs of
  one session and one destination provider is registered with it; no closure
  handed to NavigatorUI captures that view, and the destination provider captures
  the composition weakly, because NavigatorUI keeps it in the root navigation
  state and a strong path back would keep a closed window's composition and
  Kotlin SDK alive.
  (`docs/adr/2026-10-24-app-owned-mobile-navigation-through-feature-routers.md`,
  `docs/adr/2026-12-25-mobile-the-root-navigator-lives-as-long-as-the-tabs-of-one-session.md`)
- Every user-visible string, accessibility labels included, comes from the
  module's `Resources/Localizable.xcstrings` (`Text("key", bundle: .module)`,
  `String(localized:bundle:)`), with a translated Czech value and the dotted
  key that the Android resource mirrors with `_`; a string with arguments uses
  `String(format: String(localized: …), locale: .current, …)` so its key stays
  that plain name. A failure maps `FailureKind` to its `failure.*` key and an
  unexpected failure (`nil`) to `failure.unexpected`.
  (`docs/adr/2026-10-24-mobile-copy-localized-natively-from-typed-state.md`)
- Accessibility identifiers come from the module's identifiers enum, with the
  same value the Android app gives the same element, so one UI test plan finds
  the same element on both apps; an identifier one platform cannot attach is
  documented where the identifiers are declared.
- Not findings on this platform: legitimate `@StateObject` ownership at the
  composition boundary; a feature ViewModel calling its injected router for an
  effect; platform-native sheets, back gestures and navigation chrome; a
  package declaring a lower minimum than the app (Tuist builds it with the
  app's); SwiftUI layout preferences (low at most); and SwiftLint's style
  output — formatting, whitespace, import order, naming and the `// MARK:`
  before an extension (`marked_extension`) — which the author's own SwiftLint
  run settles. That exclusion covers style only, never a defect a task item
  rates: a force unwrap, force try or force cast (`force_unwrapping`,
  `force_try`, `force_cast`) or an import of `SharedSDK` outside CoreKit
  (`kmp_framework_outside_corekit`) is still reported under its task item,
  naming the SwiftLint rule. The author's `mobile/scripts/check-changed.mjs` run on the Mac mini runs these tools on what a change under `mobile/` touches; a tool also
  reporting a rated defect does not make it a non-finding.
