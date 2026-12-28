import AppKit
import CoreKit
@testable import MacInbox
import MacKit
import SwiftUI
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
        for (failure, drafts) in [(InboxItemChangeFailure(kind: .unavailable), ["i": "Typo"]), (nil, [:])] {
            writing.sourceDrafts = [:]
            writing.save("Typo", of: "i", stored: "Old")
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
        writing.save("Typo", of: "i", stored: "Old")
        writing.save("Other", of: "o", stored: "Old")
        XCTAssertEqual(capture.actions, [.changeTime(itemId: "i", time: "08:00")])
        XCTAssertTrue(writing.isChanging("o"))
        capture.publish(InboxCaptureState())
        try await eventually { self.capture.actions.count == 2 }
        XCTAssertNil(writing.changeFailure)
        capture.publish(InboxCaptureState(changeFailure: InboxItemChangeFailure(kind: .unavailable)))
        try await eventually { self.capture.actions.count == 3 }
        XCTAssertEqual(writing.changeFailure, InboxItemChangeFailure(kind: .unavailable))
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
        capture.publish(InboxCaptureState())
        try await eventually { !writing.isSending }
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
        XCTAssertEqual(
            writing.changeFailure, InboxItemChangeFailure(kind: .unavailable), "The person did not read it yet"
        )
    }

    func testADeletionThatIsRefusedLeavesTheDraftOfItsItem() async throws {
        let writing = makeAnswering()
        writing.sourceDrafts = ["i": "Typo"]
        writing.delete("i")
        XCTAssertTrue(writing.isEmpty)
        capture.publish(InboxCaptureState(changeFailure: InboxItemChangeFailure(kind: .unavailable)))
        try await eventually { !writing.isSending }
        XCTAssertEqual(writing.sourceDrafts, ["i": "Typo"])
    }

    func testNothingThatWaitsIsSentAfterItsSession() async throws {
        let writing = makeAnswering()
        writing.save("A", of: "i", stored: "Old")
        writing.save("B", of: "o", stored: "Old")
        writing.stop()
        capture.publish(InboxCaptureState())
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(capture.actions, [.editText(itemId: "i", text: "A", stored: "Old")])
        XCTAssertFalse(writing.isSending)
    }

    // MARK: - Ending
    func testTheTextGoesOnceItsCaptureWentThroughAndStaysWhenItIsRefused() {
        let refused = InboxCaptureState(failure: Failed(kind: .unavailable))
        for (end, text, notice) in [
            (InboxCaptureState(), "", InboxCaptureDraft.Notice.captured), (refused, "Buy milk", nil)
        ] {
            let draft = InboxCaptureDraft()
            draft.text = "Buy milk"
            XCTAssertFalse(draft.isLocked(by: InboxCaptureState()))
            draft.submit(with: nil)
            XCTAssertTrue(draft.isLocked(by: InboxCaptureState(sending: true)))
            XCTAssertFalse(draft.isEmpty(with: nil), "It is written until it went through")
            if end.failure == nil {
                XCTAssertTrue(draft.isLocked(by: end), "Until the text is gone")
                draft.captured()
            }
            XCTAssertFalse(draft.isLocked(by: end))
            XCTAssertEqual(draft.text, text)
            XCTAssertEqual(draft.notice, notice)
        }
    }

    func testACaptureIsToldOnce() {
        let draft = InboxCaptureDraft()
        draft.text = "Buy milk"
        draft.submit(with: nil)
        draft.captured()
        draft.text = "Call"
        draft.captured()
        XCTAssertEqual(draft.text, "Call")
    }

    func testTheFieldIsClosedWhileItsCaptureIsOnItsWay() async throws {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        defer { window.close() }
        var isCapturing = false
        let writing = makeAnswering()
        let field = InboxCaptureField(
            capture: writing.capture, draft: writing.draft, style: .box, onWriting: { isCapturing = $0 }
        )
        window.contentView = NSHostingView(rootView: field.observing(writing.capture) { [writing] effect in
            if effect == .captured { writing.draft.captured() }
        })
        window.makeKeyAndOrderFront(nil)
        try await eventually { self.capture.observations == 1 }
        let text = try XCTUnwrap(window.contentView?.textField)
        writing.draft.text = "Buy milk"

        for end in [InboxCaptureState(failure: Failed(kind: .unavailable)), InboxCaptureState()] {
            let count = capture.actions.count
            writing.draft.sendRequests += 1
            try await eventually { self.capture.actions.count == count + 1 }
            XCTAssertTrue(writing.draft.isLocked(by: writing.capture.currentState), "Also after a refusal")
            try await eventually { !text.isEnabled }
            XCTAssertTrue(isCapturing, "What is typed now is no command of the list")
            XCTAssertEqual(writing.draft.text, "Buy milk")
            capture.publish(end)
            if end.failure == nil { capture.emit(.captured) }
            try await eventually { text.isEnabled && window.firstResponder is NSTextView && isCapturing }
            XCTAssertEqual(writing.draft.text, end.failure == nil ? "" : "Buy milk")
        }

        // The list goes while its capture is on its way, as in a narrow window.
        writing.draft.text = "Call"
        writing.draft.sendRequests += 1
        try await eventually { !text.isEnabled && isCapturing }
        window.contentView = NSView()
        try await eventually { !isCapturing }
    }
}

private extension NSView {

    /// The first text field in this view.
    var textField: NSTextField? {
        (self as? NSTextField) ?? subviews.lazy.compactMap(\.textField).first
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
        case .editText(let itemId, _, _), .changeTime(let itemId, _), .deleteItem(let itemId):
            scripted.publish(InboxCaptureState(changing: [itemId]))
        case .submit: scripted.publish(InboxCaptureState(sending: true))
        case .loadTypes, .pickType, .attach, .removeAttachment, .dismissFailure, .changeType, .attachToItem,
             .removeItemAttachment: break
        }
    }
}
