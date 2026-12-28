import CoreKit
import Foundation
@testable import MacCollections
import XCTest

final class FieldFormatTests: XCTestCase {

    // MARK: - Setup
    private func format() throws -> FieldFormat {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Prague"))
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: 23)))
        return FieldFormat(calendar: calendar, locale: Locale(identifier: "en_US"), now: now)
    }

    // MARK: - Dates
    func testADayNearTodayHasANameAndAnyOtherItsDate() throws {
        let format = try format()
        let near = ["2026-12-22", "2026-12-23", "2026-12-24"].map(format.day)
        XCTAssertEqual(Set(near).count, 3)
        XCTAssertTrue(near.allSatisfy { !$0.contains(where: \.isNumber) })
        XCTAssertEqual(format.day("2026-12-01"), "Tue, 12/1")
        XCTAssertEqual(format.day("2025-12-01"), "12/1/2025")
        XCTAssertEqual(format.day("someday"), "someday")
        XCTAssertTrue(format.isToday("2026-12-23T08:00:00Z"))
        XCTAssertFalse(format.isToday("2026-12-24"))
    }

    func testADayIsStoredInTheGregorianCalendarByDefault() throws {
        let now = try XCTUnwrap(IsoDay.date(from: "2026-12-23"))
        XCTAssertEqual(FieldFormat().iso(from: now), "2026-12-23")
        XCTAssertEqual(FieldDraft.day("24. 12. 2026", locale: Locale(identifier: "cs_CZ")), "2026-12-24")
    }

    func testADayReadFromItsISOTextIsWrittenBackTheSame() throws {
        let format = try format()
        XCTAssertEqual(try format.iso(from: XCTUnwrap(format.date(fromISO: "2026-03-09"))), "2026-03-09")
        XCTAssertNil(format.date(fromISO: "2026-03"))
        XCTAssertEqual(format.month("2026-03"), "March 2026")
    }

    // MARK: - Content
    func testAValueBecomesAShortText() throws {
        let format = try format()
        XCTAssertNil(format.text(for: .empty))
        XCTAssertNil(format.text(for: .flag(false)))
        XCTAssertEqual(format.text(for: .number(1_234.5)), "1,234.5")
        XCTAssertEqual(format.text(for: .link("https://www.alldots.app/")), "alldots.app")
        XCTAssertEqual(format.text(for: .clock("later")), "later")
        XCTAssertEqual(
            format.text(for: .blob(blobId: "b", filename: nil, mimeType: "image/png", byteSize: 1)),
            "image/png"
        )
        XCTAssertEqual(format.subtitle([.text("a"), .empty, .number(2)]), "a · 2")
        XCTAssertEqual(format.draft(for: 1_234.25), "1234.25")
    }
}
