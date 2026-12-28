import XCTest

@testable import CoreKit

/// Drives the real Kotlin spaces ViewModels through their bridges. No server is signed in, so every load ends in the
/// unauthorized failure the Kotlin layer answers without a request.
final class SpacesBridgeTests: XCTestCase {

    // MARK: - Loads
    @MainActor
    func testTheSpacesWithoutASessionEndInTheUnauthorizedFailureAndRetryLoadsAgain() async throws {
        let model = try XCTUnwrap(isolatedFactory().makeSpaces() as? SharedSpacesScreenModel)
        let state = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(state, SpacesState(phase: .error, failure: .unauthorized))

        let loaded = model.viewModel.state.value
        model.send(.retry)
        XCTAssertFalse(model.viewModel.state.value === loaded, "Retry must start a new load of the Kotlin ViewModel")
        let reloaded = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(reloaded?.failure, .unauthorized)
    }

    @MainActor
    func testTheSettingsOfASpaceWithoutASessionEndInTheUnauthorizedFailureAndRetryLoadsAgain() async throws {
        let model = try XCTUnwrap(isolatedFactory().makeSpaceSettings(spaceId: "s1") as? SharedSpaceSettingsScreenModel)
        let state = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(state, SpaceSettingsState(phase: .error, failure: SpaceFailure(kind: .unauthorized)))

        let loaded = model.viewModel.state.value
        model.send(.retry)
        XCTAssertFalse(model.viewModel.state.value === loaded, "Retry must start a new load of the Kotlin ViewModel")
        let reloaded = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(reloaded?.failure, SpaceFailure(kind: .unauthorized))
    }

    // MARK: - Lifetime
    @MainActor
    func testReleasingABridgeClosesItsKotlinViewModel() throws {
        var spaces: SharedSpacesScreenModel? = try XCTUnwrap(
            isolatedFactory().makeSpaces() as? SharedSpacesScreenModel
        )
        var settings: SharedSpaceSettingsScreenModel? = try XCTUnwrap(
            isolatedFactory().makeSpaceSettings(spaceId: "s1") as? SharedSpaceSettingsScreenModel
        )
        let leases = try [XCTUnwrap(spaces?.lease), XCTUnwrap(settings?.lease)]
        XCTAssertTrue(leases.allSatisfy { !$0.isClosed })
        spaces = nil
        settings = nil
        XCTAssertTrue(leases.allSatisfy(\.isClosed))
    }
}

// MARK: - Helpers
// The helper that iterates a stream waits with a timeout and then cancels its task, so a stream that ignores
// cancellation fails the test instead of hanging it.
private extension SpacesBridgeTests {

    @MainActor
    func firstState<Model: ScreenModel>(
        of model: Model,
        timeout: TimeInterval = 5,
        until predicate: @escaping @Sendable (Model.State) -> Bool
    ) async -> Model.State? {
        let found = Received<Model.State>()
        let matched = XCTestExpectation(description: "A matching state arrived")
        let observer = Task { @MainActor in
            for await state in model.states() where predicate(state) {
                found.values.append(state)
                matched.fulfill()
                return
            }
        }
        _ = await XCTWaiter.fulfillment(of: [matched], timeout: timeout)
        observer.cancel()
        return found.values.first
    }
}

/// Values a test task received on the main actor.
@MainActor
private final class Received<Value> {

    // MARK: - Properties
    var values: [Value] = []
}
