import AuthFeature
import CalendarFeature
import CollectionsFeature
import CoreKit
import DesignSystem
import HabitsFeature
import JournalFeature
import MailFeature
import SempFeature
import SleepFeature
import SwiftUI
import TasksFeature

/// The content of one window: a tab per section of the app, each with its own navigation stack. Each window creates its
/// own composition, so windows share neither screen models nor navigation.
struct AppScene: View {

    // MARK: - Properties
    @StateObject private var composition: AppComposition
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
        let composition = composition
        let selectedTab = $selectedTab
        let sempSelected = $sempSelected
        let itemZoom = itemZoom
        SessionGate(viewModel: SessionViewModel(model: composition.models.makeSession())) { user in
            SceneTabs(
                composition: composition,
                selectedTab: selectedTab,
                selection: SceneTab.selection(selectedTab, sempSelected: sempSelected, chat: composition.sempChat),
                showsSempTab: showsSempTab
            )
                .onChange(of: sempSelected.wrappedValue) { _, selected in
                    if selected { sempSelected.wrappedValue = false }
                }
                .environment(\.itemZoomNamespace, itemZoom)
                .modifier(LiveUpdates(models: composition.models))
                .modifier(UndoBridge(registrar: composition.undo))
                .modifier(
                    NotificationUpkeep(
                        notifications: composition.notifications,
                        account: AppNotifications.account(of: user),
                        signIn: user.signIn
                    )
                )
        } signedOut: {
            AuthScreenFactory.login(
                makeModel: { composition.models.makeLogin() },
                router: AppAuthRouter(context: composition.navigation)
            )
                .task { await composition.preview.watch(models: composition.models) }
        } clearUp: { ended in
            await Self.clearUp(composition, after: ended)
        }
        .modifier(PreviewFallbackNotice(support: composition.preview))
        .task { await composition.preview.start(models: composition.models) }
        .task { await composition.undo.observe() }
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

// MARK: - Session
private extension AppScene {

    /// Removes what the tabs of the sign-in `ended` leave in the scene and in the process.
    static func clearUp(_ composition: AppComposition, after ended: Int?) async {
        // The tabs made ahead hold the data of the session that ended; the next sign-in makes its own.
        composition.preparedTabs.discard()
        // The stacks of the ended session's tabs are gone; a tab shown again registers its new stack.
        composition.navigation.reset()
        // The chat of the ended session must not open again with the next one.
        composition.sempChat.dismiss()
        // The window and its undo manager stay, and a shake must not offer the changes of the ended session.
        composition.undo.clear()
        // Last, as the next tabs do not wait for it: the reconcile they ask for does.
        await composition.notifications?.signedOut(of: ended)
    }
}

// MARK: - Subviews
extension AppScene {

    /// Whether the tab bar shows Semp's button: on an iPhone-sized window only, where the tab bar is at the bottom.
    private var showsSempTab: Bool {
        #if os(iOS)
        horizontalSizeClass == .compact
        #else
        false
        #endif
    }

    @ViewBuilder
    static func destinationContent(_ destination: AppDestination, composition: AppComposition) -> some View {
        switch destination {
        case .pending, .profile, .sempProjectAgent, .sempSpaceRun, .sempStatus, .appBlockingSettings, .projectSharing:
            ShellDestination(destination: destination, composition: composition)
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
        case .mailList, .mailThread, .mailFolders, .mailCompose, .projectMail, .projectMailThread, .projectMailSignals:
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
        case .pending, .profile, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .notes, .inbox, .mailList, .mailThread, .mailFolders, .mailCompose, .projectMail,
             .projectMailThread, .projectMailSignals, .sempProjectAgent, .sempSpaceRun, .sempStatus,
             .appBlockingSettings, .recordings, .transcript, .habits,
             .projectSharing:
            EmptyView()
        }
    }

    /// The Mail screens, type-erased: with their cases inline the destination provider's result type grows so deep
    /// that the Swift compiler crashes lowering the closure that `SceneTabs` hands to NavigatorUI (the crash it
    /// already notes for method references).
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
        case .projectMail(let projectId, let tab, let space):
            AnyView(
                MailScreenFactory.projectMail(
                    makeModel: {
                        composition.models.makeSpace(spaceId: space).makeProjectMail(projectId: projectId)
                    },
                    router: composition.mailRouter(in: tab)
                )
            )
        case .projectMailThread(let threadId, let tab, let space):
            AnyView(
                MailScreenFactory.projectMailThread(
                    spaceId: space,
                    makeModel: {
                        composition.models.makeSpace(spaceId: space).makeProjectMailThread(threadId: threadId)
                    },
                    router: composition.mailRouter(in: tab)
                )
            )
        case .mailCompose(let start):
            AnyView(MailScreenFactory.compose { composition.models.makeMailCompose(start: start) })
        case .projectMailSignals(let projectId, _):
            AnyView(
                MailScreenFactory.projectSignals { composition.models.makeProjectMailSignals(projectId: projectId) }
            )
        case .pending, .profile, .tasks, .details, .collection, .collectionItem, .itemSheet, .sleepPlan,
             .sleepNight, .calendars, .invitations, .newItem, .notes, .inbox, .sempProjectAgent, .sempSpaceRun,
             .sempStatus, .appBlockingSettings, .recordings, .transcript, .calendarAgenda, .habits, .projectSharing:
            AnyView(EmptyView())
        }
    }
}

// MARK: - Destinations
extension AppScene {

    /// The view of `destination`; a sheet gets a Semp bubble of its own, because it covers the one of the scene.
    static func destinationView(_ destination: AppDestination, composition: AppComposition) -> some View {
        MovedDestination(destination, composition: composition)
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
