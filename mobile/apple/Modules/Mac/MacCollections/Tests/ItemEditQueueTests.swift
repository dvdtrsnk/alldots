import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemEditQueueTests: XCTestCase {

    // MARK: - Properties
    private let ready = ItemState(phase: .content)
    private let saving = ItemState(phase: .content, saving: true)

    private func flag(_ isOn: Bool) -> ItemAction.Edit { .setFlag(propertyKey: "pinned", isOn: isOn) }

    // MARK: - Order
    func testEditsAreWrittenOneAtATimeAndALaterValueReplacesTheOneThatWaits() {
        let model = ScriptedItemScreenModel(state: ready)
        let store = ItemStore(model)
        let queue = ItemEditQueue()
        queue.save(.rename("A"), in: store)
        queue.save(flag(true), in: store)
        queue.save(flag(false), in: store)
        XCTAssertEqual(model.actions, [.edit(.rename("A"))])
        queue.follow(saving, in: store)
        XCTAssertEqual(model.actions.count, 1)
        queue.follow(ready, in: store)
        XCTAssertEqual(model.actions, [.edit(.rename("A")), .edit(flag(false))])
        XCTAssertTrue(queue.isBusy)
        queue.follow(ready, in: store)
        XCTAssertFalse(queue.isBusy)
    }

    func testAnEditWaitsUntilTheItemIsRead() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let store = ItemStore(model)
        let queue = ItemEditQueue()
        queue.save(.addChoice(propertyKey: "tags", label: "New"), in: store)
        XCTAssertEqual(model.actions, [])
        queue.follow(ready, in: store)
        XCTAssertEqual(model.actions, [.edit(.addChoice(propertyKey: "tags", label: "New"))])
    }

    func testAChoiceClickedWhileANewOneIsMadeKeepsTheNewOne() {
        let model = ScriptedItemScreenModel(state: ready)
        let store = ItemStore(model)
        let queue = ItemEditQueue()
        queue.save(.addChoice(propertyKey: "tags", label: "New"), in: store)
        queue.toggle("home", of: "tags", in: store)
        let options = ["home", "new"].map { FieldOption(key: $0, label: $0, color: nil) }
        let tags = FieldView(
            propertyKey: "tags",
            name: "Tags",
            kind: .multiSelect,
            content: .choices([options[1]]),
            options: options,
            editable: true,
            origin: nil
        )
        queue.follow(ItemState(phase: .content, fields: [tags]), in: store)
        XCTAssertEqual(model.actions.last, .edit(.setChoices(propertyKey: "tags", keys: ["home", "new"])))
    }

    func testARelationIsPointedThroughAnOpenPicker() {
        let model = ScriptedItemScreenModel(state: ready)
        let store = ItemStore(model)
        let queue = ItemEditQueue()
        queue.save(.removeTarget(propertyKey: "people", targetId: "a"), in: store)
        queue.choose("b", for: "people", in: store)
        queue.follow(ready, in: store)
        XCTAssertEqual(
            Array(model.actions.dropFirst()),
            [.picker(.open(propertyKey: "people")), .picker(.choose(targetId: "b"))]
        )
    }

    func testAfterARefusalTheNextEditWaitsForTheItemToBeReadAgain() async throws {
        let refused = ItemState(phase: .content, writeFailure: ItemWriteFailure(propertyKey: nil, kind: .rejected))
        let model = ScriptedItemScreenModel(state: ready)
        let store = ItemStore(model)
        let queue = ItemEditQueue(settling: .milliseconds(30))
        queue.save(.rename("A"), in: store)
        queue.save(flag(true), in: store)
        queue.follow(refused, in: store)
        XCTAssertEqual(model.actions.count, 1)
        for _ in 0..<100 where model.actions.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.actions.last, .edit(flag(true)))
    }
}

@MainActor
final class CollectionBulkEditTests: XCTestCase {

    // MARK: - Choices
    func testAChoiceIsAddedToEveryItemThatLacksItAndEachKeepsItsOwn() {
        let table = table(["a": ["home"], "b": ["work"], "c": ["home", "work"]])
        XCTAssertEqual(table.choices(adding: ["work"], removing: [], of: "tags", for: ["a", "b", "c"]), [
            .setChoices(itemIds: ["a"], propertyKey: "tags", keys: ["home", "work"])
        ])
        XCTAssertEqual(table.choices(adding: [], removing: ["home"], of: "tags", for: ["a", "b", "c"]), [
            .setChoices(itemIds: ["a"], propertyKey: "tags", keys: []),
            .setChoices(itemIds: ["c"], propertyKey: "tags", keys: ["work"])
        ])
        XCTAssertEqual(table.choices(adding: ["work"], removing: [], of: "missing", for: ["a"]), [])
    }

    // MARK: - Sections
    func testSectionsStandForThePropertyThatHasTheirChoices() {
        var state = CollectionState(phase: .content, table: table([:]))
        state.sections = [CollectionSection(kind: .option, key: "home", label: "Home", color: nil, rows: [])]
        XCTAssertNil(state.sectionPropertyKey)
        state.sectionsMovable = true
        XCTAssertEqual(state.sectionPropertyKey, "tags")
        state.sections = [CollectionSection(kind: .month, key: "2026-12", label: "", color: nil, rows: [])]
        XCTAssertNil(state.sectionPropertyKey)
    }

    // MARK: - Uploads
    func testFilesAreUploadedOneAfterTheOtherAndAnUnreadableOneIsNamed() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = ["a.txt", "b.txt"].map { folder.appendingPathComponent($0) }
        for file in files { try Data("x".utf8).write(to: file) }
        let queue = UploadQueue()
        var names: [String] = []
        let send: (CollectionAction) -> Void = { action in
            if case .write(.upload(let name, _, _)) = action { names.append(name) }
        }
        queue.add([files[0], folder.appendingPathComponent("missing.txt"), files[1]], send: send)
        for _ in 0..<200 where names.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(names, ["a.txt"])
        queue.follow(false, send: send)
        for _ in 0..<200 where names.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(names, ["a.txt", "b.txt"])
        XCTAssertEqual(queue.unreadable, "missing.txt")
        XCTAssertEqual(queue.progress?.total, 3)
        queue.follow(false, send: send)
        XCTAssertNil(queue.progress)
    }

    // MARK: - Helpers
    private func table(_ held: [String: [String]]) -> CollectionTable {
        let options = ["home", "work"].map { FieldOption(key: $0, label: $0, color: nil) }
        return CollectionTable(
            titleKey: "name",
            titleName: "Name",
            columns: [CollectionColumn(propertyKey: "tags", name: "Tags", kind: .multiSelect, options: options)],
            cells: held.mapValues { keys in
                ["tags": CollectionCell(content: .choices(options.filter { keys.contains($0.key) }))]
            }
        )
    }
}
