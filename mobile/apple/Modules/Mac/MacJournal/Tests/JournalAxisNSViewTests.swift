import AppKit
import CoreKit
@testable import MacJournal
import XCTest

@MainActor
final class JournalAxisNSViewTests: XCTestCase {

    // MARK: - Properties
    private let march = JournalSelection(kind: .month, start: "2026-03-01")

    // MARK: - Colors
    func testTheSelectedTodayIsReadableOnItsCapsuleInBothAppearances() throws {
        let cell = JournalAxisCell(
            kind: .day, start: "2026-12-21", year: 2026, quarter: 4, month: 12, day: 21, weekday: 1, onPath: true,
            current: true, today: true
        )
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            let appearance = try XCTUnwrap(NSAppearance(named: name))
            let face = JournalAxisCellFace()
            appearance.performAsCurrentDrawingAppearance { face.configure(cell, animated: false) }
            let string = try XCTUnwrap(face.text.string as? NSAttributedString)
            let text = try XCTUnwrap(string.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
            let capsule = try XCTUnwrap(face.pill.backgroundColor.flatMap(NSColor.init(cgColor:)))
            XCTAssertGreaterThan(try contrast(of: text, on: capsule), 4.5, name.rawValue)
        }
    }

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

    func testAWindowWithoutTheMomentStandsOnTheSelection() throws {
        let axis = makeAxis(selection: march)
        axis.place(at: try XCTUnwrap(JournalDay.epochDay("2028-05-01")))
        axis.update(rows: rows(2023...2027), selection: march, today: "2026-12-21")
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2026-03-16")
    }

    func testTheAxisComesBackToThePeriodThatIsSelectedAlready() throws {
        let axis = makeAxis(selection: march)
        axis.place(at: try XCTUnwrap(JournalDay.epochDay("2025-05-01")))
        axis.center(on: march)
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2026-03-16")
        axis.center(on: JournalSelection(kind: .year, start: "2050-01-01"))
        XCTAssertEqual(axis.cursor.map(JournalDay.day(at:)), "2026-03-16", "Its windows are not there")
    }

    func testWithReduceMotionTheAxisMovesAtOnce() throws {
        let axis = makeAxis(selection: march)
        let target = try XCTUnwrap(JournalDay.epochDay("2025-05-01"))
        axis.animate(to: target)
        XCTAssertNotNil(axis.motion)
        axis.reducesMotion = true
        axis.animate(to: target + 40)
        XCTAssertNil(axis.motion)
        XCTAssertEqual(axis.cursor, target + 40)
    }

    func testTheCapsuleGrowsOntoANewSelectionOnlyWithoutReduceMotion() throws {
        for reducesMotion in [false, true] {
            let axis = makeAxis(selection: march)
            axis.reducesMotion = reducesMotion
            let april = JournalSelection(kind: .month, start: "2026-04-01")
            axis.update(rows: rows(2024...2028, selected: april), selection: april, today: "2026-12-21")
            let faces = axis.rowViews[1].shown.values
            let face = try XCTUnwrap(faces.first { $0.cell?.start == april.start })
            XCTAssertEqual(face.pill.opacity, 1)
            XCTAssertEqual(face.pill.animationKeys() == nil, reducesMotion)
            XCTAssertEqual(face.text.actions?["contents"] is NSNull, reducesMotion, "Nor does its text fade")
        }
    }

    // MARK: - Dragging
    func testADragGoesOnFromWhereItIsWhenTheWindowMovesUnderThePointer() throws {
        let axis = makeAxis(selection: march)
        axis.onMove = { [unowned axis, self] day in
            let year = Int(day.prefix(4)) ?? 0
            axis.update(rows: rows((year - 2)...(year + 2)), selection: march, today: "2026-12-21")
        }
        axis.mouseDown(with: try event(.leftMouseDown, at: 600))
        for place in stride(from: 590, through: 200, by: -10) {
            axis.mouseDragged(with: try event(.leftMouseDragged, at: CGFloat(place)))
        }
        // 400 points of the row of years, 80 to a year, are five years.
        let fiveYearsOn = try XCTUnwrap(JournalDay.epochDay("2031-03-16"))
        XCTAssertEqual(try XCTUnwrap(axis.cursor), fiveYearsOn, accuracy: 20)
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

    // MARK: - Appearance
    func testEveryPeriodTakesTheColorsOfTheNewAppearance() throws {
        let axis = makeAxis(selection: march)
        axis.appearance = NSAppearance(named: .aqua)
        axis.rowViews.forEach { $0.viewDidChangeEffectiveAppearance() }
        let light = try drawnColors(of: axis)
        // The faces that wait for a period while the appearance changes are not left behind.
        axis.place(at: try XCTUnwrap(JournalDay.epochDay("2025-03-16")))
        axis.appearance = NSAppearance(named: .darkAqua)
        axis.rowViews.forEach { $0.viewDidChangeEffectiveAppearance() }
        axis.place(at: try XCTUnwrap(JournalDay.epochDay("2026-03-16")))
        let dark = try drawnColors(of: axis)
        XCTAssertEqual(light.keys.sorted(), dark.keys.sorted())
        for (period, color) in dark {
            XCTAssertNotEqual(color, light[period], period)
        }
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
    /// The color each period in view is written in, as a text layer compares it.
    private func drawnColors(of axis: JournalAxisNSView) throws -> [String: NSColor] {
        var colors: [String: NSColor] = [:]
        for face in axis.rowViews[1].shown.values {
            let string = try XCTUnwrap(face.text.string as? NSAttributedString)
            let start = try XCTUnwrap(face.cell?.start)
            colors[start] = string.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor
        }
        return colors
    }

    /// How far `text`, drawn over `back`, stands out from it, from 1 to 21.
    private func contrast(of text: NSColor, on back: NSColor) throws -> CGFloat {
        let back = try XCTUnwrap(back.usingColorSpace(.sRGB))
        let text = try XCTUnwrap(text.usingColorSpace(.sRGB))
        let drawn = try XCTUnwrap(back.blended(withFraction: text.alphaComponent, of: text.withAlphaComponent(1)))
        let levels = [drawn, back].map { color in
            [(color.redComponent, 0.2126), (color.greenComponent, 0.7152), (color.blueComponent, 0.0722)]
                .reduce(CGFloat.zero) { sum, part in
                    let level = part.0 <= 0.03928 ? part.0 / 12.92 : pow((part.0 + 0.055) / 1.055, 2.4)
                    return sum + level * part.1
                } + 0.05
        }.sorted()
        return levels[1] / levels[0]
    }

    /// The pointer over the row of years.
    private func event(_ type: NSEvent.EventType, at place: CGFloat) throws -> NSEvent {
        // Measured from the bottom, as in a window.
        try XCTUnwrap(NSEvent.mouseEvent(
            with: type, location: CGPoint(x: place, y: JournalAxisLayout.height - 10), modifierFlags: [],
            timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
        ))
    }

    private func makeAxis(selection: JournalSelection) -> JournalAxisNSView {
        let axis = JournalAxisNSView(frame: CGRect(x: 0, y: 0, width: 800, height: JournalAxisLayout.height))
        axis.update(rows: rows(2024...2028), selection: selection, today: "2026-12-21")
        axis.layoutSubtreeIfNeeded()
        return axis
    }

    private func rows(_ years: ClosedRange<Int>, selected: JournalSelection? = nil) -> [JournalAxisRow] {
        let year = selected.flatMap { Int($0.start.prefix(4)) }
        let month = selected.flatMap { Int($0.start.dropFirst(5).prefix(2)) }
        return [
            .years(years),
            JournalAxisRow(kind: .month, cells: years.flatMap {
                JournalAxisRow.months(year: $0, selected: $0 == year ? month : nil).cells
            })
        ]
    }
}
