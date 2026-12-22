import AppKit
import Combine
import CoreKit
import MacKit

/// What a screen shows of a note besides its blocks.
struct NoteFace: Equatable {

    var phase = NoteEditorPhase.loading
    /// The page's own title: a subpage's is the last of its path, as the server titles every page of notes alike.
    var title = ""
    /// The way to a subpage from its outermost item, itself last; empty for any other page.
    var path: [NoteEditorPathStep] = []
    var wordCount = 0
    var lastEditedAt: String?
    var problem: NoteEditorProblem?
}

/// Keeps one text view and the shared model of a note equal. Text typed inside a block changes the view first and is
/// sent with every key; every other edit goes to the shared model, whose blocks are then shown by changing only the
/// rows that differ. The shared model answers at once, so the next key always edits what the last edit left. Nothing
/// is shown while an input method composes, so a change from elsewhere waits for the end of the composition.
@MainActor
final class NoteEditor: NSObject, ObservableObject {

    // MARK: - Dependencies
    let store: ScreenStore<NoteEditorState, NoteEditorAction, NoteEditorEffect>
    let textView = NoteTextView.make()
    var options = NoteEditorOptions()
    var navigator = MacNavigator()

    // MARK: - Published Properties
    @Published private(set) var face = NoteFace()
    /// Whether the caret or a selection of blocks is in the note.
    @Published private(set) var isFocused = false
    /// Counts the changes of the height the content needs.
    @Published private(set) var layoutChanges = 0

    // MARK: - State
    var state: NoteEditorState { store.state }
    private(set) var rows = NoteRows()
    private(set) var style = NoteStyle(bodySize: 15, scale: 1)
    /// The toggles closed in this editor.
    private(set) var folded: Set<String> = []
    /// The blocks selected as blocks, instead of text.
    var blockSelection: NoteBlockSelection? {
        didSet { if blockSelection != oldValue { blockSelectionChanged() } }
    }
    /// Whether the editor changes the text itself.
    private(set) var isRendering = false
    /// The rows typed into whose text the shared model does not have yet.
    var typedRows: Set<String> = []
    /// The block an input method composes in, as it was before.
    var composedBlock: NoteEditorBlock?
    /// What the change of text that is under way puts in.
    var insertedText = ""
    /// The column the caret keeps while it moves up and down past blocks without text.
    var column: CGFloat?
    /// The caret to show once the view has its new height.
    private var revealsCaret = false
    private var caretRequest = 0
    private var observation: AnyCancellable?
    private var notifications: Set<AnyCancellable> = []

    // MARK: - Overlays
    lazy var slashMenu = NoteSlashMenu(editor: self)
    lazy var formatBar = NoteFormatBar(editor: self)
    lazy var handle = NoteBlockHandle(editor: self)
    lazy var linkEditor = NoteLinkEditor(editor: self)
    var drop: NoteDrop? {
        didSet { if drop != oldValue { textView.needsDisplay = true } }
    }

    // MARK: - Init
    init(model: any NoteEditorScreenModel) {
        store = ScreenStore(model)
        super.init()
        textView.editor = self
        textView.textStorage?.delegate = self
        caretRequest = store.state.caretRequest
        // The store publishes a state before it holds it, so the state comes as the value.
        observation = store.$state.sink { [weak self] state in self?.show(state) }
        let center = NotificationCenter.default
        center.publisher(for: NSApplication.willTerminateNotification)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.finishWriting() } }
            .store(in: &notifications)
        center.publisher(for: NSWindow.didBecomeKeyNotification)
            .merge(with: center.publisher(for: NSWindow.didResignKeyNotification))
            .sink { [weak self] note in MainActor.assumeIsolated { self?.windowChanged(note.object as? NSWindow) } }
            .store(in: &notifications)
    }
}

// MARK: - Options
extension NoteEditor {

    /// Takes what the view around the note asks for.
    func apply(_ options: NoteEditorOptions, navigator: MacNavigator) {
        self.navigator = navigator
        let style = NoteStyle(bodySize: options.bodySize, scale: options.scale)
        let changesText = style != self.style || options.placeholder != self.options.placeholder
        self.options = options
        textView.gutter = options.gutter
        guard changesText else { return }
        self.style = style
        renderAll()
    }
}

// MARK: - State
extension NoteEditor {

    /// Sends `action` and shows what it did before the next key is handled.
    func send(_ action: NoteEditorAction) {
        sendTyped()
        store.sendNow(action)
    }

    func send(_ edits: [NoteEditorAction]) {
        switch edits.count {
        case 0: break
        case 1: send(edits[0])
        default: send(.batch(edits))
        }
    }

    private func show(_ state: NoteEditorState) {
        let face = NoteFace(
            phase: state.phase,
            title: state.path.last?.title ?? state.title,
            path: state.path,
            wordCount: state.wordCount,
            lastEditedAt: state.lastEditedAt,
            problem: state.problem
        )
        if face != self.face { self.face = face }
        guard state.phase == .content, !textView.hasMarkedText() else { return }
        let caret = state.caretRequest == caretRequest ? nil : state.caret
        caretRequest = state.caretRequest
        if let caret { folded = NoteOutline.revealing(caret.blockId, in: state.blocks, folded: folded) }
        render(NoteOutline.rows(state.blocks, folded: folded))
        if let caret { place(caret) } else { keepCaretOffSubpages() }
    }

    /// A subpage takes no caret: where one is left on it, as after a line was made one, the subpage is selected.
    private func keepCaretOffSubpages() {
        guard isFocused, blockSelection == nil, !rows.isEmpty, textView.selectedRange().length == 0 else { return }
        let block = rows.rows[rows.index(at: textView.selectedRange().location)].block
        if block.type == .page { blockSelection = NoteBlockSelection(block.id) }
    }

    /// Shows the state again after something kept it from being shown: a composition, or a change of the folds.
    func showAgain() {
        show(store.state)
    }

    func setFolded(_ folded: Set<String>) {
        guard folded != self.folded else { return }
        sendTyped()
        self.folded = folded
        showAgain()
    }

    /// The last typed text is written before the app ends.
    private func finishWriting() {
        send(.flush)
        let deadline = Date(timeIntervalSinceNow: 1.5)
        while store.currentState.saving, Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
        }
    }
}

// MARK: - Rendering
extension NoteEditor {

    private func renderAll() {
        let rows = rows.rows
        self.rows.replace([])
        editText { $0.setAttributedString(NSAttributedString()) }
        render(rows)
    }

    /// Makes the text show `next` by changing only the rows that differ; the selection stays with its text.
    private func render(_ next: [NoteRow]) {
        let old = rows.rows
        guard next != old else { return }
        let start = zip(old, next).prefix { $0 == $1 }.count
        let shared = min(old.count, next.count) - start
        let tail = zip(old.reversed(), next.reversed()).prefix(shared).prefix { $0 == $1 }.count
        let changed = start..<(old.count - tail)
        let incoming = Array(next[start..<(next.count - tail)])
        let selection = selectedCarets
        let samePlaces = changed.count == incoming.count
            && zip(changed, incoming).allSatisfy { old[$0].block.id == $1.block.id }
        editText { storage in
            if samePlaces {
                for (index, row) in zip(changed, incoming).reversed() { update(index, to: row, in: storage) }
            } else {
                let text = NSMutableAttributedString()
                incoming.forEach { text.append(style.text($0)) }
                let from = rows.starts[changed.lowerBound]
                let range = NSRange(location: from, length: rows.starts[changed.upperBound] - from)
                storage.replaceCharacters(in: range, with: text)
            }
        }
        rows.replace(next)
        restore(selection, from: old)
        contentChanged()
    }

    /// Shows `row` in the place of the row at `index`, which is the same block: only the characters that differ are
    /// replaced, so what is laid out around them stays.
    private func update(_ index: Int, to row: NoteRow, in storage: NSTextStorage) {
        let old = rows.rows[index]
        guard old != row else { return }
        let start = rows.starts[index]
        let text = style.text(row)
        if old.block.text != row.block.text {
            let (head, tail) = NoteText.shared(old.block.text, row.block.text)
            storage.replaceCharacters(
                in: NSRange(location: start + head, length: old.length - head - tail),
                with: text.attributedSubstring(from: NSRange(location: head, length: row.length - head - tail))
            )
        }
        text.enumerateAttributes(in: NSRange(location: 0, length: text.length)) { attributes, range, _ in
            storage.setAttributes(attributes, range: NSRange(location: start + range.location, length: range.length))
        }
    }

    func editText(_ edit: (NSTextStorage) -> Void) {
        guard let storage = textView.textStorage else { return }
        isRendering = true
        storage.beginEditing()
        edit(storage)
        storage.endEditing()
        isRendering = false
    }

    /// The text or its looks changed: the view around the note measures it again and the decorations are drawn anew.
    func contentChanged() {
        layoutChanges += 1
        textView.needsDisplay = true
        handle.update()
    }

    /// The row typed into has its new text; the shared model gets it next.
    func setTypedRuns(_ runs: [NoteEditorRun], at index: Int) {
        rows.setRuns(runs, at: index)
    }
}

// MARK: - Selection
extension NoteEditor {

    /// The two ends of the selected text.
    var selectedCarets: (start: NoteEditorCaret, end: NoteEditorCaret)? {
        guard !rows.isEmpty else { return nil }
        let range = textView.selectedRange()
        return (rows.caret(at: range.location), rows.caret(at: range.upperBound))
    }

    /// Puts the selection back on the text it was on in the rows `old`.
    private func restore(_ selection: (start: NoteEditorCaret, end: NoteEditorCaret)?, from old: [NoteRow]) {
        guard let selection else { return select(NSRange(location: 0, length: 0)) }
        let start = location(of: selection.start, from: old)
        let end = location(of: selection.end, from: old)
        select(NSRange(location: min(start, end), length: abs(end - start)))
    }

    private func location(of caret: NoteEditorCaret, from old: [NoteRow]) -> Int {
        guard let before = old.first(where: { $0.block.id == caret.blockId }),
              let index = rows.index(of: caret.blockId) else {
            let place = old.firstIndex { $0.block.id == caret.blockId } ?? 0
            return rows.starts[min(place, max(rows.count - 1, 0))]
        }
        let offset = NoteText.map(caret.offset, from: before.block.text, to: rows.rows[index].block.text)
        return rows.starts[index] + offset
    }

    func select(_ range: NSRange) {
        if textView.selectedRange() != range { textView.setSelectedRange(range) }
        updateTypingAttributes()
    }

    /// Puts the caret where the shared model asks for it.
    func place(_ caret: NoteEditorCaret) {
        guard let location = rows.location(of: caret) else { return }
        blockSelection = nil
        select(NSRange(location: location, length: 0))
        revealCaret()
    }

    /// Scrolls the page so that the caret shows, once the view has the height of its new content.
    func revealCaret() {
        revealsCaret = true
        DispatchQueue.main.async { [weak self] in self?.revealIfNeeded() }
    }

    func frameChanged() {
        if revealsCaret { revealIfNeeded() }
        handle.update()
        formatBar.update()
        slashMenu.reposition()
    }

    private func revealIfNeeded() {
        guard revealsCaret, isFocused else { return }
        let location = textView.selectedRange().upperBound
        let rect = textView.caretRect(at: location).insetBy(dx: 0, dy: -12)
        // The view grows in the next layout pass; until then the caret is outside of it.
        guard rect.maxY <= textView.bounds.maxY + 14 else { return }
        revealsCaret = false
        textView.scrollToVisible(NSRect(x: rect.minX, y: rect.minY, width: 2, height: rect.height))
    }

    /// The panels beside the text go when the person turns to another window, and the bar comes back with this one.
    private func windowChanged(_ window: NSWindow?) {
        guard isFocused, let window, window === textView.window else { return }
        if !window.isKeyWindow { slashMenu.close() }
        formatBar.update()
    }

    func focusChanged(_ isFocused: Bool) {
        self.isFocused = isFocused
        if !isFocused {
            blockSelection = nil
            slashMenu.close()
            send(.flush)
        } else {
            keepCaretOffSubpages()
        }
        formatBar.update()
        textView.needsDisplay = true
        options.onFocus(isFocused)
    }
}

// MARK: - Undo
extension NoteEditor {

    var canUndo: Bool { state.canUndo || !typedRows.isEmpty }
    var canRedo: Bool { state.canRedo }

    func undo() { send(.undo) }

    func redo() { send(.redo) }
}

// MARK: - Focus from outside
extension NoteEditor {

    /// Puts the caret at the start or the end of the note, or beside a subpage that is there.
    func beginEditing(atEnd: Bool) {
        guard !rows.isEmpty, let window = textView.window else { return }
        window.makeFirstResponder(textView)
        let index = atEnd ? rows.count - 1 : 0
        if rows.rows[index].block.type == .page {
            blockSelection = NoteBlockSelection(rows.rows[index].block.id)
        } else {
            select(NSRange(location: atEnd ? rows.length - 1 : 0, length: 0))
            revealCaret()
        }
    }
}
