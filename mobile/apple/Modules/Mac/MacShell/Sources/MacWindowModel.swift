import Combine
import CoreKit
import MacKit
import SwiftUI

/// One page in a history or a panel: what it shows and its context, which keeps its title. Each visit is a page of its
/// own, also when it shows what an earlier one did.
@MainActor
final class MacPageEntry: Identifiable {

    let id = UUID()
    let context: MacPageContext

    init(_ destination: MacDestination, placement: MacPagePlacement) {
        context = MacPageContext(destination: destination, placement: placement)
    }
}

/// What one window shows: the pages of its tab, the peek, the Semp panel and the quick create panel. Every window has a
/// model of its own over the screen models of the app.
@MainActor
public final class MacWindowModel: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var history: [MacPageEntry]
    @Published private(set) var index = 0
    @Published private(set) var peek: MacPageEntry?
    @Published private(set) var panel: MacPageEntry?
    @Published var creating: MacQuickCreate?

    // MARK: - Properties
    let sempObjects = MacSempObjects()
    /// Opens the Settings window, which belongs to the app.
    public var openSettings: @MainActor (MacSettingsPage) -> Void = { _ in }
    /// Opens another window of the app on a page.
    public var openWindow: @MainActor (MacDestination) -> Void = { _ in }
    private(set) lazy var tabNavigation = MacPlaceNavigation(window: self, place: .tab)
    private(set) lazy var peekNavigation = MacPlaceNavigation(window: self, place: .peek)
    private(set) lazy var panelNavigation = MacPlaceNavigation(window: self, place: .panel)

    // MARK: - Init
    public init(destination: MacDestination = .journal()) {
        history = [MacPageEntry(destination, placement: .tab)]
    }

    // MARK: - Reading
    var current: MacPageEntry { history[index] }
    public var canGoBack: Bool { index > 0 }
    public var canGoForward: Bool { index + 1 < history.count }
}

// MARK: - Navigation
extension MacWindowModel {

    /// Opens `destination` as a link in the tab does.
    public func open(_ destination: MacDestination, _ disposition: MacDisposition = .current) {
        if case .settings(let page) = destination { return openSettings(page) }
        switch disposition {
        case .current, .newTab, .backgroundTab: visit(destination)
        case .peek: peek = MacPageEntry(destination, placement: .peek)
        case .newWindow: openWindow(destination)
        }
    }

    public func goBack() {
        guard canGoBack else { return }
        index -= 1
    }

    public func goForward() {
        guard canGoForward else { return }
        index += 1
    }

    func closePeek() { peek = nil }

    func showPanel(_ place: MacSempPlace?, about objects: [SempTarget]) {
        sempObjects.add(objects)
        if let place {
            panel = MacPageEntry(.semp(place), placement: .panel)
        } else if panel == nil {
            panel = MacPageEntry(.semp(), placement: .panel)
        }
    }

    /// Shows the Semp panel, or closes it when it is open.
    public func toggleSemp() {
        if panel == nil { showPanel(nil, about: []) } else { panel = nil }
    }

    private func visit(_ destination: MacDestination) {
        // A second click that arrives with the first opens the page once.
        guard current.context.destination != destination else { return }
        history = Array(history.prefix(index + 1)) + [MacPageEntry(destination, placement: .tab)]
        index += 1
    }
}

/// The shell of one place a page can be in.
@MainActor
final class MacPlaceNavigation: MacNavigating {

    // MARK: - Dependencies
    private unowned let window: MacWindowModel
    private let place: MacPagePlacement

    // MARK: - Init
    init(window: MacWindowModel, place: MacPagePlacement) {
        self.window = window
        self.place = place
    }

    // MARK: - MacNavigating
    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        switch (place, disposition) {
        case (.peek, .current): window.open(destination, .peek)
        case (.panel, .current):
            // A link between Semp's own places stays in the panel.
            if case .semp(let place) = destination {
                window.showPanel(place, about: [])
            } else {
                window.open(destination, destination.naturalDisposition)
            }
        default: window.open(destination, disposition)
        }
    }

    func goBack() { window.goBack() }

    func goForward() { window.goForward() }

    func leave() {
        switch place {
        case .peek: window.closePeek()
        case .panel: window.showPanel(.latest, about: [])
        case .tab, .embedded, .window: window.goBack()
        }
    }

    func closePeek() { window.closePeek() }

    var peeked: MacDestination? { window.peek?.context.destination }

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) { window.showPanel(place, about: objects) }

    func create(_ what: MacQuickCreate) { window.creating = what }

    func endCreate() { window.creating = nil }
}
