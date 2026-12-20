import CoreKit
import XCTest

@testable import AccountFeature

final class AppBlockingSettingsViewModelTests: XCTestCase {

    // MARK: - State
    @MainActor
    func testStartsFromTheCurrentStateAndRepublishesChanges() async throws {
        let model = ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState())
        let viewModel = AppBlockingSettingsViewModel(model: model)
        XCTAssertEqual(viewModel.state.phase, .loading)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        let ready = AppBlockingSettingsState(
            phase: .ready,
            settings: AppBlockingSettings(landingPage: .journal, waitSeconds: 60, returnMinutes: 15, allowSkip: true),
            stats: AppBlockingStats(pauses: 4, resisted: 3, resistedSeconds: 45)
        )
        model.publish(ready)
        try await eventually { viewModel.state == ready }
    }

    // MARK: - Intents
    @MainActor
    func testTheChoicesAndTheRetryAreForwardedToTheModel() {
        let model = ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState(phase: .failed))
        let viewModel = AppBlockingSettingsViewModel(model: model)
        viewModel.setLandingPage(.calendar)
        viewModel.setWaitSeconds(30)
        viewModel.setReturnMinutes(10)
        viewModel.setAllowSkip(false)
        viewModel.retry()
        XCTAssertEqual(
            model.actions,
            [.setLandingPage(.calendar), .setWaitSeconds(30), .setReturnMinutes(10), .setAllowSkip(false), .retry]
        )
    }

    // MARK: - Leaving
    @MainActor
    func testTheCloseEffectEndsTheScreen() async throws {
        let model = ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState(phase: .ready))
        let viewModel = AppBlockingSettingsViewModel(model: model)
        XCTAssertFalse(viewModel.isClosing)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }
        model.emit(.close)
        try await eventually { viewModel.isClosing }
    }

    // MARK: - Lifetime
    @MainActor
    func testReleasingTheViewModelReleasesItsModel() {
        weak var weakModel: ScriptedAppBlockingSettingsScreenModel?
        var viewModel: AppBlockingSettingsViewModel?
        do {
            let model = ScriptedAppBlockingSettingsScreenModel(state: AppBlockingSettingsState())
            weakModel = model
            viewModel = AppBlockingSettingsViewModel(model: model)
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
