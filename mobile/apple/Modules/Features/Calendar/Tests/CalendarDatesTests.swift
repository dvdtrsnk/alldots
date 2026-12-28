import CoreKit
import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarDatesTests: XCTestCase {

    // MARK: - Parsing
    func testADayRoundTripsThroughADate() throws {
        let date = try XCTUnwrap(CalendarDates.date("2026-10-16"))
        XCTAssertEqual(CalendarDates.key(date), "2026-10-16")
        XCTAssertNil(CalendarDates.date("never"))
    }

    func testShiftingCrossesMonthsAndYears() {
        XCTAssertEqual(CalendarDates.shifted("2026-10-31", by: 1), "2026-11-01")
        XCTAssertEqual(CalendarDates.shifted("2026-01-01", by: -1), "2025-12-31")
        XCTAssertEqual(CalendarDates.shifted("never", by: 1), "never")
    }

    func testTheMondayOfAWeekAndTheDaysBetweenTwoDays() {
        XCTAssertEqual(CalendarDates.monday(of: "2026-11-18"), "2026-11-16")
        XCTAssertEqual(CalendarDates.monday(of: "2026-11-16"), "2026-11-16")
        XCTAssertEqual(CalendarDates.monday(of: "2026-11-22"), "2026-11-16")
        XCTAssertEqual(CalendarDates.monday(of: "2027-01-01"), "2026-12-28")
        XCTAssertEqual(CalendarDates.days(from: "2026-11-16", to: "2026-11-23"), 7)
        XCTAssertEqual(CalendarDates.days(from: "2026-11-16", to: "2026-11-02"), -14)
        XCTAssertEqual(CalendarDates.days(from: "2026-12-28", to: "2027-01-04"), 7)
        XCTAssertEqual(CalendarDates.days(from: "never", to: "2026-11-16"), 0)
    }

    func testTheIsoWeekNumber() {
        XCTAssertEqual(CalendarDates.isoWeek("2026-11-18"), 47)
        XCTAssertEqual(CalendarDates.isoWeek("2026-11-22"), 47)
        XCTAssertEqual(CalendarDates.isoWeek("2026-11-23"), 48)
        XCTAssertEqual(CalendarDates.isoWeek("2027-01-01"), 53)
        XCTAssertEqual(CalendarDates.isoWeek("2027-01-04"), 1)
    }

    // MARK: - Parts
    func testPartsOfADay() {
        XCTAssertEqual(CalendarDates.dayNumber("2026-10-16"), 16)
        XCTAssertEqual(CalendarDates.isoWeekday("2026-10-16"), 5)
        XCTAssertEqual(CalendarDates.isoWeekday("2026-10-18"), 7)
        XCTAssertEqual(CalendarDates.isoWeekday("2026-10-12"), 1)
        XCTAssertEqual(CalendarDates.year("2026-10-16"), 2026)
        XCTAssertEqual(CalendarDates.month("2026-10-16"), 10)
        XCTAssertEqual(CalendarDates.firstOfMonth("2026-10-16"), "2026-10-01")
        XCTAssertEqual(CalendarDates.firstOfMonth("never"), "never")
    }

    // MARK: - Titles
    func testClockWritesATimeAsTheRegionDoesAndMidnightClosesTheDay() {
        let nineFive = CalendarDates.clock(minutes: 545)
        XCTAssertTrue(nineFive.contains("9"), nineFive)
        XCTAssertTrue(nineFive.contains("05"), nineFive)
        XCTAssertEqual(CalendarDates.clock(minutes: 1440), CalendarDates.clock(minutes: 0))
        XCTAssertNotEqual(CalendarDates.clock(minutes: 0), CalendarDates.clock(minutes: 720))
    }

    func testAnHourLineIsLabelledAsTheRegionWritesHours() {
        let two = CalendarDates.hourLabel(14)
        if DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current)?.contains("a") == true {
            XCTAssertTrue(two.contains("2"), two)
            XCTAssertFalse(two.contains("14"), two)
            XCTAssertFalse(two.contains(":"), two)
        } else {
            XCTAssertEqual(two, CalendarDates.clock(minutes: 14 * 60))
        }
        XCTAssertNotEqual(CalendarDates.hourLabel(0), CalendarDates.hourLabel(12))
        XCTAssertEqual(CalendarDates.hourLabel(14), two)
    }

    func testALocaleChangeKeepsLabelsAndDaysOfAStableLocale() {
        let clock = CalendarDates.clock(minutes: 545)
        let hour = CalendarDates.hourLabel(14)
        let title = CalendarDates.dayTitle("2026-10-16")

        CalendarDates.localeChanged()

        XCTAssertEqual(CalendarDates.clock(minutes: 545), clock)
        XCTAssertEqual(CalendarDates.hourLabel(14), hour)
        XCTAssertEqual(CalendarDates.dayTitle("2026-10-16"), title)
        XCTAssertEqual(CalendarDates.isoWeekday("2026-10-16"), 5)
        XCTAssertEqual(CalendarDates.monday(of: "2026-10-16"), "2026-10-12")
    }

    func testTheQuarterHourOfAHeldBlockIsLabelledByItsMinutesAlone() {
        XCTAssertEqual(CalendarDates.minuteLabel(minutes: 6 * 60 + 15), ":15")
        XCTAssertEqual(CalendarDates.minuteLabel(minutes: 13 * 60 + 45), ":45")
        XCTAssertEqual(CalendarDates.minuteLabel(minutes: 9 * 60 + 5), ":05")
        XCTAssertEqual(CalendarDates.minuteLabel(minutes: 1440 + 30), ":30")
    }

    func testRangeJoinsTwoClocksWithAnEnDash() {
        let expected = "\(CalendarDates.clock(minutes: 840))–\(CalendarDates.clock(minutes: 930))"
        XCTAssertEqual(CalendarDates.range(from: 840, to: 930), expected)
    }

    func testAShortDateIsWrittenTheWayTheRegionWritesWeekdayDayAndMonth() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let date = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 10, day: 16)))
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = .gmt
        formatter.locale = .current
        formatter.setLocalizedDateFormatFromTemplate("EEEdM")

        XCTAssertEqual(CalendarDates.shortDate("2026-10-16"), formatter.string(from: date))
        if Locale.current.language.languageCode?.identifier == "cs" {
            XCTAssertEqual(CalendarDates.shortDate("2026-10-16"), "pá 16. 10.")
        }
        XCTAssertEqual(CalendarDates.shortDate("soon"), "soon")
    }

    func testTheDeviceTodayIsAWellFormedDay() {
        let now = Date(timeIntervalSince1970: 0)
        let today = CalendarDates.deviceToday(now: now)
        XCTAssertEqual(today, IsoDay.string(from: now))
        XCTAssertNotNil(CalendarDates.date(today))
    }
}

// MARK: - Device clock
@MainActor
final class CalendarDeviceTimeTests: XCTestCase {

    private func calendar(_ zone: String) throws -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: zone))
        return calendar
    }

    func testTheSecondsMoveTheTimeByAFractionOfAMinute() throws {
        let calendar = try calendar("Europe/Prague")
        let moment = try XCTUnwrap(calendar.date(from: DateComponents(
            year: 2026, month: 12, day: 11, hour: 13, minute: 24, second: 30)))
        let now = CalendarDates.deviceTime(at: moment, calendar: calendar)
        XCTAssertEqual(now.day, "2026-12-11")
        XCTAssertEqual(now.minutes, 13 * 60 + 24.5, accuracy: 0.0001)
        let later = CalendarDates.deviceTime(at: moment.addingTimeInterval(1), calendar: calendar)
        XCTAssertEqual(later.minutes - now.minutes, 1.0 / 60, accuracy: 0.0001)
    }

    func testTheDayAndTimeFollowTheZoneOfTheDeviceNotTheServer() throws {
        let moment = Date(timeIntervalSince1970: 1_797_033_600) // 2026-12-12T00:00:00Z
        let prague = CalendarDates.deviceTime(at: moment, calendar: try calendar("Europe/Prague"))
        let newYork = CalendarDates.deviceTime(at: moment, calendar: try calendar("America/New_York"))
        XCTAssertEqual(prague.day, "2026-12-12")
        XCTAssertEqual(prague.minutes, 60, accuracy: 0.0001)
        XCTAssertEqual(newYork.day, "2026-12-11")
        XCTAssertEqual(newYork.minutes, 19 * 60, accuracy: 0.0001)
    }
}
