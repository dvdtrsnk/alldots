import SwiftUI

/// Tells the rows of the list that fingers move it, or that it still runs on from them. The rows read it by themselves,
/// so that the page is not drawn anew as a scroll begins and ends.
///
/// The last phase of a scroll does not come when the page goes behind another one while the list moves. So a list that
/// stands still for a moment does not move, whatever its phase is.
@MainActor
@Observable
final class TaskListScroll {

    // MARK: - Properties
    private(set) var isMoving = false
    @ObservationIgnored private var isByFingers = false
    @ObservationIgnored private var lastMove = ContinuousClock.now
    @ObservationIgnored private var rest: Task<Void, Never>?
    /// How long the list stands still before it no longer moves.
    private static let pause = Duration.milliseconds(250)

    // MARK: - Methods
    func changed(to phase: ScrollPhase) {
        isByFingers = phase == .interacting || phase == .decelerating
        guard !isByFingers else { return }
        rest?.cancel()
        if isMoving { isMoving = false }
    }

    /// The content is at another place than before.
    func moved() {
        guard isByFingers else { return }
        lastMove = .now
        guard !isMoving else { return }
        isMoving = true
        rest?.cancel()
        rest = Task { await stopOnceStill() }
    }

    private func stopOnceStill() async {
        while !Task.isCancelled {
            let end = lastMove + Self.pause
            guard end > .now else {
                isMoving = false
                return
            }
            try? await Task.sleep(until: end, clock: .continuous)
        }
    }
}

/// Keeps the pointer from a row while the list moves. Every step of a scroll looks for the pointer in each row that is
/// drawn, those under the bars too, which would make frames late. A drag over the list keeps the rows it can be let go
/// on.
struct TaskRowRestsInScroll: ViewModifier {

    // MARK: - Dependencies
    let scroll: TaskListScroll
    let isDragOver: Bool

    // MARK: - Body
    func body(content: Content) -> some View {
        content.allowsHitTesting(!scroll.isMoving || isDragOver)
    }
}
