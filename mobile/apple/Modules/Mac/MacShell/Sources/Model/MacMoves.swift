import AppKit
import Combine
import CoreKit
import MacKit

/// Keeps every window and the pages visited lately on what moved to another tenant, and takes a lost project and the
/// name of a gone item out of them. A moved page is replaced once nobody types in it; a lost one goes at once. While
/// no window is open, the same is done to the stored ones, where nothing waits.
@MainActor
final class MacMoves {

    // MARK: - Dependencies
    private let lostSpaces: any LostSpacesModel
    private weak var shell: MacShellModel?

    // MARK: - Properties
    /// How long a write of a page on its way holds the replacing back.
    private static let patience = Duration.seconds(2)
    private static let interval = Duration.milliseconds(250)
    /// The moves not yet followed by every page, in the order they came.
    private var waiting: [MovedItem] = []
    /// Since when a page only waits for the writes on their way.
    private var writingSince: [UUID: ContinuousClock.Instant] = [:]
    private var passes: Task<Void, Never>?
    private var observations: [Task<Void, Never>] = []
    private var visits: AnyCancellable?

    // MARK: - Init
    init(lostSpaces: any LostSpacesModel) {
        self.lostSpaces = lostSpaces
    }

    // MARK: - Methods
    /// Asks for the streams before it returns, so that nothing that happens from here on is missed.
    func follow(_ shell: MacShellModel) {
        self.shell = shell
        let moved = lostSpaces.moved()
        let lost = lostSpaces.ids()
        let gone = lostSpaces.goneItems()
        observations = [
            Task { [weak self] in
                for await item in moved { self?.add(item) }
            },
            Task { [weak self] in
                for await spaceId in lost { self?.lose(spaceId) }
            },
            Task { [weak self] in
                for await item in gone { self?.forget(item) }
            }
        ]
        visits = shell.recents.$pages.sink { [weak self] pages in
            MainActor.assumeIsolated { self?.tellNames(recents: pages) }
        }
    }

    /// Tells which items of shared spaces a name is kept of, so that the app hears when one of them is gone.
    func tellNames() {
        guard let shell else { return }
        tellNames(recents: shell.recents.pages)
    }

    /// `windows`, which are about to be stored, after every waiting move.
    func followed(_ windows: [MacWindowSnapshot]) -> [MacWindowSnapshot] {
        guard !waiting.isEmpty else { return windows }
        return windows.compactMap { $0.changed(followMoves) }
    }

    func end() {
        observations.forEach { $0.cancel() }
        passes?.cancel()
    }
}

// MARK: - Stored
private extension MacMoves {

    /// The windows that come back when the app is opened again. Those of an open window are stored anew with it.
    var closedWindows: [MacWindowSnapshot] {
        guard let shell, shell.openWindows.isEmpty else { return [] }
        return shell.storedWindows.read()
    }

    func changeClosedWindows(_ change: (inout MacTab) -> Bool) {
        guard let shell, shell.openWindows.isEmpty else { return }
        shell.storedWindows.change(change)
        // A title is kept of a page in its new place, or no longer.
        tellNames()
    }
}

// MARK: - Moved
private extension MacMoves {

    /// Takes the pages of `tab` to where their items are; false when it has none left.
    func followMoves(_ tab: inout MacTab) -> Bool { tab.pages.change { change(of: $0.destination) } }

    func add(_ item: MovedItem) {
        waiting.append(item)
        guard passes == nil else { return }
        passes = Task { [weak self] in
            while self?.pass() == true {
                guard (try? await Task.sleep(for: Self.interval)) != nil else { return }
            }
            self?.passes = nil
        }
    }

    /// Where `destination` is after every waiting move: there and back again is where it was.
    func change(of destination: MacDestination) -> MacPageChange {
        var current = destination
        for item in waiting {
            switch current.change(by: item) {
            case .stays: break
            case .becomes(let next): current = next
            case .goes: return .goes
            }
        }
        return current == destination ? .stays : .becomes(current.withoutSharedTrail)
    }

    /// One pass over the recents and every window; true while a page still waits, else the moves are forgotten.
    func pass() -> Bool {
        guard let shell else { return false }
        // Before the windows, which record the visit of the page that replaces one.
        shell.recents.change { change(of: $0) }
        changeClosedWindows(followMoves)
        let now = ContinuousClock.now
        var writing: [UUID: ContinuousClock.Instant] = [:]
        var held: [NSWindow] = []
        var isWaiting = false
        for window in shell.openWindows {
            let shown = window.nativeWindow()
            let front = window.visibleContexts
            window.change { page in
                let change = change(of: page.destination)
                guard change != .stays, window.keeps(page) else { return change }
                if page.hold.isHeld {
                    // Where the person does not type, the field saves as when they leave it.
                    if let shown, !shown.isMainWindow || window.sharing != nil { held.append(shown) }
                } else if front.contains(where: { $0 === page.context }), shown?.attachedSheet != nil,
                          window.sharing == nil {
                    // A question or a file panel of the page; the sharing sheet is one the page moves under.
                } else if shown != nil, MacPageWork.shared.isWriting {
                    let since = writingSince[page.id] ?? now
                    guard since.duration(to: now) < Self.patience else { return change }
                    writing[page.id] = since
                } else {
                    return change
                }
                isWaiting = true
                return .stays
            }
        }
        writingSince = writing
        held.forEach { $0.makeFirstResponder(nil) }
        if !isWaiting { waiting = [] }
        return isWaiting
    }
}

// MARK: - Lost
private extension MacMoves {

    func lose(_ spaceId: String) {
        guard let shell else { return }
        let name = lostSpaces.projectName(of: spaceId)
        let windows = shell.openWindows
        // Where a page is going counts, not where it waits: it may move into the space or out of it.
        func resolved(_ destination: MacDestination) -> MacDestination {
            if case .becomes(let next) = change(of: destination) { next } else { destination }
        }
        let destinations = windows.flatMap(\.allEntries).map(\.destination) + shell.recents.pages.map(\.destination)
            + closedWindows.flatMap(\.destinations)
        var projects = shell.forget(space: spaceId)
        for destination in destinations.map(resolved) {
            switch destination {
            case .collectionItem(let id, "projects", let space) where space == spaceId: projects.insert(id)
            case .projectMail(let id, let space, _) where space == spaceId: projects.insert(id)
            case .start, .inbox, .journal, .calendar, .invitations, .tasks, .item, .meeting, .collection,
                 .collectionItem, .note, .mail, .mailThread, .mailCompose, .projectMailSignals, .projectMail, .semp,
                 .projectAgent, .habits, .habit, .sleep, .recordings, .transcript, .trash, .settings,
                 .pending:
                break
            }
        }
        func lost(_ destination: MacDestination) -> MacPageChange {
            change(of: destination) == .goes || resolved(destination).isLost(with: spaceId, projects: projects)
                ? .goes : .stays
        }
        let showing = windows.filter { window in
            window.visibleContexts.contains { lost($0.destination) == .goes }
        }
        shell.recents.change(lost)
        windows.forEach { window in window.change { lost($0.destination) } }
        changeClosedWindows { tab in tab.pages.change { lost($0.destination) } }
        waiting.removeAll { $0.to == spaceId }
        // Every departure is taken, also of a project the person shows nowhere.
        let departed = projects.map { MacOwnDepartures.shared.take($0) }
        guard !departed.contains(true) else { return }
        for window in showing where !(window.sharing.map { projects.contains($0.id) } ?? false) {
            window.lostNotice = MacLostNotice(names: (window.lostNotice?.names ?? []) + [name])
        }
    }
}

// MARK: - Gone
private extension MacMoves {

    /// `recents` is passed in: the list is published before the property holds it.
    func tellNames(recents: [MacRecents.Page]) {
        guard let shell else { return }
        let titled = shell.openWindows.flatMap(\.allEntries).filter { $0.context.title != nil }
        let destinations = recents.map(\.destination) + titled.map(\.destination)
            + closedWindows.flatMap(\.titledDestinations)
        lostSpaces.keepsNames(of: Set(destinations.flatMap(\.spaceItems)))
    }

    func forget(_ item: SpaceItem) {
        guard let shell else { return }
        shell.recents.change { $0.spaceItems.contains(item) ? .goes : .stays }
        for window in shell.openWindows {
            let front = window.visibleContexts
            let behind = window.allEntries.filter { page in
                page.destination.spaceItems.contains(item) && !front.contains { $0 === page.context }
            }
            guard !behind.isEmpty else { continue }
            behind.forEach { $0.context.forgetTitle() }
            // The window is stored with the titles of its pages.
            window.objectWillChange.send()
        }
        // None of their pages is in front.
        changeClosedWindows { tab in
            tab.entries.filter { $0.destination.spaceItems.contains(item) }.forEach { $0.context.forgetTitle() }
            return true
        }
        // The titles emptied above are names no longer kept.
        tellNames()
    }
}

// MARK: - Items of a page
private extension MacDestination {

    /// The items of a shared space the page is of; none for a page of the person's own.
    var spaceItems: [SpaceItem] {
        guard let spaceId else { return [] }
        let ids: [String?] = switch self {
        case .item(_, let id, _), .collectionItem(let id, _, _): [id]
        case .meeting(let eventId, _): [eventId]
        case .note(let itemId, _, _, _): [itemId]
        case .transcript(let recordingId, _): [recordingId]
        case .projectAgent(let projectId, _), .projectMail(let projectId, _, _): [projectId]
        case .collection(let target, _): [target.ownerItemId, target.filteredItemId]
        case .start, .inbox, .journal, .calendar, .invitations, .tasks, .mail, .mailThread, .mailCompose,
             .projectMailSignals, .semp, .habits, .habit, .sleep, .recordings, .trash, .settings, .pending: []
        }
        return ids.compactMap { id in id.map { SpaceItem(spaceId: spaceId, itemId: $0) } }
    }
}
