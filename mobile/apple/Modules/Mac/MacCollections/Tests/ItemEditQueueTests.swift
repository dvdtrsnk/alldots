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

    // MARK: - Leaving
    func testWhatWaitsIsWrittenAlsoWhenNobodyFollowsTheItemAnyMore() async throws {
        let model = ScriptedItemScreenModel(state: saving)
        weak var released: ItemEditQueue?
        do {
            let queue = ItemEditQueue()
            released = queue
            let store = ItemStore(model)
            queue.save(.rename("A"), in: store)
            queue.save(flag(true), in: store)
        }
        XCTAssertEqual(model.actions, [])
        model.publish(ready)
        for _ in 0..<200 where model.actions.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(model.actions, [.edit(.rename("A")), .edit(flag(true))])
        for _ in 0..<200 where released != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(released)
    }

    func testAnItemThatCannotBeReadLetsTheQueueGo() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .unavailable))
        weak var released: ItemEditQueue?
        do {
            let queue = ItemEditQueue()
            released = queue
            queue.save(.rename("A"), in: ItemStore(model))
        }
        for _ in 0..<200 where released != nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertNil(released)
        XCTAssertEqual(model.actions, [])
    }
}
