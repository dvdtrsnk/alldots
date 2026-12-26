import CoreKit
import NavigatorUI
import OverviewFeature
import XCTest

@testable import Alldots

/// A shared space's screens: every destination of a space carries it, the routers pass it on, the models of its
/// screens come from the space's factory and never from the person's own data, and a lost space closes its screens.
final class SpaceScreensNavigationTests: XCTestCase {

    // MARK: - Routes
    @MainActor
    func testTheSpaceRowOfThePersonalOverviewPushesTheSpaceOverviewNamedAsTheRowIs() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let router = AppOverviewRouter(context: context)
        let personal = ScriptedOverviewScreenModel(state: .content(listedSpaces))
        router.follow(personal)

        router.show(.space(id: "s2"))
        router.show(.space(id: "unlisted"))

        XCTAssertEqual(overview.pushed, [.space(spaceId: "s2", name: "Work", tab: .overview)])
        withExtendedLifetime(personal) {}
    }

    @MainActor
    func testTheRowsOfASpaceOverviewOpenTheirScreensInTheSpace() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let router = AppOverviewRouter(context: context, space: "s1")
        let projects = CollectionTarget.whole(databaseKey: "projects", databaseId: nil)
        let books = CollectionTarget.whole(databaseKey: nil, databaseId: "d1", ownerModuleId: "books")

        router.show(.tasks)
        router.show(.allProjects)
        router.show(.project(id: "p1"))
        router.show(.collection(ownerModuleId: "books", databaseId: "d1"))

        XCTAssertEqual(
            overview.pushed,
            [
                .tasks(TasksStart(), tab: .overview, space: "s1"),
                .collection(projects, tab: .overview, space: "s1"),
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
                .collection(books, tab: .overview, space: "s1")
            ]
        )
    }

    @MainActor
    func testASpaceOverviewHasNoRouteToWhatASpaceDoesNotOffer() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let router = AppOverviewRouter(context: context, space: "s1")

        let ignored: [OverviewTarget] = [
            .inbox, .mail, .habits, .finance, .appBlocking, .profile, .space(id: "s2")
        ]
        for target in ignored {
            router.show(target)
        }
        router.showSearchResult(
            SearchResultLink(
                type: .task,
                itemId: "t1",
                threadId: nil,
                databaseKey: nil,
                journalPage: nil
            )
        )

        XCTAssertEqual(overview.pushed, [])
        XCTAssertEqual(overview.sheets, [])
    }

    @MainActor
    func testTheRoutersOfASpacePassItOnToEveryScreenTheyOpen() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let collections = AppCollectionsRouter(context: context, tab: .overview, space: "s1")

        collections.showItem(itemId: "p1", databaseKey: "projects")
        collections.showItem(itemId: "t1", databaseKey: "tasks")
        collections.showItem(itemId: "b1", databaseKey: "books")
        collections.showCollection(.whole(databaseKey: "projects", databaseId: nil))
        collections.showProjectTasks(projectId: "p1", includeSubprojects: true)
        collections.showPage(itemId: "n2", trail: ["Garden"], focusTitle: false)
        AppTasksRouter(context: context, tab: .overview, space: "s1").showDetails(taskId: "t2", spaceId: nil)
        AppNotesRouter(context: context, tab: .overview, space: "s1")
            .showPage(itemId: "n1", trail: ["Notes"], focusTitle: true)
        AppItemDetailsRouter(context: context, tab: .overview, space: "s1").showPerson(personId: "pe1")

        XCTAssertEqual(
            overview.pushed,
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
                .collection(.whole(databaseKey: "projects", databaseId: nil), tab: .overview, space: "s1"),
                .tasks(TasksStart(tab: .all, projectId: "p1", includeSubprojects: true), tab: .overview, space: "s1"),
                .notes(itemId: "n2", tab: .overview, trail: ["Garden"], focusTitle: false, space: "s1"),
                .notes(itemId: "n1", tab: .overview, trail: ["Notes"], focusTitle: true, space: "s1"),
                .collectionItem(itemId: "pe1", databaseKey: "people", tab: .overview, space: "s1")
            ]
        )
        XCTAssertEqual(
            overview.sheets,
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")),
                .itemSheet(itemId: "b1", databaseKey: "books", tab: .overview, space: "s1"),
                .details(ItemDetailsTarget(kind: .task, id: "t2", tab: .overview, space: "s1"))
            ]
        )
    }

    @MainActor
    func testASpaceHasNoMailOfAProjectAndOpensItsAgentInTheSpace() {
        let context = NavigationContext()
        let overview = SpaceStackSpy()
        context.register(overview, for: .overview)
        let collections = AppCollectionsRouter(context: context, tab: .overview, space: "s1")

        collections.showProjectMail(projectId: "p1", includeSubprojects: false)
        collections.showProjectMailSignals(projectId: "p1")
        XCTAssertEqual(overview.pushed, [])

        collections.showProjectAgent(projectId: "p1")

        XCTAssertEqual(overview.pushed, [.sempProjectAgent(projectId: "p1", tab: .overview, space: "s1")])
    }

    func testTheSameItemOfAnotherSpaceIsAnotherSheetAndOnlyItsSheetsArePresented() {
        let ownTask = ItemDetailsTarget(kind: .task, id: "t1")

        XCTAssertNotEqual(ownTask, ItemDetailsTarget(kind: .task, id: "t1", space: "s1"))
        XCTAssertNotEqual(
            ItemDetailsTarget(kind: .task, id: "t1", space: "s2"),
            ItemDetailsTarget(kind: .task, id: "t1", space: "s1")
        )
        XCTAssertFalse(AppDestination.space(spaceId: "s1", name: "Family", tab: .overview).presentsAsSheet)
        XCTAssertFalse(AppDestination.tasks(TasksStart(), tab: .overview, space: "s1").presentsAsSheet)
        XCTAssertTrue(AppDestination.details(ItemDetailsTarget(kind: .task, id: "t1", space: "s1")).presentsAsSheet)
        XCTAssertTrue(
            AppDestination.itemSheet(itemId: "b1", databaseKey: "books", tab: .overview, space: "s1").presentsAsSheet
        )
    }

    // MARK: - Scene
    @MainActor
    func testTheSpaceRowOpensTheSpaceOverviewOnTheSceneAndItsModelComesFromTheSpace() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        models.scriptedOverview = ScriptedOverviewScreenModel(
            state: .content(listedSpaces),
            effects: [.space(id: "s1")]
        )
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)

        try await eventually { overview.top == .space(spaceId: "s1", name: "Family", tab: .overview) }

        XCTAssertEqual(overview.top, .space(spaceId: "s1", name: "Family", tab: .overview))
        try await eventually { space.overviews == 1 }
        XCTAssertEqual(space.overviews, 1, "The space's overview must be made by the space's factory")
        XCTAssertEqual(models.ownContentModels, ["overview"], "Only the personal overview may be made over own data")
        window.close()
    }

    @MainActor
    func testEveryScreenOfASpaceGetsItsModelFromTheSpaceAndNoneFromTheOwnData() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        let start = TasksStart(tab: .all, projectId: "p1")
        let projects = CollectionTarget.whole(databaseKey: "projects", databaseId: nil)
        let task = ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1")

        scene.navigation.push(.tasks(start, tab: .overview, space: "s1"), in: .overview)
        try await eventually { space.tasks == [start] }
        scene.navigation.push(.collection(projects, tab: .overview, space: "s1"), in: .overview)
        try await eventually { space.collections == [projects] }
        scene.navigation.push(
            .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
            in: .overview
        )
        try await eventually { space.items == ["p1"] }
        scene.navigation.push(.notes(itemId: "p1", tab: .overview, space: "s1"), in: .overview)
        try await eventually { space.notes == [.page(itemId: "p1", titleEditable: false)] }
        scene.navigation.presentSheet(.details(task), from: .overview)
        try await eventually { space.itemDetails == ["t1"] }
        scene.navigation.dismissSheets(in: .overview)
        scene.navigation.presentSheet(
            .itemSheet(itemId: "b1", databaseKey: "books", tab: .overview, space: "s1"),
            from: .overview
        )
        try await eventually { space.items == ["p1", "b1"] }

        XCTAssertEqual(space.tasks, [start])
        XCTAssertEqual(space.collections, [projects])
        XCTAssertEqual(space.items, ["p1", "b1"])
        XCTAssertEqual(space.notes, [.page(itemId: "p1", titleEditable: false)])
        XCTAssertEqual(space.itemDetails, ["t1"])
        XCTAssertEqual(
            models.ownContentModels,
            ["overview"],
            "Only the Overview tab's own overview may be made over own data; no screen of a space makes a model there"
        )
        XCTAssertEqual(overview.navigator.count, 4)
        window.close()
    }

    @MainActor
    func testWalkingFromTheSpaceOverviewToAnItemOfTheSpace() async throws {
        let space = RecordingSpaceModels(
            overview: ScriptedOverviewScreenModel(
                state: .content(OverviewContent(inSpace: true)),
                effects: [.project(id: "p1")]
            )
        )
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        models.scriptedOverview = ScriptedOverviewScreenModel(state: .content(listedSpaces))
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(.overview, of: scene)
        let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1")

        scene.overviewRouter.show(.space(id: "s1"))
        try await eventually { overview.top == project }
        XCTAssertEqual(overview.top, project, "The space overview's project row must open the project in the space")
        try await eventually { space.items == ["p1"] }

        scene.collectionsRouter(in: .overview, space: "s1").showItem(itemId: "t1", databaseKey: "tasks")
        try await eventually { space.itemDetails == ["t1"] }

        XCTAssertEqual(
            overview.navigator.presentingSheetOrCover as? AppDestination,
            .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview, space: "s1"))
        )
        XCTAssertEqual(space.items, ["p1"])
        XCTAssertEqual(models.ownContentModels, ["overview"])
        window.close()
    }

    // MARK: - Helpers
    private var listedSpaces: OverviewContent {
        OverviewContent(spaces: [OverviewSpace(id: "s1", name: "Family"), OverviewSpace(id: "s2", name: "Work")])
    }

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

// MARK: - Spies
@MainActor
final class SpaceStackSpy: StackNavigating {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []

    // MARK: - Protocol conformance
    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
