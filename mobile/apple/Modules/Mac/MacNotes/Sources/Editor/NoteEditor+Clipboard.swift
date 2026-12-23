import AppKit
import CoreKit

// MARK: - Type
extension NSPasteboard.PasteboardType {

    /// Blocks of a note, for another note.
    static let noteBlocks = NSPasteboard.PasteboardType("cz.alldots.note-blocks")
}

// MARK: - Copying
extension NoteEditor {

    /// The selected blocks or the selected part of the text, as blocks.
    private var selectedFragment: [NoteEditorBlock] {
        if blockSelection != nil {
            let ids = Set(chosenBlockIds)
            return NoteFragment.leveled(state.blocks.filter { ids.contains($0.id) })
        }
        guard let carets = selectedCarets else { return [] }
        return NoteFragment.cut(state.blocks, from: carets.start, to: carets.end)
    }

    func copySelection() {
        guard hasSelection else { return }
        write(selectedFragment)
    }

    func cutSelection() {
        guard hasSelection else { return }
        write(selectedFragment)
        if blockSelection != nil {
            delete(chosenBlockIds)
        } else {
            textView.insertText("", replacementRange: textView.selectedRange())
        }
    }

    func copyBlocks(_ ids: [String]) {
        write(NoteFragment.leveled(state.blocks.filter { ids.contains($0.id) }))
    }

    /// The forms a note puts on a pasteboard, the one with the most first.
    static let writtenTypes: [NSPasteboard.PasteboardType] = [.noteBlocks, .html, .string]

    /// Writes one form of what is selected, for a drag or a service.
    func writeSelection(to pasteboard: NSPasteboard, as type: NSPasteboard.PasteboardType) -> Bool {
        hasSelection && write(selectedFragment, to: pasteboard, as: type)
    }

    private func write(_ blocks: [NoteEditorBlock]) {
        NSPasteboard.general.declareTypes(Self.writtenTypes, owner: nil)
        for type in Self.writtenTypes { _ = write(blocks, to: .general, as: type) }
    }

    private func write(
        _ blocks: [NoteEditorBlock], to pasteboard: NSPasteboard, as type: NSPasteboard.PasteboardType
    ) -> Bool {
        switch type {
        case .noteBlocks:
            let clip = try? JSONEncoder().encode(NoteClip(noteId: options.noteId, blocks: blocks))
            return clip.map { pasteboard.setData($0, forType: type) } ?? false
        case .html: return pasteboard.setString(NoteFragment.html(blocks), forType: type)
        case .string: return pasteboard.setString(NoteFragment.text(blocks), forType: type)
        default: return false
        }
    }
}

// MARK: - Pasting
extension NoteEditor {

    /// Pastes blocks of a note, formatted text or plain text in place of the selection; `isPlain` leaves formats out.
    /// A web address pasted over selected text links it.
    func paste(from pasteboard: NSPasteboard, isPlain: Bool = false) {
        guard !rows.isEmpty else { return }
        let text = pasteboard.string(forType: .string)
        let selection = textView.selectedRange()
        if let address = text?.trimmingCharacters(in: .whitespacesAndNewlines), NoteLink.isAddress(address), !isPlain,
           blockSelection == nil {
            paste(address, over: selection)
            return
        }
        if let indices = blockSelection?.indices(in: rows) {
            let blocks = isPlain ? plain(text, into: nil) : fragment(on: pasteboard, into: nil)
            if !blocks.isEmpty { pasteBlocks(blocks, after: indices.upperBound) }
            return
        }
        if isPlain, let text, !text.isEmpty { return replace([selection], by: [text]) }
        let blocks = fragment(on: pasteboard, into: rows.rows[rows.index(at: selection.location)].block)
        if !blocks.isEmpty { replace([(selection, blocks)]) }
    }

    private func plain(_ text: String?, into target: NoteEditorBlock?) -> [NoteEditorBlock] {
        text.map { NotePastedText.blocks($0, into: target, keepsFormats: false) } ?? []
    }

    /// What is on `pasteboard` as blocks to put into `target`, or to stand on their own without one: with its formats,
    /// but into code as plain lines.
    private func fragment(on pasteboard: NSPasteboard, into target: NoteEditorBlock?) -> [NoteEditorBlock] {
        let text = pasteboard.string(forType: .string)
        if target?.isCodePanel == true { return plain(text, into: target) }
        if let data = pasteboard.data(forType: .noteBlocks),
           let clip = try? JSONDecoder().decode(NoteClip.self, from: data) {
            return clip.blocks(for: options.noteId, maxIndent: state.maxIndent)
        }
        if let html = pasteboard.string(forType: .html) {
            let blocks = NoteHTMLReader.read(html)
            if !blocks.isEmpty { return blocks }
        }
        return text.map { NotePastedText.blocks($0, into: target, keepsFormats: true) } ?? []
    }

    /// Selected text gets the link; without a selection the address is inserted as a link of its own.
    private func paste(_ address: String, over selection: NSRange) {
        let stretches = selectedStretches
        if stretches.isEmpty {
            replace([(selection, [NoteFragment.block(.text, [NoteEditorRun(address, link: address)])])])
        } else {
            send(stretches.map { block, range in
                .typing(.setLink(
                    blockId: block.id, start: range.lowerBound, end: range.upperBound, address: address
                ))
            })
            select(NSRange(location: selection.upperBound, length: 0))
        }
    }

    /// Pastes `blocks` as blocks of their own under the row at `index` and what is under it, hidden or not.
    private func pasteBlocks(_ blocks: [NoteEditorBlock], after index: Int) {
        let block = rows.rows[index].block
        blockSelection = nil
        insert(blocks, below: lastBlock(under: block), indent: block.indent)
    }

    /// Moves the selected text to `place`, which is outside of it, as one edit: it is taken out first, so a subpage
    /// in it is moved and not copied. A place in the block the text ends in is in the block it starts in afterwards.
    func moveSelection(to place: NoteEditorCaret) {
        guard let text = selectedCarets else { return }
        let blocks = NoteFragment.cut(state.blocks, from: text.start, to: text.end)
        var target = place
        if place.blockId == text.end.blockId, place.offset >= text.end.offset {
            let first = state.blocks.first { $0.id == text.start.blockId }
            let joins = first?.type != .page && text.start.blockId != text.end.blockId
            target.offset -= text.end.offset - (joins || text.start.blockId == text.end.blockId ? text.start.offset : 0)
            if joins { target.blockId = text.start.blockId }
        }
        send([
            .typing(.replaceRange(start: text.start, end: text.end)),
            .typing(.replaceRange(start: target, end: target, blocks: blocks))
        ])
    }

    /// Text dropped on the note is pasted where it is dropped; text dragged inside the note moves there, unless Option
    /// is held. A text view offers its text to be copied or used in any way and never names a move; Option leaves only
    /// the copy.
    func drop(_ sender: any NSDraggingInfo) -> Bool {
        let location = textView.location(at: textView.convert(sender.draggingLocation, from: nil))
        let source = textView.selectedRange()
        let isMove = (sender.draggingSource as? NSTextView) === textView
            && !sender.draggingSourceOperationMask.isDisjoint(with: [.move, .generic])
        if isMove {
            guard location < source.location || location > source.upperBound else { return false }
            moveSelection(to: rows.caret(at: location))
            return true
        }
        guard !rows.isEmpty else { return false }
        let target = rows.rows[rows.index(at: location)].block
        let blocks = fragment(on: sender.draggingPasteboard, into: target)
        guard !blocks.isEmpty else { return false }
        textView.window?.makeFirstResponder(textView)
        replace([(NSRange(location: location, length: 0), blocks)])
        return true
    }
}
