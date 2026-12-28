import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import XCTest

/// A note of a shared project the person can only read.
@MainActor
final class NoteReadOnlyTests: XCTestCase {

    // MARK: - Writing
    func testTypingPasteDropAndTheKeysChangeNeitherTheViewNorTheModel() {
        let model = ScriptedNoteEditorScreenModel(state: state(readOnly: true))
        let fixture = NoteEditorFixture(model: model)
        let view = fixture.view
        let text = view.string
        XCTAssertFalse(view.isEditable)
        XCTAssertTrue(view.isSelectable)
        fixture.type("x\n")
        for command in [
            #selector(NSResponder.deleteBackward(_:)), #selector(NSResponder.insertTab(_:)),
            #selector(NSResponder.insertLineBreak(_:))
        ] {
            fixture.press(command)
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("pasted", forType: .string)
        view.paste(nil)
        view.cut(nil)
        XCTAssertFalse(view.shouldChangeText(in: NSRange(location: 0, length: 0), replacementString: "dropped"))
        XCTAssertEqual(view.string, text)
        XCTAssertEqual(model.actions, [])
    }

    func testABoxIsNotTicked() throws {
        let model = ScriptedNoteEditorScreenModel(state: state(readOnly: true))
        let fixture = NoteEditorFixture(model: model)
        let box = try XCTUnwrap(fixture.view.accessibilityChildren()?.compactMap { $0 as? NSAccessibilityElement }.first)
        _ = box.accessibilityPerformPress()
        XCTAssertEqual(model.actions, [])
    }

    // MARK: - Reading
    func testSelectingAndCopyingWork() {
        let fixture = NoteEditorFixture(model: ScriptedNoteEditorScreenModel(state: state(readOnly: true)))
        fixture.select((0, 0), (0, 5))
        NSPasteboard.general.clearContents()
        fixture.view.copy(nil)
        XCTAssertEqual(NSPasteboard.general.string(forType: .string), "Hello")
    }

    func testTheSameViewIsEditableOnceTheRoleIsAnEditors() async throws {
        let model = ScriptedNoteEditorScreenModel(state: state(readOnly: true))
        let fixture = NoteEditorFixture(model: model)
        XCTAssertFalse(fixture.view.isEditable)
        model.publish(state(readOnly: false))
        for _ in 0..<300 where !fixture.view.isEditable { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(fixture.view.isEditable)
    }

    func testAPageThatLocksTheNoteKeepsItFromChangingWhateverTheRole() {
        let model = ScriptedNoteEditorScreenModel(state: state(readOnly: false))
        let editor = NoteEditor(model: model, readOnly: true)
        XCTAssertFalse(editor.textView.isEditable)
        XCTAssertTrue(editor.state.readOnly)
        XCTAssertTrue(editor.face.readOnly)
    }

    // MARK: - Helpers
    private func state(readOnly: Bool) -> NoteEditorState {
        NoteEditorState(
            phase: .content,
            blocks: [
                NoteEditorBlock(id: "a", type: .text, indent: 0, runs: [NoteEditorRun("Hello")]),
                NoteEditorBlock(id: "b", type: .todo, indent: 0, runs: [NoteEditorRun("do")])
            ],
            maxIndent: 5,
            readOnly: readOnly
        )
    }
}
