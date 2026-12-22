import CoreKit
@testable import MacCollections
import XCTest

final class FieldDraftTests: XCTestCase {

    // MARK: - Properties
    private let czech = Locale(identifier: "cs_CZ")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Prague") ?? .gmt
        return calendar
    }

    /// Noon of 22 December 2026 in Prague.
    private let now = Date(timeIntervalSince1970: 1_797_937_200)

    // MARK: - Days
    func testATypedDayIsReadInTheOrderOfTheLocale() {
        let cases: [(String, Locale, String?)] = [
            ("24.12.2026", czech, "2026-12-24"),
            ("24. 12. 26", czech, "2026-12-24"),
            ("2027-02-03", czech, "2027-02-03"),
            ("12/24/2026", Locale(identifier: "en_US"), "2026-12-24"),
            ("31. 2. 2027", czech, nil),
            ("zítra", czech, nil),
            ("24", czech, nil)
        ]
        for (text, locale, expected) in cases {
            XCTAssertEqual(FieldDraft.day(text, calendar: calendar, locale: locale, now: now), expected, text)
        }
    }

    func testADayWithoutAYearIsTheNearestOne() {
        let day = { FieldDraft.day($0, calendar: self.calendar, locale: self.czech, now: self.now) }
        XCTAssertEqual(day("24. 1."), "2027-01-24")
        XCTAssertEqual(day("1.12."), "2026-12-01")
        XCTAssertEqual(day("29. 2."), nil)
    }

    // MARK: - Times and numbers
    func testATypedTimeIsReadInEveryUsualForm() {
        let cases: [(String, String?)] = [
            ("9", "09:00"), ("930", "09:30"), ("1415", "14:15"), ("9:30", "09:30"), ("9.30", "09:30"),
            ("9:30 PM", "21:30"), ("12 am", "00:00"), ("25:00", nil), ("9:75", nil), ("ráno", nil)
        ]
        for (text, expected) in cases { XCTAssertEqual(FieldDraft.time(text), expected, text) }
    }

    func testANumberTakesACommaAndSpaces() {
        XCTAssertEqual(FieldDraft.number("1 234,5"), 1234.5)
        XCTAssertEqual(FieldDraft.number("2.5"), 2.5)
        XCTAssertNil(FieldDraft.number("pět"))
        XCTAssertNil(FieldDraft.number("inf"))
    }

    // MARK: - Edits
    func testADraftSavesWhatChangedAndNothingThatMeansNoValue() {
        let edit = { (draft: String, kind: FieldKind, content: FieldContent) in
            FieldDraft.edit(
                saving: draft,
                propertyKey: "k",
                kind: kind,
                content: content,
                format: FieldFormat(calendar: self.calendar, locale: self.czech, now: self.now)
            )
        }
        XCTAssertNil(edit("same", .text, .text("same")))
        XCTAssertEqual(edit("new", .text, .text("old")), .setText(propertyKey: "k", text: "new"))
        XCTAssertEqual(edit("", .number, .number(2)), .setNumber(propertyKey: "k", number: nil))
        XCTAssertEqual(edit("3,5", .number, .empty), .setNumber(propertyKey: "k", number: 3.5))
        XCTAssertNil(edit("many", .number, .number(2)))
        XCTAssertEqual(edit("", .time, .clock("09:00")), .setText(propertyKey: "k", text: ""))
        XCTAssertEqual(edit("alma.cz", .url, .empty), .setText(propertyKey: "k", text: "https://alma.cz"))
        XCTAssertEqual(edit("http://alma.cz", .url, .empty), .setText(propertyKey: "k", text: "http://alma.cz"))
    }
}
