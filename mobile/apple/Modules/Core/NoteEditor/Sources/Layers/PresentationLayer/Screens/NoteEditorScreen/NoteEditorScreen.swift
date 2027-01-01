import CoreKit
import DesignSystem
import SwiftUI

/// The note editor: a full page with its title and meta line, or a light note inside another screen. Blocks follow
/// each other; a tap below the last adds a line or goes into an empty last one. Blocks are swiped, selected and moved
/// by touch (`NoteInteraction`).
struct NoteEditorScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: NoteEditorViewModel
    @StateObject private var interaction = NoteInteraction()
    /// The focus the screen around the note watches; a full page keeps its own.
    @StateObject private var ownFocus = NoteEditorFocus()
    private let givenFocus: NoteEditorFocus?
    /// What the owner of a note kept as text holds now; nil for a page.
    private let text: String?

    // MARK: - State
    @State private var selection: NoteSelection?
    @State private var styledIds: [String]?
    @State private var link: NoteLinkDraft?
    @State private var confirmations = 0
    @State private var hasAppeared = false
    @State private var folding = NoteFolds()
    /// Counts the folds and unfolds the person makes, for their haptic.
    @State private var folds = 0
    @State private var keyboardHold = NoteKeyboardHold()

    // MARK: - Init
    /// `viewModel` runs once per editor, when SwiftUI creates the state object.
    init(
        viewModel: @autoclosure @escaping () -> NoteEditorViewModel,
        focus: NoteEditorFocus? = nil,
        text: String? = nil
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        givenFocus = focus
        self.text = text
    }

    // MARK: - Body
    var body: some View {
        content
            .modifier(NoteOwnFormatBar(focus: givenFocus == nil ? ownFocus : nil))
            .sheet(isPresented: styledBinding) { styleList }
            .modifier(NoteLinkDialog(draft: $link) { address in saveLink(address) })
            .modifier(NotePageTitle(title: viewModel.variant == .full ? state.ownTitle : nil))
            .sensoryFeedback(.success, trigger: confirmations)
            .sensoryFeedback(.selection, trigger: interaction.swipe?.step)
            .sensoryFeedback(.selection, trigger: interaction.menu?.highlighted)
            .reorderFeedback(holds: interaction.holds, target: interaction.drag.map { [$0.target, $0.indent] })
            .sensoryFeedback(trigger: NoteSelectionHaptic(interaction)) { old, new in old.feedback(to: new) }
            .foldFeedback(folds)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(NoteEditorIdentifiers.editor)
            .holdsScreen(viewModel.editingBlockId != nil || styledIds != nil || link != nil)
            .observing(leavingWhen: viewModel.isClosing) { await viewModel.observe() }
            .onChange(of: text) { _, text in if let text { viewModel.send(.showText(text)) } }
            .onAppear {
                // A page shown again takes its shared ViewModel's state and reads what its subpages changed in it.
                viewModel.takeCurrentState()
                if hasAppeared { viewModel.send(.refresh) } else { hasAppeared = true }
            }
            .onDisappear {
                // A note that goes while it is edited or its blocks are selected no longer holds the focus it set: the
                // screen around it would otherwise stay focused with nothing left to end.
                if viewModel.editingBlockId != nil { focus.isEditing = false }
                if interaction.selecting { focus.isSelecting = false }
                viewModel.finish()
            }
            .onChange(of: viewModel.editingBlockId) { _, id in
                focus.isEditing = id != nil
                reveal(id)
            }
            .onChange(of: interaction.selecting) { _, selecting in
                focus.isSelecting = selecting
                // Selecting blocks ends typing: the note is either written in or worked on as blocks.
                if selecting { viewModel.endEditing() }
            }
            .onChange(of: state.review, initial: true) { folding.hold(review: $1, outline: NoteOutline(state.blocks)) }
            .onChange(of: state.review == nil) { _, gone in if gone { folding.endReview(); endEditingWhatIsHidden() } }
            .onChange(of: viewModel.canEdit) { _, canEdit in if !canEdit { stopWorking() } }
            .onChange(of: selectionKey, initial: true) { focus.selection = selectionActions }
            .onDisappear { focus.selection = nil; focus.formatting = nil }
            .onChange(of: formattable) { _, selection in
                focus.formatting = selection.map { selection in
                    NoteFormatting(
                        selection: selection,
                        apply: { viewModel.typing($0) },
                        link: { openLink() },
                        done: { viewModel.endEditing() }
                    )
                }
            }
            .onReceive(focus.$endRequests.dropFirst()) { _ in
                viewModel.endEditing()
                interaction.stopSelecting()
            }
            .toolbar {
                // A full page is a screen of its own, so it shows the check that ends its focus itself.
                if viewModel.variant == .full, givenFocus == nil, ownFocus.isActive {
                    ToolbarItem(placement: .confirmationAction) { NoteFocusDoneButton(focus: ownFocus) }
                }
            }
    }
}

// MARK: - Subviews
private extension NoteEditorScreen {

    var state: NoteEditorState { viewModel.state }

    var focus: NoteEditorFocus { givenFocus ?? ownFocus }

    /// The selected stretch of the edited block's text, when there is one to format.
    var formattable: NoteSelection? {
        guard let selection, !selection.isEmpty, selection.blockId == viewModel.editingBlockId else { return nil }
        return selection
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let kind):
            StatusView(.failure(message: Text(FailureKind.message(for: kind)), retry: { viewModel.send(.retry) }))
        case .content:
            Group {
                if viewModel.variant == .full {
                    ScrollView { page }
                        .scrollDismissesKeyboard(.interactively)
                        .scrollDisabled(interaction.isActive)
                } else {
                    page
                }
            }
            .coordinateSpace(.named(NoteEditorMetrics.space))
            .onPreferenceChange(ReorderFramesKey<String>.self) { frames in
                MainActor.assumeIsolated { interaction.rowFrames = frames }
            }
            .onGeometryChange(for: CGSize.self, of: \.size) { size in
                interaction.visible = CGRect(origin: .zero, size: size)
            }
            .overlay(alignment: .topLeading) { overlays }
            .noteKeyboardHeld(by: keyboardHold, for: viewModel)
        }
    }

    var closedToggles: Set<String> {
        folding.closed(review: state.review, outline: NoteOutline(state.blocks))
    }

    var page: some View {
        let closed = closedToggles
        return VStack(alignment: .leading, spacing: 0) {
            if viewModel.variant == .full {
                NoteEditorHeader(
                    state: state,
                    isEditable: viewModel.canEdit,
                    trail: viewModel.trail,
                    hint: hint,
                    focusTitle: viewModel.focusTitle,
                    onRename: { viewModel.send(.setTitle($0, shown: $1)) },
                    onFirstBlock: { if let first = state.blocks.first { viewModel.beginEditing(first.id, at: 0) } }
                )
            }
            if state.readOnly && viewModel.variant == .full { NoteReadOnlyNotice() }
            if let problem = state.problem { NoteProblemBanner(problem: problem) { viewModel.send(.dismissProblem) } }
            ForEach(NoteFolding.visible(state.blocks, folded: closed)) { block in
                slot(block, closed: closed).noteReviewMark(of: block.id, review: state.review, blocks: state.blocks)
                if !interaction.selecting,
                   NoteFolding.showsEmptyRow(under: block, in: state.blocks, closed: closed) {
                    NoteEmptyToggleRow(block: block) { viewModel.typing(.addChild(blockId: block.id)) }
                }
            }
                .animation(.snappy(duration: 0.3), value: state.blocks.map(\.id))
                .animation(.snappy(duration: 0.25), value: closed)
            NoteReviewGhosts(review: state.review, blocks: state.blocks, before: nil)
            if !interaction.selecting && viewModel.canEdit {
                NoteTapBelow(variant: viewModel.variant) { viewModel.send(.tapBelow) }
            }
        }
        .padding(.horizontal, viewModel.variant == .full ? Theme.Spacing.medium : 0)
    }

    var hint: LocalizedStringKey? {
        if interaction.selecting { return "noteEditor.hint.selecting" }
        return viewModel.editingBlockId == nil ? nil : "noteEditor.hint.editing"
    }

    func slot(_ block: NoteEditorBlock, closed: Set<String>) -> some View {
        NoteBlockSlot(
            block: block,
            presentation: presentation(of: block),
            isEditing: viewModel.editingBlockId == block.id,
            swipes: viewModel.canEdit && viewModel.variant.stylesBySwipe(block),
            isInteractive: viewModel.canEdit,
            onDragged: {
                interaction.dragged(
                    block,
                    by: $0,
                    at: $1,
                    editing: viewModel.editingBlockId == block.id,
                    indentFloor: NoteFolding.indentFloor(of: block.id, in: state.blocks),
                    indentCeiling: state.maxIndent
                )
            },
            onReleased: { perform(interaction.released(block)) },
            onHold: { interaction.hold(block) },
            onHoldMoved: { interaction.holdMoved(block, to: $0, in: state.blocks) },
            onHoldEnded: { perform(interaction.holdEnded(in: state.blocks)) },
            onCancelled: { interaction.cancelled() },
            onToggle: { interaction.toggle(block.id) },
            row: { row(block, isFolded: closed.contains(block.id)) }
        )
        .transition(.identity)
    }

    func presentation(of block: NoteEditorBlock) -> NoteSlotPresentation {
        NoteSlotPresentation(
            selecting: interaction.selecting,
            isSelected: interaction.selected.contains(block.id),
            swipe: interaction.swipe?.blockId == block.id ? interaction.swipe : nil,
            isDragged: interaction.drag?.blockIds.contains(block.id) ?? false,
            isHeld: interaction.held == block.id
        )
    }

    func row(_ block: NoteEditorBlock, isFolded: Bool) -> some View {
        NoteBlockRow(
            block: block,
            isEditing: viewModel.editingBlockId == block.id,
            isOnlyBlock: state.blocks.count == 1,
            isFolded: isFolded,
            caretTarget: viewModel.caretTarget,
            pendingMark: viewModel.pendingMark?.mark,
            onBeginEditing: { viewModel.beginEditing(block.id, at: $0) },
            onTyping: { typing($0) },
            onKey: { key(key: $0, block: block) },
            onSelection: { selection = $0 },
            onBlur: { blurred(block.id) },
            onEdit: { edit($0) },
            onFold: { fold(block.id) }
        )
    }

    @ViewBuilder var overlays: some View {
        if let menu = interaction.menu, let block = state.blocks.first(where: { $0.id == menu.blockId }) {
            GeometryReader { proxy in
                NoteSwipeMenuView(
                    menu: menu,
                    block: block,
                    width: proxy.size.width,
                    onPick: { perform(interaction.pick($0, for: block)) },
                    onClose: { interaction.closeMenu() }
                )
            }
        }
        if let drag = interaction.drag, let first = state.blocks.first(where: { $0.id == drag.blockIds.first }) {
            let inset = viewModel.variant == .full ? Theme.Spacing.medium : 0
            ReorderDropLine(
                top: DragReorder.lineY(for: drag.target, in: state.blocks.map(\.id), frames: interaction.rowFrames),
                leading: inset + CGFloat(drag.indent) * NoteBlockStyle.indentWidth,
                trailing: inset,
                marked: drag.insideToggle
            )
            NoteDragPreview(block: first, count: drag.blockIds.count, width: interaction.visible.width)
                .offset(y: drag.location.y - (interaction.rowFrames[first.id]?.height ?? 44) / 2)
        }
    }

    /// What the selection panel shows changes with these.
    var selectionKey: [Int] { [interaction.selecting ? 1 : 0, interaction.selected.count, state.blocks.count] }

    var selectionActions: NoteSelectionActions? {
        guard interaction.selecting else { return nil }
        return NoteSelectionActions(
            count: interaction.selected.count,
            allSelected: interaction.selected.count == state.blocks.count,
            selectAll: { interaction.selectAll(viewModel.state.blocks) },
            style: { styledIds = interaction.selectedIds(in: viewModel.state.blocks) },
            edit: { bulk in bulkEdit(bulk) }
        )
    }

    var styledBinding: Binding<Bool> { Binding(get: { styledIds != nil }, set: { if !$0 { styledIds = nil } }) }

    var styleList: some View {
        let blocks = state.blocks.filter { styledIds?.contains($0.id) == true }
        let styles = Set(blocks.map { NoteStyleList.Style(type: $0.type, toggle: $0.toggle) })
        return NoteStyleList(
            current: styles.count == 1 ? styles.first : nil,
            offersSubpages: viewModel.variant.offersSubpages && blocks.count == 1,
            onPick: { pick($0, toggle: $1, for: blocks.map(\.id)) }
        )
    }
}

// MARK: - Private
private extension NoteEditorScreen {

    /// The note can only be read from now on: nothing that would change it stays open.
    func stopWorking() {
        interaction.cancelled()
        interaction.closeMenu()
        interaction.stopSelecting()
        styledIds = nil
        link = nil
    }

    func edit(_ edit: NoteEditorBlockEdit) {
        if case .makeSubpage = edit, !viewModel.variant.offersSubpages { return }
        guard viewModel.takes(edit), let edit = NoteFolding.applying(edit, in: state.blocks) else { return }
        if case .toggleDone(let blockId) = edit, state.blocks.first(where: { $0.id == blockId })?.done == false {
            confirmations += 1
        }
        viewModel.edit(edit)
        switch edit {
        case .duplicate, .delete, .makeSubpage, .move: confirmations += 1
        case .setType, .toggleType, .shiftIndent, .toggleDone, .openPage: break
        }
    }

    func perform(_ edits: [NoteEditorBlockEdit]) { edits.forEach(edit) }

    func bulkEdit(_ bulk: NoteBulkEdit) {
        let ids = interaction.selectedIds(in: state.blocks)
        guard !ids.isEmpty else { return }
        edit(bulk.edit(ids))
        if bulk == .delete { interaction.stopSelecting() }
    }

    func key(key: NoteEditorKey, block: NoteEditorBlock) {
        switch key {
        case .indent(let delta): edit(.shiftIndent(blockIds: [block.id], delta: delta))
        case .previous: viewModel.leave(block.id, upward: true)
        case .next: viewModel.leave(block.id, upward: false)
        case .done: viewModel.endEditing()
        case .link: openLink()
        }
    }

    func pick(_ type: NoteEditorBlockType, toggle: Bool, for ids: [String]) {
        if type == .page, let id = ids.first {
            edit(.makeSubpage(blockId: id))
        } else {
            edit(.setType(blockIds: ids, type: type, toggle: toggle))
        }
    }

    /// Typing, with Enter told whether its block is a closed toggle.
    func typing(_ typing: NoteEditorTyping) {
        if case .enter(let blockId, let offset, _) = typing {
            viewModel.typing(.enter(blockId: blockId, offset: offset, folded: closedToggles.contains(blockId)))
        } else {
            viewModel.typing(typing)
        }
    }

    /// Opens or closes a toggle; closing it ends the editing of a block it hides.
    func fold(_ blockId: String) {
        folds += 1
        let closes = !closedToggles.contains(blockId)
        folding.set([blockId], closed: closes, reviewing: state.review != nil)
        if closes { endEditingWhatIsHidden() }
    }

    func endEditingWhatIsHidden() {
        let shown = Set(NoteFolding.visible(state.blocks, folded: closedToggles).map(\.id))
        if let editing = viewModel.editingBlockId, !shown.contains(editing) { viewModel.endEditing() }
        // A selection or a style list left over a hidden block would change what the person cannot see.
        if !interaction.selected.isSubset(of: shown) { interaction.stopSelecting() }
        if styledIds?.allSatisfy(shown.contains) == false { styledIds = nil }
    }

    /// A block that gets edited is never hidden: the toggles over it open.
    func reveal(_ blockId: String?) {
        guard let blockId, !folding.folded.isEmpty else { return }
        folding.reveal(blockId, outline: NoteOutline(state.blocks), closed: closedToggles)
    }

    func openLink() {
        guard let selection else { return }
        link = NoteLinkDraft(address: selection.link ?? "", isExisting: selection.link != nil)
    }

    func saveLink(_ address: String?) {
        guard let selection else { return }
        let (blockId, start, end) = (selection.blockId, selection.start, selection.end)
        viewModel.typing(.setLink(blockId: blockId, start: start, end: end, address: address))
    }

    /// Editing ends when the edited block loses focus, unless the style list or the link dialog took it.
    func blurred(_ blockId: String) {
        guard viewModel.editingBlockId == blockId, styledIds == nil, link == nil else { return }
        if !keyboardHold.isHolding { viewModel.endEditing() }
    }
}
