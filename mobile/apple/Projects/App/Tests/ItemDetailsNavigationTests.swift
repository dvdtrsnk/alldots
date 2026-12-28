import CoreKit
import XCTest

@testable import Alldots

final class ItemDetailsNavigationTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testAnAttendeesPersonClosesTheSheetAndOpensOnTheStackOfItsTab() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let overview = StackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        AppItemDetailsRouter(context: context, tab: .calendar).showPerson(personId: "p-eva")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(calendar.pushed, [.collectionItem(itemId: "p-eva", databaseKey: "people", tab: .calendar)])
        XCTAssertTrue(calendar.sheets.isEmpty)
        XCTAssertEqual(overview.dismissals, 0)
        XCTAssertTrue(overview.pushed.isEmpty)
    }

    @MainActor
    func testAnEventSharedToASpaceClosesTheSheetAndOpensTheSpaceEventSheetOnItsTab() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let overview = StackSpy()
        context.register(calendar, for: .calendar)
        context.register(overview, for: .overview)
        AppItemDetailsRouter(context: context, tab: .calendar).showSharedEvent(spaceId: "s1", eventId: "space-e1")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(
            calendar.sheets,
            [.details(ItemDetailsTarget(kind: .event, id: "space-e1", tab: .calendar, space: "s1"))]
        )
        XCTAssertTrue(calendar.pushed.isEmpty)
        XCTAssertEqual(overview.dismissals, 0)
        XCTAssertTrue(overview.sheets.isEmpty)
    }

    @MainActor
    func testAnAttendeesPersonOpensOnTheTabUnderAnEventSheetWhosePageCoversIt() {
        let context = NavigationContext()
        let calendar = StackSpy()
        let page = StackSpy()
        context.register(calendar, for: .calendar)
        context.cover(.calendar, with: page)
        AppItemDetailsRouter(context: context, tab: .calendar).showPerson(personId: "p-eva")
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(calendar.pushed, [.collectionItem(itemId: "p-eva", databaseKey: "people", tab: .calendar)])
        XCTAssertTrue(page.pushed.isEmpty)
        XCTAssertTrue(context.stack(for: .calendar) === calendar)
        context.uncover(.calendar, from: page)
        XCTAssertTrue(context.stack(for: .calendar) === calendar, "The closing sheet must not take the tab again")
    }

    // MARK: - Moves
    @MainActor
    func testAMoveOfTheSheetsItemIsRecordedForTheSheetToBeExchanged() {
        let cases: [(name: String, kind: ItemKind, sheetId: String, itemId: String, moved: String)] = [
            ("task", .task, "t1", "t1", "t1"),
            ("event", .event, "e1", "e1", "e1"),
            ("occurrence of a series", .task, "s@2026-10-16", "s", "s"),
            // A stored occurrence of a repeating event has an id of its own: the sheet follows its series.
            ("stored occurrence of an event", .event, "stored", "series", "stored")
        ]
        for item in cases {
            let context = NavigationContext()
            let calendar = StackSpy()
            context.register(calendar, for: .calendar)
            AppItemDetailsRouter(context: context, tab: .calendar, space: "s1")
                .itemMoved(kind: item.kind, sheetId: item.sheetId, itemId: item.itemId, spaceId: nil)
            XCTAssertEqual(context.moved.moves, [move(item.moved, "s1", nil)], item.name)
            XCTAssertEqual(calendar.dismissals, 0, item.name)
        }
    }

    @MainActor
    func testATaskWhoseOccurrenceTheMoveStoredOpensUnderItsNewId() {
        let context = NavigationContext()
        let calendar = StackSpy()
        context.register(calendar, for: .calendar)
        AppItemDetailsRouter(context: context, tab: .calendar)
            .itemMoved(kind: .task, sheetId: "s@2026-10-16", itemId: "stored", spaceId: "s1")
        XCTAssertEqual(context.moved.moves, [])
        XCTAssertEqual(calendar.dismissals, 1)
        XCTAssertEqual(
            calendar.sheets, [.details(ItemDetailsTarget(kind: .task, id: "stored", tab: .calendar, space: "s1"))]
        )
    }

    /// A sheet that has a question open is not exchanged until it is answered.
    @MainActor
    func testTheSheetOfAMovedItemWaitsForItsOpenQuestion() async throws {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let own = ScriptedItemDetailsScreenModel(state: ItemDetailsState(kind: .task))
        models.scriptedItemDetails = own
        let scene = AppComposition(models: models)
        let window = try SceneWindow(closedAfter: self)
        try await window.show(AppScene(composition: scene))
        scene.navigation.select(.calendar)
        try await eventually { scene.navigation.stack(for: .calendar) != nil }
        scene.navigation.showDetails(kind: .task, id: "i1", from: .calendar)
        try await eventually { own.observations == 1 }
        own.publish(ItemDetailsState(kind: .task, askingScope: true))
        try await Task.sleep(for: .milliseconds(200))

        scene.navigation.moved.record(move("i1", nil, "s1"))
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(space.itemDetails, [], "Held by the question")

        own.publish(ItemDetailsState(kind: .task))
        try await eventually { space.itemDetails == ["i1"] }
        window.close()
    }

    /// A task and an event moved into a shared project and out of it are made by the new tenant's factory once, also
    /// when the same move is told again by the scene.
    @MainActor
    func testTheSheetOfAMovedItemIsMadeByItsNewTenantOnce() async throws {
        for kind in [ItemKind.task, .event] {
            let space = RecordingSpaceModels()
            let models = SignedInModels()
            models.spaceModels["s1"] = space
            let own = ScriptedItemDetailsScreenModel(state: ItemDetailsState(kind: kind))
            models.scriptedItemDetails = own
            let scene = AppComposition(models: models)
            let window = try SceneWindow(closedAfter: self)
            try await window.show(AppScene(composition: scene))
            scene.navigation.select(.calendar)
            try await eventually { scene.navigation.stack(for: .calendar) != nil }
            scene.navigation.showDetails(kind: kind, id: "i1", from: .calendar)
            try await eventually { own.observations == 1 }

            own.emit(.moved(itemId: "i1", spaceId: "s1"))
            try await eventually { space.itemDetails == ["i1"] }
            scene.navigation.moved.record(move("i1", nil, "s1"))
            try await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual(space.itemDetails, ["i1"], "\(kind): made by the new tenant once")

            try await eventually { space.itemDetailsModels.first?.observations == 1 }
            space.itemDetailsModels.first?.emit(.moved(itemId: "i1", spaceId: nil))
            try await eventually { models.ownContentModels.filter { $0 == "details" }.count == 2 }
            XCTAssertEqual(space.itemDetails, ["i1"], "\(kind)")
            window.close()
        }
    }
}

// MARK: - Fixtures
@MainActor
private func move(_ itemId: String, _ from: String?, _ to: String?) -> MovedItem {
    MovedItem(itemId: itemId, from: from, to: to, everything: false)
}

// MARK: - Spies
@MainActor
private final class StackSpy {

    // MARK: - Properties
    var pushed: [AppDestination] = []
    var sheets: [AppDestination] = []
    private(set) var dismissals = 0
}

// MARK: - Protocol conformance
extension StackSpy: StackNavigating {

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
}
