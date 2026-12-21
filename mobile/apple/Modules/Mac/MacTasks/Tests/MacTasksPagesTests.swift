import CoreKit
import MacKit
@testable import MacTasks
import XCTest

@MainActor
final class MacTasksPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacTasksPages.view(for: .tasks(), models: models))
        XCTAssertNil(MacTasksPages.view(for: .habits, models: models))
    }
}
