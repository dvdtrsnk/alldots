@preconcurrency internal import SharedSDK

/// The Kotlin `NoteEditorViewModel` as a `NoteEditorScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedNoteEditorScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.NoteEditorViewModel
    private let effectQueue: EffectQueue<NoteEditorEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.NoteEditorViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedNoteEditorScreenModel: ScreenModel {

    var state: NoteEditorState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<NoteEditorState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<NoteEditorEffect> {
        effectQueue.stream()
    }

    func send(_ action: NoteEditorAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedNoteEditorScreenModel {

    static func state(_ state: SharedSDK.NoteEditorState) -> NoteEditorState {
        NoteEditorState(
            phase: NoteEditorPhase(state.phase, failure: state.failure),
            title: state.title,
            titleEditable: state.titleEditable,
            blocks: state.blocks.map(NoteEditorBlock.init),
            wordCount: Int(state.wordCount),
            lastEditedAt: state.lastEditedAt,
            saving: state.saving,
            working: state.working,
            problem: NoteEditorProblem(state.problem, failure: state.problemFailure),
            caret: state.caret.map { NoteEditorCaret(blockId: $0.blockId, offset: Int($0.offset)) },
            caretRequest: Int(state.caretRequest),
            caretMark: state.caretMark.map(NoteEditorMark.init),
            maxIndent: Int(state.maxIndent),
            readOnly: state.readOnly,
            canUndo: state.canUndo,
            canRedo: state.canRedo,
            path: state.path.map(NoteEditorPathStep.init),
            review: state.review.map { review in
                NoteEditorReview(
                    added: review.added,
                    changed: review.changed,
                    removed: review.removed.map {
                        NoteEditorGhost(beforeBlockId: $0.beforeBlockId, block: NoteEditorBlock($0.block))
                    }
                )
            }
        )
    }

    static func action(_ action: NoteEditorAction) -> any SharedSDK.NoteEditorAction {
        switch action {
        case .retry: SharedSDK.NoteEditorActionRetry.shared
        case .refresh: SharedSDK.NoteEditorActionRefresh.shared
        case .dismissProblem: SharedSDK.NoteEditorActionDismissProblem.shared
        case .typing(let typing): Self.typing(typing)
        case .blocks(let edit): Self.blocks(edit)
        case .tapBelow: SharedSDK.NoteEditorActionTapBelow.shared
        case .setTitle(let title, let shown): SharedSDK.NoteEditorActionSetTitle(title: title, shown: shown)
        case .flush: SharedSDK.NoteEditorActionFlush.shared
        case .showText(let markdown): SharedSDK.NoteEditorActionShowText(markdown: markdown)
        case .batch(let actions): SharedSDK.NoteEditorActionBatch(actions: actions.map(Self.action))
        case .undo: SharedSDK.NoteEditorActionUndo.shared
        case .redo: SharedSDK.NoteEditorActionRedo.shared
        }
    }

    static func effect(_ effect: any SharedSDK.NoteEditorEffect) -> NoteEditorEffect {
        switch onEnum(of: effect) {
        case .openPage(let open): .openPage(pageId: open.pageId, title: open.title, focusTitle: open.focusTitle)
        case .pendingMark(let pending): .pendingMark(NoteEditorMark(pending.mark))
        case .textChanged(let changed): .textChanged(changed.markdown, shown: changed.shown)
        case .close: .close
        }
    }

    static func source(_ source: NoteEditorSource) -> any SharedSDK.NoteEditorSource {
        switch source {
        case .page(let itemId, let titleEditable):
            SharedSDK.NoteEditorSourcePage(itemId: itemId, titleEditable: titleEditable)
        case .journal(let kind, let period): SharedSDK.NoteEditorSourceJournal(kind: kind.shared, period: period)
        case .text(let markdown): SharedSDK.NoteEditorSourceText(markdown: markdown)
        }
    }
}

// MARK: - Action groups
private extension SharedNoteEditorScreenModel {

    static func typing(_ action: NoteEditorTyping) -> any SharedSDK.NoteEditorAction {
        switch action {
        case .setRuns(let blockId, let runs, let from):
            SharedSDK.NoteEditorActionSetRuns(
                blockId: blockId, runs: runs.map(\.shared), appliesPrefix: true, from: from?.map(\.shared),
                closesMarkAt: nil
            )
        case .setRunsVerbatim(let blockId, let runs, let from, let closesMarkAt):
            SharedSDK.NoteEditorActionSetRuns(
                blockId: blockId, runs: runs.map(\.shared), appliesPrefix: false, from: from?.map(\.shared),
                closesMarkAt: closesMarkAt.map { KotlinInt(int: Int32($0)) }
            )
        case .enter(let blockId, let offset, let folded):
            SharedSDK.NoteEditorActionEnter(blockId: blockId, offset: Int32(offset), folded: folded)
        case .addChild(let blockId): SharedSDK.NoteEditorActionAddChild(blockId: blockId)
        case .backspaceAtStart(let blockId): SharedSDK.NoteEditorActionBackspaceAtStart(blockId: blockId)
        case .deleteAtEnd(let blockId): SharedSDK.NoteEditorActionDeleteAtEnd(blockId: blockId)
        case .commandEnter(let blockId): SharedSDK.NoteEditorActionCommandEnter(blockId: blockId)
        case .paste(let blockId, let offset, let text, let end):
            SharedSDK.NoteEditorActionPaste(blockId: blockId, offset: Int32(offset), text: text, end: end?.shared)
        case .replaceRange(let start, let end, let blocks):
            SharedSDK.NoteEditorActionReplaceRange(
                start: start.shared, end: end.shared, blocks: blocks.map(\.shared)
            )
        case .moveRange(let start, let end, let target, let blocks):
            SharedSDK.NoteEditorActionMoveRange(
                start: start.shared, end: end.shared, target: target.shared, blocks: blocks.map(\.shared)
            )
        case .toggleMark(let blockId, let start, let end, let mark):
            SharedSDK.NoteEditorActionToggleMark(
                blockId: blockId, start: Int32(start), end: Int32(end), mark: mark.shared
            )
        case .setColor(let blockId, let start, let end, let color):
            SharedSDK.NoteEditorActionSetColor(
                blockId: blockId, start: Int32(start), end: Int32(end), color: color?.shared
            )
        case .setHighlight(let blockId, let start, let end, let color):
            SharedSDK.NoteEditorActionSetHighlight(
                blockId: blockId, start: Int32(start), end: Int32(end), color: color?.shared
            )
        case .clearFormat(let blockId, let start, let end):
            SharedSDK.NoteEditorActionClearFormat(blockId: blockId, start: Int32(start), end: Int32(end))
        case .setLink(let blockId, let start, let end, let address):
            SharedSDK.NoteEditorActionSetLink(blockId: blockId, start: Int32(start), end: Int32(end), address: address)
        }
    }

    static func blocks(_ action: NoteEditorBlockEdit) -> any SharedSDK.NoteEditorAction {
        switch action {
        case .setType(let ids, let type, let toggle):
            SharedSDK.NoteEditorActionSetType(blockIds: ids, type: type.shared, toggle: toggle)
        case .toggleType(let ids, let type): SharedSDK.NoteEditorActionToggleType(blockIds: ids, type: type.shared)
        case .shiftIndent(let ids, let delta): SharedSDK.NoteEditorActionShiftIndent(blockIds: ids, delta: Int32(delta))
        case .toggleDone(let blockId): SharedSDK.NoteEditorActionToggleDone(blockId: blockId)
        case .move(let ids, let index, let delta):
            SharedSDK.NoteEditorActionMove(blockIds: ids, targetIndex: Int32(index), indentDelta: Int32(delta))
        case .duplicate(let ids): SharedSDK.NoteEditorActionDuplicate(blockIds: ids)
        case .delete(let ids): SharedSDK.NoteEditorActionDelete(blockIds: ids)
        case .makeSubpage(let blockId): SharedSDK.NoteEditorActionMakeSubpage(blockId: blockId)
        case .openPage(let blockId): SharedSDK.NoteEditorActionOpenPage(blockId: blockId)
        }
    }
}
