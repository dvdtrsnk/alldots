import AppKit
import CoreKit

/// What the selected text has: what every part of it shares.
struct NoteSelectionFormat: Equatable {

    var marks: Set<NoteEditorMark> = []
    var color: NoteEditorColor?
    var highlight: NoteEditorColor?
    var link: String?
}

// MARK: - Formats
extension NoteEditor {

    /// The selected text of each block that has some, with offsets in the block. Selected blocks count with all their
    /// text; a subpage's title takes no format.
    var selectedStretches: [(block: NoteEditorBlock, range: Range<Int>)] {
        guard !rows.isEmpty else { return [] }
        if blockSelection != nil {
            return touchedBlockIds.compactMap { id in
                rows.rows.first { $0.block.id == id && $0.block.type != .page }.map { ($0.block, 0..<$0.length) }
            }
        }
        let selection = textView.selectedRange()
        guard selection.length > 0 else { return [] }
        return rows.indices(in: selection).compactMap { index in
            let text = rows.textRange(index)
            let start = max(selection.location, text.location) - text.location
            let end = min(selection.upperBound, text.upperBound) - text.location
            guard end > start, rows.rows[index].block.type != .page else { return nil }
            return (rows.rows[index].block, start..<end)
        }
    }

    var selectedFormat: NoteSelectionFormat {
        let runs = selectedStretches.flatMap { NoteText.slice($0.block.runs, $0.range) }
        guard let first = runs.first else { return NoteSelectionFormat() }
        return NoteSelectionFormat(
            marks: Set(NoteEditorMark.allCases.filter { mark in runs.allSatisfy { NoteFormat($0).has(mark) } }),
            color: runs.allSatisfy { $0.color == first.color } ? first.color : nil,
            highlight: runs.allSatisfy { $0.highlight == first.highlight } ? first.highlight : nil,
            link: runs.allSatisfy { $0.link == first.link } ? first.link : nil
        )
    }

    /// Sets the mark on all of the selection, or takes it off when all of it has it. Without a selection the shared
    /// model formats the word around the caret, or asks for the mark on the text typed next.
    func toggle(_ mark: NoteEditorMark) {
        let stretches = selectedStretches
        guard !stretches.isEmpty else {
            guard blockSelection == nil, !rows.isEmpty else { return }
            let caret = rows.caret(at: textView.selectedRange().location)
            send(.typing(.toggleMark(blockId: caret.blockId, start: caret.offset, end: caret.offset, mark: mark)))
            return
        }
        let isOn = selectedFormat.marks.contains(mark)
        send(stretches.compactMap { block, range in
            let has = NoteText.slice(block.runs, range).allSatisfy { NoteFormat($0).has(mark) }
            guard has == isOn else { return nil }
            return .typing(.toggleMark(blockId: block.id, start: range.lowerBound, end: range.upperBound, mark: mark))
        })
        formatBar.update()
    }

    /// The mark applies to the text typed next at the caret.
    func pend(_ mark: NoteEditorMark) {
        let format = typingFormat
        setTypingFormat(format.setting(mark, !format.has(mark)))
    }

    func setColor(_ color: NoteEditorColor?, of ids: [String]? = nil) {
        restyle(ids) { .setColor(blockId: $0.id, start: $1.lowerBound, end: $1.upperBound, color: color) }
    }

    func setHighlight(_ color: NoteEditorColor?, of ids: [String]? = nil) {
        if let color { NoteEditor.lastHighlight = color }
        restyle(ids) { .setHighlight(blockId: $0.id, start: $1.lowerBound, end: $1.upperBound, color: color) }
    }

    func clearFormat() {
        restyle(nil) { .clearFormat(blockId: $0.id, start: $1.lowerBound, end: $1.upperBound) }
    }

    func toggleLastHighlight() {
        setHighlight(selectedFormat.highlight == nil ? NoteEditor.lastHighlight : nil)
    }

    /// The colour ⇧⌘H highlights with: the one used last.
    private static var lastHighlight = NoteEditorColor.yellow

    /// Formats the selection, or the whole text of the blocks `ids`.
    private func restyle(_ ids: [String]?, _ edit: (NoteEditorBlock, Range<Int>) -> NoteEditorTyping) {
        let whole = ids.map { ids in
            state.blocks.filter { ids.contains($0.id) && $0.type != .page }.map { (block: $0, range: 0..<$0.length) }
        }
        send((whole ?? selectedStretches).filter { !$0.range.isEmpty }.map { .typing(edit($0.block, $0.range)) })
        formatBar.update()
    }
}
