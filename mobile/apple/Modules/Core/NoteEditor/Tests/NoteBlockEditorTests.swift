#if canImport(UIKit)
import CoreKit
import SwiftUI
import XCTest

@testable import NoteEditor

/// The editor of one block over a shared layer the test plays: what each send says it was typed in, and what is shown
/// when the block changes elsewhere meanwhile.
@MainActor
final class NoteBlockEditorTests: XCTestCase {

    private var window: NoteEditorWindow?
    private var note = SharedNote()

    override func tearDown() async throws {
        window?.close()
        window = nil
    }

    func testEachSendNamesTheRunsItWasTypedIn() async throws {
        let editor = try await edit("ab")
        editor.insertText("c")
        try await sends(1)
        editor.insertText("d")
        try await sends(2)
        note.give("abc")
        note.give("abcd")
        try await eventually("the text stays as typed") { window?.editedText == "abcd" }
        // Changed elsewhere while nothing is typed: shown at once, and the next typing is typed in it.
        note.give("Zabcd")
        try await eventually("the change made elsewhere is shown") { window?.editedText == "Zabcd" }
        editor.insertText("e")
        try await sends(3)

        XCTAssertEqual(note.sent, [
            Sent(runs: "abc", from: "ab"), Sent(runs: "abcd", from: "abc"), Sent(runs: "Zabcde", from: "Zabcd")
        ])
    }

    func testAChangeMadeElsewhereWhileTypedTextWaitsIsLeftForTheMergeOfThatText() async throws {
        let editor = try await edit("ab")
        editor.insertText("c")
        note.give("Zab")
        try await sends(1)
        XCTAssertEqual(note.sent, [Sent(runs: "abc", from: "ab")], "The typing says it does not know the change")
        XCTAssertEqual(window?.editedText, "abc", "The change does not undo the text being typed")

        note.give("Zabc")
        try await eventually("the merged text is shown") { window?.editedText == "Zabc" }
        editor.insertText("d")
        try await sends(2)
        XCTAssertEqual(note.sent.last, Sent(runs: "Zabcd", from: "Zabc"))
    }

    func testTypingTakenBackShowsTheChangeThatCameMeanwhile() async throws {
        let editor = try await edit("ab")
        editor.insertText("c")
        // Long enough for the editor to read the key, too short for it to be sent.
        try await Task.sleep(for: .milliseconds(20))
        note.give("Zab")
        editor.deleteBackward()

        try await eventually("the change made elsewhere is shown") { window?.editedText == "Zab" }
        XCTAssertTrue(note.sent.allSatisfy { $0 == Sent(runs: "ab", from: "ab") }, "The change is not undone")
        let before = note.sent.count
        editor.insertText("c")
        try await sends(before + 1)
        XCTAssertEqual(note.sent.last, Sent(runs: "Zabc", from: "Zab"))
    }

    // MARK: - Helpers
    private func edit(_ text: String) async throws -> UITextView {
        note = SharedNote()
        note.give(text)
        let window = try NoteEditorWindow(EditedBlock(note: note, offset: text.utf16.count))
        self.window = window
        try await eventually("the block has the keyboard") { window.editor != nil }
        return try XCTUnwrap(window.editor)
    }

    private func sends(_ count: Int) async throws {
        try await eventually("send number \(count)") { note.sent.count >= count }
    }
}

private struct Sent: Equatable {

    let runs: String
    let from: String?
}

@MainActor
@Observable
private final class SharedNote {

    private(set) var block = NoteEditorBlock(id: "a", type: .text)
    private(set) var sent: [Sent] = []

    /// The shared layer shows the block with `text`.
    func give(_ text: String) {
        block = NoteEditorBlock(id: "a", type: .text, runs: [NoteEditorRun(text)])
    }

    func typed(_ typing: NoteEditorTyping) {
        guard case .setRuns(_, let runs, let from) = typing else { return XCTFail("Not typed text: \(typing)") }
        sent.append(Sent(runs: runs.map(\.text).joined(), from: from?.map(\.text).joined()))
    }
}

private struct EditedBlock: View {

    let note: SharedNote
    let offset: Int

    var body: some View {
        NoteBlockEditor(
            block: note.block,
            placeholder: nil,
            caretTarget: NoteCaretTarget(blockId: "a", offset: offset, request: 1),
            pendingMark: nil,
            onTyping: { note.typed($0) },
            onKey: { _ in },
            onSelection: { _ in },
            onBlur: {}
        )
    }
}
#endif
