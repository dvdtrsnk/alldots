import XCTest

@testable import CoreKit

/// Checks that a collection or an item seen before keeps its title for the next push.
final class CollectionTitleHintsTests: XCTestCase {

    @MainActor
    func testACollectionIsFoundByAnyKeyItWasRememberedUnder() {
        CollectionTitleHints.remember(title: "Hints", subtitle: "Active", keys: ["hints-db", "hints-id", nil])

        XCTAssertEqual(CollectionTitleHints.title(for: .whole(databaseKey: "hints-db", databaseId: nil)), "Hints")
        XCTAssertEqual(CollectionTitleHints.title(for: .whole(databaseKey: nil, databaseId: "hints-id")), "Hints")
        XCTAssertEqual(
            CollectionTitleHints.title(for: .ofItem(databaseKey: "hints-db", relationKey: "r", itemId: "i")),
            "Hints"
        )
        XCTAssertEqual(CollectionTitleHints.subtitle(for: .whole(databaseKey: "hints-db", databaseId: nil)), "Active")
    }

    @MainActor
    func testAnUnseenCollectionAndAnEmptyTitleHaveNoHint() {
        CollectionTitleHints.remember(title: "", keys: ["empty-db"])

        XCTAssertNil(CollectionTitleHints.title(for: .whole(databaseKey: "empty-db", databaseId: nil)))
        XCTAssertNil(CollectionTitleHints.title(for: .whole(databaseKey: "never-seen", databaseId: nil)))
    }

    @MainActor
    func testAnItemKeepsTheTitleItsRowShowed() {
        CollectionTitleHints.rememberItem(id: "item-1", title: "Plan")

        XCTAssertEqual(CollectionTitleHints.itemTitle(id: "item-1"), "Plan")
        XCTAssertNil(CollectionTitleHints.itemTitle(id: "item-2"))
    }
}
