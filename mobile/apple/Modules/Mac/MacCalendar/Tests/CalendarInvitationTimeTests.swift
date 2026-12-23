import XCTest

@testable import MacCalendar

/// When an invitation is, as its row says it.
final class CalendarInvitationTimeTests: XCTestCase {

    private let locale = Locale(identifier: "en_GB")

    func testAnAllDayInvitationIsToldByItsDays() {
        let words = {
            CalendarInvitationTime.words(firstDay: $0, lastDay: $1, allDayWords: "all day", locale: self.locale)
        }
        XCTAssertEqual(words("2026-12-28", "2026-12-30"), "Mon 28/12 – Wed 30/12 · all day")
        XCTAssertEqual(words("2026-12-28", "2026-12-28"), "Mon 28/12 · all day")
        XCTAssertNil(words(nil, nil))
    }

    func testATimedInvitationIsToldInItsOwnZone() {
        let words = { CalendarInvitationTime.words(from: $0, to: $1, zone: "Europe/Prague", locale: self.locale) }
        XCTAssertEqual(
            words("2026-12-23T13:00:00.000Z", "2026-12-23T14:00:00Z"),
            "Wed 23/12 · 14:00–15:00"
        )
        XCTAssertEqual(
            words("2026-12-31T18:00:00Z", "2027-01-01T00:30:00Z"),
            "Thu 31/12 · 19:00 – Fri 01/01 01:30"
        )
        XCTAssertNil(words(nil, nil))
    }
}
