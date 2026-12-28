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
