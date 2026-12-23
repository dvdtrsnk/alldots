import CoreKit
import SwiftUI

/// The block being edited, in the system rich text editor, so its formatting stays visible while typing. Its text
/// carries `NoteText.sentinel` in front, whose deletion is Backspace at the start. Each change is read as the editing
/// action it is (`NoteTextChange`) and sent, typed text once typing pauses (`NoteTypingBatch`); the text is laid out
/// again from the block whenever the shared layer changed it differently.
struct NoteBlockEditor: View {

    // MARK: - Dependencies
    let block: NoteEditorBlock
    let placeholder: LocalizedStringKey?
    let caretTarget: NoteCaretTarget?
    let pendingMark: NoteEditorMark?
    let onTyping: (NoteEditorTyping) -> Void
    let onKey: (NoteEditorKey) -> Void
    let onSelection: (NoteSelection) -> Void
    let onBlur: () -> Void

    // MARK: - State
    @State private var text = AttributedString(NoteText.sentinel)
    /// The text as `read` last took it, so that an edit is read once whichever of its two paths comes first.
    @State private var lastRead = AttributedString(NoteText.sentinel)
    /// The read of the last edit, waiting for the view update to end; see `edited`.
    @State private var pendingRead: Task<Void, Never>?
    @State private var selection = AttributedTextSelection()
    /// The runs the text was last laid out from or last sent as.
    @State private var shown: [NoteEditorRun] = []
    /// The runs sent as typing that the shared layer has not shown back yet. Its state follows the typing with a delay;
    /// showing one of these again would undo what was typed since.
    @State private var sent: [[NoteEditorRun]] = []
    /// The runs the shared layer gave last, shown or not.
    @State private var given: [NoteEditorRun] = []
    /// The runs the typing that waits was typed in: those the shared layer last gave or was last sent.
    @State private var typedIn: [NoteEditorRun] = []
    /// Set while the line break Shift-Return put in waits to be read as typing.
    @State private var softBreak = false
    @State private var batch = NoteTypingBatch()
    @FocusState private var isFocused: Bool
    @State private var handoff = NoteFocusHandoff()
    @Environment(\.noteKeyboardHold)
    private var keyboardHold

    // MARK: - Body
    var body: some View {
        TextEditor(text: edited, selection: $selection)
            .font(NoteBlockStyle.font(block.type))
            .foregroundStyle(NoteBlockStyle.color(block))
            .scrollDisabled(true)
            .scrollContentBackground(.hidden)
            .textInputFormattingControlVisibility(.hidden, for: .all)
            .fixedSize(horizontal: false, vertical: true)
            .focused($isFocused)
            .overlay(alignment: .topLeading) { placeholderText }
            .onChange(of: text) { old, new in if new != lastRead { read(old: old, new: new) } }
            .onChange(of: selection) { keepAfterSentinel() }
            .onChange(of: isFocused) { _, focused in if !focused { blurred() } }
            .onChange(of: block.runs) { _, runs in follow(runs) }
            .onChange(of: caretTarget) { _, target in place(target) }
            .onChange(of: pendingMark) { _, mark in if let mark { applyPending(mark) } }
            .modifier(
                NoteEditorKeys(actions: NoteKeyActions(
                    blockId: block.id,
                    length: shown.map(\.text).joined().utf16.count,
                    cursor: cursor,
                    onTyping: type,
                    onKey: key,
                    onEnter: enter,
                    onSoftBreak: breakLine
                ))
            )
            .onAppear {
                given = block.runs
                typedIn = block.runs
                layOut(block.runs, keepingCursor: false)
                place(caretTarget, focusing: false)
                handoff.appeared { takeFocus() }
            }
            .onDisappear {
                // The editor goes away: an edit still waiting is read now, while its block is still shown.
                pendingRead?.cancel()
                pendingRead = nil
                handoff.cancel()
                readUnread()
                batch.flush()
            }
    }
}

// MARK: - Subviews
private extension NoteBlockEditor {

    @ViewBuilder var placeholderText: some View {
        if block.runs.isEmpty, shown.isEmpty, let placeholder {
            Text(placeholder, bundle: .module)
                .font(NoteBlockStyle.font(block.type))
                .foregroundStyle(.tertiary)
                .padding(.horizontal, NoteEditorMetrics.editorInset.width)
                .padding(.vertical, NoteEditorMetrics.editorInset.height)
                .allowsHitTesting(false)
        }
    }
}

// MARK: - Private
private extension NoteBlockEditor {

    /// The cursor or selection as offsets into the block's text, the sentinel left out.
    var cursor: (start: Int, end: Int) {
        switch selection.indices(in: text) {
        case .insertionPoint(let index):
            let offset = max(NoteText.offset(of: index, in: text) - 1, 0)
            return (offset, offset)
        case .ranges(let ranges):
            guard let first = ranges.ranges.first, let last = ranges.ranges.last else { return (0, 0) }
            return (
                max(NoteText.offset(of: first.lowerBound, in: text) - 1, 0),
                max(NoteText.offset(of: last.upperBound, in: text) - 1, 0)
            )
        }
    }

    /// The text the editor edits. SwiftUI at times leaves out the `onChange(of: text)` of an edit made while the view
    /// updates (a write of the note finishing as a key is pressed), and the edit would never be sent: an edit the
    /// change handler has not read once the update is over is read here. Only the latest edit waits: each read takes
    /// the whole text, so an earlier one is cancelled.
    var edited: Binding<AttributedString> {
        Binding(
            get: { text },
            set: { new in
                text = new
                pendingRead?.cancel()
                pendingRead = Task { @MainActor in
                    guard !Task.isCancelled else { return }
                    readUnread()
                }
            }
        )
    }

    /// Reads the text unless `read` already took it as it is.
    func readUnread() {
        if text != lastRead { read(old: lastRead, new: text) }
    }

    func read(old: AttributedString, new: AttributedString) {
        lastRead = new
        guard let runs = NoteText.editedRuns(new) else {
            // Only the sentinel gone is Backspace at the start; a selection deleted with it is typing.
            if old.characters.count - new.characters.count == 1 {
                type(.backspaceAtStart(blockId: block.id))
                layOut(shown, keepingCursor: false)
            } else {
                shown = NoteText.runs(new)
                send(shown)
                layOut(shown, keepingCursor: false)
            }
            return
        }
        guard runs != shown else { return report() }
        let before = shown.map(\.text).joined()
        let change = NoteTextChange.between(before, runs.map(\.text).joined(), softBreak: softBreak)
        softBreak = false
        switch change {
        case .typed:
            shown = runs
            batch.add(runs) { send($0) }
        case .enter(let offset):
            layOut(shown, keepingCursor: false)
            type(.enter(blockId: block.id, offset: offset))
        case .linked(let start, let end, let address):
            layOut(shown, keepingCursor: false)
            type(.setLink(blockId: block.id, start: start, end: end, address: address))
        case .inserted(let offset, let removed, let inserted):
            insert(inserted, at: offset, removing: removed)
        }
        report()
    }

    /// Pasted lines: the removed stretch goes as typing, the lines as plain text pasted.
    func insert(_ inserted: String, at offset: Int, removing removed: Int) {
        var kept = NoteText.attributed(shown)
        let start = NoteText.index(at: offset, in: kept)
        kept.removeSubrange(start..<NoteText.index(at: offset + removed, in: kept))
        if removed > 0 {
            shown = NoteText.runs(kept)
            send(shown)
        }
        layOut(shown, keepingCursor: false)
        type(.paste(blockId: block.id, offset: offset, text: inserted))
    }

    func send(_ runs: [NoteEditorRun]) {
        batch.flush()
        sent.append(runs)
        let from = typedIn
        typedIn = runs
        onTyping(.setRuns(blockId: block.id, runs: runs, from: from))
        // Typing taken back before it was sent changes nothing, so what came meanwhile would not come again.
        if from == runs, given != runs { follow(given) }
    }

    /// Sends an editing action after the typed text that waits, so the shared layer applies it to that text.
    func type(_ typing: NoteEditorTyping) {
        batch.flush()
        onTyping(typing)
    }

    func key(_ key: NoteEditorKey) {
        batch.flush()
        onKey(key)
    }

    /// Shows the block's runs from the shared layer, unless they are only what was typed earlier coming back.
    func follow(_ runs: [NoteEditorRun]) {
        given = runs
        if let echoed = sent.firstIndex(of: runs) {
            sent.removeFirst(echoed + 1)
            return
        }
        // While keys keep coming the text stays as it is typed; what is sent once they pause is merged with these
        // runs, and that comes back.
        if batch.isWaiting { return }
        sent = []
        typedIn = runs
        layOut(runs, keepingCursor: true)
    }

    /// Lays the text out from `runs` unless it already shows them; the cursor stays behind the text it stood behind
    /// when `keepingCursor`.
    func layOut(_ runs: [NoteEditorRun], keepingCursor: Bool) {
        shown = runs
        if keepingCursor, NoteText.editedRuns(text) == runs { return }
        let old = (NoteText.editedRuns(text) ?? []).map(\.text).joined()
        let offset = NoteText.offset(cursor.start, of: old, in: runs.map(\.text).joined())
        text = NoteText.editable(runs)
        if keepingCursor { moveCursor(to: offset) }
    }

    /// The focus left the editor: for good, or only because the editor of the block before it was still letting go
    /// while this one took it.
    func blurred() {
        if !handoff.lost(focus: { takeFocus() }) { onBlur() }
    }

    func place(_ target: NoteCaretTarget?, focusing: Bool = true) {
        guard let target, target.blockId == block.id else { return }
        if NoteText.editedRuns(text) != block.runs {
            typedIn = block.runs
            layOut(block.runs, keepingCursor: false)
        }
        moveCursor(to: target.offset)
        if focusing { takeFocus() }
    }

    /// Takes the focus, from the hidden field when that holds the keyboard, with the keys that field took meanwhile.
    func takeFocus() {
        keyboardHold?.letGo { insertCaught($0) }
        isFocused = true
    }

    /// Puts in at the cursor what was typed while no editor had the focus. Return moves editing on to the next block,
    /// whose editor gets the rest.
    func insertCaught(_ typed: String) {
        let lines = typed.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
        if let line = lines.first, !line.isEmpty {
            text.replaceSelection(&selection, withCharacters: String(line))
            readUnread()
        }
        guard lines.count > 1 else { return }
        keyboardHold?.keep(String(lines[1]))
        enter()
    }

    func moveCursor(to offset: Int) {
        selection = AttributedTextSelection(insertionPoint: NoteText.index(at: offset + 1, in: text))
    }

    /// The cursor never stands in front of the sentinel.
    func keepAfterSentinel() {
        if case .insertionPoint(let index) = selection.indices(in: text), index == text.startIndex,
           !text.characters.isEmpty {
            moveCursor(to: 0)
        }
        report()
    }

    /// The format waits at the cursor for the next typed text; moving the cursor drops it, as the system does.
    func applyPending(_ mark: NoteEditorMark) {
        guard case .insertionPoint(let index) = selection.indices(in: text) else { return }
        var attributes = selection.typingAttributes(in: text)
        let flag: InlinePresentationIntent? = switch mark {
        case .bold: .stronglyEmphasized
        case .italic: .emphasized
        case .code: .code
        case .strike, .underline: nil
        }
        if let flag {
            var intent = attributes.inlinePresentationIntent ?? []
            if intent.contains(flag) { intent.remove(flag) } else { intent.insert(flag) }
            attributes.inlinePresentationIntent = intent.isEmpty ? nil : intent
        } else if mark == .strike {
            attributes.strikethroughStyle = attributes.strikethroughStyle == nil ? .single : nil
        } else {
            attributes.underlineStyle = attributes.underlineStyle == nil ? .single : nil
        }
        selection = AttributedTextSelection(insertionPoint: index, typingAttributes: attributes)
    }

    /// Return: with a selection the break replaces it, as it does from a software keyboard.
    func enter() {
        let (start, end) = cursor
        if start == end {
            type(.enter(blockId: block.id, offset: start))
        } else {
            text.replaceSelection(&selection, withCharacters: "\n")
        }
    }

    func breakLine() {
        softBreak = true
        text.replaceSelection(&selection, withCharacters: "\n")
    }

    func report() {
        let (start, end) = cursor
        let current = shown.run(containing: start)
        var marks = Set<NoteEditorMark>()
        if current?.bold == true { marks.insert(.bold) }
        if current?.italic == true { marks.insert(.italic) }
        if current?.code == true { marks.insert(.code) }
        if current?.strike == true { marks.insert(.strike) }
        if current?.underline == true { marks.insert(.underline) }
        onSelection(NoteSelection(
            blockId: block.id,
            start: start,
            end: end,
            marks: marks,
            link: current?.link,
            color: current?.color,
            highlight: current?.highlight
        ))
    }
}

private extension [NoteEditorRun] {

    /// The run the text at `offset` belongs to, or the one just before it at a boundary.
    func run(containing offset: Int) -> NoteEditorRun? {
        var position = 0
        for run in self {
            let end = position + run.text.utf16.count
            if offset > position && offset <= end || offset == 0 && position == 0 { return run }
            position = end
        }
        return last
    }
}
