@testable import MacCollections
import XCTest

final class MonthDaysTests: XCTestCase {

    func testAMonthFillsWholeWeeksFromTheFirstDayOfTheWeek() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Prague"))
        calendar.locale = Locale(identifier: "en_US")
        func day(_ month: Int, _ day: Int) throws -> Date {
            try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: month, day: day)))
        }
        calendar.firstWeekday = 2
        // December 2026 starts on a Tuesday and ends on a Thursday.
        let monday = MonthDays(of: try day(12, 23), calendar: calendar)
        XCTAssertEqual(monday.weeks.count, 5)
        XCTAssertTrue(monday.weeks.allSatisfy { $0.count == 7 })
        XCTAssertEqual(monday.weeks.first?.first, try day(11, 30))
        XCTAssertEqual(monday.weekdays, ["M", "T", "W", "T", "F", "S", "S"])
        XCTAssertFalse(monday.contains(try day(11, 30)))
        XCTAssertTrue(monday.contains(try day(12, 1)))
        XCTAssertTrue(monday.contains(try day(12, 31)))
        calendar.firstWeekday = 1
        XCTAssertEqual(MonthDays(of: try day(12, 23), calendar: calendar).weeks.first?.first, try day(11, 29))
    }
}
