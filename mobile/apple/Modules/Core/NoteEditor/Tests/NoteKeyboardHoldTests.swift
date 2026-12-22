#if os(iOS)
import CoreKit
import SwiftUI
import XCTest

@testable import NoteEditor

/// Checks that the hidden field takes the keyboard when editing moves between blocks and keeps it until an editor
/// takes it or the hold's window ends.
@MainActor
final class NoteKeyboardHoldTests: XCTestCase {

    func testAMoveBetweenBlocksKeepsTheKeyboardFromAnythingButAnEditorTakingTheFocus() async throws {
        let hold = NoteKeyboardHold(window: .seconds(5))
        let viewModel = viewModel()
        let editor = UITextField()
        let window = try await shown(hold, for: viewModel, beside: editor)
        defer { window.isHidden = true }

        viewModel.beginEditing("a", at: 0)
        XCTAssertFalse(hold.isHolding, "Starting to edit moves from no editor")
        viewModel.beginEditing("b", at: 0)

        XCTAssertTrue(hold.isHolding)
        XCTAssertFalse(editor.becomeFirstResponder(), "The held field does not resign")

        hold.letGo()

        XCTAssertTrue(editor.becomeFirstResponder())
        XCTAssertFalse(hold.isHolding)
    }

    func testAHoldNoEditorTakesEndsByItself() async throws {
        let hold = NoteKeyboardHold(window: .milliseconds(200))
        let window = try await shown(hold, for: viewModel(), beside: UITextField())
        defer { window.isHidden = true }

        hold.holdForMove()
        XCTAssertTrue(hold.isHolding)
        try await Task.sleep(for: .milliseconds(600))

        XCTAssertFalse(hold.isHolding)
    }

    func testAMoveDuringAHoldStartsItsWindowAgain() async throws {
        let hold = NoteKeyboardHold(window: .seconds(1))
        let window = try await shown(hold, for: viewModel(), beside: UITextField())
        defer { window.isHidden = true }

        hold.holdForMove()
        try await Task.sleep(for: .milliseconds(700))
        hold.holdForMove()
        try await Task.sleep(for: .milliseconds(700))

        XCTAssertTrue(hold.isHolding, "The window of the first move has passed, the one of the second has not")
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertFalse(hold.isHolding)
    }

    // MARK: - Helpers
    private func viewModel() -> NoteEditorViewModel {
        NoteEditorViewModel(
            variant: .full,
            model: ScriptedNoteEditorScreenModel(
                state: NoteEditorState(
                    phase: .content,
                    blocks: [NoteEditorBlock(id: "a", type: .text), NoteEditorBlock(id: "b", type: .text)],
                    maxIndent: 5
                )
            ),
            router: NoSubpagesRouter(),
            onTextChanged: { _ in }
        )
    }

    /// Shows a view that holds the keyboard with `hold`, and `editor` standing for the next block's editor, in a
    /// window of the app's scene.
    private func shown(
        _ hold: NoteKeyboardHold,
        for viewModel: NoteEditorViewModel,
        beside editor: UITextField
    ) async throws -> UIWindow {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: Color.clear.noteKeyboardHeld(by: hold, for: viewModel))
        window.rootViewController = host
        window.makeKeyAndVisible()
        editor.frame = CGRect(x: 0, y: 100, width: 200, height: 40)
        host.view.addSubview(editor)
        // SwiftUI makes the hidden field and runs `onAppear` on its next layout.
        try await Task.sleep(for: .milliseconds(200))
        return window
    }
}
#endif
