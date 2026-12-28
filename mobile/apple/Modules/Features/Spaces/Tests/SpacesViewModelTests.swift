import CoreKit
import XCTest

@testable import SpacesFeature

final class SpacesViewModelTests: XCTestCase {

    // MARK: - Properties
    private let family = SpaceRow(id: "s1", name: "Rodina", role: .owner)
    private let club = SpaceInvitationOfferRow(id: "o1", spaceName: "Klub", inviterName: "Jana", role: .editor)

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedSpacesScreenModel(state: SpacesState())
        let viewModel = SpacesViewModel(model: model, router: SpyRouter())
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.publish(SpacesState(phase: .content, spaces: [family], invitations: [club]))
        try await eventually { viewModel.state.spaces == [family] }
        XCTAssertEqual(viewModel.state.invitations, [club])
        model.publish(SpacesState(phase: .error, failure: .unavailable))
        try await eventually { viewModel.state.failure == .unavailable }
    }

    @MainActor
    func testIntentsAreForwardedToTheModel() {
        let model = ScriptedSpacesScreenModel(state: SpacesState())
        let viewModel = SpacesViewModel(model: model, router: SpyRouter())
        viewModel.retry()
        viewModel.accept(club)
        viewModel.decline(club)
        viewModel.create(name: "  Zahrada \n")
        viewModel.dismissFailure()
        XCTAssertEqual(
            model.actions,
            [
                .retry, .accept(invitationId: "o1"), .decline(invitationId: "o1"), .create(name: "Zahrada"),
                .dismissFailure
            ]
        )
    }

    @MainActor
    func testOpeningASpaceAsksTheRouterForItsSettings() {
        let router = SpyRouter()
        let viewModel = SpacesViewModel(model: ScriptedSpacesScreenModel(state: SpacesState()), router: router)
        viewModel.open(family)
        XCTAssertEqual(router.opened, ["s1"])
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedSpacesScreenModel?
        var viewModel: SpacesViewModel?
        do {
            let model = ScriptedSpacesScreenModel(state: SpacesState())
            weakModel = model
            viewModel = SpacesViewModel(model: model, router: SpyRouter())
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    // MARK: - Helpers
    @MainActor
    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}

/// A router that records what it was asked to open and close.
@MainActor
final class SpyRouter: SpacesRouting {

    // MARK: - Properties
    private(set) var opened: [String] = []
    private(set) var closed = 0

    // MARK: - Protocol conformance
    func showSettings(spaceId: String) {
        opened.append(spaceId)
    }

    func closeSettings() {
        closed += 1
    }
}
