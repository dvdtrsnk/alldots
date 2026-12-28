import AppKit
import CoreKit
@testable import MacCalendar
import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacCalendarScreenTests: XCTestCase {

    private static let height: CGFloat = 600
    private static let narrow: CGFloat = 700
    /// What `macKeepsClearOfBars` leaves free at the leading edge.
    private static let edge: CGFloat = 1
    private var window: NSWindow?

    override func tearDown() async throws {
        window?.contentView = nil
        window?.close()
        window = nil
    }

    func testTheColumnsStandBesideTheGridOfAWidePageAndLieOverTheOneOfANarrow() async throws {
        // The calendars and the search with the hairlines beside them.
        let columns: CGFloat = 217 + 291
        for (width, gridWidth) in [(1200, 1200 - Self.edge - columns), (Self.narrow, Self.narrow - Self.edge)] {
            let host = try show(width: width)
            await until { Self.grid(in: host)?.frame.width == gridWidth }
            XCTAssertEqual(Self.grid(in: host)?.frame.width, gridWidth, "\(width)")
        }
    }

    func testAColumnOverTheGridTakesTheClicksOnItsEmptyParts() async throws {
        let width = Self.narrow
        let host = try show(width: width)
        await until { Self.grid(in: host)?.frame.width == width - Self.edge }
        let grid = try XCTUnwrap(Self.grid(in: host))
        let isInGrid = { (left: CGFloat) in host.hitTest(CGPoint(x: left, y: 40))?.isDescendant(of: grid) ?? false }

        await until { !isInGrid(width - 30) }
        XCTAssertFalse(isInGrid(width - 30))
        XCTAssertTrue(isInGrid(width - 330))
    }

    func testARowOfTheSearchIsGoneBeforeItIsUnderTheWordsOfThePinnedDay() {
        for (top, opacity) in [(CGFloat(300), 1.0), (26, 1), (20, 0.5), (14, 0), (-20, 0)] {
            XCTAssertEqual(CalendarSearchPanel.opacity(at: top), opacity, "\(top)")
        }
    }

    func testAnEventOfTwoDaysIsARowOfItsOwnOnEachOfThem() {
        let trip = CalendarAgendaEntry(id: "trip", kind: .event, title: "Trip", allDay: true)
        let days = ["2026-10-16", "2026-10-17"].map { CalendarAgendaDay(day: $0, entries: [trip]) }
        XCTAssertEqual(Set(days.flatMap(CalendarAgendaLine.lines).map(\.id)).count, 2)
    }

    /// The week with the search open, in a window of its own.
    private func show(width: CGFloat) throws -> NSView {
        let models = ScriptedScreenModelFactory()
        models.calendar = { day in
            ScriptedCalendarScreenModel(state: CalendarState(phase: .content, selectedDay: day, today: day))
        }
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "MacCalendarScreenTests"))
        defaults.set(true, forKey: CalendarBoard.Keys.showsPanel)
        addTeardownBlock { defaults.removePersistentDomain(forName: "MacCalendarScreenTests") }
        let place = MacCalendarPlace(day: "2026-10-16", mode: .week, isSearching: true)
        let page = try XCTUnwrap(MacCalendarPages.view(for: .calendar(place), models: models))
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: width, height: Self.height), styleMask: .borderless,
            backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: page.defaultAppStorage(defaults))
        host.sizingOptions = []
        window.contentView = host
        window.orderFrontRegardless()
        self.window?.close()
        self.window = window
        return host
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    private static func grid(in view: NSView) -> CalendarTimelineView? {
        if let grid = view as? CalendarTimelineView { return grid }
        return view.subviews.lazy.compactMap { grid(in: $0) }.first
    }
}
