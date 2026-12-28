import CoreKit
import XCTest

@testable import CollectionsFeature

final class CollectionViewModelTests: XCTestCase {

    // MARK: - Properties
    private let loaded = CollectionState(
        phase: .content,
        header: CollectionHeader(
            databaseId: "db", key: "projects", name: "Projects", icon: nil, color: nil, searchPlaceholder: nil
        )
    )

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedCollectionScreenModel(state: CollectionState())
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        model.publish(loaded)
        try await eventually { viewModel.state == self.loaded }
        XCTAssertEqual(viewModel.state, loaded)
        let failed = CollectionState(phase: .error, failure: .unavailable)
        model.publish(failed)
        try await eventually { viewModel.state == failed }
        XCTAssertEqual(viewModel.state, failed)
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testIntentsAreForwardedAndNothingIsRoutedWithoutAnEffect() {
        let model = ScriptedCollectionScreenModel(state: loaded)
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        viewModel.send(.search("web"))
        viewModel.send(.filter(.open))
        viewModel.send(.write(.create(title: "New")))
        XCTAssertEqual(model.actions, [.search("web"), .filter(.open), .write(.create(title: "New"))])
        XCTAssertTrue(router.items.isEmpty && router.events.isEmpty)
    }

    @MainActor
    func testOnlyAListOfHealthRecordsWithoutATableAsksForItToNameTheOwners() {
        let cases: [(key: String, table: CollectionTable?, expected: [CollectionAction])] = [
            (DatabaseKey.healthRecords, nil, [.table(.show)]),
            (DatabaseKey.healthRecords, CollectionTable(titleKey: "title", titleName: "T", columns: [], cells: [:]), []),
            (DatabaseKey.tasks, nil, [])
        ]
        for row in cases {
            let header = CollectionHeader(
                databaseId: "d1", key: row.key, name: "Name", icon: nil, color: nil, searchPlaceholder: nil
            )
            let model = ScriptedCollectionScreenModel(
                state: CollectionState(phase: .content, header: header, table: row.table)
            )

            CollectionViewModel(model: model, router: RouterSpy()).showOwners()

            XCTAssertEqual(model.actions, row.expected, row.key)
        }
    }

    @MainActor
    func testTheNameOfARefusedNewItemWaitsForTheNextSheet() async throws {
        let model = ScriptedCollectionScreenModel(state: loaded)
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        let observer = Task { await viewModel.observe() }
        viewModel.send(.write(.create(title: "Blood test")))
        XCTAssertEqual(viewModel.refusedName, "")

        model.emit(.createRefused)
        try await eventually { viewModel.refusedName == "Blood test" }
        XCTAssertEqual(viewModel.refusedName, "Blood test")

        viewModel.send(.write(.create(title: "Blood test 2")))
        XCTAssertEqual(viewModel.refusedName, "")
        observer.cancel()
    }

    @MainActor
    func testADropOnAnotherSectionMovesEachItemThatCameFromElsewhere() {
        let client = CollectionSection(kind: .option, key: "client", label: "Client", color: nil, rows: [])
        let unsorted = CollectionSection(kind: .unsorted, key: "", label: "", color: nil, rows: [])
        var state = loaded
        state.sections = [client, unsorted]
        state.sectionsMovable = true
        let model = ScriptedCollectionScreenModel(state: state)
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        let dropped = [
            CollectionItemTransfer(id: "p1", title: "Alpha", section: ""),
            CollectionItemTransfer(id: "p2", title: "Beta", section: "client"),
            CollectionItemTransfer(id: "p3", title: "Gamma", section: "home")
        ]
        CollectionItemTransfer.moves(dropped, to: client).forEach(viewModel.send)
        CollectionItemTransfer.moves(dropped, to: unsorted).forEach(viewModel.send)
        XCTAssertEqual(
            model.actions,
            [
                .moveToSection(itemId: "p1", fromSection: "", toSection: "client"),
                .moveToSection(itemId: "p3", fromSection: "home", toSection: "client"),
                .moveToSection(itemId: "p2", fromSection: "client", toSection: ""),
                .moveToSection(itemId: "p3", fromSection: "home", toSection: "")
            ]
        )
    }

    @MainActor
    func testADropOnASectionSendsNothingForARowThatTakesNoOtherSection() {
        let row = CollectionRow(
            id: "p1", title: "Alpha", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
            takesNewParent: true, takesNewSection: false
        )
        let client = CollectionSection(kind: .option, key: "client", label: "Client", color: nil, rows: [])
        let unsorted = CollectionSection(kind: .unsorted, key: "", label: "", color: nil, rows: [row])

        XCTAssertTrue(row.isLiftable)
        XCTAssertEqual(CollectionItemTransfer.moves([CollectionItemTransfer(row, in: unsorted)], to: client), [])

        let placed = CollectionRow(
            id: "p2", title: "Beta", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil,
            takesNewParent: false, takesNewSection: true
        )
        XCTAssertTrue(placed.isLiftable)
        XCTAssertEqual(CollectionItemTransfer.moves([CollectionItemTransfer(placed, in: unsorted)], under: "p1"), [])
    }

    @MainActor
    func testADraggedRowCarriesItsIdTitleAndTheSectionItLeaves() {
        let row = CollectionRow(
            id: "p1", title: "Alpha", group: nil, date: nil, subtitle: [], fileType: nil, rating: nil
        )
        let section = CollectionSection(kind: .option, key: "client", label: "Client", color: nil, rows: [row])
        XCTAssertEqual(
            CollectionItemTransfer(row, in: section),
            CollectionItemTransfer(id: "p1", title: "Alpha", section: "client")
        )
    }

    @MainActor
    func testOpenItemEffectsBecomeRouterCallsIncludingOnesRaisedBeforeObservation() async throws {
        let model = ScriptedCollectionScreenModel(
            state: loaded,
            effects: [.openItem(itemId: "p1", databaseKey: "projects"), .openItem(itemId: "x", databaseKey: nil)]
        )
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { router.items.count == 2 }
        XCTAssertEqual(router.items, ["p1:projects", "x:-"])
        model.emit(.openItem(itemId: "p2", databaseKey: "people", spaceId: "s1"))
        try await eventually { router.items.count == 3 }
        XCTAssertEqual(router.items.last, "p2:people")
        XCTAssertEqual(router.itemSpaces, [nil, nil, "s1"])
        observer.cancel()
    }

    @MainActor
    func testTheCloseEffectMarksTheScreenAsClosingAndRoutesNothing() async throws {
        let model = ScriptedCollectionScreenModel(state: CollectionState(), effects: [.close])
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        XCTAssertFalse(viewModel.isClosing, "An effect nobody observed yet closes nothing")
        let observer = Task { await viewModel.observe() }
        try await eventually { viewModel.isClosing }
        XCTAssertTrue(viewModel.isClosing)
        XCTAssertTrue(router.items.isEmpty && router.events.isEmpty)
        observer.cancel()
    }

    @MainActor
    func testARevealedScreenTakesTheModelsStateWithoutBeingObserved() {
        let model = ScriptedCollectionScreenModel(state: loaded)
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        XCTAssertEqual(viewModel.state.header?.name, "Projects")
        // The shared ViewModel finished while the screen was covered and nobody observed it.
        model.publish(CollectionState())
        XCTAssertEqual(viewModel.state.header?.name, "Projects", "Nothing observes, so the copy is still the old one")
        viewModel.takeCurrentState()
        XCTAssertEqual(viewModel.state, CollectionState())
        XCTAssertNil(viewModel.state.header, "Nothing of the finished screen is left to render")
        XCTAssertEqual(model.observations, 0)
    }

    @MainActor
    func testAnEffectOtherThanCloseLeavesTheScreenOpen() async throws {
        let model = ScriptedCollectionScreenModel(state: loaded, effects: [.openItem(itemId: "p1", databaseKey: nil)])
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { router.items.count == 1 }
        XCTAssertFalse(viewModel.isClosing)
        observer.cancel()
    }

    @MainActor
    func testAnEventOpensTheSharedEventSheetInsteadOfTheGenericItem() async throws {
        let model = ScriptedCollectionScreenModel(
            state: loaded,
            effects: [.openItem(itemId: "e1", databaseKey: "events")]
        )
        let router = RouterSpy()
        let viewModel = CollectionViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { !router.events.isEmpty }
        XCTAssertEqual(router.events, ["e1"])
        XCTAssertTrue(router.items.isEmpty)
        observer.cancel()
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: AnyObject?
        var viewModel: CollectionViewModel?
        do {
            let model = ScriptedCollectionScreenModel(state: loaded)
            weakModel = model
            viewModel = CollectionViewModel(model: model, router: RouterSpy())
        }
        XCTAssertNotNil(weakModel)
        XCTAssertNotNil(viewModel)
        viewModel = nil
        XCTAssertNil(weakModel)
    }

    @MainActor
    func testBothAnswersOfTheMoveQuestionAreSentOnce() {
        let model = ScriptedCollectionScreenModel(state: loaded)
        let viewModel = CollectionViewModel(model: model, router: RouterSpy())
        viewModel.send(.confirmMove)
        viewModel.send(.dismissMove)
        XCTAssertEqual(model.actions, [.confirmMove, .dismissMove])
    }
}
