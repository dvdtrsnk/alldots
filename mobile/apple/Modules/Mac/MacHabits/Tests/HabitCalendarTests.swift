import CoreKit
@testable import MacHabits
import XCTest

final class HabitCalendarTests: XCTestCase {

    /// 2026-12-22 is a Tuesday.
    private let today = "2026-12-22"

    func testDaysAreCountedWithoutAZoneAndOnlyRealOnesRead() {
        XCTAssertEqual(HabitCalendar.epochDay("1970-01-01"), 0)
        XCTAssertEqual(HabitCalendar.epochDay("2024-02-29").map(HabitCalendar.day(epochDay:)), "2024-02-29")
        for text in ["2026-02-29", "2026-13-01", "2026-1-1", "today", ""] {
            XCTAssertNil(HabitCalendar.epochDay(text), text)
        }
        XCTAssertEqual(HabitCalendar.weekday(today), 1)
        XCTAssertEqual(HabitCalendar.dayOfMonth(today), 22)
        XCTAssertNil(HabitCalendar.dayOfMonth("nonsense"))
    }

    func testTheYearEndsWithTheWeekOfTodayWhoseLaterDaysAreToCome() {
        let columns = HabitCalendar.columns(today: today, weeks: 53, marks: [today: .pending])
        XCTAssertEqual(columns.count, 53)
        XCTAssertEqual(columns.last?.first?.date, "2026-12-21")
        XCTAssertEqual(columns.last?[1].mark, .pending)
        XCTAssertEqual(columns.last?.map(\.isFuture), [false, false, true, true, true, true, true])
        XCTAssertEqual(HabitCalendar.columns(today: "", weeks: 53, marks: [:]), [])
    }

    func testTheLineOfDaysEndsToday() {
        let days = HabitCalendar.days(today: "2027-01-02", count: 4, marks: ["2026-12-31": .done])
        XCTAssertEqual(days.map(\.date), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"])
        XCTAssertEqual(days.map(\.mark), [nil, .done, nil, nil])
    }

    func testAMonthIsNamedOverTheWeekOfItsFirstDay() {
        let columns = HabitCalendar.columns(today: today, weeks: 5, marks: [:])
        // The weeks from 23 and 30 November and 7, 14 and 21 December.
        XCTAssertEqual(HabitCalendar.monthStarts(columns), [1: "2026-12-01"])
    }

    func testTheSummaryCountsMarksOfPastDaysOnly() {
        let marks: [String: HabitMark] = ["2026-12-20": .done, today: .done, "2026-12-23": .done, "2026-12-19": .missed]
        let columns = HabitCalendar.columns(today: today, weeks: 2, marks: marks)
        XCTAssertEqual(HabitCalendar.count(.done, in: columns), 2)
        XCTAssertEqual(HabitCalendar.count(.missed, in: columns), 1)
    }

    func testThePointerFindsTheDayUnderItAndNothingBesideOrAhead() {
        let columns = HabitCalendar.columns(today: today, weeks: 2, marks: [:])
        func day(_ across: CGFloat, _ down: CGFloat) -> String? {
            HabitYear.cell(at: CGPoint(x: across, y: down), step: 10, in: columns)?.date
        }
        XCTAssertEqual(day(1, 1), "2026-12-14")
        XCTAssertEqual(day(15, 12), today)
        XCTAssertNil(day(15, 25), "a day to come")
        XCTAssertNil(day(25, 5), "beside the graph")
        XCTAssertNil(day(-1, 5))
        XCTAssertNil(day(5, 75))
    }

    func testTextsKeepTheDayInAnyZone() {
        let english = Locale(identifier: "en_US")
        XCTAssertEqual(HabitFormatting.longDay("2026-12-03", locale: english), "Thursday, December 3, 2026")
        XCTAssertEqual(HabitFormatting.month("2026-12-01", locale: english), "Dec")
        XCTAssertEqual(HabitFormatting.percent(0.594, locale: english), "59%")
        XCTAssertEqual(HabitFormatting.percent(nil), "–")
    }
}
