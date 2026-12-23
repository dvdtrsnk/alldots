@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class MacCollectionsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCollectionsPages.view(for: .allProjects, models: models))
        XCTAssertNotNil(MacCollectionsPages.view(for: .project(id: "p1"), models: models))
        XCTAssertNotNil(MacCollectionsPages.view(for: .collectionItem(id: "i1", databaseKey: "people"), models: models))
        XCTAssertNil(MacCollectionsPages.view(for: .habits, models: models))
    }

    func testAnItemNamedWithoutItsDatabaseShowsTheDetailsOfATaskAndOfAnEvent() {
        XCTAssertEqual(MacItemPage.details(itemId: "i1", databaseKey: "events"), .item(kind: .event, id: "i1"))
        XCTAssertEqual(MacItemPage.details(itemId: "i1", databaseKey: "tasks"), .item(kind: .task, id: "i1"))
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: "projects"))
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: nil))
    }

    func testItCreatesProjectsAndNothingElse() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCollectionsPages.quickCreate(.project(parentId: "p1"), models: models))
        XCTAssertNil(MacCollectionsPages.quickCreate(.task(), models: models))
    }

    func testAProjectMadeUnderAnotherHangsOnItsParent() {
        XCTAssertEqual(
            NewProjectPanel.target(under: "p1"),
            .ofItem(databaseKey: "projects", relationKey: "parent", itemId: "p1")
        )
        XCTAssertEqual(NewProjectPanel.target(under: nil), .whole(databaseKey: "projects", databaseId: nil))
    }
}
