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
    /// Closes what the stack shows of the shared space `spaceId`: the sheets over it and every screen pushed on it go
    /// when the stack holds a screen or a sheet of that space, and the stack shows its root. Returns whether it held
    /// any; a stack that cannot tell what it holds keeps it.
    @discardableResult
    func closeSpace(_ spaceId: String) -> Bool
}

// MARK: - Default
extension StackNavigating {

    func closeSpace(_ spaceId: String) -> Bool { false }
}
