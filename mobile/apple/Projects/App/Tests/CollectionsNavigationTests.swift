import CoreKit
import XCTest

@testable import Alldots

final class CollectionsNavigationTests: XCTestCase {

    // MARK: - Properties
    private let projects = CollectionTarget.whole(databaseKey: "projects", databaseId: nil)

    // MARK: - Tests
    @MainActor
    func testTheRouterPushesAnItemAndACollectionOntoTheStackOfItsTab() {
        let context = NavigationContext()
        let overview = StackSpy()
        let calendarStack = StackSpy()
        context.register(overview, for: .overview)
        context.register(calendarStack, for: .calendar)
        let router = AppCollectionsRouter(context: context, tab: .overview)
        router.showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        router.showCollection(projects)
        XCTAssertEqual(
            overview.pushed,
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview),
                .collection(projects, tab: .overview)
            ]
        )
        XCTAssertTrue(calendarStack.pushed.isEmpty)
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    /// The caller names the tenant, so a shared project opens in its own and a personal link of it personally.
    @MainActor
    func testAnItemOpensInTheTenantTheCallerNamesWhateverTheTenantOfTheScreenIs() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview)
            .showItem(itemId: "p1", databaseKey: "projects", spaceId: "s1")
        AppCollectionsRouter(context: context, tab: .overview, space: "s1")
            .showItem(itemId: "pe1", databaseKey: "people", spaceId: nil)
        XCTAssertEqual(
            overview.pushed,
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview, space: "s1"),
                .collectionItem(itemId: "pe1", databaseKey: "people", tab: .overview)
            ]
        )
    }

    @MainActor
    func testARouterBelongsToOneTab() async throws {
        let context = NavigationContext()
        let overview = StackSpy()
        let calendarStack = StackSpy()
        context.register(overview, for: .overview)
        context.register(calendarStack, for: .calendar)
        AppCollectionsRouter(context: context, tab: .calendar).showItem(itemId: "p1", databaseKey: nil, spaceId: nil)
        // An item of an unknown database is pushed once it is known not to be a subpage.
        try await eventually { !calendarStack.pushed.isEmpty }
        XCTAssertEqual(calendarStack.pushed, [.collectionItem(itemId: "p1", databaseKey: nil, tab: .calendar)])
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testTheCompositionMakesTheRouterOfAScreenForTheTabItIsOn() {
        let composition = AppComposition(models: SignedInModels())
        let overview = StackSpy()
        let journal = StackSpy()
        let calendarStack = StackSpy()
        composition.navigation.register(overview, for: .overview)
        composition.navigation.register(journal, for: .journal)
        composition.navigation.register(calendarStack, for: .calendar)

        composition.collectionsRouter(in: .journal).showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        composition.collectionsRouter(in: .journal).showCollection(projects)
        composition.collectionsRouter(in: .calendar).showProjectAgent(projectId: "p2")

        XCTAssertEqual(
            journal.pushed,
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .journal),
                .collection(projects, tab: .journal)
            ]
        )
        XCTAssertEqual(calendarStack.pushed, [.sempProjectAgent(projectId: "p2", tab: .calendar)])
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testAnEventOpensItsSheetOnItsPage() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        let router = AppCollectionsRouter(context: context, tab: .overview)
        router.showEvent(itemId: "e1", spaceId: nil)
        XCTAssertEqual(
            overview.sheets,
            [.details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .page))]
        )
        guard case .details(let target) = overview.sheets.first else { return XCTFail("No sheet") }
        XCTAssertEqual(target.opening, .page)
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testOnlyATaskAndAnEventOpenInASheet() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        let router = AppCollectionsRouter(context: context, tab: .overview)
        router.showItem(itemId: "t1", databaseKey: "tasks", spaceId: nil)
        router.showItem(itemId: "e1", databaseKey: "events", spaceId: nil)
        router.showItem(itemId: "pe1", databaseKey: "people", spaceId: nil)
        router.showItem(itemId: "j1", databaseKey: "journal", spaceId: nil)
        router.showItem(itemId: "b1", databaseKey: "books", spaceId: nil)
        router.showItem(itemId: "c1", databaseKey: "companies", spaceId: nil)
        XCTAssertEqual(
            overview.pushed,
            [
                .collectionItem(itemId: "pe1", databaseKey: "people", tab: .overview),
                .collectionItem(itemId: "j1", databaseKey: "journal", tab: .overview),
                .collectionItem(itemId: "b1", databaseKey: "books", tab: .overview),
                .collectionItem(itemId: "c1", databaseKey: "companies", tab: .overview)
            ]
        )
        XCTAssertEqual(
            overview.sheets,
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", tab: .overview)),
                .details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview, opening: .page))
            ]
        )
        XCTAssertEqual(overview.dismissals, 0)
    }

    @MainActor
    func testTheRouterOfAnItemSheetClosesTheSheetBeforeEachRoute() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        let router = AppCollectionsRouter(context: context, tab: .overview, closesSheet: true)
        router.showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        router.showCollection(projects)
        router.showEvent(itemId: "e1", spaceId: nil)
        router.showProjectMail(projectId: "p1", includeSubprojects: true)
        router.showProjectMailSignals(projectId: "p1")
        router.showProjectAgent(projectId: "p1")
        router.showProjectTasks(projectId: "p1", includeSubprojects: true)
        XCTAssertEqual(overview.dismissals, 7)
        XCTAssertEqual(overview.pushed.count, 6)
        XCTAssertEqual(overview.sheets, [.details(ItemDetailsTarget(kind: .event, id: "e1", tab: .overview))])
    }

    @MainActor
    func testASubpageOfAProjectOpensItsPageOfNotesOnTheStackOfTheCollection() {
        let context = NavigationContext()
        let overview = StackSpy()
        let calendarStack = StackSpy()
        context.register(overview, for: .overview)
        context.register(calendarStack, for: .calendar)
        AppCollectionsRouter(context: context, tab: .calendar)
            .showPage(itemId: "n1", trail: ["Garden"], focusTitle: true)
        XCTAssertEqual(
            calendarStack.pushed,
            [.notes(itemId: "n1", tab: .calendar, trail: ["Garden"], focusTitle: true)]
        )
        XCTAssertTrue(overview.pushed.isEmpty)
        XCTAssertEqual(calendarStack.dismissals, 0)
    }

    @MainActor
    func testTheRouterOfAnItemSheetClosesTheSheetBeforeItPushesASubpage() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview, closesSheet: true)
            .showPage(itemId: "n1", trail: ["Garden"], focusTitle: false)
        XCTAssertEqual(overview.dismissals, 1)
        XCTAssertEqual(overview.pushed, [.notes(itemId: "n1", tab: .overview, trail: ["Garden"])])
        XCTAssertEqual(overview.pushedAtLastDismissal, 0, "The sheet must close before the page is pushed")
    }
}

// MARK: - Routes of a project
extension CollectionsNavigationTests {

    @MainActor
    func testTheTasksOfAProjectOpenAllItsTasksOnTheStackOfTheCollection() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showProjectTasks(
            projectId: "p1",
            includeSubprojects: true
        )
        XCTAssertEqual(overview.pushed, [.tasks(TasksStart(tab: .all, projectId: "p1"), tab: .overview)])
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    @MainActor
    func testTheTasksOfAProjectOnlyHoldItsOwnWhenTheDetailAsksForThat() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showProjectTasks(
            projectId: "p1",
            includeSubprojects: false
        )
        XCTAssertEqual(
            overview.pushed,
            [.tasks(TasksStart(tab: .all, projectId: "p1", includeSubprojects: false), tab: .overview)]
        )
        XCTAssertNotEqual(
            overview.pushed,
            [.tasks(TasksStart(tab: .all, projectId: "p1"), tab: .overview)]
        )
    }

    @MainActor
    func testTheAgentOfAProjectOpensTheSempProjectAgentOnTheStackOfTheCollection() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showProjectAgent(projectId: "p1")
        XCTAssertEqual(overview.pushed, [.sempProjectAgent(projectId: "p1", tab: .overview)])
    }

    @MainActor
    func testTheMailSignalsOfAProjectOpenOnTheStackOfTheCollection() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showProjectMailSignals(projectId: "p1")
        XCTAssertEqual(overview.pushed, [.projectMailSignals(projectId: "p1", tab: .overview)])
        XCTAssertTrue(overview.sheets.isEmpty)
        XCTAssertFalse(AppDestination.projectMailSignals(projectId: "p1", tab: .overview).presentsAsSheet)
    }

    @MainActor
    func testTheMailOfAProjectOpensItsThreadListOnTheStackOfTheTab() {
        let context = NavigationContext()
        let overview = StackSpy()
        let calendarStack = StackSpy()
        context.register(overview, for: .overview)
        context.register(calendarStack, for: .calendar)
        AppCollectionsRouter(context: context, tab: .calendar).showProjectMail(
            projectId: "p1",
            includeSubprojects: true
        )
        XCTAssertEqual(
            calendarStack.pushed,
            [.mailList(MailListStart(projectId: "p1"), title: nil, tab: .calendar)]
        )
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testTheMailOfAProjectOnlyHoldItsOwnWhenTheDetailAsksForThat() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showProjectMail(
            projectId: "p1",
            includeSubprojects: false
        )
        XCTAssertEqual(
            overview.pushed,
            [.mailList(MailListStart(projectId: "p1", includeSubprojects: false), title: nil, tab: .overview)]
        )
    }

    @MainActor
    func testTheMailOfASharedProjectOpensItsConversationsInItsTenantForTheOwnerAndAMember() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppCollectionsRouter(context: context, tab: .overview).showLinkedMail(projectId: "p1", spaceId: nil)
        XCTAssertTrue(overview.pushed.isEmpty, "The person's own project has no shared mail")

        // The owner sees the project on their own page, which names its tenant; a member's router carries it.
        AppCollectionsRouter(context: context, tab: .overview).showLinkedMail(projectId: "p1", spaceId: "s1")
        AppCollectionsRouter(context: context, tab: .overview, space: "s2")
            .showLinkedMail(projectId: "p2", spaceId: nil)

        XCTAssertEqual(
            overview.pushed,
            [
                .projectMail(projectId: "p1", tab: .overview, space: "s1"),
                .projectMail(projectId: "p2", tab: .overview, space: "s2")
            ]
        )
        XCTAssertEqual(overview.pushed.map(\.space), ["s1", "s2"])
    }

    @MainActor
    func testARouteBeforeTheStackIsRegisteredIsDroppedAndTheSameItemOnTopIsNotPushedTwice() {
        let context = NavigationContext()
        let router = AppCollectionsRouter(context: context, tab: .overview)
        router.showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        let overview = StackSpy()
        context.register(overview, for: .overview)
        XCTAssertTrue(overview.pushed.isEmpty)
        router.showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        router.showItem(itemId: "p1", databaseKey: "projects", spaceId: nil)
        XCTAssertEqual(overview.pushed, [.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)])
    }
}

// MARK: - Spies
@MainActor
private final class StackSpy: StackNavigating {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
    var dismissals = 0
    /// How many destinations were pushed when the last dismissal came.
    var pushedAtLastDismissal: Int?

    // MARK: - Protocol conformance
    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {
        dismissals += 1
        pushedAtLastDismissal = pushed.count
    }
}
