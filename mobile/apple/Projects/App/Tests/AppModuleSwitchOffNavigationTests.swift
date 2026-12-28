import CoreKit
import NavigatorUI
import XCTest

@testable import Alldots

/// A screen of an app module that is switched off leaves the real NavigatorUI stack of its tab, or the sheet that
/// shows it, on its own: a collection from whatever place in the stack it is (the top screen at once, a covered one
/// once the screens above it are gone), an item that is pushed or in a sheet, and the page of an item. Nothing else on
/// the stack is touched.
final class AppModuleSwitchOffNavigationTests: XCTestCase {

    // MARK: - Properties
    private let books = CollectionTarget.whole(databaseKey: "books", databaseId: nil)

    // MARK: - Collections
    @MainActor
    func testACollectionThatAsksToCloseLeavesTheStackFromTheTop() async throws {
        let booksModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [books: booksModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)

        scene.navigation.push(.collection(books, tab: .overview), in: .overview)
        XCTAssertEqual(overview.navigator.count, 1)
        // An effect raised before the screen observes waits for it, so no pause is needed before the close.
        booksModel.emit(.close)

        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertEqual(overview.navigator.count, 0, "The collection must leave the stack on its own")
        XCTAssertFalse(window.presentsSheet)
        window.close()
    }

    @MainActor
    func testACollectionThatAsksToCloseLeavesTheScreenBelowItOnTheStack() async throws {
        let booksModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [books: booksModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        scene.navigation.push(.collection(books, tab: .overview), in: .overview)
        XCTAssertEqual(overview.navigator.count, 2)

        booksModel.emit(.close)

        try await eventually { self.depth(of: overview) == 1 }
        XCTAssertEqual(overview.navigator.count, 1, "Only the collection leaves")
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(window.stackTitle, "Other", "The screen below the collection stays")
        window.close()
    }

    @MainActor
    func testACoveredCollectionLeavesOnceTheScreenAboveItIsGoneAndNothingElseIsTouched() async throws {
        let booksModel = ScriptedCollectionScreenModel(state: CollectionState())
        let models = SignedInModels()
        models.scriptedCollections = [books: booksModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.collection(books, tab: .overview), in: .overview)
        try await eventually { booksModel.observations > 0 }
        XCTAssertGreaterThan(booksModel.observations, 0, "The collection must be observed while it is the top screen")
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(overview.navigator.count, 2)

        let observedWhileOnTop = booksModel.observations
        booksModel.emit(.close)
        // Nothing is to happen, so there is no condition to wait for: the pause is long enough for a screen that
        // took the effect while covered to have left.
        try await Task.sleep(for: .milliseconds(800))

        XCTAssertEqual(booksModel.observations, observedWhileOnTop, "A covered collection must not observe")
        XCTAssertEqual(overview.navigator.count, 2, "The screen above the collection stays")
        XCTAssertEqual(window.stackTitle, "Other")
        overview.navigator.pop()
        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertGreaterThan(booksModel.observations, observedWhileOnTop, "A revealed collection observes again")
        XCTAssertEqual(overview.navigator.count, 0, "The collection must not be shown again once it is revealed")
        window.close()
    }

    // MARK: - Items
    @MainActor
    func testAnItemSheetOfAnAppModuleThatIsSwitchedOffLeavesTheWindow() async throws {
        let bookModel = ScriptedItemScreenModel(state: ItemState())
        let models = SignedInModels()
        models.scriptedItems = ["b1": bookModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.presentSheet(.itemSheet(itemId: "b1", databaseKey: "books", tab: .overview), from: .overview)
        try await eventually { window.presentsSheet }
        XCTAssertTrue(window.presentsSheet, "The window must show the item sheet")

        bookModel.publish(ItemState(deleted: true))

        try await eventually { !window.presentsSheet }
        XCTAssertFalse(window.presentsSheet, "The sheet of the item must close on its own")
        XCTAssertNil(overview.navigator.presentingSheetOrCover)
        window.close()
    }

    @MainActor
    func testAnItemPushedOntoTheStackLeavesItAndTheScreenBelowItStays() async throws {
        let bookModel = ScriptedItemScreenModel(state: ItemState())
        let models = SignedInModels()
        models.scriptedItems = ["b1": bookModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        scene.navigation.push(.collectionItem(itemId: "b1", databaseKey: "books", tab: .overview), in: .overview)
        try await eventually { self.depth(of: overview) == 2 }
        XCTAssertEqual(overview.navigator.count, 2)

        bookModel.publish(ItemState(deleted: true))

        try await eventually { self.depth(of: overview) == 1 }
        XCTAssertEqual(overview.navigator.count, 1, "Only the item leaves")
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(window.stackTitle, "Other")
        window.close()
    }

    @MainActor
    func testACoveredItemLeavesOnceTheScreenAboveItIsGoneAndNothingElseIsTouched() async throws {
        let bookModel = ScriptedItemScreenModel(state: ItemState())
        let models = SignedInModels()
        models.scriptedItems = ["b1": bookModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.collectionItem(itemId: "b1", databaseKey: "books", tab: .overview), in: .overview)
        try await eventually { bookModel.observations > 0 }
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        try await eventually { window.stackTitle == "Other" }
        let observedWhileOnTop = bookModel.observations

        bookModel.publish(ItemState(deleted: true))
        // Nothing is to happen, so there is no condition to wait for.
        try await Task.sleep(for: .milliseconds(800))

        XCTAssertEqual(bookModel.observations, observedWhileOnTop, "A covered item must not observe")
        XCTAssertEqual(overview.navigator.count, 2, "The screen above the item stays")
        XCTAssertEqual(window.stackTitle, "Other")
        overview.navigator.pop()
        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertGreaterThan(bookModel.observations, observedWhileOnTop, "A revealed item observes again")
        XCTAssertEqual(overview.navigator.count, 0, "The item must leave once it is revealed")
        window.close()
    }

    // MARK: - Pages
    @MainActor
    func testThePageOfAnItemThatIsGoneLeavesTheStackAndTheScreenBelowItStays() async throws {
        let page = NoteEditorSource.page(itemId: "p1", titleEditable: false)
        let pageModel = ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
        let models = SignedInModels()
        models.scriptedNotes = [page: pageModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        scene.navigation.push(.notes(itemId: "p1", tab: .overview), in: .overview)
        XCTAssertEqual(overview.navigator.count, 2)

        pageModel.emit(.close)

        try await eventually { self.depth(of: overview) == 1 }
        XCTAssertEqual(overview.navigator.count, 1, "Only the page leaves")
        try await eventually { window.stackTitle == "Other" }
        XCTAssertEqual(window.stackTitle, "Other")
        window.close()
    }

    @MainActor
    func testACoveredPageLeavesOnceTheScreenAboveItIsGoneAndNothingElseIsTouched() async throws {
        let page = NoteEditorSource.page(itemId: "p1", titleEditable: false)
        let pageModel = ScriptedNoteEditorScreenModel(state: NoteEditorState(phase: .loading, maxIndent: 5))
        let models = SignedInModels()
        models.scriptedNotes = [page: pageModel]
        let window = try SceneWindow(closedAfter: self)
        let scene = AppComposition(models: models)
        try await window.show(AppScene(composition: scene))
        let overview = try await registeredStack(of: scene)
        scene.navigation.push(.notes(itemId: "p1", tab: .overview), in: .overview)
        try await eventually { pageModel.observations > 0 }
        scene.navigation.push(.pending(title: "Other"), in: .overview)
        try await eventually { window.stackTitle == "Other" }
        let observedWhileOnTop = pageModel.observations

        pageModel.emit(.close)
        // Nothing is to happen, so there is no condition to wait for.
        try await Task.sleep(for: .milliseconds(800))

        XCTAssertEqual(pageModel.observations, observedWhileOnTop, "A covered page must not observe")
        XCTAssertEqual(overview.navigator.count, 2, "The screen above the page stays")
        XCTAssertEqual(window.stackTitle, "Other")
        overview.navigator.pop()
        try await eventually { self.depth(of: overview) == 0 }
        XCTAssertGreaterThan(pageModel.observations, observedWhileOnTop, "A revealed page observes again")
        XCTAssertEqual(overview.navigator.count, 0, "The page must leave once it is revealed")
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
