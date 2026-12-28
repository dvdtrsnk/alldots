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

    // MARK: - Edits
    func testADraftIsSentAsItWasTypedUnlessItIsTheStoredValue() {
        let edit = { (draft: String, content: FieldContent) in
            FieldDraft.edit(
                saving: draft,
                propertyKey: "k",
                content: content,
                format: FieldFormat(calendar: self.calendar, locale: self.czech, now: self.now)
            )
        }
        XCTAssertNil(edit("same", .text("same")))
        XCTAssertNil(edit("", .empty))
        XCTAssertNil(edit("3,5", .number(3.5)))
        XCTAssertEqual(edit("4,5", .number(3.5)), .setText(propertyKey: "k", text: "4,5"))
        XCTAssertEqual(edit("", .clock("09:00")), .setText(propertyKey: "k", text: ""))
    }

    func testADraftNamesTheTextItWasTypedOverOnceTheValueIsAnother() {
        let edit = { (original: String, content: FieldContent) in
            FieldDraft.edit(
                saving: "Mine",
                over: original,
                propertyKey: "k",
                content: content,
                format: FieldFormat(calendar: self.calendar, locale: self.czech, now: self.now)
            )
        }
        XCTAssertEqual(edit("Old", .text("Old")), .setText(propertyKey: "k", text: "Mine"))
        XCTAssertEqual(edit("Old", .text("Eva's")), .setText(propertyKey: "k", text: "Mine", shown: "Old"))
        XCTAssertEqual(edit("", .text("Eva's")), .setText(propertyKey: "k", text: "Mine", shown: ""))
    }

    func testAPickedDayNamesTheOneItReplacesOnceTheValueIsAnother() {
        let edit = { FieldDraft.edit(picking: $0, over: $1, propertyKey: "k", content: $2) }
        let day = "2026-12-24"
        XCTAssertEqual(edit(day, "2026-12-01", .day("2026-12-01")), .setText(propertyKey: "k", text: day))
        XCTAssertEqual(edit(day, nil, .empty), .setText(propertyKey: "k", text: day))
        XCTAssertEqual(
            edit(day, "2026-12-01", .day("2026-12-05")),
            .setText(propertyKey: "k", text: day, shown: "2026-12-01")
        )
        XCTAssertEqual(edit(nil, nil, .day("2026-12-05")), .setText(propertyKey: "k", text: "", shown: ""))
    }
}
