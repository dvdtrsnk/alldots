import MacKit
@testable import MacTasks
import XCTest

@MainActor
final class MacTasksPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.view(for: .tasks(), models: models))
        XCTAssertNotNil(MacTasksPages.view(for: .item(kind: .task, id: "t1"), models: models))
        XCTAssertNotNil(MacTasksPages.view(for: .item(kind: .event, id: "e1"), models: models))
        XCTAssertNil(MacTasksPages.view(for: .habits, models: models))
    }

    func testItCreatesTasksAndNothingElse() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.quickCreate(.task(projectId: "p1"), models: models))
        XCTAssertNil(MacTasksPages.quickCreate(.project(parentId: nil), models: models))
    }
}
