@testable import MacTasks
import SwiftUI
import XCTest

/// While fingers move the list its rows do not react to the pointer; a scroll the app makes leaves them as they are.
@MainActor
final class TaskListScrollTests: XCTestCase {

    // MARK: - Phases
    func testTheListMovesWhileFingersScrollItAndWhileItRunsOn() {
        let scroll = TaskListScroll()
        let gesture: [(ScrollPhase, Bool)] = [
            (.idle, false), (.tracking, false), (.interacting, true), (.decelerating, true), (.idle, false),
            (.animating, false)
        ]
        for (phase, moves) in gesture {
            scroll.changed(to: phase)
            XCTAssertEqual(scroll.isMoving, moves, "\(phase)")
        }
    }
}
