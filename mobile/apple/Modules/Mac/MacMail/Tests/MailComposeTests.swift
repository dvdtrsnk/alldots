import AppKit
import CoreKit
@testable import MacMail
import SwiftUI
import XCTest

@MainActor
final class MailComposeTests: XCTestCase {

    // MARK: - Recipients
    func testTypedAndPastedRecipientsAreRead() {
        XCTAssertEqual(
            MailAddressText.recipients(in: "a@x.cz, Petr Novák <petr@novak.cz>;\n\"Eva\" <eva@x.cz>, "),
            [
                MailRecipient(name: "", address: "a@x.cz"), MailRecipient(name: "Petr Novák", address: "petr@novak.cz"),
                MailRecipient(name: "Eva", address: "eva@x.cz")
            ]
        )
        XCTAssertEqual(MailAddressText.recipients(in: " , "), [])
        XCTAssertEqual(
            MailAddressText.recipients(in: "\"Novák, Petr\" <petr@novak.cz>, a@x.cz\r\nb@x.cz"),
            [
                MailRecipient(name: "Novák, Petr", address: "petr@novak.cz"),
                MailRecipient(name: "", address: "a@x.cz"), MailRecipient(name: "", address: "b@x.cz")
            ]
        )
    }

    func testARecipientBeingTypedEndsWithASeparatorOutsideItsQuotedName() {
        for (text, isSeparated) in [("a@x.cz", false), ("a@x.cz,", true), ("\"Novák, P", false), ("a@x.cz\r\n", true)] {
            XCTAssertEqual(MailAddressText.isSeparated(text), isSeparated, text)
        }
    }

    func testAnAddressIsCheckedByTheSharedLayerUnlessItCameWithAName() {
        XCTAssertEqual(
            MailRecipient(name: "Eva", address: "eva@x.cz").adding(to: .copy),
            .addRecipient(name: "Eva", address: "eva@x.cz", field: .copy)
        )
        XCTAssertEqual(
            MailRecipient(name: "", address: "eva").adding(to: .primary), .addAddress("eva", field: .primary)
        )
        XCTAssertEqual(
            MailRecipient(name: "Eva", address: "eva").adding(to: .blindCopy), .addAddress("eva", field: .blindCopy)
        )
    }

    // MARK: - Unsaved text
    func testAMessageIsBlankUntilSomethingIsWritten() {
        XCTAssertTrue(MailWriting(state: MailComposeState(senderId: "m1"), subject: "", body: "\n ").isBlank)
        XCTAssertFalse(MailWriting(state: MailComposeState(), subject: "S", body: "").isBlank)
        XCTAssertFalse(MailWriting(state: MailComposeState(), subject: "", body: "B").isBlank)
        let copied = MailComposeState(bccRecipients: [MailRecipient(name: "", address: "a@x.cz")])
        XCTAssertFalse(MailWriting(state: copied, subject: "", body: "").isBlank)
        XCTAssertNotEqual(
            MailWriting(state: copied, subject: "", body: ""),
            MailWriting(state: MailComposeState(), subject: "", body: "")
        )
    }

    // MARK: - Files
    func testFilesAreReadAndFoldersAreLeftOut() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "plán.txt")
        try Data("obsah".utf8).write(to: file)
        let link = folder.appending(path: "link.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        let web = try XCTUnwrap(URL(string: "https://x.cz"))
        for missing in [folder, folder.appending(path: "gone"), web] {
            let read = await MailFileReader.read(.files([missing, file, link]))
            XCTAssertEqual(read, MailReadFiles(files: ["plán.txt", "link.txt"].map {
                MailComposeFile(filename: $0, mimeType: "text/plain", content: Data("obsah".utf8))
            }, problem: .unreadable))
        }
    }

    func testFilesThatDoNotFitTogetherAreLeftOutUnread() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = try [3, 2, 1].map { size in
            let file = folder.appending(path: "\(size)")
            try Data(count: size).write(to: file)
            return file
        }
        let cases: [(Int, [String], MailFileProblem?)] = [
            (6, ["3", "2", "1"], nil), (4, ["3", "1"], .tooLarge), (0, [], .tooLarge)
        ]
        for (limit, names, problem) in cases {
            let read = await MailFileReader.read(.files(files), limit: limit)
            XCTAssertEqual(read.files.map(\.filename), names)
            XCTAssertEqual(read.problem, problem)
        }
        // Its size is looked at, not its content, which nobody may read.
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: files[0].path)
        let locked = await [MailFileReader.read(.files(files), limit: 2), MailFileReader.read(.files(files), limit: 6)]
        XCTAssertEqual(locked.map(\.problem), [.tooLarge, .unreadable])
        let picture = await MailFileReader.read(.picture(Data([1, 2]), isPNG: true), limit: 1)
        XCTAssertEqual(picture, MailReadFiles(problem: .tooLarge))
    }

    func testWhatThePasteboardHoldsIsTakenAsFilesAPictureOrText() async throws {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.setString("text", forType: .string)
        XCTAssertFalse(MailFileSource.isOn(pasteboard))
        XCTAssertNil(MailFileSource(pasteboard))
        let file = FileManager.default.temporaryDirectory.appending(path: "gone.txt")
        pasteboard.clearContents()
        pasteboard.writeObjects([file as NSURL])
        XCTAssertTrue(MailFileSource.isOn(pasteboard))
        guard case .files(let urls)? = MailFileSource(pasteboard) else { return XCTFail("The file is not taken") }
        XCTAssertEqual(urls.map(\.lastPathComponent), ["gone.txt"])
        let tiff = try XCTUnwrap(NSImage(size: NSSize(width: 1, height: 1), flipped: false) { $0.fill(); return true }
            .tiffRepresentation)
        for (type, data) in [(NSPasteboard.PasteboardType.png, Data([1, 2])), (.tiff, tiff)] {
            pasteboard.clearContents()
            pasteboard.setData(data, forType: type)
            XCTAssertTrue(MailFileSource.isOn(pasteboard))
            let source = try XCTUnwrap(MailFileSource(pasteboard))
            let read = await MailFileReader.read(source)
            let picture = try XCTUnwrap(read.files.first)
            XCTAssertEqual(picture.mimeType, "image/png")
            XCTAssertTrue(picture.filename.hasSuffix(".png"))
            if type == .png { XCTAssertEqual(picture.content, data) } else {
                XCTAssertEqual(picture.content.prefix(4), Data([0x89, 0x50, 0x4E, 0x47]))
            }
        }
    }

    func testTheStatusSaysWhyAFileIsMissing() async {
        let broken = await MailFileReader.read(.picture(Data([1]), isPNG: false))
        XCTAssertEqual(broken, MailReadFiles(problem: .unreadable))
        XCTAssertTrue(mailText("mail.compose.file.tooLarge", "100 MB").contains("100 MB"))
    }

    // MARK: - Text
    func testTheQuoteThatComesWhileACharacterIsComposedIsKept() {
        for inserts in [true, false] {
            var text = "Dobr"
            let binding = Binding { text } set: { text = $0 }
            let editor = MailTextEditor(text: binding, focusRequests: 0, onEscape: nil, onFiles: { _ in })
            let coordinator = editor.makeCoordinator()
            let view = MailComposeTextView(usingTextLayoutManager: true)
            view.delegate = coordinator
            coordinator.show(text, in: view)
            view.setSelectedRange(NSRange(location: 4, length: 0))
            let end = NSRange(location: NSNotFound, length: 0)
            view.setMarkedText("´", selectedRange: NSRange(location: 1, length: 0), replacementRange: end)
            XCTAssertTrue(view.hasMarkedText())

            text += "\n\n> citace"
            coordinator.show(text, in: view)
            XCTAssertTrue(view.hasMarkedText())
            if inserts { view.insertText("ý", replacementRange: end) } else { view.unmarkText() }
            coordinator.composed(in: view)
            coordinator.show(text, in: view)
            let written = inserts ? "Dobrý" : "Dobr´"
            XCTAssertEqual(text, written + "\n\n> citace")
            XCTAssertEqual(view.string, text)
            XCTAssertEqual(view.selectedRange(), NSRange(location: 5, length: 0))
        }
    }

    func testAReplyIsWrittenOverItsQuietQuote() {
        let view = MailComposeTextView(usingTextLayoutManager: true)
        view.write("Ahoj\n> citace")
        XCTAssertEqual(view.selectedRange(), NSRange(location: 0, length: 0))
        view.string = "Díky"
        view.setSelectedRange(NSRange(location: 4, length: 0))
        view.write("Díky\n\n> citace")
        XCTAssertEqual(view.selectedRange(), NSRange(location: 4, length: 0))
        view.write("Ahoj\n> citace")
        XCTAssertEqual(view.selectedRange(), NSRange(location: 0, length: 0))
        let color = { (index: Int) in
            view.textStorage?.attribute(.foregroundColor, at: index, effectiveRange: nil) as? NSColor
        }
        XCTAssertEqual(color(0), MailComposeTextView.written)
        XCTAssertEqual(color(6), .secondaryLabelColor)
    }

    /// Glass gives the AppKit views on it a vibrant appearance.
    func testWhatIsWrittenHasItsFullStrengthOnGlass() throws {
        for name in [NSAppearance.Name.aqua, .vibrantLight, .darkAqua, .vibrantDark] {
            let appearance = try XCTUnwrap(NSAppearance(named: name))
            var strength: CGFloat = 0
            appearance.performAsCurrentDrawingAppearance {
                strength = MailComposeTextView.written.usingColorSpace(.sRGB)?.alphaComponent ?? 0
            }
            XCTAssertGreaterThan(strength, 0.8, name.rawValue)
        }
    }
}
