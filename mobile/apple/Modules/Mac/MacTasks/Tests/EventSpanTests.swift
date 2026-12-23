import CoreKit
import XCTest

@testable import MacTasks

/// Which day a typed end of an event means.
final class EventSpanTests: XCTestCase {

    private func event(_ start: String?, _ end: String?, until last: String? = nil) -> ItemDetailsState {
        ItemDetailsState(
            phase: .content, kind: .event, title: "A", date: "2026-12-22", endDate: last, timeFrom: start, timeTo: end
        )
    }

    func testTheLengthCountsTheDaysBetween() {
        XCTAssertEqual(EventSpan.minutes(event("14:00", "15:30")), 90)
        XCTAssertEqual(EventSpan.minutes(event("19:00", "01:30", until: "2026-12-23")), 390)
        XCTAssertNil(EventSpan.minutes(event(nil, nil)))
        XCTAssertEqual(EventSpan.lastDay(event("19:00", "01:30", until: "2026-12-23")), "2026-12-23")
        XCTAssertNil(EventSpan.lastDay(event("19:00", "20:00", until: "2026-12-22")))
    }

    func testATypedEndIsTheFirstSuchTimeAfterTheStart() {
        let evening = event("19:00", "20:00")
        XCTAssertEqual(EventSpan.end(at: "21:00", of: evening), .setEnd(date: "2026-12-22", time: "21:00"))
        XCTAssertEqual(EventSpan.end(at: "01:30", of: evening), .setEnd(date: "2026-12-23", time: "01:30"))
        XCTAssertEqual(
            EventSpan.end(at: "23:00", of: event("19:00", "01:30", until: "2026-12-23")),
            .setEnd(date: "2026-12-22", time: "23:00")
        )
        XCTAssertNil(EventSpan.end(at: "19:00", of: evening))
    }

    func testAnEventOfADayOrLongerKeepsItsLastDay() {
        XCTAssertEqual(
            EventSpan.end(at: "09:00", of: event("10:00", "12:00", until: "2026-12-24")),
            .setEnd(date: "2026-12-24", time: "09:00")
        )
    }

    func testANewLastDayKeepsTheTimeOfTheEnd() {
        let night = event("19:00", "01:30", until: "2026-12-23")
        XCTAssertEqual(EventSpan.end(on: nil, of: night), .setEnd(date: "2026-12-22", time: nil))
        XCTAssertEqual(EventSpan.end(on: "2026-12-24", of: night), .setEnd(date: "2026-12-24", time: nil))
        XCTAssertNil(EventSpan.end(on: nil, of: ItemDetailsState(phase: .content, kind: .event)))
    }
}
