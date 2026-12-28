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

    func testReturnPointsARelationAtAnItemOnlyWhenTheSearchFoundIt() async throws {
        let edit = ItemAction.Edit.addTarget(propertyKey: "company", targetId: "c1")
        let cases: [(loading: Bool, failure: Failed?, expected: [ItemAction.Edit])] = [
            (true, nil, []), (false, Failed(kind: .unavailable), []), (false, nil, [edit])
        ]
        for (loading, failure, expected) in cases {
            var saved: [ItemAction.Edit] = []
            var state = ItemState(phase: .content)
            state.picker = picker(loading: loading, failure: failure)
            let store = ItemStore(ScriptedItemScreenModel(state: state))
            try await typeAndReturn("g", in: editor(store) { saved.append($0) })
            XCTAssertEqual(saved, expected, "loading \(loading), failure \(String(describing: failure))")
        }
    }

    func testARelationOfASharedProjectOffersItsMarkedCandidate() async throws {
        let edit = ItemAction.Edit.addTarget(propertyKey: "company", targetId: "c1")
        var saved: [ItemAction.Edit] = []
        var state = ItemState(phase: .content)
        state.picker = picker(loading: false, failure: nil, isShared: true)
        let store = ItemStore(ScriptedItemScreenModel(state: state))
        try await typeAndReturn("g", in: editor(store) { saved.append($0) })
        XCTAssertEqual(saved, [edit])
    }

    func testARelationIsSearchedForWhatWasTypedBeforeTheItemWasRead() async throws {
        let model = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let store = ItemStore(model)
        try await typeAndReturn("g", in: editor(store) { _ in }.observing(store))
        model.publish(ItemState(phase: .content))
        await until { model.actions.count >= 3 }
        XCTAssertEqual(model.actions.suffix(2), [.picker(.open(propertyKey: "company")), .picker(.search("g"))])
    }

    // MARK: - Fixture
    private func picker(loading: Bool, failure: Failed?, isShared: Bool = false) -> PickerView {
        PickerView(
            propertyKey: "company",
            name: "Company",
            loading: loading,
            failure: failure,
            candidates: [FieldTarget(
                id: "c1", databaseKey: "companies", title: "Garden", color: nil, isShared: isShared
            )]
        )
    }

    private func editor(_ store: ItemStore, save: @escaping (ItemAction.Edit) -> Void) -> RelationEditor {
        let field = FieldView(
            propertyKey: "company", name: "Company", kind: .relation, content: .empty, options: [], editable: true,
            origin: nil
        )
        return RelationEditor(field: field, store: store, save: save, close: {})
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
