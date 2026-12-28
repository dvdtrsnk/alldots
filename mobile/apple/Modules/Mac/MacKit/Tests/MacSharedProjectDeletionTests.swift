import CoreKit
@testable import MacKit
import XCTest

@MainActor
final class MacSharedProjectDeletionTests: XCTestCase {

    private var alerts: [MacAlert] = []
    private var isConfirming = true
    private var onQuestion: @MainActor () -> Void = {}

    func testWhatIsNotSharedIsDeletedAsAnyItem() async {
        let states: [ProjectSharingState] = [
            ProjectSharingState(phase: .error), ProjectSharingState(phase: .none),
            ProjectSharingState(phase: .preview),
            ProjectSharingState(phase: .shared, isPartOfShared: true),
            ProjectSharingState(phase: .loading)
        ]
        for state in states {
            let model = ScriptedProjectSharingScreenModel(state: state)
            let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
            XCTAssertEqual(outcome, .ordinary, "\(state.phase)")
            XCTAssertEqual(model.actions, [])
        }
        XCTAssertEqual(alerts, [])
    }

    func testAProjectOnItsWayIsToldAndNotAsked() async {
        for phase in [ProjectSharingPhase.preparing, .ending] {
            alerts = []
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: phase))
            let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
            XCTAssertEqual(outcome, .handled)
            XCTAssertEqual(alerts.map(\.confirm), [nil])
            XCTAssertEqual(model.actions, [])
        }
    }

    func testAnOwnerEndsAndAMemberLeavesOnlyAfterAYes() async throws {
        for (role, action, question) in [
            (SpaceRole.owner, ProjectSharingAction.end(trash: true), MacAlert.deletingSharedProject(named: "Alldots")),
            (.editor, .leave, .leavingSharedProject),
            (.viewer, .leave, .leavingSharedProject)
        ] {
            for agrees in [false, true] {
                alerts = []
                isConfirming = agrees
                let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, role: role))
                let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
                XCTAssertEqual(outcome, agrees ? .gone : .handled)
                XCTAssertEqual(model.actions, agrees ? [action] : [])
                XCTAssertEqual(alerts, [question])
            }
        }
    }

    func testAFailureOfTheWriteIsToldOnceTheWriteEnded() async throws {
        let failure = ProjectSharingFailure(kind: .unavailable)
        let model = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .shared, working: true, writeFailure: failure)
        )
        let running = Task { await deletion(model)("p", title: "Alldots", over: nil, share: {}) }
        try await wait { model.actions == [.end(trash: true)] }
        XCTAssertEqual(alerts.count, 1, "only the question")
        model.publish(ProjectSharingState(phase: .shared, writeFailure: failure))
        let outcome = await running.value
        XCTAssertEqual(outcome, .handled)
        XCTAssertEqual(alerts.last?.message, failure.macMessage)
    }

    func testAnAnswerThatDoesNotComeInTimeIsOrdinaryAndAnEndedTaskIsHandled() async throws {
        let silent = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        let late = await deletion(silent, patience: .milliseconds(20))("p", title: "Alldots", over: nil, share: {})
        XCTAssertEqual(late, .ordinary)
        let waiting = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .loading))
        let running = Task { await deletion(waiting)("p", title: "Alldots", over: nil, share: {}) }
        try await wait { waiting.observations == 1 }
        running.cancel()
        let cancelled = await running.value
        XCTAssertEqual(cancelled, .handled)
        XCTAssertEqual(waiting.actions, [])
    }

    func testASessionThatEndedDuringTheQuestionSendsNothing() async {
        onQuestion = { MacPageWork.shared.sessionEnded() }
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
        let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
        XCTAssertEqual(outcome, .handled)
        XCTAssertEqual(model.actions, [])
    }

    func testAProjectThatChangedDuringTheQuestionIsReadAndAskedAboutAnew() async {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
        onQuestion = { model.publish(ProjectSharingState(phase: .none)) }
        let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
        XCTAssertEqual(outcome, .ordinary)
        XCTAssertEqual(model.actions, [])
    }

    func testEventsInTheWayOfTheEndAskNothingSendNothingAndOfferTheSharing() async {
        let cases: [(ProjectTransferObstacle, ProjectSharingBlock)] = [
            (.eventsNotSaved, .eventsNotSaved), (.calendarSignIn, .calendarSignIn)
        ]
        for (obstacle, block) in cases {
            for agrees in [false, true] {
                alerts = []
                isConfirming = agrees
                var shares = 0
                let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(
                    phase: .shared, failedTransfer: .return, obstacle: obstacle, hasEventsInTheWay: true
                ))
                let outcome = await deletion(model)("p", title: "Alldots", over: nil) { shares += 1 }
                XCTAssertEqual(outcome, .handled)
                XCTAssertEqual(model.actions, [])
                XCTAssertEqual(alerts.map(\.message), [block.macMessage])
                XCTAssertEqual(
                    alerts.map(\.title), [ProjectTransferObstacle.macFailedText(.return, obstacle: obstacle)]
                )
                XCTAssertEqual(shares, agrees ? 1 : 0)
            }
        }
    }

    func testAFullDiskKeepsNobodyFromDeletingTheProject() async {
        let model = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .shared, failedTransfer: .return, obstacle: .storageFull)
        )
        let outcome = await deletion(model)("p", title: "Alldots", over: nil, share: {})
        XCTAssertEqual(outcome, .gone)
        XCTAssertEqual(model.actions, [.end(trash: true)])
    }

    private func deletion(
        _ model: ScriptedProjectSharingScreenModel, patience: Duration = .seconds(5)
    ) -> MacSharedProjectDeletion {
        let models = ScriptedScreenModelFactory()
        models.projectSharing = { _ in model }
        return MacSharedProjectDeletion(models: models, patience: patience) { [self] alert, _ in
            alerts.append(alert)
            onQuestion()
            return isConfirming
        }
    }

    private func wait(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }

    func testLeavingAndEndingWithTheTrashBeginADepartureAndARefusedOneIsCancelled() async throws {
        for (role, id) in [(SpaceRole.owner, "o"), (.editor, "e")] {
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, role: role))
            _ = await deletion(model)(id, title: "Alldots", over: nil, share: {})
            XCTAssertTrue(MacOwnDepartures.shared.take(id), "\(role)")
        }
        let failure = ProjectSharingFailure(kind: .rejected)
        let refused = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .shared, working: true, writeFailure: failure)
        )
        let running = Task { await deletion(refused)("r", title: "Alldots", over: nil, share: {}) }
        try await wait { refused.actions == [.end(trash: true)] }
        refused.publish(ProjectSharingState(phase: .shared, writeFailure: failure))
        _ = await running.value
        XCTAssertFalse(MacOwnDepartures.shared.take("r"))
    }
}
