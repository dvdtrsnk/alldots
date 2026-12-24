import CoreKit
import XCTest

@testable import TasksFeature

final class WorkFormattingTests: XCTestCase {

    // MARK: - Properties
    private let calendar = Calendar(identifier: .gregorian)
    private let czech = Locale(identifier: "cs_CZ")
    private let american = Locale(identifier: "en_US")
    private let today = "2026-10-16"

    // MARK: - Days
    func testRelativeWordsNameYesterdayTodayAndTomorrowOnly() {
        XCTAssertEqual(WorkFormatting.relativeWord("2026-10-15", today: today, calendar: calendar), "Yesterday")
        XCTAssertEqual(WorkFormatting.relativeWord("2026-10-16", today: today, calendar: calendar), "Today")
        XCTAssertEqual(WorkFormatting.relativeWord("2026-10-17", today: today, calendar: calendar), "Tomorrow")
        XCTAssertNil(WorkFormatting.relativeWord("2026-10-18", today: today, calendar: calendar))
        XCTAssertNil(WorkFormatting.relativeWord("later", today: today, calendar: calendar))
        XCTAssertNil(WorkFormatting.relativeWord("2026-10-17", today: "never", calendar: calendar))
    }

    func testOtherDaysAreTheWeekdayAndTheDayInTheOrderOfTheLocale() {
        XCTAssertEqual(plain(day("2026-10-22", czech)), "čt 22. 10.")
        XCTAssertEqual(plain(day("2026-10-22", american)), "Thu, 10/22")
        XCTAssertEqual(day("2026-10-16", czech), "Today")
        XCTAssertEqual(plain(compactDay("2026-10-13")), "út 13. 10.")
        XCTAssertEqual(compactDay("nonsense"), "nonsense")
    }

    func testADayInAnotherYearNamesItsYear() {
        XCTAssertEqual(plain(day("2027-11-25", czech)), "čt 25. 11. 2027")
        XCTAssertEqual(plain(compactDay("2025-12-30")), "út 30. 12. 2025")
        let row = TaskRow(id: "t", title: "A", date: "2027-11-25")
        XCTAssertEqual(plain(meta(row, .later)), "čt 25. 11. 2027")
    }

    func testTheLongDayLabelKeepsTheRelativeWordBeforeTheWeekday() {
        XCTAssertEqual(plain(longDay("2026-10-16")), "Today, pátek 16. 10.")
        XCTAssertEqual(plain(longDay("2026-10-22")), "Čtvrtek 22. 10.")
        XCTAssertEqual(longDay("nonsense"), "nonsense")
    }

    // MARK: - Times
    func testTimesAreWrittenAsTheBoardsDo() {
        XCTAssertEqual(WorkFormatting.timeRange(from: "14:00", to: "15:30"), "14:00–15:30")
        XCTAssertEqual(WorkFormatting.timeRange(from: "07:00", to: "07:15"), "7:00–7:15")
        XCTAssertEqual(WorkFormatting.timeRange(from: "09:05", to: nil), "9:05")
        XCTAssertNil(WorkFormatting.timeRange(from: nil, to: "10:00"))
        XCTAssertEqual(WorkFormatting.clock("10:00"), "10:00")
    }

    func testALengthIsWrittenInHoursAndMinutes() {
        XCTAssertEqual(WorkFormatting.length(minutes: 90, locale: american), "1h 30m")
        XCTAssertEqual(WorkFormatting.length(minutes: 45, locale: american), "45m")
        XCTAssertTrue(WorkFormatting.length(minutes: 90, locale: czech).contains("h"))
    }

    // MARK: - Rows
    func testALineNamesTheTimeAndTheRepeatAndLeavesTheProjectToItsLabel() {
        let row = TaskRow(
            id: "t", title: "A", date: "2026-10-22", timeFrom: "10:00", timeTo: "12:00",
            projectTitle: "Půlmaraton", repeats: .daily
        )
        XCTAssertEqual(plain(meta(row, .week)), "čt 22. 10. 10:00–12:00 · ↻ every day")
        let when = WorkFormatting.whenText(for: row, in: .week, today: today, calendar: calendar, locale: czech)
        XCTAssertEqual(plain(when), "čt 22. 10. 10:00–12:00")
        XCTAssertEqual(WorkFormatting.repeatText(for: row, calendar: calendar, locale: czech), "↻ every day")
    }

    func testATaskThatDoesNotRepeatHasNoRepeatText() {
        XCTAssertEqual(WorkFormatting.repeatText(for: TaskRow(id: "t", title: "A", projectTitle: "Painting")), "")
        XCTAssertEqual(meta(TaskRow(id: "t", title: "A", projectTitle: "Painting"), .noDate), "")
    }

    func testTheGroupAlreadySaysTodayOrTomorrow() {
        let row = TaskRow(id: "t", title: "A", date: today, timeFrom: "14:00", timeTo: "15:30")
        XCTAssertEqual(meta(row, .today), "14:00–15:30")
        let tomorrow = TaskRow(id: "t", title: "A", date: "2026-10-17", timeFrom: "10:00")
        XCTAssertEqual(meta(tomorrow, .tomorrow), "10:00")
        XCTAssertEqual(meta(tomorrow, .week), "Tomorrow 10:00")
    }

    func testATaskMovedForwardSaysFromWhenInsteadOfItsTime() {
        let fromYesterday = TaskRow(id: "t", title: "A", date: today, timeFrom: "10:00", movedFrom: "2026-10-15")
        XCTAssertEqual(meta(fromYesterday, .today), "moved from yesterday")
        let older = TaskRow(id: "t", title: "A", date: today, movedFrom: "2026-10-13")
        XCTAssertEqual(plain(meta(older, .today)), "moved from út 13. 10.")
    }

    func testATaskWithoutADayHasNoLine() {
        XCTAssertEqual(meta(TaskRow(id: "t", title: "A"), .noDate), "")
        XCTAssertEqual(WorkFormatting.whenText(for: TaskRow(id: "t", title: "A"), in: .noDate, today: today), "")
    }

    func testEveryRepeatHasItsOwnTitle() {
        let titles = TaskRepeat.allCases.map(WorkFormatting.repeatTitle)
        XCTAssertEqual(Set(titles).count, TaskRepeat.allCases.count)
        XCTAssertFalse(titles.contains { $0.hasPrefix("repeat.") })
    }

    func testADayIsGregorianWhateverCalendarTheRegionUses() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = calendar.timeZone
        let day = try XCTUnwrap(WorkFormatting.date("2026-10-16", calendar: buddhist))
        XCTAssertEqual(day, WorkFormatting.date("2026-10-16", calendar: calendar))
        XCTAssertEqual(calendar.dateComponents([.year, .month, .day], from: day).year, 2026)
    }
}

// MARK: - Helpers
private extension WorkFormattingTests {

    /// The date formats of some locales separate their parts with no-break spaces; the tests compare plain spaces.
    func plain(_ text: String) -> String {
        text.replacingOccurrences(of: "\u{00A0}", with: " ").replacingOccurrences(of: "\u{202F}", with: " ")
    }

    func day(_ day: String, _ locale: Locale) -> String {
        WorkFormatting.dayLabel(day, today: today, calendar: calendar, locale: locale)
    }

    func compactDay(_ day: String) -> String {
        WorkFormatting.compactDay(day, today: today, calendar: calendar, locale: czech)
    }

    func longDay(_ day: String) -> String {
        WorkFormatting.longDayLabel(day, today: today, calendar: calendar, locale: czech)
    }

    func meta(_ row: TaskRow, _ group: TaskSectionKind) -> String {
        WorkFormatting.meta(for: row, in: group, today: today, calendar: calendar, locale: czech)
    }
}
