import CoreKit
@testable import MacHabits
import MacKit
import XCTest

@MainActor
final class MacHabitsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacHabitsPages.view(for: .habits, models: models))
        XCTAssertNil(MacHabitsPages.view(for: .inbox, models: models))
    }
}
