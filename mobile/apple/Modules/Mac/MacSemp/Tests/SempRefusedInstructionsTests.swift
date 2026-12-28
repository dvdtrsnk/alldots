import CoreKit
@testable import MacSemp
import XCTest

/// What becomes of the person's words when newer instructions or an answer about a finding meet them.
@MainActor
final class SempRefusedInstructionsTests: XCTestCase {

    // MARK: - Fixtures
    private let model = ScriptedSempProjectAgentScreenModel(state: SempProjectAgentState(phase: .ready))
    private lazy var page = SempInstructionsWork.Page(projectId: "p1", spaceId: nil, model)

    private func publish(
        _ saveState: SempSaveState, purpose: String, refused: [SempSection: String] = [:], canAnswer: Bool = true
    ) {
        model.publish(SempProjectAgentState(
            phase: .ready,
            sections: SempSections(purpose: purpose, allowed: "", notAllowed: "", general: ""),
            saveState: saveState,
            finding: SempFinding(
                id: "f", kind: .behavior, claim: "Creates tasks", blocking: false, canAllow: true, canForbid: true
            ),
            canAnswerFinding: canAnswer,
            refusedInstructions: refused
        ))
    }

    // MARK: - Tests
    func testAFieldThatTookTheNewerTextDoesNotDropThePersonsWords() {
        publish(.idle, purpose: "Old")
        page.write("Mine", in: .purpose, over: "Old")
        page.flush()
        publish(.conflict, purpose: "Theirs", refused: [.purpose: "Mine"])
        page.write("Theirs", in: .purpose, over: "Mine")
        page.leave(.purpose)
        XCTAssertEqual(model.actions, [.saveSection(.purpose, from: "Old", text: "Mine")])
        XCTAssertTrue(page.hasUnsaved)
        XCTAssertEqual(page.written(in: .purpose), "Mine")
    }

    func testAFieldThatShowsAgainWritesOverWhatTheModelHas() {
        publish(.idle, purpose: "Old")
        page.write("Mine", in: .purpose, over: "Old")
        page.begin(.purpose)
        page.flush()
        publish(.conflict, purpose: "Theirs", refused: [.purpose: "Mine"])
        page.begin(.purpose)
        page.write("Mine again", in: .purpose, over: "Mine")
        page.flush()
        XCTAssertEqual(model.actions, [
            .saveSection(.purpose, from: "Old", text: "Mine"),
            .saveSection(.purpose, from: "Theirs", text: "Mine again")
        ])
    }

    func testAnAnswerWaitsForWhatWasWritten() async {
        for isSaved in [true, false] {
            let sent = model.actions.count
            publish(.idle, purpose: "Old")
            page.write("Mine", in: .purpose, over: "Old")
            publish(.saving, purpose: "Mine", canAnswer: false)
            page.answer(.allow)
            try? await Task.sleep(for: .milliseconds(120))
            XCTAssertEqual(model.actions.count, sent + 1, "Only the words are on their way")

            publish(isSaved ? .saved : .failed, purpose: "Mine", canAnswer: isSaved)
            try? await Task.sleep(for: .milliseconds(200))
            XCTAssertEqual(model.actions.last == .resolveDrift(.allow), isSaved)
        }
    }
}
