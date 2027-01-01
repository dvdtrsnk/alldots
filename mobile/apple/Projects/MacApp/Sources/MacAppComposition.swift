import AppKit
import Combine
import CoreKit
import Dependencies
import MacCollections
import MacHabits
import MacInbox
import MacJournal
import MacKit
import MacMail
import MacNotes
import MacRecordings
import MacSemp
import MacSettings
import MacSharing
import MacShell
import MacSleep
import MacTasks

/// What the whole app shares: the screen models over one Kotlin SDK, the session, the notifications, the undo and the
/// preview of a preview build. The windows share it all, so a change made in one shows in the others at once and
/// signing out signs every window out; only their navigation is their own (`MacWindowModel`).
@MainActor
final class MacAppComposition: ObservableObject {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    let pages: MacPageFactory
    let session: ScreenStore<SessionState, SessionAction, Never>
    let notifications: MacNotifications
    /// The preview backend of a preview build: its check, the fallback to production and the sign-in of its test user.
    let preview = PreviewSupport()
    let undo: MacUndo
    /// What would be lost if the app quit or the person signed out.
    let openWork: MacOpenWork
    let preferences: MacShellPreferences

    // MARK: - Published Properties
    /// What the windows of the person signed in share; nil while nobody is.
    @Published private(set) var shell: MacShellModel?
    /// The password-reset link whose form waits for a window to show over.
    @Published var passwordReset: PasswordResetLink?

    // MARK: - Properties
    private var observations: Set<AnyCancellable> = []
    /// The person `shell` belongs to.
    private var person: SessionUser?
    private let defaults: UserDefaults

    // MARK: - Areas
    static let areas: [any MacAreaPages.Type] = [
        MacMailPages.self, MacInboxPages.self, MacJournalPages.self, MacCalendarWithPeople.self, MacTasksPages.self,
        MacCollectionsPages.self, MacSempPages.self,
        MacHabitsPages.self, MacSleepPages.self, MacRecordingsPages.self, MacNotesPages.self, MacSettingsPages.self,
        MacSharingPages.self
    ]

    // MARK: - Init
    convenience init() {
        let device = SharedDeviceNotifications()
        self.init(
            models: SceneContainer().screenModelFactory(device.deviceServices)(),
            notifications: MacNotifications(service: device, preferences: device, center: SystemNotificationCenter())
        )
    }

    init(
        models: any ScreenModelFactory,
        notifications: MacNotifications,
        defaults: UserDefaults = .standard,
        openWork: MacOpenWork = .shared
    ) {
        self.models = models
        self.defaults = defaults
        self.openWork = openWork
        preferences = MacShellPreferences(defaults: defaults)
        self.notifications = notifications
        pages = MacPageFactory(models: models, areas: Self.areas)
        session = ScreenStore(models.makeSession())
        undo = MacUndo(model: models.makeUndo())
    }

    // MARK: - Life
    /// Starts following the session, the notifications and the undo for as long as the app runs.
    func start() {
        notifications.start()
        undo.start()
        let lost = models.makeLostSpaces().ids()
        Task { [notifications] in
            for await spaceId in lost { await notifications.removeDelivered(ofSpace: spaceId) }
        }
        session.$state
            .removeDuplicates()
            .sink { [weak self] state in
                // The publisher sends before the store holds the new state.
                Task { @MainActor in await self?.sessionChanged(to: state) }
            }
            .store(in: &observations)
        Task { [session] in await session.observe() }
        Task { [preview, models] in await preview.start(models: models) }
        // The socket does not notice at once that the Mac slept; connecting it anew reads what changed meanwhile.
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.reconnect() } }
            .store(in: &observations)
    }

    func becameActive() {
        guard case .signedIn = session.state else { return }
        notifications.reconcile()
        shell?.becameActive()
    }

    /// Opens the form of a password-reset link; any other address opens nothing.
    @discardableResult
    func openLink(_ url: URL) -> Bool {
        guard let link = PasswordResetLink(url: url) else { return false }
        passwordReset = link
        return true
    }

    /// The server the new password of `link` is sent to. A Debug build takes another one from its launch argument
    /// `-AlldotsDebugResetServer <url>`, because every link names the production server.
    static func resetServer(of link: PasswordResetLink) -> String {
        #if DEBUG
        if let server = UserDefaults.standard.string(forKey: "AlldotsDebugResetServer") { return server }
        #endif
        return link.serverUrl
    }
}

// MARK: - Session
private extension MacAppComposition {

    func sessionChanged(to state: SessionState) async {
        switch state {
        case .signedIn(let user):
            enter(user)
            models.startLiveUpdates()
            notifications.signedIn(as: user)
            notifications.reconcile()
            await notifications.askForPermissionIfUndecided()
        case .signedOut:
            models.stopLiveUpdates()
            undo.clear()
            openWork.sessionEnded()
            shell?.forgetPerson()
            // Also when the session ended while the app was not running and no shell was made.
            MacRecents.forget(in: defaults)
            shell = nil
            person = nil
            await notifications.signedOut()
        case .restoring, .unreachable: break
        }
    }

    /// Makes the shell of `user`; a session that moved to another person drops the one before with what it kept.
    func enter(_ user: SessionUser) {
        guard person?.account != user.account else { return }
        if shell != nil {
            undo.clear()
            openWork.sessionEnded()
            shell?.forgetPerson()
            shell = nil
        }
        person = user
        let shell = MacShellModel(pages: pages, preferences: preferences, defaults: defaults) { [session, openWork] in
            openWork.signOut { session.send(.signOut) }
        }
        shell.start()
        self.shell = shell
    }

    func reconnect() {
        guard case .signedIn = session.state else { return }
        models.stopLiveUpdates()
        models.startLiveUpdates()
    }
}
