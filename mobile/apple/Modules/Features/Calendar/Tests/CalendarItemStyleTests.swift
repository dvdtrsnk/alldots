import CoreKit
import XCTest

@testable import CalendarFeature

@MainActor
final class CalendarItemStyleTests: XCTestCase {

    // MARK: - Carried
    func testACarriedItemKeepsWhatItIsAndTakesTheDayAlone() {
        let item = CalendarItem(
            id: "t1", key: "series-1", kind: .task, title: "Invoice", color: "#FF9500", date: "2026-10-16",
            endDate: "2026-10-17", allDay: true, startMinutes: 840, endMinutes: 930, hasEnd: true, skipped: true,
            column: 2, columns: 3, depth: 1
        )

        let carried = item.alone(on: "2026-10-20")

        XCTAssertEqual(carried.key, "series-1")
        XCTAssertTrue(carried.skipped)
        XCTAssertTrue(carried.isClosed)
        XCTAssertEqual(carried.id, "t1")
        XCTAssertEqual(carried.title, "Invoice")
        XCTAssertEqual(carried.startMinutes, 840)
        XCTAssertEqual(carried.endMinutes, 930)
        XCTAssertEqual(carried.date, "2026-10-20")
        XCTAssertNil(carried.endDate)
        XCTAssertFalse(carried.allDay)
        XCTAssertEqual(carried.column, 0)
        XCTAssertEqual(carried.columns, 1)
        XCTAssertEqual(carried.depth, 0)
    }
}
