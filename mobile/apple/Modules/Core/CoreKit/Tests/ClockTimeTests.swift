import XCTest

@testable import CoreKit

final class ClockTimeTests: XCTestCase {

    func testATimeOfDayIsReadOnTheGivenDayAndWrittenBack() throws {
        let day = try XCTUnwrap(IsoDay.date(from: "2026-11-16"))
        let date = try XCTUnwrap(ClockTime.date(from: "09:05", on: day))
        XCTAssertEqual(ClockTime.string(from: date), "09:05")
        XCTAssertEqual(IsoDay.string(from: date), "2026-11-16")
        XCTAssertEqual(ClockTime.string(from: try XCTUnwrap(ClockTime.date(from: "23:59", on: day))), "23:59")
    }

    func testADayIsGregorianWhateverCalendarTheRegionUses() throws {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = .current
        let instant = Date(timeIntervalSince1970: 1_796_904_000)
        let parts = gregorian.dateComponents([.year, .month, .day], from: instant)
        let expected = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)

        XCTAssertTrue(expected.hasPrefix("2026-12-"))
        XCTAssertEqual(IsoDay.string(from: instant), expected)
        let start = try XCTUnwrap(IsoDay.date(from: "2026-12-10"))
        let startParts = gregorian.dateComponents([.year, .month, .day, .hour, .minute], from: start)
        XCTAssertEqual([startParts.year, startParts.month, startParts.day], [2026, 12, 10])
        XCTAssertEqual([startParts.hour, startParts.minute], [0, 0])
    }

    func testTextThatIsNoTimeOfDayIsNone() {
        for text in ["", "9", "24:00", "12:60", "ab:cd", "1:2:3"] {
            XCTAssertNil(ClockTime.date(from: text), text)
        }
    }
}
