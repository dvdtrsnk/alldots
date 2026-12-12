import CoreKit
import XCTest

@testable import AuthFeature

final class ServerEnvironmentViewModelTests: XCTestCase {

    // MARK: - Tests
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedServerEnvironmentScreenModel(state: .init(selected: .production, isSwitching: false))
        let viewModel = ServerEnvironmentViewModel(model: model)
        XCTAssertEqual(viewModel.state, .init(selected: .production, isSwitching: false))
        let ended = expectation(description: "The observation ended")
        let observer = Task {
            await viewModel.observe()
            ended.fulfill()
        }
        defer { observer.cancel() }
        model.publish(.init(selected: .development, isSwitching: true))
        try await eventually { viewModel.state == .init(selected: .development, isSwitching: true) }
        model.publish(.init(selected: .development, isSwitching: false))
        try await eventually { viewModel.state == .init(selected: .development, isSwitching: false) }
        observer.cancel()
        await fulfillment(of: [ended], timeout: 5)
    }

    @MainActor
    func testEveryPickIsForwardedToTheModel() {
        let model = ScriptedServerEnvironmentScreenModel(state: .init(selected: .production, isSwitching: false))
        let viewModel = ServerEnvironmentViewModel(model: model)
        viewModel.select(.development)
        viewModel.select(.production)
        XCTAssertEqual(model.actions, [.select(.development), .select(.production)])
    }

    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedServerEnvironmentScreenModel?
        var viewModel: ServerEnvironmentViewModel?
        do {
            let model = ScriptedServerEnvironmentScreenModel(state: .init(selected: .production, isSwitching: false))
            weakModel = model
            viewModel = ServerEnvironmentViewModel(model: model)
        }
        XCTAssertNotNil(weakModel)
        viewModel = nil
        XCTAssertNil(weakModel)
        XCTAssertNil(viewModel)
    }

    @MainActor
    func testEveryDeploymentHasItsOwnRow() {
        let identifiers = Set(ServerEnvironment.allCases.map(\.identifier))
        XCTAssertEqual(identifiers.count, ServerEnvironment.allCases.count)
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
