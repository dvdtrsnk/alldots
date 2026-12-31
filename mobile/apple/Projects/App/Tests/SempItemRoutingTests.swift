import CoreKit
import SwiftUI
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

        router.showChanges(itemId: "n1", databaseKey: "pages", spaceId: "s1")
        try await eventually { stack.pushed.count == 1 }
        router.showChanges(itemId: "p1", databaseKey: "projects", spaceId: nil)
        router.showChanges(itemId: "c1", databaseKey: "companies", spaceId: nil)
        router.showChanges(itemId: "t1", databaseKey: "tasks", spaceId: nil)
        router.showChanges(itemId: "e1", databaseKey: "events", spaceId: nil)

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
        let (context, stack) = navigation(over: [
            NoteEditorPathStep(itemId: "p1", title: "Trip", databaseKey: "projects"),
            NoteEditorPathStep(itemId: "n1", title: "Packing", databaseKey: "pages"),
            NoteEditorPathStep(itemId: "n2", title: "Shoes", databaseKey: "pages")
        ])

        context.showItem(itemId: "n2", databaseKey: "pages", from: .calendar)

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

    @MainActor
    func testOnlyWhatIsNotInFrontAlreadyIsPushed() async throws {
        let path = [
            NoteEditorPathStep(itemId: "p1", title: "Trip", databaseKey: "projects"),
            NoteEditorPathStep(itemId: "n1", title: "Packing", databaseKey: "pages")
        ]
        for databaseKey in ["pages", nil] {
            let (context, stack) = navigation(over: path)
            context.push(.collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar), in: .calendar)

            context.showItem(itemId: "n1", databaseKey: databaseKey, from: .calendar)

            try await eventually { stack.pushed.count == 2 }
            context.showItem(itemId: "n1", databaseKey: databaseKey, from: .calendar)
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(
                stack.pushed,
                [
                    .collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar),
                    .notes(itemId: "n1", tab: .calendar, trail: ["Trip"])
                ]
            )
        }
    }

    @MainActor
    func testAWayReadTooLateOpensNothing() async throws {
        let cases: [(String, @MainActor (NavigationContext) -> Void, [AppDestination])] = [
            (
                "another item asked for",
                { $0.showItem(itemId: "n2", databaseKey: "pages", from: .calendar) },
                [.notes(itemId: "n2", tab: .calendar)]
            ),
            (
                "another page opened",
                { $0.push(.habits(tab: .calendar), in: .calendar) },
                [.habits(tab: .calendar)]
            ),
            ("a sheet opened", { $0.presentSheet(.calendars, from: .calendar) }, [])
        ]
        for (name, goElsewhere, expected) in cases {
            let (context, stack) = navigation(over: [])
            context.pagePath = { itemId, _ in
                try? await Task.sleep(for: .milliseconds(itemId == "n1" ? 100 : 1))
                return []
            }

            context.showItem(itemId: "n1", databaseKey: "pages", from: .calendar)
            await Task.yield()
            goElsewhere(context)
            try await Task.sleep(for: .milliseconds(200))

            XCTAssertEqual(stack.pushed, expected, name)
        }
    }

    @MainActor
    func testAWayThatCannotBeReadOpensNothing() async throws {
        let (context, stack) = navigation(over: [])
        context.pagePath = { _, _ in nil }

        context.showItem(itemId: "n1", databaseKey: nil, from: .calendar)
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertEqual(stack.pushed, [])
    }

    @MainActor
    func testADiaryPageAboveASubpageIsAPageOfNotes() async throws {
        let (context, stack) = navigation(over: [
            NoteEditorPathStep(itemId: "d1", title: "Monday", databaseKey: "journal"),
            NoteEditorPathStep(itemId: "n1", title: "Idea", databaseKey: "pages")
        ])

        context.showItem(itemId: "n1", databaseKey: "pages", from: .calendar)

        try await eventually { stack.pushed.count == 2 }
        XCTAssertEqual(
            stack.pushed,
            [
                .notes(itemId: "d1", tab: .calendar),
                .notes(itemId: "n1", tab: .calendar, trail: ["Monday"])
            ]
        )
    }

    @MainActor
    func testAPageTheChatOpensClosesTheSheetsOverItAndAConversationDoesNot() async throws {
        for (databaseKey, dismissals) in [("companies", 1), ("threads", 0)] {
            let context = NavigationContext()
            let stack = SempItemStackSpy()
            context.register(stack, for: .calendar)
            let router = AppSempRouter(
                presenter: SempChatPresenter(), context: context, tab: { .calendar }, insideChat: true
            )

            router.showItem(itemId: "c1", databaseKey: databaseKey, spaceId: nil)
            try await eventually { !stack.pushed.isEmpty || !stack.sheets.isEmpty }

            XCTAssertEqual(stack.dismissals, dismissals, databaseKey)
        }
    }

    @MainActor
    func testALinkInATextOpensItsItemOverNoSheet() async throws {
        let scene = AppComposition(models: SignedInModels())
        let stack = SempItemStackSpy()
        scene.navigation.register(stack, for: .calendar)
        scene.navigation.pagePath = { _, _ in [] }
        scene.currentTab = .calendar
        let links = SceneTabs.itemLinks(scene)
        var environment = EnvironmentValues()
        environment.openURL = links

        environment.openURL(try XCTUnwrap(URL(string: "alldots://items/i1")))

        try await eventually { stack.pushed.count == 1 }
        XCTAssertEqual(stack.pushed, [.collectionItem(itemId: "i1", databaseKey: nil, tab: .calendar)])
        XCTAssertEqual(stack.dismissals, 1)
    }

    @MainActor
    func testTheItemInFrontFollowsTheStackTheSheetOverItAndTheTab() {
        let context = NavigationContext()
        let stack = SempItemStackSpy()
        context.register(stack, for: .calendar)
        context.shownTab = .calendar
        XCTAssertNil(context.frontItem.value)

        context.push(.collectionItem(itemId: "i1", databaseKey: nil, tab: .calendar), in: .calendar)
        context.closeLostSpaces()
        XCTAssertEqual(context.frontItem.value, "i1")

        context.shownTab = .overview
        XCTAssertNil(context.frontItem.value)
    }

    // MARK: - Helpers
    /// A navigation whose pages are led to by `path`, with the stack it pushes onto.
    @MainActor
    private func navigation(over path: [NoteEditorPathStep]) -> (NavigationContext, SempItemStackSpy) {
        let context = NavigationContext()
        context.pagePath = { _, _ in path }
        let stack = SempItemStackSpy()
        context.register(stack, for: .calendar)
        return (context, stack)
    }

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

        try await eventually { stack.pushed.count == 2 && stack.sheets.count == 2 }
        XCTAssertEqual(
            Set(stack.pushed),
            [
                .collectionItem(itemId: "p1", databaseKey: "projects", tab: .calendar, space: space),
                .collectionItem(itemId: "c1", databaseKey: "companies", tab: .calendar, space: space)
            ]
        )
        XCTAssertEqual(
            Set(stack.sheets),
            [
                .details(ItemDetailsTarget(kind: .task, id: "t1", space: space)),
                .details(ItemDetailsTarget(kind: .event, id: "e1", space: space))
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
    var dismissals = 0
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

    func dismissPresented() {
        dismissals += 1
    }

    var presented: AppDestination? { sheets.last }
}
