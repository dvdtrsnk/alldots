import AppKit
import CoreKit
@testable import MacInbox
import MacKit
import SwiftUI
import XCTest

/// Nothing typed in the Inbox goes with its page or with the app, and keys typed beside the page do not decide.
@MainActor
final class InboxWorkTests: XCTestCase {

    // MARK: - Properties
    private let inbox = ScriptedInboxScreenModel(state: .content(InboxContent(cards: [InboxSamples.task("a")])))
    private var captures: [ScriptedInboxCaptureScreenModel] = []
    private let work = InboxWork()
    private let field = InboxField(key: "name", type: .text)

    private func makeDesk() -> InboxDesk {
        let models = ScriptedScreenModelFactory()
        models.inbox = { [inbox] in inbox }
        models.inboxCapture = { [unowned self] in
            let model = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
            captures.append(model)
            return model
        }
        models.journal = { _ in
            ScriptedJournalScreenModel(state: JournalState(
                phase: .loading,
                selection: JournalSelection(kind: .day, start: "2026-12-22"),
                today: "2026-12-22"
            ))
        }
        let desk = InboxDesk(models: models, work: work)
        work.open(desk)
        return desk
    }

    // MARK: - Closing
    func testAPageThatClosesSendsItsFieldAndStaysUntilItIsSaved() async throws {
        weak var closed: InboxDesk?
        do {
            let desk = makeDesk()
            closed = desk
            desk.drafts.write("typed", in: field, of: "a")
            inbox.publish(.content(InboxContent(cards: [InboxCard(id: "a", type: .task, saving: true)])))
            work.close(desk)
        }
        XCTAssertTrue(inbox.actions.contains(.setText(cardId: "a", key: "name", text: "typed")))
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertNotNil(closed, "The write is still under way")
        inbox.publish(.content(InboxContent(cards: [InboxSamples.task("a")])))
        try await eventually { closed == nil }
        XCTAssertFalse(work.hasWork)
    }

    func testTheNextInboxGoesOnWithWhatWasNotSent() {
        let first = makeDesk()
        first.writing.draft.text = "Buy milk"
        first.write("Changed", in: InboxDesk.SourceEdit(itemId: "i", original: "Old", hasAttachments: false))
        work.close(first)
        XCTAssertTrue(work.hasWork)
        let second = makeDesk()
        XCTAssertEqual(second.writing.draft.text, "Buy milk")
        XCTAssertEqual(second.writing.sourceDrafts, ["i": "Changed"])
        XCTAssertEqual(captures.count, 1, "The attached file is in the model of the capture")
        XCTAssertEqual(makeDesk().writing.draft.text, "")
    }

    func testATextRefusedAfterThePageClosedIsLeftForTheNextInbox() async throws {
        let desk = makeDesk()
        let edit = InboxDesk.SourceEdit(itemId: "i", original: "Old", hasAttachments: false)
        desk.write("Changed", in: edit)
        desk.end(edit, saving: "Changed")
        let capture = try XCTUnwrap(captures.last)
        capture.publish(InboxCaptureState(changing: ["i"]))
        work.close(desk)
        try await Task.sleep(for: .seconds(1.5))
        capture.publish(InboxCaptureState(changeFailure: InboxItemChangeFailure(kind: .unavailable)))
        try await eventually { !desk.writing.isEmpty && !desk.isSaving }
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(makeDesk().writing.sourceDrafts, ["i": "Changed"])
        XCTAssertEqual(makeDesk().writing.sourceDrafts, [:], "It is left once")
    }

    func testACaptureThatOutlastsItsPageKeepsItsTextUntilItsOutcome() async throws {
        for (failure, rest) in [(Failed(kind: .unavailable), "Buy milk"), (nil, "")] {
            let desk = makeDesk()
            let capture = try XCTUnwrap(captures.last)
            desk.writing.draft.text = "Buy milk"
            desk.writing.draft.submit(with: nil)
            capture.publish(InboxCaptureState(sending: true))
            work.close(desk)
            try await Task.sleep(for: .seconds(1.5))
            XCTAssertEqual(desk.writing.draft.text, "Buy milk")
            XCTAssertTrue(work.hasWork)
            capture.publish(InboxCaptureState(failure: failure))
            try await eventually { failure == nil ? !self.work.hasWork : !desk.isSaving }
            try await Task.sleep(for: .milliseconds(150))
            XCTAssertEqual(desk.writing.draft.text, rest)
            XCTAssertEqual(work.takeLeft() === desk.writing, failure != nil)
        }
    }

    func testAPageThatClosesStaysUntilItsDecisionIsMade() async throws {
        weak var closed: InboxDesk?
        do {
            let desk = makeDesk()
            closed = desk
            inbox.publish(.content(InboxContent(cards: [InboxSamples.task("a")], busy: true)))
            work.close(desk)
        }
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertNotNil(closed)
        inbox.publish(.content(InboxContent()))
        try await eventually { closed == nil }
    }

    // MARK: - Quitting
    func testQuittingSendsAFieldWithoutAsking() async {
        work.confirmsLoss = { XCTFail("Everything was saved"); return false }
        let desk = makeDesk()
        XCTAssertFalse(work.hasWork)
        desk.drafts.write("typed", in: field, of: "a")
        XCTAssertTrue(work.hasWork)
        let mayQuit = await work.finish()
        XCTAssertTrue(mayQuit)
        XCTAssertTrue(inbox.actions.contains(.setText(cardId: "a", key: "name", text: "typed")))
    }

    func testAnUnsentCaptureAndARefusedChangeAskBeforeTheAppQuits() async {
        let desk = makeDesk()
        desk.writing.draft.text = "Buy milk"
        work.confirmsLoss = { false }
        let stays = await work.finish()
        XCTAssertFalse(stays)
        work.confirmsLoss = { true }
        let leaves = await work.finish()
        XCTAssertTrue(leaves)

        desk.writing.draft.text = ""
        desk.drafts.write("typed", in: field, of: "a")
        inbox.publish(.content(InboxContent(cards: [InboxSamples.task("a")], problem: .edit)))
        work.confirmsLoss = { false }
        let staysForTheField = await work.finish()
        XCTAssertFalse(staysForTheField)
    }

    func testQuittingDoesNotAskAboutACaptureThatWentThrough() async throws {
        work.confirmsLoss = { XCTFail("Everything was sent"); return false }
        for closes in [true, false] {
            let desk = makeDesk()
            let capture = try XCTUnwrap(captures.last)
            desk.writing.draft.text = "Buy milk"
            desk.writing.draft.submit(with: nil)
            capture.publish(InboxCaptureState(sending: true))
            if closes { work.close(desk) }
            let quitting = Task { await work.finish() }
            try await Task.sleep(for: .milliseconds(100))
            capture.publish(InboxCaptureState())
            let mayQuit = await quitting.value
            XCTAssertTrue(mayQuit)
        }
    }

    func testNothingOfAPersonWhoSignedOutComesBack() {
        let desk = makeDesk()
        desk.writing.draft.text = "Private"
        work.close(desk)
        work.sessionEnded()
        XCTAssertFalse(work.hasWork)
        XCTAssertNil(work.takeLeft())
    }

    func testAPageThatGoesAfterItsSessionEndedLeavesNothing() async throws {
        let desk = makeDesk()
        desk.writing.draft.text = "Private"
        desk.drafts.write("typed", in: field, of: "a")
        work.sessionEnded()
        work.close(desk)
        XCTAssertFalse(work.hasWork)
        XCTAssertFalse(inbox.actions.contains(.setText(cardId: "a", key: "name", text: "typed")))
        XCTAssertEqual(makeDesk().writing.draft.text, "")
    }

    func testACaptureUnderWayWhenTheSessionEndsLeavesNothing() async throws {
        for endsBeforeThePageCloses in [true, false] {
            let desk = makeDesk()
            desk.writing.draft.text = "Private"
            let capture = try XCTUnwrap(captures.last)
            capture.publish(InboxCaptureState(sending: true))
            if endsBeforeThePageCloses { work.sessionEnded() }
            work.close(desk)
            if !endsBeforeThePageCloses { work.sessionEnded() }
            capture.publish(InboxCaptureState(failure: Failed(kind: .unavailable)))
            try await Task.sleep(for: .seconds(1.5))
            XCTAssertFalse(work.hasWork)
            XCTAssertNil(work.takeLeft())
        }
    }

    func testAPageThatComesBackKeepsItsTextWhenItClosesAgain() async throws {
        let desk = makeDesk()
        work.close(desk)
        work.open(desk)
        try await Task.sleep(for: .seconds(1.5))
        desk.writing.draft.text = "Buy milk"
        XCTAssertTrue(work.hasWork)
        work.close(desk)
        XCTAssertEqual(makeDesk().writing.draft.text, "Buy milk")
    }

    // MARK: - Keyboard
    func testATextBesideThePageIsElsewhereAndOneInItIsNot() {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 200), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let keyboard = InboxKeyboard()
        let page = NSHostingView(rootView: InboxKeyboardKeeper(keyboard: keyboard) { _ in })
        page.frame = NSRect(x: 0, y: 0, width: 400, height: 200)
        let inside = NSTextView(frame: NSRect(x: 100, y: 20, width: 100, height: 20))
        let beside = NSTextView(frame: NSRect(x: 450, y: 20, width: 100, height: 20))
        [page, inside, beside].forEach { window.contentView?.addSubview($0) }
        page.layoutSubtreeIfNeeded()
        window.makeFirstResponder(beside)
        XCTAssertTrue(keyboard.isWritingElsewhere)
        window.makeFirstResponder(inside)
        XCTAssertFalse(keyboard.isWritingElsewhere)
        window.makeFirstResponder(nil)
        XCTAssertFalse(keyboard.isWritingElsewhere)
    }
}
