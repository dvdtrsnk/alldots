@testable import MacCalendar
import MacKit
import XCTest

@MainActor
final class MacCalendarPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCalendarPages.view(for: .calendar(), models: models))
        XCTAssertNotNil(MacCalendarPages.view(for: .invitations, models: models))
        XCTAssertNil(MacCalendarPages.view(for: .habits, models: models))
    }

    func testOnlyAnEventIsMadeWithThePanelOfTheCalendar() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCalendarPages.quickCreate(.event(day: "2026-12-22", startMinutes: 600), models: models))
        XCTAssertNil(MacCalendarPages.quickCreate(.task(), models: models))
    }
}
