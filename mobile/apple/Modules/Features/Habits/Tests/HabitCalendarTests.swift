import CoreKit
import XCTest

@testable import HabitsFeature

final class HabitCalendarTests: XCTestCase {

    // MARK: - Days
    func testADayRoundTripsThroughItsEpochNumber() {
        for day in ["1970-01-01", "2024-02-29", "2026-10-16", "2026-12-31", "2100-03-01"] {
            let number = HabitCalendar.epochDay(day)
            XCTAssertNotNil(number, day)
            XCTAssertEqual(HabitCalendar.day(epochDay: number ?? 0), day)
        }
        XCTAssertEqual(HabitCalendar.epochDay("1970-01-01"), 0)
        XCTAssertEqual(HabitCalendar.epochDay("1970-01-02"), 1)
    }

    func testTextThatIsNoCalendarDayIsRefused() {
        for text in ["", "2026-13-01", "2026-02-30", "2026-10-1", "16.10.2026", "2026/10/16", "2026-00-10"] {
            XCTAssertNil(HabitCalendar.epochDay(text), text)
        }
    }

    func testWeekdaysCountFromMonday() {
        let cases = [("2026-10-12", 0), ("2026-10-16", 4), ("2026-10-17", 5), ("2026-10-18", 6), ("1970-01-01", 3)]
        for (day, index) in cases {
            XCTAssertEqual(HabitCalendar.weekdayIndex(epochDay: HabitCalendar.epochDay(day) ?? 0), index, day)
        }
        XCTAssertEqual(HabitCalendar.weekdayIndex(epochDay: -1), 2, "1969-12-31 was a Wednesday")
    }

    // MARK: - Heatmap
    func testTheHeatmapHasOneColumnPerWeekEndingWithTheWeekOfToday() {
        let columns = HabitCalendar.columns(today: "2026-10-16", weeks: 3, marks: [:])
        XCTAssertEqual(columns.count, 3)
        XCTAssertTrue(columns.allSatisfy { $0.count == 7 })
        XCTAssertEqual(columns.map { $0[0].date }, ["2026-09-28", "2026-10-05", "2026-10-12"])
        XCTAssertEqual(columns[2][6].date, "2026-10-18")
    }

    func testTheDaysAfterTodayAreFutureAndTheOthersCarryTheirMark() {
        let marks: [String: HabitMark] = ["2026-10-15": .done, "2026-10-16": .pending, "2026-10-17": .pending]
        let week = HabitCalendar.columns(today: "2026-10-16", weeks: 1, marks: marks)[0]
        XCTAssertEqual(week.map(\.isFuture), [false, false, false, false, false, true, true])
        XCTAssertEqual(week[3].mark, .done)
        XCTAssertEqual(week[4].mark, .pending)
        XCTAssertNil(week[0].mark, "a day the schedule does not give has no mark")
    }

    func testAnUnreadableTodayGivesNoHeatmap() {
        XCTAssertTrue(HabitCalendar.columns(today: "", weeks: 12, marks: [:]).isEmpty)
        XCTAssertTrue(HabitCalendar.columns(today: "2026-10-16", weeks: 0, marks: [:]).isEmpty)
    }

    // MARK: - Counting
    func testOnlyTheMatchingDaysOfTheWindowAreCounted() {
        let days = [
            HabitDayRow(date: "2026-09-20", mark: .done),
            HabitDayRow(date: "2026-10-12", mark: .done),
            HabitDayRow(date: "2026-10-13", mark: .missed),
            HabitDayRow(date: "2026-10-16", mark: .done),
            HabitDayRow(date: "2026-10-17", mark: .done)
        ]
        XCTAssertEqual(HabitCalendar.count(.done, in: days, today: "2026-10-16", weeks: 1), 2)
        XCTAssertEqual(HabitCalendar.count(.done, in: days, today: "2026-10-16", weeks: 4), 2)
        XCTAssertEqual(HabitCalendar.count(.done, in: days, today: "2026-10-16", weeks: 5), 3)
        XCTAssertEqual(HabitCalendar.count(.missed, in: days, today: "2026-10-16", weeks: 1), 1)
        XCTAssertEqual(HabitCalendar.count(.done, in: days, today: "nope", weeks: 1), 0)
    }

    func testPercentIsWholeAndAnUnjudgedHabitHasNone() {
        XCTAssertEqual(HabitFormatting.percent(0.834, locale: Locale(identifier: "en_US")), "83%")
        XCTAssertEqual(HabitFormatting.percent(1, locale: Locale(identifier: "en_US")), "100%")
        XCTAssertEqual(HabitFormatting.percent(nil), "–")
    }
}
