import Foundation

/// One tab's navigation stack.
@MainActor
protocol StackNavigating: AnyObject {

    /// The destination on top of the stack: nil when the stack shows its root, or when it cannot tell what is on top.
    var top: AppDestination? { get }

    func push(_ destination: AppDestination)
    func presentSheet(_ destination: AppDestination)
    /// Dismisses the sheets presented over the stack.
    func dismissPresented()
    /// The sheet over the stack, or nil when there is none.
    var presented: AppDestination? { get }
    /// Whether the screens of the stack are on screen. Those of an event's sheet are not while the sheet shows its
    /// Podrobnosti.
    var showsPages: Bool { get }
    /// Whether a screen of the stack or the sheet over it is of the shared space `spaceId`; a stack that cannot tell
    /// what it holds answers false.
    func holds(space spaceId: String) -> Bool
    /// Dismisses the sheets presented over the stack and pops every screen pushed on it.
    func showRoot()
}

// MARK: - Default
extension StackNavigating {

    var presented: AppDestination? { nil }

    var showsPages: Bool { true }

    func holds(space spaceId: String) -> Bool { false }

    func showRoot() {}
}
