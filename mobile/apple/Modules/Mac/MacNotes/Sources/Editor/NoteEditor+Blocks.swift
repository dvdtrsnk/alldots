import AppKit
import CoreKit
import MacKit

// MARK: - Selected blocks
extension NoteEditor {

    /// The selected blocks with everything under them, in the order of the note: the selection of blocks, or the
    /// blocks the text selection touches.
    var chosenBlockIds: [String] {
        guard !rows.isEmpty else { return [] }
        let indices = blockSelection?.indices(in: rows) ?? rows.indices(in: textView.selectedRange())
        return outline.withChildren(indices.map { rows.rows[$0].block.id })
    }

    var hasSelection: Bool { blockSelection != nil || textView.selectedRange().length > 0 }

    func blockSelectionChanged() {
        if blockSelection != nil {
            slashMenu.close()
            if let head = blockSelection.flatMap({ rows.index(of: $0.head) }) {
                select(NSRange(location: rows.starts[head], length: 0))
            }
        }
        textView.insertionPointColor = blockSelection == nil ? .textInsertionPointColor : .clear
        textView.needsDisplay = true
        formatBar.update()
    }

    /// Selects the blocks the caret or the selection is in as blocks.
    func selectBlocks() {
        guard !rows.isEmpty else { return }
        let indices = rows.indices(in: textView.selectedRange())
        blockSelection = NoteBlockSelection(
            rows.rows[indices.lowerBound].block.id, to: rows.rows[indices.upperBound].block.id
        )
    }

    /// Moves the selection of blocks up or down, or its far end when `extending`.
    func moveBlockSelection(by step: Int, extending: Bool) {
        guard var selection = blockSelection, let head = rows.index(of: selection.head) else { return }
        let next = min(max(head + step, 0), rows.count - 1)
        if extending {
            selection.head = rows.rows[next].block.id
            blockSelection = selection
        } else if let column, rows.rows[head].block.type == .page {
            enterRow(head + step, column: column, fromAbove: step > 0)
        } else {
            blockSelection = NoteBlockSelection(rows.rows[next].block.id)
        }
        scrollToRow(next)
    }

    /// Puts the caret into the row at `index`, at the column it had, or selects the row when it is a subpage.
    func enterRow(_ index: Int, column: CGFloat, fromAbove: Bool) {
        guard rows.rows.indices.contains(index) else { return }
        guard rows.rows[index].block.type != .page else {
            blockSelection = NoteBlockSelection(rows.rows[index].block.id)
            return
        }
        blockSelection = nil
        let text = rows.textRange(index)
        let edge = textView.caretRect(at: fromAbove ? text.location : text.upperBound)
        let found = textView.location(at: NSPoint(x: column, y: edge.midY))
        select(NSRange(location: min(max(found, text.location), text.upperBound), length: 0))
        revealCaret()
    }

    /// Ends the selection of blocks with the caret at the end of the last one.
    func editSelectedBlock() {
        guard let head = blockSelection.flatMap({ rows.index(of: $0.head) }) else { return }
        let block = rows.rows[head].block
        if block.type == .page { return openPage(block) }
        blockSelection = nil
        select(NSRange(location: rows.textRange(head).upperBound, length: 0))
        revealCaret()
    }

    func scrollToRow(_ index: Int) {
        textView.scrollToVisible(textView.rowRect(index).insetBy(dx: 0, dy: -8))
    }
}

// MARK: - Edits of blocks
extension NoteEditor {

    func isFolded(_ blockId: String) -> Bool { folded.contains(blockId) }

    /// Opens or closes a toggle; a caret it hides goes to the end of its text.
    func toggleFold(_ blockId: String) {
        guard let index = rows.index(of: blockId) else { return }
        var next = folded
        if next.remove(blockId) == nil {
            next.insert(blockId)
            let caret = rows.index(at: textView.selectedRange().location)
            if caret > index, caret < rows.ends[index] {
                select(NSRange(location: rows.textRange(index).upperBound, length: 0))
            }
        }
        setFolded(next)
    }

    /// Closes every toggle, or opens them all when all are closed.
    func toggleAllFolds() {
        let toggles = Set(outline.rows(folded: []).filter(\.folds).map { state.blocks[$0.index].id })
        guard !toggles.isEmpty else { return }
        setFolded(toggles.isSubset(of: folded) ? [] : toggles)
    }

    /// Indents or outdents the chosen blocks with what is under them, as far as the shared outline lets them.
    func indent(by delta: Int) {
        indent(touchedBlockIds, by: delta)
    }

    func indent(_ blockIds: [String], by delta: Int) {
        let ids = outline.shiftable(blockIds, by: delta)
        guard !ids.isEmpty else { return }
        send(.blocks(.shiftIndent(blockIds: ids, delta: delta)))
    }

    /// The blocks the selection touches, without what is only under them.
    var touchedBlockIds: [String] {
        guard !rows.isEmpty else { return [] }
        let indices = blockSelection?.indices(in: rows) ?? rows.indices(in: textView.selectedRange())
        return indices.map { rows.rows[$0].block.id }
    }

    /// Gives `ids` the type; a page is made of the first one by the server.
    func setType(_ type: NoteEditorBlockType, toggle: Bool = false, of ids: [String]) {
        if type == .page {
            if options.offersSubpages, let id = ids.first { makeSubpage(id) }
        } else {
            send(.blocks(.setType(blockIds: ids, type: type, toggle: toggle)))
        }
    }

    /// Has the server make a subpage of a line. One made of an empty line opens with its title to be typed, and what is
    /// typed until then is its start.
    func makeSubpage(_ blockId: String) {
        guard !state.working else { return }
        let isEmpty = state.blocks.first { $0.id == blockId }?.length == 0
        let pageIds = Set(state.blocks.compactMap(\.pageId))
        send(.blocks(.makeSubpage(blockId: blockId)))
        let isMaking = isEmpty && store.currentState.working
        typedAhead = isMaking ? NoteTypedAhead(blockId: blockId, pageIds: pageIds) : nil
    }

    /// The making ended. What was typed for the title goes into the line when no subpage came of it; the title of a
    /// subpage takes it in `handle(_:)`, which can come after this state.
    func returnTypedAhead(in state: NoteEditorState) {
        guard let typed = typedAhead, !state.working else { return }
        let pages = state.blocks.filter { $0.type == .page }
        let isMade = pages.contains { block in
            block.id == typed.blockId || block.pageId.map { !typed.pageIds.contains($0) } == true
        }
        guard !isMade else { return }
        typedAhead = nil
        guard state.blocks.contains(where: { $0.id == typed.blockId }), !typed.text.isEmpty else { return }
        let start = NoteEditorCaret(blockId: typed.blockId, offset: 0)
        let line = NoteFragment.block(.text, [NoteEditorRun(typed.text)])
        // The state that tells it is only being taken now.
        DispatchQueue.main.async { [weak self] in
            self?.send(.typing(.replaceRange(start: start, end: start, blocks: [line])))
        }
    }

    func duplicate(_ ids: [String]) {
        let known = Set(state.blocks.map(\.id))
        send(.blocks(.duplicate(blockIds: ids)))
        // The copies of subpages come from the server later.
        guard let copy = state.blocks.first(where: { !known.contains($0.id) }) else { return }
        blockSelection = NoteBlockSelection(copy.id, to: state.blocks.last { !known.contains($0.id) }?.id)
    }

    /// Deletes `ids`; the caret goes to the end of the block above.
    func delete(_ ids: [String]) {
        guard let first = ids.first, let index = rows.index(of: first) else { return }
        let above = index > 0 ? rows.rows[index - 1].block : nil
        blockSelection = nil
        send(.blocks(.delete(blockIds: ids)))
        guard !rows.isEmpty else { return }
        let target = above.flatMap { rows.index(of: $0.id) }
        if let target, rows.rows[target].block.type != .page {
            select(NSRange(location: rows.textRange(target).upperBound, length: 0))
        } else if let next = rows.rows.first(where: { $0.block.type != .page }), target == nil {
            let start = rows.location(of: NoteEditorCaret(blockId: next.block.id, offset: 0)) ?? 0
            select(NSRange(location: start, length: 0))
        } else if let target {
            blockSelection = NoteBlockSelection(rows.rows[target].block.id)
        }
        revealCaret()
    }

    /// Moves `ids` before the row `target`, `indent` levels deep.
    func move(_ ids: [String], before target: Int, indent: Int) {
        let blocks = state.blocks
        guard let first = blocks.firstIndex(where: { $0.id == ids.first }) else { return }
        let index = target < rows.count
            ? blocks.firstIndex { $0.id == rows.rows[target].block.id } ?? blocks.count
            : blocks.count
        let delta = indent - blocks[first].indent
        let staysPut = (first...(first + ids.count)).contains(index)
            && Array(blocks[first..<min(first + ids.count, blocks.count)].map(\.id)) == ids
        guard !staysPut || delta != 0 else { return }
        send(.blocks(.move(blockIds: ids, targetIndex: index, indentDelta: delta)))
    }

    /// Moves the chosen blocks over the row above or below them.
    func moveChosen(upward: Bool) {
        let ids = chosenBlockIds
        let chosen = Set(ids)
        guard let first = rows.rows.firstIndex(where: { chosen.contains($0.block.id) }),
              let last = rows.rows.lastIndex(where: { chosen.contains($0.block.id) }) else { return }
        let target = upward ? first - 1 : last + 2
        guard target >= 0, target <= rows.count else { return }
        let levels = outline.dropLevels(before: target, moving: chosen, folded: folded)
        let level = rows.rows[first].block.indent
        move(ids, before: target, indent: min(max(level, levels.lowerBound), levels.upperBound))
        if blockSelection != nil, let index = rows.index(of: ids[0]) { scrollToRow(index) } else { revealCaret() }
    }

    /// An empty text block above the chosen blocks, or under them and what is under them, with the caret in it.
    func addBlock(above: Bool) {
        let ids = touchedBlockIds
        guard let id = above ? ids.first : ids.last else { return }
        insertBlock(besides: id, above: above)
        revealCaret()
    }

    /// An empty text block under the block `blockId` and what is under it, or above it, with the caret in it.
    func insertBlock(besides blockId: String, above: Bool) {
        blockSelection = nil
        let blocks = state.blocks
        guard let index = blocks.firstIndex(where: { $0.id == blockId }) else { return }
        let line = [NoteEditorBlock(id: "", type: .text)]
        if !above {
            insert(line, below: lastBlock(under: blocks[index]), indent: blocks[index].indent)
        } else if index > 0 {
            insert(line, below: blocks[index - 1], indent: blocks[index].indent)
        } else if blocks[index].type == .page {
            let start = NoteEditorCaret(blockId: blockId, offset: 0)
            send(.typing(.replaceRange(start: start, end: start, blocks: line)))
        } else {
            send(.typing(.enter(blockId: blockId, offset: 0)))
            select(NSRange(location: 0, length: 0))
        }
    }

    /// The last block under `block`, hidden or not; itself when nothing is under it.
    func lastBlock(under block: NoteEditorBlock) -> NoteEditorBlock {
        let last = outline.withChildren([block.id]).last
        return state.blocks.first { $0.id == last } ?? block
    }

    /// Puts `blocks`, `indent` levels deep, right under the one block `block`; the caret goes behind them.
    func insert(_ blocks: [NoteEditorBlock], below block: NoteEditorBlock, indent: Int) {
        let caret = NoteEditorCaret(blockId: block.id, offset: block.length)
        let placed = blocks.map { inserted in
            var inserted = inserted
            inserted.indent += indent - block.indent
            return inserted
        }
        // Behind a subpage the blocks stand on their own; behind a text the first one would join it.
        let joins = block.type == .page ? [] : [NoteEditorBlock(id: "", type: .text)]
        send(.typing(.replaceRange(start: caret, end: caret, blocks: joins + placed)))
    }

    /// Opens the subpage of `block`. The modifier keys that say where are read now: the note is written before the
    /// shared model answers, and the keys may be up by then.
    func openPage(_ block: NoteEditorBlock, _ disposition: MacDisposition? = .requested) {
        requestedDisposition = disposition
        send(.blocks(.openPage(blockId: block.id)))
    }
}
