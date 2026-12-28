import AppKit
import CoreKit

// MARK: - Keys of selected blocks
extension NoteEditor {

    /// A key while blocks are selected as blocks; nothing is typed then.
    func keyDown(_ event: NSEvent) -> Bool {
        guard blockSelection != nil else { return false }
        if state.readOnly, changes(event) { return true }
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        let isShift = flags.contains(.shift)
        switch event.keyCode {
        case Key.upward, Key.downward:
            if flags.contains(.command) {
                moveChosen(upward: event.keyCode == Key.upward)
            } else {
                moveBlockSelection(by: event.keyCode == Key.upward ? -1 : 1, extending: isShift)
            }
        case Key.left, Key.right:
            editSelectedBlock()
        case Key.delete, Key.forwardDelete: delete(chosenBlockIds)
        case Key.enter, Key.keypadEnter: editSelectedBlock()
        case Key.escape: leaveBlockSelection()
        case Key.tab: indent(by: isShift ? -1 : 1)
        case Key.space:
            let ids = touchedBlockIds
            let todos = rows.rows.map(\.block).filter { ids.contains($0.id) && $0.type == .todo }
            send(todos.map { .blocks(.toggleDone(blockId: $0.id)) })
        default:
            return !flags.contains(.command) && !flags.contains(.control)
        }
        return true
    }

    /// Whether the key, with blocks selected, deletes, indents, ticks or moves them.
    private func changes(_ event: NSEvent) -> Bool {
        switch event.keyCode {
        case Key.delete, Key.forwardDelete, Key.tab, Key.space: true
        case Key.upward, Key.downward: event.modifierFlags.contains(.command)
        default: false
        }
    }

    private func leaveBlockSelection() {
        guard let head = blockSelection.flatMap({ rows.index(of: $0.head) }) else { return blockSelection = nil }
        blockSelection = nil
        guard rows.rows[head].block.type != .page else {
            textView.window?.makeFirstResponder(nil)
            return
        }
        select(NSRange(location: rows.textRange(head).upperBound, length: 0))
    }

    enum Key {

        static let upward: UInt16 = 126
        static let downward: UInt16 = 125
        static let left: UInt16 = 123
        static let right: UInt16 = 124
        static let delete: UInt16 = 51
        static let forwardDelete: UInt16 = 117
        static let enter: UInt16 = 36
        static let keypadEnter: UInt16 = 76
        static let escape: UInt16 = 53
        static let tab: UInt16 = 48
        static let space: UInt16 = 49
        /// The keys 0 to 8 of the number row, whatever the keyboard layout types with them.
        static let digits: [UInt16] = [29, 18, 19, 20, 21, 23, 22, 26, 28]
    }
}

// MARK: - Shortcuts
extension NoteEditor {

    /// A key with Command held: formats, block types and moves.
    func shortcut(_ event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        guard flags.contains(.command) else { return false }
        // A key of an edit is the note's and does nothing, but ⌘↩ still folds and opens, and ⌥⌘T folds all.
        if state.readOnly {
            switch event.keyCode {
            case Key.enter, Key.keypadEnter:
                if flags == .command { commandEnter() }
                return true
            default:
                guard event.charactersIgnoringModifiers?.lowercased() == "t", flags == [.command, .option]
                else { return false }
                toggleAllFolds()
                return true
            }
        }
        if let digit = Key.digits.firstIndex(of: event.keyCode), flags == [.command, .option] {
            return setType(ofDigit: digit)
        }
        switch event.keyCode {
        case Key.enter, Key.keypadEnter:
            switch flags {
            case .command: commandEnter()
            case [.command, .option]: addBlock(above: false)
            case [.command, .option, .shift]: addBlock(above: true)
            default: return false
            }
            return true
        case Key.upward, Key.downward:
            guard flags == [.command, .control] else { return false }
            moveChosen(upward: event.keyCode == Key.upward)
            return true
        default: return letter(event.charactersIgnoringModifiers?.lowercased() ?? "", flags)
        }
    }

    private func letter(_ letter: String, _ flags: NSEvent.ModifierFlags) -> Bool {
        switch (letter, flags) {
        case ("b", .command): toggle(.bold)
        case ("i", .command): toggle(.italic)
        case ("u", .command): toggle(.underline)
        case ("e", .command): toggle(.code)
        case ("s", [.command, .shift]), ("x", [.command, .shift]): toggle(.strike)
        case ("h", [.command, .shift]): toggleLastHighlight()
        case ("k", .command):
            // Without a caret in the text ⌘K stays the search of the app.
            guard blockSelection == nil, linkEditor.canEdit else { return false }
            linkEditor.open()
        case ("d", .command): duplicate(chosenBlockIds)
        case ("t", [.command, .option]): toggleAllFolds()
        case ("\\", .command): clearFormat()
        default: return false
        }
        return true
    }

    /// ⌥⌘0 is text, 1 to 3 the headings, 4 a to-do, 5 a bullet, 6 a number, 7 a toggle and 8 a quote.
    private func setType(ofDigit digit: Int) -> Bool {
        let types: [NoteEditorBlockType] = [
            .text, .heading1, .heading2, .heading3, .todo, .bullet, .number, .toggle, .quote
        ]
        guard types.indices.contains(digit) else { return false }
        setType(types[digit], of: touchedBlockIds)
        return true
    }

    /// Ticks a to-do, folds a toggle and opens a subpage; any other line becomes a to-do.
    private func commandEnter() {
        guard !rows.isEmpty else { return }
        let row = rows.rows[rows.index(at: textView.selectedRange().location)]
        if row.folds { return toggleFold(row.block.id) }
        switch row.block.type {
        case .page: openPage(row.block, nil)
        case .text, .heading1, .heading2, .heading3, .bullet, .number, .todo, .quote, .toggle:
            guard !state.readOnly else { return }
            let ids = touchedBlockIds
            send(ids.map { .typing(.commandEnter(blockId: $0)) })
        }
    }
}

// MARK: - Commands of the text system
extension NoteEditor {

    /// What a key means in a note where it means more than in a text. `true` when the text view must do nothing.
    func command(_ selector: Selector) -> Bool {
        if editsTypedAhead(selector) || (slashMenu.isOpen && slashMenu.command(selector)) { return true }
        guard !rows.isEmpty else { return true }
        let range = textView.selectedRange()
        let index = rows.index(at: range.location)
        let text = rows.textRange(index)
        let isMove = selector == #selector(NSResponder.moveUp(_:)) || selector == #selector(NSResponder.moveDown(_:))
        column = isMove ? column ?? textView.caretRect(at: range.location).minX : nil
        if state.readOnly, Self.edits.contains(selector) || Self.deletesBackward.contains(selector)
            || Self.deletesForward.contains(selector) { return true }
        switch selector {
        case #selector(NSResponder.insertNewline(_:)):
            if NSApp.currentEvent?.modifierFlags.contains(.shift) == true { insertSoftBreak() } else { enter() }
        case #selector(NSResponder.insertLineBreak(_:)), #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)):
            insertSoftBreak()
        case #selector(NSResponder.insertTab(_:)): indent(by: 1)
        case #selector(NSResponder.insertBacktab(_:)): indent(by: -1)
        case #selector(NSResponder.cancelOperation(_:)), #selector(NSResponder.complete(_:)): selectBlocks()
        case _ where Self.deletesBackward.contains(selector) && range.length == 0 && range.location == text.location:
            backspaceAtStart(index)
        case _ where Self.deletesForward.contains(selector) && range.length == 0 && range.location == text.upperBound:
            // What a closed toggle hides comes next, so it opens first.
            let id = rows.rows[index].block.id
            if isFolded(id) { toggleFold(id) } else { send(.typing(.deleteAtEnd(blockId: id))) }
        case #selector(NSResponder.moveUp(_:)) where index == 0 && isOnFirstLine(range.location):
            return options.onLeaveUp()
        default: return false
        }
        return true
    }

    /// While a subpage is made the keys edit its title, of which nothing is shown yet.
    private func editsTypedAhead(_ selector: Selector) -> Bool {
        guard state.working, let typed = typedAhead else { return false }
        if selector == #selector(NSResponder.deleteBackward(_:)) {
            typedAhead?.text = String(typed.text.dropLast())
        } else if Self.deletesBackward.contains(selector) {
            typedAhead?.text = ""
        }
        return true
    }

    /// The text view moved the caret. A subpage takes no caret, so it is selected as a block instead, and the next
    /// arrow goes on past it.
    func commandDone(_ selector: Selector) {
        guard !rows.isEmpty, blockSelection == nil, textView.selectedRange().length == 0 else { return }
        let block = rows.rows[rows.index(at: textView.selectedRange().location)].block
        guard block.type == .page else { return }
        column = column ?? style.textIndent(block) + textView.gutter
        blockSelection = NoteBlockSelection(block.id)
    }

    private static let edits: Set<Selector> = [
        #selector(NSResponder.insertNewline(_:)), #selector(NSResponder.insertLineBreak(_:)),
        #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)), #selector(NSResponder.insertTab(_:)),
        #selector(NSResponder.insertBacktab(_:))
    ]

    private static let deletesBackward: Set<Selector> = [
        #selector(NSResponder.deleteBackward(_:)), #selector(NSResponder.deleteWordBackward(_:)),
        #selector(NSResponder.deleteToBeginningOfLine(_:)), #selector(NSResponder.deleteToBeginningOfParagraph(_:)),
        #selector(NSResponder.deleteBackwardByDecomposingPreviousCharacter(_:))
    ]

    private static let deletesForward: Set<Selector> = [
        #selector(NSResponder.deleteForward(_:)), #selector(NSResponder.deleteWordForward(_:)),
        #selector(NSResponder.deleteToEndOfLine(_:)), #selector(NSResponder.deleteToEndOfParagraph(_:))
    ]

    private func isOnFirstLine(_ location: Int) -> Bool {
        textView.caretRect(at: location).midY < textView.caretRect(at: 0).maxY
    }

    private func enter() {
        let range = textView.selectedRange()
        let caret = rows.caret(at: range.location)
        let enter = NoteEditorAction.typing(
            .enter(blockId: caret.blockId, offset: caret.offset, folded: isFolded(caret.blockId))
        )
        guard range.length > 0 else { return send(enter) }
        let end = rows.caret(at: range.upperBound)
        send([.typing(.replaceRange(start: caret, end: end)), enter])
    }

    private func insertSoftBreak() {
        textView.insertText(NoteText.softBreak, replacementRange: textView.selectedRange())
    }

    /// Backspace at the start of a block. What a subpage is above is not deleted by it, but selected first.
    private func backspaceAtStart(_ index: Int) {
        let block = rows.rows[index].block
        let isPlain = block.type == .text && block.indent == 0 && block.length > 0
        if isPlain, index > 0, rows.rows[index - 1].block.type == .page {
            blockSelection = NoteBlockSelection(rows.rows[index - 1].block.id)
        } else {
            send(.typing(.backspaceAtStart(blockId: block.id)))
        }
    }

    /// Selects the text of the block the caret is in, then the whole note.
    func selectMore() {
        guard !rows.isEmpty else { return }
        if blockSelection != nil {
            blockSelection = NoteBlockSelection(rows.rows[0].block.id, to: rows.rows[rows.count - 1].block.id)
            return
        }
        let selected = textView.selectedRange()
        let text = rows.textRange(rows.index(at: selected.location))
        let isWhole = selected.length >= text.length
        select(isWhole ? NSRange(location: 0, length: rows.length - 1) : text)
    }
}
