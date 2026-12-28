import AppKit
import CoreKit
import MacKit
@testable import MacNotes
import XCTest

/// An editor over the real shared note of `markdown`, in a window that is not shown, with the caret in it.
@MainActor
final class NoteEditorFixture {

    // MARK: - Properties
    let editor: NoteEditor
    private let window: NSWindow
    private(set) var written: [String] = []
    private var observing: Task<Void, Never>?

    var view: NoteTextView { editor.textView }

    // MARK: - Init
    convenience init(_ markdown: String) {
        self.init(model: ScriptedScreenModelFactory().makeNoteEditor(source: .text(markdown)))
    }

    init(model: any NoteEditorScreenModel) {
        editor = NoteEditor(model: model)
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 600),
            styleMask: .titled,
            backing: .buffered,
            defer: true
        )
        view.frame = NSRect(x: 0, y: 0, width: 600, height: 600)
        window.contentView?.addSubview(view)
        window.makeFirstResponder(view)
        observing = Task { [weak self, editor] in
            await editor.store.observe { effect in
                if case .textChanged(let markdown, _) = effect { self?.written.append(markdown) }
            }
        }
    }

    isolated deinit { observing?.cancel() }

    // MARK: - Acting
    /// Types as the keyboard does, a character at a time; `\n` is Return.
    func type(_ text: String) {
        for character in text {
            if character == "\n" {
                view.doCommand(by: #selector(NSResponder.insertNewline(_:)))
            } else {
                view.insertText(String(character), replacementRange: NSRange(location: NSNotFound, length: 0))
            }
        }
    }

    func press(_ command: Selector, times: Int = 1) {
        for _ in 0..<times { view.doCommand(by: command) }
    }

    /// Puts the caret `offset` units into the row at `index`.
    func place(_ index: Int, _ offset: Int) {
        editor.select(NSRange(location: editor.rows.starts[index] + offset, length: 0))
    }

    /// Selects from one place to another, each a row and an offset.
    func select(_ from: (Int, Int), _ end: (Int, Int)) {
        let start = editor.rows.starts[from.0] + from.1
        editor.select(NSRange(location: start, length: editor.rows.starts[end.0] + end.1 - start))
    }

    // MARK: - Reading
    /// Each row as its indent, the start of its type's name and its text.
    var lines: [String] {
        checkText()
        return editor.rows.rows.map { row in
            String(repeating: ">", count: row.block.indent) + "\(row.block.type): \(row.block.text)"
        }
    }

    var caret: [Int] {
        let range = view.selectedRange()
        let index = editor.rows.index(at: range.location)
        let place = [index, range.location - editor.rows.starts[index]]
        return range.length == 0 ? place : place + [range.length]
    }

    /// The text view shows exactly the blocks of the shared model.
    func checkText(file: StaticString = #filePath, line: UInt = #line) {
        var shape = NoteShape()
        shape.take(editor.state.blocks)
        let visible = shape.rows(folded: editor.folded).rows
        XCTAssertEqual(editor.rows.rows, visible, "The rows are not the model's", file: file, line: line)
        let text = visible.map { NoteText.stored($0.block.text) + "\n" }.joined()
        XCTAssertEqual(view.string, text, "The text is not the rows'", file: file, line: line)
        guard let storage = view.textStorage else { return }
        for (index, row) in visible.enumerated() {
            let runs = NoteText.runs(storage, in: editor.rows.textRange(index))
            XCTAssertEqual(runs, row.block.runs, "The formats of row \(index)", file: file, line: line)
        }
    }
}

// MARK: - Input methods
extension NSRange {

    /// "Where the selection is", as input methods say it.
    static let none = NSRange(location: NSNotFound, length: 0)
}
