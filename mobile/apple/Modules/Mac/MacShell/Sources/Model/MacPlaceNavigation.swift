import CoreKit
import MacKit

/// The shell of one place a page can be in: a tab, the peek or the Semp panel of a window.
@MainActor
final class MacPlaceNavigation: MacNavigating {

    // MARK: - Dependencies
    private weak var window: MacWindowModel?
    private let place: MacPagePlacement

    // MARK: - Init
    init(window: MacWindowModel, place: MacPagePlacement) {
        self.window = window
        self.place = place
    }

    // MARK: - MacNavigating
    func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        switch (place, disposition, destination) {
        // A link between Semp's own places stays in the panel.
        case (.panel, .current, .semp(let sempPlace)): window?.showSemp(sempPlace)
        case (.panel, .current, _): window?.open(destination, destination.naturalDisposition)
        case (.peek, .current, .settings), (.peek, .peek, .settings): window?.open(destination)
        // "Open as page" closed the peek first: its page goes into the tab under it.
        case (.peek, .current, _) where window?.peeked == nil: window?.open(destination)
        case (.peek, .current, _), (.peek, .peek, _): window?.openInPeek(destination)
        default: window?.open(destination, disposition)
        }
    }

    func goBack() {
        switch place {
        case .peek: window?.goBackInPeek()
        case .panel: window?.goBackInPanel()
        case .tab, .embedded, .window: window?.goBack()
        }
    }

    func goForward() {
        if place == .tab { window?.goForward() }
    }

    func leave() {
        switch place {
        case .peek: window?.leavePeekPage()
        case .panel: window?.leavePanelPage()
        case .tab, .embedded, .window: window?.leave()
        }
    }

    func leave(_ page: MacPageContext) { window?.leave(page) }

    func closePeek() {
        if place == .panel { window?.closePanel() } else { window?.closePeek() }
    }

    var peeked: MacDestination? { window?.peeked }

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) { window?.showSemp(place, about: objects) }

    func toggleSemp() { window?.toggleSemp() }

    func create(_ what: MacQuickCreate) { window?.create(what) }

    func endCreate() { window?.endCreate() }
}
