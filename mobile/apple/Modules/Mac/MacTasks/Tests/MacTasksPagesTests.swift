import CoreKit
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
        for other in [MacDestination.habits, .calendar(), .meeting(eventId: "e1"), .project(id: "p1")] {
            XCTAssertNil(MacTasksPages.view(for: other, models: models))
        }
    }

    func testTheListOfASpaceIsNotOffered() {
        XCTAssertEqual(TasksTab.offered, [.today, .planned, .all])
    }

    func testItCreatesTasksAndNothingElse() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.quickCreate(.task(projectId: "p1"), models: models))
        XCTAssertNil(MacTasksPages.quickCreate(.project(parentId: nil), models: models))
    }

    func testAPageOfATenantHasNoPageYetSoNoPersonalModelIsMade() {
        let models = ScriptedScreenModelFactory()
        models.itemDetails = { _, _ in
            XCTFail("The personal model was asked for an item of a shared project")
            return ScriptedItemDetailsScreenModel(state: ItemDetailsState())
        }
        for kind in [ItemKind.task, .event] {
            XCTAssertNil(MacTasksPages.view(for: .item(kind: kind, id: "i", spaceId: "s"), models: models))
        }
    }
}
