import CoreKit
import Foundation
import XCTest

@testable import CollectionsFeature

final class ProjectTreeCopyTests: XCTestCase {

    // MARK: - Properties
    private let refusals: [ProjectTreeRefusal] = [.ownParent, .systemNotNestable, .cycle, .depthExceeded]
    private let keys = [
        "collection.tree.collapse", "collection.tree.context", "collection.tree.expand", "collection.tree.level",
        "collection.tree.moveUnder", "collection.tree.moveUnder.title", "collection.tree.refusal.cycle",
        "collection.tree.refusal.depthExceeded", "collection.tree.refusal.ownParent",
        "collection.tree.refusal.systemNotNestable", "collection.tree.refusal.title", "collection.tree.topLevel",
        "collection.tree.topLevel.zone"
    ]

    private func text(_ key: String, language: String) throws -> String {
        let path = try XCTUnwrap(Bundle.module.path(forResource: language, ofType: "lproj"), language)
        let bundle = try XCTUnwrap(Bundle(path: path), language)
        return bundle.localizedString(forKey: key, value: "<missing>", table: nil)
    }

    // MARK: - Refusals
    func testEveryRefusalHasItsOwnReadableMessage() {
        let messages = refusals.map(\.message)
        XCTAssertEqual(Set(messages).count, refusals.count)
        XCTAssertTrue(messages.allSatisfy { !$0.isEmpty && !$0.hasPrefix("collection.tree.") })
    }

    func testEachRefusalNamesItsOwnReasonInTheCatalog() throws {
        for (refusal, key) in zip(
            refusals,
            ["ownParent", "systemNotNestable", "cycle", "depthExceeded"].map { "collection.tree.refusal.\($0)" }
        ) {
            XCTAssertEqual(refusal.message, Bundle.module.localizedString(forKey: key, value: nil, table: nil))
        }
    }

    // MARK: - Catalog
    func testEveryKeyIsTranslatedToEnglishAndCzech() throws {
        for key in keys {
            let english = try text(key, language: "en")
            let czech = try text(key, language: "cs")
            XCTAssertNotEqual(english, "<missing>", key)
            XCTAssertNotEqual(czech, "<missing>", key)
            XCTAssertFalse(english.isEmpty || czech.isEmpty, key)
            XCTAssertNotEqual(english, czech, key)
        }
    }
}
