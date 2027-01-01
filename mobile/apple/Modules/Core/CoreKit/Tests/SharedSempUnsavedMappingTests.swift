import SharedSDK
import XCTest

@testable import CoreKit

private typealias SempEntry = CoreKit.SempEntry
private typealias SempTarget = CoreKit.SempTarget

/// What the Semp bridges tell about a message, an object that can be attached and instructions that are not saved.
@MainActor
final class SharedSempUnsavedMappingTests: XCTestCase {

    func testAnEntryKeepsWhenTheServerTookItAndWhetherItsReplyWaitsTooLong() {
        func entry(_ createdAt: String?, notTaken: Bool = false) -> SempEntry {
            SempEntry(SharedSDK.SempEntry(
                id: "m", role: .user, text: "Hi", systemKey: nil, chips: [], delivery: nil, deliveryFailure: nil,
                replyPhase: .done, run: nil, changes: [], approvals: [], failure: nil, incomplete: false,
                canRegenerate: false, handoff: nil, createdAt: createdAt, notTaken: notTaken,
                mentions: [], undo: nil
            ))
        }
        XCTAssertEqual(entry("2026-12-22T10:00:00Z").createdAt, "2026-12-22T10:00:00Z")
        XCTAssertNil(entry(nil).createdAt)
        XCTAssertFalse(entry(nil).notTaken)
        XCTAssertTrue(entry(nil, notTaken: true).notTaken)
    }

    func testATargetKnowsTheAttachmentItIsStagedAs() {
        XCTAssertEqual(SempTarget(kind: .project, title: "Web", itemId: "p1").attachmentKey, "ITEM:p1")
        let mail = SempTarget(kind: .mail, title: "Hi", itemId: "i", mailThreadId: "m")
        XCTAssertEqual(mail.attachmentKey, "MAIL_THREAD:m")
        XCTAssertNil(SempTarget(kind: .run, title: "Run", itemId: "i").attachmentKey)
    }

    func testTheStateOfAnAgentTellsWhatIsNotSaved() {
        func state(_ refused: [SharedSDK.SempSection: String], unsaved: Bool) -> SharedSDK.SempProjectAgentState {
            SharedSDK.SempProjectAgentState(
                phase: .ready, failure: nil, projectName: nil,
                sections: SharedSDK.SempSections(purpose: "p", allowed: "a", notAllowed: "n", general: "g"),
                saveState: .conflict, finding: nil, inSpace: false, canEdit: true, canManage: true, servers: [],
                choice: nil, databases: [], form: nil, tasks: [], runs: [], partialFailure: false,
                changeFailed: false, hasUnsavedInstructions: unsaved, refusedInstructions: refused,
                proposed: nil, answeringProposal: false
            )
        }
        let saved = SharedSempProjectAgentScreenModel.state(state([:], unsaved: false))
        XCTAssertFalse(saved.hasUnsavedInstructions)
        XCTAssertEqual(saved.refusedInstructions, [:])
        let words: [SharedSDK.SempSection: String] = [
            .purpose: "1", .allowed: "2", .notAllowed: "3", .general: "4"
        ]
        let unsaved = SharedSempProjectAgentScreenModel.state(state(words, unsaved: true))
        XCTAssertTrue(unsaved.hasUnsavedInstructions)
        XCTAssertEqual(
            unsaved.refusedInstructions, [.purpose: "1", .allowed: "2", .notAllowed: "3", .general: "4"]
        )
    }
}
