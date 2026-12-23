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

    // MARK: - Sessions
    func testAnItemKeepsItsSessionAndOnlyThreeIdleOnesStayBesideANewOne() {
        let sessions = ItemSessions()
        let models = factory(ItemState(phase: .content))
        let first = sessions.session("i1", databaseKey: nil, models: models)
        XCTAssertTrue(first === sessions.session("i1", databaseKey: nil, models: models))
        for id in ["i2", "i3", "i4", "i5"] { _ = sessions.session(id, databaseKey: nil, models: models) }
        XCTAssertEqual(sessions.open.map(\.id), ["i2", "i3", "i4", "i5"])
        sessions.close("i3")
        XCTAssertEqual(sessions.open.map(\.id), ["i2", "i4", "i5"])
        XCTAssertNil(sessions.session("i6", databaseKey: nil, models: nil))
    }

    func testASessionThatIsStillSavingStays() {
        let sessions = ItemSessions()
        _ = sessions.session("saving", databaseKey: nil, models: factory(ItemState(phase: .content, saving: true)))
        let models = factory(ItemState(phase: .content))
        for id in ["i1", "i2", "i3", "i4", "i5"] { _ = sessions.session(id, databaseKey: nil, models: models) }
        XCTAssertEqual(sessions.open.map(\.id), ["saving", "i2", "i3", "i4", "i5"])
    }

    // MARK: - Helpers
    private func factory(_ state: ItemState) -> ScriptedScreenModelFactory {
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in ScriptedItemScreenModel(state: state) }
        return models
    }
}
