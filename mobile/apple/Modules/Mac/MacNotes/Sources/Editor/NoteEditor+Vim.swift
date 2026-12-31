import AppKit
import CoreKit
import MacKit

/// The Vim mode over a note: its lines are blocks, so whole lines are deleted, copied, pasted and opened as blocks and
/// keep their types.
@MainActor
final class NoteVimBuffer {

    // MARK: - Dependencies
    private weak var editor: NoteEditor?
    private let text: MacVimTextViewBuffer

    // MARK: - Init
    init(editor: NoteEditor) {
        self.editor = editor
        text = MacVimTextViewBuffer(editor.textView)
    }

}

// MARK: - Protocol conformance
extension NoteVimBuffer: MacVimBuffer {

    /// Without the line feed that ends the last block.
    var vimString: String {
        let string = text.vimString
        return string.hasSuffix("\n") ? String(string.dropLast()) : string
    }

    var vimSelection: NSRange {
        get { text.vimSelection }
        set { text.vimSelection = newValue }
    }

    var vimIsEditable: Bool { editor.map { !$0.state.readOnly } ?? false }

    func vimReplace(_ range: NSRange, with string: String) {
        text.vimReplace(range, with: string)
    }

    func vimVerticalMove(from index: Int, down: Bool, column: CGFloat?) -> (index: Int, column: CGFloat)? {
        text.vimVerticalMove(from: index, down: down, column: column)
    }

    func vimUndo() {
        editor?.undo()
    }

    func vimRedo() {
        editor?.redo()
    }

    func vimType(_ key: MacVimKey) {
        text.vimType(key)
    }

    func vimRegister(of range: NSRange, linewise: Bool) -> MacVimRegister {
        let plain = (vimString as NSString).substring(with: range)
        guard let editor, !editor.rows.isEmpty else { return MacVimRegister(text: plain, isLinewise: linewise) }
        let kept = NSPasteboard.general.copiedItems
        defer { NSPasteboard.general.restore(kept) }
        NSPasteboard.general.clearContents()
        if linewise {
            editor.copyBlocks(blockIds(in: range))
        } else {
            let selection = editor.textView.selectedRange()
            editor.textView.setSelectedRange(range)
            editor.copySelection()
            editor.textView.setSelectedRange(selection)
        }
        var written = NSPasteboard.general.string(forType: .string) ?? plain
        if linewise, !written.hasSuffix("\n") { written += "\n" }
        return MacVimRegister(text: written, isLinewise: linewise, forms: NSPasteboard.general.forms)
    }

    func vimDelete(_ range: NSRange, linewise: Bool) {
        guard linewise, let editor, !editor.rows.isEmpty else { return vimReplace(range, with: "") }
        editor.delete(blockIds(in: range))
    }

    func vimPasteLines(_ register: MacVimRegister, below: Bool, at index: Int) {
        guard let editor, !editor.rows.isEmpty else { return }
        let row = editor.rows.index(at: index)
        let target = editor.rows.rows[row].block
        let known = Set(editor.state.blocks.map(\.id))
        paste(register) {
            editor.blockSelection = NoteBlockSelection(target.id)
            editor.paste(from: .general)
            editor.blockSelection = nil
        }
        let added = editor.state.blocks.map(\.id).filter { !known.contains($0) }
        guard let first = added.first else { return }
        if !below, let place = editor.rows.index(of: target.id) {
            editor.move(added, before: place, indent: target.indent)
        }
        if let place = editor.rows.index(of: first) {
            editor.select(NSRange(location: editor.rows.starts[place], length: 0))
        }
        editor.revealCaret()
    }

    func vimPaste(_ register: MacVimRegister, over range: NSRange) {
        guard let editor, !editor.rows.isEmpty else { return }
        editor.select(range)
        paste(register) { editor.paste(from: .general) }
    }

    func vimOpenLine(below: Bool, at index: Int) {
        guard let editor, !editor.rows.isEmpty else { return }
        let row = editor.rows.index(at: index)
        let block = editor.rows.rows[row].block
        // Return at an end of a line of a list goes on with the list.
        let isList = [NoteEditorBlockType.bullet, .number, .todo].contains(block.type) && block.length > 0
        guard isList else {
            editor.insertBlock(besides: block.id, above: !below)
            editor.revealCaret()
            return
        }
        let range = editor.rows.textRange(row)
        editor.select(NSRange(location: below ? range.upperBound : range.location, length: 0))
        editor.textView.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        if !below { editor.select(NSRange(location: range.location, length: 0)) }
        editor.revealCaret()
    }

    func vimIndent(_ range: NSRange, by delta: Int) {
        guard let editor, !editor.rows.isEmpty else { return }
        // The last line has no line feed of its own, so there is none to leave out of the selection.
        let endsWithFeed = (vimString as NSString).substring(with: range).hasSuffix("\n")
        let length = endsWithFeed ? range.length - 1 : range.length
        editor.select(NSRange(location: range.location, length: length))
        editor.indent(by: delta)
        editor.select(NSRange(location: range.location, length: 0))
    }

    func vimActivate() -> Bool {
        guard let editor, !editor.rows.isEmpty else { return false }
        let caret = editor.textView.selectedRange().location
        let row = editor.rows.rows[editor.rows.index(at: caret)]
        if let storage = editor.textView.textStorage, caret < storage.length,
           let link = storage.attribute(.link, at: caret, effectiveRange: nil) {
            editor.textView.clicked(onLink: link, at: caret)
            return true
        }
        guard row.folds || row.block.type == .todo || row.block.type == .page else { return false }
        editor.commandEnter()
        return true
    }

    // MARK: - Private
    /// The blocks of the lines of `range`, with those a closed toggle among them hides.
    private func blockIds(in range: NSRange) -> [String] {
        guard let editor else { return [] }
        let ids = editor.rows.indices(in: range).map { editor.rows.rows[$0].block.id }
        return ids.flatMap { editor.isFolded($0) ? editor.outline.withChildren([$0]) : [$0] }
    }

    /// Puts `register` on the clipboard for `action` to paste, and the clipboard back.
    private func paste(_ register: MacVimRegister, _ action: () -> Void) {
        let pasteboard = NSPasteboard.general
        let kept = pasteboard.copiedItems
        defer { pasteboard.restore(kept) }
        pasteboard.clearContents()
        var text = register.text
        if register.isLinewise, text.hasSuffix("\n") { text.removeLast() }
        for (type, data) in register.forms where type != NSPasteboard.PasteboardType.string.rawValue {
            pasteboard.setData(data, forType: NSPasteboard.PasteboardType(type))
        }
        pasteboard.setString(text, forType: .string)
        action()
    }
}

private extension NSPasteboard {

    var forms: [String: Data] {
        var forms: [String: Data] = [:]
        for type in types ?? [] { forms[type.rawValue] = data(forType: type) }
        return forms
    }

    /// Every item with all its forms, such as each of several copied files.
    var copiedItems: [NSPasteboardItem] {
        (pasteboardItems ?? []).map { item in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) { copy.setData(data, forType: type) }
            }
            return copy
        }
    }

    func restore(_ items: [NSPasteboardItem]) {
        clearContents()
        writeObjects(items)
    }
}

// MARK: - Protocol conformance
extension NoteTextView: MacVimTextHost {

    func makeVimBuffer() -> any MacVimBuffer {
        editor.map(NoteVimBuffer.init) ?? MacVimTextViewBuffer(self)
    }

    var vimHasBlockSelection: Bool { editor?.blockSelection != nil }

    var vimEscapeBelongsToView: Bool {
        editor.map { $0.slashMenu.isOpen || $0.linkEditor.isOpen } ?? false
    }
}
