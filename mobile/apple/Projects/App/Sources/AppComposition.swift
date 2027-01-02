import Combine
import CoreKit
import Dependencies
import DesignSystem
import Foundation
import SwiftUI

/// Everything one app scene shares: the screen model factory over one Kotlin SDK, the navigation of its tabs and
/// the routers that features use. A scene owns exactly one composition. The root navigator of its tabs stays out
/// of it: `SceneTabs` holds it for as long as the tabs of one session, so that the closures NavigatorUI keeps in the
/// root navigation state never lead back to what holds that state (see `SceneTabs.body`).
@MainActor
final class AppComposition: ObservableObject {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    let navigation: NavigationContext
    let overviewRouter: AppOverviewRouter
    let calendarRouter: AppCalendarRouter
    let journalRouter: AppJournalRouter
    /// The notifications of the process, which every scene shares; nil in tests that leave the system alone.
    let notifications: AppNotifications?
    /// The Semp chat and its bubble: whether the chat is open, what it shows, and where the bubble can pick up objects.
    let sempChat = SempChatPresenter()
    let dropTargets = DropTargetRegistry()
    /// Whether the bubble is docked in Semp's button of the tab bar or floats.
    let sempDock = SempDock()
    /// The changes a shake takes back: made once, for the undo managers of the window outlive each session.
    let undo: UndoRegistrar
    /// The tab the person is on, which the pages the chat opens appear in.
    var currentTab = AppTab.overview {
        didSet { navigation.shownTab = currentTab }
    }
    /// The models of the tabs not opened yet, made ahead so that they open on their content.
    let preparedTabs: PreparedTabModels
    /// The pause before opening another app, which the process shares: one scene shows its strip.
    let pause: AppPausePresenter
    /// The preview backend of a preview build: its check, the fallback to production and the sign-in of its test user.
    let preview = PreviewSupport()
    let bannerStyle = BannerStyle()

    // MARK: - Init
    /// A scene's composition over the device services of the process, which `notifications` owns and every scene is
    /// given; the scene's screen models are made over them and the composition creates none of its own.
    convenience init(deviceServices: DeviceServices, notifications: AppNotifications?) {
        self.init(models: SceneContainer().screenModelFactory(deviceServices)(), notifications: notifications)
    }

    /// A composition over the given screen models; tests pass a factory whose session is already signed in.
    init(
        models: any ScreenModelFactory,
        notifications: AppNotifications? = nil,
        pause: AppPausePresenter = .shared
    ) {
        let navigation = NavigationContext()
        self.models = models
        self.pause = pause
        self.notifications = notifications
        self.navigation = navigation
        undo = UndoRegistrar(model: models.makeUndo())
        preparedTabs = PreparedTabModels(models: models)
        overviewRouter = AppOverviewRouter(context: navigation)
        calendarRouter = AppCalendarRouter(context: navigation)
        journalRouter = AppJournalRouter(context: navigation)
        navigation.pagePath = { [weak self] itemId, space in
            await self?.models(in: space).pagePath(itemId: itemId)
        }
    }

    // MARK: - Spaces
    /// The factory of the models of the screens that show the shared space `space`, or the person's own when `space` is
    /// nil: a screen of a space gets every model from it, so that none is made over the person's own data.
    func models(in space: String?) -> any ContentScreenModelFactory {
        guard let space else { return models }
        return models.makeSpace(spaceId: space)
    }

    /// The model of the member picker of the shared space `space`, marking the users `chosen`. The person's own data
    /// has no members to pick, so there it is an empty picker no screen reaches.
    func makeMemberPicker(in space: String?, chosen: [String]) -> any MemberPickerScreenModel {
        guard let space else { return ScriptedMemberPickerScreenModel(state: MemberPickerState(phase: .content)) }
        return models.makeSpace(spaceId: space).makeMemberPicker(chosen: chosen)
    }

    /// The picker of whom to invite to an event, which an event of a shared space has none of: there it is an empty
    /// picker no screen reaches, for the person's own data and a space share the sheet.
    func makeInviteePicker(in space: String?, invitesByMail: Bool) -> any InviteePickerScreenModel {
        guard space == nil else { return ScriptedInviteePickerScreenModel(state: InviteePickerState()) }
        return models.makeInviteePicker(invitesByMail: invitesByMail)
    }

    /// Closes the screens of each project the person loses, and has the screens of each item that moved follow it,
    /// until the surrounding task ends with the scene, which also ends the waits for abandoned deletions.
    func watchLostSpaces() async {
        let lost = models.makeLostSpaces()
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.closeScreens(lostFrom: lost) }
            group.addTask { await self.followMoves(of: lost) }
        }
        navigation.endAbandonedDeletions()
    }

    private func closeScreens(lostFrom lost: any LostSpacesModel) async {
        for await id in lost.ids() {
            sempChat.closeSpace(id)
            navigation.closeSpace(id, name: lost.projectName(of: id))
            await notifications?.removeDelivered(ofSpace: id)
        }
    }

    private func followMoves(of lost: any LostSpacesModel) async {
        for await item in lost.moved() {
            navigation.moved.record(item)
            sempChat.move(item)
        }
    }

    // MARK: - Semp
    /// The router of the bubble and of the Semp pages on a tab's stack: it opens the chat on the page it is asked for.
    private(set) lazy var sempRouter = AppSempRouter(
        presenter: sempChat,
        context: navigation,
        tab: { [weak self] in self?.currentTab ?? .overview },
        insideChat: false
    )

    /// The router of the pages inside the chat: it pushes onto the chat's own stack.
    private(set) lazy var chatRouter = AppSempRouter(
        presenter: sempChat,
        context: navigation,
        tab: { [weak self] in self?.currentTab ?? .overview },
        insideChat: true
    )

    /// The router of an agent page or a run on the stack of `tab`; `space` is the shared space it shows, nil for the
    /// person's own.
    func sempRouter(in tab: AppTab, space: String?) -> AppSempRouter {
        guard let space else { return sempRouter }
        return AppSempRouter(presenter: sempChat, context: navigation, tab: { tab }, insideChat: false, space: space)
    }

    // MARK: - Notifications
    /// Sends when a tapped notification waits for a scene, and once when a scene subscribes.
    var notificationArrivals: AnyPublisher<Void, Never> {
        notifications?.targetArrivals.eraseToAnyPublisher() ?? Empty().eraseToAnyPublisher()
    }

    /// Opens what the tapped notification waiting for a scene leads to, if one waits and this scene takes it.
    func openTappedNotification() {
        guard let target = notifications?.takeTarget() else { return }
        navigation.open(target, chat: sempChat)
    }

    // MARK: - Routers
    /// The router of an Inbox that sits on the stack of `tab`; what a decision created opens over that stack.
    func inboxRouter(in tab: AppTab) -> AppInboxRouter {
        AppInboxRouter(context: navigation, tab: tab)
    }

    /// The router of a Collections screen that sits on the stack of `tab`.
    func collectionsRouter(in tab: AppTab, space: String? = nil) -> AppCollectionsRouter {
        AppCollectionsRouter(context: navigation, tab: tab, space: space)
    }

    /// The router of a Tasks screen that sits on the stack of `tab`; it opens Podrobnosti over that stack.
    func tasksRouter(in tab: AppTab, space: String? = nil) -> AppTasksRouter {
        AppTasksRouter(context: navigation, tab: tab, space: space)
    }

    /// The router of a Podrobnosti sheet presented over the stack of `tab`.
    func itemDetailsRouter(in tab: AppTab, space: String? = nil) -> AppItemDetailsRouter {
        AppItemDetailsRouter(context: navigation, tab: tab, space: space)
    }

    /// The router of a recordings, transcript or event page screen that sits on the stack of `tab`; `space` is the
    /// shared space whose recordings the screen shows.
    func recordingsRouter(in tab: AppTab, space: String? = nil) -> AppRecordingsRouter {
        AppRecordingsRouter(context: navigation, tab: tab, space: space)
    }

    /// The router of the habits screen that sits on the stack of `tab`.
    func habitsRouter(in tab: AppTab) -> AppHabitsRouter {
        AppHabitsRouter { [weak self] taskId, spaceId in
            guard let self else { return AnyView(EmptyView()) }
            let target = ItemDetailsTarget(kind: .task, id: taskId, tab: tab, space: spaceId)
            // The habits present them in a sheet of their own, which no stack knows: the sheet follows a move of its
            // task itself and tells that it opened, and no later screen of a stack covers it.
            return AnyView(
                MovedDestination(.details(target), composition: self)
                    .environment(\.stackDepth, nil)
                    .onAppear { [weak self] in _ = self?.navigation.moved.opened() }
            )
        }
    }

    /// The router of a notes screen that sits on the stack of `tab`.
    func notesRouter(in tab: AppTab, space: String? = nil) -> AppNotesRouter {
        AppNotesRouter(context: navigation, tab: tab, space: space)
    }
}
