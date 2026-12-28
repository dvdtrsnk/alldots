import CoreKit
import XCTest

@testable import MacTasks

/// How the people of a shared project are named, in both languages.
final class MemberWordsTests: XCTestCase {

    // MARK: - Properties
    private let ann = MemberView(userId: "1", name: "Ann", former: false)
    private let bo = MemberView(userId: "2", name: "Bo", former: true)

    // MARK: - People
    func testAPersonWhoLeftIsSaidToHaveAndSeveralAreListed() {
        XCTAssertEqual(MemberWords.label(ann), "Ann")
        XCTAssertNotEqual(MemberWords.label(bo), "Bo")
        XCTAssertTrue(MemberWords.label(bo).hasPrefix("Bo ("))
        XCTAssertEqual(MemberWords.line([ann, bo]), "Ann, \(MemberWords.label(bo))")
        XCTAssertFalse(MemberWords.line([]).isEmpty)
    }

    func testWhoMadeAndChangedAnItemIsSaidOnlyWhereKnown() {
        let attribution = Attribution(createdBy: ann, lastChangedBy: nil)
        XCTAssertTrue(MemberWords.createdBy(attribution)?.contains("Ann") == true)
        XCTAssertNil(MemberWords.lastChangedBy(attribution))
        XCTAssertNil(MemberWords.createdBy(nil))
    }

    func testEveryWordOfThePeopleIsInEnglishAndCzech() throws {
        let keys = [
            "member.former", "member.assignees.none", "member.assignees.title", "attribution.createdBy",
            "attribution.lastChangedBy", "tasks.editor.assignees.me"
        ]
        for language in ["en", "cs"] {
            let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            for key in keys {
                XCTAssertNotEqual(bundle.localizedString(forKey: key, value: "?", table: nil), "?", "\(language) \(key)")
            }
        }
    }
}
