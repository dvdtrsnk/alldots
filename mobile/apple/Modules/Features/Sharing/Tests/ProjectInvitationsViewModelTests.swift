import CoreKit
import XCTest

@testable import SharingFeature

final class ProjectInvitationsViewModelTests: XCTestCase {

    // MARK: - Properties
    private let rows = (1...5).map {
        ProjectInvitationRow(
            id: "i\($0)", projectId: "p\($0)", projectName: "Projekt \($0)", inviterName: "David", role: .editor
        )
    }

    // MARK: - Tests
    @MainActor
    func testAcceptAndDeclineSendTheId() {
        let model = ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(phase: .content, invitations: rows)
        )
        let viewModel = ProjectInvitationsViewModel(model: model, router: SharingRouterSpy())

        viewModel.accept(rows[0])
        viewModel.decline(rows[1])

        XCTAssertEqual(model.actions, [.accept(invitationId: "i1"), .decline(invitationId: "i2")])
    }

    @MainActor
    func testClosingTheAlertOfARefusedAnswerDismissesTheFailure() {
        let model = ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState(phase: .content))
        let viewModel = ProjectInvitationsViewModel(model: model, router: SharingRouterSpy())

        viewModel.dismissFailure()

        XCTAssertEqual(model.actions, [.dismissFailure])
    }

    @MainActor
    func testAnAcceptedProjectReachesTheRouterOnce() async throws {
        let model = ScriptedProjectInvitationsScreenModel(state: ProjectInvitationsState(phase: .content))
        let router = SharingRouterSpy()
        let viewModel = ProjectInvitationsViewModel(model: model, router: router)
        let observer = Task { await viewModel.observe() }
        defer { observer.cancel() }

        model.emit(.openProject(projectId: "p1", spaceId: "s1", name: "Chalupa"))

        try await eventually { !router.opened.isEmpty }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(router.opened, [["p1", "s1", "Chalupa"]])
    }

    @MainActor
    func testTheCardShowsTwoOfFiveAndTheNumberOfTheRestUntilAllAreAskedFor() {
        let model = ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(phase: .content, invitations: rows)
        )
        let viewModel = ProjectInvitationsViewModel(model: model, router: SharingRouterSpy())
        XCTAssertEqual(viewModel.cardRows, Array(rows.prefix(2)))
        XCTAssertEqual(viewModel.hiddenCount, 3)

        viewModel.showAll()
        XCTAssertEqual(viewModel.cardRows, rows)
        XCTAssertEqual(viewModel.hiddenCount, 0)

        viewModel.collapse()
        XCTAssertEqual(viewModel.cardRows, Array(rows.prefix(2)))
    }

    @MainActor
    func testTheCardShowsNothingWithAnErrorAndRetryReadsAgain() {
        let model = ScriptedProjectInvitationsScreenModel(
            state: ProjectInvitationsState(phase: .error, failure: .unavailable, invitations: rows)
        )
        let viewModel = ProjectInvitationsViewModel(model: model, router: SharingRouterSpy())

        XCTAssertTrue(viewModel.cardRows.isEmpty)
        XCTAssertEqual(viewModel.hiddenCount, 0)
        XCTAssertEqual(viewModel.state.phase, .error)

        viewModel.retry()
        XCTAssertEqual(model.actions, [.retry])
    }
}
