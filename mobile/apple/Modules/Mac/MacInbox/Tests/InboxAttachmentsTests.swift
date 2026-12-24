import CoreKit
@testable import MacInbox
import XCTest

/// The files of the cards, which the shared layer hands over one at a time.
@MainActor
final class InboxAttachmentsTests: XCTestCase {

    // MARK: - Properties
    private var opened: [String] = []
    private var closed = 0
    private lazy var files = InboxAttachments(
        open: { [unowned self] _, id in opened.append(id) },
        close: { [unowned self] _ in closed += 1 }
    )
    private let card = InboxAttachments.Owner.card("a")
    private let attachments = [
        InboxAttachment(id: "photo", mediaType: "image/jpeg"), InboxAttachment(id: "voice", mediaType: "audio/mp4"),
        InboxAttachment(id: "scan", mediaType: "application/pdf")
    ]

    // MARK: - Tests
    func testThePicturesOfACardAreFetchedOneAfterTheOtherWithoutShowingThem() {
        files.prepare(attachments, of: card)
        XCTAssertEqual(opened, ["photo"])
        files.take(AttachmentPreview(attachmentId: "photo", phase: .opening))
        XCTAssertEqual(opened, ["photo"])
        files.take(open("photo"))
        XCTAssertEqual(opened, ["photo", "scan"])
        XCTAssertEqual(closed, 1)
        files.take(AttachmentPreview(attachmentId: "scan", phase: .failed(.unavailable)))
        XCTAssertNil(files.shown)
        XCTAssertNil(files.failure, "Nobody asked for it")
        files.prepare(attachments, of: card)
        XCTAssertEqual(opened.count, 2, "One is here and the other was refused")
    }

    func testAFileThePersonAsksForGoesFirstAndIsShown() {
        files.prepare(attachments, of: card)
        files.show("voice", of: card)
        XCTAssertEqual(opened, ["photo", "voice"])
        XCTAssertEqual(files.openingId, "voice")
        files.take(open("voice"))
        XCTAssertEqual(files.shown?.lastPathComponent, "voice")
        XCTAssertNil(files.openingId)
        XCTAssertEqual(opened, ["photo", "voice", "photo"], "What was interrupted goes on")
        XCTAssertEqual(files.urls(of: attachments).map(\.lastPathComponent), ["voice"])
    }

    func testAFileAskedForDoesNotOpenOverWhatIsSelectedLater() {
        files.show("voice", of: card)
        files.select(attachments)
        XCTAssertEqual(files.openingId, "voice", "It is still among the files of what is selected")
        files.select([])
        XCTAssertNil(files.openingId)
        files.take(open("voice"))
        XCTAssertNil(files.shown)
        XCTAssertEqual(files.urls(of: attachments).map(\.lastPathComponent), ["voice"])
    }

    func testAFileThePersonAskedForThatCannotBeOpenedSaysSo() {
        files.show("voice", of: card)
        files.take(AttachmentPreview(attachmentId: "voice", phase: .failed(.notFound)))
        XCTAssertEqual(files.failure, Failed(kind: .notFound))
        XCTAssertNil(files.openingId)
        files.show("voice", of: card)
        XCTAssertEqual(opened, ["voice", "voice"], "It can be asked for again")
    }

    // MARK: - Helpers
    private func open(_ id: String) -> AttachmentPreview {
        AttachmentPreview(attachmentId: id, phase: .open(URL(filePath: "/tmp/\(id)")))
    }
}
