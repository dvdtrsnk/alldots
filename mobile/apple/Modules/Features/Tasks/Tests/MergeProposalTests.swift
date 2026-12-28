import CoreKit
import XCTest

@testable import TasksFeature

/// The words of the offer to merge a personal event into a space event. Which proposals there are and why one is
/// refused is the shared layer's.
final class MergeProposalTests: XCTestCase {

    func testEveryRefusalHasItsOwnMessage() {
        let messages = EventMergeRefusal.allCases.map(\.message)
        XCTAssertFalse(messages.contains(""))
        XCTAssertEqual(Set(messages).count, messages.count)
    }

    func testTheOfferHasItsWordsInEnglishAndCzech() throws {
        let keys = ["details.merge.looksLike", "details.merge.accept", "details.merge.dismiss",
                    "details.merge.confirm.title", "details.merge.confirm.message", "details.merge.refusal.title",
                    "details.merge.refusal.linkedContent", "details.merge.refusal.spaceEventGone",
                    "details.merge.refusal.notPairable"]
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertNotEqual(english, czech, key)
        }
    }

    private func text(_ key: String, language: String) throws -> String {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return bundle.localizedString(forKey: key, value: "<missing>", table: nil)
    }
}
