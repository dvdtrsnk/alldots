import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarEventScheduleTests: XCTestCase {

    func testTheEndDayChosenForAnEventThatEndsAtMidnightIsTheDayThatMidnightCloses() {
        let schedule = { (timeTo: String?, allDay: Bool) in
            CalendarEventSchedule(state: ItemDetailsState(
                phase: .content, kind: .event, title: "Party", date: "2026-12-22", timeFrom: "20:00", timeTo: timeTo,
                allDay: allDay
            )) { _ in }
        }
        XCTAssertEqual(schedule("24:00", false).storedEnd("2026-12-24"), "2026-12-23")
        XCTAssertEqual(schedule("23:00", false).storedEnd("2026-12-24"), "2026-12-24")
        XCTAssertEqual(schedule("24:00", true).storedEnd("2026-12-24"), "2026-12-24")
    }
}
