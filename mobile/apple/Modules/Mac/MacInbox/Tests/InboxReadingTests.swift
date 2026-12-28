import AppKit
import CoreKit
@testable import MacInbox
import MacKit
import SwiftUI
import XCTest

/// A file that is still being read is part of what is written: nothing is sent without it, and it is not lost with the
/// page it was given to.
@MainActor
final class InboxReadingTests: XCTestCase {

    // MARK: - Properties
    private let capture = ScriptedInboxCaptureScreenModel(state: InboxCaptureState())
    private let work = InboxWork()
    private lazy var models: ScriptedScreenModelFactory = {
        let models = ScriptedScreenModelFactory()
        models.inbox = { ScriptedInboxScreenModel(state: .content(InboxContent())) }
        models.inboxCapture = { [capture] in capture }
        return models
    }()
    private lazy var writing = InboxWriting(models: models)

    private func file(_ name: String) -> CaptureFile {
        CaptureFile(filename: name, mimeType: "application/pdf", base64: "YQ==", source: .files)
    }

    private func attaching(_ name: String) -> InboxCaptureAction {
        .attach(filename: name, mimeType: "application/pdf", base64: "YQ==", source: .files)
    }

    private var sent: [InboxCaptureAction] { capture.actions.filter { $0 != .loadTypes } }

    // MARK: - Sending
    func testACaptureIsHeldBackUntilItsFileIsRead() async throws {
        let field = InboxCaptureField(capture: writing.capture, draft: writing.draft, style: .box)
        let window = show(field)
        defer { window.close() }
        writing.draft.text = "Contract"
        let disk = SlowFile()
        writing.draft.read(disk.reading(), to: writing.capture)
        writing.draft.sendRequests += 1
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(sent, [])

        disk.result = .success(file("a.pdf"))
        try await eventually { !self.writing.draft.isReading }
        XCTAssertEqual(sent, [attaching("a.pdf")])
        writing.draft.sendRequests += 1
        try await eventually { self.sent.count == 2 }
        guard case .submit("Contract", _, _) = sent.last else { return XCTFail("Not sent") }
    }

    func testTheQuickCaptureStaysForAFileThatIsRead() async throws {
        let navigator = Panel()
        let draft = InboxCaptureDraft()
        let window = show(
            InboxQuickCapture(models: models, draft: draft).environment(\.macNavigator, MacNavigator(navigator))
        )
        defer { window.close() }
        try await eventually { self.capture.observations == 1 }
        let disk = SlowFile()
        draft.read(disk.reading(), to: InboxCaptureStore(capture))
        try await eventually { navigator.holdsDraft }
        draft.submit(with: nil)
        capture.emit(.captured)
        try await eventually { draft.notice == .captured }
        XCTAssertEqual(navigator.endedCreates, 0)

        draft.submit(with: nil)
        disk.result = .failure(.unreadable)
        try await eventually { !navigator.holdsDraft }
        capture.emit(.captured)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(draft.notice, .problem(.unreadable), "It came after the capture was sent")
        XCTAssertEqual(navigator.endedCreates, 0)

        draft.submit(with: nil)
        capture.emit(.captured)
        try await eventually { navigator.endedCreates == 1 }
    }

    // MARK: - Reading
    func testTheFileGivenLastCountsAlsoWhenItIsReadFirst() async throws {
        let (slow, fast) = (SlowFile(), SlowFile())
        writing.draft.read(slow.reading(), to: writing.capture)
        writing.draft.read(fast.reading(isOneOfMany: true), to: writing.capture)
        fast.result = .success(file("fast.pdf"))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(sent, [])
        XCTAssertTrue(writing.draft.isReading)
        slow.result = .success(file("slow.pdf"))
        try await eventually { !self.writing.draft.isReading }
        XCTAssertEqual(sent, [attaching("slow.pdf"), attaching("fast.pdf")])
        XCTAssertEqual(writing.draft.notice, .oneFile)
    }

    func testAFileThatCannotBeReadIsToldAlsoWhenAnotherOneIsAttached() async throws {
        for isOneOfMany in [true, false] {
            let (broken, good) = (SlowFile(), SlowFile())
            writing.draft.read(broken.reading(), to: writing.capture)
            writing.draft.read(good.reading(isOneOfMany: isOneOfMany), to: writing.capture)
            XCTAssertNil(writing.draft.notice, "What was told before is over")
            broken.result = .failure(.unreadable)
            good.result = .success(file("a.pdf"))
            try await eventually { !self.writing.draft.isReading }
            XCTAssertEqual(sent.last, attaching("a.pdf"))
            XCTAssertEqual(writing.draft.notice, .problem(.unreadable))
        }
    }

    // MARK: - Closing
    func testAFileThatIsReadWhenThePageClosesIsInTheNextInbox() async throws {
        let disk = SlowFile()
        do {
            let desk = InboxDesk(models: models, work: work)
            work.open(desk)
            desk.writing.draft.read(disk.reading(), to: desk.capture)
            work.close(desk)
        }
        XCTAssertTrue(work.hasWork)
        let next = InboxDesk(models: models, work: work)
        XCTAssertTrue(next.writing.draft.isReading)
        disk.result = .success(file("a.pdf"))
        try await eventually { !next.writing.draft.isReading }
        XCTAssertEqual(sent, [attaching("a.pdf")])
    }

    func testAFileLeftUnreadableDoesNotHoldTheAppButIsTold() async throws {
        let disk = SlowFile()
        let desk = InboxDesk(models: models, work: work)
        work.open(desk)
        desk.writing.draft.read(disk.reading(), to: desk.capture)
        work.close(desk)
        disk.result = .failure(.unsupported)
        try await eventually { !desk.writing.draft.isReading }
        try await eventually { !self.work.hasWork }
        XCTAssertEqual(InboxDesk(models: models, work: work).writing.draft.notice, .problem(.unsupported))
    }

    func testWhatIsUnsentComesBackBeforeWhatIsOnlyToBeTold() async throws {
        let desk = InboxDesk(models: models, work: work)
        work.open(desk)
        let other = InboxDesk(models: models, work: work)
        work.open(other)
        desk.writing.draft.text = "Buy milk"
        work.close(desk)
        let disk = SlowFile()
        other.writing.draft.read(disk.reading(), to: other.capture)
        work.close(other)
        disk.result = .failure(.unreadable)
        try await eventually { !other.writing.draft.isReading }
        XCTAssertTrue(work.takeLeft() === desk.writing)
        XCTAssertTrue(work.takeLeft() === other.writing)
        XCTAssertNil(work.takeLeft())
    }

    func testAFileForACapturedItemKeepsItsPageUntilItIsAttached() async throws {
        let disk = SlowFile()
        weak var closed: InboxDesk?
        do {
            let desk = InboxDesk(models: models, work: work)
            closed = desk
            work.open(desk)
            desk.writing.read(disk.reading(), to: "i")
            XCTAssertTrue(desk.writing.isChanging("i"))
            XCTAssertFalse(desk.writing.isChanging("other"))
            work.close(desk)
        }
        try await Task.sleep(for: .seconds(1.5))
        XCTAssertNotNil(closed, "The file is still read")
        XCTAssertTrue(work.hasWork)
        disk.result = .success(file("a.pdf"))
        try await eventually { closed == nil }
        XCTAssertEqual(sent, [.attachToItem(
            itemId: "i", filename: "a.pdf", mimeType: "application/pdf", base64: "YQ==", source: .files
        )])
        XCTAssertFalse(work.hasWork)
    }

    func testAFileForACapturedItemThatCannotBeReadIsToldAlsoByTheNextInbox() async throws {
        let disk = SlowFile()
        weak var closed: InboxDesk?
        do {
            let desk = InboxDesk(models: models, work: work)
            closed = desk
            work.open(desk)
            desk.writing.read(disk.reading(), to: "i")
            work.close(desk)
        }
        disk.result = .failure(.unreadable)
        try await eventually { closed == nil }
        XCTAssertTrue(work.hasWork, "Quitting asks, as nobody was told")
        let next = InboxDesk(models: models, work: work)
        XCTAssertEqual(next.writing.fileProblem, .unreadable)
        XCTAssertFalse(next.writing.isChanging("i"))
        XCTAssertEqual(sent, [])
    }

    func testAFileForACapturedItemThatCannotBeReadAsksBeforeTheAppQuits() async throws {
        let desk = InboxDesk(models: models, work: work)
        work.open(desk)
        let disk = SlowFile()
        desk.writing.read(disk.reading(), to: "i")
        var questions = 0
        work.confirmsLoss = {
            questions += 1
            return false
        }
        let quitting = Task { await work.finish() }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(questions, 0, "The file is still read")
        disk.result = .failure(.unreadable)
        let mayQuit = await quitting.value
        XCTAssertFalse(mayQuit)
        XCTAssertEqual(questions, 1)

        let asksAgain = await work.finish()
        XCTAssertFalse(asksAgain, "Also when nothing is under way any more")
        desk.writing.fileProblem = nil
        XCTAssertFalse(work.hasWork)
    }

    func testAFileReadAfterItsSessionEndedIsNotAttached() async throws {
        let (own, other) = (SlowFile(), SlowFile())
        writing.draft.read(own.reading(), to: writing.capture)
        writing.read(other.reading(), to: "i")
        writing.stop()
        own.result = .success(file("a.pdf"))
        other.result = .success(file("b.pdf"))
        try await eventually { !self.writing.draft.isReading }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(sent, [])
        XCTAssertFalse(writing.isSending)
    }

    // MARK: - Helpers
    private func show(_ view: some View) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: [.titled], backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.orderFrontRegardless()
        return window
    }
}

/// The panel of a new capture.
@MainActor
private final class Panel: MacNavigating {

    // MARK: - Properties
    private(set) var holdsDraft = false
    private(set) var endedCreates = 0

    // MARK: - MacNavigating
    func endCreate() { endedCreates += 1 }

    func holdsDraft(_ holds: Bool) { holdsDraft = holds }

    func open(_ destination: MacDestination, _ disposition: MacDisposition) {}

    func goBack() {}

    func goForward() {}

    func leave() {}

    func closePeek() {}

    func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) {}

    func create(_ what: MacQuickCreate) {}
}

/// A file whose bytes come once the test says so.
@MainActor
private final class SlowFile {

    // MARK: - Properties
    var result: Result<CaptureFile, CaptureFileProblem>?

    // MARK: - Methods
    func reading(isOneOfMany: Bool = false) -> CaptureFileReading {
        CaptureFileReading(isOneOfMany: isOneOfMany) { () async throws(CaptureFileProblem) in
            while true {
                if let result = self.result { return try result.get() }
                try? await Task.sleep(for: .milliseconds(5))
            }
        }
    }
}
