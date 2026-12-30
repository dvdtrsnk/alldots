import CoreKit
import XCTest

@testable import Alldots

/// What a chat opens: once the chat closed, an item opens in the space it names, without one personally.
final class SempItemRoutingTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testATaskAnEventAProjectAndACompanyOfASharedProjectOpenInItsSpaceAfterTheChatClosed() async throws {
        try await assertOpens(in: "s1")
    }

    @MainActor
    func testThePersonsOwnItemsOpenWithoutASpace() async throws {
        try await assertOpens(in: nil)
    }

    @MainActor
    func testChangesAreShownOnThePageItselfPushedOverTheTab() async throws {
        let context = NavigationContext()
        let stack = SempItemStackSpy()
        context.register(stack, for: .calendar)
        let router = AppSempRouter(
            presenter: SempChatPresenter(), context: context, tab: { .calendar }, insideChat: true
        )

        router.showChanges(itemId: "n1", databaseKey: "pages", spaceId: "s1", above: [])
        router.showChanges(itemId: "p1", databaseKey: "projects", spaceId: nil, above: [])
        router.showChanges(itemId: "c1", databaseKey: "companies", spaceId: nil, above: [])
        router.showChanges(itemId: "t1", databaseKey: "tasks", spaceId: nil, above: [])
        router.showChanges(itemId: "e1", databaseKey: "events", spaceId: nil, above: [])

        try await eventually { stack.pushed.count == 3 && stack.sheets.count == 2 }
        XCTAssertEqual(
            Set(stack.pushed),
            [
                .notes(itemId: "n1", tab: .calendar, space: "s1"),
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar),
                .collectionItem(itemId: "c1", databaseKey: "companies", tab: .calendar)
            ]
        )
        XCTAssertEqual(
            Set(stack.sheets),
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1")),
                .details(ItemDetailsTarget(kind: .event, id: "e1", opening: .page))
            ]
        )
    }

    @MainActor
    func testASubpageOpensAfterThePagesAboveItUnderTheirTitles() async throws {
        let context = NavigationContext()
        let stack = SempItemStackSpy()
        context.register(stack, for: .calendar)
        let router = AppSempRouter(
            presenter: SempChatPresenter(), context: context, tab: { .calendar }, insideChat: true
        )
        let above = [
            NoteEditorPathStep(itemId: "p1", title: "Trip", databaseKey: "projects"),
            NoteEditorPathStep(itemId: "n1", title: "Packing", databaseKey: "pages")
        ]

        router.showChanges(itemId: "n2", databaseKey: "pages", spaceId: nil, above: above)

        try await eventually { stack.pushed.count == 3 }
        XCTAssertEqual(
            stack.pushed,
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar),
                .notes(itemId: "n1", tab: .calendar, trail: ["Trip"]),
                .notes(itemId: "n2", tab: .calendar, trail: ["Trip", "Packing"])
            ]
        )
    }

    // MARK: - Helpers
    @MainActor
    private func assertOpens(in space: String?) async throws {
        let presenter = SempChatPresenter()
        let context = NavigationContext()
        let stack = SempItemStackSpy()
        context.register(stack, for: .calendar)
        let router = AppSempRouter(presenter: presenter, context: context, tab: { .calendar }, insideChat: true)
        presenter.present()

        router.showItem(itemId: "t1", databaseKey: "tasks", spaceId: space)
        router.showItem(itemId: "e1", databaseKey: "events", spaceId: space)
        router.showProject(projectId: "p1", spaceId: space)
        router.showItem(itemId: "c1", databaseKey: "companies", spaceId: space)
        XCTAssertFalse(presenter.isPresented)

        try await eventually { stack.pushed.count == 1 && stack.sheets.count == 3 }
        XCTAssertEqual(
            stack.pushed,
            [.collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar, space: space)]
        )
        XCTAssertEqual(
            Set(stack.sheets),
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", space: space)),
                .details(ItemDetailsTarget(kind: .event, id: "e1", space: space)),
                .itemSheet(itemId: "c1", databaseKey: "companies", tab: .calendar, space: space)
            ]
        )
    }
}

// MARK: - Spies
@MainActor
private final class SempItemStackSpy {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
}

// MARK: - Protocol conformance
extension SempItemStackSpy: StackNavigating {

    var top: AppDestination? { pushed.last }

    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {
        sheets.append(destination)
    }

    func dismissPresented() {}
}
