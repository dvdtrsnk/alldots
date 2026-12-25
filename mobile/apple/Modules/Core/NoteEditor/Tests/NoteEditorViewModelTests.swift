import CoreKit
import XCTest

@testable import NoteEditor

@MainActor
final class NoteEditorViewModelTests: XCTestCase {

    /// A model that, like the shared one, changes its state at once on `send`, while the change reaches observers
    /// later and may be overtaken.
    @MainActor
    private final class LaggingModel: NoteEditorScreenModel {

        private(set) var state: NoteEditorState
        private var continuation: AsyncStream<NoteEditorState>.Continuation?

        init(state: NoteEditorState) {
            self.state = state
        }

        func states() -> AsyncStream<NoteEditorState> {
            let (stream, continuation) = AsyncStream.makeStream(of: NoteEditorState.self)
            continuation.yield(state)
            self.continuation = continuation
            return stream
        }

        func effects() -> AsyncStream<NoteEditorEffect> {
            AsyncStream { _ in }
        }

        func send(_ action: NoteEditorAction) {
            guard case .typing(.setRuns(let blockId, let runs, _)) = action else { return }
            state.blocks = state.blocks.map { block in
                block.id == blockId ? NoteEditorBlock(id: blockId, type: block.type, runs: runs) : block
            }
        }

        /// Hands observers `snapshot`, a state the model has since left.
        func deliver(_ snapshot: NoteEditorState) {
            continuation?.yield(snapshot)
        }
    }

    func testAChangeThatArrivesLateDoesNotUndoWhatWasTypedSince() async throws {
        let start = NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
        let model = LaggingModel(state: start)
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        let observing = Task { await viewModel.observe() }
        defer { observing.cancel() }
        try await Task.sleep(for: .milliseconds(50))

        viewModel.typing(.setRuns(blockId: "a", runs: [NoteEditorRun("c")]))
        let typed = model.state
        viewModel.typing(.setRuns(blockId: "a", runs: [NoteEditorRun("ch")]))
        model.deliver(typed)
        try await Task.sleep(for: .milliseconds(50))

        XCTAssertEqual(viewModel.state.blocks.first?.runs, [NoteEditorRun("ch")])
    }

    func testFinishingWritesWhatWaitsAlsoWhenNoBlockIsEdited() {
        let model = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
        )
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        viewModel.edit(.delete(blockIds: ["a"]))
        viewModel.endEditing()
        XCTAssertEqual(model.actions, [.blocks(.delete(blockIds: ["a"]))])

        viewModel.finish()

        XCTAssertEqual(model.actions, [.blocks(.delete(blockIds: ["a"])), .flush])
        XCTAssertNil(viewModel.editingBlockId)
    }

    func testEditingMovingToAnotherBlockAnnouncesItBeforeTheEditedBlockChanges() {
        let model = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(
                phase: .content,
                blocks: [NoteEditorBlock(id: "a", type: .text), NoteEditorBlock(id: "b", type: .text)],
                maxIndent: 5
            )
        )
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        var editedWhenAnnounced: [String?] = []
        viewModel.willMoveEditing = { editedWhenAnnounced.append(viewModel.editingBlockId) }

        viewModel.beginEditing("a", at: 0)
        viewModel.beginEditing("a", at: 1)
        viewModel.beginEditing("b", at: 0)
        viewModel.endEditing()
        viewModel.beginEditing("a", at: 0)

        XCTAssertEqual(
            editedWhenAnnounced,
            ["a"],
            "Only a move from one edited block to another announces itself, while the first is still edited"
        )
    }

    func testTheCloseEffectEndsEditingAndMarksTheScreenAsClosing() async throws {
        let model = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5),
            effects: [.close]
        )
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        viewModel.beginEditing("a", at: 0)
        XCTAssertFalse(viewModel.isClosing, "An effect nobody observed yet closes nothing")

        let observing = Task { await viewModel.observe() }
        defer { observing.cancel() }
        try await eventually { viewModel.isClosing }

        XCTAssertTrue(viewModel.isClosing)
        XCTAssertNil(viewModel.editingBlockId)
    }

    func testARevealedPageTakesTheModelsStateWithoutBeingObservedAndAsksItForNothing() {
        let model = ScriptedNoteEditorScreenModel(
            state: NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
        )
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        XCTAssertEqual(viewModel.state.blocks.count, 1)
        // The shared ViewModel finished while the page was covered and nobody observed it.
        model.publish(NoteEditorState(phase: .loading, maxIndent: 5))
        XCTAssertEqual(viewModel.state.blocks.count, 1, "Nothing observes, so the copy is still the old one")

        viewModel.takeCurrentState()

        XCTAssertEqual(viewModel.state, NoteEditorState(phase: .loading, maxIndent: 5))
        XCTAssertTrue(viewModel.state.blocks.isEmpty, "Nothing of the finished page is left to render")
        XCTAssertEqual(model.observations, 0)
        XCTAssertTrue(model.actions.isEmpty, "Taking the state is not an action of the shared ViewModel")
    }

    // MARK: - Read only
    private func edits(
        _ state: NoteEditorState,
        isEditable: Bool = true
    ) -> (viewModel: NoteEditorViewModel, model: ScriptedNoteEditorScreenModel) {
        let model = ScriptedNoteEditorScreenModel(state: state)
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in },
            isEditable: isEditable
        )
        return (viewModel, model)
    }

    func testANoteTheMemberCanOnlyReadTakesNoTypingNoEditAndNoCursorButOpensItsSubpage() {
        let blocks = [NoteEditorBlock(id: "a", type: .text), NoteEditorBlock(id: "p", type: .page)]
        let refused: [NoteEditorBlockEdit] = [
            .setType(blockIds: ["a"], type: .todo), .toggleType(blockIds: ["a"], type: .todo),
            .toggleDone(blockId: "a"), .shiftIndent(blockIds: ["a"], delta: 1), .makeSubpage(blockId: "a"),
            .move(blockIds: ["a"], targetIndex: 2), .duplicate(blockIds: ["a"]), .delete(blockIds: ["a"])
        ]
        let cases: [(name: String, state: NoteEditorState, isEditable: Bool)] = [
            ("state read only", NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5, readOnly: true), true),
            ("owner read only", NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5), false)
        ]
        for (name, state, isEditable) in cases {
            let (viewModel, model) = edits(state, isEditable: isEditable)
            XCTAssertFalse(viewModel.canEdit, name)
            viewModel.beginEditing("a", at: 0)
            viewModel.typing(.setRuns(blockId: "a", runs: [NoteEditorRun("x")]))
            refused.forEach(viewModel.edit)
            XCTAssertNil(viewModel.editingBlockId, name)
            XCTAssertTrue(model.actions.isEmpty, name)
            viewModel.edit(.openPage(blockId: "p"))
            XCTAssertEqual(model.actions, [.blocks(.openPage(blockId: "p"))], name)
        }
    }

    func testAnEditorsNoteTakesTypingEditsAndTheCursor() {
        let state = NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
        let (viewModel, model) = edits(state)
        XCTAssertTrue(viewModel.canEdit)
        viewModel.beginEditing("a", at: 0)
        viewModel.edit(.delete(blockIds: ["a"]))
        XCTAssertEqual(viewModel.editingBlockId, "a")
        XCTAssertEqual(model.actions, [.blocks(.delete(blockIds: ["a"]))])
    }

    func testTheNoteBecomesReadOnlyWhenTheSharedLayerSaysSoAndKeepsLookingAtItsContent() {
        let state = NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
        let (viewModel, model) = edits(state)
        var refused = state
        refused.readOnly = true
        model.publish(refused)
        viewModel.takeCurrentState()
        XCTAssertFalse(viewModel.canEdit)
        XCTAssertEqual(viewModel.state.blocks.count, 1)
        viewModel.send(.retry)
        XCTAssertEqual(model.actions, [.retry], "Reading and retrying are still sent")
    }

    func testANoteThatTurnsReadOnlyEndsItsEditingAndOneThatStaysEditableKeepsIt() async throws {
        let blocks = [NoteEditorBlock(id: "a", type: .text)]
        let start = NoteEditorState(phase: .content, blocks: blocks, maxIndent: 5)
        var refused = start
        refused.readOnly = true
        refused.caret = NoteEditorCaret(blockId: "a", offset: 0)
        refused.caretRequest += 1
        var failed = start
        failed.problem = .failed(.unavailable)
        for variant in [NoteEditorVariant.full, .light] {
            for (next, editing) in [(refused, String?.none), (failed, "a")] {
                let model = ScriptedNoteEditorScreenModel(state: start, effects: [.pendingMark(.bold)])
                let viewModel = NoteEditorViewModel(
                    variant: variant,
                    model: model,
                    router: NoSubpagesRouter(),
                    onTextChanged: { _, _ in }
                )
                viewModel.beginEditing("a", at: 0)
                let observing = Task { await viewModel.observe() }
                defer { observing.cancel() }
                try await eventually { viewModel.pendingMark != nil }
                let caret = viewModel.caretTarget

                model.publish(next)
                viewModel.takeCurrentState()

                XCTAssertEqual(viewModel.editingBlockId, editing, "\(variant)")
                XCTAssertEqual(viewModel.pendingMark == nil, editing == nil, "\(variant)")
                XCTAssertEqual(viewModel.caretTarget, caret, "\(variant)")
                viewModel.typing(.setRuns(blockId: "a", runs: [NoteEditorRun("x")]))
                XCTAssertEqual(model.actions.isEmpty, editing == nil, "\(variant)")
            }
        }
    }

    func testAReadOnlyNoteTakesNoPendingMark() async throws {
        for readOnly in [true, false] {
            var state = NoteEditorState(phase: .content, blocks: [NoteEditorBlock(id: "a", type: .text)], maxIndent: 5)
            state.readOnly = readOnly
            let model = ScriptedNoteEditorScreenModel(
                state: state,
                effects: [.pendingMark(.bold), .textChanged("x"), .textChanged("y", shown: "old")]
            )
            var written: [[String?]] = []
            let viewModel = NoteEditorViewModel(
                variant: .light,
                model: model,
                router: NoSubpagesRouter(),
                onTextChanged: { written.append([$0, $1]) }
            )
            let observing = Task { await viewModel.observe() }
            defer { observing.cancel() }
            try await eventually { written == [["x", nil], ["y", "old"]] }

            XCTAssertEqual(viewModel.pendingMark == nil, readOnly)
        }
    }

    private func eventually(_ condition: @MainActor () -> Bool) async throws {
        for _ in 0..<200 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("The condition did not hold in time")
    }
}
