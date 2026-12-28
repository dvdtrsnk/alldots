#if canImport(UIKit)
import CoreKit
import SwiftUI
import XCTest

@testable import NoteEditor

/// The screen of a note on screen: keys pressed while editing moves between its blocks, and what is left of it once
/// the person leaves.
@MainActor
final class NoteEditorScreenTests: XCTestCase {

    private var window: NoteEditorWindow?

    override func tearDown() async throws {
        window?.close()
        window = nil
    }

    func testKeysPressedAfterReturnGoIntoTheNextBlocks() async throws {
        let model = ListModel()
        let window = try await splitting(model)
        let hidden = try XCTUnwrap(window.hiddenField)
        hidden.insertText("two")
        XCTAssertEqual(hidden.delegate?.textFieldShouldReturn?(hidden), false)
        hidden.insertText("three")

        try await eventually("every key is in its block") {
            model.lines == ["bullet:one", "bullet:two", "bullet:three"]
        }
    }

    func testKeysPressedAfterReturnOnAnEmptyListItemStayInTheBlockThatLeftTheList() async throws {
        let model = ListModel()
        let window = try await splitting(model)
        let hidden = try XCTUnwrap(window.hiddenField)
        XCTAssertEqual(hidden.delegate?.textFieldShouldReturn?(hidden), false)
        hidden.insertText("rest")

        try await eventually("the keys are in the block") { model.lines == ["bullet:one", "text:rest"] }
        XCTAssertEqual(window.editedText, "rest")
    }

    func testANoteThatWasLeftReleasesItsModel() async throws {
        weak var released: ListModel?
        try await {
            let model = ListModel()
            released = model
            let window = try await splitting(model)
            try await eventually("the next block has the keyboard") { window.editor != nil }
            window.leave()
        }()
        try await eventually("the screen model is released") { released == nil }
    }

    func testANoteLeftWhileItsFirstBlockIsEditedReleasesItsModel() async throws {
        weak var released: ListModel?
        try await {
            let model = ListModel()
            released = model
            let window = try show(model).window
            try await eventually("the block has the keyboard") { window.editor != nil }
            window.leave()
        }()
        try await eventually("the screen model is released") { released == nil }
    }

    // MARK: - Helpers
    private func show(_ model: ListModel) throws -> (window: NoteEditorWindow, viewModel: NoteEditorViewModel) {
        let viewModel = NoteEditorViewModel(
            variant: .full,
            model: model,
            router: NoSubpagesRouter(),
            onTextChanged: { _, _ in }
        )
        let window = try NoteEditorWindow(NoteEditorScreen(viewModel: viewModel))
        self.window = window
        viewModel.beginEditing("1", at: 3)
        return (window, viewModel)
    }

    /// Return at the end of the only line, "one": the hidden field holds the keyboard for the new line's editor.
    private func splitting(_ model: ListModel) async throws -> NoteEditorWindow {
        let (window, viewModel) = try show(model)
        try await eventually("the block has the keyboard") { window.editor != nil }
        viewModel.typing(.enter(blockId: "1", offset: 3))
        return window
    }
}

/// A list that applies typed text and Return as the shared layer does: Return in a line with text adds a line below,
/// in an empty list item it makes the item plain text; both move the caret.
@MainActor
private final class ListModel: NoteEditorScreenModel {

    private(set) var state = NoteEditorState(
        phase: .content,
        blocks: [NoteEditorBlock(id: "1", type: .bullet, runs: [NoteEditorRun("one")])],
        maxIndent: 5
    )

    var lines: [String] { state.blocks.map { "\($0.type):\($0.text)" } }

    func states() -> AsyncStream<NoteEditorState> {
        AsyncStream { _ in }
    }

    func effects() -> AsyncStream<NoteEditorEffect> {
        AsyncStream { _ in }
    }

    func send(_ action: NoteEditorAction) {
        guard case .typing(let typing) = action else { return }
        switch typing {
        case .setRuns(let id, let runs, _):
            state.blocks = state.blocks.map {
                $0.id == id ? NoteEditorBlock(id: id, type: $0.type, runs: runs) : $0
            }
        case .enter(let id, _, _): enter(id)
        default: XCTFail("Not expected here: \(typing)")
        }
    }

    private func enter(_ id: String) {
        guard let index = state.blocks.firstIndex(where: { $0.id == id }) else { return }
        let block = state.blocks[index]
        var next = state
        if block.text.isEmpty {
            next.blocks[index] = NoteEditorBlock(id: id, type: .text)
            next.caret = NoteEditorCaret(blockId: id, offset: 0)
        } else {
            let below = NoteEditorBlock(id: "\(next.blocks.count + 1)", type: block.type)
            next.blocks.insert(below, at: index + 1)
            next.caret = NoteEditorCaret(blockId: below.id, offset: 0)
        }
        next.caretRequest += 1
        state = next
    }
}
#endif
