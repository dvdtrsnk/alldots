import CoreKit
import XCTest

@testable import SharingFeature

// MARK: - A request that runs
extension SharingViewModelTests {

    @MainActor
    func testADeletionAskedWhileARequestRunsIsNotWaitedFor() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, working: true))
        let router = SharingRouterSpy()
        let viewModel = SharingViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        try await eventually { model.observations == 1 }
        viewModel.perform(.trash)

        observer.cancel()
        await observer.value
        try await Task.sleep(for: .milliseconds(100))

        XCTAssertEqual(model.observations, 1, "Nothing waits for a request the shared screen did not take")
        XCTAssertEqual(router.ended, 0)
    }
}
