import CoreKit
import MacKit
@testable import MacSharing
import XCTest

/// Which of the sheet's questions are the person's own departure, of which the app then tells them nothing.
@MainActor
final class OwnDepartureTests: XCTestCase {

    /// The departures are one list of the process, which the tests of the sheet fill too.
    override func setUp() async throws { MacOwnDepartures.shared.clear() }

    func testLeavingBeginsADepartureAndEndingTheSharingWhichKeepsTheProjectDoesNot() async {
        for (question, departs) in [(SharingQuestion.leave, true), (.end, false)] {
            let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared))
            var isBegunBeforeItIsSent = false
            let session = SharingSession(projectId: "p", model: model) { _, _ in
                isBegunBeforeItIsSent = model.actions.isEmpty
                return true
            }
            await session.ask(question).value
            XCTAssertEqual(model.actions, [question.action])
            XCTAssertTrue(isBegunBeforeItIsSent)
            XCTAssertEqual(MacOwnDepartures.shared.take("p"), departs, "\(question.action)")
        }
    }

    func testARefusedLeavingIsCancelled() async {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, role: .editor))
        let session = SharingSession(projectId: "p", model: model) { _, _ in true }
        await session.ask(.leave).value
        let refused = ProjectSharingState(phase: .shared, writeFailure: ProjectSharingFailure(kind: .rejected))
        session.follow(model.state, refused)
        XCTAssertFalse(MacOwnDepartures.shared.take("p"))
    }

    func testALeavingRefusedAfterTheSheetClosedIsCancelled() async throws {
        let model = ScriptedProjectSharingScreenModel(
            state: ProjectSharingState(phase: .shared, role: .editor, working: true)
        )
        let session = SharingSession(projectId: "p", model: model) { _, _ in true }
        await session.ask(.leave).value

        // Nothing follows the session any more: only the write kept for the closed sheet hears of the refusal.
        model.publish(
            ProjectSharingState(phase: .shared, writeFailure: ProjectSharingFailure(kind: .rejected))
        )
        for _ in 0..<300 where MacPageWork.shared.isWriting { try await Task.sleep(for: .milliseconds(10)) }

        XCTAssertFalse(MacPageWork.shared.isWriting)
        XCTAssertFalse(MacOwnDepartures.shared.take("p"))
    }

    func testADeclinedQuestionBeginsNothing() async {
        let model = ScriptedProjectSharingScreenModel(state: ProjectSharingState(phase: .shared, role: .editor))
        let session = SharingSession(projectId: "p", model: model) { _, _ in false }
        await session.ask(.leave).value
        XCTAssertFalse(MacOwnDepartures.shared.take("p"))
    }
}
