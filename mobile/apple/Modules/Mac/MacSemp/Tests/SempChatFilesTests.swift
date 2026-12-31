import AppKit
import CoreKit
import ImageIO
import MacKit
@testable import MacSemp
import SwiftUI
import UniformTypeIdentifiers
import XCTest

/// Mentions in a draft, files on their way into a message and where the review of a change leads.
@MainActor
final class SempChatFilesTests: XCTestCase {

    private static let mention = SempDraftMention(start: 4, length: 5, itemId: "i", databaseId: "d", title: "Roof")

    // MARK: - Mentions
    func testADeletionThatReachesIntoAMentionTakesItWhole() {
        let cases: [(NSRange, NSRange)] = [
            (NSRange(location: 8, length: 1), NSRange(location: 4, length: 5)),
            (NSRange(location: 2, length: 3), NSRange(location: 2, length: 7)),
            (NSRange(location: 3, length: 1), NSRange(location: 3, length: 1)),
            (NSRange(location: 9, length: 1), NSRange(location: 9, length: 1))
        ]
        for (deleted, expected) in cases {
            XCTAssertEqual(SempDraftMentions.deletion(of: deleted, mentions: [Self.mention]), expected, "\(deleted)")
        }
    }

    func testAnEditMovesTheMentionsAfterItAndDropsTheOneWrittenInto() {
        let cases: [(NSRange, Int, Int?)] = [
            (NSRange(location: 0, length: 0), 2, 6), (NSRange(location: 4, length: 0), 1, 5),
            (NSRange(location: 0, length: 3), 0, 1), (NSRange(location: 9, length: 0), 3, 4),
            (NSRange(location: 6, length: 0), 1, nil)
        ]
        for (range, length, start) in cases {
            let after = SempDraftMentions.adjusted([Self.mention], replacing: range, length: length)
            XCTAssertEqual(after.first?.start, start, "\(range) by \(length)")
        }
    }

    func testAMentionWhoseTextIsGoneIsDropped() {
        XCTAssertEqual(SempDraftMentions.intact([Self.mention], in: "See @Roof"), [Self.mention])
        XCTAssertEqual(SempDraftMentions.intact([Self.mention], in: "See @Roo"), [])
        XCTAssertEqual(SempDraftMentions.intact([Self.mention], in: "Seen @Roof"), [])
    }

    func testChoosingWritesTheTitleWhereTheAtStoodWithOneSpaceAfterIt() throws {
        let suggestion = SempMentionSuggestion(
            itemId: "i", databaseId: "d", databaseKey: "projects", kind: .project, title: "Roof"
        )
        for (draft, expected) in [("See @Ro", "See @Roof "), ("See @Ro today", "See @Roof today")] {
            let next = try XCTUnwrap(SempDraftMentions.choosing(
                suggestion, in: draft, from: 4, caret: 7, mentions: []
            ))
            XCTAssertEqual(next.text, expected)
            XCTAssertEqual(next.mentions, [Self.mention])
            XCTAssertEqual(next.caret, 10)
        }
        XCTAssertNil(SempDraftMentions.choosing(suggestion, in: "@", from: 1, caret: 0, mentions: []))
    }

    func testDeletingIntoAMentionInTheFieldTakesTheWholeToken() async throws {
        var text = "See @Roof"
        var mentions = [Self.mention]
        let field = SempField(
            text: Binding { text } set: { text = $0 }, placeholder: "", identifier: "field",
            mentions: Binding { mentions } set: { mentions = $0 }
        )
        let page = try ShownPage(AnyView(field))
        defer { page.close() }
        await page.until { !page.views(SempFieldTextView.self).isEmpty }
        let view = try XCTUnwrap(page.views(SempFieldTextView.self).first)
        view.setSelectedRange(NSRange(location: 9, length: 0))
        view.deleteBackward(nil)
        XCTAssertEqual(text, "See ")
        XCTAssertEqual(mentions, [])
    }

    func testReturnChoosesFromTheOpenListInsteadOfSending() async throws {
        var draft = "@Ro"
        var mentions: [SempDraftMention] = []
        var sent: [SempThreadAction] = []
        let state = SempThreadState(phase: .ready, mention: SempMentionState(
            start: 0, query: "Ro", isLoading: false, suggestions: [SempMentionSuggestion(
                itemId: "i", databaseId: "d", databaseKey: "projects", kind: .project, title: "Roof"
            )]
        ))
        let composer = SempComposer(
            state: state, draft: Binding { draft } set: { draft = $0 }, focus: 0, send: { sent.append($0) },
            attach: { _ in }, addFiles: { _ in }, reads: PendingReads(),
            mentions: Binding { mentions } set: { mentions = $0 }
        )
        let page = try ShownPage(AnyView(composer))
        defer { page.close() }
        await page.until { !page.views(SempFieldTextView.self).isEmpty }
        let view = try XCTUnwrap(page.views(SempFieldTextView.self).first)
        view.setSelectedRange(NSRange(location: 3, length: 0))
        try await Task.sleep(for: .milliseconds(100))
        view.doCommand(by: #selector(NSResponder.insertNewline))
        XCTAssertEqual(mentions.map(\.itemId), ["i"])
        XCTAssertFalse(sent.contains { if case .send = $0 { true } else { false } })
    }

    func testReturnSendsOnlyWhatTheSharedChatTakes() async throws {
        let ready = SempFile(id: "f", name: "plan.txt", mimeType: "text/plain", phase: .ready)
        let stillRead = "file still read"
        let cases: [(String, SempThreadState, Bool)] = [
            ("text", SempThreadState(phase: .ready), true),
            ("blocked", SempThreadState(phase: .ready, sendBlocked: true), false),
            (stillRead, SempThreadState(phase: .ready), false),
            ("files alone", SempThreadState(phase: .ready, files: [ready], hasSendables: true), true)
        ]
        for (name, state, sends) in cases {
            var draft = name == "files alone" ? "" : "Hi"
            var sent: [SempThreadAction] = []
            let reads = PendingReads()
            let gate = AsyncStream<Void>.makeStream()
            if name == stillRead { reads.start { for await _ in gate.stream {} } }
            let composer = SempComposer(
                state: state, draft: Binding { draft } set: { draft = $0 }, focus: 0, send: { sent.append($0) },
                attach: { _ in }, addFiles: { _ in }, reads: reads, mentions: .constant([])
            )
            let page = try ShownPage(AnyView(composer))
            defer { page.close() }
            await page.until { !page.views(SempFieldTextView.self).isEmpty }
            let view = try XCTUnwrap(page.views(SempFieldTextView.self).first)
            view.doCommand(by: #selector(NSResponder.insertNewline))
            XCTAssertEqual(sent.contains { if case .send = $0 { true } else { false } }, sends, name)
            gate.continuation.finish()
        }
    }

    // MARK: - Files
    func testAHEICPhotoLeavesAsAJPEG() async throws {
        let file = try await read(.heic)
        XCTAssertEqual(file.name, "photo.jpg")
        XCTAssertEqual(file.mimeType, "image/jpeg")
        XCTAssertEqual(Array(file.data.prefix(2)), [0xFF, 0xD8])
    }

    func testAPictureOfThePasteboardIsNamedByItsType() async throws {
        let cases: [(UTType, String, String)] = [
            (.png, "photo.png", "image/png"), (.jpeg, "photo.jpeg", "image/jpeg"), (.tiff, "photo.png", "image/png")
        ]
        for (type, name, mimeType) in cases {
            let file = try await read(type)
            XCTAssertEqual(file.name, name)
            XCTAssertEqual(file.mimeType, mimeType)
        }
    }

    func testAFileKeepsItsNameAndAFolderIsRefused() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("plan.txt")
        try Data("plan".utf8).write(to: url)
        XCTAssertEqual(
            try SempPickedFile.read(url),
            SempPickedFile(name: "plan.txt", mimeType: "text/plain", data: Data("plan".utf8))
        )
        XCTAssertThrowsError(try SempPickedFile.read(folder))
    }

    // MARK: - Private
    private func read(_ type: UTType) async throws -> SempPickedFile {
        let source = SempFileSource.picture(try picture(type), name: "photo", type: type)
        let result = await SempFileIntake.read([source])
        return try XCTUnwrap(result.files.first)
    }

    /// One pixel encoded as `type`.
    private func picture(_ type: UTType) throws -> Data {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        let image = try XCTUnwrap(context.makeImage())
        let data = NSMutableData()
        let destination = try XCTUnwrap(
            CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
        )
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
    }
}
