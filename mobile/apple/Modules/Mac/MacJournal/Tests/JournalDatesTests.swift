import CoreKit
@testable import MacJournal
import XCTest

/// The words come from the region of the Mac, so these compare what they say and not how they are written.
@MainActor
final class JournalDatesTests: XCTestCase {

    // MARK: - Days
    func testADayIsTheSameDayInEveryZone() throws {
        let date = try XCTUnwrap(JournalDates.date("2026-03-29"))
        XCTAssertEqual(date.timeIntervalSince1970.truncatingRemainder(dividingBy: 86_400), 0)
        XCTAssertNil(JournalDates.date("2026-03"))
    }

    // MARK: - Titles
    func testATitleSaysAsMuchAsItsPeriodIsLong() {
        let day = JournalSelection(kind: .day, start: "2026-12-21")
        XCTAssertTrue(JournalDates.title(of: day).contains("21"))
        XCTAssertTrue(JournalDates.title(of: day).contains("2026"))
        XCTAssertLessThan(
            JournalDates.pageTitle(of: day).count, JournalDates.title(of: day).count, "The axis shows the weekday"
        )
        let month = JournalSelection(kind: .month, start: "2026-12-01")
        XCTAssertTrue(JournalDates.title(of: month).contains("2026"))
        XCTAssertFalse(JournalDates.title(of: month).contains("1."))
        XCTAssertEqual(JournalDates.pageTitle(of: month), JournalDates.title(of: month))
        for kind in [JournalPeriodKind.quarter, .year] {
            XCTAssertEqual(JournalDates.title(of: JournalSelection(kind: kind, start: "2026-10-01")), "2026")
        }
    }

    func testAQuarterSpansItsFirstAndItsThirdMonth() {
        let names = JournalDates.quarterSpan(start: "2026-10-01").components(separatedBy: " – ")
        XCTAssertEqual(names.count, 2)
        XCTAssertEqual(names.last.map { String($0.prefix(3)) }, String(JournalDates.monthShort(12).prefix(3)))
        XCTAssertEqual(JournalDates.quarterSpan(start: "?"), "?")
    }

    // MARK: - Labels
    func testTheWeekBeginsOnMondayAndEndsOnSunday() {
        XCTAssertEqual((1...7).map(JournalDates.weekdayShort).count, Set((1...7).map(JournalDates.weekdayShort)).count)
        let formatter = DateFormatter()
        formatter.locale = .current
        let sunday = formatter.shortStandaloneWeekdaySymbols[0]
        XCTAssertEqual(JournalDates.weekdayShort(7).lowercased(), sunday.lowercased())
    }

    func testTheEndOfADayReadsAsMidnight() {
        XCTAssertEqual(JournalDates.clock(minutes: 1_440), JournalDates.clock(minutes: 0))
        XCTAssertTrue(JournalDates.clock(minutes: 545).contains("9:05"))
    }
}
