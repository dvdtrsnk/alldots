import CoreKit
@testable import MacSemp
import XCTest

final class SempTimeTests: XCTestCase {

    // MARK: - Fixtures
    private let locale = Locale(identifier: "en_GB")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        calendar.locale = locale
        return calendar
    }
    private func instant(_ iso: String) throws -> Date { try XCTUnwrap(SempTime.date(iso)) }

    // MARK: - List
    func testAListNamesTheTimeThenTheWeekdayThenTheDate() throws {
        let now = try instant("2026-12-22T10:00:00Z")
        let cases = [
            ("2026-12-22T08:05:00.123456Z", "08:05"), ("2026-12-21T23:05:00Z", "23:05"),
            ("2026-12-20T09:00:00Z", "Sun"), ("2026-12-05T09:00:00Z", "05/12")
        ]
        for (iso, label) in cases {
            XCTAssertEqual(SempTime.listLabel(iso, now: now, calendar: calendar, locale: locale), label, iso)
        }
        XCTAssertNil(SempTime.listLabel("never", now: now))
    }

    // MARK: - Days
    func testADayStartsAtItsFirstMessage() throws {
        let entries = [
            entry("a", "2026-12-18T09:00:00Z"), entry("b", "2026-12-18T10:00:00Z"), entry("c", "2026-12-22T09:00:00Z"),
            entry("sending", nil)
        ]
        let starts = SempDays.starts(of: entries, now: try instant("2026-12-22T10:00:00Z"), calendar: calendar)
        XCTAssertEqual(Set(starts.keys), ["a", "c"])
    }

    func testAConversationOfTodayAloneNamesNoDay() throws {
        let entries = [entry("a", "2026-12-22T09:00:00Z")]
        let now = try instant("2026-12-22T10:00:00Z")
        XCTAssertTrue(SempDays.starts(of: entries, now: now, calendar: calendar).isEmpty)
        let later = try instant("2026-12-23T10:00:00Z")
        XCTAssertEqual(SempDays.starts(of: entries, now: later, calendar: calendar).count, 1)
    }

    func testTheTitleOfADayHasTheYearOnlyWhenItIsAnother() throws {
        let now = try instant("2026-12-22T10:00:00Z")
        func title(_ iso: String) throws -> String {
            SempDays.title(of: try instant(iso), now: now, calendar: calendar, locale: locale)
        }
        XCTAssertEqual(try title("2026-12-18T00:00:00Z"), "Friday 18 December")
        XCTAssertEqual(try title("2025-12-18T00:00:00Z"), "Thursday, 18 December 2025")
    }

    // MARK: - Groups
    func testChatsAreGroupedByHowLongAgoTheyMoved() throws {
        let times = ["2026-12-22T09:00:00Z", "2026-12-21T09:00:00Z", "2026-12-15T09:00:00Z", "2026-12-14T09:00:00Z", "?"]
        let rows = times.map { SempChatRow(id: $0, type: .chat, title: nil, lastActivityAt: $0) }
        let groups = SempChatGroups.group(rows, now: try instant("2026-12-22T10:00:00Z"), calendar: calendar)
        XCTAssertEqual(groups.map(\.title), [
            .today, .yesterday, .previousWeek, .month(try instant("2026-12-01T00:00:00Z")), .month(.distantPast)
        ])
    }

    private func entry(_ id: String, _ createdAt: String?) -> SempEntry {
        SempEntry(id: id, role: .user, text: id, createdAt: createdAt)
    }
}
