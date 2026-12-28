import CoreKit
import XCTest

@testable import MacTasks

/// The days the date button offers: today, tomorrow, the coming Saturday and the Monday after today.
final class TaskChoicesTests: XCTestCase {

    // MARK: - Dates
    func testTheChoicesOfAWeekdayAreTodayTomorrowTheWeekendAndNextWeek() throws {
        // Wednesday 2026-10-14.
        let wednesday = try day("2026-10-14")
        XCTAssertEqual(TaskDateChoice.today.day(on: wednesday), "2026-10-14")
        XCTAssertEqual(TaskDateChoice.tomorrow.day(on: wednesday), "2026-10-15")
        XCTAssertEqual(TaskDateChoice.weekend.day(on: wednesday), "2026-10-17")
        XCTAssertEqual(TaskDateChoice.nextWeek.day(on: wednesday), "2026-10-19")
        XCTAssertEqual(TaskDateChoice.offered(on: wednesday).map(\.choice), TaskDateChoice.allCases)
    }

    func testTheWeekendIsNotOfferedOnASaturdayOrASunday() throws {
        for weekend in ["2026-10-17", "2026-10-18"] {
            let date = try day(weekend)
            XCTAssertNil(TaskDateChoice.weekend.day(on: date), weekend)
            XCTAssertEqual(
                TaskDateChoice.offered(on: date).map(\.choice),
                [.today, .tomorrow, .nextWeek],
                weekend
            )
        }
    }

    func testNextWeekIsTheMondayAfterTodayAlsoOnAMonday() throws {
        XCTAssertEqual(TaskDateChoice.nextWeek.day(on: try day("2026-10-19")), "2026-10-26")
        XCTAssertEqual(TaskDateChoice.nextWeek.day(on: try day("2026-10-18")), "2026-10-19")
    }

    func testTheWeekendOfFridayIsTheNextDay() throws {
        XCTAssertEqual(TaskDateChoice.weekend.day(on: try day("2026-10-16")), "2026-10-17")
    }

    // MARK: - Tabs
    /// The list of the tasks assigned to the person is a filter on the Mac, not a fourth tab.
    func testTheTabsAreThreeWhereTheListOfOnesOwnTasksIsOffered() {
        XCTAssertEqual(TasksTab.offered, [.today, .planned, .all])
    }

    // MARK: - Times
    func testTheTimesOfTheDayAreFiveWholeHours() {
        XCTAssertEqual(TaskTimeChoice.allCases.map(\.time), ["09:00", "12:00", "15:00", "18:00", "21:00"])
    }

    // MARK: - Helpers
    private func day(_ text: String) throws -> Date {
        try XCTUnwrap(IsoDay.date(from: text))
    }
}
