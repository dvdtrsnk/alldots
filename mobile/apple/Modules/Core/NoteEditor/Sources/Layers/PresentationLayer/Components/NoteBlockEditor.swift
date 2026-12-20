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
    /// Set while the line break Shift-Return put in waits to be read as typing.
    @State private var softBreak = false
    @State private var batch = NoteTypingBatch()
    @FocusState private var isFocused: Bool
    /// When the editor appeared: the focus the editor of the block before it gave up as it went away must not
    /// take it over again.
    @State private var appearedAt = Date.distantPast
    /// The wait to take the focus again after the handoff from the editor before this one; see `blurred`.
    @State private var refocus: Task<Void, Never>?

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
                NoteEditorKeys(
                    blockId: block.id,
                    length: shown.map(\.text).joined().utf16.count,
                    cursor: cursor,
                    onTyping: type,
                    onKey: key,
                    onEnter: enter,
                    onSoftBreak: breakLine
                )
            )
            .onAppear {
                appearedAt = .now
                layOut(block.runs, keepingCursor: false)
                place(caretTarget, focusing: false)
                takeFocus(after: Self.handoffTakes)
            }
            .onDisappear {
                // The editor goes away: an edit still waiting is read now, while its block is still shown.
                pendingRead?.cancel()
                pendingRead = nil
                refocus?.cancel()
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

    /// The editor takes the focus a moment after it appeared, once the editor before it has let go of it. How long
    /// after it appeared a loss of focus is still that handoff, and how long after such a loss the focus is retaken.
    static var handoff: TimeInterval { 0.8 }
    static var handoffSettles: Duration { .milliseconds(60) }
    static var handoffTakes: Duration { .milliseconds(50) }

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
        onTyping(.setRuns(blockId: block.id, runs: runs))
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
        if let echoed = sent.firstIndex(of: runs) {
            sent.removeFirst(echoed + 1)
            return
        }
        // Typed text the shared layer has not seen yet would be lost: it goes now, and what it makes comes back.
        if batch.isWaiting {
            batch.flush()
            return
        }
        sent = []
        layOut(runs, keepingCursor: true)
    }

    /// Lays the text out from `runs` unless it already shows them; the cursor stays at its offset when
    /// `keepingCursor`.
    func layOut(_ runs: [NoteEditorRun], keepingCursor: Bool) {
        shown = runs
        if keepingCursor, NoteText.editedRuns(text) == runs { return }
        let offset = cursor.start
        text = NoteText.editable(runs)
        if keepingCursor { moveCursor(to: min(offset, runs.map(\.text).joined().utf16.count)) }
    }

    /// The focus left the editor: for good, or only because the editor of the block before it was still letting go
    /// while this one took it. Then the focus is taken again once that is over, and the loss is not an end of editing.
    func blurred() {
        guard Date.now.timeIntervalSince(appearedAt) < Self.handoff else { return onBlur() }
        takeFocus(after: Self.handoffSettles)
    }

    /// Takes the focus once `delay` has passed, unless a wait for it is already running.
    func takeFocus(after delay: Duration) {
        guard refocus == nil else { return }
        refocus = Task { @MainActor in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            refocus = nil
            isFocused = true
        }
    }

    func place(_ target: NoteCaretTarget?, focusing: Bool = true) {
        guard let target, target.blockId == block.id else { return }
        if NoteText.editedRuns(text) != block.runs { layOut(block.runs, keepingCursor: false) }
        moveCursor(to: target.offset)
        if focusing { isFocused = true }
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
