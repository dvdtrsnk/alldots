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
        for other in [MacDestination.habits, .tasks(), .meeting(eventId: "e1"), .trash] {
            XCTAssertNil(MacCollectionsPages.view(for: other, models: models))
        }
    }

    func testAnItemNamedWithoutItsDatabaseShowsTheDetailsOfATaskAndOfAnEvent() {
        XCTAssertEqual(
            MacItemPage.details(itemId: "i1", databaseKey: "events", spaceId: nil), .item(kind: .event, id: "i1")
        )
        XCTAssertEqual(
            MacItemPage.details(itemId: "i1", databaseKey: "tasks", spaceId: nil), .item(kind: .task, id: "i1")
        )
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: "projects", spaceId: nil))
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: nil, spaceId: nil))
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
