import CoreKit
@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class MacCalendarPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCalendarPages.view(for: .calendar(), models: models))
        XCTAssertNil(MacCalendarPages.view(for: .habits, models: models))
    }
}
