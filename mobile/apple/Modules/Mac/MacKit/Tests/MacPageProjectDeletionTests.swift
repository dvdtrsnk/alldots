import CoreKit
@testable import MacKit
import XCTest

/// Who a page's deletion of a project answers to: what the person does with the page, at each step of it.
@MainActor
final class MacPageProjectDeletionTests: XCTestCase {

    private var alerts: [MacAlert] = []
    private var ran: [String] = []

    func testAProjectThatIsNotSharedOrCannotBeReadIsDeletedAsAnyItem() async throws {
        for phase in [ProjectSharingPhase.none, .error] {
            ran = []
            run(on: page(), with: shared(ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: phase))))
            try await wait { ran == ["ordinary"] }
        }
        XCTAssertEqual(alerts, [])
    }

    func testAPageThatLeftWhileTheSharingWasReadAsksAndDeletesNothing() async throws {
        for phase in [ProjectSharingPhase.shared, .none] {
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
            let page = page()
            run(on: page, with: shared(model))
            try await Task.sleep(for: .milliseconds(50))
            page.isActive = false
            model.publish(ProjectSharingState(phase: phase))
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(alerts, [], "\(phase)")
            XCTAssertEqual(ran, [], "\(phase)")
            XCTAssertEqual(model.actions, [], "\(phase)")
        }
    }

    func testAPageThatLeftWhileTheQuestionWasOpenSendsNothing() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
        let page = page()
        run(on: page, with: shared(model) { page.isActive = false })
        try await wait { alerts.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(model.actions, [])
        XCTAssertEqual(ran, [])
    }

    func testADeletionAlreadySentIsFinishedForAPageThatLeft() async throws {
        for failure in [ProjectSharingFailure?.none, ProjectSharingFailure(kind: .unavailable, refusal: nil)] {
            ran = []
            alerts = []
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
            let page = page()
            run(on: page, with: shared(model) { model.publish(ProjectSharingState(phase: .shared, working: true)) })
            try await wait { model.actions == [.end(trash: true)] }
            page.isActive = false
            model.publish(ProjectSharingState(phase: .shared, writeFailure: failure))
            try await wait { failure == nil ? ran == ["gone"] : alerts.count == 2 }
            XCTAssertEqual(ran, failure == nil ? ["gone"] : [])
        }
    }

    func testOnePageAsksOnceAndAnotherPageOfTheProjectAsksForItself() async throws {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        let (first, second) = (page(), page())
        let deletion = shared(model)
        run(on: first, with: deletion)
        run(on: first, with: deletion)
        run(on: second, with: deletion)
        try await Task.sleep(for: .milliseconds(50))
        model.publish(ProjectSharingState(phase: .shared, role: .editor))
        try await wait { alerts.count == 2 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(alerts.count, 2)
    }

    // MARK: - Helpers
    private func page() -> MacPageContext {
        MacPageContext(destination: .item(id: "p", databaseKey: "projects"), placement: .tab)
    }

    private func run(on page: MacPageContext, with shared: MacSharedProjectDeletion) {
        page.deleteProject("p", title: "Alldots", with: shared, share: {}) {
            self.ran.append("ordinary")
        } gone: {
            self.ran.append("gone")
        }
    }

    /// Every question is confirmed, after `meanwhile` happened while it was open.
    private func shared(
        _ model: ScriptedProjectSharingScreenModel, meanwhile: @escaping @MainActor () -> Void = {}
    ) -> MacSharedProjectDeletion {
        let models = ScriptedScreenModelFactory()
        models.projectSharing = { _ in model }
        return MacSharedProjectDeletion(models: models) { [self] alert, _ in
            // As `MacAlert.present`: in a cancelled task nothing is shown.
            guard !Task.isCancelled else { return false }
            alerts.append(alert)
            if alert.confirm != nil { meanwhile() }
            return true
        }
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
