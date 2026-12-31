import AppKit
import CoreKit
@testable import MacSemp
import UniformTypeIdentifiers
import XCTest

/// Files on their way into a message by paste, drop and the picker.
@MainActor
final class SempFileIntakeTests: XCTestCase {

    private var folder = URL.temporaryDirectory
    private var file = URL.temporaryDirectory

    override func setUp() async throws {
        folder = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        file = folder.appending(path: "notes.txt")
        try Data("hello".utf8).write(to: file)
    }

    override func tearDown() async throws {
        try FileManager.default.removeItem(at: folder)
    }

    // MARK: - Paste
    func testAPasteIsTakenForFilesOnlyWhenItIsNotText() throws {
        let cases: [(String, (NSPasteboard) -> Void, (holdsFiles: Bool, read: [String]))] = [
            ("text", { $0.setString("hello", forType: .string) }, (false, [])),
            ("a file", { [file] in _ = $0.writeObjects([file as NSURL]) }, (true, ["notes.txt"])),
            ("a folder", { [folder] in _ = $0.writeObjects([folder as NSURL]) }, (true, [])),
            ("a picture", { $0.setData(Data([1, 2]), forType: .png) }, (true, ["png"])),
            ("a picture with text", {
                $0.setString("hello", forType: .string)
                $0.setData(Data([1, 2]), forType: .png)
            }, (false, ["png"]))
        ]
        for (name, fill, expected) in cases {
            let pasteboard = NSPasteboard.withUniqueName()
            defer { pasteboard.releaseGlobally() }
            pasteboard.clearContents()
            fill(pasteboard)

            XCTAssertEqual(SempFileIntake.holdsFiles(pasteboard), expected.holdsFiles, name)
            // A pasted picture is named for the moment, so only its extension is told apart.
            let read = try SempFileIntake.read(pasteboard).map {
                $0.name.hasPrefix("photo-") ? ($0.name as NSString).pathExtension : $0.name
            }
            XCTAssertEqual(read, expected.read, name)
        }
    }

    // MARK: - Drop
    func testADropGivesItsFilesAndPicturesAndLeavesFoldersOut() async throws {
        let picture = NSItemProvider()
        picture.suggestedName = "chart"
        picture.registerDataRepresentation(for: .png, visibility: .all) { done in
            done(Data([1, 2]), nil)
            return nil
        }
        let providers = [
            NSItemProvider(object: file as NSURL), NSItemProvider(object: folder as NSURL), picture
        ]

        let files = try await SempDroppedFiles.read(providers).get()

        XCTAssertEqual(files, [
            SempPickedFile(name: "notes.txt", mimeType: "text/plain", data: Data("hello".utf8)),
            SempPickedFile(name: "chart.png", mimeType: "image/png", data: Data([1, 2]))
        ])
    }

    func testADropThatCannotBeReadFails() async {
        let picture = NSItemProvider()
        picture.registerDataRepresentation(for: .png, visibility: .all) { done in
            done(nil, CocoaError(.fileReadUnknown))
            return nil
        }

        let files = await SempDroppedFiles.read([picture])

        XCTAssertThrowsError(try files.get())
    }

    // MARK: - Picker
    func testAReadOfPickedFilesIsCancelledWithTheConversationThatAsked() async throws {
        var reads: PendingReads? = PendingReads()
        weak var held = reads
        var taken = 0
        SempAttachButton(take: { _ in taken += 1 }, reads: try XCTUnwrap(reads)).readFiles([file])

        reads = nil

        XCTAssertNil(held)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(taken, 0)
    }
}
