import CoreKit
@testable import MacKit
import XCTest

@MainActor
final class ScreenStoreTests: XCTestCase {

    func testTheStoreStartsOnTheModelsStateFollowsItAndHandsEffectsToThePage() async throws {
        let model = ScriptedOverviewScreenModel(state: .loading, effects: [.inbox])
        let store = ScreenStore(model)
        XCTAssertEqual(store.state, .loading)
        var effects: [OverviewTarget] = []
        let observing = Task { await store.observe { effects.append($0) } }
        defer { observing.cancel() }
        let content = OverviewState.content(OverviewContent(inboxPending: 3))
        try await eventually { model.observations == 1 }
        model.publish(content)
        try await eventually { store.state == content }
        model.emit(.project(id: "p1"))
        try await eventually { effects == [.inbox, .project(id: "p1")] }
    }

    func testActionsReachTheModel() {
        let model = ScriptedOverviewScreenModel(state: .loading)
        ScreenStore(model).send(.retry)
        XCTAssertEqual(model.actions, [.retry])
    }

    func testAWriteKeepsTheStoreOfAClosedPageUntilItIsOver() async throws {
        let model = ScriptedOverviewScreenModel(state: .loading)
        var store: ScreenStore<OverviewState, OverviewAction, OverviewTarget>? = ScreenStore(model)
        weak var kept = store
        store?.send(.retry) { $0 == .loading }
        store = nil
        try await Task.sleep(for: .milliseconds(250))
        XCTAssertNotNil(kept)
        model.publish(.content(OverviewContent(inboxPending: 1)))
        try await eventually { kept == nil }
    }

    func testAnActionSentNowIsAnsweredBeforeTheNextOne() {
        let model = AnsweringModel()
        let store = ScreenStore(model)
        store.sendNow(2)
        XCTAssertEqual(store.state, 2)
        store.sendNow(3)
        XCTAssertEqual(store.state, 5)
    }

    func testAStateTheStreamDeliversLateDoesNotUndoAnActionSentNow() async throws {
        let model = AnsweringModel()
        let store = ScreenStore(model)
        let observing = Task { await store.observe() }
        defer { observing.cancel() }
        try await eventually { model.stream != nil }
        store.sendNow(2)
        model.stream?.yield(1)
        model.state = 7
        model.stream?.yield(3)
        try await eventually { store.state == 7 }
    }

    func testReleasingTheStoreReleasesTheModel() {
        weak var released: ScriptedOverviewScreenModel?
        do {
            let model = ScriptedOverviewScreenModel(state: .loading)
            released = model
            _ = ScreenStore(model)
        }
        XCTAssertNil(released)
    }

    private func eventually(_ holds: @MainActor () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(5)
        while !holds() {
            guard ContinuousClock.now < deadline else { return XCTFail("It did not happen in time") }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}

/// Adds every action to its state at once.
@MainActor
private final class AnsweringModel: ScreenModel {

    var state = 0
    var stream: AsyncStream<Int>.Continuation?

    func states() -> AsyncStream<Int> { AsyncStream { stream = $0 } }

    func effects() -> AsyncStream<Never> { AsyncStream { $0.finish() } }

    func send(_ action: Int) { state += action }
}
