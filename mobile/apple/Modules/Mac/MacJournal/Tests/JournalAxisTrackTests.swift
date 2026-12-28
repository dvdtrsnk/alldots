import CoreKit
@testable import MacJournal
import XCTest

final class JournalAxisTrackTests: XCTestCase {

    // MARK: - Days
    func testADayAndItsNumberSince1970AreInversesAcrossLeapYearsAndCenturies() {
        let known = [("1970-01-01", 0.0), ("2000-02-29", 11_016), ("2026-12-21", 20_808), ("1969-12-31", -1)]
        for (day, number) in known {
            XCTAssertEqual(JournalDay.epochDay(day), number, day)
            XCTAssertEqual(JournalDay.day(at: number + 0.9), day)
        }
        XCTAssertNil(JournalDay.epochDay("2026-12"))
    }

    // MARK: - Track
    func testAPositionInPeriodsAndItsMomentAreInversesInMonthsOfAnyLength() {
        let track = JournalAxisTrack(row: .months(year: 2026))
        for position in [0, 0.5, 1.25, 7.9, 11.5] {
            XCTAssertEqual(track.position(of: track.moment(at: position)), position, accuracy: 0.0001)
        }
        XCTAssertEqual(JournalDay.day(at: track.middle(of: 1)), "2026-02-15")
    }

    func testAMomentOutsideTheRowBelongsToTheNearestPeriod() {
        let track = JournalAxisTrack(row: .months(year: 2026))
        XCTAssertEqual(track.index(at: 0), 0)
        XCTAssertEqual(track.index(at: 40_000), 11)
    }

    func testAnEmptyRowHasNoBounds() {
        let track = JournalAxisTrack(row: JournalAxisRow(kind: .day, cells: []))
        XCTAssertNil(track.bounds)
        XCTAssertEqual(track.moment(at: 3), 0)
        XCTAssertEqual(track.position(of: 3), 0)
    }

    // MARK: - Signature
    func testOnlyAnotherWindowIsAnotherWindow() {
        let row = JournalAxisRowSignature(row: .months(year: 2026))
        let selected = JournalAxisRowSignature(row: .months(year: 2026, selected: 3))
        XCTAssertNotEqual(row, selected)
        XCTAssertTrue(row.hasWindow(of: selected))
        XCTAssertFalse(row.hasWindow(of: JournalAxisRowSignature(row: .months(year: 2027))))
    }
}

// MARK: - Rows
extension JournalAxisRow {

    static func months(year: Int, selected: Int? = nil) -> JournalAxisRow {
        JournalAxisRow(kind: .month, cells: (1...12).map { month in
            .axis(.month, year: year, month: month, day: 1, current: month == selected)
        })
    }

    static func years(_ years: ClosedRange<Int>, selected: Int? = nil) -> JournalAxisRow {
        JournalAxisRow(kind: .year, cells: years.map { year in
            .axis(.year, year: year, month: 1, day: 1, current: year == selected)
        })
    }
}

// MARK: - Cells
extension JournalAxisCell {

    static func axis(
        _ kind: JournalPeriodKind,
        year: Int,
        month: Int,
        day: Int,
        current: Bool = false
    ) -> JournalAxisCell {
        JournalAxisCell(
            kind: kind,
            start: String(format: "%04d-%02d-%02d", year, month, day),
            year: year,
            quarter: (month - 1) / 3 + 1,
            month: month,
            day: day,
            weekday: 1,
            onPath: current,
            current: current,
            today: false
        )
    }
}
