import CoreKit
import Foundation
import XCTest

@testable import ItemMoves

final class BringTextTests: XCTestCase {

    func testEachKindAsksWithItsOwnWordsAndAPersonsCompaniesAreNamed() {
        let cases: [(BringKind, Int, String, String)] = [
            (
                .person, 0, "Show Ann to everybody in the project?",
                "They will see everything you keep about this contact: phones, e-mails, addresses, birthday and "
                    + "your notes."
            ),
            (
                .person, 2, "Show Ann to everybody in the project?",
                "They will see everything you keep about this contact: phones, e-mails, addresses, birthday and "
                    + "your notes. Its companies (2) are shown with it."
            ),
            (
                .company, 0, "Show Ann to everybody in the project?",
                "They will see everything you keep about this contact: phones, e-mails, addresses, birthday and "
                    + "your notes."
            ),
            (
                .healthRecord, 0, "Show the health record “Ann” to everybody in the project?",
                "They will see the whole record with its documents and notes, also what you change in it later."
            )
        ]

        for (kind, companies, title, message) in cases {
            let text = BringText(question(kind, companies: companies))

            XCTAssertEqual(text.title, title)
            XCTAssertEqual(text.message, message)
        }
    }

    func testEveryTextIsInBothLanguagesAndNamesNoSpace() throws {
        let keys = [
            "people.own", "people.bring.title %@", "people.bring.message", "people.bring.message.companies %lld",
            "record.bring.title %@", "record.bring.message", "people.bring.confirm", "people.bring.onlyMe",
            "common.cancel"
        ]

        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in keys {
                let value = bundle.localizedString(forKey: key, value: "MISSING", table: nil)
                XCTAssertNotEqual(value, "MISSING", "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("space"), "\(language) \(key)")
                XCTAssertFalse(value.lowercased().contains("prostor"), "\(language) \(key)")
            }
        }
    }

    private func question(_ kind: BringKind, companies: Int) -> BringQuestion {
        BringQuestion(name: "Ann", kind: kind, hasNotes: true, companies: companies, files: 0, phase: .asking)
    }
}
