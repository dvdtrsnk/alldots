import CoreKit
import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarAgendaEntryMarkTests: XCTestCase {

    private func task(done: Bool = false, missed: Bool = false) -> CalendarAgendaEntry {
        CalendarAgendaEntry(id: "t1", kind: .task, title: "Stretch", allDay: true, done: done, missed: missed)
    }

    func testAMissedTaskHasADashedRingAndSaysItWasNotDoneInTheCalendarsWords() {
        let inCalendar = CalendarItem(
            id: "t1", kind: .task, title: "Stretch", color: "#FF9500", date: "2026-12-05", allDay: true, missed: true
        )
        XCTAssertEqual(task(missed: true).symbolName, "circle.dashed")
        XCTAssertNotNil(task(missed: true).missedDescription)
        XCTAssertEqual(task(missed: true).missedDescription, inCalendar.missedDescription)
    }

    func testAnOpenOrDoneTaskAndAnEventSayNothingAboutMissing() {
        XCTAssertEqual(task().symbolName, "circle")
        XCTAssertEqual(task(done: true).symbolName, "smallcircle.filled.circle")
        XCTAssertNil(task().missedDescription)
        XCTAssertNil(task(done: true).missedDescription)
        let event = CalendarAgendaEntry(id: "e1", kind: .event, title: "Meeting", missed: true)
        XCTAssertEqual(event.symbolName, "calendar")
        XCTAssertNil(event.missedDescription)
    }
}
