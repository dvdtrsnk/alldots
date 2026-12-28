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
        let children = fixture.view.accessibilityChildren()
        let box = try XCTUnwrap(children?.compactMap { $0 as? NSAccessibilityElement }.first)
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

    // MARK: - Gone
    func testOnlyANoteOfASharedProjectThatIsNotFoundIsGone() {
        let shared = MacDestination.note(itemId: "n", spaceId: "s")
        let cases: [(FailureKind, MacDestination, Bool)] = [
            (.notFound, shared, true),
            (.unavailable, shared, false),
            (.notFound, .note(itemId: "n"), false)
        ]
        for (failure, destination, isGone) in cases {
            XCTAssertEqual(NoteBody.isGone(failure, on: destination), isGone, "\(failure) \(destination)")
        }
    }

    func testTheFormatBarGoesWithTheRoleAndComesBack() {
        let model = ScriptedNoteEditorScreenModel(state: state(readOnly: false))
        let editor = NoteEditor(model: model)
        let window = KeyWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 600), styleMask: .titled, backing: .buffered,
            defer: true
        )
        editor.textView.frame = NSRect(x: 0, y: 0, width: 600, height: 600)
        window.contentView?.addSubview(editor.textView)
        window.makeFirstResponder(editor.textView)
        editor.select(NSRange(location: editor.rows.starts[0], length: 5))
        editor.formatBar.update()
        XCTAssertTrue(editor.formatBar.isShown)
        model.publish(state(readOnly: true))
        editor.store.sendNow(.refresh)
        XCTAssertFalse(editor.formatBar.isShown)
        model.publish(state(readOnly: false))
        editor.store.sendNow(.refresh)
        XCTAssertTrue(editor.formatBar.isShown)
        editor.formatBar.hide()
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

/// A window that says it has the keyboard, as the format bar shows in no other.
private final class KeyWindow: NSWindow {

    override var isKeyWindow: Bool { true }
}
