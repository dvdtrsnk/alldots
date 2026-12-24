import CoreKit
@testable import MacCalendar
import XCTest

@MainActor
final class CalendarDaysTests: XCTestCase {

    // MARK: - Properties
    private let monday = CalDay(year: 2026, month: 12, day: 21)

    // MARK: - Days
    func testADayOutOfTheWindowStaysUntilItIsReadAgain() {
        let days = CalendarDays()
        XCTAssertEqual(changes(days.take(own: week(from: 0, "a"))), [true, false], "Read for the first time")
        XCTAssertEqual(changes(days.take(own: week(from: 0, "a"))), [false, false], "The same again")
        XCTAssertEqual(changes(days.take(own: week(from: 7, "a"))), [true, false], "Another window")
        XCTAssertEqual(title(of: monday, in: days), "a")
        XCTAssertEqual(changes(days.take(own: week(from: 0, "b"))), [true, true], "A change of the calendar")
        XCTAssertEqual(title(of: monday, in: days), "b")
        XCTAssertFalse(days.isLoaded(monday + 14))
    }

    func testWhatIsReadAheadDoesNotReplaceTheDaysOfThePage() {
        let days = CalendarDays()
        _ = days.take(own: week(from: 0, "own"))
        XCTAssertFalse(days.take(ahead: week(from: 0, "ahead")))
        XCTAssertTrue(days.take(ahead: week(from: 4, "ahead")))
        XCTAssertEqual(title(of: monday + 6, in: days), "own")
        XCTAssertEqual(title(of: monday + 7, in: days), "ahead")
    }

    // MARK: - Reading ahead
    func testMonthsAreReadOneAfterAnother() async {
        let reading = Reading()
        reading.scout.read([month(1), month(2)])
        await reading.answer(month(1))
        XCTAssertEqual(reading.made, ["2027-01-01"], "One model reads them all")
        XCTAssertEqual(reading.shown, ["2027-02-01"])
        // The window of the month before does not count as an answer.
        await reading.answer(month(1), isExpected: false)
        await reading.answer(month(2))
        XCTAssertEqual(reading.found, [month(1), month(2)].map(\.loadedWindow.lowerBound.key))
    }

    func testAFailureEndsTheReadingAndTheNextOneBeginsAnew() async {
        let reading = Reading()
        reading.scout.read([month(1), month(2)])
        await reading.fail()
        XCTAssertEqual(reading.shown, [], "The months that waited are given up")
        reading.scout.read([month(1)])
        await reading.answer(month(1))
        XCTAssertEqual(reading.made, ["2027-01-01", "2027-01-01"])
        XCTAssertEqual(reading.found.count, 1)
    }

    // MARK: - Helpers
    private func week(from offset: Int, _ title: String) -> [CalendarDayState] {
        (offset..<offset + 7).map { number in
            let key = (monday + number).key
            return CalendarDayState(date: key, items: [CalendarItem(
                id: title, kind: .event, title: title, color: "", date: key, allDay: true
            )])
        }
    }

    private func title(of day: CalDay, in days: CalendarDays) -> String? { days[day]?.items.first?.title }

    private func changes(_ answer: (isChanged: Bool, isEdited: Bool)) -> [Bool] {
        [answer.isChanged, answer.isEdited]
    }

    private func month(_ month: Int) -> CalDay { CalDay(year: 2027, month: month, day: 1) }
}

// MARK: - Reading
/// A scout with scripted models and what came of it.
@MainActor
private final class Reading {

    // MARK: - Properties
    private(set) var made: [String] = []
    private(set) var found: [String] = []
    private(set) lazy var scout = CalendarScout(
        make: { [unowned self] day in
            made.append(day)
            model = ScriptedCalendarScreenModel(state: Reading.state(.loading))
            return model
        },
        found: { [unowned self] days in found.append(days.first?.date ?? "") }
    )
    private var model = ScriptedCalendarScreenModel(state: Reading.state(.loading))

    /// The months the model was asked to show after the one it was made for.
    var shown: [String] {
        model.actions.compactMap {
            guard case .navigation(.show(_, let day)) = $0 else { return nil }
            return day
        }
    }

    // MARK: - Methods
    func answer(_ month: CalDay, isExpected: Bool = true) async {
        let count = found.count
        await settle { self.model.observations > 0 }
        let window = month.loadedWindow
        model.publish(Self.state(
            .content,
            days: (window.lowerBound.number...window.upperBound.number).map { CalendarDayState(date: CalDay($0).key) }
        ))
        if isExpected {
            await settle { self.found.count > count }
        } else {
            await settle { false }
        }
        XCTAssertEqual(found.count, isExpected ? count + 1 : count)
    }

    func fail() async {
        await settle { self.model.observations > 0 }
        model.publish(Self.state(.failure(nil)))
        await settle { !self.model.actions.isEmpty }
    }

    private static func state(_ phase: CalendarPhase, days: [CalendarDayState] = []) -> CalendarState {
        CalendarState(phase: phase, selectedDay: "2026-12-21", today: "2026-12-21", days: days)
    }

    /// Lets the tasks run until `isDone`, for a bounded number of turns.
    private func settle(until isDone: () -> Bool) async {
        for _ in 0..<200 where !isDone() { await Task.yield() }
    }
}
