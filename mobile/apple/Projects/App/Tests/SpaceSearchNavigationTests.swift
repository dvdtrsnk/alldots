import CoreKit
import NavigatorUI
import OverviewFeature
import XCTest

@testable import Alldots

/// A search result of a shared space opens in that space, over the models of that space.
final class SpaceSearchNavigationTests: XCTestCase {

    // MARK: - Routes
    @MainActor
    func testASearchResultOfASpaceOpensInThatSpaceAndAPersonalOneInNone() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let router = AppOverviewRouter(context: context)
        let result = { (type: SearchGroupType, id: String, space: String?) in
            SearchResultLink(
                type: type,
                itemId: id,
                threadId: nil,
                databaseKey: type == .contact ? "people" : nil,
                journalType: nil,
                journalPeriod: nil,
                spaceId: space
            )
        }

        router.showSearchResult(result(.task, "t1", "s1"))
        router.showSearchResult(result(.event, "e1", "s1"))
        router.showSearchResult(result(.project, "p1", "s1"))
        router.showSearchResult(result(.contact, "c1", "s1"))
        router.showSearchResult(result(.task, "t2", nil))
        router.showSearchResult(result(.journal, "j1", "s1"))

        XCTAssertEqual(
            overview.sheets,
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")),
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, space: "s1")),
                .details(ItemDetailsTarget(kind: .task, id: "t2", tab: .overview))
            ]
        )
        XCTAssertEqual(
            overview.pushed.prefix(2),
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
                .collectionItem(itemId: "c1", databaseKey: "people", tab: .overview, space: "s1")
            ]
        )
        XCTAssertEqual(overview.pushed.count, 3, "A result a space cannot hold opens only the notice")
    }

    // MARK: - Models
    @MainActor
    func testAnOpenedSearchResultOfASpaceShowsTheTaskOverTheModelOfThatSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)

        scene.overviewRouter.showSearchResult(
            SearchResultLink(
                type: .task,
                itemId: "t1",
                threadId: nil,
                databaseKey: "tasks",
                journalType: nil,
                journalPeriod: nil,
                spaceId: "s1"
            )
        )
        try await eventually { space.itemDetails == ["t1"] }

        XCTAssertEqual(
            overview.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1"))
        )
        XCTAssertEqual(space.itemDetailKinds, [.task])
        XCTAssertFalse(models.ownContentModels.contains("details"), "The details must not be made over own data")
        window.close()
    }

    // MARK: - Helpers
    /// The stack registered for `tab`, once the tab's stack appeared and registered.
    @MainActor
    private func registeredStack(_ tab: AppTab, of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: tab) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: tab) as? NavigatorStackAdapter,
            "The \(tab) tab must register its NavigatorUI stack"
        )
    }
}
