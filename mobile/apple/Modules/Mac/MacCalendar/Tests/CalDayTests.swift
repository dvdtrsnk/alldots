@testable import MacCalendar
import XCTest

@MainActor
final class CalDayTests: XCTestCase {

    func testADayIsReadAndWrittenOverLeapYearsAndTheEpoch() {
        for key in ["1969-12-31", "1970-01-01", "2024-02-29", "2026-10-25", "2027-03-28", "2100-03-01"] {
            XCTAssertEqual(CalDay(key: key)?.key, key)
        }
        XCTAssertEqual(CalDay(key: "1970-01-01")?.number, 0)
        XCTAssertNil(CalDay(key: "today"))
        XCTAssertNil(CalDay(key: "2026-13-01"))
    }

    func testAWeekBeginsOnMondayAlsoWhenTheClocksChange() throws {
        let sunday = try XCTUnwrap(CalDay(key: "2027-03-28"))
        XCTAssertEqual(sunday.weekday, 7)
        XCTAssertEqual(sunday.monday.key, "2027-03-22")
        XCTAssertEqual((sunday + 1).key, "2027-03-29")
        XCTAssertEqual(CalDay(year: 2026, month: 10, day: 25).monday.key, "2026-10-19")
    }

    func testAMonthAwayKeepsTheDayOrTakesTheLastOne() {
        let last = CalDay(year: 2026, month: 1, day: 31)
        XCTAssertEqual(last.adding(months: 1).key, "2026-02-28")
        XCTAssertEqual(last.adding(months: -2).key, "2025-11-30")
        XCTAssertEqual(last.adding(months: 12).key, "2027-01-31")
        XCTAssertEqual(CalDay(year: 2028, month: 2, day: 5).monthLength, 29)
    }

    func testTheLoadedWindowIsTheOneOfTheSharedCalendar() {
        let window = CalDay(year: 2026, month: 12, day: 22).loadedWindow
        XCTAssertEqual([window.lowerBound.key, window.upperBound.key], ["2026-11-23", "2027-01-18"])
    }

    func testTheWeekNumberFollowsIso8601() {
        XCTAssertEqual(CalendarFormats.week(CalDay(year: 2026, month: 12, day: 28)), 53)
        XCTAssertEqual(CalendarFormats.week(CalDay(year: 2027, month: 1, day: 3)), 53)
        XCTAssertEqual(CalendarFormats.week(CalDay(year: 2027, month: 1, day: 4)), 1)
    }
}
