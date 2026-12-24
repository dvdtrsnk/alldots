import AuthFeature
import CalendarFeature
import CollectionsFeature
import CoreKit
import DesignSystem
import HabitsFeature
import JournalFeature
import MailFeature
import NavigatorUI
import SempFeature
import SleepFeature
import SwiftUI
import TasksFeature

/// The content of one window: a tab per section of the app, each with its own navigation stack. Each window creates its
/// own composition, so windows share neither screen models nor navigation.
struct AppScene: View {

    // MARK: - Properties
    @StateObject private var composition: AppComposition
    @State private var rootNavigator = Navigator(configuration: .init())
    @State private var selectedTab: AppTab
    /// Set by Semp's button of the tab bar and cleared at once, which moves the tab bar back to `selectedTab`.
    @State private var sempSelected = false
    /// Where an item on a screen and the sheet of its details find each other, for the sheet to grow out of it.
    @Namespace private var itemZoom
    @Environment(\.horizontalSizeClass)
    private var horizontalSizeClass

    // MARK: - Init
    /// `composition` runs once per scene, when SwiftUI creates the state object. The window opens on `selectedTab`.
    init(composition: @autoclosure @escaping () -> AppComposition, selectedTab: AppTab = .overview) {
        _composition = StateObject(wrappedValue: composition())
        _selectedTab = State(initialValue: selectedTab)
    }

    // MARK: - Body
    var body: some View {
        // NavigatorUI keeps the destination provider below in the root navigation state for as long as that state
        // lives, and the root navigator is this view's state. So every closure here calls static functions and
        // captures only the composition, which holds no root navigation state: capturing `self` would make the root
        // navigation state keep itself, the composition and its Kotlin SDK alive after the window closes. The
        // provider captures the composition weakly as well, because the environment holding the root navigator can
        // outlive the window: AppKit kept a closed macOS window's tab bar environment, root navigator included, alive
        // in SceneLifetimeTests.
        let composition = composition
        let rootNavigator = $rootNavigator
        let selectedTab = $selectedTab
        let sempSelected = $sempSelected
        let itemZoom = itemZoom
        SessionGate(viewModel: SessionViewModel(model: composition.models.makeSession())) { user in
            Self.tabs(
                composition,
                rootNavigator: rootNavigator.wrappedValue,
                selectedTab: selectedTab,
                selection: SceneTab.selection(selectedTab, sempSelected: sempSelected, chat: composition.sempChat),
                showsSempTab: showsSempTab
            )
                .onChange(of: sempSelected.wrappedValue) { _, selected in
                    if selected { sempSelected.wrappedValue = false }
                }
                .environment(\.itemZoomNamespace, itemZoom)
                .modifier(LiveUpdates(models: composition.models))
                .modifier(UndoBridge(model: composition.models.makeUndo()))
                .modifier(
                    NotificationUpkeep(
                        notifications: composition.notifications,
                        account: AppNotifications.account(of: user)
                    )
                )
        } signedOut: {
            AuthScreenFactory.login(
                makeModel: { composition.models.makeLogin() },
                router: AppAuthRouter(context: composition.navigation)
            )
                .task { await composition.preview.watch(models: composition.models) }
                .task {
                    // The tabs made ahead hold the data of the session that ended; the next sign-in makes its own.
                    composition.preparedTabs.discard()
                    // The stacks of the ended session's tabs are gone; a tab shown again registers its new stack.
                    composition.navigation.reset()
                    // The root navigator keeps the destination provider of the ended session, and NavigatorUI crashes
                    // when the tabs of the next one replace it: freeing the old provider writes to the dictionary that
                    // is being written.
                    rootNavigator.wrappedValue = Navigator(configuration: .init())
                    // The chat of the ended session must not open again with the next one.
                    composition.sempChat.dismiss()
                    await composition.notifications?.signedOut()
                }
        }
        .modifier(PreviewFallbackNotice(support: composition.preview))
        .task { await composition.preview.start(models: composition.models) }
        .passwordResetLinks(models: composition.models, navigation: composition.navigation)
        .serverEnvironmentMenu(models: composition.models, navigation: composition.navigation) {
            composition.preview.refresh(models: composition.models)
        }
        // Below the wake guard, so an alarm that opens the app shows at once instead of waiting for the animation.
        .launchCover(over: composition.sempDock)
        .wakeGuard(makeModel: { composition.models.makeWakeGuard() }, navigation: composition.navigation)
        // The document scanner `ScanIntoInboxIntent` asks for, shown by the one active scene that claims it.
        .modifier(ScanPresentation(presenter: .shared))
        // The screen `ShowUnknownAppIntent` asks for, shown by the one active scene that claims it.
        .modifier(UnknownAppPresentation(presenter: .shared) {
            composition.sempChat.dismiss()
            composition.navigation.dismissAllPresented()
        })
    }
}

// MARK: - Subviews
private extension AppScene {

    /// Whether the tab bar shows Semp's button: on an iPhone-sized window only, where the tab bar is at the bottom.
    var showsSempTab: Bool {
        #if os(iOS)
        horizontalSizeClass == .compact
        #else
        false
        #endif
    }

    static func tabs(
        _ composition: AppComposition,
        rootNavigator: Navigator,
        selectedTab: Binding<AppTab>,
        selection: Binding<SceneTab>,
        showsSempTab: Bool
    ) -> some View {
        // The banner sits above the tab view rather than in a top safe-area inset of it: iOS lays the tabs' navigation
        // bars out under such an inset, so the banner covered their buttons.
        VStack(spacing: 0) {
            SyncStatusBanner(viewModel: SyncStatusViewModel(model: composition.models.makeSyncStatus()))
            PauseChipHost(presenter: composition.pause, composition: composition)
            TabView(selection: selection) {
                Tab(value: SceneTab.area(.overview)) {
                    Self.stack(.overview, composition) { OverviewTab.root(composition) }
                } label: {
                    Label("tab.overview", systemImage: "list.bullet.rectangle.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.overviewTab)
                Tab(value: SceneTab.area(.calendar)) {
                    Self.stack(.calendar, composition) { CalendarTab.root(composition) }
                } label: {
                    // SF Symbols has no filled `calendar`, so the app brings its own.
                    Label("tab.calendar", image: "calendar.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.calendarTab)
                Tab(value: SceneTab.area(.journal)) {
                    Self.stack(.journal, composition) { JournalTab.root(composition) }
                } label: {
                    Label("tab.journal", systemImage: "book.fill")
                }
                .accessibilityIdentifier(AppIdentifiers.journalTab)
                // Semp's button, which the system draws apart from the tabs at the trailing end of an iPhone's tab
                // bar. It opens no page: the Semp bubble docks over it (`SempDock`) and takes its touches. Where the
                // tab bar is a sidebar or a top bar (iPad, macOS) the bubble floats and the button is not shown.
                Tab(value: SceneTab.semp, role: SceneTab.sempRole) {
                    Color.clear
                } label: {
                    Label { Text("tab.semp") } icon: { SempButtonIcon() }
                }
                .hidden(!showsSempTab)
                .accessibilityIdentifier(AppIdentifiers.sempTab)
            }
            .adaptiveTabNavigation()
            // A closure, not a method reference: Swift 6.2.1 crashed reabstracting the actor-isolated opaque view
            // method.
            .onNavigationProvidedView(AppDestination.self) { [weak composition] destination in
                if let composition {
                    // Erased: the nested opaque type of the destinations crashed the Swift 6.2.1 compiler here.
                    AnyView(Self.destinationView(destination, composition: composition))
                }
            }
            .navigationRoot(rootNavigator)
        }
        .sempOverlay(composition)
        .landsLaunchDot(showsSempTab)
        .onAppear { composition.currentTab = selectedTab.wrappedValue }
        .onChange(of: selectedTab.wrappedValue, initial: true) { _, tab in composition.bannerStyle.select(tab) }
        .onChange(of: selectedTab.wrappedValue) { _, tab in composition.currentTab = tab }
        .environment(\.bannerStyle, composition.bannerStyle)
        .onReceive(composition.navigation.tabRequests) { tab in selectedTab.wrappedValue = tab }
        // The screens of a space the person loses close, for as long as the tabs are on screen.
        .task { await composition.watchLostSpaces() }
        .modifier(LostSpaceNotice(presentation: composition.navigation.lostSpace))
        // Once the first tab is on screen, the other tabs read their content ahead of being opened.
        .task { await prepareOtherTabs(composition) }
        // Signed in: a tapped notification opens.
        .onReceive(composition.notificationArrivals) { composition.openTappedNotification() }
    }

    /// Cancelled when the tabs go away, as on signing out: nothing is made ahead for a session that ended.
    static func prepareOtherTabs(_ composition: AppComposition) async {
        guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
        composition.preparedTabs.prepare(today: IsoDay.today())
    }

    /// One tab's navigation stack around `root`; the stack registers itself with the scene's navigation each time its
    /// root appears.
    static func stack<Root: View>(
        _ tab: AppTab,
        _ composition: AppComposition,
        @ViewBuilder root: @escaping () -> Root
    ) -> some View {
        TabStack(tab: tab, composition: composition, root: root)
    }

    /// The view of `destination`; a sheet gets a Semp bubble of its own, because it covers the one of the scene.
    static func destinationView(_ destination: AppDestination, composition: AppComposition) -> some View {
        destinationContent(destination, composition: composition)
            .sempSheetBubble(composition, enabled: destination.presentsAsSheet)
            .coveredByLaterScreens(waitsForSheets: destination.space != nil)
    }

    @ViewBuilder
    static func destinationContent(_ destination: AppDestination, composition: AppComposition) -> some View {
        switch destination {
        case .pending, .profile, .sempProjectAgent, .sempSpaceRun, .sempStatus, .appBlockingSettings:
            ShellDestination(destination: destination, composition: composition)
        case .space(let spaceId, let name, let tab):
            SpaceDestination(spaceId: spaceId, name: name, tab: tab, composition: composition)
        case .tasks(let start, let tab, let space):
            TasksDestination(start: start, tab: tab, space: space, composition: composition)
        case .details(let target): Self.detailsView(target, composition: composition)
        case .collection(let target, let tab, let space):
            CollectionDestination(target: target, tab: tab, space: space, composition: composition)
        case .notes(let itemId, let tab, let trail, let focusTitle, let space):
            NotesDestination(
                itemId: itemId, tab: tab, trail: trail, focusTitle: focusTitle, space: space, composition: composition
            )
        case .inbox(let tab):
            InboxDestination(tab: tab, composition: composition)
        case .recordings, .transcript:
            Self.recordingsDestinationView(destination, composition: composition)
        case .habits(let tab):
            HabitsScreenFactory.habits(
                makeModel: { composition.models.makeHabits() },
                router: composition.habitsRouter(in: tab)
            )
        case .collectionItem(let itemId, let databaseKey, let tab, let space):
            CollectionsScreenFactory.item(
                itemId: itemId,
                databaseKey: databaseKey,
                makeModel: { composition.models(in: space).makeItem(itemId: itemId, databaseKey: databaseKey) },
                makeNote: { composition.models(in: space).makeNoteEditor(source: $0) },
                memberPicker: Self.memberPicker(in: space, composition: composition),
                router: composition.collectionsRouter(in: tab, space: space)
            )
        case .itemSheet(let itemId, let databaseKey, let tab, let space):
            CollectionsScreenFactory.itemSheet(
                itemId: itemId,
                makeModel: { composition.models(in: space).makeItem(itemId: itemId, databaseKey: databaseKey) },
                makeNote: { composition.models(in: space).makeNoteEditor(source: $0) },
                memberPicker: Self.memberPicker(in: space, composition: composition),
                router: AppCollectionsRouter(context: composition.navigation, tab: tab, closesSheet: true, space: space)
            )
        case .sleepPlan, .sleepNight:
            SleepDestination(destination: destination, composition: composition)
        case .calendars, .invitations, .newItem, .calendarAgenda:
            calendarView(destination, composition: composition)
        case .mailList, .mailThread, .mailFolders, .mailCompose, .projectMailSignals:
            mailView(destination, composition: composition)
        }
    }

    /// The screens and sheets the Calendar tab opens.
    @ViewBuilder
    static func calendarView(_ destination: AppDestination, composition: AppComposition) -> some View {
        switch destination {
        case .calendars:
            CalendarsSheet(composition: composition)
        case .invitations:
            InvitationsSheet(composition: composition)
        case .newItem(let day, let startMinutes):
            NewItemSheet(day: day, startMinutes: startMinutes, composition: composition)
        case .calendarAgenda(let day, let searching):
            CalendarScreenFactory.agenda(
                day: day,
                searching: searching,
                makeModel: { composition.models.makeCalendarAgenda(from: $0) },
                router: composition.calendarRouter
            )
        case .pending, .profile, .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .notes, .inbox, .mailList, .mailThread, .mailFolders, .mailCompose, .projectMailSignals,
             .sempProjectAgent, .sempSpaceRun, .sempStatus, .appBlockingSettings, .recordings, .transcript, .habits:
            EmptyView()
        }
    }

    /// The Mail screens, type-erased: with their cases inline the destination provider's result type grows so deep
    /// that the Swift compiler crashes lowering the closure that `tabs` hands to NavigatorUI (the crash `tabs` already
    /// notes for method references).
    static func mailView(_ destination: AppDestination, composition: AppComposition) -> AnyView {
        switch destination {
        case .mailList(let start, let title, let tab):
            AnyView(
                MailScreenFactory.threads(
                    title: title,
                    makeModel: { composition.models.makeMailThreads(start: start) },
                    router: composition.mailRouter(in: tab)
                )
            )
        case .mailThread(let threadId, let tab):
            AnyView(
                MailScreenFactory.thread(
                    makeModel: { composition.models.makeMailThread(threadId: threadId) },
                    router: composition.mailRouter(in: tab)
                )
            )
        case .mailFolders(let tab):
            AnyView(
                MailScreenFactory.folders(
                    makeModel: { composition.models.makeMailFolders() },
                    router: composition.mailRouter(in: tab)
                )
            )
        case .mailCompose(let start):
            AnyView(MailScreenFactory.compose { composition.models.makeMailCompose(start: start) })
        case .projectMailSignals(let projectId):
            AnyView(
                MailScreenFactory.projectSignals { composition.models.makeProjectMailSignals(projectId: projectId) }
            )
        case .pending, .profile, .space, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .calendars, .invitations, .newItem, .notes, .inbox, .sempProjectAgent, .sempSpaceRun,
             .sempStatus, .appBlockingSettings, .recordings, .transcript, .calendarAgenda, .habits:
            AnyView(EmptyView())
        }
    }
}

// MARK: - Member picker
extension AppScene {

    /// The picker of the members of the space `space` that an item screen opens over a member property.
    @MainActor
    static func memberPicker(
        in space: String?,
        composition: AppComposition
    ) -> @MainActor (_ chosen: [String], _ confirmed: @escaping @MainActor ([String]) -> Void) -> AnyView {
        { chosen, confirmed in
            AnyView(
                TasksScreenFactory.memberPicker(
                    makeModel: { composition.makeMemberPicker(in: space, chosen: chosen) },
                    confirmed: confirmed
                )
            )
        }
    }
}
