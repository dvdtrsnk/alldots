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
    func testFilesAreReadAndFoldersAreLeftOut() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "plán.txt")
        try Data("obsah".utf8).write(to: file)
        let web = URL(string: "https://x.cz")
        XCTAssertEqual(
            MailFileReader.files(at: [folder, file, folder.appending(path: "gone"), web].compactMap(\.self)),
            MailReadFiles(
                files: [MailComposeFile(filename: "plán.txt", mimeType: "text/plain", content: Data("obsah".utf8))],
                missesFile: true
            )
        )
    }

    func testAPastedFileThatCannotBeReadIsToldBesideTheOthers() throws {
        let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".txt")
        try Data("a".utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        let gone = file.appending(path: "gone")
        for (urls, count, misses) in [([file], 1, false), ([file, gone], 1, true), ([gone], 0, true)] {
            pasteboard.clearContents()
            pasteboard.writeObjects(urls.map { $0 as NSURL })
            let read = try XCTUnwrap(MailFileReader.files(in: pasteboard))
            XCTAssertEqual(read.files.count, count)
            XCTAssertEqual(read.missesFile, misses)
        }
    }

    func testAPictureOnThePasteboardIsAFileAndTextIsNot() throws {
        let pasteboard = NSPasteboard.withUniqueName()
        defer { pasteboard.releaseGlobally() }
        pasteboard.setString("text", forType: .string)
        XCTAssertFalse(MailFileReader.hasFiles(pasteboard))
        XCTAssertNil(MailFileReader.files(in: pasteboard))
        pasteboard.clearContents()
        pasteboard.setData(Data([1, 2]), forType: .png)
        let picture = try XCTUnwrap(MailFileReader.files(in: pasteboard)?.files.first)
        XCTAssertEqual(picture.mimeType, "image/png")
        XCTAssertTrue(picture.filename.hasSuffix(".png"))
        XCTAssertEqual(picture.content, Data([1, 2]))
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
        XCTAssertEqual(color(0), .labelColor)
        XCTAssertEqual(color(6), .secondaryLabelColor)
    }
}
