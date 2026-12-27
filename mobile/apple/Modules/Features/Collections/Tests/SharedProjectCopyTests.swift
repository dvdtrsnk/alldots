import CoreKit
import Foundation
import XCTest

@testable import CollectionsFeature

final class SharedProjectCopyTests: XCTestCase {

    func testEachTextOfASharedRecordAndAReturnedPageIsInBothLanguagesAndNamesNoSpace() throws {
        let keys = [
            "project.linkedMail", "record.sharedBy %@", "record.takeOut", "record.takeOut.title %@",
            "record.takeOut.message", "people.returned", "people.returned.note", "common.cancel"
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

    @MainActor
    func testTheLineAndTheQuestionNameTheOwnerAndTheProject() {
        let record = SharedRecord(userId: "u2", displayName: "Jana", mine: false, canRemove: false)

        XCTAssertTrue(SharedRecordLine.text(record).contains("Jana"))
        XCTAssertTrue(RecordTakeOutText.title(RecordTakeOut(projectName: "Chata", others: false)).contains("Chata"))
    }

    func testTheSecondLineOfAHealthRecordNamesItsOwnerForEverybodyElse() {
        let cases: [(name: String, mine: Bool, expected: String)] = [
            ("somebody else's", false, "Jana"),
            ("one's own", true, "")
        ]
        for row in cases {
            let appearance = CollectionAppearance(
                databaseKey: "healthRecords",
                color: nil,
                sharedRecords: [
                    "r1": SharedRecord(userId: "u2", displayName: "Jana", mine: row.mine, canRemove: false)
                ]
            )
            let item = CollectionRow(
                id: "r1", title: "Blood test", group: nil, date: nil, subtitle: [], fileType: nil
            )
            XCTAssertEqual(appearance.subtitle(of: item), row.expected, row.name)
        }
    }

    @MainActor
    func testASharedRecordOpensTheSystemPreviewAndTheSheetOnlyWhenTheFileCannotBeRead() {
        let cases: [(name: String, shared: Bool, status: PreviewStatus, sheet: Bool)] = [
            ("own, ready", false, .ready, true),
            ("shared, ready", true, .ready, false),
            ("shared, failed", true, .error, true)
        ]
        for row in cases {
            var state = ItemState()
            state.sharedRecord = row.shared
                ? SharedRecord(userId: "u2", displayName: "Jana", mine: false, canRemove: false)
                : nil
            state.preview = PreviewView(
                blobId: "b", filename: "a.pdf", mimeType: "application/pdf", status: row.status, base64: nil,
                failure: nil
            )
            XCTAssertEqual(ItemScreen.showsPreviewSheet(state), row.sheet, row.name)
        }
    }
}
