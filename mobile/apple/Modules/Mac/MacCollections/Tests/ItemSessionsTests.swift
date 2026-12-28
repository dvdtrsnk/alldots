import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ItemSessionsTests: XCTestCase {

    // MARK: - Waiting
    func testAnActionWaitsUntilTheItemIsReadAndRunsOnce() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let session = ItemSessions.Session(id: "i1", store: ItemStore(model))
        session.whenRead { $0.send(.deletion(.request)) }
        XCTAssertEqual(model.actions, [])
        XCTAssertTrue(session.isBusy)
        session.follow(ItemState(phase: .content))
        session.follow(ItemState(phase: .content))
        XCTAssertEqual(model.actions, [.deletion(.request)])
        XCTAssertFalse(session.isBusy)
    }

    func testAnActionOnAReadItemRunsAtOnce() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content))
        let session = ItemSessions.Session(id: "i1", store: ItemStore(model))
        session.whenRead { $0.send(.deletion(.request)) }
        XCTAssertEqual(model.actions, [.deletion(.request)])
    }

    func testAnUnreadableItemIsToldOnlyWhileSomethingWaitsForIt() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .unavailable))
        let session = ItemSessions.Session(id: "i1", store: ItemStore(model))
        XCTAssertNil(session.readFailure)
        session.whenRead { _ in }
        XCTAssertEqual(session.readFailure, Failed(kind: .unavailable))
    }

    func testAnEditOfAnItemThatIsNotReadIsSentAtOnceAndKeepsItsStore() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .loading, saving: true))
        var session: ItemSessions.Session? = ItemSessions.Session(id: "i1", store: ItemStore(model))
        weak let held = session?.store
        session?.save(.rename("A"))
        XCTAssertEqual(model.actions, [.edit(.rename("A"))])
        session = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(held)
        model.publish(ItemState(phase: .content))
        for _ in 0..<100 where held != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(held)
    }

    func testReadingAnItemAgainKeepsItsStoreWhileAnEditWaits() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .unavailable))
        var session: ItemSessions.Session? = ItemSessions.Session(id: "i1", store: ItemStore(model))
        weak let held = session?.store
        session?.save(.rename("A"))
        // The edit is not being saved while the item cannot be read, so nothing keeps the store until the retry.
        try await Task.sleep(for: .milliseconds(250))
        model.publish(ItemState(phase: .loading))
        session?.retry()
        session = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(held)
        model.publish(ItemState(phase: .content))
        for _ in 0..<100 where held != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(held)
    }

    func testAnEditOfAnItemThatCannotBeReadSaysSoUntilItIsRead() {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .error, failure: .unavailable))
        let session = ItemSessions.Session(id: "i1", store: ItemStore(model))
        session.save(.rename("A"))
        XCTAssertEqual(session.readFailure, Failed(kind: .unavailable))
        XCTAssertTrue(session.isBusy)
        session.follow(ItemState(phase: .content))
        XCTAssertNil(session.readFailure)
        XCTAssertFalse(session.isBusy)
    }

    // MARK: - Leaving
    func testAnItemThatIsStillWritingKeepsItsStore() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .content, saving: true))
        var store: ItemStore? = ItemStore(model)
        weak let held = store
        store?.write(.edit(.rename("A")))
        store = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(held)
        model.publish(ItemState(phase: .content))
        for _ in 0..<100 where held != nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertNil(held)
    }

    // MARK: - Sessions
    func testAnItemKeepsItsSessionAndOnlyThreeIdleOnesStayBesideANewOne() {
        let sessions = ItemSessions()
        let models = factory(ItemState(phase: .content))
        let first = sessions.session("i1", databaseKey: nil, spaceId: nil, models: models)
        XCTAssertTrue(first === sessions.session("i1", databaseKey: nil, spaceId: nil, models: models))
        for id in ["i2", "i3", "i4", "i5"] { _ = sessions.session(id, databaseKey: nil, spaceId: nil, models: models) }
        XCTAssertEqual(sessions.open.map(\.id), ["i2", "i3", "i4", "i5"])
        sessions.close("i3")
        XCTAssertEqual(sessions.open.map(\.id), ["i2", "i4", "i5"])
        XCTAssertNil(sessions.session("i6", databaseKey: nil, spaceId: nil, models: nil))
    }

    func testASessionThatIsStillSavingStays() {
        let sessions = ItemSessions()
        let saving = factory(ItemState(phase: .content, saving: true))
        _ = sessions.session("saving", databaseKey: nil, spaceId: nil, models: saving)
        let models = factory(ItemState(phase: .content))
        for id in ["i1", "i2", "i3", "i4", "i5"] {
            _ = sessions.session(id, databaseKey: nil, spaceId: nil, models: models)
        }
        XCTAssertEqual(sessions.open.map(\.id), ["saving", "i2", "i3", "i4", "i5"])
    }

    func testASessionWithAMoveOnItsWayOrAskedAboutStays() {
        for move in [ItemMoveView(preparing: true), ItemMoveView(working: true)] {
            let session = ItemSessions.Session(
                id: "i1", store: ItemStore(ScriptedItemScreenModel(state: ItemState(phase: .content, move: move)))
            )
            XCTAssertTrue(session.isBusy)
        }
        XCTAssertTrue(ItemState(move: ItemMoveView(working: true)).isWriting)
        XCTAssertTrue(ItemState(phase: .content, move: ItemMoveView(failure: .unavailable)).lostWrite)
    }

    // MARK: - Tenants
    func testAnItemOfAnotherTenantIsAnotherSessionReadByItsOwnModels() {
        let models = ScriptedScreenModelFactory()
        var asked: [String] = []
        let saving = ScriptedItemScreenModel(state: ItemState(phase: .content, saving: true))
        models.item = { id, _ in
            asked.append("own \(id)")
            return saving
        }
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.item = { id, _ in
                asked.append("\(spaceId) \(id)")
                return ScriptedItemScreenModel(state: ItemState(phase: .content))
            }
            return space
        }
        let sessions = ItemSessions()
        let own = sessions.session("i1", databaseKey: nil, spaceId: nil, models: models)
        own?.save(.rename("A"))
        let shared = sessions.session("i1", databaseKey: nil, spaceId: "s", models: models)
        _ = sessions.session("i2", databaseKey: nil, spaceId: "t", models: models)
        XCTAssertFalse(own === shared)
        XCTAssertEqual(asked, ["own i1", "s i1", "t i2"])
        XCTAssertEqual(saving.actions, [.edit(.rename("A"))])
        XCTAssertTrue(sessions.open.contains { $0 === own }, "The write under way keeps its session")
    }

    // MARK: - Helpers
    private func factory(_ state: ItemState) -> ScriptedScreenModelFactory {
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in ScriptedItemScreenModel(state: state) }
        return models
    }
}
