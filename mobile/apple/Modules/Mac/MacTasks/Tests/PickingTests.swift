import CoreKit
import XCTest

@testable import MacTasks

/// Typing a time and the month of the small calendar.
final class PickingTests: XCTestCase {

    // MARK: - Time
    func testTheArrowsGoToTheNextQuarterAndStayInTheDay() {
        XCTAssertEqual(TypedTime.stepped("09:00", by: 15), "09:15")
        XCTAssertEqual(TypedTime.stepped("09:05", by: 15), "09:15")
        XCTAssertEqual(TypedTime.stepped("09:05", by: -15), "09:00")
        XCTAssertEqual(TypedTime.stepped("09:00", by: -15), "08:45")
        XCTAssertEqual(TypedTime.stepped("00:00", by: -15), "00:00")
        XCTAssertEqual(TypedTime.stepped("23:50", by: 15), "23:50")
        XCTAssertEqual(TypedTime.stepped("23:30", by: 15), "23:45")
        XCTAssertEqual(TypedTime.stepped("23:50", by: -15), "23:45")
    }

    func testATypedTimeCountsWithTheDayPickedBesideIt() {
        let schedule = TaskSchedule(date: "2026-12-21", timeFrom: "09:00", timeTo: "10:00")
        XCTAssertEqual(
            schedule.typing(from: "930", to: nil).on("2026-12-24"),
            TaskSchedule(date: "2026-12-24", timeFrom: "09:30", timeTo: "10:00")
        )
        XCTAssertEqual(schedule.typing(from: "soon", to: ""), schedule)
    }

    // MARK: - Month
    func testAMonthStartsOnMondayAndHasSixWeeks() {
        let month = MonthGrid(containing: "2026-12-21", locale: Locale(identifier: "cs_CZ"))
        XCTAssertEqual(month.title, "Prosinec 2026")
        XCTAssertEqual(month.weeks.count, 6)
        XCTAssertEqual(month.weeks[0].first, "2026-11-30")
        XCTAssertEqual(month.weeks[5].last, "2027-01-10")
        XCTAssertTrue(month.contains("2026-12-31"))
        XCTAssertFalse(month.contains("2027-01-01"))
        XCTAssertEqual(month.shifted(by: 1), "2027-01-01")
        XCTAssertEqual(MonthGrid.day("2026-12-28", movedBy: 7), "2027-01-04")
        XCTAssertEqual(
            MonthGrid.weekdayInitials(locale: Locale(identifier: "en_US")), ["M", "T", "W", "T", "F", "S", "S"]
        )
    }

    func testAMonthWithAChangeOfTheClocksHasEachDayOnce() {
        let days = MonthGrid(containing: "2027-03-28").weeks.flatMap { $0 }
        XCTAssertEqual(Set(days).count, 42)
    }

    // MARK: - Place
    func testAPlaceWithTheAddressOfACallOpens() {
        XCTAssertEqual(
            PlaceLink.url(in: "Meet: https://meet.google.com/abc-defg")?.absoluteString,
            "https://meet.google.com/abc-defg"
        )
        XCTAssertNil(PlaceLink.url(in: "Kavárna Alma, Letenská 12"))
        XCTAssertNil(PlaceLink.url(in: "petr@example.test"))
    }
}
