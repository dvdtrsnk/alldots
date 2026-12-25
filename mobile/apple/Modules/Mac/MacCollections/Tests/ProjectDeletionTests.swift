import CoreKit
@testable import MacCollections
import MacKit
import XCTest

@MainActor
final class ProjectDeletionTests: XCTestCase {

    private var alerts: [MacAlert] = []
    private var isConfirming = true
    private var ran: [String] = []

    func testAProjectThatIsNotSharedOrCannotBeReadIsDeletedAsAnyItem() async throws {
        for phase in [ProjectSharingPhase.none, .error] {
            ran = []
            deletion(ProjectSharingState(phase: phase)).run("p", title: "Alldots") {
                self.ran.append("ordinary")
            } gone: {
                self.ran.append("gone")
            }
            try await wait { ran == ["ordinary"] }
        }
        XCTAssertEqual(alerts, [])
    }

    func testASharedProjectIsNeverDeletedAsAnItemAndThePageLeavesOnceTheServerTookIt() async throws {
        for agrees in [false, true] {
            ran = []
            alerts = []
            isConfirming = agrees
            deletion(ProjectSharingState(phase: .shared)).run("p", title: "Alldots") {
                self.ran.append("ordinary")
            } gone: {
                self.ran.append("gone")
            }
            try await wait { alerts.count == 1 }
            try await Task.sleep(for: .milliseconds(50))
            XCTAssertEqual(ran, agrees ? ["gone"] : [])
        }
    }

    func testASecondRequestAsksNothingTwice() async throws {
        let deletion = deletion(ProjectSharingState(phase: .shared))
        isConfirming = false
        for _ in 0..<2 {
            deletion.run("p", title: "Alldots", ordinary: {}, gone: {})
        }
        try await wait { alerts.count == 1 }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(alerts.count, 1)
    }

    private func deletion(_ state: ProjectSharingState) -> ProjectDeletion {
        let model = ScriptedProjectSharingScreenModel(state: state)
        let models = ScriptedScreenModelFactory()
        models.projectSharing = { _ in model }
        return ProjectDeletion(MacSharedProjectDeletion(models: models) { [self] alert, _ in
            alerts.append(alert)
            return isConfirming
        })
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
