import CoreKit
@testable import MacSleep
import XCTest

@MainActor
final class SleepNightsTests: XCTestCase {

    private func sleep(_ night: String, bed: Int, wake: Int, duration: Int) -> CalendarSleep {
        CalendarSleep(
            night: night, bedMinutes: bed, wakeMinutes: wake, alarm: true, changed: false, prepMinutes: nil,
            fromMinutes: 0, toMinutes: 0, durationMinutes: duration, goalMinutes: 450, meetsGoal: duration >= 450
        )
    }

    func testANightOnTwoDaysOfTheCalendarIsOneBar() {
        let night = sleep("2026-12-21", bed: 1_380, wake: 405, duration: 465)
        let nights = SleepNightBar.nights(of: [
            CalendarDayState(date: "2026-12-21", sleepEvening: night),
            CalendarDayState(date: "2026-12-22", sleepMorning: night)
        ])
        XCTAssertEqual(nights.count, 1)
        XCTAssertEqual(nights["2026-12-21"]?.start, 660)
        XCTAssertEqual(nights["2026-12-21"]?.end, 1_125)
    }

    func testANightThatStartsAfterMidnightStandsBelowOneThatStartsBefore() {
        let nights = SleepNightBar.nights(of: [
            CalendarDayState(date: "2026-12-22", sleepMorning: sleep("2026-12-21", bed: 90, wake: 450, duration: 360))
        ])
        XCTAssertEqual(nights["2026-12-21"]?.start, 810)
        XCTAssertEqual(nights["2026-12-21"]?.meetsGoal, false)
    }

    func testTheChartHoldsEveryNightAndEndsOnALine() {
        let wide = SleepChartRange([
            SleepNightBar(
                night: "a", bedMinutes: 1_290, wakeMinutes: 555, durationMinutes: 705, isChanged: false, meetsGoal: true
            )
        ])
        XCTAssertLessThanOrEqual(wide.start, 570)
        XCTAssertGreaterThanOrEqual(wide.end, 1_275)
        XCTAssertEqual(wide.hours.last, wide.end)
        XCTAssertEqual(wide.place(wide.start), 0)
        XCTAssertEqual(wide.place(wide.end), 1)
        XCTAssertEqual(SleepChartRange([]).start, 600)
    }

    func testWeeksThatCouldNotBeReadAreAFailureAndNotHiddenNights() {
        let night = sleep("2026-12-21", bed: 1_380, wake: 405, duration: 465)
        let days = [CalendarDayState(date: "2026-12-21", sleepEvening: night)]
        let cases = [("2026-12-21", true, false), ("2027-02-01", true, true), ("2027-02-01", false, false)]
        for (day, problem, isFailure) in cases {
            let state = CalendarState(
                phase: .content, selectedDay: day, today: "2026-12-21", days: days, problem: problem
            )
            XCTAssertEqual(SleepNights.lacksNights([day], in: state), isFailure, "\(day), \(problem)")
        }
    }

    func testDaysMoveOverMonthsAndClockChanges() {
        XCTAssertEqual(SleepFormat.night("2026-12-31", movedBy: 1), "2027-01-01")
        XCTAssertEqual(SleepFormat.night("2026-10-25", movedBy: 1), "2026-10-26")
        XCTAssertNil(SleepFormat.night("tonight", movedBy: 1))
        XCTAssertEqual(SleepFormat.monday(of: "2026-12-27"), "2026-12-21")
        XCTAssertEqual(SleepFormat.monday(of: "2026-12-21"), "2026-12-21")
    }
}
