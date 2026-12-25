import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// The screens of the real scene when the items they show move to another tenant.
final class MovedDestinationTests: XCTestCase {

    private let project = AppDestination.collectionItem(itemId: "p1", databaseKey: "projects", tab: .overview)
    private let shared = MovedItem(itemId: "p1", from: nil, to: "s1", everything: true)

    // MARK: - Tests
    @MainActor
    func testAPageAsksTheNewTenantOnceForAMoveToldTwiceAlsoUnderALaterScreenAndASheet() async throws {
        let (scene, stack, space, window) = try await scene()
        scene.navigation.push(project, in: .overview)
        scene.navigation.push(.inbox(tab: .overview), in: .overview)
        scene.navigation.presentSheet(.calendars, from: .overview)

        scene.navigation.moved.record(shared)
        scene.navigation.moved.record(shared)
        try await eventually { space.items == ["p1"] }

        XCTAssertEqual(space.items, ["p1"])
        XCTAssertEqual(stack.navigator.count, 2)
        window.close()
    }

    @MainActor
    func testTheTasksOfAProjectStayTheSameScreen() async throws {
        let (scene, _, space, window) = try await scene()
        let tasks = AppDestination.tasks(TasksStart(tab: .all, projectId: "p1"), tab: .overview)
        scene.navigation.push(tasks, in: .overview)

        scene.navigation.moved.record(shared)
        try await Task.sleep(for: .milliseconds(300))

        XCTAssertEqual(space.tasks, [])
        XCTAssertEqual(tasks.moved(by: shared).screen, tasks.screen)
        window.close()
    }

    // MARK: - Helpers
    @MainActor
    private func scene() async throws
        -> (AppComposition, NavigatorStackAdapter, RecordingSpaceModels, SceneWindow) {
        let space = RecordingSpaceModels()
        let models = SignedInModels()
        models.spaceModels["s1"] = space
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        let stack = try XCTUnwrap(scene.navigation.stack(for: .overview) as? NavigatorStackAdapter)
        return (scene, stack, space, window)
    }
}
