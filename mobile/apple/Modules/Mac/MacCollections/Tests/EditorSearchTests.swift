import AppKit
import CoreKit
@testable import MacCollections
import SwiftUI
import XCTest

/// Return in the search over a list that a screen model narrows: it takes the first row that answers what was typed,
/// and none while the rows are still those of an earlier text.
@MainActor
final class EditorSearchTests: XCTestCase {

    // MARK: - Properties
    private lazy var window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 300, height: 300), styleMask: [.titled], backing: .buffered, defer: false
    )

    override func tearDown() async throws {
        window.contentView = nil
        window.close()
    }

    // MARK: - Tests
    func testReturnMovesUnderAProjectOnlyWhenTheListAnswersTheText() async throws {
        let move = CollectionAction.tree(.move(projectId: "p1", parentId: "p2"))
        for (search, expected) in [("", []), ("g", [move])] {
            var sent: [CollectionAction] = []
            let picker = MovePicker(
                projectId: "p1",
                search: search,
                candidates: [MoveCandidate(id: "p2", title: "Garden", path: ["Garden"])]
            )
            try await typeAndReturn("g", in: MoveUnderPicker(picker: picker) { sent.append($0) })
            XCTAssertEqual(sent, [.tree(.searchMovePicker("g"))] + expected, "the list of \(search)")
        }
    }

    func testReturnPointsARelationAtAnItemOnlyWhenTheSearchIsOver() async throws {
        let edit = ItemAction.Edit.addTarget(propertyKey: "company", targetId: "c1")
        for (loading, expected) in [(true, []), (false, [edit])] {
            var saved: [ItemAction.Edit] = []
            let target = FieldTarget(id: "c1", databaseKey: "companies", title: "Garden", color: nil)
            var state = ItemState(phase: .content)
            state.picker = PickerView(
                propertyKey: "company", name: "Company", loading: loading, failure: nil, candidates: [target]
            )
            let editor = RelationEditor(
                field: FieldView(
                    propertyKey: "company", name: "Company", kind: .relation, content: .empty, options: [],
                    editable: true, origin: nil
                ),
                store: ItemStore(ScriptedItemScreenModel(state: state)),
                save: { saved.append($0) },
                close: {}
            )
            try await typeAndReturn("g", in: editor)
            XCTAssertEqual(saved, expected, "loading \(loading)")
        }
    }

    // MARK: - Helpers
    private func typeAndReturn(_ text: String, in view: some View) async throws {
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.makeKeyAndOrderFront(nil)
        await until { self.window.firstResponder is NSTextView }
        let editor = try XCTUnwrap(window.firstResponder as? NSTextView)
        editor.insertText(text, replacementRange: editor.selectedRange())
        try await Task.sleep(for: .milliseconds(100))
        editor.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        try await Task.sleep(for: .milliseconds(100))
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }
}
