import AppKit
import Combine
import CoreKit
import MacKit

/// What the windows of a signed-in person share: the overview with its counts, the projects, the sync status, the pages
/// visited lately and the arrangement of the shell. It follows its screen models for as long as it lives; the app makes
/// one when someone signs in and drops it when they sign out.
@MainActor
public final class MacShellModel: ObservableObject {

    // MARK: - Dependencies
    let pages: MacPageFactory
    public let preferences: MacShellPreferences
    let recents: MacRecents
    let storedWindows: MacStoredWindows
    let overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>
    let projects: ScreenStore<CollectionState, CollectionAction, CollectionEffect>
    let sync: ScreenStore<SyncStatusState, SyncStatusAction, Never>
    /// How many requests of Semp wait for a decision.
    let bubble: ScreenStore<SempBubbleState, SempBubbleAction, SempBubbleEffect>
    /// The invitations to projects that wait, shared by all windows.
    let invitations: ScreenStore<ProjectInvitationsState, ProjectInvitationsAction, ProjectInvitationsEffect>
    let projectEdits: MacProjectEdits
    /// Ends the session of this Mac.
    let signOut: @MainActor () -> Void
    private let present: MacProjectEdits.Present
    private let moves: MacMoves

    // MARK: - Properties
    /// The projects of each shared space, as far as the app has seen them: the tasks and mail pages of a project
    /// name no tenant.
    private(set) var sharedProjects: [String: Set<String>] = [:]
    /// The project each shared space holds, for what names only the space.
    private(set) var sharedRoots: [String: String] = [:]
    /// The window that moved a project last, which alone asks about the move.
    private(set) weak var movingWindow: MacWindowModel?
    private var windows: [WeakWindow] = []
    private var observations: [Task<Void, Never>] = []
    private var refusals: AnyCancellable?
    private var colors: AnyCancellable?
    private var answerRefusals: AnyCancellable?
    /// The window an invitation was last accepted in, which opens its project.
    private weak var accepting: MacWindowModel?

    private struct WeakWindow { weak var window: MacWindowModel? }

    // MARK: - Init
    public convenience init(
        pages: MacPageFactory,
        preferences: MacShellPreferences,
        defaults: UserDefaults = .standard,
        signOut: @escaping @MainActor () -> Void
    ) {
        self.init(pages: pages, preferences: preferences, defaults: defaults, signOut: signOut) {
            await $0.present(over: $1)
        }
    }

    /// `present` shows the alert that tells why an answer to an invitation was refused.
    init(
        pages: MacPageFactory,
        preferences: MacShellPreferences,
        defaults: UserDefaults,
        signOut: @escaping @MainActor () -> Void,
        present: @escaping MacProjectEdits.Present
    ) {
        self.present = present
        self.pages = pages
        self.preferences = preferences
        self.signOut = signOut
        recents = MacRecents(defaults: defaults)
        storedWindows = MacStoredWindows(defaults: defaults)
        // The sidebar shows the counts for as long as the app runs.
        let models = pages.models.forWindow()
        overview = ScreenStore(models.makeOverview())
        projects = ScreenStore(pages.models.makeCollection(target: .whole(databaseKey: "projects", databaseId: nil)))
        sync = ScreenStore(pages.models.makeSyncStatus())
        bubble = ScreenStore(models.makeSempBubble())
        invitations = ScreenStore(pages.models.makeProjectInvitations())
        // The columns of the table say what the status of a project may be.
        projects.send(.table(.show))
        projectEdits = MacProjectEdits(models: pages.models)
        moves = MacMoves(lostSpaces: pages.models.makeLostSpaces())
        observations = [
            Task { [overview] in await overview.observe() },
            Task { [projects] in await projects.observe() },
            Task { [sync] in await sync.observe() },
            Task { [bubble] in await bubble.observe() },
            Task { [weak self, invitations] in
                await invitations.observe { effect in
                    switch effect {
                    case .openProject(let projectId, let spaceId, let name):
                        self?.accepting?.openSharedProject(id: projectId, spaceId: spaceId, name: name)
                    }
                }
            }
        ]
        moves.follow(self)
    }

    /// Tells why a move of a project or the answer to an invitation was refused, once whichever window asked for it.
    public func start() {
        answerRefusals = invitations.$state
            .map { $0.writeFailure?.macMessage }
            .removeDuplicates()
            .compactMap { $0 }
            .receive(on: DispatchQueue.main)
            .sink { [weak self] message in
                MainActor.assumeIsolated {
                    self?.invitations.send(.dismissFailure)
                    let alert = MacAlert(
                        title: String(localized: "invitation.failed", bundle: .module), message: message
                    )
                    let window = NSApp.keyWindow
                    guard let present = self?.present else { return }
                    Task { _ = await present(alert, window) }
                }
            }
        colors = overview.$state.combineLatest(projects.$state)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] overview, projects in
                MainActor.assumeIsolated {
                    self?.rememberShared(overview, projects)
                    Self.rememberTitles(overview, projects)
                    MacProjectColors.shared.remember(Self.colors(overview, projects))
                }
            }
        refusals = projects.$state
            .map(Self.refusal)
            .removeDuplicates()
            .compactMap { $0 }
            .receive(on: DispatchQueue.main)
            .sink { [weak self] message in
                MainActor.assumeIsolated {
                    self?.projects.send(.dismissWriteFailure)
                    let alert = MacAlert(
                        title: String(localized: "project.move.refused", bundle: .module), message: message
                    )
                    let window = NSApp.keyWindow
                    Task { await alert.present(over: window) }
                }
            }
    }

    static func refusal(_ state: CollectionState) -> String? {
        switch state.tree?.refusal {
        case .ownParent: String(localized: "project.move.ownParent", bundle: .module)
        case .systemNotNestable: String(localized: "project.move.systemNotNestable", bundle: .module)
        case .cycle: String(localized: "project.move.cycle", bundle: .module)
        case .depthExceeded: String(localized: "project.move.depthExceeded", bundle: .module)
        case nil: state.writeFailure.map(\.kind.macMessage)
        }
    }

    isolated deinit {
        observations.forEach { $0.cancel() }
        moves.end()
        projectEdits.end()
    }

    // MARK: - Methods
    /// Accepts the invitation; its project then opens in `window`, if that window is still there.
    func accept(_ invitationId: String, in window: MacWindowModel) {
        accepting = window
        answer(.accept(invitationId: invitationId))
    }

    func decline(_ invitationId: String) {
        answer(.decline(invitationId: invitationId))
    }

    /// The app does not quit and the person is not signed out while the answer is on its way.
    private func answer(_ action: ProjectInvitationsAction) {
        invitations.send(action, keepingWhile: { $0.answeringId != nil })
    }

    /// The app is in front again: the counts the server changed on its own are read again.
    public func becameActive() {
        overview.send(.refresh)
        projects.send(.refresh)
        bubble.send(.refresh)
    }

    /// Sends when the places of the app may be others: an app module was switched, a first habit was made.
    public var placeChanges: AnyPublisher<Void, Never> {
        overview.$state
            .map { state -> [String] in
                guard case .content(let content) = state else { return [] }
                return MacSidebarItem.areas(content).map(\.id)
            }
            .removeDuplicates()
            .map { (_: [String]) in () }
            .eraseToAnyPublisher()
    }

    /// Forgets what the shell kept of the person who signed out.
    public func forgetPerson() {
        // Before the recents, whose clearing has the names told that are still kept.
        storedWindows.clear()
        recents.clear()
        MacOwnDepartures.shared.clear()
    }

    // MARK: - Windows
    /// Every window of the person hears here of what moved or was lost.
    func register(_ window: MacWindowModel) {
        windows.removeAll { $0.window == nil }
        windows.append(WeakWindow(window: window))
        // A restored window brings titles that no visit of this run has named.
        moves.tellNames()
    }

    /// The window closed; its model may not be gone yet.
    func unregister(_ window: MacWindowModel) {
        windows.removeAll { $0.window == nil || $0.window === window }
        moves.tellNames()
    }

    /// Stores the windows, each page where its item is by now, also one that is still held where it was.
    public func store(_ windows: [MacWindowSnapshot]) {
        storedWindows.store(moves.followed(windows))
    }

    var openWindows: [MacWindowModel] { windows.compactMap(\.window) }

    // MARK: - Shared projects
    func remember(sharedProject id: String, in spaceId: String) {
        sharedProjects[spaceId, default: []].insert(id)
    }

    /// The projects of the space, which is forgotten: it is lost.
    func forget(space spaceId: String) -> Set<String> {
        sharedRoots[spaceId] = nil
        return sharedProjects.removeValue(forKey: spaceId) ?? []
    }

    /// To be called before a project is moved from `window`, which then asks about a move to another tenant. The
    /// question of another window, which may be closed, is taken back first.
    func asksMove(in window: MacWindowModel) {
        if movingWindow !== window { projects.send(.dismissMove) }
        movingWindow = window
    }

    /// The status property of the projects, with its choices; nil until the projects are read.
    var projectStatus: CollectionColumn? {
        projects.state.table?.columns.first { $0.propertyKey == "status" }
    }

    var content: OverviewContent? {
        if case .content(let content) = overview.state { content } else { nil }
    }

    /// What `destination` was called when it was last seen anywhere in the app.
    func hint(for destination: MacDestination) -> MacPageHint? {
        if let recent = recents.page(destination), recent.title != nil {
            return MacPageHint(title: recent.title, icon: recent.icon)
        }
        switch destination {
        case .collectionItem(let id, _, _):
            if let project = content?.projects.first(where: { $0.id == id }) {
                return MacPageHint(title: project.name, icon: .project(color: project.color))
            }
            return CollectionTitleHints.itemTitle(id: id).map {
                MacPageHint(title: $0, icon: MacProjectColors.shared.icon(for: destination))
            }
        case .collection(.whole(_, let databaseId?, _), _):
            guard let found = content?.collections.first(where: { $0.databaseId == databaseId }) else { return nil }
            return MacPageHint(title: found.name, icon: .collection(found))
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .item, .meeting, .collection, .note, .mail,
             .mailThread, .mailCompose, .projectMailSignals, .projectMail, .semp, .projectAgent, .habits,
             .habit, .sleep, .recordings, .transcript, .trash, .settings, .pending: return nil
        }
    }
}

// MARK: - Colors
private extension MacShellModel {

    /// The shared projects of the pinned ones and of those in the tree. None is forgotten here: the list may be read
    /// again before the app hears that a space is lost.
    func rememberShared(_ overview: OverviewState, _ projects: CollectionState) {
        if case .content(let content) = overview {
            for project in content.projects {
                guard let spaceId = project.spaceId else { continue }
                remember(sharedProject: project.id, in: spaceId)
                if project.isShared { sharedRoots[spaceId] = project.id }
            }
        }
        let rows = projects.sections.flatMap { $0.tree.isEmpty ? $0.rows : $0.tree.map(\.row) }
        for row in rows {
            guard let spaceId = row.spaceId else { continue }
            remember(sharedProject: row.id, in: spaceId)
            if row.isShared { sharedRoots[spaceId] = row.id }
        }
    }

    /// The names of the projects, for the path above a page restored before the page of its project was seen.
    static func rememberTitles(_ overview: OverviewState, _ projects: CollectionState) {
        if case .content(let content) = overview {
            for project in content.projects { CollectionTitleHints.rememberItem(id: project.id, title: project.name) }
        }
        let rows = projects.sections.flatMap { $0.tree.isEmpty ? $0.rows : $0.tree.map(\.row) }
        for row in rows { CollectionTitleHints.rememberItem(id: row.id, title: row.title) }
    }

    /// The colors of the pinned projects and of those in the tree.
    static func colors(_ overview: OverviewState, _ projects: CollectionState) -> [String: String?] {
        var colors: [String: String?] = [:]
        if case .content(let content) = overview {
            for project in content.projects { colors.updateValue(project.color, forKey: project.id) }
        }
        let rows = projects.sections.flatMap { $0.tree.isEmpty ? $0.rows : $0.tree.map(\.row) }
        for row in rows { colors.updateValue(row.color, forKey: row.id) }
        return colors
    }
}

// MARK: - Icons
extension MacPageIcon {

    static func collection(_ collection: OverviewCollection) -> MacPageIcon {
        MacPageIcon(
            symbol: MacSymbols.collection(icon: collection.icon, ownerModuleId: collection.ownerModuleId),
            hex: collection.color ?? "#8E8E93"
        )
    }
}
