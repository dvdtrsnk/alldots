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
