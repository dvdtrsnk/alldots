import Combine
import CoreKit
import Foundation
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
    let overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>
    let projects: ScreenStore<CollectionState, CollectionAction, CollectionEffect>
    let sync: ScreenStore<SyncStatusState, SyncStatusAction, Never>
    /// How many requests of Semp wait for a decision.
    let bubble: ScreenStore<SempBubbleState, SempBubbleAction, SempBubbleEffect>
    let projectEdits: MacProjectEdits
    /// Ends the session of this Mac.
    let signOut: @MainActor () -> Void

    // MARK: - Properties
    private var observations: [Task<Void, Never>] = []
    private var refusals: AnyCancellable?

    // MARK: - Init
    public init(
        pages: MacPageFactory,
        preferences: MacShellPreferences,
        defaults: UserDefaults = .standard,
        signOut: @escaping @MainActor () -> Void
    ) {
        self.pages = pages
        self.preferences = preferences
        self.signOut = signOut
        recents = MacRecents(defaults: defaults)
        // The sidebar shows the counts for as long as the app runs.
        let models = pages.models.forWindow()
        overview = ScreenStore(models.makeOverview())
        projects = ScreenStore(pages.models.makeCollection(target: .whole(databaseKey: "projects", databaseId: nil)))
        sync = ScreenStore(pages.models.makeSyncStatus())
        bubble = ScreenStore(models.makeSempBubble())
        projectEdits = MacProjectEdits(models: pages.models)
        observations = [
            Task { [overview] in await overview.observe() },
            Task { [projects] in await projects.observe() },
            Task { [sync] in await sync.observe() },
            Task { [bubble] in await bubble.observe() }
        ]
    }

    /// Tells why a move of a project was refused, once whichever window asked for it.
    public func start() {
        refusals = projects.$state
            .map(Self.refusal)
            .removeDuplicates()
            .compactMap { $0 }
            .receive(on: DispatchQueue.main)
            .sink { [weak self] message in
                MainActor.assumeIsolated {
                    MacProjectEdits.tell(String(localized: "project.move.refused", bundle: .module), message)
                    self?.projects.send(.dismissWriteFailure)
                }
            }
    }

    private static func refusal(_ state: CollectionState) -> String? {
        switch state.tree?.refusal {
        case .ownParent: String(localized: "project.move.ownParent", bundle: .module)
        case .systemNotNestable: String(localized: "project.move.systemNotNestable", bundle: .module)
        case .cycle: String(localized: "project.move.cycle", bundle: .module)
        case .depthExceeded: String(localized: "project.move.depthExceeded", bundle: .module)
        case nil: state.writeFailure.map(\.kind.macMessage)
        }
    }

    isolated deinit { observations.forEach { $0.cancel() } }

    // MARK: - Methods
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
    public func forgetPerson() { recents.clear() }

    var content: OverviewContent? {
        if case .content(let content) = overview.state { content } else { nil }
    }

    /// What `destination` was called when it was last seen anywhere in the app.
    func hint(for destination: MacDestination) -> MacPageHint? {
        if let recent = recents.page(destination), recent.title != nil {
            return MacPageHint(title: recent.title, icon: recent.icon)
        }
        switch destination {
        case .collectionItem(let id, _):
            if let project = content?.projects.first(where: { $0.id == id }) {
                return MacPageHint(title: project.name, icon: .project(color: project.color))
            }
            return CollectionTitleHints.itemTitle(id: id).map { MacPageHint(title: $0) }
        case .collection(.whole(_, let databaseId?, _)):
            guard let found = content?.collections.first(where: { $0.databaseId == databaseId }) else { return nil }
            return MacPageHint(title: found.name, icon: .collection(found))
        default: return nil
        }
    }
}

// MARK: - Icons
extension MacPageIcon {

    static func project(color: String?) -> MacPageIcon { MacPageIcon(symbol: "folder", hex: color ?? "#AF52DE") }

    static func collection(_ collection: OverviewCollection) -> MacPageIcon {
        MacPageIcon(
            symbol: MacSymbols.collection(icon: collection.icon, ownerModuleId: collection.ownerModuleId),
            hex: collection.color ?? "#8E8E93"
        )
    }
}
