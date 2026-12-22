import XCTest

@testable import MacCalendar

/// When an invitation is, as its row says it.
final class CalendarInvitationTimeTests: XCTestCase {

    private func words(_ start: String?, _ end: String?, zone: String?, allDay: Bool = false) -> String? {
        CalendarInvitationTime.words(
            from: start, to: end, zone: zone, allDay: allDay, allDayWords: "all day",
            locale: Locale(identifier: "en_GB")
        )
    }

    func testAnAllDayInvitationKeepsItsDaysInEveryZone() {
        for zone in ["America/Los_Angeles", "UTC", "Europe/Prague", "Pacific/Auckland", nil] {
            XCTAssertEqual(
                words("2026-12-28T00:00:00.000Z", "2026-12-30T00:00:00.000Z", zone: zone, allDay: true),
                "Mon 28/12 – Wed 30/12 · all day"
            )
            XCTAssertEqual(words("2026-12-28T00:00:00.000Z", nil, zone: zone, allDay: true), "Mon 28/12 · all day")
        }
    }

    func testATimedInvitationIsToldInItsOwnZone() {
        XCTAssertEqual(
            words("2026-12-23T13:00:00.000Z", "2026-12-23T14:00:00Z", zone: "Europe/Prague"),
            "Wed 23/12 · 14:00–15:00"
        )
        XCTAssertEqual(
            words("2026-12-31T18:00:00Z", "2027-01-01T00:30:00Z", zone: "Europe/Prague"),
            "Thu 31/12 · 19:00 – Fri 01/01 01:30"
        )
        XCTAssertNil(words(nil, nil, zone: nil))
    }
}
