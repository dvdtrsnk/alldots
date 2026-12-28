import XCTest

@testable import MacTasks

/// Where a dragged task goes: rows are 30 points tall, a header 20.
final class TaskDropRuleTests: XCTestCase {

    // MARK: - Properties
    /// Today: a, a1 (below a), b. Tomorrow: c.
    private let lines = [
        TaskDropLine(section: .today, content: .header, minY: 0, maxY: 20),
        TaskDropLine(section: .today, content: .row(id: "a", depth: 0), minY: 20, maxY: 50),
        TaskDropLine(section: .today, content: .row(id: "a1", depth: 1), minY: 50, maxY: 80),
        TaskDropLine(section: .today, content: .row(id: "b", depth: 0), minY: 80, maxY: 110),
        TaskDropLine(section: .tomorrow, content: .header, minY: 110, maxY: 130),
        TaskDropLine(section: .tomorrow, content: .row(id: "c", depth: 0), minY: 130, maxY: 160)
    ]

    private func place(_ height: CGFloat, moving: Set<String>, nests: Bool = true) -> TaskDropPlace? {
        TaskDropRule.place(at: height, in: lines, moving: moving, areLate: false) { _ in nests }
    }

    // MARK: - Between
    func testTheUpperEdgeOfARowIsBeforeItAndTheLowerOneAfterIt() {
        XCTAssertEqual(
            place(82, moving: ["c"]),
            TaskDropPlace(section: .today, after: "a1", before: "b", lineY: 80, depth: 0)
        )
        XCTAssertEqual(
            place(48, moving: ["c"]),
            TaskDropPlace(section: .today, after: "a", before: "a1", lineY: 50, depth: 1)
        )
        XCTAssertEqual(
            place(109, moving: ["c"]),
            TaskDropPlace(section: .today, after: "b", before: nil, lineY: 110)
        )
    }

    func testAHeaderIsTheStartOfItsGroupAndTheEndOfTheListTheEndOfTheLastOne() {
        XCTAssertEqual(
            place(115, moving: ["b"]),
            TaskDropPlace(section: .tomorrow, after: nil, before: "c", lineY: 130)
        )
        XCTAssertEqual(
            place(400, moving: ["b"]),
            TaskDropPlace(section: .tomorrow, after: "c", before: nil, lineY: 160)
        )
    }

    func testTasksThatMayNotBeOnTheLevelOfASubtaskGoToTheTopLevel() {
        XCTAssertEqual(
            TaskDropRule.place(
                at: 48, in: lines, moving: ["c"], areLate: false, canNest: { _ in false }, canIndent: { _ in false }
            ),
            TaskDropPlace(section: .today, after: "a", before: "a1", lineY: 50, depth: 0)
        )
    }

    // MARK: - Onto
    func testTheMiddleOfARowNestsWhereTheTaskMayAndIsAGapWhereItMayNot() {
        XCTAssertEqual(place(95, moving: ["c"]), TaskDropPlace(section: .today, onto: "b"))
        XCTAssertNil(place(92, moving: ["c"], nests: false)?.onto)
        XCTAssertEqual(place(92, moving: ["c"], nests: false)?.before, "b")
    }

    // MARK: - Refused
    func testNeighboursThatMoveAlongAreNoNeighbours() {
        XCTAssertEqual(
            place(82, moving: ["a", "a1"]),
            TaskDropPlace(section: .today, after: nil, before: "b", lineY: 80)
        )
        XCTAssertNil(place(145, moving: ["c"]), "the only task of a group stays where it is")
    }

    func testOnlyALateTaskGoesIntoTheLateGroup() {
        let late = [
            TaskDropLine(section: .late, content: .header, minY: 0, maxY: 20),
            TaskDropLine(section: .late, content: .row(id: "x", depth: 0), minY: 20, maxY: 50),
            TaskDropLine(section: .late, content: .row(id: "y", depth: 0), minY: 50, maxY: 80)
        ]
        XCTAssertNil(TaskDropRule.place(at: 22, in: late, moving: ["a"], areLate: false) { _ in true })
        XCTAssertNil(
            TaskDropRule.place(at: 22, in: late, moving: ["y", "a"], areLate: false) { _ in true },
            "a late task does not take one of today along"
        )
        XCTAssertEqual(TaskDropRule.place(at: 22, in: late, moving: ["y"], areLate: true) { _ in true }?.before, "x")
    }

    func testAGroupWithoutTasksTakesATask() {
        let empty = [TaskDropLine(section: .today, content: .header, minY: 0, maxY: 20)]
        XCTAssertEqual(
            TaskDropRule.place(at: 10, in: empty, moving: ["a"], areLate: false) { _ in true },
            TaskDropPlace(section: .today, lineY: 20)
        )
    }
}
