@testable import MacTasks
import XCTest

/// What the list knows of a drag that began in it, also when the tasks are let go somewhere else.
@MainActor
final class TaskDragSessionTests: XCTestCase {

    // MARK: - Properties
    private let place = TaskDropPlace(section: .today, after: "a")

    // MARK: - Over the list
    func testADragIsOverTheListOnlyWhileItIsHeldThere() {
        let session = TaskDragSession()
        session.begin(["b"])
        XCTAssertFalse(session.isOver)
        session.hold(at: place)
        XCTAssertTrue(session.isOver)
        XCTAssertEqual(session.place, place)
        // Where the tasks may not go they are over the list all the same.
        session.hold(at: nil)
        XCTAssertTrue(session.isOver)
        XCTAssertNil(session.place)
    }

    func testTasksLetGoOutsideTheListAreNotOverIt() {
        let session = TaskDragSession()
        session.begin(["b"])
        session.hold(at: place)
        session.leave()
        XCTAssertFalse(session.isOver)
        XCTAssertNil(session.place)
        XCTAssertEqual(session.ids, ["b"], "They can still come back")
    }

    func testADropEndsTheDrag() {
        let session = TaskDragSession()
        session.begin(["b"])
        session.hold(at: place)
        session.end()
        XCTAssertFalse(session.isOver)
        XCTAssertNil(session.place)
        XCTAssertEqual(session.ids, [])
    }
}
