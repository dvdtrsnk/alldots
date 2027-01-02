# Mobile architecture

This document describes the code under `mobile/` as it is today: placeholder
screens on a complete stack. The decisions behind it are the ADRs listed at the
end. Paths are relative to `mobile/`, except those under `docs/adr/` and
`.bb/skills/`, which are at the repository root.

## Layers

Kotlin Multiplatform owns everything from the screen ViewModels down. The UI is
native: Jetpack Compose on Android and SwiftUI on Apple, where the iPhone and
iPad app and the Mac app (native macOS, not Mac Catalyst) are two apps over the
same core modules (see The Mac app).

| Layer | Where | Holds |
| --- | --- | --- |
| Core | `shared/core` | `FailureKind` (`UNAVAILABLE`, `INVALID_DATA`): the expected failures, carried as values |
| Domain | `shared/domain` | `PlaceholderItem`, the `PlaceholderRepository` port, `RepositoryResult` (content or an expected failure), the use cases `LoadPlaceholderItems` (rejects blank or duplicate ids, orders by ordinal then id) and `LoadPlaceholderItem` (an item with another id than requested is invalid data) |
| Data | `shared/data` | `InMemoryPlaceholderRepository`: `item-1` to `item-5` with ordinals 1 to 5; it never fails |
| Presentation | `shared/presentation` | `ScreenViewModel`, the screen ViewModels `HomeViewModel`, `DetailViewModel` and `SettingsViewModel` with their state, action and effect types, and `HomeViewModelFactory` |
| SDK | `shared/umbrella` | `HomeSDK`, the composition root, built into the `SharedSDK` Apple framework |
| Android UI | `android/core/ui`, `android/feature/home`, `android/feature/settings`, `android/app` | theme and shared components; one module per feature; the app, which composes everything and owns navigation |
| Apple UI | `apple/Modules/Core/{CoreKit,DesignSystem,Dependencies}`, `apple/Modules/Features/{Home,Settings}`, `apple/Projects/App` | the Swift side of the shared ViewModels, theme and shared views, the dependency container; one module per feature; the app, which composes everything and owns navigation |

Kotlin packages follow the modules: `cz.alldots.app.core`, `.domain`, `.data`,
`.presentation` and `.sdk` in `shared/`; `cz.alldots.app` (the app),
`cz.alldots.app.core.ui`, `cz.alldots.app.feature.home` and
`cz.alldots.app.feature.settings` in `android/`. No `commonMain` source imports a
platform API; its only AndroidX imports are `ViewModel` and `viewModelScope` from
the multiplatform `androidx.lifecycle:lifecycle-viewmodel` artifact.

### Gradle modules

Every shared module applies the `alldots.kmp` convention plugin (targets `jvm`,
`androidTarget`, `iosArm64`, `iosSimulatorArm64`, `macosArm64`). Android modules
apply `alldots.android.compose` (a Compose library) or
`alldots.android.application`. The project dependencies, from the `build.gradle.kts`
files:

```
:shared:core
:shared:domain             -> :shared:core (api)
:shared:data               -> :shared:domain
:shared:presentation       -> :shared:core (api), :shared:domain
:shared:umbrella           -> :shared:core (api), :shared:presentation (api), :shared:domain, :shared:data
:android:core:ui           -> (no project)
:android:feature:home      -> :android:core:ui, :shared:presentation
:android:feature:settings  -> :android:core:ui, :shared:presentation
:android:app               -> :android:core:ui, :android:feature:home, :android:feature:settings,
                              :shared:presentation, :shared:umbrella
```

Presentation depends on domain and not on data; only the umbrella sees data. The
`SharedSDK` framework (`shared/umbrella/build.gradle.kts`: dynamic, for
`iosArm64`, `iosSimulatorArm64` and `macosArm64`) exports, of its dependencies,
only presentation and core, so the public API of domain and data is not exported as
a whole. Kotlin/Native still puts into the header every type that a public exported
declaration references, from any module and over `api` and `implementation` alike,
so domain and data types stay out of the Swift API only because nothing public and
exported references them: the ViewModel constructors and `toHomeItem()` are
`internal`, `HomeSDK` keeps its repository and factory `private`, and
`HomeViewModelFactory` is `@HiddenFromObjC`. SKIE generates the Swift API of the
framework (Swift enums for Kotlin enums, `onEnum(of:)` for sealed types, async
sequences for flows).

### Tuist targets

Every target names its `AlldotsProject.Platform`: `.iOS` (iPhone and iPad, iOS
27.0; the helpers' default) for the `Alldots` app, the features and NoteEditor,
`.mac` (macOS 26.0) for the `AlldotsMac` app and `Modules/Mac/*`, and `.all` for
CoreKit, DesignSystem, Dependencies and ItemMoves. All are arm64 only
(`ARCHS` from `ProjectConfiguration.architectures`, which the Swift packages in
`apple/Tuist/Package.swift` use too), Swift 6 with complete strict concurrency, and
the configurations Debug and Release
(`apple/Tuist/ProjectDescriptionHelpers/AlldotsProject.swift`). The dependencies, from the `Project.swift` files:

```
CoreKit           -> SharedSDK (search path and -framework; built by its "Build the Kotlin framework" phase)
DesignSystem      -> (nothing)
Dependencies      -> CoreKit, FactoryKit
NoteEditor        -> CoreKit, DesignSystem
ItemMoves         -> CoreKit, DesignSystem
<X>Feature        -> CoreKit, DesignSystem   (Account, Auth, Calendar, Habits, Mail, Overview, Semp,
                                              Sharing, Sleep)
RecordingsFeature -> CoreKit, DesignSystem, ItemMoves
CollectionsFeature, TasksFeature -> CoreKit, DesignSystem, ItemMoves, NoteEditor
InboxFeature, JournalFeature -> CoreKit, DesignSystem, NoteEditor
NotesFeature      -> CoreKit, NoteEditor
MacKit            -> CoreKit, DesignSystem
MacNotes, MacSettings, MacSharing, MacMail, MacSemp, MacHabits, MacSleep -> CoreKit, DesignSystem, MacKit
MacShell, MacCalendar -> CoreKit, DesignSystem, ItemMoves, MacKit
MacInbox, MacJournal -> CoreKit, DesignSystem, MacKit, MacNotes
MacTasks, MacCollections, MacRecordings -> CoreKit, DesignSystem, ItemMoves, MacKit, MacNotes
AlldotsMac (the Mac app) -> CoreKit, Dependencies, DesignSystem, every Mac module
Alldots (the app) -> CoreKit, Dependencies, DesignSystem, the fifteen feature modules, NavigatorUI

CoreKitTests          -> CoreKit (its import of SharedSDK links the framework through autolinking)
DesignSystemTests     -> DesignSystem
NoteEditorTests       -> NoteEditor, CoreKit
ItemMovesTests        -> ItemMoves, CoreKit
<X>FeatureTests       -> <X>Feature, CoreKit   (one per feature module)
AlldotsTests          -> Alldots, CoreKit, DesignSystem, OverviewFeature, SempFeature, NavigatorUI
Mac<X>Tests           -> Mac<X>, CoreKit, MacKit   (MacInboxTests also MacNotes; MacKitTests, MacShellTests,
                         MacNotesTests and MacCollectionsTests also DesignSystem)
AlldotsMacTests       -> AlldotsMac, CoreKit, MacKit, MacRecordings, MacShell
AlldotsUITests        -> Alldots (the app under test; it imports none of its modules)
```

`ItemMoves` words the question before a move from the shared `ItemMoveView` and offers it as `itemMoveQuestion`, an
alert of which only the buttons confirm or dismiss. DesignSystem's `holdsScreen(_:)` is how a view with unsent text marks
the `ScreenHold` of its environment; without one it does nothing, and a later screen that covers the view does not
release the mark.

`AlldotsUITests` finds elements by the identifiers the app and the features
declare, so its sources are `Projects/App/UITests/**` plus ten files it
compiles from the targets it does not link: `Projects/App/Sources/AppIdentifiers.swift`
and the identifiers of the Account, Auth, Collections, Journal, Overview, Semp, Sharing, Sleep and Tasks features
(`Modules/Features/<Name>/Sources/<Name>Identifiers.swift`). `ARCH-APPLE`
checks the imports of those files against the policy of `AlldotsUITests`.

Only CoreKit's sources and its tests import `SharedSDK`: the sources as
`@preconcurrency internal import SharedSDK` in
`apple/Modules/Core/CoreKit/Sources/Shared/`, and `CoreKitTests` to build Kotlin
values for the mapping tests. Features and the app use CoreKit's Swift types, and
the SwiftLint rule `kmp_framework_outside_corekit` reports an import anywhere else,
other test targets included. `FactoryKit` is imported only by Dependencies, which
re-exports it, and `NavigatorUI` only by the app and its tests (`AlldotsTests`,
which drive the app's NavigatorUI stacks). `apple/Workspace.swift` declares three
shared schemes. `Alldots` builds the iPhone and iPad app and runs its unit test
bundles, those of its modules and of the core modules on an iOS simulator.
`AlldotsMac` does the same for the Mac app on macOS. `AlldotsUITests` runs the
XCUITest bundle of the iPhone app on an iOS simulator.

### The Mac app

`apple/Projects/MacApp` and `apple/Modules/Mac/*` are the Mac app, with the same
names, bundle ids and variants as the iPhone app
(`docs/adr/2026-12-30-mobile-the-dev-variant-wears-the-production-icon-with-a-dev-badge.md`,
`docs/adr/2026-12-21-mobile-the-mac-app-is-a-target-of-its-own-over-the-shared-core.md`).
What this document says of Apple screens, routers, NavigatorUI and scenes is the
iPhone and iPad app; the Mac app differs in this:

- Its look is in [`mac-design.md`](mac-design.md): which surface is glass and which is content, the tokens
  and components of MacKit, and how content scrolls under the bars. Read it before changing a surface.
- It runs on AppKit's life cycle (`main.swift`, `MacAppDelegate`). `MacWindows`
  makes its windows, `MacMainMenu` its menu bar; SwiftUI draws their content. One
  `MacAppComposition` with one Kotlin SDK serves every window.
- An area is a module with an enum `<Area>Pages: MacAreaPages`, which answers with
  the view of each `MacDestination` it owns and with the quick create panels it
  offers. The app asks the areas in turn (`MacAppComposition.areas`).
- A page holds its shared screen model in a `ScreenStore`
  (`@StateObject(wrappedValue: ScreenStore(models.makeHabits()))`), follows it with
  `.observing(store) { effect in … }` and maps effects to the environment's
  `MacNavigator`. The shell implements the navigator once per page
  (`MacPlaceNavigation`), so `.current` is the place the page is in, and a page that
  leaves when the server answers takes itself out of its tab, also when the person is
  in another one by then. A link of a page its place no longer shows opens nothing.
  A quick create panel has a navigator of its own (`MacCreateNavigation`). A click goes through
  `navigator.follow(_:)`, which reads the modifier keys: ⌘ a tab behind, ⌘⇧ a tab
  in front, ⌥ the peek.
- `MacShellModel` is what the windows of the signed-in person share (the overview's
  counts, the projects, the sync status, the pages visited lately, the arrangement
  of the shell); `MacWindowModel` is one window: its workspaces (the tabs of the upper
  row), each split into at most four panes side by side, each pane with its own tabs,
  every tab with a history and a peek, and the Semp panel. `window.tabs` and
  `activeTabId` are those of the focused pane of the workspace in front. The pages of
  the other panes are active and covered (`MacPageContext.isCovered`): they are seen,
  and take no keys or commands. A pane without tabs closes. `MacPagesHost` keeps the pages shown last
  mounted, each in a hidden hosting view, so a tab comes back with its scroll and
  drafts, also in another pane (`MacPageViews`); a page behind another one keeps observing and has
  `macPageIsActive == false`. Pages lie under the tab strip and the sidebar and learn of
  both from the safe area alone (`MacBarInsets`; "Bars and the safe area" in
  [`mac-design.md`](mac-design.md)). The screen models a window hands its pages come from
  `ScreenModelFactory.forWindow()`: the same data, but the objects given to Semp stay in
  that window, and its overview, which the sidebar shows all the time, follows the unread
  mail on the server (`HomeSDK.overviewViewModel(lasting)`). The peek belongs to the page it
  was opened from: it goes behind with that page and comes back with it. The places
  of a window (the page and peek of each pane of each workspace, the Semp panel) are
  always in the view and only hide, so no draft goes when the window gets narrow or
  another workspace comes to the front. The Semp panel floats over the panes when they
  would not keep their least width beside it. `MacWindows` stores the windows
  (`MacWindowSnapshot`) and opens them again after a relaunch. The shell follows what moved
  to another tenant and what was lost in all windows and in the pages visited lately
  (`MacMoves`): a moved page is made anew, in the new tenant, once nothing holds it, and a
  lost one goes at once. A new field that takes text is therefore marked with `holdsScreen`.
  A page of an item of a shared space that is gone leaves the pages visited lately, and the
  title kept of it is emptied in every page of a tab, a history or a closed tab that is not
  on screen; the shell tells the shared layer which items it keeps a name of
  (`LostSpacesModel.keepsNames(of:)`), and the next connect reads those that may be gone.
  While no main window is open, `MacMoves` does the same to the stored windows
  (`MacStoredWindows`), in every pane, history and peek: nothing waits there, every page
  of a gone item loses its title, a tab without a page left is dropped, and a window
  without a tab does not come back. The items the stored windows name count among those
  told to the shared layer. Windows are stored with every move done that an open page still
  waits for. A note of a shared project carries no names of the pages above it
  (`MacDestination.withoutSharedTrail`), and those an earlier build stored are taken out
  when the windows and the pages visited lately are read.
- The keys of the app's own commands are `MacAppAction` with the person's changes in
  `MacShortcutStore`, kept on the Mac and edited in Settings › Shortcuts; the menu bar
  is built from them, and whatever names a command's keys reads them there. `MacMainMenu`
  reads by the place of the key those a national keyboard writes elsewhere (digits,
  brackets, backslash, plus, minus) and those of numbered commands, of which only the
  areas have menu items. A command of a page keeps its own keys.
- Find on the page (`MacFindModel`, ⌘F unless the page has a search of its own under
  those keys) reads the text of the focused pane's page, or of its peek while one is
  open: `NSTextView`, `NSTextField` and what SwiftUI tells through accessibility. It does
  not read password fields or web views, so not the body of a mail. SwiftUI tells its
  texts only when asked to; find and the Vim mode ask through `MacAccessibilityDemand`.
- A command of the page in front wins over an item of the menu bar with the same
  keys. The commands of a page go with its view (`MacPageContext.removeCommands`), and they
  rest while a panel of the shell, a sheet or another window is in front; ⌘⌫ and ⌘ with an
  arrow are the text's while the person writes in one (`MacTextKeys`). Focus a field that shows in a panel with `.macInitialFocus`.
- `.macPage(title:icon:breadcrumb:status:actions:menu:)` tells the tab its title and draws
  the page header, `.macCommands(_:)` puts the page's commands into the menu bar,
  `.onMacKeyDown` and `.macListKeys` take single keys, and `.macSempSubject(_:)`
  says what "Ask about this page" is about, and `.macPageOrder(_:)` lists what the page
  shows, so that the peek beside it can go to the next and the previous one (⌃⌘↓, ⌃⌘↑).
  Two fingers to the side go back and forward (`MacSwipe`) where nothing under the
  pointer scrolls to the side itself. `MacStatusView` shows loading, empty and
  failed, `MacReadingPage` a page to read and write on.
- An area that keeps work of the person outside its pages, such as an editor in a window of
  its own or a running recording, registers a `MacWorkKeeping` with `MacOpenWork.shared`. The app asks
  every keeper to finish before it quits (`MacAppDelegate`) and before the person signs
  out, and stays when one answers that the person decided to; it tells them when the
  session ended, also when nobody was asked. A sign-out therefore always goes through
  `MacOpenWork.signOut(then:)`, never straight to the session.
- Tests script single models in `ScriptedScreenModelFactory` (those of a shared project
  through its `space`, what moved and what was lost through its `lostSpaces`) and record
  navigation with `RecordingMacNavigator`.
- `MacNotifications` schedules the reminders and sets the Dock badge; the Mac has no
  silent pushes, system alarms, background tasks or App Intents.
- Of shared projects it has the sharing sheet (`MacSharing`, "Share…" of a project), the waiting invitations, on top of the sidebar and in the Settings
  window, the mark and the rights of a shared project, and the pages of its items, collections,
  notes, tasks, events, habits, recordings, transcripts, agents and runs in its tenant.
  The sheet takes a project id alone, and the shared layer finds the tenant; the invitations
  take none and are answered by their own id. A `MacDestination` names its tenant (`spaceId`,
  `nil` for the person's own), and `contentModels` are the models of it. An effect of a
  screen that can lead to another tenant names it; one that carries an id alone opens in the
  tenant of its page. `openSharedProject` of `MacWindowModel`, for an
  accepted invitation and a notification, opens the page of the project. The shared layer merges shared
  projects into the search, the calendar, the lists, the Inbox and the reminders of the personal tenant, as on the
  iPhone. A notification that names a task or an
  event of a shared project opens it in its tenant. Semp takes an item of every tenant as
  what a question is about, but a run of the person's own only. The number on the Dock icon
  is the server's count over all of the person's tenants, as on every device, so it includes
  requests of a shared project.
- The mail of a shared project is a page of its own (`ProjectMailPage` in `MacMail`,
  `MacDestination.projectMail`), reached from the project's mail collection: the conversations given to the
  project on one side, the open one on the other, and no drafts, accounts or unread count of the person's
  Mail. A link to a conversation of a shared project opens this page, one of the person's own opens Mail.
- A link the page builds itself takes the tenant of its target by the rule of `itemTenant`
  (`MacCollections`): a project says its own, anything else without one is in the tenant of
  what holds the link. A destination the shared layer names in an effect is taken as it is,
  and `nil` there is the person's own. A session of an item (`ItemSessions`) belongs to an id and a tenant.
  Who can only read a shared project is offered no write the shared layer would drop: cells
  and fields follow its editability, and `mayEdit` answers where it gives none.
- Its sandbox may write a file the person names in a save panel
  (`com.apple.security.files.user-selected.read-write`), because a file of an item is
  saved where the person chooses (`FilePanel` in `MacCollections`). The recording ADR
  asked only to read one, which importing a recording still does.
- The files of the iPhone app that hold neither UIKit nor an iPhone screen are
  compiled into the Mac app through the `sources` of its manifest, file by file.

## Screen ViewModels

### The shared contract

`ScreenViewModel<State, Action, Effect>`
(`shared/presentation/src/commonMain/kotlin/cz/alldots/app/presentation/ScreenViewModel.kt`)
extends the multiplatform AndroidX `ViewModel`:

- `state: StateFlow<State>`: one immutable value; a collector receives the latest
  value first. Subclasses replace it with `update`.
- `onAction(action)`: the only input; the hosts call it on the main thread.
- `effects: Flow<Effect>`: one-time requests to the native owner. It is a
  `Channel(UNLIMITED)` read through `receiveAsFlow()`. It delivers effects in
  emission order, each to at most one collector, and never replays one; effects
  emitted while nobody collects wait for the next collector. A collector cancelled
  after the channel handed it an effect but before it resumed drops that effect
  (the prompt cancellation of kotlinx.coroutines), so the flow alone guarantees at
  most once. The hosts collect where that cannot happen: Android's `CollectEffects`
  on `Dispatchers.Main.immediate`, where an effect emitted on the main thread is
  processed before any lifecycle event can cancel the collector, and each Apple
  CoreKit bridge once for its whole life through an `EffectQueue`. So every effect
  emitted on the main thread is delivered exactly once while the ViewModel
  (Android) or the bridge (Apple) lives. Subclasses send with `emit`, only on the
  main thread: from `onAction` or from work in `viewModelScope`, which runs on
  `Dispatchers.Main.immediate`. An effect emitted on another thread keeps only the
  at-most-once guarantee.
- `close()`: cancels `viewModelScope` and closes the effect channel; calling it
  again changes nothing. When Android's `ViewModelStore` clears the instance, the
  scope is cancelled and `onCleared()` closes the channel, so clearing ends the
  same. Afterwards `isClosed` is `true`, the state keeps its last value, an effect
  emitted is dropped, and the effect flow still hands out the effects emitted
  before and then completes. A ViewModel whose screen is to leave its stack on its
  own sends that one last effect and closes itself (`finish`).

| ViewModel | State | Actions | Effects |
| --- | --- | --- | --- |
| `HomeViewModel` | `HomeState(phase: LOADING, CONTENT, EMPTY or ERROR; items: List<HomeItem>; failure: FailureKind?)` | `HomeAction.Retry`, `HomeAction.SelectItem(id)` | `HomeEffect.OpenDetail(id)` |
| `DetailViewModel(itemId)` | `DetailState(phase: LOADING, CONTENT, NOT_FOUND or ERROR; item: HomeItem?; failure: FailureKind?)` | `DetailAction.Retry` | none (`Nothing`) |
| `SettingsViewModel` | `SettingsState(rows: List<SettingsRow>)`, `SettingsRow.ABOUT` | `SettingsAction.SelectRow(row)` | `SettingsEffect.ShowAbout` |

The constructors are `internal`. `HomeViewModelFactory` creates the ViewModels and
`HomeSDK` exposes `homeViewModel()`, `detailViewModel(itemId)` and
`settingsViewModel()`; every call returns a new instance that the caller owns.
`HomeViewModel` and `DetailViewModel` start loading in `init`; `Retry` cancels the
running load and starts over from `LOADING`. A `RepositoryResult.Failure` becomes
`ERROR` with its `FailureKind`, an exception other than cancellation becomes
`ERROR` with `failure = null`, and a `CancellationException` is rethrown, never
turned into a state. A superseded or closed load never publishes, also when its
repository call returns after the cancellation. `onAction` does nothing after
`close()` or clearing.

### Android: the ViewModelStore owns it

- `android/app/src/main/kotlin/cz/alldots/app/AppModule.kt` binds one `HomeSDK` and
  a Koin `viewModel { }` per screen (the detail takes its `itemId` as a parameter);
  `AlldotsApplication` starts Koin with it.
- `HomeTabHost.kt` and `SettingsTabHost.kt`, next to it, call `koinViewModel()`
  inside each `NavHost` destination, so each ViewModel lives in the
  `ViewModelStore` of its back-stack entry and is cleared when the entry leaves
  the back stack. Android code never calls `close()`.
- A feature's `<X>Screen` collects `state` with `collectAsStateWithLifecycle()` and
  hands effects to `CollectEffects` (`android/core/ui`), which collects only while
  the lifecycle is at least `STARTED`, on `Dispatchers.Main.immediate` inside
  `repeatOnLifecycle` (`collectWhileStarted`), and passes each effect to the
  feature router's `handle(effect)`. A collector suspended there resumes inside the
  emitting `trySend`, before the main looper can run a queued `ON_STOP`; Compose's
  own dispatcher always posts the resume and would leave that window open.
  `<X>ScreenLayout` takes the state and callbacks only and has private previews.
  `DetailScreen` collects only the state.

### Apple: a CoreKit bridge owns it

Paths in the first four items are relative to `apple/Modules/Core/CoreKit/`.

- CoreKit's `ScreenModel<State, Action, Effect>` (`Sources/ScreenModel.swift`)
  is the Swift face of one shared ViewModel: a synchronous `state`, `states()`,
  `effects()` and `send(_:)`. Its state, action and effect types are Swift values
  in `Sources/Models/` (`HomeState`, `DetailState`, `SettingsState`, ...), so a
  feature never sees a Kotlin type.
- The bridges `SharedHomeScreenModel`, `SharedDetailScreenModel` and
  `SharedSettingsScreenModel` (`Sources/Shared/`) hold the Kotlin ViewModel and a
  `SharedViewModelLease { viewModel.close() }`, which runs its release at most
  once; each bridge closes its lease in `deinit`. Each maps between the Kotlin and
  the Swift values with internal static functions under `// MARK: - Mapping`
  (`state(_:)`, `action(_:)` and, with effects, `effect(_:)`; shared values in
  `Sources/Shared/SharedValues.swift`), and `send(_:)` is
  `viewModel.onAction(action: Self.action(action))`.
- `states()` relays the Kotlin `StateFlow` through a new SKIE iterator for each
  call (`Sources/Shared/Relay.swift`); cancelling the observing task ends it.
- Effects: the Home and Settings bridges each create one
  `EffectQueue(collecting: viewModel.effects, …)`
  (`Sources/Shared/EffectQueue+SharedFlow.swift`), a main-actor task that collects
  the Kotlin effect flow for the ViewModel's whole life; closing the Kotlin
  ViewModel completes the flow and finishes the queue. `effects()` returns
  `effectQueue.stream()` (`Sources/EffectQueue.swift`): only the newest stream
  takes effects, and only while its task is not cancelled; each effect is handed
  out once, in order, and an effect nobody has taken waits for the next stream.
  Observers never iterate the Kotlin flow themselves, because a SKIE iterator
  keeps collecting until it is deallocated, and an effect it took after its
  observer stopped would never reach Swift. The detail's `effects()` is an empty,
  finished stream (Kotlin `Nothing` becomes Swift `Never`).
- `SharedScreenModelFactory` owns one `HomeSDK` and creates a new bridge per call.
  `SceneContainer` (Dependencies, a Factory `ManagedContainer`) registers it as
  `screenModelFactory`, and `AppComposition`, which each window's `AppScene` holds
  as a `@StateObject`, resolves it. Windows share neither the SDK nor navigation,
  and a closed window releases its composition and the `HomeSDK` behind it
  (`SceneLifetimeTests`; see Navigation for the root navigator).
- `HomeScreenFactory.home(makeModel:router:)` builds
  `HomeScreen(viewModel: HomeViewModel(model: makeModel(), router: router))`. The
  screen's initializer takes the ViewModel as an `@autoclosure` and hands it to
  `StateObject(wrappedValue:)`, so SwiftUI evaluates it, and creates the Kotlin
  ViewModel, once per screen identity. `@State` would evaluate its initial value
  on every initialization of the view, which is why the feature ViewModels are
  `ObservableObject`s held in `@StateObject` rather than `@Observable` classes.
- The feature ViewModels (`HomeViewModel`, `DetailViewModel`, `SettingsViewModel`;
  internal `@MainActor final class`es) read `model.state` in `init` and run
  `observe()` in the screen's `.task`. `ScreenModel.observe(onState:onEffect:)`
  (`observe(onState:)` for the detail) applies states and routes effects until
  that task is cancelled. Releasing the feature ViewModel releases the bridge,
  whose `deinit` closes the Kotlin ViewModel.
- Previews and feature tests use `ScriptedScreenModel` (`ScriptedHomeScreenModel`,
  `ScriptedDetailScreenModel`, `ScriptedSettingsScreenModel`), which never starts
  the Kotlin runtime and hands out effects through the same `EffectQueue`.

| | Android | Apple |
| --- | --- | --- |
| Created by | `koinViewModel()` in the `NavHost` destination, from `HomeSDK` | `SharedScreenModelFactory`, from `HomeSDK`, inside the screen's `@StateObject` autoclosure |
| Owner | the `ViewModelStore` of the back-stack entry | the feature `ObservableObject`, through the CoreKit bridge |
| State | `collectAsStateWithLifecycle()` | `model.state` in `init`, then `observe()` in `.task` |
| Effects | `CollectEffects` while `STARTED`, on `Dispatchers.Main.immediate`, to the feature router | `observe()` in `.task`, to the feature router; in a bridge with effects, one collector fills its `EffectQueue` for the bridge's whole life |
| Closing | the store clears the instance | the bridge's `deinit` closes its `SharedViewModelLease`, which calls `close()` once |
| Previews and tests | layouts take plain state; router mapping unit tests | `ScriptedScreenModel` |

## Navigation

A shared ViewModel never navigates; it emits an effect. Each feature declares a
router and maps its screens' effects to it, and the app implements the routers and
owns every tab, stack and sheet. Navigation libraries are dependencies of the apps
and their tests only: `navigation-compose` (with `kotlinx-serialization-core` and
the serialization plugin for its type-safe routes) of `android/app`, `NavigatorUI`
of the Apple app target and of `AlldotsTests`.

| | Android | Apple |
| --- | --- | --- |
| Router | `HomeRouter` (`showDetail(id)`, `closeDetail()`) and `SettingsRouter` (`showAbout()`) at the feature root, each with an `internal fun handle(effect)` | `HomeRouting` (`showDetail(itemId:)`) and `SettingsRouting` (`showAbout()`) in each feature's `Sources/Routing/`; the feature ViewModel maps effects in its private `route(_:)` |
| Implemented by | `SceneNavigation` (`android/app/.../navigation/SceneNavigation.kt`), whose `home` and `settings` objects queue `NavigationCommand`s | `AppHomeRouter` and `AppSettingsRouter` (`apple/Projects/App/Sources/Routing/`) over the window's `NavigationContext` |
| Stacks | one `NavHostController` per tab in `AppSceneState`; the selected tab and the About sheet are `rememberSaveable` state | one NavigatorUI `ManagedNavigationStack` per tab, registered in `NavigationContext` when it appears, under the root `Navigator` in the `@State` of `SceneTabs`, which lives as long as the tabs of one session; the selected tab is `AppScene`'s `@State` (`TabView(selection:)`, `.overview` unless `init(composition:selectedTab:)` names another) |
| Destinations | the type-safe routes `HomeRoute`, `DetailRoute(itemId)` and `SettingsRoute` (`AppRoutes.kt`), declared with `composable<T>`; each detail is a new entry, unless the detail of the same id is on top; About sets `aboutVisible`, which shows `AboutSheet` | the cases of `AppDestination` (`apple/Projects/App/Sources/Navigation/AppDestination.swift`), with the views of `AppScene.destinationView`, provided by `.onNavigationProvidedView` in `SceneTabs`; a destination is pushed, unless the same one is on top, or presented as a sheet (`presentsAsSheet`) |
| Back | the detail's top-bar arrow calls `closeDetail()` directly, which pops the top detail only; system Back on the Settings root selects Home | the system back button; the About sheet closes itself with `dismiss` |

**Android launch intent.** `MainActivity` is the exported launcher activity, so
any app can start it, or hand the running one a new intent, with whatever extras
and data it chooses. Navigation Compose reads such an intent itself: when a tab's
`NavHost` first sets its graph, its `NavHostController` runs
`handleDeepLink(activity.intent)`, which follows Navigation's deep-link extras
(`NavController.KEY_DEEP_LINK_IDS`, `KEY_DEEP_LINK_ARGS`,
`KEY_DEEP_LINK_EXTRAS`) to any destination they name, without checking the
sender, and a missing or mistyped `itemId` crashes the app in
`toRoute<DetailRoute>()`. The app declares no deep link, so `MainActivity`
replaces its intent, at the top of `onCreate` and before `super.onCreate`, on
every creation (a recreated activity gets the original intent again), with
`withoutLaunchContent()`: `cloneFilter()` without the data, which keeps the
action, categories, component, package and identifier and drops the extras, the
data and its type, the clip data, the selector and the flags. `onNewIntent`,
which a caller's `FLAG_ACTIVITY_SINGLE_TOP` reaches whatever the launch mode,
hands `super` and every new-intent listener only `withoutLaunchContent()` of the
new intent. A first
deep link has to be read from the original intent in `MainActivity` on purpose,
under its own ADR (`LaunchIntentTest`).

**Android command queue.** `SceneNavigation` is the activity's ViewModel.
`MainActivity` creates its `SavedStateHandle` from `CreationExtras` that hold only
the saved-state registry and `ViewModelStore` owners, without the activity's
default arguments (`DEFAULT_ARGS_KEY`, which carries the extras of the intent),
so the queue never depends on the intent even apart from the sanitizing above.
It keeps unacknowledged commands in a
`MutableStateFlow` mirrored into that handle (keys `pending_navigation` and
`next_navigation_sequence`).
`commands` delivers the oldest unacknowledged command and the next one only after
`acknowledge(sequence)`; a new collection starts again from the oldest
unacknowledged command, and it is meant for one collector at a time. `AppScene`
collects it only while `STARTED`, runs each command with the suspending
`AppSceneState.execute` and acknowledges it right after. A command for the Home
stack first selects the Home tab and waits until the Home `NavHost` has set its
graph (`homeStack.currentBackStackEntryFlow.first()`). A command that has not run
yet therefore survives a stopped scene, recreation and process death, and an
acknowledged command is never delivered again. The saved values are read untyped
and narrowed at start: a value of another type under either key, an entry that is
no `String` or no readable command, and an entry repeating a queued sequence are
dropped and the handle is rewritten without them; the next sequence is above every
queued one.

**Android routes.** A route argument is a non-null property of a `@Serializable`
route class, so an id comes back exactly as it went in (`"null"`, `""` and route
characters included). `Detail(id)` pushes a new `DetailRoute(id)` entry, with its
own `ViewModelStore` and `DetailViewModel`, and skips only a detail of the same id
already on top; it never uses `launchSingleTop`, which would keep the top entry's
`ViewModelStore` and hand the new detail the previous item's ViewModel. Back or
`closeDetail()` on a detail opened over another returns to that detail.

**Apple scene lifetime.** NavigatorUI keeps the destination provider of
`.onNavigationProvidedView` in the root navigation state for as long as that state
lives, and registers it once, in a task of the view the modifier is on, with the root
navigator that view is under then. `SceneTabs`, the view of the tabs of a signed-in
session, therefore holds the root `Navigator` in its own `@State`, never `AppScene` or
`AppComposition`: the navigator begins and ends with the tabs of one session, and
exactly one provider is registered with it. Tabs handed another root navigator would
have no provider, so their pages would show nothing, and a second provider for the
same navigator crashes NavigatorUI. Every closure `SceneTabs` hands NavigatorUI calls
static functions and captures only the composition, never `self`, whose `@State`
storage holds that root state. The destination provider captures the composition weakly as well,
because on macOS AppKit kept a closed window's tab bar environment, root navigator
included, alive in `SceneLifetimeTests`, which checks that a closed scene releases
its composition and its screen model factory.

**Apple screens that move.** An item moves between tenants when a project is
shared, taken back or put under another. NavigatorUI can neither tell nor replace
the entries of a path, so an entry stays and what it shows changes.
`NavigationContext.moved` (`MovedScreens`) records each `MovedItem` of
`LostSpacesModel.moved()` and answers the address a destination has after the
moves that came since it was opened (`AppDestination.moved(by:)`);
`NavigatorStackAdapter` notes the move count with each destination it pushes or
presents, so its `top`, `presented` and `holds(space:)` answer current addresses.
Every destination is drawn by `MovedDestination`, which shows the current address
unless a view of the screen holds it (`ScreenHold`, `holdsScreen(_:)`: typed text
that is not sent, the title of a page of notes while it has the keyboard, or an
open sheet of the screen) or a write of it is on its way (`tellsScreenWrites(_:)`,
which Podrobnosti, the item page and the meeting page answer from their state). It
exchanges it one turn after neither holds, and waits for a write two seconds at
most; until then the old screen goes on working, its writes follow the item
and its reads answer `UNAVAILABLE` over what it shows. A note's editor alone
reads at the new address: the text, the summary and the check for a shared
record. A first read of an old address answers `410`, on which the client emits
the move again; an editor opened there after the move was learned emits it once
without such a read. The pages of a
project's tasks and of an event's details keep their screen when only the tenant
changes. The sheet of a habit's task is made by the habits and on no stack, so
`AppComposition.habitsRouter(in:)` wraps it in a `MovedDestination` itself.

**Apple routing.** `NavigationContext` drops a route for a tab whose stack has
not registered yet. A stack's root registers each time it appears, through
`NavigationContext.register(_ navigator:for:)`, which keeps the
`NavigatorStackAdapter` already registered for the same navigator (the same
`navigator.id`), and with it what the adapter knows of the stack, and replaces
the stack of another navigator. `push(_:in:)` skips a
destination equal to the stack's `top`, as Android does, so a second tap that
arrives with the first opens the detail once, and the detail of another item
still stacks. NavigatorUI tells how many entries a path holds, not which, so
`NavigatorStackAdapter` remembers what it pushed and reconciles that with
`navigator.count`: Back, a back swipe and a pop remove entries from the end, so
its `top` stays right after them while it is the only code that appends to the
path, as it is in the app; an entry other code appended leaves `top` nil, and
the push goes through, until that entry is popped. An effect raised while a
screen is not observing (for example while the detail covers Home) waits in the
bridge's `EffectQueue` and is routed once when the screen observes again. When
the person loses a shared project, what a tab shows in front decides whether its stacks
close (`NavigationContext.closeSpace(_:name:)`): the sheet over the stack, or without
one its top page, and inside a sheet whose own stack covers the tab what is in
front there, where a stack that shows its root, or that an event's sheet hides
behind its Podrobnosti, counts as the sheet. When that is of the space, each
stack of the tab that holds a page or a sheet of the space closes its sheets and
shows its root, and the window shows the Overview tab and the alert that the
project was deleted or is no longer shared with the person, by its name when the
app knows it (`LostSpacesModel.projectName(of:)`); while the alert is shown,
another lost project closes its screens and raises no second one. A project that
came back to its owner raises none, because `LostSpacesModel.ids()` does not name
it. An own leave is named by it, but the sharing sheet in front is of no shared
project, and leaving closes the project's page, so the window the person leaves in
raises none; another window that shows the project does. When what is in front is
something else, such as a mail reply the person writes, nothing closes yet. A deletion of a
shared project whose sheet was closed before it ended still leaves that project's
page once the project is gone, when that page is what its tab shows; while a sheet
of something else is over it, it waits until that sheet is closed, so that typed
text stays. No alert is shown. A deletion that is refused, or that leaves the
project shared after all, closes nothing. The window's `NavigationContext` owns the
wait, which ends on sign-out, when the window goes, and after ten minutes. The context keeps the lost space until no stack
holds anything of it, or until `reset()`, and is asked again
(`closeLostSpaces()`) when the depth or the sheet of a stack changed, or an
event's sheet switched between its pages, so the stacks close once something of
the space is in front; no notice follows when its pages left the stacks
otherwise. A new screen of the space that opens makes the context forget the
loss too, because the person may have been invited again; when they were not,
the screen's first read tells the loss again. While the wake guard covers the
window (`isBlocked`) nothing closes; the context asks again when the guard goes.
A page of a space that is asked to leave waits for the sheet over its stack
(`isUnderSheet`), so the rule reaches it first, unless the wake guard closed
that sheet: then the page may leave meanwhile, without the notice. The
Podrobnosti of an event close their sheet for an event that is gone only while
the own stack of that sheet's other page shows nothing in front of them.

## Notifications

What the device does with notifications is decided by `DeviceNotifications`
(`shared/presentation`), which `DevicePushSDK` (`shared/umbrella`) builds once per
process over `HttpPushRepository` (`shared/data`: `POST /api/push-subscriptions`,
`POST /api/push-subscriptions/:id/revoke`, `GET /api/badge-counts`). On Apple, CoreKit's `SharedDeviceNotifications` is its
`DeviceNotificationService`, and the app's `AppNotifications` (one per process,
`AppNotifications.shared`) carries its answers to the system:

- Permission: turning a notification on in the notification settings emits
  `NotificationSettingsEffect.RequestPermission`, and switching an internet account's
  Calendars on emits `InternetAccountEffect.CalendarsTurnedOn`; `AppAccountRouter` hands
  both to `AppNotifications.requestPermission()`; the system asks the person only once.
- Registration: whenever a signed-in scene shows its tabs and notifications are
  allowed, iOS asks APNs for the token (`AppDelegate`), and the token is registered
  for the build's environment; the subscription id is kept in the user defaults
  (`DefaultsPushSubscriptionStorage`). Signing out revokes it with the session it
  ends, before the logout (`HttpAuthRepository`'s `endingSession`). The revoke and the logout run to
  their end even when the screen that signed out is already closed.
- Session change: `AppNotifications.signedOut()` removes the scheduled and delivered notifications, the
  badge, the sleep and task alarms, the device's copy of the preferences and of the Sleep Focus switch, and a
  tapped notification that waits. It keeps the latest sign-in a window reported
  (`SessionUser.signIn` counts them): a window that still shows an older one removes nothing, and what it reports of a
  sign-in that ended or was replaced changes nothing. A window that showed nobody removes only what no window shows. The removal is one task of `AppNotifications`, not of the sign-in screen that asks
  for it, so signing in at once does not cancel it; it first ends the run of the ended session. No reconcile
  runs while nobody is signed in, and the first reconcile of the next session waits for a removal in progress. A
  signed-in scene reports the person it shows (`signedIn(as:)`, `AppNotifications.account(of:)`); the device
  remembers the last one, and a person who is someone else than it gets the same removal before anything is
  planned, so a missed sign-out cannot leave one person's alarms for the next. A person who signs in asks APNs for
  the device's token again. The alarms of the debug tool are the one thing it keeps, as `PlanSleepAlarms` does.
- Lost space: the iPhone, iPad and Mac apps remove the delivered notifications of a space the person lost, those whose
  payload names it in `space_id` or in the `space` of its link (`DeviceNotifications.belongs`); a notice that names no
  space stays.
- Debug shortcut triggers: the debug alarm screen posts a local notification at a chosen moment whose body ends with
  a code in parentheses, as the sleep plan's shortcut triggers do, so a shortcut can be tried without moving a night.
  The codes (`D-1` to `D-6`, `DebugTriggerPlan` in CoreKit) and the identifier prefix `debugtrigger.` have a form no
  real trigger has, so no real shortcut reacts to them and a reconcile never removes them. The app bundles one signed
  shortcut per code (`Projects/App/Resources/DebugShortcuts`), whose filter is the body text of its own code, such as
  `(D-1)`, and hands it to Shortcuts like the sleep plan's.
- Reminders: the device plans them itself. `PlanDeviceReminders` (`shared/domain`) plans
  the 60 soonest reminders of the next seven days from the calendar timeline, the
  calendars, the notification preferences and the sleep plan that `LoadDeviceReminders`
  reads from the offline set (nothing for events and tasks while the `reminders` switch is
  off). They replace the scheduled local notifications whose identifier starts with
  `reminder.` whenever `AppNotifications` reconciles, which the silent push
  `kind: remindersResync` also triggers
  (`docs/adr/2026-12-04-mobile-plans-reminders-on-the-device-and-one-centre-reconciles-them.md`).
  The plan covers every tenant the person belongs to: `LoadDeviceReminders` also reads the calendar windows of each
  active space (`SpaceReminderCalendars`), an entry of a space carries the member's own alert and notification values and
  its `space_id`, a calendar whose `notify` is off rings nothing, and a space or window that cannot be read fails the plan
  so that the device keeps what it holds. A space the device loses triggers the reconcile that removes its reminders and
  alarms (`docs/adr/2026-12-19-mobile-plans-the-reminders-of-every-tenant-the-person-belongs-to.md`).
  The badge is the sum of the counts whose badge switch is on.
- Sleep alarms: every night of the sleep plan whose alarm is on rings a system alarm on
  its wake day while the plan is on. `PlanSleepAlarms` (`shared/domain`) decides which:
  the wake time of each night of the next seven mornings, read on the wall clock of the
  device's time zone, minus what has passed and what the device already holds, and it
  never cancels an alarm that is ringing. `SleepAlarmSync` (`shared/presentation`, on
  `DevicePushSDK`) reads the nights (`GET /api/sleep/nights`), runs one pass at a time and
  hands the decision to `DeviceAlarms` (`shared/core`), which CoreKit's
  `DeviceAlarmScheduler` implements with AlarmKit on iOS and iPadOS and as unsupported
  on macOS; `SleepAlarmLedger` (the user defaults) remembers which alarm is which ring.
  `AppNotifications` runs it when a scene shows its tabs or becomes active
  (`SleepAlarmUpkeep`) and on the silent push `kind: sleepResync`, and removes the alarms
  on sign-out. A plan that cannot be read keeps the alarms the device holds. The wake
  settings (the code switch and the codes), the Sleep Focus switch and the Shortcuts
  triggers are properties of the server's sleep settings, written through the shared
  ViewModels; the device's `WakeStorage` and `SleepModeOff` are copies that the sync and
  `AppNotifications` replace from the plan they read
  (`docs/adr/2026-12-15-mobile-the-server-holds-the-wake-settings-codes-and-shortcut-triggers.md`).
- Appearance and layout preferences: the light, dark or system appearance, the height of an hour of the day view and of a
  week of the month view, and the side and height of the Semp bubble are held per person on the server
  (`/api/app-preferences`). The screens keep reading and writing their `@AppStorage` keys (`AppPreferenceKeys`); the
  device's copy is `DefaultsAppPreferencesStorage`, and `AppPreferencesSync` (`shared/presentation`, on `DevicePushSDK`)
  writes the fields changed on this device and takes the server's value for the rest
  (`AppPreferencesRules`, `shared/domain`). `AppNotifications` runs it with every reconcile and a short while after a
  change of one of the keys, and forgets the copy on sign-out
  (`docs/adr/2026-12-15-mobile-appearance-and-layout-preferences-follow-the-person-through-the-server.md`).
- Task alarms: a task whose reminder is set to Alarm on its details (`alarm` and
  `notifications` on) rings a system alarm at its reminder's moment instead of a
  notification. `PlanTaskAlarms` (`shared/domain`) picks the 20 soonest from the
  device's reminder plan, and `TaskAlarmSync` (`shared/presentation`, on `DevicePushSDK`)
  rings them through the same `DeviceAlarms`, ledger (keys `task:`) and lock as the
  sleep alarms. Every reconcile of `AppNotifications` runs it first and leaves out the
  notifications of reminders whose alarm the device holds; a moved or renamed task rings
  anew (`docs/adr/2026-12-10-a-task-reminder-can-ring-as-an-alarm-on-the-device.md`).
- Taps: `invitation_id` opens the invitations sheet, `event_id` the event's
  Podrobnosti sheet, `task_id` (a task's reminder) the task's, all over the Calendar
  stack; with a `space_id` the item opens in that space (`NotificationTarget.Event` and `.Task` carry it). The target waits in `AppNotifications` until a signed-in scene takes it,
  and `NavigationContext.whenShown(_:route:)` waits for the Calendar stack to register.
  A `link_href` of `?page=project-invitations` (`NotificationTarget.ProjectInvitations`), of
  `?page=project&id=<project>&space=<space>` (`.Project`, only with both values) or of `?page=projects` (`.Projects`)
  opens on the iPhone and iPad the profile sheet with the waiting invitations, the page of that shared project, or the
  list of all projects, each on the Overview tab over whatever sheet was open; on the Mac `project-invitations` opens
  the settings page of the invitations, `project` opens the page of that shared project and `projects` the list of
  projects.
  A `link_href` with an `approvalRequestId` is a request of Semp that waits for approval
  (`NotificationTarget.Approval`, with the `space_id` when it belongs to a space): it opens in the Semp chat instead, on
  the approvals with that request on top (`SempRoute.approval`), over the page an open chat shows, unless the wake guard
  covers the window.

## Live updates

Each window follows what the server changes through one `WS /api/sync` connection,
`SyncSocket` (`shared/data`), on the window's `AuthenticatedApi`: the stored server and
bearer token, and a close with 4401 refuses the session it was opened with as a `401` does (below, "A refusal ends
only its own session"). It reconnects
after a drop with the web client's backoff (1 s floor, ceiling doubling to 30 s,
jittered) and raises every topic once after each successful connect. `item` and
`relation` frames raise the `SyncTopic` of their database's canonical key (read on each connect, below):
`calendars`, `events` and `tasks` raise
`CALENDAR`, `invitations` raises `INVITATIONS`, `mailboxes`, `folders` and `emails`
raise `MAIL_ACCOUNTS`; `mailThread` invalidation frames raise `MAIL_THREADS` and
`approvalRequest` ones `APPROVALS`, which the Semp badge of the Mac app's sidebar follows (`SempSDK.forWindow`). An `item` or `relation` frame of any
database but `mailboxes`, `folders`, `emails` and `threads`, and the invalidation frames of scope `doc`, `inboxCards`,
`overview` and `badgeCounts`, raise `ITEMS`, which `HomeSDK` merges into the window's `ItemChanges` as its `elsewhere`
flow: every screen that reloads after a write of its window reloads after such a change too, an open item reads its
page again in place, and an open note reads its page again in place, keeping the ids of the blocks the new version
leaves unchanged or changes in place (`docs/adr/2026-12-05-mobile-screens-that-follow-their-window-follow-item-changes-elsewhere.md`).
A change does not interrupt the read a screen names to `reloadOnChanges` as its `reading`: its answer is shown, and one
reload follows for all the changes told of meanwhile
(`docs/adr/2027-01-01-mobile-a-change-waits-for-the-read-under-way.md`, which names screens that do otherwise).
`notification` frames raise by kind: `calendar_invitation`
raises `INVITATIONS`, `mail_sync_error` and `mail_sync_stalled` raise `MAIL_ACCOUNTS`.
The socket follows every tenant of the person, each with a cursor of its own (the cursor of a space that is lost is
dropped, and those of another account are never sent). A connect reads them all with one request after the app modules,
`GET /api/sync/connect?since=…` (`SyncConnect`): the list of the spaces, which is applied as one read from
`GET /api/spaces` is (`SpaceMembership.refreshBy`), what each tenant changed since its cursor, and the database keys of
its schema. A tenant the answer could not read is caught up and asked for its schema on its own, and stays listed. The
short schema of the answer never replaces the kept `GET /api/schema`: the socket holds the schema version of each tenant
in memory and reads the full schema of one that is new to it in the background, after the topics are raised. Without a
readable answer, as from a server that has no such route, the connect reads the spaces list, then
`GET /api/sync/changes` (`/api/spaces/<id>/api/sync/changes` for a space) and `GET /api/schema` of each tenant.
A `spaces` frame (the list, a role in it or the invitations changed) reads the list of the spaces first, so what came
back or is lost is settled. It then reads, at the same time for all, what changed since its cursor in each listed space
of which the device keeps mail or a health record (`SyncPositions.catchUp`). A space keeps a health record when any kept
answer of it has an object whose mark `sharedRecord` is not `null`. The frame drops of that space's mail and health
records what the answer says, as a connect does (`dropMail`). A space that answers `reset` or has no cursor yet loses
all of both. Else it loses the mail the changes name and, when they name the `id` or `itemId` of an object with that
mark, every health record the device keeps of it: every kept answer that names one of those ids, and their page texts
and those of the pages their texts link, but for a text the server does not hold, as an answer does not say which record
a file or subpage is of (`purgeRecords`). A listed space that keeps neither is not read, and an answer of it on its way
is not kept. A read that fails drops nothing and keeps the cursor. The cursor is kept once the mail and records were
dropped, the kept answers were made stale and the sweep was told. The frame then makes every kept answer stale, replays
the queue, makes the warm-up due and raises every topic of the personal tenant and of each listed space; a list that
cannot be read is read again with the backoff of a reconnect. A `doc:moved` frame records the move
(`AuthenticatedApi.moved`), makes the answers of the tenant it left that name the item stale, raises the open note and
`ITEMS` in both tenants. `SyncSDK` offers three flows: `movedItems` (each item learned to be in another tenant, with
`everything` for a whole shared project that came back), `goneSpaces` (the projects the person lost, not one that came
back) and `goneItems` (each item of a space the server says is gone: a frame names it as deleted, or a read of the item
answers `404`, never `410`). After a connect the items given to `keepsNamesOf` are read with the items the device keeps
(`ItemSweep`, below). `LostSpacesModel` of CoreKit relays them on Apple; the Android app, which starts no socket,
follows none of them.
An item the server says is gone from a space leaves everything the device keeps of that space
(`OfflineStore.removeItem`, under one hold of the store's lock), on a frame that says the item was deleted and on a `404` of
`GET /api/items/:id` of a listed space, whoever sent it. The kept answers to requests about the item go; every other
kept answer of the space is corrected in place (`leftWithout`): the array elements that are the item and the fields
whose value is the item are taken out. A `seriesId` names an item only beside `kind: "event"`, the repeating Event: the
series of a task is no item. The fields directly in `properties` name none, whatever their key, so the `properties` of
an item are never taken for the gone one, and the `arguments` of an approval request are not looked into
(the `outcome` of a trace stays and loses only its `id` and `title`), in a list an element with no
item id of its own that names it as a task or a person goes too, while one with its own id stays and loses only that
reference and the name, and an answer that
still holds its id as a value is removed, but for the lists, the schema and the catalog; the trash list is not touched. A recording of a gone event loses its `displayName` and `suggestedName`
where they are the event's title, and an entry of a task's `sinceTime.log` in a list loses the event it names
(`withoutNamesOf`). The kept answers of the space turn stale as after a frame that names the item, so a name sent with
no id beside it is read again the next time its list is opened online.
The page goes by `losePage`, so a text the server never took is listed among the refused changes, the writes of the
item that wait stay queued and are refused by the replay, an answer of the space on its way is not kept, and the windows
and `keptMayHaveChanged` are told. An id the device made and the server does not have yet loses nothing. An item that
moved where the person can read it (`410 item_moved`, `doc:moved`, an answer naming another tenant) takes its page and
waiting writes along; it is then read once where it is, and only after that answer removed from the space it left, from
both tenants when the read is `404`. Without an answer the old copies stay and it is asked about again. What nobody
named is asked about after each connect and after a `spaces` frame, behind the screens (`ItemSweep`): the items the
catch-up names, or all the device keeps of a space whose changes it could not tell. The stale kept lists that show one
of them are read again together, the one kept last first, and each item no answer read since shows is then read once by
`GET /api/items/:id`; a read without a connection, a `5xx` or a `429` decides nothing and the item is asked about at the
next connect. An id counts as an item where `leftWithout` counts it: not the series of a task, not a value directly in
`properties`, not one in the `arguments` of an approval request. Items of a lost or returned project and mail the device
keeps as mail are not asked about; an item that only a relation names is asked about whatever its database. Health
records are asked about as other items are, and are dropped at once by the changes a connect or a `spaces` frame reads
of their space, as mail is.
Reads made inside `AuthenticatedApi.batched` (the warm-up's task lists, calendar windows and agenda page, and a shared
project's projects) go out together as `POST /api/batch-read` (`BatchedReads`), which takes a database query or facet
count, the timeline, agenda, reminders, search, habits, recordings and open approvals: they wait 20 ms or for 60 of them, and each answer comes back to its read, is kept under that read's own key and is handled as the
answer of a request of its own. An entry the server had no room for is asked once more; after a batch that cannot be
read, every read goes out alone. A frame with a `spaceId` makes
stale the kept answers and pages of that space only (`KeptChange.InSpace`; a `Naming` change without a space concerns the
personal answers only) and raises the topics of that space (`SyncChanges` keeps a revision per `Tenant` and topic, which
`SpaceContentSDK` follows for its space, and `changesOfSpaces(topic)` merges for the calendar screens, which reload on the
changes of every tenant and drop a lost space's items); a frame without one behaves as it does for the personal tenant. The `appModules`
frames and the app module switches are the personal tenant's.
A switch of an app module, which is an `appModules` frame (any device switched one on or off) or the window's own
successful `PATCH /api/app-modules`, drops what the window kept of the databases it closed or reopened
(`AuthenticatedApi.appModulesSwitched`, `docs/adr/2026-12-10-mobile-a-switch-of-an-app-module-empties-what-the-device-kept.md`).
The offline layer removes every answer it kept and the pages that hold no local text (`OfflineStore.clearAnswers`; the
queue, the pages with a local text and the person stay), and counts the switch in the same step, in the store that every
window of the process shares (`AuthenticatedApi.appModuleSwitches`), so each window's `HttpCollectionReads` reads the
schema again, also a window whose socket is stopped. For a frame this happens before the offline layer is told that a frame
arrived and before every topic is raised, and for the `PATCH` before the open screens are told of the write, so each
screen that reads again asks the server instead of a kept answer or a schema that may hold what is now closed; a read
that went out before the clear is not kept. The server does not replay frames, so every connect (a reconnect after a
drop, and the connect of a window that comes back to the foreground, which starts its stopped socket again) first reads
`GET /api/app-modules` from the server, past the offline layer's kept answer, for at most 5 seconds, and compares it
with the list the windows loaded (`LoadedAppModules`, kept per account in the `OfflineStore` next to the count, so one
list for every window of the process): a list that differs is applied as a frame is, before the offline layer is told of
the connect. The loaded list is the one the last connect read or the answer of a window's own successful `PATCH`, and it
is trusted only while no switch was applied anywhere in the process since (`appModuleSwitches` stamps it, with the count
its request went out under or, when its own apply is the only switch since, the count after it, and a list is never
stored over one stamped higher), so a connect after a frame applies a
switch once more, for all windows together, rather than miss one. A read that fails keeps the loaded list and drops
nothing. Every list that becomes the loaded one is also kept on the device, per account, next to the answers
(`KeptAppModules`), even when the window that read it ends meanwhile, and the first list a process loads is compared
with it: an app module the kept list has on and the list read has off applies the switch, so a switch made while the
app was not running is noticed for the app modules it
switched off (`docs/adr/2026-12-12-mobile-the-first-load-after-a-launch-compares-with-the-list-the-device-kept.md`).
A frame leaves the list kept saying that every app module may be on, as the answers read after it are under a list
nobody read, until the socket has read the list after the frame (`switchedByFrame`, which also applies the switch once
more) and the device keeps that one; the echo of the window's own switch is such a frame. A connect or a frame whose
read of the list failed reads it again, with the backoff of a reconnect, while the socket is up and no list is loaded or the
last read failed (`LoadedAppModules.needsRead`), and tells the windows when one succeeded (`SyncSocket`); what a
window kept in memory of a read made before the list (`HttpCollectionReads`' schema, which `LoadedAppModules.isLoaded`
stamps) is read again once the list is loaded, switch or not. Until the first list is
loaded the offline layer does not answer from what the device kept of a database an
app module owns (`UnloadedAppModules`: a read of such a database, or of an item in it, or the server's copy of its note
page, goes to the server alone) and
answers every other kept answer without what names one, as the server does for an app module that is off (the entries
of the catalog, the schema and the overview, the relation targets of an item, the related collections). A read that gets
no answer because the process has no connection, while no list is loaded, makes the list the device kept for the account
the loaded one (`KeptReads` in `OfflineLayer`), since the list can only be read with a connection, so a process that
starts offline shows the databases of the app modules that list has on and keeps the ones it has off hidden; the first
list read after the connection returns replaces it and applies a switch when it differs, and the windows are told. The databases
are the ones a `GET /api/databases` answer ever gave an app module as their owner; the device keeps their ids and keys
(`app-module-databases.json`), because the server's own catalog stops naming them once the app module is off. The app
modules settings follow the window's change events like every other screen, so they
read again, quietly, on that frame, after a connect and when the offline layer tells the windows that an answer read
again behind a kept one differs; they keep the value of a switch whose own write is under way. On Apple they are the
Modules page of the profile sheet (`AppModulesSettingsScreen` of the Account feature): a switch that goes on is sent at
once, one that goes off asks first, which is the feature ViewModel's own state and sends nothing until it is confirmed.
The profile reads its summary again, quietly, on the same events, so its trash count follows a switch.
`AuthenticatedApi.switchedOffAppModules` emits the app modules the loaded list has off, and the loaded list is stored
before the open screens are told to read again. A collection or an item that is showing a database an app module owns
(`AppModuleKey.owningDatabase`) finishes when its app module appears there: its state goes back to its start, one
`Close` effect is sent and the ViewModel closes (`ScreenViewModel.finish`). A screen that is still reading finishes when
its read answers: with data of a module that is reported off, or with not found for a module that went off after the
screen opened. A collection opened by its id, as the overview opens one, has no database key before its schema read
answers, so its target names the owning module (`CollectionTarget.ownerModuleId`, which the overview row carries) and an
open that found the database remembers it for a retry; an item knows its module from the key of the database the caller
expects it in. A collection also finishes when a quiet read of it finds the database gone; an item, as one deleted
elsewhere, sets `deleted` and sends `Close`. The page of an item has no app module of its own to name (the server hides
the page of an item an app module owns as not found, as for one that was deleted), so the note editor of a page finishes
on a read that finds the page gone only when an app module that owns databases was switched off since the editor
opened (`ScreenViewModel.anAppModuleWentOffSinceOpening`), whether it is the first read, a retry or a reread, and a page
found gone with no such switch stays as it was. On Apple the collection screen and the note editor dismiss themselves on that effect
and the item screen on `deleted`; a screen that another covers (the stack of a tab, or the own stack of an event's sheet,
holds more screens than it did when the screen appeared, `isCovered`) neither observes nor dismisses itself, so it leaves when it is revealed, and takes the
state of its shared ViewModel the moment it appears (`takeCurrentState` of the collection, item and note editor screens,
called from their `onAppear`) or, where it was never reported as gone, when its observer restarts, so it shows the state
of a screen that finished and not what it had when it was covered
(`docs/adr/2026-12-12-mobile-screens-of-an-app-module-leave-when-it-is-switched-off.md`).
The Recordings list and the Transcript, the two screens that are made of Transcripts alone, finish the same way when
`AppModuleKey.TRANSCRIPTS` is reported off (`RecordingsEffect.Close`, `TranscriptEffect.Close`; the list's poll and the
transcript's player stop with the closed ViewModel). Their app module is theirs while they show data, so one that opened
while Transcripts was already off keeps the failure of its read, and a read that answers after the report finishes it.
On Apple both observe with `observing(leavingWhen:)` and take the state of their model when they appear. The Recordings
screen leaves only while its recorder holds no take, no file on its way and no file that failed to upload
(`RecordingsViewModel.leaves(recorder:)`, `RecorderState.holdsATake`); until then it shows an empty list and the recorder
(`docs/adr/2026-12-13-mobile-the-recordings-and-transcript-screens-leave-when-transcripts-is-switched-off.md`).
While a recorder holds a take on the iPhone and iPad, the sheet of an event cannot be pulled down, and its buttons, an
attendee's name in it and the Back of the Recordings screen ask first. What the app closes by itself, also after the
person deleted the event, does not ask. The recorder of these screens follows its state for as long as it lives, not
from the screen's task, so that the question knows of a take while another screen covers the recorder's; its effects
stay in the screen's task.
Only the person throws a recording away. The device keeps each file before its upload starts (one it cannot keep is
uploaded all the same and goes with its screen), and a screen that goes closes the microphone, ends an upload under way
and leaves the kept file to `RecordingOutbox`, which sends it in the background to where it was made, or to the person's
own recordings when it was still being recorded in a shared project or the project takes it no more.
`RecorderAction.Leave` does the same for the Mac's `TakeCenter` at the end of a session
(`docs/adr/2027-01-01-mobile-only-the-person-throws-a-recording-away.md`).
A recording that the system or the device ends by itself, such as at a call, ends as Stop ends one: what was recorded is
kept and sent, and `RecorderState.interrupted` has the app say so once. The person starts another one. The app's own
sounds do not end it: a recording keeps the audio session of iOS for recording, in which the app also plays, whoever else
joins or leaves `AudioSessionConfiguration`.
A screen that stays open and only hides what belongs to an app module follows the other direction
(`docs/adr/2026-12-12-mobile-a-screen-that-hides-the-entry-points-of-an-app-module-follows-the-enabled-list.md`):
`AuthenticatedApi.enabledAppModules` emits the app modules the loaded list has on, and the empty set until a list is
loaded, so such an app module counts as off until then and appears within the one frame that switched it on, without a
restart (`followAppModule`, which the ViewModel of the screen calls with the module it hides things of). A connect or a
frame whose read of the list failed is read again by the sync socket until a read succeeds, so the flag does not stay
stale. Transcripts
(`AppModuleKey.TRANSCRIPTS`, wire key `transcripts`) is the first: while it is off the Overview has no Recordings row
(`OverviewState.transcriptsEnabled`), the Journal no "transcript ready" mark on an event
(`JournalState.transcriptsEnabled`), the status of Semp the generic icon on a transcription problem
(`SempStatusState.transcriptsEnabled`), and the page of an event neither suggestions, recordings nor recorder
(`MeetingState.transcriptsEnabled`). The page of an event does not read the suggestions and the recordings while the
flag is off, as the server answers not found to both and the page would fail as a whole, and it drops them from the
page, and stops reading the recordings that are still being processed, when the flag goes off. The page keeps the
recorder while it holds a take or a file (`MeetingState.showsRecorder(_:)`), so a take that is open when the flag goes off
can still be stopped or thrown away. Finance (`AppModuleKey.FINANCE`, wire key `finance`) is the second, and the first
that owns no database (`AppModuleKey.ownsDatabases` is `false`): while it is off the Overview has no Finance row
(`OverviewState.financeEnabled`), and no other screen follows its switch. None of the gates of an app module's
databases concern it: it has no database to close or to hold back offline, and the note editor, which receives its
switch like every other, ignores it (`ScreenViewModel.anAppModuleWentOffSinceOpening`), so a page that is not found
while only Finance went off was deleted and stays as it was. Its switch still counts as a switch of an app module for
what the device kept, which every switch empties. Habits (`AppModuleKey.HABITS`, wire key `habits`) is the third and
also owns no database: while it is off the Overview has no Habits row (`OverviewState.habitsEnabled`), the Podrobnosti
sheet of a task offers no habit switch and reads no habit (`ItemDetailsState.canTrackHabit`), the Tasks screen marks no
row and offers no habits filter (`TasksState.habitsEnabled`; a set filter is reset), and an open Habits screen ends
(`HabitsEffect.Close`, through `finishWhenSwitchedOff`). The habits themselves stay on the server.
A space serves the habits of its series too, and the sheet of a space reads and marks those under the person's own
switch.
App blocking (`AppModuleKey.APP_BLOCKING`, wire key `appBlocking`) is the fourth and also owns no database. It is the
pause before another app opens, started by a Shortcuts automation the person creates by hand ("App is opened", "Run
Immediately") around the Apple app's "Pause before opening an app" action. Its settings (`AppBlockingSettingsViewModel`:
landing page, wait, return window and `allowSkip`, which says whether the way on to the app is open during the wait, default
on, also when the server cannot be read) and its pauses live on the server; `AppBlockingSDK` also answers the headless calls
the action makes (`isEnabled`, `pauseSettings`, `startPause`, `endPause`, `wasOpenedRecently`), which never throw. While the app module is off the Apple app's Modules page offers no way to its settings
(`AppModulesSettingsState.appBlockingEnabled`, read from the list the switches show): on, tapping the module's row closes the profile sheet, shows the Overview and pushes
the settings page `AppBlockingSettingsScreen` onto its stack, as the row of the Overview does (`OverviewTarget.AppBlocking`,
shown while `OverviewState.appBlockingEnabled`); the open page ends (`AppBlockingSettingsEffect.Close`, through
`finishWhenSwitchedOff`) when the module is switched off, and `PauseBeforeAppIntent` answers
without opening anything. Android has no screen for it. On Apple the action is two
intents: `PauseBeforeAppIntent` (background; builds its own `HomeSDK` over the Keychain session, `SharedAppBlockingPauses`)
answers `ShowAppPauseIntent` (foreground, not discoverable) unless the module is off, the window of `PauseGrace` of that app, 8 seconds held only in
the memory of the process after a pause let the person through and used up by the first run that finds it, is open, or the
return window of that app is open. The return window is the server setting `returnMinutes` (0, the default, is off; the
choices are `AppBlockingRules.returnChoices`): for that many minutes after the person was let through to an app, opening it
again skips the pause, for known apps and for the manual action alike. It is asked of the server (`wasOpenedRecently(appKey)`,
answered from the pauses the server stamped when they ended as opened) because the background process that runs the intent
starts fresh and Alldots is ended by the system, so nothing in memory survives; the order of a run is the grace, the module
check, then the return window, so a run inside the grace costs no request and the window costs the settings read plus one
read of the pauses only while it is on. A pause is kept under the app key, the bundle id of the catalog entry that has the
name and otherwise the normalised name (`AppBlockingCatalog.appKey(forName:)`, carried in `AppPausePresenter.Session`), and
an app the catalog lacks is not paused by the catalog action, so it has no return window there. The recency compares the
server's stamp with the device clock, so a stamp up to 2 minutes ahead of the device still counts and a later one does not;
a check that fails answers false and the pause is shown. The 8 second grace stays in front of it as the free, requestless
answer to the run that opening the app starts. `ShowAppPauseIntent` starts the process's
`AppPausePresenter`, which the first active scene claims (`PauseChipHost`, above the tabs, hidden while the wake guard
covers the window): that scene selects the landing tab and shows `PauseStrip` over a `PauseTimer`. The strip is one full-width flat line (no inset, border or corner radius),
"Continue to <app>", whose background is the loader (an accent fill growing from the leading edge with no padding), and swiping it up dismisses it; the line is enabled
during the wait only when the session's `allowSkip` (read from `pauseSettings()` when the pause begins) is on, and always
once the wait is over, when it swells once with a success haptic. The pause is recorded once it ends: opened (the line, which
starts the grace window before the app opens) or resisted (the close button, or a minute idle after the wait). The shipped automation passes "Get Current App" to
`PauseCurrentAppIntent`, which looks the name up in the bundled `AppBlockingCatalog` (`Resources/AppBlockingCatalog.json`,
generated by `mobile/scripts/app-blocking-catalog/build.mjs`; names compared by one normalisation, NFD without marks,
lower case, letters and digits only) and answers `ShowAppPauseIntent` with the app's links, opened scheme first, then
universal link, else the person stays, or `ShowUnknownAppIntent` for a name the catalog lacks, which the first active scene
shows as `UnknownAppScreen` (`UnknownAppPresenter`); `PauseBeforeAppIntent` stays as the manual mechanism. The signed
`AppBlockingAutomatic.shortcut` and `AppBlockingManual.shortcut` (`mobile/scripts/app-blocking-shortcuts/generate.py`)
carry the trigger "App is opened" without apps and are added from the settings page through the app-injected file
closure of `AccountScreenFactory.appBlockingSettings`. The decision is in
`docs/adr/2026-12-18-mobile-app-blocking-pauses-through-a-shortcuts-automation.md`.

A write the server refuses with `403` and the error code `app_module_disabled`, because it names a database of a
switched-off app module (an upload of a recording while Transcripts is off), reads as `FailureKind.NOT_FOUND` and not
as `UNAUTHORIZED` (`ApiResponse.Failure.closedByAppModule`, applied by `ApiClient.send` and `ApiClient.upload`), so the
recorder says that the thing no longer exists and not that the person is signed out. The failure keeps its status `403`
and its body, which the queue replay and the offline layer key on, and every other `403` and every `401` keep their
kind; only a `401` ends a session
(`docs/adr/2026-12-13-mobile-a-403-app-module-disabled-reads-as-not-found.md`). The status of Semp reads its report
again, quietly, on every change event of its window (`reloadOnChanges`), so the transcription problem, the count, the
failing service and the resolved rows leave an open status when Transcripts goes off and return when it is on; a
quiet read that fails keeps the report on screen.

Frames within 300 ms of each other raise once. The topics are revisions of
`SyncChanges` (`shared/domain`), which `HomeSDK` shares with `CalendarSDK` and
`MailSDK`: the calendar reloads on `CALENDAR` and `INVITATIONS`, the calendars sheet on
`CALENDAR`, the invitations on `INVITATIONS`, and the mailboxes, the internet accounts
and an internet account on `MAIL_ACCOUNTS`, each quietly and not while its own read or write runs. The mail thread
list asks for its changes on `MAIL_THREADS` and `MAIL_ACCOUNTS` once they have been quiet for 500 ms, unless it shows
a search.

`HomeSDK.sync` starts and stops the socket. On Apple the app's `LiveUpdates` modifier
on the signed-in tabs of each scene calls `ScreenModelFactory.startLiveUpdates()`
whenever the scene's `scenePhase` is not `.background` and `stopLiveUpdates()` when it
becomes `.background` or the tabs disappear. The Android app starts no socket.

The socket brings what the server synced; asking the server to sync the calendars of
the internet accounts is `SyncAccountCalendars` (`shared/domain`). It sends
`POST /api/accounts/:id/calendars/sync` for every account with Calendars on and ignores
the answers: a failed sync shows as the account's calendar status. No request is dropped,
since the server coalesces requests close together into one pass (at most one per 15 s,
the later ones deferred to the window's end). Requests made while a round is under way,
from any calendar ViewModel of one `CalendarSDK`, wait for it and are sent together by
one more round. The calendar asks when
it opens and on each `Refresh` (the app back in front, the screen shown again), the
calendars sheet when it is pulled to refresh. A `CALENDAR` change never asks, so a sync
that changes something does not cause the next one.

## Mail history from the device

An IMAP account connected with a password on the accounts list then has its older history indexed from the device
(`docs/architecture/domain-mail-and-inbox.md`, "History upload from a native client"):

- `IndexMailHistory` (`shared/domain`) claims the mailbox's index-only folders, repeating a claim that leases nothing
  every 30 s for up to 20 minutes while the server still backfills its window. Over one IMAP connection it opens each
  leased folder read-only, skips one whose UIDVALIDITY is not the leased one, and walks it from the server's cursor
  down: a `UID SEARCH` per 2000 UIDs, a `UID FETCH` per 200 messages, uploads of at most 6 MiB of base64 each, every
  slice starting where the server's cursor is. A cursor the server reports elsewhere (`mail_history_range_stale`) is
  taken over; a FETCH response over 64 KiB ends the device's work on that folder just above it. The lease is renewed
  by claiming again with the same token every 4 minutes. The run ends on a lost lease, an unavailable mailbox or any
  failure of either server, and always releases the lease.
- `ImapClient` and its transport (`shared/data`) are a minimal read-only IMAP4rev1 client over implicit TLS on port
  993: Network.framework on Apple (`appleMain`), `javax.net.ssl` with `HTTPS` endpoint identification on the JVM and
  Android (`jvmAndAndroidMain`). Each untagged FETCH response is uploaded byte for byte as the server sent it.
  `HttpMailHistoryRepository` speaks the three `history-index` routes, which `AuthenticatedApi` does not announce as
  writes.
- `InternetAccountsViewModel` queues the login of each account it connected (`MailHistoryLogin`: host, user name,
  password; never stored) and indexes one account at a time in its `viewModelScope`; `historyIndexing` in its state
  says which account and how far (folders done of those leased, messages uploaded). A cleared ViewModel drops every
  login and releases the lease. The Apple accounts list shows it below the account's row
  (`internetAccounts.history.waiting`, `internetAccounts.history.progress`, identifier
  `internetAccounts.history.<accountId>`); Android has no accounts screen.

## Copy and localization

Shared state carries typed values only (phases, `FailureKind`, ordinals and ids),
never display text. Each platform renders them from its own resources, under the
same key:

- Android: resource name = key with `.` replaced by `_`, in `res/values/strings.xml`
  (English, the fallback) and `res/values-cs/strings.xml` of the module that
  renders it. The only key outside the table is `app_name`
  (`translatable="false"`).
- Apple: `Resources/Localizable.xcstrings` of the app, CoreKit, DesignSystem, HomeFeature
  and SettingsFeature, source language English, every key translated to Czech;
  read with `Text("key", bundle: .module)` or `String(localized:bundle:)` in the
  modules. Keys with arguments are formatted with `String(format:locale:)`, so the
  key stays the plain dotted name.

| Key | Android module | Apple module | English |
| --- | --- | --- | --- |
| `tab.home` | `android/app` | App | Home |
| `tab.settings` | `android/app` | App | Settings |
| `state.retry` | `android/core/ui` | DesignSystem | Try again |
| `home.title` | `android/feature/home` | HomeFeature | Home |
| `home.item.title` | `android/feature/home` | HomeFeature | Placeholder item `%1$d` (Apple `%lld`) |
| `home.empty` | `android/feature/home` | HomeFeature | There are no items yet. |
| `detail.title` | `android/feature/home` | HomeFeature | Item |
| `detail.description` | `android/feature/home` | HomeFeature | This screen shows one placeholder item. |
| `detail.notFound` | `android/feature/home` | HomeFeature | This item does not exist. |
| `detail.back` | `android/feature/home` | (none) | Back |
| `failure.unavailable` | `android/feature/home` | HomeFeature | The content is not available right now. |
| `failure.invalidData` | `android/feature/home` | HomeFeature | The content could not be read. |
| `failure.unexpected` | `android/feature/home` | HomeFeature | Something went wrong. |
| `settings.title` | `android/feature/settings` | SettingsFeature | Settings |
| `settings.row.about` | `android/feature/settings` | SettingsFeature | About |
| `about.title` | `android/feature/settings` | SettingsFeature | About Alldots |
| `about.description` | `android/feature/settings` | SettingsFeature | This app is a placeholder for the screens to come. |
| `about.version` | `android/feature/settings` | SettingsFeature | Version `%1$s (%2$s)` (Apple `%1$@ (%2$@)`) |
| `about.done` | `android/feature/settings` | SettingsFeature | Done |

`detail.back` is the content description of Android's top-bar back arrow; Apple
uses the system back button and has no such string. The Czech texts are in each
`values-cs/strings.xml` and in the catalogs' `cs` localizations.

- A failure maps `UNAVAILABLE` to `failure.unavailable`, `INVALID_DATA` to
  `failure.invalidData` and no kind to `failure.unexpected`, on the Home and the
  Detail screen: `failureMessage(failure)` in
  `android/feature/home/.../presentation/FailureMessage.kt`,
  `FailureKind.message(for:)` in
  `apple/Modules/Features/Home/Sources/Extensions/FailureKind+Message.swift`.
- An item's title is `home.item.title` with its ordinal.
- About shows `about.version` with the app's version name and build number:
  `AboutSheet` passes `BuildConfig.VERSION_NAME` and `BuildConfig.VERSION_CODE`
  into `AboutScreenLayout`, and `AppComposition` reads `CFBundleShortVersionString`
  and `CFBundleVersion` from `Bundle.main` for `SettingsScreenFactory.about`.
- Android packages only the `en` and `cs` translations, its libraries' included
  (`localeFilters`); the Apple app declares `CFBundleDevelopmentRegion` `en` and
  `CFBundleLocalizations` `en`, `cs`. Android lint (`warningsAsErrors`) fails on an
  untranslated or unused string.

## Test identifiers

Android `testTag` values equal Apple `accessibilityIdentifier` values. Each module
declares its own in one place.

| Identifier | Element | Android | Apple |
| --- | --- | --- | --- |
| `tab.home`, `tab.settings` | the tab items | `AppTestTags` (`android/app`) | `AppIdentifiers` (`apple/Projects/App`), on `Tab(...)` |
| `home.screen` | the Home screen | `HomeTestTags` | `HomeIdentifiers` |
| `home.item.<id>`, e.g. `home.item.item-1` | a list row | `HomeTestTags.HOME_ITEM_PREFIX` | `HomeIdentifiers.itemPrefix` |
| `detail.screen` | the detail screen | `HomeTestTags` | `HomeIdentifiers` |
| `detail.title` | the item's title on the detail | `HomeTestTags` | `HomeIdentifiers` |
| `detail.back` | the top-bar back arrow | `HomeTestTags` | none: the system back button (documented in `HomeIdentifiers`) |
| `settings.screen` | the Settings screen | `SettingsTestTags` | `SettingsIdentifiers` |
| `settings.row.about` | the About row | `SettingsTestTags` | `SettingsIdentifiers` |
| `about.screen` | the About content | `SettingsTestTags` | `SettingsIdentifiers` |
| `about.done` | the Done button | `SettingsTestTags` | `SettingsIdentifiers` |
| `state.loading`, `state.message`, `state.retry` | `StatusView` while it loads (an empty space), its empty or failure message, and its retry button | `StatusTestTags` (`android/core/ui`) | `StatusIdentifiers` (DesignSystem) |

Android sets `testTagsAsResourceId` on the scene's `Scaffold` and on `AboutSheet`
(a window of its own), so UIAutomator sees the tags as resource ids. The Apple
screens mark their container with `.accessibilityElement(children: .contain)`, so
the screen identifier does not hide the identifiers inside it. Android's
`SmokeFlowTest` and Apple's `SmokeFlowTests` (`AlldotsUITests`, which compiles
`AppIdentifiers.swift`, `HomeIdentifiers.swift` and `SettingsIdentifiers.swift`)
find the elements by these values.

## Tests

| Kind | Where | Command | Covers |
| --- | --- | --- | --- |
| Kotlin common tests | `shared/*/src/commonTest` (`shared/core` has none) | `sharedJvmTest` on the JVM; `sharedAppleTest` natively on macOS, and with `-Pmobile.iosSimulatorId=<UDID>` also on that iOS simulator | the use cases, the in-memory repository, every ViewModel branch (content, empty, expected and unexpected failure, retry, not found, effects, `close()` cancelling work, a superseded or closed load that answers late never publishing, clearing the owning `ViewModelStore` without `close()`), `ScreenViewModel` effect buffering, `HomeSDK` |
| Android unit tests | `android/app/src/test`, `android/core/ui/src/test`, `android/feature/*/src/test` | `androidUnitTest` | the `SceneNavigation` queue and its saved state, including the values it drops; command encoding; `CollectEffects` delivery on a simulated main looper; router effect mapping; failure messages |
| Android instrumented tests | `android/app/src/androidTest/kotlin/cz/alldots/app/` (`SmokeFlowTest`, `HomeStackTest`, `LaunchIntentTest`) | `connectedDebugAndroidTest` on a device | the app on the real SDK: list, detail and back; a detail over another item's detail; ids such as `"null"`; Settings, About with the version, and Done; a Home command right after recreation with Settings selected; every item id reaching its detail entry unchanged; a launch with extras named like the saved keys, with Navigation's deep-link extras to the detail (without arguments, with a `String` or an `Int` `itemId`, without the `itemId`, as `deepLinkExtras`, in a `FLAG_ACTIVITY_NEW_TASK` launch) or with a data URI, and a new intent with deep-link extras and a data URI delivered to the running activity with `FLAG_ACTIVITY_SINGLE_TOP`, each showing the Home list without a detail or a crash, with the activity handing none of it on (`LaunchIntentTest`, which reads the graph and destination ids from the real Home graph) |
| Swift unit tests | `apple/Modules/Core/*/Tests`, `apple/Modules/Features/*/Tests`, `apple/Projects/App/Tests` | the `Alldots` scheme's test action, on an iOS simulator; `CoreKitTests`, `DesignSystemTests` and `ItemMovesTests` also in the `AlldotsMac` scheme on macOS | `CoreKitTests`: every mapping branch of the bridges over Kotlin values (`SharedMappingTests`), the bridges over the real Kotlin ViewModels (`SharedScreenModelTests`), and `EffectQueue`; `DesignSystemTests` and `NoteEditorTests`: the shared components and the note editor; one `<Feature>FeatureTests` bundle per module under `Modules/Features` (`AccountFeatureTests` to `TasksFeatureTests`): the feature ViewModels over `ScriptedScreenModel`, failure messages and the screens' own logic; `AlldotsTests`: the routers and `NavigationContext` over a `StackSpy` and over a real root `Navigator` (`NavigationTests` and the per-area navigation tests), the real `AppScene` in a window, where each tab's router pushes onto its own stack and presents its sheets (`AppSceneNavigationTests`), and a closed scene releasing its composition (`SceneLifetimeTests`) |
| Swift unit tests of the Mac app | `apple/Modules/Mac/*/Tests`, `apple/Projects/MacApp/Tests` | the `AlldotsMac` scheme's test action, on macOS through `scripts/mac-tests` | one `<Name>Tests` bundle per module (`MacKitTests`, `MacShellTests`, `MacNotesTests`, `MacSettingsTests`, …): the pages over `ScriptedScreenModelFactory`, the shell, the note editor and their own logic; `AlldotsMacTests`: the windows, the menu, the navigation and the entitlements of the app |
| Apple UI tests | `apple/Projects/App/UITests` (`SmokeFlowTests`) | the `AlldotsUITests` scheme's test action, on an iOS simulator only, against the test server `check-changed.mjs` and `verify` start | the installed app driven by XCUITest through the test identifiers above, as Android's `SmokeFlowTest` does: list to detail (the title of the tapped row) and Back, then another detail that shows its content; Settings, the About sheet with the version and build, and Done; each tab keeping its own stack across a tab switch |

The Kotlin common tests share `FakeRepository` (whose `Behavior.Late` answers only
after a gate opens, also after its caller was cancelled), `MainDispatcherTest` and
`ViewModelStore.provide { }`, which creates a ViewModel in a real `ViewModelStore`
as Android does, from
`shared/presentation/src/commonTest/.../PresentationTestSupport.kt`. Every Swift
unit test bundle is hosted in an app that embeds `SharedSDK` (`TEST_HOST`): the
iPhone app's bundles in its `Alldots.app`, the Mac app's in the Mac's, and those of the
core modules in the one of the platform they run on. Only the bundles of the apps
themselves, `AlldotsTests` and `AlldotsMacTests`, link against the app executable
(`BUNDLE_LOADER`). `AlldotsUITests` is not hosted: it launches the app it depends
on (`appUnderTest` `Alldots` in the policy) and runs on iOS only; the windows, the
menu and the navigation of the Mac app are tested in process (`MacWindowsTests`,
`MacMainMenuTests`, `MacShellTests`). detekt (`detektAll`), Android
lint (`:android:app:lintDebug`) and SwiftLint (`swiftlint lint --strict` in
`apple/`, version 0.65.1 pinned by `swiftlint_version` in `apple/.swiftlint.yml`)
check the code statically. `scripts/verify` runs all of it
([verify.md](verify.md)).

### The launch environment of Debug builds

A Debug build reads a few environment variables at launch (`UITestLaunch` in CoreKit) so that tests run
against a server and a session they own; a Release build never reads them, because the reading code is
compiled under `#if DEBUG` and `UITestLaunch.current` is empty there. A value that does not parse leaves
the app on its stored choice.

| Variable | Effect |
| --- | --- |
| `ALLDOTS_UI_TEST_SERVER_URL`, `ALLDOTS_UI_TEST_EMAIL`, `ALLDOTS_UI_TEST_PASSWORD`, all three | The Keychain's stored session is ended before the app reads it, the app uses that server and signs in with those credentials, as a preview build does with its preview backend (`PreviewSupport`). The URL must be `http://127.0.0.1:<port>` or `http://localhost:<port>`; any other URL, or a missing or empty value, ignores all three. |
| `ALLDOTS_UI_TEST_SIGNED_OUT=1` | The stored session is ended, and nothing signs in, so that the app shows the sign-in form. |
| `ALLDOTS_UNIT_TEST_HOST=1` | The process keeps session, server choice and offline data in memory (`SharedScreenModelFactory.SessionStore.memory`). The test action of the `Alldots` scheme sets it, so the app that hosts the unit tests restores no stored session, starts no preview and opens no sync socket; the app run outside the test action does not. |

The UI tests pass the first two sets to the app they launch (`launchSignedIn()` and `launchSignedOut()` in
`apple/Projects/App/UITests/AppLaunch.swift`), reading the server's values from their own environment, which
`check-changed.mjs` and `verify` fill from the test server (`ui-test-server.mjs`, [verify.md](verify.md)). The
Info.plist of a Debug build of either app allows plain HTTP to the local network (`NSAllowsLocalNetworking`), which a
build phase of the app target (`AlldotsProject.localNetworkingInDebugScript`) adds to the built plist; the Release plist
is the one `Project.swift` declares.

## iOS and macOS

The iPhone and iPad app (`Projects/App`, `Modules/Features/*`, `NoteEditor`) and the
[Mac app](#the-mac-app) (`Projects/MacApp`, `Modules/Mac/*`) are two apps with the same
names and bundle ids. CoreKit, DesignSystem, Dependencies and ItemMoves build for both. The
targets of the iPhone app build for iOS only: an `#if os(macOS)` branch still in one of
them is compiled by no target. These are the larger places where the core modules
differ between the two platforms or where an app does something only its platform has:

| Where | What differs |
| --- | --- |
| `apple/Modules/Core/DesignSystem/Sources/View+InlineNavigationTitle.swift` | `inlineNavigationTitle()` applies `navigationBarTitleDisplayMode(.inline)` on iOS and nothing on macOS. The iPhone app's pushed screens use it |
| `apple/Modules/Core/DesignSystem/Sources/View+ListRowButton.swift` | `listRowButton()` keeps the system style on iOS, where a `Button` in a `List` already is a whole-row action that highlights when tapped, and applies the private `ListRowButtonStyle` on macOS, where a list keeps the bordered push button that reacts only on its capsule: the label leading-aligned across the row's full width (`.frame(maxWidth: .infinity, alignment: .leading)`), `.contentShape(Rectangle())` so the whole row reacts to a click, and `Theme.Opacity.pressed` while pressed. The button stays a button for accessibility on both. The iPhone app's list rows that are a `Button` use it; the Mac app's rows have their own styles in MacKit |
| `apple/Projects/App/Tests/Support/SceneWindow.swift` | the window helper of the app's tests: it hosts a view in a `UIWindow` of the app's `UIWindowScene`, with UIKit types reached through `import SwiftUI` only, and reads what the window shows: `stackTitle`, `presentsSheet`, `sheetTitle` and `brightness()` |
| `apple/Tuist/ProjectDescriptionHelpers/AlldotsProject.swift` | `TEST_HOST` is `Alldots.app/Alldots` on iOS and, through `TEST_HOST[sdk=macosx*]`, `Alldots.app/Contents/MacOS/Alldots` on macOS |
| `apple/Projects/App/Project.swift`, `apple/Projects/MacApp/Project.swift` | The Mac app signs with `apple/Projects/MacApp/Entitlements/AlldotsMac.entitlements` (the App Sandbox) in Debug and `AlldotsMac-Release.entitlements` (the same plus Associated Domains and Sign in with Apple) in Release; `CODE_SIGN_ENTITLEMENTS[sdk=iphone*]` applies `Alldots-iOS.entitlements` (`aps-environment`: `development` in Debug, `production` in Release, from `ALLDOTS_APS_ENVIRONMENT`) to the iOS app; `AlldotsApnsEnvironment` in the plist (`sandbox` or `production`) is the environment the device token is registered for. `CFBundleURLTypes` registers the scheme `alldots`, which a Google or Microsoft sign-in returns to (`alldots://oauth`): the Account feature's `BrowserSignIn` opens the provider's page with SwiftUI's `webAuthenticationSession` (`ASWebAuthenticationSession`), which catches that address itself. `Alldots-iOS.entitlements` and `AlldotsMac-Release.entitlements` declare `com.apple.developer.associated-domains` with `applinks:alldots.app`; the macOS Debug file does not, because on macOS that entitlement needs a provisioning profile and the Debug build and its tests are signed ad hoc; the one URL a scene reads (`onOpenURL` and `onContinueUserActivity` in `PasswordResetLinks`) is a password-reset link of alldots.app, parsed strictly by `PasswordResetLink` into the "Set a new password" sheet, and every other URL is ignored (`docs/adr/2026-11-28-the-apple-app-opens-one-universal-link-for-password-resets.md`). |
| `apple/Projects/App/Sources/AlldotsApp.swift`, `apple/Projects/App/Sources/Notifications/AppDelegate.swift` | only iOS registers for remote notifications, and an iOS app receives its APNs token and its silent pushes only through an application delegate, which `AlldotsApp` adopts with `UIApplicationDelegateAdaptor`. `AppDelegate` reaches the UIKit types through `import SwiftUI`, imports no UIKit and hands everything to `AppNotifications`. The Mac app registers no push token; it shows local reminders, the badge and notification taps through its own `MacNotifications` ([The Mac app](#the-mac-app)), over the same `NotificationCenterDelegate` and `LocalNotificationCenter` |
| `apple/Projects/App/Resources/LaunchScreen.storyboard`, `apple/Projects/App/Sources/Launch/` | the launch screen, iOS only. The system shows the storyboard: the paper, its grain and the gold dot of the logo, all images of `Launch.xcassets`, because a storyboard computes nothing. Each image has a light and a dark variant, and both the storyboard and the cover show the one of the device's appearance, even when the person chose the other one in the app: the system draws the storyboard before the app runs, and the cover must continue it unchanged. `LaunchCover` reads the device's appearance from the window scene's `UIScreen`, reached through `import SwiftUI`, because SwiftUI's `colorScheme` and the scene's own traits both follow the app's setting. The system shows a black screen instead of a storyboard whose image views hold more than 25 MB of decoded pixels together (`Estimated size … is over limit` in the log of `splashboardd`). In each new window `launchCover(over:)` covers `AppScene` with the same picture, plays the logo's animation on them (`LaunchLogo`, a function of the time in `LaunchTimeline`) and uncovers the app, which is built underneath; the finished logo waits while `SessionGate` restores the session. The grain is DesignSystem's `PaperGrain`, which the sign-in screen has too: the cover draws it, and the storyboard shows it as `LaunchGrain`, a tile that the asset catalog repeats, under `LaunchPaperVeil`, the paper once more with an opacity from 0 at the top to 0.65 at the bottom, which weakens the grain downwards as `PaperGrain`'s mask does. `LaunchScreenTests` compares the storyboard with the first frame of the cover. The images repeat the colours of DesignSystem's `PaperPattern`, and the letter and the dot those of `AppIcon.icon`, so a change of either is made here too. When the first screen shows DesignSystem's `AppWordmark`, as the sign-in does, and Reduce Motion is off, the logo of the cover turns into it: the letters come out of the logo in the middle of the window and the wordmark goes to its place. The marks of both are one matched geometry (`matchedGeometryEffect` in the namespace of `LaunchLogoLink`), and the screen's wordmark, invisible until then, takes over; a screen needs nothing but the wordmark for it. When the content has Semp's button in its tab bar (`landsLaunchDot(_:)`, on an iPhone once someone is signed in) and Reduce Motion is off, the letter fades out and the gold dot turns into the dot of that button: `SempDock.slot` has the button's frame, which the cover waits for, for a moment at most, until it stays where it is, `LaunchDot` flies there, and `SempButtonIcon` keeps the button empty until it arrives. When someone signs in later, `SignInDot` takes the dot of the sign-in screen's wordmark (`AppWordmarkDotKey`) to the button the same way, while `SessionGate` fades the two screens into each other. A sign-out during that fade still gets a sign-in screen of its own, because the tasks of that screen clear up after the session that ended. In every other case the logo fades out in the middle of the window. The diameter of the button's dot is measured from the tab bar and written in `SempButtonIcon`, because the tab bar tells it to nobody. The cover is below the wake guard, so an alarm shows at once, and Semp's bubble steps aside for it. On macOS, which has no launch screen, the modifier does nothing |
| `apple/Modules/Features/Calendar/Sources/Layers/PresentationLayer/Components/CalendarDragSource.swift`, `CalendarPinchSource.swift`, `CalendarVerticalPinch.swift`, `CalendarNewEventSource.swift`, `CalendarLayerHost.swift`, `CalendarZoomAnimator.swift`, `CalendarNativeChoreography.swift`, `CalendarZoomParts.swift`, `CalendarZoomMotion.swift`, `CalendarPagerMover.swift`, `CalendarLayerMorph.swift`, `CalendarMonthGrid.swift`, `CalendarMonthGridView.swift`, `CalendarMonthGridView+Zoom.swift`, `CalendarMonthDayCell.swift` | the calendar's iOS-only UIKit, reached through `import SwiftUI`, each where SwiftUI has no API for the behavior: on iOS a held event or task lifts into a `UIDragInteraction` on the view that holds the day, whose preview shows no card over the day (the item's own block follows the finger there) and the item's card away from it and in other apps, which `draggable` cannot change during a drag; and the timeline's zoom reads its two fingers with a `UIPinchGestureRecognizer`, which begins only with two touches, so one finger scrolls, turns days and lifts items as before. A long press on an empty place of the day holds a new event through a `UILongPressGestureRecognizer`, because SwiftUI's long press tells neither where it began nor where the finger goes afterwards. A change between the calendar's year, month and day is moved by Core Animation on iOS, because SwiftUI animates a view from the main thread frame by frame and stalls while the incoming zoom is laid out, and gives a view no layer of its own to animate: `CalendarLayerHost.swift` hosts each zoom in a `UIHostingController` of its own, laid out in the zoom space's safe area, with a canvas view over them; `CalendarZoomAnimator.swift` pictures the views with `resizableSnapshotView` (the day without its header and the header alone, through `CalendarDayParts`), lets SwiftUI make the change without an animation and moves the pictures with `CASpringAnimation`s, in the looks `CalendarZoomTransition` describes. A change between a month and a day pictures the month in its title, weekday initials, rows above the selected day's row, that row and the rows below, and the day in its glass, weekday initials, numbers, date with the all-day row and timeline, and gives each part its own `CAKeyframeAnimation` of opacity and position, sampled at sixty frames a second from the courses measured on the system Calendar's change (`CalendarNativeChoreography.swift`). A move of the day pager from one day or week to another is played by Core Animation on iOS for the same reason: `CalendarPagerMover.swift` finds the `UIScrollView` under the pager's SwiftUI `ScrollView`, sets it to the target at once and carries its bounds there with a `CAKeyframeAnimation` sampled from the pager's curve, reporting the drawn offset to the views that ride with the pages; the pages stay SwiftUI. The month view's weeks are a UIKit grid on iOS, because its two-finger zoom resizes every week in every frame, which SwiftUI lays out again on the main thread: `CalendarMonthGridView.swift` and `CalendarMonthGridView+Zoom.swift` lay the months out by hand from the height of a week and keep the point under the fingers in place, `CalendarMonthDayCell.swift` draws a day as `CalendarMonthCell` does, `CalendarLayerMorph.swift` carries the layers to the new layout with additive `CASpringAnimation`s when the fingers lift or a day's arrangement changes, and `CalendarMonthGrid.swift` shows the grid in SwiftUI. No other module uses UIKit besides the NoteEditor's `NoteKeyboardHold.swift` below, the Journal's files above and DesignSystem's `View+RowGestures.swift`, `View+ShakeToUndo.swift`, `Theme.swift`, `PresentationLayer.swift`, `DocumentScanner.swift`, `MessageComposer.swift` and `TrailingBarItemsBridge.swift` and the volume hold below (`review-rules/tasks/apple-multiplatform.md` item 6); the app target's Semp files and `UndoWindowReader.swift` below use it too |
| `apple/Modules/Features/Journal/Sources/Layers/PresentationLayer/Components/JournalAxisCellView.swift`, `JournalAxisRowScroll.swift`, `JournalAxisUIView.swift`, `JournalAxisUIView+Motion.swift`, `JournalPagerHost.swift` | the diary's time axis and page pager on iOS, UIKit reached through `import SwiftUI`, because SwiftUI animates a view's offset from the main thread frame by frame and stalls while the incoming page is laid out. The axis's year, month and day rows are `UIScrollView`s with recycled cell views that share one position; a tap, the Today button or a page swipe moves them with one `CAKeyframeAnimation` of `bounds.origin.x` per row, sampled from a critically damped spring and played by the render server, and a touch on a row catches the move where it is drawn. `JournalPagerHost.swift` hosts each of the pager's three slots in a `UIHostingController` of its own, so that only the page in view is read by accessibility, and moves them as one through the sublayer transform of the view that holds them, which the finger sets and a turn plays with a `CASpringAnimation`; a touch catches a turn under way and the finger goes on from there. |
| `apple/Modules/Core/DesignSystem/Sources/View+RowGestures.swift` | the row gestures `sidewaysDrag(in:isEnabled:_:)` and `holdAndDrag(in:duration:isEnabled:began:_:)`, with UIKit types reached through `import SwiftUI`, where SwiftUI has no gesture for them: on iOS a SwiftUI drag inside a scroll view takes the scroll's touches too, so `SidewaysPan`, a `UIGestureRecognizerRepresentable` over a `UIPanGestureRecognizer`, begins only when the finger first goes sideways, makes the pan of the enclosing `UIScrollView` wait for it to fail (`SidewaysDelegate`) and sets that scroll view's `isScrollEnabled` to false until the pan ends; `HoldPress` is a `UILongPressGestureRecognizer` that keeps reporting where the finger goes after the hold began, which SwiftUI's long press does not. On macOS the same modifiers are a SwiftUI `DragGesture` and a `LongPressGesture` sequenced before a `DragGesture`. The NoteEditor's `NoteBlockSlot` and the Journal's `JournalPageTurn` use them |
| `apple/Modules/Core/DesignSystem/Sources/Theme.swift` | `Color(light:dark:)` and the grouped backgrounds, where SwiftUI has no code-defined colour that follows the appearance: on iOS a `UIColor` with a dynamic provider and the system grouped background colours, on macOS an `NSColor` with an appearance provider and the window and control background colours, each reached through `import SwiftUI` and wrapped in `#if os(iOS)` |
| `apple/Modules/Core/NoteEditor/Sources/NoteKeyboardHold.swift` | the keyboard held between the note's lines, iOS only, with UIKit types reached through `import SwiftUI`: the note edits one block in one `TextEditor` and replaces it when editing moves to another block, and SwiftUI has no way to keep the keyboard up while no editor has the focus. `NoteKeyboardHoldField` is a 1 by 1 invisible `UIViewRepresentable` over a `UITextField` behind the screen; `NoteKeyboardHold.holdForMove()` makes it the first responder just before editing moves, its `UITextFieldDelegate` refuses to resign while it holds, and the next editor's `takeFocus()` lets go so that the focus passes straight from the field to the editor (at most 600 milliseconds later it resigns on its own). The Mac app's note editor is its own module, `MacNotes` |
| `apple/Modules/Core/DesignSystem/Sources/View+ShakeToUndo.swift`, `apple/Projects/App/Sources/UndoWindowReader.swift` | the shake that takes back the last change, iOS only, with UIKit types reached through `import SwiftUI` (`docs/adr/2026-12-17-mobile-one-session-undo-center-bridged-to-the-native-undo-manager.md`). UIKit hands a shake to the first responder and a SwiftUI screen has none, so `shakesToUndo()` keeps an invisible `UIViewRepresentable` first responder behind the screen, which takes the responder back when a `UITextField` or `UITextView` ends its editing, unless another has begun editing by then (an editor that took the focus as another let it go keeps it and its keyboard). On macOS the modifier does nothing. `UndoBridge` in the iPhone app's target applies it to the scene. What it registers belongs to the `UndoRegistrar` of the window's `AppComposition`, which follows the keyboard only inside its own scene, takes its entries out of every undo manager before it goes, and is emptied with the window's undo manager when `AppScene` clears up after a session. It takes the changes as they are stored also without signed-in content, and leaves out those told between that clearing and the content of the next session. `apple/Projects/App/Sources/UndoWindowReader.swift`, iOS only, is a `UIViewRepresentable` that tells it the window the content is in, which SwiftUI has no value for; the Mac app takes a change back with the Edit menu and ⌘Z (`MacUndo`) |
| `apple/Modules/Core/DesignSystem/Sources/PresentationLayer.swift`, `apple/Projects/App/Sources/Semp/SempDockProbe.swift`, `SempLayerWindow.swift`, `SempLayer.swift`, `SempPresentation.swift` | the Semp bubble on iOS (`docs/adr/2026-11-27-semp-docks-in-the-tab-bar-and-floats-over-every-presentation.md`), with UIKit types reached through `import SwiftUI`, each where SwiftUI has no API: `PresentationLayer` reads the root controller of the presentation a drop target is on, through a zero-size view behind it, and the one on top at a point, through the window's hit test; `SempDockProbe` reads the frame of the prominent tab's button in the window's `UITabBarController` and whether a touch at its middle reaches the tab bar, ten times a second; `SempLayerWindow` holds the bubble and the chat in a window over every presentation of the scene and lets through every touch away from the bubble; `SempLayer` is that window's SwiftUI content, iOS-only for its zoom transition and the keyboard's notifications; `SempChatCard` in the same folder, without UIKit, shows the chat as a card of Liquid Glass just inside the display, its corners concentric with the display's; `SempPresentation` puts that layer over the scene. The Mac app shows Semp in a panel of its window |
| `apple/Modules/Core/CoreKit/Sources/Device/MediaPlayerVolume.swift` | the iOS-only volume hold of the wake guard, in CoreKit and wrapped whole in `#if os(iOS)`: iOS has no API that sets the system volume, so a hidden `MPVolumeView` hosts the slider whose value moves it, reached through `import MediaPlayer` (the one file that imports it, `docs/adr/2026-11-26-the-wake-guard-holds-the-volume-up-with-undocumented-uikit-internals.md`). `VolumeHold.swift` holds the platform-neutral part, and `DeviceVolumeHold` shows nothing on macOS, where there is no volume to hold |
| `apple/Modules/Core/DesignSystem/Sources/DocumentScanner.swift`, `ScanDocument.swift`, `View+DocumentScanner.swift` | the system document scanner, iOS only: `DocumentScanner.swift`, wrapped whole in `#if os(iOS)`, is the app's first UIKit view controller, a `UIViewControllerRepresentable` over VisionKit's `VNDocumentCameraViewController`, which SwiftUI has no view for, reached through `import SwiftUI` and the one file that imports `VisionKit` (`docs/adr/2026-11-27-the-document-scanner-is-the-one-uikit-view-controller-of-the-apple-app.md`). It sits in DesignSystem so that both the app and a feature can show it, and reports the scanned pages, a cancel or a failure through closures. `ScanDocument` makes the pages one PDF with PDFKit (`Scan YYYY-MM-DD HH-mm.pdf`, `application/pdf`) and answers `isScannerSupported`, false on macOS and wherever VisionKit has no scanner. `documentScanner(isPresented:onFinish:onFail:)` shows it full screen on iOS and nothing on macOS. Two places show it: for `ScanIntoInboxIntent`, which `AddToInboxIntent` opens when Scan is picked as the type, `ScanPresenter` in `apple/Projects/App/Sources/Intents/` (one per process) holds the request and writes the finished scan and `ScanPresentation` shows the scanner over the one active scene that claims it; in the diary, the Journal feature's `JournalCaptureRow` offers Scan document in its attachment menu when `isScannerSupported` and attaches the PDF with source camera, as a picked file is attached |
| `apple/Modules/Core/DesignSystem/Sources/CameraPicker.swift`, `View+CameraCapture.swift` | the system camera for a photo attached to a chat, iOS only: `CameraPicker.swift` is wrapped whole in `#if os(iOS)`, and `View+CameraCapture.swift` declares `cameraCapture(isPresented:onPhoto:)` on every platform and shows nothing on macOS. `CameraPicker` is a `UIViewControllerRepresentable` over `UIImagePickerController`, reached through `import SwiftUI`, because SwiftUI has no view that takes a photo |
| `apple/Modules/Core/NoteEditor/Sources/NoteReviewReveal.swift` | the scroll to the first change of a reply in a note that stands inside another screen's scroll view, iOS only and wrapped whole in `#if os(iOS)`: a `UIViewRepresentable`, reached through `import SwiftUI`, finds the `UIScrollView` around it, because SwiftUI's `ScrollViewReader` scrolls only a scroll view the note itself owns |
| `apple/Modules/Core/DesignSystem/Sources/MessageComposer.swift`, `View+MessageComposer.swift` | the system message composer, iOS only: `MessageComposer.swift`, wrapped whole in `#if os(iOS)`, is the app's second UIKit view controller, a `UIViewControllerRepresentable` over MessageUI's `MFMessageComposeViewController`, which SwiftUI has no view for, reached through `import SwiftUI` and the one file that imports `MessageUI` (`docs/adr/2026-12-03-the-message-composer-is-the-second-uikit-view-controller-of-the-apple-app.md`). `MessageDraft` holds the recipient and the text and answers `canSend`, false on macOS and wherever the device cannot send messages; `messageComposer(draft:)` shows the composer as a sheet on iOS and nothing on macOS. One place shows it: the Tasks feature's invitee picker offers "Send Link in Messages" for a person or number without an e-mail address when `canSend`, with the Event's title, day, time and place as the text |
| `apple/Modules/Core/DesignSystem/Sources/BarItem.swift`, `View+TrailingBarItems.swift`, `TrailingBarItemsBridge.swift` | the trailing items of a pushed screen's navigation bar (`docs/adr/2026-12-21-mobile-pushed-screens-list-their-trailing-bar-items-through-the-design-system.md`). A screen lists `BarItem`s (icon buttons and menus whose `BarMenuEntry`s are actions, choices, inline groups and submenus) with `trailingBarItems(_:)`. On iOS `TrailingBarItemsBridge.swift`, wrapped whole in `#if os(iOS)` with UIKit reached through `import SwiftUI`, holds a `UIViewControllerRepresentable` in the screen's background whose controller writes `navigationItem.rightBarButtonItems` of the controller the stack pushed in `viewWillAppear` and when the items' signature changes, because SwiftUI's `.toolbar` reaches that item only after the screen is laid out and its icons then appear after the push's slide. On macOS the same list is a SwiftUI `.toolbar` |
| `apple/Projects/App/Sources/Background/CaptureBackgroundTasks.swift`, `CaptureBackgroundTask.swift`, `CaptureSending.swift`, `apple/Projects/App/Tests/CaptureBackgroundTasksTests.swift` | the background sending of the Inbox captures waiting in the outbox (`docs/adr/2026-11-27-apple-app-sends-waiting-inbox-captures-from-background-tasks.md`): the two `BGTaskScheduler` tasks, their scheduling and the only `import BackgroundTasks` are iOS only and wrapped whole in `#if os(iOS)`, because macOS has no `BGTaskScheduler` for apps; `CaptureSending` is compiled into both apps and sends when the app becomes active, and only on iOS schedules the tasks after a capture and when the app moves to the background |
| `apple/Modules/Core/DesignSystem/Sources/ShortcutImporter.swift`, `apple/Modules/Features/Sleep/Sources/Layers/PresentationLayer/Screens/SleepScreen/TriggerCodePasteboard.swift`,  `apple/Modules/Features/Sharing/Sources/Layers/PresentationLayer/Screens/SharingScreen/FeedLinkPasteboard.swift` | platform files, all reached through `import SwiftUI` and never `import UIKit` or `import AppKit`. `ShortcutImporter` (used by the Sleep and Account features and the app) opens a `.shortcut` file with SwiftUI's `openURL` on both platforms; on iOS, when the system refuses to open it, `#if os(iOS)` presents a `UIActivityViewController` that offers Shortcuts, because SwiftUI cannot present a share sheet from the answer of a failed open (`ShareLink` needs a tap). `TriggerCodePasteboard` writes a trigger's code and `FeedLinkPasteboard` a calendar feed link's address to `UIPasteboard` on iOS and `NSPasteboard` on macOS, because SwiftUI has no API that writes the pasteboard |
| `scripts/kmp-framework` | `SDK_NAME` selects the Kotlin target (`iphoneos`: `IosArm64`, `iphonesimulator`: `IosSimulatorArm64`, `macosx`: `MacosArm64`) and the embed folder (`.app/Frameworks` or `.app/Contents/Frameworks`) |
| `build-logic/src/main/kotlin/alldots.kmp.gradle.kts` | the `macosArm64` target is built for `macosMinimum`, the iOS targets for `iosMinimum` |

Tuist generates the runpaths of each SDK itself (`Frameworks/` in an iOS bundle,
`Contents/Frameworks/` in a macOS bundle).

## Architecture check

`scripts/architecture.mjs` checks the rules that Gradle, Tuist and the compilers do
not enforce, against what `scripts/architecture-policy.json` allows (the module
graphs, the targets that may import the Kotlin framework or a navigation library,
and the copy keys of each module):

| Rule | Checks |
| --- | --- |
| `ARCH-GRADLE` | Gradle modules and their project dependencies follow the policy, without a cycle |
| `ARCH-APPLE` | Apple targets, their Tuist dependencies and their Swift imports follow the policy; the UI test target depends on its app under test without importing it, and a source file a target borrows from another directory is checked against the borrowing target's policy |
| `KMP-COMMON` | no platform import in `commonMain` |
| `KMP-FRAMEWORK` | only the policy's Kotlin framework target (CoreKit) and the targets whose `allowed` list names the framework (`CoreKitTests`) import it |
| `VM-BRIDGE` | every shared screen ViewModel, also one that extends `ScreenViewModel` through another class, has a test, exactly one CoreKit bridge that closes it in `deinit`, and an Android screen |
| `NAV-OWNERSHIP` | navigation libraries and controllers stay in the app modules (on Apple the app target and its tests, `AlldotsTests`) and out of ViewModels |
| `APPLE-IDENTITY` | `gradle/project.properties` and `ProjectConfiguration.swift` agree |
| `ORG-SCREEN` | a `<X>Screen.kt` directly in a `presentation/screen/<folder>/` has `<X>ScreenLayout.kt` next to it; a `<X>ViewModel.swift` directly in a folder below a `Screens/` directory has `<X>Screen.swift` next to it. It looks into no other folder, so a screen or ViewModel placed elsewhere passes it, and the platforms' review (`tasks/architecture.md`) checks where screen files sit |
| `COPY-PARITY` | Android and Apple copy keys match the policy, each with a non-empty English and Czech value, and Android copy lives only in `src/main/res` (`src/androidMain/res` in a Kotlin Multiplatform module) |
| `WRAPPER` | `gradle/wrapper/gradle-wrapper.jar` matches the SHA-256 in `gradle/wrapper/gradle-wrapper.jar.sha256` |

[verify.md](verify.md#architecture-rules) states each rule in full and how to fix a
violation; `scripts/architecture.test.mjs` proves that each rule passes on the real
tree and fails on a violating copy, and `scripts/toolchain.test.mjs` tests the JDK and
SwiftLint prerequisites of `scripts/verify`, the `xcodebuild` commands of its `apple`
step (against stand-in tools), and the JDK lookup, the Gradle task per SDK and
configuration and the embed folder check of `scripts/kmp-framework`.

## Adding a feature

Load the `mobile-feature-create` skill (`.bb/skills/mobile-feature-create/SKILL.md`);
it holds the steps. Following the Settings feature, a new feature touches:

- shared: its state, action and effect types and ViewModel in
  `shared/presentation`, with common tests; its creation in
  `HomeViewModelFactory` and a method on `HomeSDK` in `shared/umbrella`.
- Android: a module `android/feature/<name>/` (applying `alldots.android.compose`,
  included in `settings.gradle.kts`) with its router and `handle`,
  `presentation/screen/<name>/<Name>Screen.kt` and `<Name>ScreenLayout.kt`,
  strings in English and Czech, test tags and unit tests; in `android/app`, a
  Koin `viewModel` in `AppModule.kt`, a `@Serializable` route in `AppRoutes.kt`
  with its `composable<T>` destination, and the router in `SceneNavigation` with
  its `NavigationCommand`s.
- Apple: in `apple/Modules/Core/CoreKit/`, the Swift values and `Scripted…`
  alias in `Sources/Models/`, a bridge in `Sources/Shared/` with its mapping
  tests in `Tests/SharedMappingTests.swift`, and a method on
  `ScreenModelFactory` and `SharedScreenModelFactory`; a module
  `apple/Modules/Features/<Name>/` with its `Project.swift`, listed in
  `apple/Workspace.swift` with its test target, a public `<Name>ScreenFactory`,
  `Sources/Layers/PresentationLayer/Screens/<Name>Screen/` (`<Name>Screen.swift`,
  `<Name>ViewModel.swift`), `Sources/Routing/<Name>Routing.swift`,
  `Resources/Localizable.xcstrings`, its identifiers and `Tests/`, every list row
  that is a `Button` styled with DesignSystem's `listRowButton()`; in the app,
  the dependency in `apple/Projects/App/Project.swift`, a router,
  `AppDestination` cases and the views in `AppScene`, for a new tab an `AppTab`
  case and its `Tab(…, value:)`, and, when the UI tests drive the feature, its
  `<Name>Identifiers.swift` in the `sources` of `AlldotsUITests` with a flow in
  `Projects/App/UITests/`.
- The feature's Gradle module, Apple targets and copy keys in
  `scripts/architecture-policy.json`.

## Sharing a project

A project is shared, its people are managed and its sharing is ended through `ProjectSharingViewModel`, one per
project, and the invitations that wait for an answer are accepted or declined through `ProjectInvitationsViewModel`
(`shared/presentation`, built by `ProjectSharingSDK`). Every app has them, and only the Apple apps host them.
`ProjectSharingRepository` talks to `/api/projects/<id>/sharing` of the person's own data; members, invitations, roles,
the feed link and the calendar write-through switch of a shared project are the requests of `SpacesRepository`, by the
id of the space the sharing names.

- Nothing but reads is sent before the person confirms the preview of what sharing would do.
- Moving a project takes a while and no frame of the sync socket carries its progress, so while the state is preparing
  or ending the ViewModel asks for it again and again, more slowly while the asking fails. A sheet that was closed and
  opened again reads where the move is from the server.
- A start and an end of a sharing go out after every write that waits in the queue (`goesLast`), so the project moves
  with what the person changed. When the waiting writes cannot be sent, they are not sent either.
- Nothing of the sharing is kept on the device and nothing of it is queued: its routes are not in `OfflineRoutes`.
- The invitations are read at the start, on a retry and after a change the window sees; no notification is needed.
- The sharing sheet lists the members of the space as the server has them (`SpacesRepository.currentMembers`, past the
  kept answer), while names and the member picker read the kept list (`members`). A `404` to an action on a member or an
  invitation means that row is gone, and the sheet reads the sharing and its people again. An open member picker reads
  its list again on every change the window learns of, keeps the marks and ignores a failed read.
- Every member, a viewer included, has one calendar feed link of a shared project, which the sheet offers
  (`SpacesRepository.feedLink`, `replaceFeedLink` and `revokeFeedLink` call
  `/api/spaces/<id>/api/calendar/feed-link`). `ProjectSharingState.feedLinkActive` and `feedLinkCreatedAt` hold whether the link is
  active and since when; the address of a link just made, the session's server address with the path the server answered,
  stays in `feedLinkUrl` until the next write of the sheet succeeds or a read shows another link, because the server never shows it again. A
  failed write leaves the previous state with its failure. The Apple sheet offers Copy and Subscribe in Calendar (the
  same address with the `webcal` scheme) for that address, and asks before it replaces or revokes a link.
- An owner and an editor with events of the project synced with their calendar (`connectedEvents` above zero) have the
  switch of writing members' changes to it, a viewer does not
  (`SpacesRepository.writeThrough` and `setWriteThrough`, `/api/spaces/<id>/api/calendar/write-through`); a failed write
  leaves the previous value with its failure.

On the iPhone and iPad the feature `Sharing` shows them. "Share" on a project page opens the sharing sheet of that
project over its tab. The waiting invitations are a card on top of the overview and a section of the profile sheet,
each with its own `ProjectInvitationsViewModel`, and an accepted project opens at once. When the person's own leave or
deletion takes the project away, the sheet asks the app to close the project page, which shows the root of its tab; a
project lost any other way is told by the app as the loss of a space.

The "Mail" row of a shared project opens the conversations of the project (`ProjectMailScreen` and
`ProjectMailThreadScreen` of `Mail`), from the space's own models, for every member; a conversation is read there and
answered from the person's own account, never flagged, moved or marked read. An event whose calendar decides where it
is shows its title, day, time, place, repetition and guests as text, with one line that says which lock it is, and its
project, people, files, tasks, recordings, notes and own fields stay as for any event.

## Kept data

The shared layer keeps the answers of the offline set, the pages and the write queue, and the mail thread lists.
`OfflineLayer`, `OfflineStore` and `KeptQueue` (`shared/data`) answer the reads of `OfflineRoutes` from the device and
read them again behind, answer the writes they show from the queue at once (with or without a connection) and send
them in order behind, list the writes the server refused for the person to send again or discard, and keep the text of
note pages; a read outside the offline set waits until the queue is sent, and a frame of the sync socket ends the
offline state. In a space a queued change of an item, a single relation, a repetition, a page title or the command that
closes a task in an event keeps the values its person saw (`QueuedWrite.before` and `over`, `SeenValues`) and is written only while the server still holds them
(`ValueComparison`); otherwise the other member's value stays and the change is listed among the refused ones with both
values (`docs/adr/2026-12-25-mobile-in-a-space-the-last-writer-does-not-win.md`). The command takes no version
(`docs/adr/2026-12-25-mobile-a-command-that-closes-a-task-in-an-event-is-compared-without-a-version.md`). A `PATCH` of an item
queued in the personal tenant with `ifVersion`, whose item was shared before it went out and which the server refuses as
stale, is compared too; other writes of the personal tenant go out as they are. It goes out while the item has the
version the device's last acknowledged write of it left (any the personal tenant answered, otherwise one made on a
version alone), and else key by key where the server holds nothing, the same value or what an acknowledged write of the
device stored, a status it only found set not counted (`Acknowledged`). A read that asks for an answer while
it is being read again behind has the request sent once more when a change overtook it, so the windows learn of the
change (`ReadingAgain` in `OfflineLayer`). A read that has to wait for the server, as after a write, goes out once for
all who ask for it before the next signal, and goes on when the screen that asked first is gone (`KeptReads.shared`)
(`docs/adr/2026-11-23-mobile-keeps-the-answers-of-the-offline-set.md`,
`docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md`).

A waiting change, a capture, an undo and the work of a screen go out only with the session of the account they belong
to. A request names that account, with `WrittenFor` in its coroutine context or, for what the queue and the captures
send, as an argument of `QueueSender`, and `AuthenticatedApi` holds it back once another person, or nobody, is signed
in: nothing is sent, queued or kept, and the call fails as `UNAUTHORIZED` without a status, which counts neither as
offline nor as a refusal. `viewModelScope` of every `ScreenViewModel` carries one that its first request settles; the
pages and the undo center name theirs. Every sign-in is an account of its own
(`docs/adr/2027-01-01-mobile-a-write-goes-out-only-for-the-account-that-made-it.md`).

**A refusal ends only its own session.** A `401` ends only the session it was given for: `AuthenticatedApi` hands
`onSessionRejected` the session the request went out with, or the socket was opened with. `HttpAuthRepository` drops
what the device keeps only when that session is the one stored now. When it is not, but the window still shows it, as
a second window of the iPad does after a sign-out in the first, the window is signed out and then reads what is stored
now; what the device keeps stays. Every other refusal is only the answer of its call, as every `401` is in the SDKs
that have no window (`DevicePushSDK`, `InboxCaptureSDK`, and the `HomeSDK` of the app-blocking pauses, made with
`endsRefusedSession: false`). Comparing, storing and ending the session, the clearing included, happens in one step of
the process (`StoredSessionStep`), since each window has a storage object of its own over the one stored session: a
sign-in waits until what was kept for the session before is removed, and for no request. `SessionState.signIn` numbers
the sign-ins of the process, so that the iPhone and iPad app makes its tabs, and with them the socket, anew for each, after it cleared
up after the last one (`SessionGate`), also when no signed-out state was seen between them
(`docs/adr/2027-01-01-mobile-a-refusal-ends-only-the-session-it-was-given-for.md`).

**What a window remembers of its person in memory belongs to one sign-in.** The recent searches
(`InMemoryRecentSearches`) and, in `SempSession`, what is staged for the next message to Semp and the notices closed are
kept by `KeptForSignIn` with the name of the sign-in, as `AuthenticatedApi.account()` gives it. For any other sign-in,
also of the same person, and with nobody signed in they are empty and are dropped, whether or not the window learned
that the session ended. A search, a chat and the bubble work with those of the sign-in they were opened in: once the
window learned of its end they show none, and they add nothing to what the next one keeps. A message goes out without a
reference staged in another sign-in
(`docs/adr/2027-01-01-mobile-what-a-window-remembers-belongs-to-one-sign-in.md`).

The page of an item screen is saved as a note is (`OfflinePages`), with the version and the Markdown its draft was
opened with, whatever the screen shows by then: a page changed elsewhere meanwhile is merged with the draft, and a save
without a connection waits on the device. Where no offline set is kept, a stale version refuses the save and the screen
offers the same draft again (`ItemPageFlow`).

One creation is queued and still waited for: the one a collection makes (`HttpCollectionWrites.create`, marked
`ApiRequest.awaitsAnswer`), whose caller opens the page of what was made. It waits for its own answer up to 10 s, gets
the server's id, or the refusal, which is then not listed among the refused changes; without an answer it gets the one
made up on the device, with the device's id
(`docs/adr/2026-12-30-mobile-a-creation-that-opens-a-page-waits-for-the-server.md`). A screen can hold such an id after
the server has answered, and compares on the device the lasting one (`LastingIds`, `AuthenticatedApi.lastingId`), which
it asks for again at every read: the task list its chosen project, a collection and the mail of a project the project
whose subprojects they mark, the page and the sharing of a project that project, and the merged reads and writes the
item they look for in the shared projects.

Writes whose answer has to be the server's own go out last (`AuthenticatedApi.send` with `goesLast`,
`OfflineLayer.sendLast`): accepting a merge proposal of an event, disconnecting a tool server of a space,
linking a mail thread to a project of a space and removing the link, the task and the copy of an attachment a linked
thread makes there, the confirmation of an Inbox card into a project of a space and its undo, starting and ending the
sharing of a project, and a decision made in the approvals of Semp or in a conversation. They first replay the queue,
even during a backoff or while the process counts itself offline, and write the kept note texts of the personal tenant,
the end of a sharing those of the spaces too because the device loses the space of the project with it. They are sent
only when the queue as stored is empty and no such text waits, with every id the device made replaced by the server's.
When that takes longer than 10 seconds in all, or the server cannot be reached, they fail as `UNAVAILABLE`, and when the
server refuses a queued write meanwhile as `REJECTED`, both without having been sent; a refused note text does not hold
them back. With nothing waiting they go out at once. One that was sent makes the kept answers stale also when it failed,
because its answer may have been lost. Every other write outside the offline set goes out without this wait.

A change on the server makes stale only the kept answers it can affect
(`docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md`). `KeptChange` (`shared/data`)
is what a frame names (`SyncFrame.keptChange`): the database and item of an `item` frame, the item of a page, a mail
thread, or nothing for a notification or a summary; a read of one item or one database turns stale when its request
or its kept body names one of them, and every other read of the offline set with every such change. A note page counts
as a read of its item: it is fresh under the key of `GET /api/items/<id>/page.md` in its space, though its text is kept
with the pages and not with the answers. A change of a space reaches that space's keys only, a personal one that names
what it changed the personal keys only, and a key that cannot be read is taken as affected by any change. A `relation`
frame, an app module switch and a frame the client does not read make everything stale. On each connect `SyncSocket`
reads what changed since the cursor of the last connect of the account, with the one request of a connect or, as its
fallback, from `GET /api/sync/changes` (_Live updates_), and hands it to `OfflineLayer.connected`; the first connect, a `reset` and a
failed read make everything stale. The connect still raises every topic.

A shared space's content is kept apart from the personal tenant's
(`docs/adr/2026-12-26-mobile-space-content-follows-a-returned-project.md`). An `ApiRequest`
(`shared/data`) carries its tenant, `space`, `null` for the personal one; its `path` is always the personal form, so the
offline set, the queue and the app module tables decide on the inner `/api/...` path, and only the request that goes out
is `/api/spaces/<spaceId>` + path (`AuthenticatedApi.inSpace`). A request of a family that stays personal (`SpaceRoutes`)
is refused in a space as `NOT_FOUND` without being sent; a space serves `GET /api/calendar/timeline`, `/agenda` and a
calendar's `cancellation-impact` and the member's `/api/calendar/feed-link` besides `/api/calendar/reminders`, the task routes under `/api/tasks/`, the event series routes under `/api/events/series/` and `POST /api/calendar/items/:id/duplicate`. The habit of a series, `/api/habits` and `/api/habits/<series>` are sent to a
space too. The key of a kept answer, a queued write and a kept page, the
cached schema and the database ids of `ItemsApi` include the space, and the personal keys and files stay as they were; a
space's files carry a prefix of its id, and `spaces.json` of the account names the spaces the device keeps anything of.
A personal answer about one space, its members (`GET /api/spaces/<id>/members`), is asked of the personal tenant but
kept as the space's (`keptSpaceOf`). A queued write is projected onto the kept answers of the scope its item is in now (`shownIn`) only and replayed
to its space's path. The member's own values (`PUT /api/items/:id/personal`) set the same fields of a timeline or agenda
entry as a change of the item does, and an entry the member took off their day is left out while the item's own read and
the lists keep the item.

The space list (`SpaceMembership`) is read on each socket connect and whenever a request of a space answers `404`. The
list read becomes the kept answer of `GET /api/spaces` first, so the calendars and the reminder plan stop asking a space
it does not have. What the list told is answered in the session it was read in only. For each space that the list does not have, and the device knew or kept something of, the space is
asked for its root project, or for an item the device shows in it; one for which the device knows neither is lost. `410 item_moved` says the project came back:
`OfflineLayer.moveSpace` moves what waits, every page with an unsent text and every page the tenant it names has a copy
of too to that tenant, forgets the rest of what is kept of the space but its schema, and refuses nothing. `404` says the space is lost: `OfflineLayer.forgetSpaces`
deletes its answers, its members list, its pages and its acknowledged writes, drops its queued writes as refused, lists
the unsent and the refused texts of its pages, and `SpaceMembership.gone` emits its id. Any other answer decides nothing.
`SpaceMembership.lost` emits the id of a space that ended either way, once for each read that found it. The deletion is
one hold of the store's lock. An answer whose request went out before it is not kept, nor is a page whose save it
overtook, nor a list older than the kept one. The Apple app closes the screens of `SpaceContentSDK` for a project that
is gone (`goneSpaces`) as *Apple routing* says (a project that came back closes nothing, and the Android app starts no
socket), the sync socket drops the cursor of the space, and `HomeSDK.space` answers a new `SpaceContentSDK` after
a loss. A list that cannot be read, or a `404` for a space the list still has, deletes nothing.

A text of a space's page that the server refuses because the member is a viewer (`403 space_read_only`) leaves the page,
which shows the server's text again, and is listed among the refused changes, one per page, to be sent again against the
version it was written for or discarded. The newest refused text of a page is the listed one, and it keeps the server's
text it was written against for the merge of an editor still open on it, until a later text of the page is saved. A text
that waits in a page and that no server takes, because the page answers `404` or its space is lost, is listed the same
way with no way to send it again; a `404` of a page whose item the person deleted on this device lists nothing. Every other refusal keeps the text
in the page
(`docs/adr/2026-12-22-mobile-a-text-refused-for-a-viewer-leaves-the-page.md`,
`docs/adr/2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed.md`).

A note is stored as Markdown and read as words: `noteText` (`shared/domain`) joins the plain text of its blocks and
keeps the number of a list item. A typed `24. 11. 2026` or `1. 12. 2026` is text and no item (`NumberedLines`, the rule
of `docs/architecture/data-model-and-writes.md`), so it stays whole. A `1.` before anything but another number with a dot
is taken for the one the editor writes for each item and left out, also in a typed `1. ledna`. The note editor writes
such a date in a text its owner keeps (`NoteEditorSource.Text`) as it was typed, and in a page with its first dot escaped.
The list of the refused changes shows through it the text of a page. A refused value of `description` is kept as the
text `noteText` makes of it, so the list shows every value as it is kept. The row of a task shows
`TaskRow.notesText`, beside `TaskRow.notes`, the stored text its card edits.

An item can move between the person's tenant and a space while the device holds changes of it
(`docs/adr/2026-12-26-mobile-a-waiting-change-keeps-its-address-and-its-text-is-listed.md`). A queued write is never
rewritten for that: it goes out to the address it was made with, and the header `X-Alldots-Space` of the answer tells
where the item is now. A read of a moved item answers `410 item_moved`: the kept answer is forgotten, the move is told
on `AuthenticatedApi.movedItems` and the read fails as `UNAVAILABLE`. Five reads go after the item instead: a page's,
whose kept page moves with it, the other reads of a note's editor (below), the queue's read of the item of a stale
change, those of a step of undo or redo and the read of a task just created, which the server may have made in the space of its project (`FollowsMovedItems`). `KeptMoves` holds the moves the process learned; what must outlive it is on the queued write
(`movedTo`, `shownIn`) and in the tenant of the page file.

The device keeps a page once for each tenant it was read in, so a move can bring two copies of one page together.
`KeptPage.order` says which has the newer base: a base that comes from the server (a read, a save, a merge with the
server's page, the first keeping) comes after every copy of the item, and typing, a merge of two copies and a move to
another tenant or id leave it. A file without an order is the oldest; of two such copies the one the item left counts as
newer. A copy without a base of the server is older than every copy with one, whatever its order says, and its base is a
blank page. Two copies meet by one rule (`KeptPage.joined`), wherever they do: the newer one gives the base, its version and its
text, and a text of the older one that the server does not have is merged into it over the base it was written on. An
older copy without such a text is dropped, and two texts without a base are one text without a base.

The page of an item the device made is kept under the id the device made until the queue knows the server's id. From then
on every read, write and send of the page, and every question for its unsent text, first carries each copy of it to the
server's id in the tenant the item is in (`KeptPages.gathered`): the copies under every id the device made for the item,
as two windows can start the same day of the diary, and those under the server's id, in every tenant. That tenant is
where the server answered the newest base of the page, else where it answered the creation, or where a move known since led. Whoever comes with one of the
ids reads and writes that one page. A write that names a version of the server over a kept text without a base meets it
as a copy with that base. The file of a copy with an unsent text is deleted only after the joined one was written. When
that cannot be written both copies stay, and the page is shown with its text but not written until there is room. Without
room, copies that hold only what the server has are deleted.

Ending the session deletes the kept pages with the queue, so the question before a sign-out counts both:
`OfflineStatus.lostOnSignOut` is the changes in the queue plus the pages with a text the server does not hold, in every
tenant, each kept copy of a page as one however often it was saved (`KeptPages.unsent`). The captures of the Inbox
outlive the session and are not in it, while `OfflineStatus.waiting`, which the sync status line shows, counts the queue
and the captures and no pages.

A text is always merged over the base it is kept with, as it is changed for a save without an answer (below), also when
a move brings it into a page that is being saved (`took`) or merged (`rebase`), and an answer to a read of a page's text
that went out before the device learned of the move is neither kept nor shown: the page is read again where it is. What
an editor writes is kept only over the page it was merged with (`keepWritten`): when the item moved, its server's id
became known or a text was brought into the page after the page was read for the write, it is read once more and the
text is merged with what is there. `SentText` holds the text of the page as it was kept, so one that a move brings later
is told apart, whether the save is taken or refused as stale. What a write answers is looked up where the page is, also
between the news of a move and the page being carried: an editor told that its text was not kept would write the next
one from the old text. Another place alone does not show that the page holds the text: with a full disk the file is older,
and only one that took the text (`SentText.wasKept`) answers for it.

A save whose answer is lost may have been taken
(`docs/adr/2027-01-02-mobile-a-kept-file-stays-readable-to-the-release-before.md`, which adds to
`docs/adr/2026-11-23-note-edits-merge-three-ways-and-wait-on-the-device.md`). The text of a save is therefore in
a file beside the page's, under `unanswered/`, before the request goes out (`KeptPage.unanswered`), and stays until a
save of the page is taken, the server's text is merged into the page or the local text leaves the page; a refusal
leaves it, as it can answer a repetition of the request by the HTTP client. While a page has one, its next save, from
an editor, from a read or in the background, first reads the server's page. With the version of the base the server did
not take it, and the local text is remembered in its place; with another version it stays. The local text then goes out
against the version of the base either way, so only a `409` or `412` merges, and a viewer is refused the text as it was
written, against the version an open editor goes on from. The merge is made over the base with every change that the
remembered and the server's text made alike (`NoteMerge.mergeBase`), so the stored piece is not taken for somebody
else's. Where repeated letters or blocks leave open which one the server holds and its text is as near to the base as
to the remembered text, the base stays. This read is none of the three rounds of merges. When it succeeds it ends no
offline state by itself, which the answer to the save that follows does; a refusal of it counts as the server being
reached, as for any request. A writer of a page that was merged gets `PageWrite.Merged` with the new version also when
the text is the one it sent, and the windows are told, so an open editor goes on from that version. A page that is
carried takes the remembered text along. Of two copies that meet, the newer one's stays, else the older one's when both
name one version, and the local text of the older copy is merged over the same kind of base, with the newer base as the
server's text, or over its own base when both name one version. Somebody else's text directly at the stored piece or
inside it still leaves the piece there twice, and nothing is lost.

The files with what the server does not have yet stay readable to the release before
(`docs/adr/2027-01-02-mobile-a-kept-file-stays-readable-to-the-release-before.md`): `OfflineStore.json` skips a field it
does not know, and a value the releases up to v0.2.2 would stumble over is in a file of its own (`unanswered/` for a page,
`<id>.wait` for a recording). They delete a recording of a shared project that an earlier run left, so its note has
version 2, which they leave alone.

`NoteMerge` puts a block that the device added behind the nearest block of the base before it. Where both sides added
blocks in one place, the device's go first and the others after them; a page that was blank for both is one such place.
Each of the device's takes the place of at most one alike block of the others, the first one, so a line is there as
often as on the side that added it more often. No text is left out. A move alone never makes such a place.

A note's editor stays bound to the address it was opened at while somebody types in it. Its summary and its check for a
shared record are read through `MovedItemReads` with the api of the tenant the item is in, and a first `410` is followed
in the same read (`docs/adr/2026-12-30-mobile-a-notes-editor-reads-where-its-page-is.md`). Without a connection and with nothing kept there, the answer kept under the old address is given from
the device, while it is still kept. Each editor has a reader of its own, which tells a move that was known before the
editor opened once on `movedItems`. A check that fails shows a problem, which the next check that succeeds takes away,
and no other problem; the page stays read-only until the first check succeeds.

A space's recordings, recorder and transcripts are served from the space
(`docs/adr/2026-12-20-mobile-a-spaces-recordings-and-transcripts-are-served-from-the-space.md`): `SpaceContentSDK` builds
them through `SpaceRecordingsViewModelFactory` over the repositories of the space's api, so the list, an upload and a
transcript's reads and writes go to `/api/spaces/<id>/api/...`, and `AuthenticatedApi.playbackSource` gives a recording's
audio the blob URL of the same tenant. `RecordingsState.readOnly`, `TranscriptState.readOnly` and `TranscriptState.inSpace`
follow the member's `SpaceAccess`; the recorder and the transcript drop their writes for a viewer, whose screens show no
recorder and no editing control. Every recorder of the app shares one `Microphone` and acts only on the recording it
began itself, so a start while another one runs is refused, and no recording begins and no file is taken without a person
signed in (`docs/adr/2027-01-01-mobile-a-recorder-acts-only-on-its-own-recording.md`).
A recording belongs to the person signed in when it began, only a session of theirs
uploads it, and otherwise the device keeps it for them (`nextTakeStep`,
`docs/adr/2027-01-01-mobile-a-recording-belongs-to-the-person-who-started-it.md`); keeping it is the one retry a viewer's
recorder takes. The Apple
destinations `.recordings` and `.transcript` carry the space. On the iPhone and iPad the project
row of a transcript opens a sheet of the projects for a person who may change it (`TranscriptProjectSheet`); a move that
changes who sees the recording is asked about once the sheet is gone, and one of a recording between tenants, which
copies its file, is said to be prepared while the transcript stays open. The person's own list of recordings (`MergedRecordingsRepository`) holds those of every shared project too, newest first and at most 100. A shared project
that cannot be read is left out and named in `RecordingsState.unavailableProjects`, one without Transcripts unnamed, and
a row names its space. The list is polled only in the tenants that have a recording in process. A recording of an event
and an upload stay the person's. `TranscriptViewModel` can give a transcript, the person's own or a space's, a project
(`TranscriptProjectFlow` over `SharedContent.catalog` and `SharedContent.moves`), offered to a member who writes, among
the projects they may write to, and a move that changes who sees it asks first, on the Mac too.

An event of a space opens in the event sheet as a personal one does, with its Podrobnosti and its page, both over the
space's models. `SpaceRoutes` serves the three routes of the page (`POST /api/events/pages/:ref`, the event's tasks and
the action items of its transcripts), and `SpaceContentSDK.meetingViewModel` builds the page over the space's api with
Transcripts on. A change reported while a write of the page is under way does not cancel the write; the page is read
once more when it ended. The page lists the event's tasks, its transcripts' action items and its recordings, with the
recorder sending to the event's page in the space. `MeetingState.attendance` carries who the event invites and how each
answered, and `MeetingState.showsPeople` says whether a page has people to list, those invited without a person of
their own among them as `MeetingState.invitedNames`. Invitations and notes are not
written from the page and the invitee picker is empty. For a
viewer (`MeetingState.readOnly`) the page adds and finishes nothing and shows no recorder or import. When the server
refuses a viewer the page of an occurrence
(`MeetingState.pageRefused`) the sheet drops its switch and keeps its Podrobnosti alone. The task and event routes of a
space's recordings router open their sheets in the space. The Podrobnosti sheet of a space's task or event shows and
writes the space's clock, wherever it was opened from, and that of a personal one the clock of the person's zone. An
event of another zone (its `timeZone`) is stored on that zone's clock: `HttpItemRepository` converts its days and times
to the tenant's zone, which it asks the schema for (`EventClock`), and the server converts an edit back. While an edit
of them waits in the queue, `QueuedWriteProjection` shows it in the kept event, in the event's zone as the server will
store it. `ItemDetailsState.timezone` names the space's zone unless the person's is known to be the same, and the Apple
sheet then says "Times are in <zone>" under the schedule of an item with a start time.

The day of the diary also holds the events of the shared projects, on the person's clock
(`MergedJournalRepository`, over each project's calendar timeline, one day more on each side for a space of another
clock). A shared project that cannot be read is named in `JournalState.unavailableProjects`, and an event and an Inbox
target name their space. Weeks, months, quarters, years, the diary's notes, birthdays and the Inbox are the person's own,
and nothing of the diary is written to a shared project.

The page of a project's agent (`SempProjectAgentViewModel`) and the page of a run (`SempRunViewModel`) work over the
person's own tenant and over a space; `SpaceContentSDK.projectAgentViewModel` and `runViewModel` build them over the
space's api. In a space the page follows the member's role. `SpaceAccess` tells whether the member writes and whether
they are the owner, and it is read before anything else of the page. Every member reads the instructions, the automatic
tasks and the runs. `SempProjectAgentState.canEdit` (the person's own agent, an owner, an editor) adds editing the
instructions, deciding a finding and the automatic tasks. `canManage` (the person's own agent, an owner) adds the tools,
and `inSpace` with it the access to the space's databases and the space's tool servers. A route the server keeps for the
owner (the tool grants, the database grants, the tool servers, a run's steps and its retry) is asked for only while the
member is known to be the owner. A `403 space_owner_required` ends the ownership at once, so the owner's sections leave
the page, and reads the role again from the server; when it still says owner, the sections are read again. What a member
typed outlasts their right to edit: a form that is open stays until they close it, and instructions that were not saved
stay on the page, marked as not saved, so that both can be copied. A switch of the page changes at once; the writes of
one switch go out one after another (`SwitchWrites`), and a list read while a write ended is read again (`WriteCount`).
Saving the instructions and answering a finding both give them a new version, so `SempAgentGuidanceFlow` runs one at a
time; a part left meanwhile waits. When a write comes back with instructions that hold more than what was sent (the line
an answer added, or a change of another member), each part that waits to be saved, also the one just refused, is saved
over them; only a part that they changed too gives way. The page then shows the newer instructions, and `CONFLICT` when
they came from elsewhere or a typed part gave way. After a write that failed, a part is saved over the version it was
written over. A field holds its draft until the person leaves it, and `SaveSection` then carries the text the draft began
from: when the part holds another text by now, a changed draft gives way in the same way. A part that waits to be saved
is on the page as soon as it is left, so typing on in it is no conflict. White space around a part and the kind of its
line ends, which the server does not keep, are no difference. The Apple field then shows the text the shared model holds
after the action. `hasUnsavedInstructions` says that the server lacks something of the text on the page, also while the
page loads again, and `refusedInstructions` keeps the words of each part that gave way until the person writes that part
again. The Mac app, which saves while the person writes on, asks about those words before it quits. A field in which the
person wrote on still shows them; another one takes the newer text and shows them once the page is opened again. They
are saved over the newer text only once the person left the field and came back to it. The Mac app saves what was
written before it answers a finding. A finding is answered only while no instructions wait to be saved
(`SempProjectAgentState.canAnswerFinding`), and on the page of the iPhone and iPad app only while no field holds a
changed draft.

An automatic task is created and edited in a form (`SempTaskForm`) for the rules `dailyTime`, `weekly`, `everyNDays` and
`interval` (`SempTaskRule`); a rule of another kind keeps the server's label and is not edited. A field the server
refuses with a `400` is named in the form, which stays open. A task that is off or that an event starts is not run on
request; a `409 heartbeat_running` shows it as already running. A space's task and run offer no thread, and its run
shows the text it ended with instead of what it cost. The owner connects one of their own tool servers to the space with
`POST /api/mcp-servers/<id>/copy-to-space`, which goes to the personal tenant; a `409 mcp_server_not_copyable` is shown
in the choice, which stays open. In the Apple app the page opens from the settings sheet of a space's project
(`.sempProjectAgent` with the space) and a run from it on the same stack (`.sempSpaceRun`), so both close when the
space is lost, as *Apple routing* says; a run of the person's own opens in the chat.

The approval requests of Semp are one list over the personal tenant and every active space the person owns
(`docs/adr/2026-12-23-mobile-the-approvals-of-every-owned-space-are-one-list-merged-on-the-device.md`,
followed by a window as `docs/adr/2026-12-23-mobile-a-window-that-follows-changes-reads-its-approvals-again.md` says).
`SempApprovalTenants` (`shared/domain`) names the tenants, and `ListSempApprovals`, `CountSempApprovals`,
`FindSempApproval`, `GetSempApproval` and `DecideSempApproval` read and write them through one `SempApprovalRepository`
each. The list is newest first with one cursor per tenant; a space that fails is left out and named
(`SempApprovalsState.unavailableSpaces`), a personal failure fails the list. A space that holds a project is named by
the project in the rows and in that list. The first page of several tenants goes out in one request
(`SempApprovalReads`). The number on the bubble and in the chats
list is the sum over the tenants, without a space whose count failed. `SempApprovalFlow` decides a request and polls it
in its own tenant, always at the server: a decision goes out last (above), after the changes that wait on the device,
and is not queued itself, and the polls do not read kept answers. When those changes cannot go out or the server cannot
be reached, the request says the decision failed. `SempApprovalsEffect.OpenRun` names the space of its run. When the
person loses a space (`HomeSDK.lostSpaces`) its requests leave the approvals and the chats list at once and their
decisions are not followed any more; the chats list is read again, and the approvals and the bubble count again. The
cards inside a conversation and in the Inbox are the personal tenant's.

A `system` message `handoff.outcome.done` or `handoff.outcome.error` ends the work Semp handed off to a space.
`SempMessage.handoff` holds its outcome with the result or the error code, the ids of the space and the run and the names
the server knew then, and the chat shows it as `SempEntry.handoff`. `SempThreadAction.Open.HandoffRun` opens the run in
its space. `SempHandoffCard.canOpenRun` is false when the list of the person's spaces no longer has the space; the card
then keeps its text and opens nothing. While that list cannot be read the run stays open to try. In the Apple app a run
of a space that a request or a hand-off leads to opens inside the chat over the space's models (`SempRoute.run` with the
space), and `SempChatPresenter.closeSpace(_:)` closes it when the space is lost, once it is the chat's top page: a page
of the person's own over it stays until then, as *Apple routing* says of the tabs. The hand-off card of the iPhone and
iPad names the project alone. The routers of Semp and the diary take the tenant of an item from the effect. The router
of the recordings takes it from the effect for a transcript, and opens the events, notes and tasks in the space its
screen was created for.

A personal event that looks like an event of one of the person's spaces has a merge proposal, which the Podrobnosti
sheet offers; nothing merges until the person accepts it. The sheet of a personal event reads
`GET /api/events/<id>/merge-proposals` (`EventMergeRepository`; the series' id for an occurrence) with every read of its
item, and `ItemDetailsState.mergeProposals` names for each the event and its space, or the project where the space is a shared
project's and the project names can be read (`NamedEventMerges`); a failed read keeps what is shown.
`AcceptMerge` calls `POST /api/calendar/merge-proposals/<id>/accept`: success announces the change and emits
`SharedToSpace` with the space event, which the app routes to the event sheet of that event. A `409 event_not_mergeable` sets `mergeRefusal` (`linkedContent`,
`spaceEventGone` or `notPairable`) and keeps the proposal, a `404` removes it, and a second accept or a dismissal while
one runs is dropped. While an accept runs and after it succeeded, an edit or a delete asked for in the sheet is not made and shows the
`REJECTED` notice, and a read that no longer finds the personal event does not close the sheet.
`DismissMerge` calls `.../dismiss`, where a `404` counts as dismissed, and removes the proposal. Neither write is
queued; an accept waits for the edits of the sheet and goes out last (above), and names the event they left; after an edit that
failed it is not sent and the notice of that edit stays. The Apple sheet shows "This looks like <event> in <space>" with "Merge", which asks first, and "Keep
apart".

A space event can be bound to the calendars of several members, each with a role: the calendar its content is synced
with (`sourceOfTruth`), a copy that follows it (`observer`) or the copy that carries a member's invitation (`attendee`).
The Podrobnosti sheet of a space event reads `GET /api/events/<id>/bindings` (`EventBindingRepository`; the series'
master for an occurrence, an empty list or `404` is no binding) with every read of its item, and the Events property
`cancelled`. `ItemDetailsState.bindings` lists the active bindings, the source of truth first, each with its role and
the member whose calendar it is, named from the space's members list (former members included); `bindingEnded` says the
event has bindings but no active source of truth; `cancelled` says the provider deleted or cancelled the event. The
Apple sheet says "Synced with <name>'s calendar" for the source of truth, "Also in <name>'s calendar" for an observer
and "<name>'s invitation" for an attendee, or "No longer syncs with a calendar" for `bindingEnded`.
`responseGoesToCalendar` holds when the person has an active `attendee` binding: their own answer to the event is then
sent through their calendar, which the Apple sheet says under the answer's picker; this layer does not send it. While an
active source of truth belongs to another member and its switch (`writeThrough`) is off, `bindingReadOnly` keeps the
content read-only, every action but the member's own values and reminder being dropped as for a viewer (an answer to an
open question about the series only ends the question); the rest of the space stays writable. A write the server refuses
with `403 calendar_binding_read_only` is counted by the space's `SpaceAccess` (`bindingRefusals`, by the event the
server names, the series' master for an occurrence) instead of ending the member's right to write. The open sheet of
that event shows `bindingRefused` for each refusal since it opened, also one of a write that waited in the queue, and
`DismissNotice` clears it; after a write that was sent directly it reads the binding again. A queued write refused with
`403` is listed among the refused changes as `REJECTED`. The member's switch is on
the sharing sheet of the project (*Sharing a project*).

The calendar merges the tenants of the person on the device
(`docs/adr/2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md`, narrowed by
`docs/adr/2026-12-22-mobile-the-calendar-shows-a-spaces-times-on-the-persons-clock.md` and
`docs/adr/2026-12-26-mobile-the-calendar-reads-shared-projects-in-batches-as-one.md`): `MergedCalendarRepository`,
`MergedCalendarAgendaRepository` and `MergedCalendarCatalogRepository` (`shared/data`) read the personal tenant and each
active space through the tenant's own repository, so each answer is kept per tenant, and with an active space the reads
of all of them, the projects of each among them, go out many in one `POST /api/batch-read` (`batched`). The window and
the agenda merge the entries by time; the calendars list holds the personal calendars first and then each space's. A page of the agenda lists nothing after the last
entry read of a tenant with a further page and holds it for a later one. A
failed personal read fails the screen; a space whose read fails is left out and named in `unavailableSpaces`. A space is named by its project in the calendar, the agenda and the calendars list, and an item two tenants
answer is shown as the space has it; `ItemTenants` learns where each item read is. An entry of a space has the color of the person's area
of its project, else the one it was answered with, else the project's (the merged project tree), and an event without
any is `#FF9500`, whatever its calendar; a personal event keeps the color of its calendar. The calendar of a shared
project takes the area's or the project's color, else `#FF9500`; hiding the personal calendar Tasks hides the tasks of
every space. The new item form offers the projects of every tenant the person may write to, and the project alone
decides where the item is created, in one `POST` with its `project` relation; a shared project's calendar is not offered
for itself. A new task of a shared project carries `assignees` only when the person chose them, and one for others only
is not put in the calendar before the next read, online or offline. The undo center writes a step in the tenant that holds the item (`TenantItemRepository`), with the schedule
on that tenant's clock (`CalendarRepository.storedSchedule`). Each tenant's server answers and takes
its own zone's wall clock, so `SpaceClock` (`shared/domain`) converts a space's timed entries from the zone its timeline
names to the personal timeline's before they are merged, and converts the schedule of a write back with the zones of the
last window read. The agenda, whose answer names no zone, and a write before any window take the zones from
`SpaceZones`: `Space.timezone` and the zone of the personal `GET /api/schema`. A space that these show to be in another
zone is asked for a day more on each side (its agenda from the day before). A space whose zone, or the
person's, is not known is named in `unavailableSpaces` and takes no write of a schedule. A task or a trace that would
reach over midnight is cut at `24:00` (`CalendarEntry.spaceSchedule` keeps the stored times for a write that does not
change them), and a repeating draft whose days the space's rule cannot name is refused. A space's holidays are
left out, since the personal tenant gives the same days. The key of an item on screen
(`CalendarItem.key`, `CalendarAgendaEntry.key`) includes its space, so two tenants' items with one id stay two; a space's
item opens in its space, is moved there and is read-only for a viewer. A new item goes into a
shared project by that project alone: the form's groups of calendars are the person's own. A member's personal values of the item are set with
`PUT /api/items/:id/personal`, never in the create or the series body.

Today, search and the device's reminders follow the same tenants. The tasks tab of the person shows one list over every
tenant (`MergedTaskRepository`): the personal tenant and the space of each shared project are asked with the same plain
query of the scope, which is what the warm-up keeps for offline. Each task carries its `tenant`, an id two tenants
answer counts once as the space has it, a project whose space fails is named in `TasksState.unavailableProjects`. Today and Planned then keep what is in the person's day (`WorkItem.isInDayOf`: their own
`timelineVisibility`, and without one what is assigned to them or to nobody); All keeps every task. A new task of a
shared project is its maker's unless they chose otherwise (`assigneesOfNew`). Writes follow the item to its tenant, a
viewer's row takes only a new place in the order, a task goes under a task of its own tenant only, and a lost project's
rows leave at once. Choosing a project of another tenant for a task or an event, or none for one of a shared project,
moves it (`ItemMoveFlow`), after the person confirms when the move changes who sees the item.  The habits of every shared project are read into the one habits
list too (`MergedHabitsRepository`). A space's task or event offers the switch "In my day"
(`ItemChange.InMyDay`, `PUT /api/items/:id/personal` with `timelineVisibility`), which a viewer can set. A viewer's own
values (the reminder and alert, the travel time, the answer, the private note and "In my day") of an occurrence that is
not stored are written to the item the occurrence reads them from, the series' event or a row of the task series,
because storing the occurrence is a write of the space. They then cover every occurrence that is not stored on its own,
which `ItemDetailsState.ownValuesOfSeries` says and the Apple sheet shows under them; an editor's own value stores the
occurrence. `SearchEverywhere` (`shared/domain`) sends the query to the personal tenant and to each active space and
merges the groups; a result carries its tenant and the space's name, opens in its space, and a space that fails is named
in `SearchState.unavailableSpaces`. The Calendar tab's search (`SearchCalendar`, `shared/domain`) asks the same
`SearchEverywhere`, once for events and once for tasks, and lists the matches with a date grouped by day. A space's
match keeps its space in `CalendarAgendaEntry.spaceId` and `key`, and its day and times are converted with the clock
`SpaceZones` gives for the space, as the agenda's are. A space that fails for one of the two kinds is named in
`CalendarAgendaState.unavailableSpaces` and keeps its matches of the other; one whose clock is not known is named and
left out. While there is a search that list holds the search's missing spaces, otherwise the agenda's. The device's reminders read each active space's calendar windows too (Notifications).

The mail thread lists are kept apart, so the list opens at once and offline. `FileMailThreadListCache` (`shared/data`)
writes them as JSON files under `mail-threads/` of the directory `HomeSDK(cacheDirectory:)` names (Apple: the caches
directory for the Keychain session store, none for the in-memory one; Android: `Context.cacheDir` from Koin), through
the `expect` file functions of `CacheFiles.kt`. One directory per account (a SHA-1 of the server and the session token),
one file per view with the rows and the cursors, at most 20 views (least recently used out) and 500 rows per view; a
longer list is not written, signing out deletes everything, and a file it cannot decode reads as nothing.
`SyncMailThreadList` (`shared/domain`) shows the kept rows, then asks `GET /api/mail/threads/changes` for the changes
since their cursor and merges them, or reads the first page when there is no cursor or the server answers a reset. The
project of a space whose linked threads a list holds is part of its view, so those rows are kept apart from every other
list; such a view reads the pages it shows again every time, because the changes do not name the links that appear or
disappear with the ownership of a space. `MailThreadsState.fromCache` is `true` until the server answered; a failed
refresh keeps the kept rows and raises `actionFailed`. Searches are not kept, and writes stay server calls.

A person who owns or edits a shared project can add a conversation of their own mail to it and to its subprojects
(`docs/architecture/domain-mail-and-inbox.md`, *Mail of a shared project*). The server answers a link as ids only, so
`MailSpaceSharing` (`shared/domain`) reads the shared projects the person may edit, the open projects that can be linked
from the merged catalog, and the names of a linked project from the shared project and the merged project tree, which
holds for a tenant it could not read the projects last read of it, or its root alone; the open thread reads them again when the device learns something new. A
thread shows its links as `MailThreadState.space.links` (`MailThreadSpaceFlow`, `shared/presentation`), in the order of
the server, and one project the server suggests (`suggested`) while the person can add it. A link to a project its shared
project does not have any more is `UNAVAILABLE` and can only be removed, and nothing is shown once the shared project is
lost. Adding is asked about first (`question`): all members will see the conversation, and `preview`, a dry run of the
link, counts what they will see, or stays empty when the server cannot say. The link, its removal, the task and the copy
of an attachment are personal requests that name a space and a project (`HttpMailSpaceRepository`, `shared/data`), and a
`403` or `404` to one of them that names the space makes the app read the person's spaces again
(`SpaceMembership.refusedNaming`). All go out last (above). After a task or a copy the server carried out or gave a
`MailSpaceRefusal`, and after every link or removal, the thread is read again: the answer of a failed one may have been
lost, and a server with one link per thread replaces the other one. A task or a copy names the project it goes to, which
the server refuses when the thread has no such link (`LINK_CHANGED`), so after a failed write of a link neither is sent
until a read of the thread confirmed that the link is there. A task keeps its `Idempotency-Key` until it is made or its
name, day or project changes, so a retry after a lost answer makes no second one. What is kept on the device is the
linked threads' rows, by view as above; a thread's detail, its links and the state of a copy are not kept. The row
"Mail" of a shared project opens the conversations of the project in its own tenant for every member (*Sharing a
project*); no screen opens the personal thread list for a shared project. Only the Apple app has these screens.

A person who owns a shared project can confirm an Inbox card into one of its open projects
(`docs/architecture/domain-mail-and-inbox.md`, *Confirming a card into a space*). `InboxCard.space` is what the server
says of the card: `null` when it may not go, else the values that would stay behind, which the card shows by the labels
of its own editor or of the schema, and the items its confirmation creates. The project field of such a card offers the
owned shared projects beside the personal ones, and a card without that field, other than a recording's, gets one once
the person owns a shared project. A card whose chosen project is shared shows its destination
(`InboxCardState.destination`, `InboxDestinationFlow` in `shared/presentation`), and it also lists what the members will
read and the editor does not show at that moment (`InboxDestinationState.shared`, `InboxSharedMapping.kt`): values of the
card's own item by label and text, every other item by its name and database with its other values, a value the app
cannot write as text by its label alone, and values without a label once under one general name. The choice lives in the
open Inbox and is stored nowhere. While Semp computes a card again it keeps a project the person picked; one that an
earlier proposal gave is dropped once the card's own project has another value. The card goes back to personal when it
may not go any more or the person does not own the shared project any more.

The confirmation into a space (`InboxSpaceDecisions`, `HttpInboxSpaceRepository` in `shared/data`) is not queued: it and
the undo of it go out last (above), so offline both fail, and the card keeps its place in the stack, busy, until the server
answered. A personal confirmation without a credential and a rejection are queued writes. A refusal the server gave a
reason for (`InboxSpaceRefusal`) is shown on the card, which keeps its destination, and a `403` or `404` makes the app
read the person's spaces again (`SpaceMembership.refusedNaming`). A confirmation that got no readable answer may have
been carried out (`InboxSpaceConfirmation.Unanswered`), which the app remembers while that Inbox is open: once the
server lists the card no more it sends the confirmation again, which the server answers with what it made, and repeats
that with every read of the stack until the server confirms or refuses it. A personal approval of that card asks the
server first as well, and is queued like any other when that gets no answer either; a server that had confirmed the card
into the space keeps it there. A discard of that card is not queued: the server refuses to discard a confirmed card, and
without its answer the card stays. A card that Semp computed again into one of another kind was not confirmed and is
decided like any other. A decision that was handed to `shared/data` goes on when the Inbox is closed, and one that still
waits for an earlier change of the card is dropped
(`docs/adr/2026-12-23-mobile-an-inbox-decision-about-a-space-outlives-its-screen.md`). The notice after a confirmation
names the shared project and opens the created item in its space (`InboxEffect.OpenItem` with the space). The undo names the items that
stay in a space the person does not own any more, and the item whose change by a member refuses it. The server refuses
an edit of a captured item whose card is confirmed into a space (`409 inbox_card_in_space`): the Journal shows it as
`InboxItemRefusal`, and so does the list of the refused changes when the edit was queued. Only the Apple app offers the
destination.

The same directory holds the Inbox attachments the person opened, for the system preview: `FileInboxAttachmentFiles`
(`shared/data`, behind the `InboxAttachmentFiles` port) downloads a server attachment with `GET /api/blobs/:id` once,
at most 100 MB, into `inbox-attachments/<account>/blobs/<blobId>/<file name>` and answers that file afterwards, also
offline; the file of a capture that waits in the outbox is copied from its `.bin` into `captures/<captureId>/` on every
open. The file name is the attachment's own without any path or reserved characters, or one named after its source,
with an extension of its media type (`attachmentFileName` in `shared/domain`); `FileInboxAttachmentFiles` refuses a
name that sanitizer would change as `INVALID_DATA`, so no path reaches the file system. Every end of the session
deletes them.

The warm-up (`OfflineWarmup`, run by `OfflineWarmupSchedule` after a replay of the queue) reads ahead of the screens,
with the requests they send, the person's own offline set and then that of each shared project the device lists
(`OfflineWarmup.runProject`): its schema, the project's item, page info and page, and, many in one request, its task
lists, projects, calendar windows and first agenda page. Nothing of the person's own diary, sleep, Inbox, recordings or
mail is asked of a space. Each tenant is read at most once every 30 minutes, so a project shared a minute ago is read at
once, and one that is lost on the way ends its own reads only.

The mail of a shared project (`ProjectMailRepository`, `HttpProjectMailRepository`) is kept in the store of its space
and nowhere else: the list, a conversation and a message's content of the space form (`OfflineRoutes`, only with a
space), so that they are read without a connection. No route of personal mail is asked for it, nothing in it is marked
read, and it passes through no repository or cache of the personal mail, which outlive the loss of the project. The
bytes of an attachment are never kept. Nothing of it is queued: saving an attachment, making a task and taking a
conversation out fail without a connection. What is taken out of a project leaves the device (`OfflineStore.purgeMail`,
over `OfflineStore.purge`, which drops the kept answers of a space that name any of a set of ids): the conversations a
sync frame or a catch-up of the change log names, before the screens hear of the change, the one the server answers
`404` to, and all of the space's mail when the log cannot be continued, which includes the first connect of the app
after it starts, as the positions in the log are held in memory. It is read and kept again when a screen asks. A
project that is lost takes its mail with everything else of its store, and an answer that arrives after either is
neither shown as fresh nor kept.

The calendar of an event of a shared project may keep the person from changing what that calendar holds of it (`EventLock`:
others organize it, the calendar is read only, or it has guests). The lock comes with what is kept (the calendar entry,
the item of a collection or a page) and with `GET /api/events/<id>/bindings`, which is in the offline set
(`OfflineRoutes`) so that it is answered without a connection. A locked event is not moved, resized, cut or deleted, and
the fields its calendar holds are not edited; the Podrobnosti sheet lets them be edited only once the bindings are known
to allow it. A change of the item itself is queued, so the server's `403 calendar_event_locked` can come only when it is
replayed: the space's `SpaceAccess` counts it (`lockRefusals`) under the event the answer names, falling back to the
item ID in the refused request when no event is named, without ending the member's right to write. An open sheet of
the event shows the refusal and reads it again. The refused change drops back to the server's value.

## The project tree

Projects form a tree through the `parent` relation of the Projects database, and the shared layer is the one place that
knows it (`docs/adr/2026-12-14-projects-form-a-tree-through-a-self-relation-and-a-parent-reads-its-subtree.md`, the
_Mobile_ section). The tree is one over the projects of every tenant of the person (_Projects of several tenants_).

- `ProjectTree` (`shared/domain`) is built from the `parent` of each project and answers roots, children, descendants,
  ancestors, level and path without recursion; a missing parent, a self reference or a cycle reads as a top-level
  project. `ProjectContext` holds the tree with the project items it was built from, read by `LoadProjectContext`
  (`CatalogRepository.projectTree()` reads the projects with their `parent` for the pickers and the task list).
- A move is `MoveProject` (`shared/domain`) over `ProjectTreeWrites.moveProject`, which `HttpCollectionWrites` sends as
  `PUT /api/items/:id/relations/parent` through the write path of every other write, so it also waits in the offline
  queue and `QueuedWriteProjection` shows it in the kept projects and items. `ProjectTree.refusalOfMove` refuses a move
  the device can see is invalid before any request; the server's four refusals come back as the same `ProjectTreeRefusal`
  in `ProjectMoveOutcome.Refused`, decoded from `details.code`. State never carries their text: each platform renders
  one string per value.
- The all-projects page (`CollectionViewModel` with the Projects database and the `Everything` scope) reads the whole
  matching list and every project through `CollectionReader`, at most 1000 of each (`QUERY_ALL_LIMIT`), with no next
  page. It keeps the tag sections of
  `docs/adr/2026-12-05-a-collections-declared-property-sections-its-list-instead-of-a-chip-bar.md`, and the tree is
  nested inside them: a project is in the section of each of its tags, the section of the projects with no tag is
  always shown, the rows follow the status order, a heading collapses its section, and a project dropped on another
  section is `CollectionAction.MoveToSection`, as in every other list. `CollectionSection.rows` is the flat list of a
  section, and `CollectionSection.tree` its `ProjectTreeRow` rows (depth within the section, `childCount`, `expanded`,
  `dimmed`, `hasParent`). `tree` is empty, and the section drawn flat, in every other list, in a section with no
  project, in the gallery and on the board, when the section property is a system property (not movable) and when the
  database has no section property; the screen draws a section as a tree only when its `tree` has rows.
  `CollectionState.tree` (`ProjectTreeView`) holds the rest: the `MovePicker` (`projectId`, `title`, `canClearParent`,
  `search`, `candidates`) and the last `ProjectTreeRefusal`. The tree actions are `CollectionAction.Tree`.
- The nesting inside a section (`nestSections`) is the shared layer's alone. A project is a top-level row of a section
  unless the project it lies under is shown in the same section, and then it is listed under that project, not as a
  top-level row as well, while it stays in the section of each of its tags. Every project below a project that a
  section shows is shown under it, whatever its own tags, in the order of the database and down to the tenth level,
  when it matches what the list is narrowed by or lies above a project that does, so a project shows its subprojects in
  every section it is in. A parent that is trashed or unknown reads as no parent,
  and a cycle is cut by `ProjectTree`. Top-level rows follow the order of the status options, then of the database. A
  project that does not match the quick filter, the search or the filters but lies above one that does is shown dimmed
  and open, from the one above the match up to the first matching project, in each section the match is in; that first
  match is shown in the section when it is a project of the section or lies below a project the section shows. Whether a
  project is open is kept once per project in the shared ViewModel (`CollectionAction.Tree.ToggleExpanded`) for all the
  sections that show it; every project that has children starts open, and Retry forgets it.
- A drop on a project's row is `CollectionAction.Tree.Move`, and the Top level zone, which stays under the list while
  some project lies under another, and the "Top level" action of a row, offered while it has a parent
  (`ProjectTreeRow.hasParent`), are `ClearParent`. A project dropped on a section that has no parent is `MoveToSection`,
  which writes its tags; one that has a parent is `MoveToSection` too, which `CollectionSectionMoves` writes in two
  halves through `CollectionTreeFlow.leaveParent`: the parent is cleared first (`PUT /api/items/:id/relations/parent`,
  `null`), and only when the server has that is the section's value written, with the version the project had, because
  a relation write bumps no version. Both are shown at once and the list is read again afterwards. A clearing that is
  refused or fails is undone and shown like a refused move under a project, and nothing else is written; a tag write
  that fails after the clearing leaves the project at the top level with its tags put back. A drop on the section the
  project was dragged from only clears the parent and writes no tags, also when the project is shown there only through
  its parent. A project shown only as a dimmed parent is not among the loaded items, so a drop of it on a section is
  ignored, and `WritingItems` is the one registry that ignores a move of a project whose earlier write is still
  running, whichever of the two moves it is. Offline the two writes queue in that order and replay in it; a clearing
  the server refuses only at replay drops that write and does not stop the tag write
  (`docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md`).
- The device sends the database's `collectionFilter` with every query, which is what leaves system projects out of that
  list; the server applies it only to counts with `collection: true`, and the catalog's read of the tree sends none,
  so a system project is in that tree marked `system`. The Move-under picker is `ProjectTree.moveTargetsOf`,
  `refusalOfMove` over every project, and offers "Top level" only while `MovePicker.canClearParent`. The screen's
  highlight of a row a drag may land on is only a hint over the rows of that row's own section (not the dragged
  project and not below it); a row that lies below the dragged project only in a section that does not show the dragged
  project lights up, and the guard refuses that drop with the reason like every other invalid move. A row that does not
  accept the dragged project answers the drag `.forbidden` instead of standing aside, which is meant to keep the drop
  from reaching the section around it; that is the design's intent, not yet seen on a running app.
- A project's detail shows `ItemState.project` (`ProjectView`): its parent, its subprojects, the
  `includeSubprojects` switch, and the offer to close the subprojects with the project.
- `includeSubprojects` is sent with a project's related reads, the mail thread list (only with a `projectId`), its
  changes and its facets; `FileMailThreadListCache` keeps one file per view, and the flag is part of the view.
  `ItemFilterMatch` reads `relation_in_project_subtree` as the project itself and `relation_path_in_project_subtree` as
  matching nothing, so a made-up item waits for the server instead of showing where it may not belong.
- A picker that picks a project shows its path ("Parent > Child", `PROJECT_PATH_SEPARATOR`) and finds it by any of the
  names (`pathMatches`, `shared/domain`). The generic relation picker gets the path from `FindRelationTargets`
  (`RelationTarget.path`, `TargetView.path`), which reads the whole tree and still leaves out the closed and the system
  projects; the catalog's projects (`CatalogRepository.projects()`, the Tasks and Events picker) carry `parentId` and
  `ancestors` and come in tree order, and a project is a system project there when it carries `systemActive`, true or
  false, as it is for the guards. The project picker of a task or an event searches in the shared ViewModel
  (`ItemDetailsAction.SearchProjects`, `ItemDetailsState.projectSearch`) with the same `pathMatches`, so no platform
  writes the rule again. The project filters of Tasks and mail (`TaskFilterOption.ancestors`,
  `MailFilterOption.ancestors`) show the path with `ProjectPath.text` and have no search of their own.
- Tasks and mail lists opened from a project's detail carry `includeSubprojects` (`TasksStart`, `MailListStart`,
  `CollectionTarget.OfItem`); the scope's own default is `false`, and the detail, the Tasks filter and the mail list
  start at `true`. "Only this project" is on when the flag is off, and the three screens share
  `OnlyThisProjectSwitch` (DesignSystem) for that. A row of a subproject shows a chip with the subproject's name
  (`SubprojectChip`): a `TaskRow` has `fromSubproject`, a `CollectionRow` of a related list has `subproject` and
  `subprojectColor`, a `MailThreadItem` has `fromSubproject`. The collection rows and the mail threads learn the
  project the list stands for from `subtreeOf` (`CollectionConfig`, `MailThreadsState`), since a filter is opaque to the
  presentation layer; an item tied to that project and to a subproject is the project's own and has no chip, and the
  rows of a mail search have none, since the search covers the mailbox, not the project. The notes
  of a project are never merged, and a task added from a project's list belongs to that project.
- The delete impact of a project (`DeleteImpact.subprojects`) is the one place that says how many subprojects the delete
  leaves at the top level: the server also lists them as a `projects` related row, which the data layer drops when
  `subprojects` is above 0 so the confirmation does not name them twice.

## Projects of several tenants

A shared project lives in a tenant of its own and stays one of the person's projects.

- A value of `core`, `presentation` or CoreKit names a tenant with `spaceId`, `null` for the personal one.
  `ProjectNode`, `ItemTenants` and `ItemMoveRepository` of `domain` name it with `Tenant`; `Tenant.spaceId` and
  `tenantOf` convert. `ProjectRef.isShared` is set on the root of a
  shared project only, which carries the mark, and `readOnly` on every project of a tenant where the person is a viewer.
- `SharedContent` (`shared/data`) is what a window shows the projects of several tenants with: `sharedProjects`, the
  `tenants` registry, the `catalog` and the `moves`. It takes the api of a space from `HomeSDK.space` at the moment of
  each request, so a space that was lost and joined again is read with its new one.
- `SharedProjectsRepository` lists the spaces that hold a project and the person's own places of them
  (`GET /api/shared-projects/places`): the areas, which are keys of the personal `Projects.tags`, and the personal project
  the shared one stands below. A project without areas of its own has those of the nearest project above it in the same
  shared project. When the places cannot be read the projects come without them.
- `ItemTenants` holds which tenant an item is in, one per `HomeSDK`: the merged reads (catalog, lists, tasks, calendar,
  recordings, diary, habits, copies), a confirmed Inbox card and a finished move tell it, the latest word wins, a lost
  space is forgotten, and nothing told in one session is answered in another. `TenantItemRepository` sends each call to
  the tenant of the item.
- `TenantReads` sends the requests of the merged catalog and reads the database ids they need, and it is the only place
  that knows how many requests go to the server for those. Each goes through the api of its tenant, so its answer is kept
  under that tenant, and the answer of a space lost meanwhile is a failure.
  `MergedCatalogRepository` reads every project of
  every tenant through it. Where the read of a shared tenant fails, the projects it last read of that tenant
  (`TenantStates`, which drops them with the session and with a lost space) take their place; a tenant it never read
  gives the root of its shared project alone and is in `ProjectTree.unread`. Every tenant whose read failed is in
  `ProjectTree.unanswered`, so a project missing from the tree is not known to be gone. The root of a listed shared
  project is always the space's. `ItemTenants` learns the roots and the projects just read, never a remembered
  subproject. A failed personal read, that of `sharedProjects` included, fails.
- A task added from the task list takes the tenant of its project (`PlaceNewTask`, `shared/domain`): from the projects
  the list read last, else from the projects read once more, else from `ItemTenants`. A task of a project that none of
  them knows is not sent, so it is never taken for a personal one. A task of a project the person only reads is refused,
  also in a space `ItemTenants` names when the projects read by then show it as read-only. A space none of them shows is
  taken as editable: the server refuses a viewer, and the task with its title is among the refused changes.
- A new subtask of the sheet (`ItemSubtasksFlow`) takes the tenant `ItemTenants` names for its parent, else that of the
  sheet, else the parent's own, and is always sent.
- A move of one item to a project of another tenant is `ItemMoveRepository` over `POST /api/items/:id/move-to-project`,
  sent to the tenant that holds the item. Its dry run, which is sent as a read, says whether the people who see the item change; `ItemMoveFlow`
  (`shared/presentation`) asks for a confirmation when they do. The move goes out after every waiting change and is never
  queued.

Every project the collection reads read from the space of a shared project, in a list and on its own page, goes through
`SharedProjectView`, which makes it the project the person had; the catalog and the overview build their own rows:

| What | From where |
|---|---|
| property definitions, their names, options and option order | the own tenant's schema; decoding uses only key and kind |
| an option key the own schema lacks | the label and color of that space's schema, read only then |
| `tags` of the project and of every project below it | the person's areas (`SharedProject.areasOf`); what the space holds is ignored |
| `parent` of the root | the person's place, when that project is among the merged ones |
| `pinned`, `pinnedOrder` | the member's own values, as the space answers them |
| `tenant`, `shared`, `readOnly` | the space, the root's id, the role |

- A list, its counts and its pages are merged behind `CollectionReads` and its writes behind `CollectionWrites`
  (`MergedCollectionReads`, `MergedCollectionWrites`,
  `docs/adr/2026-12-26-mobile-shared-projects-are-merged-behind-the-collection-ports.md`), so a screen reads and
  writes a shared project as any other. Without a shared project everything is read and written as the personal tenant alone.
  A project a relation names has its mark and its tenant in a list as on the page of an item; how a list and a page
  name a target the personal tenant answers by its space alone is under _The projects of an original_.

What a list of the person reads besides their own items, without a shared project nothing:

| List | Shared tenants asked |
|---|---|
| all projects, and a project's subprojects | every shared project |
| all events, tasks, transcripts, files, people, companies, health records | every shared project |
| related to a person, company, file or health record that has a copy in a shared project | the projects with a copy, for the copy |
| related to a project, personal or shared, subprojects included | the shared projects standing below it |
| everything else | none |

A screen of a shared project merges its list of projects with the personal tenant's and every other shared project's,
so that the areas and the parent of the person are on it. The parent of a shared root is taken from the items the list
already holds; the others are looked for once for all roots, in the whole list of projects of each tenant that holds
one. A read of a shared tenant that fails names its project in `unavailableProjects` and leaves the
rest of the list, also where it was a read for parents (an item read alone has no such list and comes without what the
parent would give it); a failed personal read fails the list. What the merge remembers of a tenant (its reads and writes,
copies, options and relation ids) has one owner, `TenantStates`, which drops it when the session is another one
or the space was lost since. The screens and the offline warm-up reach it from several threads, so each of these values
is immutable and replaced atomically. A closing of subprojects while a shared project cannot be read closes the ones that
can and answers a failure.

- **Order and paging.** Each tenant is asked the same sort and keeps its own order; `itemOrder` only decides which
  tenant's next item comes first, as the server compares: an item without a value last in both directions, a select by
  its option's position, then the title, then the id. Text is compared by the device's locale (`compareNames`). The page
  cursor is a JSON object by tenant (`personal` or the space id), each `{cursor, skip}`: the server's cursor of the page
  being taken from and how many of its items are taken. A tenant with no more items leaves the cursor. One that failed
  stays in it at its position and is asked again with the next page; the list ends when only failing tenants are left
  and a page finds nothing.
- **Areas** of a shared project are the person's own (`Projects.tags` of the places); a filter by area is judged on the
  device. A relation chosen in the filter is one value per name and is sent to each tenant as the ids it has there.
  The counts of projects, and of files, people, companies and health records while copies exist, are counted on the
  device from the items of the shared tenants; the other counts are the sum of each tenant's `facets`.
- **Copies.** A shared project holds a copy of a person's own person, company, file or health record it uses. In an
  unnarrowed list of everything a copy is always left out; in a list that is narrowed (a selection, a quick filter or a
  text), related to an item or selected by a relation's filter, it is left out only when its original is in the list. A
  project of a space chosen in a filter stands for itself in that space alone.
  A shared project that does not answer adds nothing to the counts of facets, and the list names it in
  `unavailableProjects`; in the related counts of an item it adds nothing and is
  named in `ItemState.unavailableProjects`. The order of a new pin is not made up while a shared project does not answer:
  the pin is refused. A personal read that the counting on the device needs and that fails leaves the server's counts
  as they are, for every facet of the request.
- **The projects of an original.** An item of the person's own that has copies shows their projects among its own, in
  lists and on its page, from the answer on copies (`GET /api/shared-projects/copies`); a facet of Projects counts
  them for the copies left out. The server's facet counts `item_relations` alone, so the person's own facet never
  names a project of a space that an item of theirs is linked to by a pointer. Removing such a project on the original's page removes the link of the copy in its
  space and a link of the person's own to the same project. A health record keeps its take-out. A search match of an
  original takes the project from the match of its copy where it has none.
  An item of the person's own can also hold a link of its own into a shared project, as can any item with a relation
  into a space. The personal tenant answers such a target by its space alone, and `SharedTargets` names it in every
  list, page and write answer: its database is the one the relation points to, and its name that of the shared project
  with that id, else of the project the answer on copies names, else the title read in its space. A project has the
  color the answer on copies gives it and none where that does not name it, and the root of a shared project its mark.
  A target left without a name, one the space no longer has or one whose title cannot be read, is left out. The targets
  are named before the projects of the copies are added, so a project linked both ways stands once. A list reads the
  titles still missing side by side, each target once. A page and a write answer ask for the answer on copies. A list
  takes the one already read, and a list of people, companies, files or health records asks for it only where a target
  is no shared root, so links to shared roots cost a list no request.

What a write of a screen does where the person shares projects:

| Write | Where it goes |
|---|---|
| create, upload | the screen's own tenant |
| an item's values, relations, page, deletion | the tenant that holds the item when the write is made |
| the areas of a shared project, the personal parent of its root | the person's place (`PUT /api/shared-projects/:id/place`) |
| a pin | the item's tenant, one more than the highest pinned order of all tenants |
| a link of an item of a shared project with a personal one | the inverse relation at the personal item |
| the root of a shared project under any parent outside the personal tenant | refused (`PROJECT_SHARED`) |
| a project to a parent in another tenant | a question and a move of the item (`NeedsItemMove`) |
| the deletion of the root of a shared project | refused |

A health record of a shared project is read-only for every member, editors included. A write of a project's areas
together with other values writes the areas last.

A viewer of a shared project may change `pinned`, its areas, the parent of its root and every property the schema
marks `personal`, which are their own; every other write to a row they only read is ignored.

- **Search** asks every space of the person in one batched read
  (`BatchedSpaceSearches`). The server orders by a rank it does
  not answer, so the lists are interleaved, the personal one first, cut to the limit of the group, with the total of
  all; an id counts once and a copy whose original matched is left out. A match of a space carries the name of its project.
- **Unreachable project.** A shared tenant that cannot be read is named where the screen can say it, and empties
  nothing else; a lost space is forgotten by `ItemTenants`.
- **Offline.** The places, the copies and a project's personal links are kept, and a place write waits in the queue,
  shown in the kept places. The warm-up reads the list of all projects and the pins through the merged classes, so what
  is kept has the keys the lists ask with.

## Decisions

- [`docs/adr/2026-10-24-monorepo-holds-backend-web-and-mobile.md`](../../docs/adr/2026-10-24-monorepo-holds-backend-web-and-mobile.md)
- [`docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md`](../../docs/adr/2026-10-24-kotlin-multiplatform-below-native-mobile-ui.md)
- [`docs/adr/2026-10-24-mobile-backend-calls-through-shared-data-layer.md`](../../docs/adr/2026-10-24-mobile-backend-calls-through-shared-data-layer.md)
- [`docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md`](../../docs/adr/2026-10-24-shared-screen-viewmodel-lifecycle-and-native-hosting.md)
- [`docs/adr/2026-10-24-app-owned-mobile-navigation-through-feature-routers.md`](../../docs/adr/2026-10-24-app-owned-mobile-navigation-through-feature-routers.md)
- [`docs/adr/2026-10-24-mobile-copy-localized-natively-from-typed-state.md`](../../docs/adr/2026-10-24-mobile-copy-localized-natively-from-typed-state.md)
- [`docs/adr/2026-11-20-mobile-screens-follow-the-sync-socket.md`](../../docs/adr/2026-11-20-mobile-screens-follow-the-sync-socket.md)
- [`docs/adr/2026-11-22-mobile-apps-index-imap-history-over-their-own-tls-connection.md`](../../docs/adr/2026-11-22-mobile-apps-index-imap-history-over-their-own-tls-connection.md)
- [`docs/adr/2026-11-22-mobile-keeps-mail-thread-lists-in-a-file-cache.md`](../../docs/adr/2026-11-22-mobile-keeps-mail-thread-lists-in-a-file-cache.md)
- [`docs/adr/2026-11-26-the-wake-guard-holds-the-volume-up-with-undocumented-uikit-internals.md`](../../docs/adr/2026-11-26-the-wake-guard-holds-the-volume-up-with-undocumented-uikit-internals.md)
- [`docs/adr/2026-11-27-the-document-scanner-is-the-one-uikit-view-controller-of-the-apple-app.md`](../../docs/adr/2026-11-27-the-document-scanner-is-the-one-uikit-view-controller-of-the-apple-app.md)
- [`docs/adr/2026-12-03-the-message-composer-is-the-second-uikit-view-controller-of-the-apple-app.md`](../../docs/adr/2026-12-03-the-message-composer-is-the-second-uikit-view-controller-of-the-apple-app.md)
- [`docs/adr/2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md`](../../docs/adr/2026-12-19-mobile-the-calendar-merges-a-persons-tenants-on-the-device.md)
- [`docs/adr/2026-12-19-mobile-plans-the-reminders-of-every-tenant-the-person-belongs-to.md`](../../docs/adr/2026-12-19-mobile-plans-the-reminders-of-every-tenant-the-person-belongs-to.md)
- [`docs/adr/2026-12-14-projects-form-a-tree-through-a-self-relation-and-a-parent-reads-its-subtree.md`](../../docs/adr/2026-12-14-projects-form-a-tree-through-a-self-relation-and-a-parent-reads-its-subtree.md)
- [`docs/adr/2026-12-24-mobile-the-mac-app-draws-its-control-layer-in-liquid-glass.md`](../../docs/adr/2026-12-24-mobile-the-mac-app-draws-its-control-layer-in-liquid-glass.md)
- [`docs/adr/2026-12-25-mobile-an-item-is-routed-to-the-tenant-the-reads-named.md`](../../docs/adr/2026-12-25-mobile-an-item-is-routed-to-the-tenant-the-reads-named.md)
- [`docs/adr/2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown.md`](../../docs/adr/2026-12-28-mobile-a-project-is-shared-and-its-space-is-never-shown.md)
- [`docs/adr/2026-09-10-no-speculative-generality-beyond-issue-scope.md`](../../docs/adr/2026-09-10-no-speculative-generality-beyond-issue-scope.md)
