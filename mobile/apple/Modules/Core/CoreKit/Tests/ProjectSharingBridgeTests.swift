import XCTest

@testable import CoreKit

/// Drives the real Kotlin sharing ViewModels through their bridges. No server is signed in, so every load ends in the
/// unauthorized failure the Kotlin layer answers without a request.
final class ProjectSharingBridgeTests: XCTestCase {

    // MARK: - Loads
    @MainActor
    func testTheSharingWithoutASessionEndsInTheUnauthorizedFailureAndRetryLoadsAgain() async throws {
        let model = try XCTUnwrap(
            isolatedFactory().makeProjectSharing(projectId: "p1") as? SharedProjectSharingScreenModel
        )
        let state = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(
            state,
            ProjectSharingState(phase: .error, failure: ProjectSharingFailure(kind: .unauthorized))
        )

        let loaded = model.viewModel.state.value
        model.send(.retry)
        XCTAssertFalse(model.viewModel.state.value === loaded, "Retry must start a new load of the Kotlin ViewModel")
        let reloaded = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(reloaded?.failure, ProjectSharingFailure(kind: .unauthorized))
    }

    @MainActor
    func testTheInvitationsWithoutASessionEndInTheUnauthorizedFailureAndRetryLoadsAgain() async throws {
        let model = try XCTUnwrap(
            isolatedFactory().makeProjectInvitations() as? SharedProjectInvitationsScreenModel
        )
        let state = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(state, ProjectInvitationsState(phase: .error, failure: .unauthorized))

        let loaded = model.viewModel.state.value
        model.send(.retry)
        XCTAssertFalse(model.viewModel.state.value === loaded, "Retry must start a new load of the Kotlin ViewModel")
        let reloaded = await firstState(of: model) { $0.phase != .loading }
        XCTAssertEqual(reloaded?.failure, .unauthorized)
    }

    // MARK: - Lifetime
    @MainActor
    func testReleasingABridgeClosesItsKotlinViewModel() async throws {
        var sharing: SharedProjectSharingScreenModel? = try XCTUnwrap(
            isolatedFactory().makeProjectSharing(projectId: "p1") as? SharedProjectSharingScreenModel
        )
        var invitations: SharedProjectInvitationsScreenModel? = try XCTUnwrap(
            isolatedFactory().makeProjectInvitations() as? SharedProjectInvitationsScreenModel
        )
        let leases = try [XCTUnwrap(sharing?.lease), XCTUnwrap(invitations?.lease)]
        let sharingEffects = try XCTUnwrap(sharing?.effects())
        let invitationEffects = try XCTUnwrap(invitations?.effects())
        XCTAssertTrue(leases.allSatisfy { !$0.isClosed })
        sharing = nil
        invitations = nil
        XCTAssertTrue(leases.allSatisfy(\.isClosed))
        let sharingFinished = await finishes(sharingEffects, within: 5)
        let invitationsFinished = await finishes(invitationEffects, within: 5)
        XCTAssertTrue(sharingFinished, "Closing the Kotlin ViewModel must end its effect stream")
        XCTAssertTrue(invitationsFinished, "Closing the Kotlin ViewModel must end its effect stream")
    }
}

// MARK: - Helpers
// The helper that iterates a stream waits with a timeout and then cancels its task, so a stream that ignores
// cancellation fails the test instead of hanging it.
private extension ProjectSharingBridgeTests {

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

    @MainActor
    func finishes<Element>(_ stream: AsyncStream<Element>, within timeout: TimeInterval) async -> Bool {
        let finished = XCTestExpectation(description: "The stream finished")
        let iteration = Task { @MainActor in
            for await _ in stream {}
            finished.fulfill()
        }
        let result = await XCTWaiter.fulfillment(of: [finished], timeout: timeout)
        iteration.cancel()
        return result == .completed
    }
}

/// Values a test task received on the main actor.
@MainActor
private final class Received<Value> {

    // MARK: - Properties
    var values: [Value] = []
}
