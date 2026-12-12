import Foundation

// MARK: - Debug menu
extension NavigationContext {

    /// Opens the debug menu sheet over the window, unless the wake guard blocks the window.
    func openDebugMenu() {
        guard !isBlocked else { return }
        serverEnvironment.isPresented = true
    }
}
