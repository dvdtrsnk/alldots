import AppKit
import CoreKit
@testable import MacJournal
import XCTest

@MainActor
final class JournalAxisNSViewTests: XCTestCase {

    // MARK: - Properties
    private let march = JournalSelection(kind: .month, start: "2026-03-01")

    // MARK: - Placing
    func testTheRowsRestWithTheSelectedPeriodInTheMiddle() {
        let axis = makeAxis(selection: march)
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2026-03-16")
        for row in axis.rowViews {
            XCTAssertEqual(row.track.moment(at: row.offset / row.kind.cellWidth), axis.cursor ?? 0, accuracy: 0.001)
        }
    }

    func testANewWindowKeepsTheMomentInTheMiddle() {
        let axis = makeAxis(selection: march)
        axis.update(rows: rows(2025...2029), selection: march, today: "2026-12-21")
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2026-03-16")
    }

    func testAWindowWithoutTheMomentStandsOnTheSelection() {
        let axis = makeAxis(selection: march)
        let far = JournalSelection(kind: .year, start: "2040-01-01")
        axis.update(rows: rows(2038...2042), selection: far, today: "2026-12-21")
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2040-07-02")
    }

    // MARK: - Windows
    func testAMomentWithinAYearOfTheEdgeAsksOnceForAWindowAroundIt() throws {
        let axis = makeAxis(selection: march)
        var asked: [String] = []
        axis.onMove = { asked.append($0) }
        axis.askForWindow(around: try XCTUnwrap(JournalDay.epochDay("2026-08-01")))
        XCTAssertEqual(asked, [], "Far from both edges")
        axis.askForWindow(around: try XCTUnwrap(JournalDay.epochDay("2028-02-01")))
        axis.askForWindow(around: try XCTUnwrap(JournalDay.epochDay("2028-03-01")))
        XCTAssertEqual(asked, ["2028-02-01"])
        axis.update(rows: rows(2026...2030), selection: march, today: "2026-12-21")
        axis.askForWindow(around: try XCTUnwrap(JournalDay.epochDay("2030-06-01")))
        XCTAssertEqual(asked, ["2028-02-01", "2030-06-01"])
    }

    func testTheRowOfYearsGoesOnPastItsWindow() {
        let axis = makeAxis(selection: march)
        let years = axis.rowViews[0]
        XCTAssertEqual(years.cell(at: -2)?.start, "2022-01-01")
        XCTAssertEqual(years.cell(at: 7)?.year, 2_031)
        XCTAssertNil(axis.rowViews[1].cell(at: -1))
    }

    // MARK: - Accessibility
    func testAPeriodInViewIsAButtonThatSelectsIt() throws {
        let axis = makeAxis(selection: march)
        var picked: [String] = []
        axis.onSelect = { cell, _ in picked.append(cell.start) }
        let elements = try XCTUnwrap(axis.accessibilityChildren() as? [JournalAxisElement])
        let april = try XCTUnwrap(elements.first {
            $0.accessibilityIdentifier() == "journal.axis.month.2026-04-01"
        })
        XCTAssertTrue(april.accessibilityPerformPress())
        XCTAssertEqual(picked, ["2026-04-01"])
    }

    // MARK: - Helpers
    private func makeAxis(selection: JournalSelection) -> JournalAxisNSView {
        let axis = JournalAxisNSView(frame: CGRect(x: 0, y: 0, width: 800, height: JournalAxisLayout.height))
        axis.update(rows: rows(2024...2028), selection: selection, today: "2026-12-21")
        axis.layoutSubtreeIfNeeded()
        return axis
    }

    private func rows(_ years: ClosedRange<Int>) -> [JournalAxisRow] {
        [
            .years(years),
            JournalAxisRow(kind: .month, cells: years.flatMap { JournalAxisRow.months(year: $0).cells })
        ]
    }
}
