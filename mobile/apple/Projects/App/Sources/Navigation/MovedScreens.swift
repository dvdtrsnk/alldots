import Combine
import CoreKit

/// The items the window learned to be in another tenant, in the order it learned them. A stack keeps the screens it
/// was told to show, so each of them is asked for by the address it was opened at and the number of moves known then.
@MainActor
final class MovedScreens: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var moves: [MovedItem] = []

    // MARK: - Properties
    /// Whether a screen was opened since the last recorded move: it may be at an address that move already left.
    private var openedSinceLastMove = false

    var count: Int { moves.count }

    // MARK: - Methods
    /// The number of moves a screen that opens now is opened at.
    func opened() -> Int {
        openedSinceLastMove = true
        return count
    }

    /// A repetition of the last move is left out unless a screen opened since, which only a repetition reaches.
    func record(_ item: MovedItem) {
        guard moves.last != item || openedSinceLastMove else { return }
        openedSinceLastMove = false
        moves.append(item)
    }

    /// Where the screen of `destination`, opened when `openedAt` moves were known, is now.
    func address(of destination: AppDestination, openedAt: Int) -> AppDestination {
        moves.dropFirst(openedAt).reduce(destination) { $0.moved(by: $1) }
    }

    func reset() {
        moves = []
        openedSinceLastMove = false
    }
}
