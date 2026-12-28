import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarLanesTests: XCTestCase {

    private let monday = CalDay(year: 2026, month: 12, day: 21)

    private func item(
        _ id: String, on day: Int = 0, to last: Int? = nil, at start: Int? = nil, kind: CalendarItemKind = .event,
        done: Bool = false
    ) -> CalendarItem {
        CalendarItem(
            id: id, kind: kind, title: id, color: "#007AFF", date: (monday + day).key,
            endDate: last.map { (monday + $0).key }, allDay: start == nil, startMinutes: start,
            endMinutes: start.map { $0 + 60 }, done: done
        )
    }

    /// The week with each item on every day it covers, as the shared calendar gives them.
    private func lanes(_ items: [CalendarItem]) -> CalendarLanes {
        CalendarLanes(first: monday, days: (0..<7).map { column in
            let day = monday + column
            return items.filter { ($0.firstDay ?? day) <= day && day <= ($0.lastDay ?? day) }
        })
    }

    func testAnItemOfSeveralDaysIsOneBarAboveTheItemsOfItsDays() throws {
        let lanes = lanes([item("short", on: 1), item("trip", on: 0, to: 2), item("late", on: 1, at: 600)])
        XCTAssertEqual(lanes.bars.map(\.item.id), ["trip", "short", "late"])
        XCTAssertEqual(lanes.bars.map(\.lane), [0, 1, 2])
        XCTAssertEqual(try XCTUnwrap(lanes.bars.first).columns, 0...2)
    }

    func testABarSaysWhereItGoesOnBeyondTheWeek() throws {
        let bar = try XCTUnwrap(lanes([item("trip", on: -2, to: 9)]).bars.first)
        XCTAssertEqual(bar.columns, 0...6)
        XCTAssertTrue(bar.continuesBefore && bar.continuesAfter)
    }

    func testATimedEventPastMidnightIsOneLineOnTheDayItStarts() {
        let lanes = lanes([item("party", on: 0, to: 1, at: 19 * 60)])
        XCTAssertEqual(lanes.bars.map(\.columns), [0...0])
        XCTAssertEqual(lanes.bars.map(\.continuesAfter), [false])
    }

    func testTheItemsOfADayKeepTheOrderOfTheSharedCalendar() {
        let items = [
            item("holiday", kind: .holiday), item("birthday", kind: .birthday), item("fair"),
            item("done", kind: .task, done: true), item("todo", kind: .task), item("late", at: 900),
            item("early", at: 600), item("call", at: 540, kind: .task)
        ]
        XCTAssertEqual(lanes(items).bars.map(\.item.id), items.map(\.id))
    }

    func testTheEarlierAndThenTheLongerBarIsOnTopAndEqualOnesKeepTheirOrder() {
        let items = [
            item("later", on: 1, to: 3), item("z", on: 0, to: 1), item("a", on: 0, to: 1), item("long", on: 0, to: 4)
        ]
        XCTAssertEqual(lanes(items).bars.map(\.item.id), ["long", "z", "a", "later"])
    }

    func testAFullDayGivesItsLastLineToTheCountOfTheRest() {
        let lanes = lanes([item("trip", to: 1), item("a", at: 60), item("b", at: 120), item("c", at: 180)])
        let fitted = lanes.fitted(lines: 3, columns: 7)
        XCTAssertEqual(fitted.shown.map(\.item.id), ["trip", "a"])
        XCTAssertEqual(fitted.hidden, [2, 0, 0, 0, 0, 0, 0])
        XCTAssertEqual(lanes.fitted(lines: 4, columns: 7).hidden, Array(repeating: 0, count: 7))
        XCTAssertEqual(lanes.fitted(lines: 0, columns: 7).shown, [])
    }
}
