import CoreKit
import XCTest

@testable import CollectionsFeature

final class FieldRowViewTests: XCTestCase {

    // MARK: - Properties
    private let format = FieldFormat(locale: Locale(identifier: "en_US"))

    private func field(_ kind: FieldKind, _ content: FieldContent) -> FieldView {
        FieldView(
            propertyKey: "pages", name: "Pages", kind: kind, content: content, options: [], editable: true, origin: nil
        )
    }

    private func edit(_ draft: String, _ kind: FieldKind, _ content: FieldContent) -> ItemAction.Edit? {
        FieldRowView.edit(saving: draft, into: field(kind, content), format: format)
    }

    // MARK: - Text
    func testATextDraftIsSavedOnlyWhenItDiffersFromTheStoredValue() {
        XCTAssertNil(edit("Novák", .text, .text("Novák")))
        XCTAssertNil(edit("", .text, .empty))
        XCTAssertNil(edit("https://a.cz", .url, .link("https://a.cz")))
        XCTAssertEqual(edit("Nová", .text, .text("Novák")), .setText(propertyKey: "pages", text: "Nová"))
        XCTAssertEqual(edit("notes", .longText, .empty), .setText(propertyKey: "pages", text: "notes"))
        XCTAssertEqual(edit("", .text, .text("Novák")), .setText(propertyKey: "pages", text: ""))
    }

    func testADraftNamesTheTextItWasTypedOverOnceTheValueIsAnother() {
        let edit = { (original: String, kind: FieldKind, content: FieldContent) in
            FieldRowView.edit(saving: "7", over: original, into: self.field(kind, content), format: self.format)
        }
        XCTAssertEqual(edit("Old", .text, .text("Old")), .setText(propertyKey: "pages", text: "7"))
        XCTAssertEqual(edit("Old", .text, .text("Eva's")), .setText(propertyKey: "pages", text: "7", shown: "Old"))
        XCTAssertEqual(edit("3", .number, .number(5)), .setNumber(propertyKey: "pages", number: 7, shown: "3"))
    }

    // MARK: - Numbers
    func testANumberDraftIsParsedWithEitherDecimalSeparator() {
        XCTAssertEqual(edit("1,5", .number, .empty), .setNumber(propertyKey: "pages", number: 1.5))
        XCTAssertEqual(edit(" 12.25 ", .number, .number(3)), .setNumber(propertyKey: "pages", number: 12.25))
    }

    func testAnEmptyNumberDraftClearsTheValueButAnUnchangedOneDoesNot() {
        XCTAssertEqual(edit("", .number, .number(3)), .setNumber(propertyKey: "pages", number: nil))
        XCTAssertEqual(edit("  ", .number, .number(3)), .setNumber(propertyKey: "pages", number: nil))
        XCTAssertNil(edit("", .number, .empty))
    }

    func testADraftThatIsNotAFiniteNumberSendsNothing() {
        for draft in ["1 500", "1\u{00A0}500", "12abc", "1.234,5", "nan", "inf", "1e999"] {
            XCTAssertNil(edit(draft, .number, .number(3)), draft)
        }
    }

    func testAnUntouchedNumberIsNotRewrittenWithItsRoundedText() {
        XCTAssertNil(edit(format.draft(for: 12.34567), .number, .number(12.34567)))
        XCTAssertNil(edit(format.draft(for: 0.0004), .number, .number(0.0004)))
    }
}
