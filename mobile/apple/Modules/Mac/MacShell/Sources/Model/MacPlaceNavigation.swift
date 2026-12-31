import CoreKit
import Foundation
import MacKit

/// The shell of one page. It acts on the place the page is in, whatever is in front meanwhile: a page that leaves when
/// the server answers does not close the one the person went on to. A page its place no longer shows opens no link and
/// goes nowhere; it can only leave.
@MainActor
final class MacPlaceNavigation {

    // MARK: - Dependencies
    private(set) weak var window: MacWindowModel?
    private weak var page: MacPageEntry?

    // MARK: - Init
    init(window: MacWindowModel, page: MacPageEntry) {
        self.window = window
        self.page = page
    }
}

// MARK: - Protocol conformance
extension MacPlaceNavigation: MacNavigating {

    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        page.map { window?.open(destination, disposition, from: $0) }
    }

    func openAsPage(_ destination: MacDestination, _ disposition: MacDisposition?) {
        page.map { window?.openAsPage(destination, disposition, from: $0) }
    }

    func showPage(_ destination: MacDestination) { page.map { window?.showPage(destination, from: $0) } }

    func goBack() { page.map { window?.goBack(from: $0) } }

    func goForward() { page.map { window?.goForward(from: $0) } }

    func step(_ steps: Int) { page.map { window?.step(steps, from: $0) } }

    /// A page whose tab was moved leaves from the window that has it now, also when the one it was in is closed.
    func leave() { page.map { ($0.navigation?.window ?? window)?.leave($0) } }

    func closePeek() { page.map { window?.closePeek(of: $0) } }

    var peeked: MacDestination? { page.flatMap { window?.peeked(beside: $0) } }

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) { window?.showSemp(place, about: objects) }

    func toggleSemp() { window?.toggleSemp() }

    func create(_ what: MacQuickCreate) { window?.create(what) }

    /// The quick create panel is closed by what is in it.
    func endCreate() {}

    func showSharing(projectId: String) { window?.showSharing(projectId: projectId) }

    func openSharedProject(id: String, spaceId: String, name: String?) {
        window?.openSharedProject(id: id, spaceId: spaceId, name: name)
    }
}

/// The shell of the content of one quick create panel. Once the person closed the panel, its content does nothing: it
/// neither closes the next panel nor opens what it made.
@MainActor
final class MacCreateNavigation {

    // MARK: - Properties
    let what: MacQuickCreate
    private weak var window: MacWindowModel?
    /// Whether the panel holds something the person typed, which the panel tells.
    var hasDraft: () -> Bool = { false }
    /// Whether it holds something else, as a file, which its content tells.
    private var holdsMore = false
    /// A message keeps itself as a draft, and a recording asks by itself.
    var keepsItself: Bool {
        switch what {
        case .mail, .recording: true
        case .task, .event, .project, .capture: false
        }
    }
    /// Whether closing the panel would lose what it holds.
    var losesDraft: Bool { !keepsItself && (holdsMore || hasDraft()) }
    /// The tab the panel was opened over.
    private let tabId: UUID

    // MARK: - Init
    init(_ what: MacQuickCreate, window: MacWindowModel) {
        self.what = what
        self.window = window
        tabId = window.activeTabId
    }
}

// MARK: - Protocol conformance
extension MacCreateNavigation: MacNavigating {

    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        guard let window, window.isInUse(self) else { return }
        window.open(destination, disposition, in: tabId)
    }

    func goBack() {}

    func goForward() {}

    func leave() { endCreate() }

    func closePeek() {}

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) { window?.showSemp(place, about: objects) }

    func toggleSemp() { window?.toggleSemp() }

    func create(_ what: MacQuickCreate) {
        if let window, window.isInUse(self) { window.create(what) }
    }

    func holdsDraft(_ holds: Bool) { holdsMore = holds }

    func showSharing(projectId: String) {
        if let window, window.isInUse(self) { window.showSharing(projectId: projectId) }
    }

    func openSharedProject(id: String, spaceId: String, name: String?) {
        if let window, window.isInUse(self) { window.openSharedProject(id: id, spaceId: spaceId, name: name) }
    }

    func endCreate() { window?.endCreate(self) }
}
