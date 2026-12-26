import AppKit
import CoreKit
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

/// The texts of an item and of a table that are being typed when the app ends.
@MainActor
final class TypingBeforeTheEndTests: XCTestCase {

    // MARK: - Properties
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 300, height: 200), styleMask: [.titled], backing: .buffered, defer: false
    )

    // MARK: - Tests
    func testATypedTitleIsSaved() async throws {
        var edits: [ItemAction.Edit] = []
        try await type("New", in: ItemTitleField(title: "Old", isNarrow: false) { edits.append($0) })
        let ends = await MacPageWork.shared.finish()
        XCTAssertTrue(ends)
        XCTAssertEqual(edits.first, .rename("New"))
    }

    func testATypedCellIsSavedOnce() async throws {
        var saved: [String] = []
        let save: (String, String) -> Void = { text, _ in saved.append(text) }
        let editor = InlineTextEditor(label: "Name", text: "Old", save: save, end: { _ in })
        try await type("New", in: editor)
        let ends = await MacPageWork.shared.finish()
        XCTAssertTrue(ends)
        _ = await MacPageWork.shared.finish()
        window.contentView = nil
        XCTAssertEqual(saved, ["New"])
    }

    // MARK: - Helpers
    /// Shows `view` and types `text` over what its field holds.
    private func type(_ text: String, in view: some View) async throws {
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.contentView?.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(200))
        let field = try XCTUnwrap(field(in: window.contentView))
        // A cell takes the focus by itself, and giving it again would end its editing.
        if field.currentEditor() == nil { window.makeFirstResponder(field) }
        try await Task.sleep(for: .milliseconds(100))
        let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
        editor.selectAll(nil)
        editor.insertText(text, replacementRange: editor.selectedRange())
        try await Task.sleep(for: .milliseconds(100))
    }

    private func field(in view: NSView?) -> NSTextField? {
        guard let view else { return nil }
        if let field = view as? NSTextField, field.isEditable { return field }
        return view.subviews.lazy.compactMap { self.field(in: $0) }.first
    }
}
