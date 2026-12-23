import CoreKit
@testable import MacInbox
import MacKit
import XCTest

/// What is written into the Inbox and not sent. Nobody observes its store here, as after the page closed.
@MainActor
final class InboxWritingTests: XCTestCase {

    // MARK: - Properties
    private let capture = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
    private lazy var writing: InboxWriting = {
        let models = ScriptedScreenModelFactory()
        models.inboxCapture = { [capture] in capture }
        return InboxWriting(models: models)
    }()

    // MARK: - Fields
    func testADraftEqualToTheValueIsNoChangeAndASecretIsSentAsOne() {
        var sent: [InboxAction] = []
        let drafts = InboxDrafts { sent.append($0) }
        let name = InboxField(key: "name", type: .text, text: "same")
        drafts.write("else", in: name, of: "a")
        XCTAssertTrue(drafts.hasDraft(in: "a"))
        drafts.write("same", in: name, of: "a")
        XCTAssertFalse(drafts.hasDraft(in: "a"))
        drafts.commit()
        XCTAssertEqual(sent, [])
        drafts.write("sk", in: InboxField(key: "key", type: .secret), of: "a")
        drafts.write("lost", in: name, of: "gone")
        drafts.keep(cards: ["a"])
        drafts.commit()
        XCTAssertEqual(sent, [.setSecret(cardId: "a", text: "sk")])
    }

    // MARK: - Captured text
    func testARefusedTextIsADraftAgainAndASavedOneIsNot() async throws {
        for (failure, drafts) in [(Failed(kind: .unavailable), ["i": "Typo"]), (nil, [:])] {
            writing.sourceDrafts = [:]
            writing.save("Typo", of: "i")
            capture.publish(InboxCaptureState(changing: ["i"]))
            try await Task.sleep(for: .milliseconds(80))
            XCTAssertTrue(writing.isSending)
            capture.publish(InboxCaptureState(changeFailure: failure))
            try await eventually { !self.writing.isSending }
            XCTAssertEqual(writing.sourceDrafts, drafts)
        }
    }

    // MARK: - Attaching
    func testAFileWaitsForWhatIsOnItsWayAlsoWhenNobodyObservesThePage() async throws {
        let file = CaptureFile(filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        capture.publish(InboxCaptureState(sending: true, changing: ["i"]))
        writing.capture.attach(file)
        writing.capture.attach(file, to: "i")
        XCTAssertEqual(capture.actions, [])
        capture.publish(InboxCaptureState())
        try await eventually { self.capture.actions.count == 2 }
        XCTAssertTrue(capture.actions.contains(
            .attach(filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        ))
        XCTAssertTrue(capture.actions.contains(.attachToItem(
            itemId: "i", filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files
        )))
    }

    func testACaptureThatWentThroughLeavesWhatWasTypedSince() {
        for (typed, rest) in [("Buy milk", ""), ("Buy milk and eggs", " and eggs"), ("Call", "Call")] {
            let draft = InboxCaptureDraft()
            draft.text = "Buy milk"
            draft.submit()
            draft.text = typed
            draft.captured()
            XCTAssertEqual(draft.text, rest)
            XCTAssertEqual(draft.notice, .captured)
        }
    }
}
