import SwiftUI

/// Tells the rows of the list that fingers move it, or that it still runs on from them. The rows read it by themselves,
/// so that the page is not drawn anew as a scroll begins and ends.
@MainActor
@Observable
final class TaskListScroll {

    // MARK: - Properties
    private(set) var isMoving = false

    // MARK: - Methods
    func changed(to phase: ScrollPhase) {
        let moves = phase == .interacting || phase == .decelerating
        if moves != isMoving { isMoving = moves }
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
