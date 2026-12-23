import AppKit
import Combine

/// Rebuilds the menu bar at once, unless one of its menus is open: that would take the items from under the pointer,
/// so it waits until the menu closes. A key of a menu item only lights the menu's title and opens nothing; the next
/// key may follow while the title is still lit, and must find the items of what is in front by then.
@MainActor
final class MacMenuTurn {

    // MARK: - Dependencies
    private let rebuild: @MainActor () -> Void

    // MARK: - State
    private var isOpen = false
    private var isWaiting = false
    private var observations: Set<AnyCancellable> = []

    // MARK: - Init
    init(menu: NSMenu, rebuild: @escaping @MainActor () -> Void) {
        self.rebuild = rebuild
        let center = NotificationCenter.default
        center.publisher(for: NSMenu.didBeginTrackingNotification, object: menu)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.isOpen = true } }
            .store(in: &observations)
        center.publisher(for: NSMenu.didEndTrackingNotification, object: menu)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.closed() } }
            .store(in: &observations)
    }

    // MARK: - Methods
    func request() {
        if isOpen { isWaiting = true } else { rebuild() }
    }

    private func closed() {
        isOpen = false
        guard isWaiting else { return }
        isWaiting = false
        // The item the person chose still has to run.
        DispatchQueue.main.async { [weak self] in self?.request() }
    }
}
