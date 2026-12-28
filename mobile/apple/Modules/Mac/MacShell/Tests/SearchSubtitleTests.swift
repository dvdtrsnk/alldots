import CoreKit
@testable import MacShell
import XCTest

final class SearchSubtitleTests: XCTestCase {

    private let english = Locale(identifier: "en_US")

    func testPartsAreJoinedAndATimeStandsWithTheDateBeforeIt() throws {
        let expected: [([SearchSubtitlePart], String)] = [
            ([part(.date, "2026-12-23"), part(.time, "14:00"), part(.place, "Prague")], "Today 14:00 \u{B7} Prague"),
            ([part(.date, "2026-12-24"), part(.timeRange, "14:00-15:30")], "Tomorrow 14:00\u{2013}15:30"),
            ([part(.time, "14:00"), part(.project, "Alldots")], "14:00 \u{B7} Alldots"),
            ([part(.recurrence, "weekly"), part(.status, "done")], "Every week \u{B7} Done"),
            ([part(.relationship, "client"), part(.phone, "123")], "Client \u{B7} 123"),
            ([part(.status, "madeUp"), part(.date, "?"), part(.sender, "Eva")], "Eva")
        ]
        let subtitle = try SearchSubtitle(date: dates(), locale: english)
        for (parts, text) in expected { XCTAssertEqual(subtitle.text(for: parts), text) }
    }

    func testAMovedAndAMissedThingSaysWhereItWas() throws {
        let subtitle = try SearchSubtitle(date: dates(), locale: english)
        XCTAssertTrue(subtitle.text(for: [part(.movedFrom, "2026-12-22")]).contains("Yesterday"))
        XCTAssertTrue(subtitle.text(for: [part(.missedInEvent, "Standup")]).contains("Standup"))
    }

    func testTheDaysAreGregorianWhateverCalendarThePersonReadsIn() throws {
        for identifier in [Calendar.Identifier.gregorian, .buddhist, .japanese] {
            let dates = try dates(Calendar(identifier: identifier))
            XCTAssertEqual(dates.text(iso: "2026-12-22"), "Yesterday", "\(identifier)")
            XCTAssertEqual(dates.text(iso: "2026-12-23"), "Today", "\(identifier)")
            XCTAssertEqual(dates.text(iso: "2026-12-26")?.contains("Sat"), true, "\(identifier)")
        }
    }

    func testTheNameOfASharedProjectEndsTheSubtitleUnlessAPartSaysIt() throws {
        let subtitle = try SearchSubtitle(date: dates(), locale: english)
        XCTAssertEqual(subtitle.text(for: [part(.status, "done")], in: "Cottage"), "Done \u{B7} Cottage")
        XCTAssertEqual(subtitle.text(for: [], in: "Cottage"), "Cottage")
        XCTAssertEqual(subtitle.text(for: [part(.project, "Cottage")], in: "Cottage"), "Cottage")
    }

    // MARK: - Values
    private func part(_ kind: SearchSubtitleKind, _ value: String) -> SearchSubtitlePart {
        SearchSubtitlePart(kind: kind, value: value, itemId: nil)
    }

    private func dates(_ calendar: Calendar = Calendar(identifier: .gregorian)) throws -> DisplayDate {
        let noon = try XCTUnwrap(IsoDay.date(from: "2026-12-23")).addingTimeInterval(12 * 3600)
        return DisplayDate(now: noon, calendar: calendar, locale: english)
    }
}
