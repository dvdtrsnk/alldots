import CoreKit
@testable import MacCollections
import MacKit
import XCTest

/// Where an edit made on the page of a collection goes, what becomes of a new item and which layout is kept.
@MainActor
final class CollectionWorkTests: XCTestCase {

    // MARK: - Properties
    private let suite = "CollectionWorkTests"
    private var work = CollectionWork()
    private let item = ScriptedItemScreenModel(state: ItemState(phase: .content))
    private var asked: [String] = []

    // MARK: - Setup
    override func setUp() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        work = CollectionWork(storage: ColumnStorage(defaults: defaults))
    }

    override func tearDown() async throws { UserDefaults.standard.removePersistentDomain(forName: suite) }

    // MARK: - Editing
    func testTheStatusOfOneProjectGoesThroughTheProjectAndOfMoreThroughTheTable() {
        let model = collection("projects")
        let status = ItemAction.Edit.setChoices(propertyKey: "status", keys: ["done"])
        edit(status, of: ["p1"], in: model)
        XCTAssertEqual(asked, ["p1"])
        XCTAssertEqual(item.actions, [.edit(status)])
        XCTAssertEqual(model.actions, [])
        edit(status, of: ["p1", "p2"], in: model)
        XCTAssertEqual(
            model.actions, [.table(.setChoices(itemIds: ["p1", "p2"], propertyKey: "status", keys: ["done"]))]
        )
    }

    func testAnotherValueAndAnotherDatabaseAreWrittenFromTheTable() {
        let books = collection("books")
        edit(.setChoices(propertyKey: "status", keys: ["done"]), of: ["b1"], in: books)
        XCTAssertEqual(books.actions, [.table(.setChoices(itemIds: ["b1"], propertyKey: "status", keys: ["done"]))])
        let projects = collection("projects")
        edit(.setFlag(propertyKey: "pinned", isOn: true), of: ["p1"], in: projects)
        XCTAssertEqual(projects.actions, [.table(.setFlag(itemIds: ["p1"], propertyKey: "pinned", isOn: true))])
        XCTAssertEqual(asked, [])
    }

    func testTagsOfSeveralItemsChangeByWhatChangedOnTheEditedOne() {
        let model = collection("files")
        let edit = ItemAction.Edit.setChoices(propertyKey: "tags", keys: ["home", "work"])
        self.edit(edit, of: ["a", "b"], on: "a", in: model)
        XCTAssertEqual(
            model.actions,
            [.table(.changeChoices(itemIds: ["a", "b"], propertyKey: "tags", added: ["work"], removed: []))]
        )
    }

    // MARK: - Creating
    func testAnItemNamedInThePanelOpensAndOneOfASectionGetsItsChoice() {
        let model = collection("projects")
        let store = CollectionStore(model)
        work.create("House", at: .page, in: store)
        XCTAssertEqual(model.actions, [.write(.create(title: "House"))])
        XCTAssertEqual(work.created("new", through: session)?.opens, true)
        XCTAssertEqual(item.actions, [])

        work.create("Roof", at: .section(id: "s", choice: "home"), in: store)
        XCTAssertEqual(work.created("roof", through: session)?.opens, false)
        XCTAssertEqual(asked, ["roof"])
        XCTAssertEqual(item.actions, [.edit(.setChoices(propertyKey: "tags", keys: ["home"]))])

        work.create("Loose", at: .section(id: "none", choice: nil), in: store)
        XCTAssertEqual(work.created("loose", through: session)?.opens, false)
        XCTAssertEqual(asked, ["roof"])
        XCTAssertNil(work.created("elsewhere", through: session))
    }

    func testTheNameOfARefusedItemGoesBackWhereItWasTyped() {
        let store = CollectionStore(collection("books"))
        work.create("Dune", at: .row, in: store)
        XCTAssertEqual(work.refusedTitle(at: .row), "")
        work.creationRefused()
        XCTAssertEqual(work.refusedTitle(at: .row), "Dune")
        XCTAssertEqual(work.refusedTitle(at: .page), "")
        XCTAssertNil(work.created("late", through: session))
        XCTAssertEqual(work.takeReopening(), .row)
        XCTAssertNil(work.takeReopening(), "a later failure shows the place again")
        XCTAssertEqual(work.refusedTitle(at: .row), "Dune")
        work.create("Emma", at: .row, in: store)
        XCTAssertEqual(work.refusedTitle(at: .row), "")
    }

    // MARK: - Layout
    func testOnlyAChosenLayoutIsKeptAndItComesBackOnceTheCollectionIsRead() {
        let model = collection("books")
        let store = CollectionStore(model)
        work.restoreLayout(of: store)
        XCTAssertEqual(model.actions, [])
        work.send(.selectLayout(.board), to: store)
        XCTAssertEqual(work.storage.layout(for: "books"), .board)

        let unread = ScriptedCollectionScreenModel(state: CollectionState(phase: .loading))
        work.restoreLayout(of: CollectionStore(unread))
        XCTAssertEqual(unread.actions, [])
        let reopened = collection("books")
        work.restoreLayout(of: CollectionStore(reopened))
        XCTAssertEqual(reopened.actions, [.selectLayout(.board)])
    }

    func testAFailedReadHasNoPlaceToKeepAnything() {
        var state = collection("books").state
        XCTAssertEqual(state.storageKey, "books")
        state.phase = .error
        XCTAssertNil(state.storageKey)
    }

    // MARK: - Helpers
    private func session(_ id: String) -> ItemSessions.Session? {
        asked.append(id)
        return ItemSessions.Session(id: id, store: ItemStore(item))
    }

    private func edit(
        _ edit: ItemAction.Edit,
        of ids: [String],
        on edited: String? = nil,
        in model: ScriptedCollectionScreenModel
    ) {
        work.edit(edit, of: ids, on: edited, in: CollectionStore(model), through: session)
    }

    private func collection(_ key: String) -> ScriptedCollectionScreenModel {
        let options = ["home", "work"].map { FieldOption(key: $0, label: $0, color: nil) }
        return ScriptedCollectionScreenModel(state: CollectionState(
            phase: .content,
            header: CollectionHeader(
                databaseId: "db", key: key, name: key, icon: nil, color: nil, searchPlaceholder: nil
            ),
            sectionPropertyKey: "tags",
            table: CollectionTable(
                titleKey: "name",
                titleName: "Name",
                columns: [CollectionColumn(propertyKey: "tags", name: "Tags", kind: .multiSelect, options: options)],
                cells: ["a": ["tags": CollectionCell(content: .choices([options[0]]))]]
            )
        ))
    }
}
