import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// A collection of an app module that is switched off leaves the real NavigatorUI stack of its tab on its own, from
/// whatever place in the stack it is: the top screen at once, a covered one once the screens above it are gone, and
/// nothing else on the stack is touched.
final class AppModuleSwitchOffNavigationTests: XCTestCase {

    // MARK: - Properties
    private let books = CollectionTarget.whole(databaseKey: "books", databaseId: nil)
    private let projects = CollectionTarget.whole(databaseKey: "projects", databaseId: nil)

    // MARK: - Tests
    @MainActor
    func testACollectionThatAsksToCloseLeavesTheStackFromTheTop() async throws {
        let booksModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [books: booksModel]
        let window = try SceneWindow()
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)

        scene.navigation.push(.collection(books), in: .overview)
        XCTAssertEqual(overview.navigator.count, 1)
        try await Task.sleep(for: .milliseconds(500))
        booksModel.emit(.close)

        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertEqual(overview.navigator.count, 0, "The collection must leave the stack on its own")
        XCTAssertFalse(window.presentsSheet)
        window.close()
    }

    @MainActor
    func testACoveredCollectionLeavesOnceTheScreenAboveItIsGoneAndNothingElseIsTouched() async throws {
        let booksModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [books: booksModel]
        let window = try SceneWindow()
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.collection(books), in: .overview)
        try await Task.sleep(for: .milliseconds(500))
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(overview.navigator.count, 2)

        booksModel.emit(.close)
        try await Task.sleep(for: .milliseconds(800))

        XCTAssertEqual(overview.navigator.count, 2, "The screen above the collection stays")
        XCTAssertEqual(window.stackTitle, "Other")
        overview.navigator.pop()
        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertEqual(overview.navigator.count, 0, "The collection must not be shown again once it is revealed")
        window.close()
    }

    @MainActor
    func testACollectionThatDoesNotAskToCloseStaysOnTheStack() async throws {
        let projectsModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [projects: projectsModel]
        let window = try SceneWindow()
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)

        scene.navigation.push(.collection(projects), in: .overview)
        try await Task.sleep(for: .milliseconds(1_000))

        XCTAssertEqual(overview.navigator.count, 1)
        window.close()
    }
}

// MARK: - Helpers
private extension AppModuleSwitchOffNavigationTests {

    /// How many screens the stack shows above its root.
    @MainActor
    func depth(of stack: NavigatorStackAdapter) -> Int {
        stack.navigator.count
    }

    /// The stack registered for the Overview tab, once the tab's stack appeared and registered.
    @MainActor
    func registeredStack(of scene: AppComposition) async throws -> NavigatorStackAdapter {
        try await eventually { scene.navigation.stack(for: .overview) != nil }
        return try XCTUnwrap(
            scene.navigation.stack(for: .overview) as? NavigatorStackAdapter,
            "The Overview tab must register its NavigatorUI stack"
        )
    }
}
