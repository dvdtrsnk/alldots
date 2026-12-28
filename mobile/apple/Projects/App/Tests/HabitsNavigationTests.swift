import CoreKit
import DesignSystem
import NavigatorUI
import OverviewFeature
import SwiftUI
import XCTest

@testable import Alldots

/// The routes of the habits: the Overview row pushes the screen onto its own stack, and the task of a habit opens as a
/// sheet over the sheet of the habit.
final class HabitsNavigationTests: XCTestCase {

    @MainActor
    func testTheHabitsRowOfTheOverviewPushesTheHabitsOntoTheOverviewStack() {
        let context = NavigationContext()
        let overview = StackSpy()
        context.register(overview, for: .overview)
        AppOverviewRouter(context: context).show(.habits)
        XCTAssertEqual(overview.pushed, [.habits(tab: .overview)])
    }

    @MainActor
    func testTheHabitsScreenIsNotASheetAndThePresentationOfOtherDestinationsIsKept() {
        XCTAssertFalse(AppDestination.habits(tab: .overview).presentsAsSheet)
        XCTAssertEqual(AppDestination.habits(tab: .overview), .habits(tab: .overview))
        XCTAssertNotEqual(AppDestination.habits(tab: .overview), .habits(tab: .calendar))
    }

    /// The sheets of the habits take the environment of the habits screen, which a later screen of its stack may cover.
    @MainActor
    func testTheTaskOfAHabitIsObservedAndLeavesWhileTheHabitsUnderItAreCovered() async throws {
        let details = ScriptedItemDetailsScreenModel(state: ItemDetailsState(kind: .task))
        let models = SignedInModels()
        models.scriptedItemDetails = details
        let scene = AppComposition(models: models)
        let sheet = TaskSheet(details: scene.habitsRouter(in: .overview).taskDetails(taskId: "t1", spaceId: nil))
        let window = try SceneWindow(closedAfter: self)
        try await window.show(sheet)
        try await eventually { details.observations == 1 && window.presentsSheet }

        details.emit(.deleted)

        try await eventually { !window.presentsSheet }
        XCTAssertEqual(details.observations, 1, "The screen in front must observe its task")
        XCTAssertFalse(window.presentsSheet, "A task that is gone must close its sheet")
        window.close()
    }

    /// The task of a habit of a shared project opens over that project's tenant, and the sheet, which no stack knows,
    /// follows a move of the task itself.
    @MainActor
    func testTheTaskOfASharedHabitOpensInItsTenantAndFollowsAMove() async throws {
        let space = RecordingSpaceModels()
        let next = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        models.spaceModels["s2"] = next
        let scene = AppComposition(models: models)
        let sheet = TaskSheet(details: scene.habitsRouter(in: .overview).taskDetails(taskId: "t1", spaceId: "s1"))
        let window = try SceneWindow(closedAfter: self)
        try await window.show(sheet)
        try await eventually { space.itemDetails == ["t1"] }
        XCTAssertEqual(models.ownContentModels, [])

        scene.navigation.moved.record(MovedItem(itemId: "t1", from: "s1", to: "s2", everything: false))

        try await eventually { next.itemDetails == ["t1"] }
        XCTAssertEqual(space.itemDetails, ["t1"])
        window.close()
    }
}

// MARK: - Fixtures
/// The Podrobnosti of a habit's task in a sheet over a screen that is covered, with a later screen on its stack.
private struct TaskSheet: View {

    // MARK: - Dependencies
    let details: AnyView

    @Environment(\.navigator)
    private var navigator

    // MARK: - State
    @State private var isShown = true

    // MARK: - Body
    var body: some View {
        Color.clear
            .sheet(isPresented: $isShown) { details }
            .environment(\.isCovered, true)
            .environment(\.stackDepth, StackDepth(stack: navigator.id, count: navigator.count + 1, hasSheet: false))
    }
}

// MARK: - Spies
@MainActor
private final class StackSpy: StackNavigating {

    // MARK: - Properties
    private(set) var pushed: [AppDestination] = []

    var top: AppDestination? { pushed.last }

    // MARK: - Protocol conformance
    func push(_ destination: AppDestination) {
        pushed.append(destination)
    }

    func presentSheet(_ destination: AppDestination) {}

    func dismissPresented() {}
}
