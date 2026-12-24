import CoreKit
import XCTest

@testable import MacTasks

/// The day an event ends.
final class EventSpanTests: XCTestCase {

    private func event(_ start: String?, _ end: String?, until last: String? = nil) -> ItemDetailsState {
        ItemDetailsState(
            phase: .content, kind: .event, title: "A", date: "2026-12-22", endDate: last, timeFrom: start, timeTo: end
        )
    }

    func testTheLastDayIsOneAfterTheStart() {
        XCTAssertEqual(EventSpan.lastDay(event("19:00", "01:30", until: "2026-12-23")), "2026-12-23")
        XCTAssertNil(EventSpan.lastDay(event("19:00", "20:00", until: "2026-12-22")))
    }

    func testANewLastDayKeepsTheTimeOfTheEnd() {
        let night = event("19:00", "01:30", until: "2026-12-23")
        XCTAssertEqual(EventSpan.end(on: nil, of: night), .setEnd(date: "2026-12-22", time: nil))
        XCTAssertEqual(EventSpan.end(on: "2026-12-24", of: night), .setEnd(date: "2026-12-24", time: nil))
        XCTAssertNil(EventSpan.end(on: nil, of: ItemDetailsState(phase: .content, kind: .event)))
    }
}
