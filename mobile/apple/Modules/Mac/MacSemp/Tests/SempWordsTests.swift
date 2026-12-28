import CoreKit
@testable import MacSemp
import XCTest

/// The words of Semp that a key or a kind of failure picks.
final class SempWordsTests: XCTestCase {

    private func words(_ key: String) -> String {
        Bundle(for: SempInstructionsWork.self).localizedString(forKey: key, value: nil, table: nil)
    }

    func testAChatMessageInASharedProjectIsNotSaidToBeThePersonsOwn() {
        XCTAssertEqual(SempRunTriggerKind.user.title(inSpace: true), words("semp.run.trigger.member"))
        XCTAssertEqual(SempRunTriggerKind.user.title(inSpace: false), words("semp.run.trigger.user"))
    }

    func testEveryFailureHasItsOwnWords() {
        let expected: [(FailureKind?, String)] = [
            (.unavailable, "semp.failure.unavailable"), (.invalidData, "semp.failure.invalidData"),
            (.unauthorized, "semp.failure.unauthorized"), (.notFound, "semp.failure.notFound"),
            (.rejected, "semp.failure.rejected"), (nil, "semp.failure.unexpected")
        ]
        for (kind, key) in expected {
            let text = words(key)
            XCTAssertNotEqual(text, key, "The catalog has no \(key)")
            XCTAssertEqual(FailureKind.sempMessage(for: kind), text)
        }
    }

    func testTheSystemMessagesAreWrittenFromTheirKeys() {
        let expected = [
            "approval.outcome.executed": "semp.system.executed", "approval.outcome.rejected": "semp.system.rejected",
            "approval.outcome.conflict": "semp.system.conflict",
            "handoff.outcome.done": "semp.handoff.done", "handoff.outcome.error": "semp.handoff.failed"
        ]
        for (messageKey, key) in expected {
            let text = words(key)
            XCTAssertNotEqual(text, key, "The catalog has no \(key)")
            XCTAssertEqual(SempSystemMessage.text(messageKey), text)
        }
        XCTAssertNil(SempSystemMessage.text("approval.outcome.later"))
        XCTAssertNil(SempSystemMessage.text(nil))
    }

    func testAHandedOffWorkSaysHowItEndedAndWhereItRan() {
        for (state, key) in [(SempHandoffState.done, "semp.handoff.done"), (.failed, "semp.handoff.failed")] {
            XCTAssertNotEqual(words(key), key, "The catalog has no \(key)")
            XCTAssertEqual(card(state).title, words(key))
        }
        for code in ["budgetExceeded", "modelError", "cancelled", "interrupted"] {
            let key = "semp.handoff.error.\(code)"
            XCTAssertNotEqual(words(key), key, "The catalog has no \(key)")
            XCTAssertEqual(card(.failed, errorCode: code).failureReason, words(key))
        }
        XCTAssertNil(card(.failed, errorCode: "later").failureReason)
        XCTAssertNil(card(.done).failureReason)
        XCTAssertEqual(card(.done, space: "Family", project: "Holiday").place, "Holiday")
        XCTAssertEqual(card(.done, project: "Holiday").place, "Holiday")
        XCTAssertNil(card(.done, space: "Family").place)
    }

    private func card(
        _ state: SempHandoffState, space: String? = nil, project: String? = nil, errorCode: String? = nil
    ) -> SempHandoffCard {
        SempHandoffCard(
            state: state, spaceId: "s", spaceName: space, projectName: project, runId: "r", errorCode: errorCode
        )
    }
}
