import CoreKit
import XCTest

@testable import TasksFeature

/// "Only this project" in the Tasks filter is on while the chosen project does not stand for its subprojects.
final class TasksFilterSwitchTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testTheSwitchIsOffWhileTheProjectStandsForItsSubprojects() {
        let state = TasksState(phase: .content, includeSubprojects: true)
        XCTAssertFalse(TasksFilterMenu.ownItemsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTheSwitchIsOnWhenTheProjectStandsForItselfAlone() {
        let state = TasksState(phase: .content, includeSubprojects: false)
        XCTAssertTrue(TasksFilterMenu.ownItemsOnly(of: state, send: { _ in }).wrappedValue)
    }

    @MainActor
    func testTurningTheSwitchOnLeavesTheSubprojectsOut() {
        var sent: [TasksAction] = []
        let state = TasksState(phase: .content, includeSubprojects: true)
        TasksFilterMenu.ownItemsOnly(of: state, send: { sent.append($0) }).wrappedValue = true
        XCTAssertEqual(sent, [.setIncludeSubprojects(false)])
    }

    @MainActor
    func testTurningTheSwitchOffCountsTheSubprojectsAgain() {
        var sent: [TasksAction] = []
        let state = TasksState(phase: .content, includeSubprojects: false)
        TasksFilterMenu.ownItemsOnly(of: state, send: { sent.append($0) }).wrappedValue = false
        XCTAssertEqual(sent, [.setIncludeSubprojects(true)])
    }
}
