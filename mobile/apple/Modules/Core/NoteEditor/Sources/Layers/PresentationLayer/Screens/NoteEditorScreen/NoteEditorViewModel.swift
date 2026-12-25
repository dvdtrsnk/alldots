import Combine
import CoreKit
import Foundation

/// Where the editor puts the cursor next: `offset` UTF-16 units into the text of `blockId`. `request` changes on every
/// move, so the same place asked for twice moves the cursor twice.
struct NoteCaretTarget: Equatable {

    let blockId: String
    let offset: Int
    let request: Int
}

/// Thin adapter between the note editor and its shared screen model: republishes the state, keeps which block is
/// edited, forwards intents and hands the effects to the host. It owns the model; releasing it closes the shared
/// ViewModel behind the model.
@MainActor
final class NoteEditorViewModel: ObservableObject {

    // MARK: - Dependencies
    let variant: NoteEditorVariant
    /// The titles of the pages above this one, outermost first.
    let trail: [String]
    /// Set when the page was just made from an empty block: its title takes the focus.
    let focusTitle: Bool
    private let model: any NoteEditorScreenModel
    private let router: any NoteEditorRouting
    private let onTextChanged: @MainActor (String, String?) -> Void
    private let isEditable: Bool

    // MARK: - Published Properties
    @Published private(set) var state: NoteEditorState
    /// The block being edited; `nil` when nothing is.
    @Published private(set) var editingBlockId: String?
    /// Called just before editing moves from one block to another.
    var willMoveEditing: () -> Void = {}
    @Published private(set) var caretTarget: NoteCaretTarget?
    /// A format waiting for the next typed text at the cursor, and the request that set it.
    @Published private(set) var pendingMark: (mark: NoteEditorMark, request: Int)?
    /// Whether the shared ViewModel asked for the screen to leave the stack, as its page is gone for the server.
    @Published private(set) var isClosing = false

    private var requests = 0

    // MARK: - Init
    init(
        variant: NoteEditorVariant,
        trail: [String] = [],
        focusTitle: Bool = false,
        model: any NoteEditorScreenModel,
        router: any NoteEditorRouting,
        onTextChanged: @escaping @MainActor (String, String?) -> Void,
        isEditable: Bool = true
    ) {
        self.variant = variant
        self.trail = trail
        self.focusTitle = focusTitle
        self.model = model
        self.router = router
        self.onTextChanged = onTextChanged
        self.isEditable = isEditable
        state = model.state
    }

    // MARK: - Methods
    /// Whether the note can be changed: its owner allows it and the member is not limited to reading the space.
    var canEdit: Bool { isEditable && !state.readOnly }

    /// Applies shared state and routes shared effects until the editor's task is cancelled. A change is read as the
    /// model's current state, not the copy it came with: that copy can arrive after `send` already took a newer one,
    /// and showing it would undo what was typed since.
    func observe() async {
        await model.observe(
            onState: { [weak self] _ in
                guard let self else { return }
                apply(model.state)
            },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    /// The shared layer applies an edit at once, so its state is taken right away: the next key typed already
    /// edits the text the edit left, not the one before it.
    func send(_ action: NoteEditorAction) {
        model.send(action)
        apply(model.state)
    }

    /// Takes the model's state as it is now. A page another screen covered is not observed, so when it is revealed it
    /// still holds what it had published when it was covered, which the shared ViewModel can have left since: one that
    /// finished goes back to its start, so nothing of its page is shown while the screen dismisses itself.
    func takeCurrentState() {
        apply(model.state)
    }

    func typing(_ typing: NoteEditorTyping) {
        guard canEdit else { return }
        send(.typing(typing))
    }

    /// Whether the note takes `edit`: one that cannot be changed still opens its subpages, which changes nothing.
    func takes(_ edit: NoteEditorBlockEdit) -> Bool {
        if case .openPage = edit { return true }
        return canEdit
    }

    func edit(_ edit: NoteEditorBlockEdit) {
        guard takes(edit) else { return }
        send(.blocks(edit))
    }

    /// Starts editing `blockId` with the cursor `offset` units into its text; a note that cannot be changed has no
    /// block to edit.
    func beginEditing(_ blockId: String, at offset: Int) {
        guard canEdit else { return }
        if let current = editingBlockId, current != blockId { willMoveEditing() }
        editingBlockId = blockId
        requests += 1
        caretTarget = NoteCaretTarget(blockId: blockId, offset: offset, request: requests)
    }

    /// Ends editing and writes what waits.
    func endEditing() {
        guard editingBlockId != nil else { return }
        editingBlockId = nil
        pendingMark = nil
        send(.flush)
    }

    /// The editor goes away: ends editing and writes whatever waits, a change made outside typing (a block deleted,
    /// moved or ticked) as well as typed text.
    func finish() {
        editingBlockId = nil
        pendingMark = nil
        send(.flush)
    }

    /// Moves the cursor into the previous (`upward`) or next block that is not a page block, at its end or start.
    func leave(_ blockId: String, upward: Bool) {
        let blocks = state.blocks
        guard let index = blocks.firstIndex(where: { $0.id == blockId }) else { return }
        let others = upward ? Array(blocks[..<index].reversed()) : Array(blocks[(index + 1)...])
        guard let target = others.first(where: { $0.type != .page }) else { return }
        beginEditing(target.id, at: upward ? target.text.utf16.count : 0)
    }

    func clearPendingMark() {
        pendingMark = nil
    }

    // MARK: - Private
    /// Shows `next` and moves the cursor where it asks. A state that cannot be edited ends the editing with it: the
    /// edited block shows as text, since neither this editor nor the shared layer takes what would be typed.
    private func apply(_ next: NoteEditorState) {
        guard next != state else { return }
        let moved = next.caretRequest != state.caretRequest
        state = next
        guard canEdit else {
            editingBlockId = nil
            pendingMark = nil
            return
        }
        guard moved else { return }
        if let caret = next.caret {
            beginEditing(caret.blockId, at: caret.offset)
        } else {
            editingBlockId = nil
        }
    }

    private func route(_ effect: NoteEditorEffect) {
        switch effect {
        case .openPage(let pageId, let title, let focusTitle):
            router.showPage(pageId: pageId, title: title, trail: trail + [state.ownTitle], focusTitle: focusTitle)
        case .pendingMark(let mark):
            guard canEdit else { return }
            requests += 1
            pendingMark = (mark, requests)
        case .textChanged(let markdown, let shown):
            onTextChanged(markdown, shown)
        case .close:
            editingBlockId = nil
            pendingMark = nil
            isClosing = true
        }
    }
}
