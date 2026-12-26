import AppKit
import CoreKit
import DesignSystem
import MacKit
@testable import MacNotes
import SwiftUI
import XCTest

extension NoteEditorPageTests {

    // MARK: - Losing the keyboard
    func testANoteThatLosesTheKeyboardSendsWhatWasTypedAlsoAnUnfinishedComposition() {
        for composing in [false, true] {
            let model = model([NoteEditorBlock(id: "a", type: .text)])
            let note = NoteEditorFixture(model: model)
            note.place(0, 0)
            if composing {
                note.view.setMarkedText("ˇ", selectedRange: NSRange(location: 1, length: 0), replacementRange: .none)
            } else {
                note.type("x")
            }
            note.view.window?.makeFirstResponder(nil)
            XCTAssertFalse(note.view.hasMarkedText())
            let typed = model.actions.contains { if case .typing = $0 { true } else { false } }
            XCTAssertTrue(typed, "\(composing)")
            XCTAssertEqual(model.actions.last, .flush)
        }
    }

    func testANoteHoldsItsPageWhileItHasTheCaretAndUntilItsTextIsSaved() async throws {
        let models = ScriptedScreenModelFactory()
        let model = model([line])
        models.noteEditor = { _ in model }
        let hold = ScreenHold()
        let window = shown(MacNoteView(source: .page(itemId: "p", titleEditable: false), models: models), hold: hold)
        defer { window.close() }
        let text = try await view(NoteTextView.self, in: window)
        XCTAssertFalse(hold.isHeld)

        window.makeFirstResponder(text)
        try await eventually { hold.isHeld }
        var state = model.state
        state.saving = true
        model.publish(state)
        window.makeFirstResponder(nil)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(hold.isHeld)
        state.saving = false
        model.publish(state)
        try await eventually { !hold.isHeld }
    }

    func testARenamedTitleIsSentWhenItsFieldLosesTheKeyboard() async throws {
        let models = ScriptedScreenModelFactory()
        let model = model([line]) {
            $0.path = [NoteEditorPathStep(itemId: "p", title: "Plan", databaseKey: "pages")]
        }
        models.noteEditor = { _ in model }
        let hold = ScreenHold()
        let window = shown(MacNotePage(itemId: "p", focusTitle: false, models: models), hold: hold)
        defer { window.close() }
        let title = try await view(NSTextField.self, in: window) { $0.isEditable }

        window.makeFirstResponder(title)
        try await eventually { hold.isHeld }
        let editor = try XCTUnwrap(title.currentEditor() as? NSTextView)
        editor.selectAll(nil)
        editor.insertText("Trip", replacementRange: NSRange(location: NSNotFound, length: 0))
        try await Task.sleep(for: .milliseconds(100))
        window.makeFirstResponder(nil)
        try await eventually { model.actions.contains(.setTitle("Trip")) }
    }

    private func shown(_ content: some View, hold: ScreenHold) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 700, height: 600), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: content.environment(\.screenHold, hold))
        window.orderFrontRegardless()
        return window
    }

    private func view<Found: NSView>(
        _ type: Found.Type, in window: NSWindow, where matches: (Found) -> Bool = { _ in true }
    ) async throws -> Found {
        var found: Found?
        for _ in 0..<300 where found == nil {
            var waiting = window.contentView.map { [$0] } ?? []
            while let next = waiting.popLast(), found == nil {
                if let candidate = next as? Found, matches(candidate) { found = candidate }
                waiting += next.subviews
            }
            if found == nil { try await Task.sleep(for: .milliseconds(10)) }
        }
        return try XCTUnwrap(found)
    }

    private func eventually(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}
