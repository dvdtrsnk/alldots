import CoreKit
import XCTest

@testable import TasksFeature

final class TaskCreationsTests: XCTestCase {

    // MARK: - Helpers
    private func groups(_ titles: [String]) -> [TaskGroup] {
        [TaskGroup(kind: .today, rows: titles.map { TaskRow(id: "id-\($0)", title: $0) })]
    }

    // MARK: - Pinning
    func testCreatedTasksArePinnedInTheOrderTheyWereWritten() {
        var creations = TaskCreations()
        creations.expect(title: "B", in: groups(["A"]))
        creations.expect(title: "A2", in: groups(["A"]))
        creations.observe(groups(["A", "A2", "B"]))
        XCTAssertEqual(creations.pinned, ["id-A2", "id-B"])
    }

    func testATaskOfAnotherTitleIsNotPinned() {
        var creations = TaskCreations()
        creations.expect(title: "B", in: groups(["A"]))
        creations.observe(groups(["A", "C"]))
        XCTAssertEqual(creations.pinned, [])
        creations.observe(groups(["A", "B", "C"]))
        XCTAssertEqual(creations.pinned, ["id-B"])
    }

    func testSettlingReleasesEveryTask() {
        var creations = TaskCreations()
        creations.expect(title: "B", in: groups(["A"]))
        creations.observe(groups(["A", "B"]))
        creations.settle()
        XCTAssertTrue(creations.isEmpty)
    }
}
