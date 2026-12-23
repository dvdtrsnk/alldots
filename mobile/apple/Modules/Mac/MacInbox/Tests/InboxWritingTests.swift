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
        let older = CaptureFile(filename: "old.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        writing.draft.attach(older, to: writing.capture)
        writing.draft.attach(file, to: writing.capture)
        XCTAssertEqual(capture.actions, [])
        XCTAssertFalse(writing.isEmpty)
        capture.publish(InboxCaptureState())
        try await eventually { !self.capture.actions.isEmpty }
        let attached = InboxCaptureAction.attach(
            filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files
        )
        XCTAssertEqual(capture.actions, [attached], "The last one counts")
        XCTAssertNil(writing.draft.waitingFile)
    }

    func testAFileThatWaitsDoesNotReplaceTheOneOfARefusedCapture() async throws {
        let own = InboxCaptureAttachment(filename: "own.png", mimeType: "image/png", byteSize: 1)
        let file = CaptureFile(filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        writing.draft.submit(with: own)
        capture.publish(InboxCaptureState(attachment: own, sending: true))
        writing.draft.attach(file, to: writing.capture)
        capture.publish(InboxCaptureState(attachment: own, failure: Failed(kind: .unavailable)))
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(capture.actions, [])
        XCTAssertEqual(writing.draft.waitingFile, file)
        let later = CaptureFile(filename: "b.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        writing.draft.attach(later, to: writing.capture)
        XCTAssertEqual(capture.actions, [], "Nor does one that comes after the refusal")
        XCTAssertEqual(writing.draft.waitingFile, later)
        // The capture went through at last.
        capture.publish(InboxCaptureState())
        writing.draft.attachWaiting(to: writing.capture)
        XCTAssertEqual(capture.actions.count, 1)
        XCTAssertNil(writing.draft.waitingFile)
    }

    func testAFileGivenAfterARefusalWithoutOneIsReplacedByTheNext() {
        let file = CaptureFile(filename: "b.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files)
        let given = InboxCaptureAttachment(filename: "a.pdf", mimeType: "application/pdf", byteSize: 1)
        writing.draft.submit(with: nil)
        capture.publish(InboxCaptureState(attachment: given, failure: Failed(kind: .unavailable)))
        writing.draft.attach(file, to: writing.capture)
        XCTAssertNil(writing.draft.waitingFile)
        XCTAssertEqual(capture.actions.count, 1)
    }

    // MARK: - Changing
    /// The writing over a model that is changing an item when `send` returns, as the shared ViewModel is.
    private func makeAnswering() -> InboxWriting {
        let models = ScriptedScreenModelFactory()
        models.inboxCapture = { [capture] in ChangingCaptureModel(scripted: capture) }
        return InboxWriting(models: models)
    }

    func testChangesGoOneAfterTheOtherAndEachRefusalCounts() async throws {
        let writing = makeAnswering()
        writing.change("i", with: .changeTime(itemId: "i", time: "08:00"))
        writing.save("Typo", of: "i")
        writing.save("Other", of: "o")
        XCTAssertEqual(capture.actions, [.changeTime(itemId: "i", time: "08:00")])
        XCTAssertTrue(writing.isChanging("o"))
        capture.publish(InboxCaptureState())
        try await eventually { self.capture.actions.count == 2 }
        XCTAssertNil(writing.changeFailure)
        capture.publish(InboxCaptureState(changeFailure: Failed(kind: .unavailable)))
        try await eventually { self.capture.actions.count == 3 }
        XCTAssertEqual(writing.changeFailure, Failed(kind: .unavailable))
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
        capture.publish(InboxCaptureState())
        try await eventually { !writing.isSending }
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
        XCTAssertEqual(writing.changeFailure, Failed(kind: .unavailable), "The person did not read it yet")
    }

    func testADeletionThatIsRefusedLeavesTheDraftOfItsItem() async throws {
        let writing = makeAnswering()
        writing.sourceDrafts = ["i": "Typo"]
        writing.delete("i")
        XCTAssertTrue(writing.isEmpty)
        capture.publish(InboxCaptureState(changeFailure: Failed(kind: .unavailable)))
        try await eventually { !writing.isSending }
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
    }

    func testNothingThatWaitsIsSentAfterItsSession() async throws {
        let writing = makeAnswering()
        writing.save("A", of: "i")
        writing.save("B", of: "o")
        writing.stop()
        capture.publish(InboxCaptureState())
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(capture.actions, [.editText(itemId: "i", text: "A")])
        XCTAssertFalse(writing.isSending)
    }

    func testACaptureThatWentThroughLeavesWhatWasTypedSince() {
        let cases: [(sent: String, steps: [String], rest: String)] = [
            ("Buy milk", [], ""),
            ("Buy milk", ["Buy milk and eggs"], " and eggs"),
            ("Buy milk", ["Buy milk milk"], " milk"),
            ("Buy milk", ["Buy omilk", "Buy oamilk", "Buy oatmilk", "Buy oat milk"], "oat "),
            ("Buy milk", [" Buy milk", "- Buy milk", "- Buy milk!"], "- !"),
            ("Buy milk", ["Buy milk?", "Buy milk"], ""),
            ("Buy milk", ["Buy"], ""),
            ("Buy milk", [""], ""),
            ("Buy milk", ["Call"], "Call"),
            ("Buy milk", ["Bread"], "Bread"),
            ("Buy milk", ["Buy silk"], "Buy silk"),
            ("Buy milk", ["Buy ilk", "Buy silk"], "Buy silk"),
            ("a", ["", "b", "ba", "ban"], "ban"),
            ("a", ["", "a", "ap", "app"], "app"),
            ("a", ["banana"], "banana"),
            ("", ["Bread"], "Bread")
        ]
        for (sent, steps, rest) in cases {
            let draft = InboxCaptureDraft()
            draft.text = sent
            draft.submit(with: nil)
            steps.forEach { draft.text = $0 }
            draft.captured()
            XCTAssertEqual(draft.text, rest, "\(sent), then \(steps)")
            XCTAssertEqual(draft.notice, .captured)
        }
    }
}

@MainActor
private final class ChangingCaptureModel: ScreenModel {

    // MARK: - Properties
    private let scripted: ScriptedInboxCaptureScreenModel
    var state: InboxCaptureState { scripted.state }

    // MARK: - Init
    init(scripted: ScriptedInboxCaptureScreenModel) {
        self.scripted = scripted
    }

    // MARK: - ScreenModel
    func states() -> AsyncStream<InboxCaptureState> { scripted.states() }

    func effects() -> AsyncStream<InboxCaptureEffect> { scripted.effects() }

    func send(_ action: InboxCaptureAction) {
        scripted.send(action)
        switch action {
        case .editText(let itemId, _), .changeTime(let itemId, _), .deleteItem(let itemId):
            scripted.publish(InboxCaptureState(changing: [itemId]))
        case .loadTypes, .pickType, .attach, .removeAttachment, .submit, .dismissFailure, .changeType, .attachToItem,
             .removeItemAttachment: break
        }
    }
}
