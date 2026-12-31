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
    /// The person can only read the note: the views offer nothing that changes it.
    var readOnly = false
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
    /// The elements the text view tells assistive apps of, which refer to them without keeping them; made anew when the
    /// rows change.
    var markerElements: [NSAccessibilityElement] = []
    var options = NoteEditorOptions()
    private(set) var hasOptions = false
    var navigator = MacNavigator()
    /// Opens an address outside of the app.
    var openURL: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }

    // MARK: - Published Properties
    @Published private(set) var face = NoteFace()
    /// Whether the caret or a selection of blocks is in the note.
    @Published var isFocused = false
    /// Counts the changes of the height the content needs.
    @Published private(set) var layoutChanges = 0

    // MARK: - State
    var state: NoteEditorState { withRole(store.state) }
    /// The page around the note lets nothing of it be changed.
    private let isLocked: Bool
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
    var revealsCaret = false
    /// Whether the page was scrolled to the changes of the review it shows.
    var hasRevealedChange = false
    private var caretRequest = 0
    /// Whether an edit of this editor is with the shared model, which then answers a state at once.
    private var isSending = false
    /// The blocks of the state shown last, by which toggles and selected blocks are found again when an operation of
    /// the server gave the blocks new ids.
    private var shownBlocks: [NoteEditorBlock] = []
    private var shape = NoteShape()
    /// How the blocks of the note hold each other now.
    var outline: NoteOutline {
        shape.take(state.blocks)
        return shape.outline
    }
    /// A title that is typed and not sent yet, and the one the page has until the server took the title sent last.
    var titleDraft: String? {
        didSet {
            guard titleDraft != nil else { return typedOver = nil }
            if oldValue == nil { typedOver = isRenaming ? sentTitle : face.title }
        }
    }
    private var renamedTitle: String?
    /// The title sent last, and the one that was shown when the typing of `titleDraft` began.
    private var sentTitle: String?
    private var typedOver: String?
    /// What was typed while the server makes a subpage of an empty line; nil while none is being made.
    var typedAhead: NoteTypedAhead?
    /// Whether the note changed since its owner, who keeps it as text, was last given its text.
    var owesText = false
    /// Where the subpage being opened was asked to open; nil for its usual place.
    var requestedDisposition: MacDisposition?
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
    init(model: any NoteEditorScreenModel, readOnly: Bool = false) {
        isLocked = readOnly
        store = ScreenStore(model)
        super.init()
        textView.editor = self
        textView.textStorage?.delegate = self
        caretRequest = store.state.caretRequest
        // The store publishes a state before it holds it, so the state comes as the value.
        observation = store.$state.sink { [weak self] state in
            guard let self else { return }
            show(withRole(state))
        }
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
        if options.placeholder != self.options.placeholder { textView.needsDisplay = true }
        self.options = options
        hasOptions = true
        textView.gutter = options.gutter
        guard style != self.style else { return }
        self.style = style
        restyle()
    }
}

// MARK: - State
extension NoteEditor {

    /// Sends `action` and shows what it did before the next key is handled.
    func send(_ action: NoteEditorAction) {
        sendTyped()
        isSending = true
        defer { isSending = false }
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
        textView.isEditable = !state.readOnly
        let face = NoteFace(
            phase: state.phase,
            title: state.path.last?.title ?? state.title,
            path: state.path,
            wordCount: state.wordCount,
            lastEditedAt: state.lastEditedAt,
            problem: state.problem,
            readOnly: state.readOnly
        )
        if face != self.face {
            let isRoleChanged = face.readOnly != self.face.readOnly
            self.face = face
            if isRoleChanged { roleChanged() }
        }
        if state.saving { owesText = true }
        if state.path.last?.title != renamedTitle || state.problem != nil { renamedTitle = nil }
        guard state.phase == .content, !textView.hasMarkedText() else { return }
        let isAsked = state.caretRequest != caretRequest
        let caret = isAsked ? state.caret : nil
        caretRequest = state.caretRequest
        keepPlaces(in: state.blocks)
        shape.take(state.blocks)
        if let caret, !folded.isEmpty { folded = shape.outline.revealing(caret.blockId, folded: folded) }
        render(reviewed(shape.rows(folded: folded), state.review))
        revealFirstChange(state.review)
        if let caret { place(caret) } else { keepCaretOffSubpages() }
        // An edit of its own that leaves no caret keeps the keyboard; the editor then chooses the place itself.
        if isAsked, caret == nil, !isSending || state.problem == .reloaded { endEditing() }
        returnTypedAhead(in: state)
    }

    /// The place of the caret is gone, as after the page changed elsewhere: the next keys must not go beside it.
    private func endEditing() {
        // The state is only being published here, and losing the keyboard sends an action.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            blockSelection = nil
            if let window = textView.window, window.firstResponder === textView { window.makeFirstResponder(nil) }
        }
    }

    /// Finds the closed toggles, the selected blocks and the line a subpage is being made of among `blocks`: by their
    /// ids, or by their place and text when the page was read anew, as after a line was made a subpage. A selection
    /// whose blocks are gone ends.
    private func keepPlaces(in blocks: [NoteEditorBlock]) {
        let old = shownBlocks
        shownBlocks = blocks
        let ids = Set(blocks.map(\.id))
        let isSelected = blockSelection.map { ids.isSuperset(of: [$0.anchor, $0.head]) } ?? true
        let isMakingFound = typedAhead.map { ids.contains($0.blockId) } ?? true
        guard !isSelected || !isMakingFound || !folded.isSubset(of: ids) else { return }
        let renamed = NoteBlockMatch.renamed(from: old, to: blocks)
        // A block the note already had is another line, not this one with a new id.
        if !isMakingFound, let line = typedAhead.flatMap({ renamed[$0.blockId] }),
           !old.contains(where: { $0.id == line }) {
            typedAhead?.blockId = line
        }
        folded = Set(folded.compactMap { renamed[$0] })
        if let selection = blockSelection {
            let anchor = renamed[selection.anchor]
            let head = renamed[selection.head]
            blockSelection = (anchor ?? head).map { NoteBlockSelection($0, to: head ?? $0) }
        }
    }

    /// A subpage takes no caret: where one is left on it, as after a line was made one, the subpage is selected.
    func keepCaretOffSubpages() {
        guard isFocused, blockSelection == nil, !rows.isEmpty, textView.selectedRange().length == 0 else { return }
        let block = rows.rows[rows.index(at: textView.selectedRange().location)].block
        if block.type == .page { blockSelection = NoteBlockSelection(block.id) }
    }

    /// Shows the state again after something kept it from being shown: a composition, or a change of the folds.
    func showAgain() {
        show(state)
    }

    private func withRole(_ state: NoteEditorState) -> NoteEditorState {
        guard isLocked else { return state }
        var state = state
        state.readOnly = true
        return state
    }

    func setFolded(_ folded: Set<String>) {
        guard folded != self.folded else { return }
        sendTyped()
        self.folded = folded
        showAgain()
    }

    /// The last typed text is written before the app ends. The owner of a note kept as text gets it as an effect, for
    /// which no state waits; text typed back to what it was brings none, so that wait is short.
    func finishWriting() {
        rename()
        send(.flush)
        let deadline = Date(timeIntervalSinceNow: 1.5)
        let delivery = Date(timeIntervalSinceNow: 0.5)
        while store.currentState.saving || isRenaming || (options.keepsText && owesText && Date() < delivery),
              Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
        }
    }

    /// Sends the title typed last.
    func rename() {
        guard let title = titleDraft, !face.path.isEmpty else { return }
        let shown = typedOver == face.title ? nil : typedOver
        titleDraft = nil
        guard title != face.title else { return }
        renamedTitle = store.currentState.path.last?.title
        sentTitle = title
        send(.setTitle(title, shown: shown))
    }

    /// Whether the title sent last is still on its way: a page that got another one since is not waited for.
    var isRenaming: Bool {
        renamedTitle != nil && store.currentState.path.last?.title == renamedTitle && store.currentState.problem == nil
    }
}

// MARK: - Rendering
extension NoteEditor {

    /// What offers a change goes away, or comes back.
    private func roleChanged() {
        if face.readOnly {
            slashMenu.close()
            linkEditor.close()
        }
        markerElements = []
        handle.update()
        formatBar.update()
        textView.needsDisplay = true
    }

    /// Draws every row anew in the current style; the text, the selection and a composition stay.
    private func restyle() {
        guard !rows.isEmpty else { return }
        editText { storage in
            for index in rows.rows.indices { setAttributes(of: rows.rows[index], at: rows.starts[index], in: storage) }
        }
        updateTypingAttributes()
        // The view around the note is being updated: it is told of the new height afterwards.
        DispatchQueue.main.async { [weak self] in self?.contentChanged() }
    }

    /// Makes the text show `next` by changing only the rows that differ; the selection stays with its text.
    private func render(_ shown: NoteRows) {
        let old = rows.rows
        let next = shown.rows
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
        rows = shown
        markerElements = []
        // The mark under a corrected word would stay on the end of its block, across the whole line.
        for index in start..<(start + incoming.count) {
            let end = NSRange(location: rows.textRange(index).upperBound, length: 1)
            textView.layoutManager?.removeTemporaryAttribute(.spellingState, forCharacterRange: end)
        }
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
        setAttributes(of: row, at: start, in: storage)
    }

    private func setAttributes(of row: NoteRow, at start: Int, in storage: NSTextStorage) {
        let text = style.text(row)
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

// MARK: - Undo
extension NoteEditor {

    var canUndo: Bool { !state.readOnly && (state.canUndo || !typedRows.isEmpty) }
    var canRedo: Bool { !state.readOnly && state.canRedo }

    func undo() { if canUndo { send(.undo) } }

    func redo() { if canRedo { send(.redo) } }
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
