import AppKit
import CoreKit

// MARK: - Changes of the text
extension NoteEditor: NSTextStorageDelegate {

    /// Whether the text view may make a change itself: only text typed inside one block. Anything else is an edit of
    /// blocks, which is made through the shared model, and the view is refused.
    func shouldChange(_ ranges: [NSRange], to strings: [String]?) -> Bool {
        guard !isRendering else { return true }
        // The shared model drops the edit, and the view would keep showing what was typed.
        guard !state.readOnly else { return false }
        if state.working, let string = strings?.first, typedAhead != nil {
            typedAhead?.text += string
            return false
        }
        // A change of attributes only, which the system's own formatting commands ask for.
        guard let strings, !rows.isEmpty, !state.working else { return false }
        guard ranges.count == 1, let range = ranges.first, let string = strings.first else {
            replace(ranges, by: strings)
            return false
        }
        let index = rows.index(at: range.location)
        let isInside = range.upperBound <= rows.textRange(index).upperBound
        if isInside, rows.rows[index].block.type != .page, !NoteText.hasLines(string) {
            insertedText = string
            blockSelection = nil
            return true
        }
        replace([range], by: [string])
        return false
    }

    /// Replaces stretches of the text by blocks, as one edit.
    func replace(_ changes: [(range: NSRange, blocks: [NoteEditorBlock])]) {
        send(changes.sorted { $0.range.location > $1.range.location }.map { change in
            .typing(.replaceRange(
                start: rows.caret(at: change.range.location),
                end: rows.caret(at: change.range.upperBound),
                blocks: change.blocks
            ))
        })
    }

    /// Replaces stretches of the text by plain text, as one edit; several lines are read as plain text is pasted.
    func replace(_ ranges: [NSRange], by strings: [String]) {
        send(zip(ranges, strings).sorted { $0.0.location > $1.0.location }.map { range, string in
            let (start, end) = (rows.caret(at: range.location), rows.caret(at: range.upperBound))
            if NoteText.hasLines(string) {
                return .typing(.paste(blockId: start.blockId, offset: start.offset, text: string, end: end))
            }
            let text = string.replacingOccurrences(of: NoteText.softBreak, with: "\n")
            let blocks = text.isEmpty ? [] : [NoteFragment.block(.text, [NoteEditorRun(text)])]
            return .typing(.replaceRange(start: start, end: end, blocks: blocks))
        })
    }

    nonisolated func textStorage(
        _ textStorage: NSTextStorage,
        didProcessEditing editedMask: NSTextStorageEditActions,
        range editedRange: NSRange,
        changeInLength delta: Int
    ) {
        guard editedMask.contains(.editedCharacters) else { return }
        MainActor.assumeIsolated { typed(at: editedRange.location, changeInLength: delta) }
    }

    private func typed(at location: Int, changeInLength delta: Int) {
        guard !isRendering, !rows.isEmpty, let storage = textView.textStorage else { return }
        let index = rows.index(at: location)
        let range = NSRange(location: rows.starts[index], length: rows.rows[index].length + delta)
        setTypedRuns(NoteText.runs(storage, in: range), at: index)
        typedRows.insert(rows.rows[index].block.id)
    }

    /// The text view finished a change. A composition is sent when it ends.
    func textChanged() {
        guard !isRendering, !textView.hasMarkedText() else { return }
        guard !typedRows.isEmpty else { return showAgain() }
        let composed = composedBlock != nil
        let caret = textView.selectedRange().location
        let index = rows.index(at: caret)
        let offset = caret - rows.starts[index]
        let height = textView.rowRect(index).height
        if rows.rows[index].block.isCode || typingFormat.run.code, insertedText != "`" {
            sendTyped()
        } else if insertedText == " ", isBehindPrefix(offset, in: rows.rows[index].block) {
            sendTyped(appliesPrefix: true)
        } else {
            sendTyped(closesMarkAt: insertedText.count == 1 ? offset : nil)
        }
        // What came from elsewhere while the input method composed was not shown.
        if composed { showAgain() }
        relayIfReshaped(rows.index(at: textView.selectedRange().location))
        slashMenu.textChanged(inserted: insertedText)
        handle.rest()
        insertedText = ""
        if height != textView.rowRect(rows.index(at: textView.selectedRange().location)).height {
            contentChanged()
        } else {
            typingRedrawn(min(index, rows.count - 1))
        }
        revealCaret()
    }

    /// Typing can give a block another place on the page: a line of code moves onto its panel with its first letter.
    private func relayIfReshaped(_ index: Int) {
        guard let storage = textView.textStorage else { return }
        let paragraph = style.paragraph(rows.rows[index])
        let shown = storage.attribute(.paragraphStyle, at: rows.starts[index], effectiveRange: nil) as? NSParagraphStyle
        guard shown?.headIndent != paragraph.headIndent else { return }
        editText { $0.addAttribute(.paragraphStyle, value: paragraph, range: rows.fullRange(index)) }
        updateTypingAttributes()
        contentChanged()
    }

    /// Makes the line `block` code: its text goes, and what is typed next is code.
    func startCode(_ block: NoteEditorBlock) {
        send(.batch([.typing(.setRunsVerbatim(blockId: block.id, runs: []))]))
        setTypingFormat(NoteFormat.plain.setting(.code, true))
        typingRedrawn(rows.index(at: textView.selectedRange().location))
    }

    /// The marks around the text of a row, such as its placeholder, are drawn again.
    private func typingRedrawn(_ index: Int) {
        guard index < rows.count else { return }
        textView.setNeedsDisplay(textView.rowRect(index))
    }

    func compositionChanged() {
        textView.setNeedsDisplay(textView.rowRect(rows.index(at: textView.selectedRange().location)))
    }

    /// Whether the caret is right behind what can be a Markdown prefix: one word at the start of a text block and the
    /// space just typed, or the box of a to-do. Which prefixes there are is the shared model's to say.
    private func isBehindPrefix(_ offset: Int, in block: NoteEditorBlock) -> Bool {
        guard block.type == .text, (2...4).contains(offset) else { return false }
        let head = (block.text as NSString).substring(to: offset - 1)
        return head == "[ ]" || !head.contains(" ")
    }

    /// Sends the text typed since the last time. `closesMarkAt` is where the caret stands behind one character just
    /// typed: when that closes a Markdown mark, the text typed next is plain, and code when it made the line code.
    func sendTyped(appliesPrefix: Bool = false, closesMarkAt: Int? = nil) {
        guard !typedRows.isEmpty, !textView.hasMarkedText() else { return }
        let ids = typedRows
        typedRows = []
        let composed = composedBlock
        composedBlock = nil
        for row in rows.rows where ids.contains(row.block.id) {
            let (id, runs) = (row.block.id, row.block.runs)
            let shown = state.blocks.first { $0.id == id }
            if let composed, composed.id == id, let now = shown, now.runs != composed.runs {
                store.sendNow(.typing(Self.replay(from: composed, to: row.block, on: now)))
                continue
            }
            let request = state.caretRequest
            store.sendNow(.typing(
                appliesPrefix
                    ? .setRuns(blockId: id, runs: runs, from: shown?.runs)
                    : .setRunsVerbatim(blockId: id, runs: runs, from: shown?.runs, closesMarkAt: closesMarkAt)
            ))
            if closesMarkAt != nil, state.caretRequest != request {
                setTypingFormat(state.caretMark.map { NoteFormat.plain.setting($0, true) } ?? .plain)
            }
        }
    }

    /// What an input method made of `before` done to `now`, the same block changed elsewhere while it composed.
    private static func replay(
        from before: NoteEditorBlock, to after: NoteEditorBlock, on now: NoteEditorBlock
    ) -> NoteEditorTyping {
        let (head, tail) = NoteText.shared(before.text, after.text)
        let inserted = NoteText.slice(after.runs, head..<(after.length - tail))
        let start = NoteText.map(head, from: before.text, to: now.text)
        let end = NoteText.map(before.length - tail, from: before.text, to: now.text)
        return .replaceRange(
            start: NoteEditorCaret(blockId: now.id, offset: min(start, end)),
            end: NoteEditorCaret(blockId: now.id, offset: max(start, end)),
            blocks: [NoteFragment.block(.text, inserted)]
        )
    }

    /// Before an input method composes: a selection across blocks is deleted, so that it composes inside one block.
    /// `false` when nothing can be typed.
    func prepareInput() -> Bool {
        guard !state.readOnly, !state.working, !rows.isEmpty else { return false }
        let range = textView.selectedRange()
        if range.upperBound > rows.textRange(rows.index(at: range.location)).upperBound {
            replace([(range, [])])
        }
        let block = rows.rows[rows.index(at: textView.selectedRange().location)].block
        composedBlock = block
        return block.type != .page
    }
}

// MARK: - Typing attributes
extension NoteEditor {

    func isSpelled(_ range: NSRange) -> Bool {
        guard !rows.isEmpty, range.location < rows.length else { return false }
        let format = textView.textStorage?.attribute(.noteFormat, at: range.location, effectiveRange: nil)
        let isCode = (format as? NoteFormat)?.run.code == true
        return rows.rows[rows.index(at: range.location)].block.type != .page && !isCode
    }

    /// The format of the text before `location` in its block, or behind it at the start of the block. A link ends where
    /// its text ends.
    func format(at location: Int) -> NoteFormat {
        guard let storage = textView.textStorage, !rows.isEmpty else { return .plain }
        let text = rows.textRange(rows.index(at: location))
        guard text.length > 0 else { return .plain }
        let before = location > text.location
        let source = before ? location - 1 : location
        let format = storage.attribute(.noteFormat, at: source, effectiveRange: nil) as? NoteFormat ?? .plain
        guard format.run.link != nil else { return format }
        let next = location < text.upperBound
            ? storage.attribute(.noteFormat, at: location, effectiveRange: nil) as? NoteFormat
            : nil
        return before && next?.run.link == format.run.link ? format : format.linked(to: nil)
    }

    /// Text typed next looks like the text it follows.
    func updateTypingAttributes() {
        guard !rows.isEmpty else { return }
        let location = textView.selectedRange().location
        setTypingFormat(format(at: location))
    }

    func setTypingFormat(_ format: NoteFormat) {
        let index = rows.index(at: textView.selectedRange().location)
        textView.typingAttributes = style.attributes(rows.rows[index], format)
        updateCorrecting()
    }

    func updateCorrecting() {
        textView.corrects = !slashMenu.isOpen && !typingFormat.run.code
    }

    /// The format typed text gets now.
    var typingFormat: NoteFormat { textView.typingAttributes[.noteFormat] as? NoteFormat ?? .plain }
}
