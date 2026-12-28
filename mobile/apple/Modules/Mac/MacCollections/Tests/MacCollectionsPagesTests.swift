import AppKit
import CoreKit
import DesignSystem
@testable import MacCollections
import MacKit
import SwiftUI
import XCTest

@MainActor
final class MacCollectionsPagesTests: XCTestCase {

    func testTheAreaShowsItsOwnPagesAndLeavesTheOthersToTheirAreas() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCollectionsPages.view(for: .allProjects, models: models))
        XCTAssertNotNil(MacCollectionsPages.view(for: .project(id: "p1"), models: models))
        XCTAssertNotNil(MacCollectionsPages.view(for: .collectionItem(id: "i1", databaseKey: "people"), models: models))
        for other in [MacDestination.habits, .tasks(), .meeting(eventId: "e1"), .trash] {
            XCTAssertNil(MacCollectionsPages.view(for: other, models: models))
        }
    }

    func testAnItemNamedWithoutItsDatabaseShowsTheDetailsOfATaskAndOfAnEvent() {
        XCTAssertEqual(
            MacItemPage.details(itemId: "i1", databaseKey: "events", spaceId: nil), .item(kind: .event, id: "i1")
        )
        XCTAssertEqual(
            MacItemPage.details(itemId: "i1", databaseKey: "tasks", spaceId: nil), .item(kind: .task, id: "i1")
        )
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: "projects", spaceId: nil))
        XCTAssertNil(MacItemPage.details(itemId: "i1", databaseKey: nil, spaceId: nil))
    }

    func testItCreatesProjectsAndNothingElse() {
        let models = ScriptedScreenModelFactory()
        XCTAssertNotNil(MacCollectionsPages.quickCreate(.project(parentId: "p1"), models: models))
        XCTAssertNil(MacCollectionsPages.quickCreate(.task(), models: models))
    }

    func testTheMadeProjectOpensInTheTenantItWasMadeIn() async throws {
        let projects = ScriptedCollectionScreenModel(
            state: CollectionState(phase: .content),
            effects: [.openItem(itemId: "n", databaseKey: "projects", spaceId: "s")]
        )
        let models = ScriptedScreenModelFactory()
        models.collection = { _ in projects }
        let recording = RecordingMacNavigator()
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 500, height: 300), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(
            rootView: NewProjectPanel(parentId: "p", models: models).environment(\.macNavigator, recording.navigator)
        )
        window.orderFrontRegardless()
        for _ in 0..<300 where recording.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }

        XCTAssertEqual(recording.calls, [.endCreate, .open(.project(id: "n", spaceId: "s"), .current)])
        window.contentView = nil
        window.close()
    }

    func testAProjectMadeUnderASharedOneIsMadeByItsTenantAndOpensThere() async throws {
        let projects = ScriptedCollectionScreenModel(
            state: CollectionState(phase: .content),
            effects: [.openItem(itemId: "n", databaseKey: "projects", spaceId: nil)]
        )
        let models = ScriptedScreenModelFactory()
        var asked: [String] = []
        models.space = { spaceId in
            let space = ScriptedSpaceScreenModelFactory(spaceId)
            space.collection = { _ in
                asked.append(spaceId)
                return projects
            }
            return space
        }
        let recording = RecordingMacNavigator()
        let panel = try XCTUnwrap(MacCollectionsPages.quickCreate(
            .project(parentId: "p", spaceId: "s"), models: models
        ))
        let window = shown(panel.environment(\.macNavigator, recording.navigator), hold: ScreenHold())
        try await eventually { recording.calls.count == 2 }
        XCTAssertEqual(asked, ["s"])
        XCTAssertEqual(recording.calls, [.endCreate, .open(.project(id: "n", spaceId: "s"), .current)])
        window.close()
    }

    func testTheMailOfASharedProjectAndAReturnedPageOpenWhereTheyLie() async throws {
        let item = ScriptedItemScreenModel(state: ItemState(phase: .loading))
        let models = ScriptedScreenModelFactory()
        models.item = { _, _ in item }
        let recording = RecordingMacNavigator()
        let page = try XCTUnwrap(MacCollectionsPages.view(for: .project(id: "p", spaceId: nil), models: models))
        let window = shown(page.environment(\.macNavigator, recording.navigator), hold: ScreenHold())
        try await eventually { item.observations > 0 }

        item.emit(.openProjectMail(projectId: "p", spaceId: "s"))
        try await eventually { recording.calls.count == 1 }
        item.emit(.openPage(pageId: "n", title: "Notes"))
        try await eventually { recording.calls.count == 2 }

        XCTAssertEqual(recording.calls, [
            .open(.projectMail(projectId: "p", spaceId: "s"), .current), .open(.note(itemId: "n"), .current)
        ])
        window.close()
    }

    func testAProjectMadeUnderAnotherHangsOnItsParent() {
        XCTAssertEqual(
            NewProjectPanel.target(under: "p1"),
            .ofItem(databaseKey: "projects", relationKey: "parent", itemId: "p1")
        )
        XCTAssertEqual(NewProjectPanel.target(under: nil), .whole(databaseKey: "projects", databaseId: nil))
    }
}

// MARK: - Tenants
extension MacCollectionsPagesTests {

    func testAPageOfATenantAsksItsModelsAndNeverThePersonalOnes() async throws {
        let people = CollectionTarget.whole(databaseKey: "people", databaseId: nil)
        for spaceId in [nil, "s"] {
            let pages: [(MacDestination, String)] = [
                (.project(id: "p", spaceId: spaceId), "item"), (.collection(people, spaceId: spaceId), "collection")
            ]
            for (destination, expected) in pages {
                let models = ScriptedScreenModelFactory()
                var asked: [String] = []
                models.item = { _, _ in
                    asked.append("own item")
                    return ScriptedItemScreenModel(state: ItemState(phase: .loading))
                }
                models.collection = { target in
                    // The sidebar's list of the projects is the person's own; this page asks for the people.
                    if target == people { asked.append("own collection") }
                    return ScriptedCollectionScreenModel(state: CollectionState())
                }
                models.space = { id in
                    let space = ScriptedSpaceScreenModelFactory(id)
                    space.item = { _, _ in
                        asked.append("\(id) item")
                        return ScriptedItemScreenModel(state: ItemState(phase: .loading))
                    }
                    space.collection = { _ in
                        asked.append("\(id) collection")
                        return ScriptedCollectionScreenModel(state: CollectionState())
                    }
                    return space
                }
                let view = try XCTUnwrap(MacCollectionsPages.view(for: destination, models: models))
                let window = shown(view.environment(\.contentModels, models.content(in: spaceId)), hold: ScreenHold())
                for _ in 0..<300 where asked.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
                XCTAssertEqual(asked, ["\(spaceId ?? "own") \(expected)"], "\(destination)")
                window.close()
            }
        }
    }
}

// MARK: - Holding the page
extension MacCollectionsPagesTests {

    func testTheTitleTheNotesAndTheNewRowHoldThePageWhileTypedIn() async throws {
        let notes = FieldView(
            propertyKey: "notes", name: "Notes", kind: .text, content: .text("a"), options: [], editable: true,
            origin: nil
        )
        let fields: [(String, AnyView)] = [
            ("title", AnyView(ItemTitleField(title: "Plan", isNarrow: false, commit: { _ in }))),
            ("notes", AnyView(NotesField(field: notes, commit: { _ in }))),
            ("new row", AnyView(NewRowField(isCreating: false, refused: "", create: { _ in })))
        ]
        for (name, field) in fields {
            let hold = ScreenHold()
            let window = shown(field, hold: hold)
            let typed = try await editableView(in: window)
            XCTAssertFalse(hold.isHeld, name)
            window.makeFirstResponder(typed)
            try await eventually { hold.isHeld }
            window.makeFirstResponder(nil)
            try await eventually { !hold.isHeld }
            window.close()
        }
    }

    func testAnInlineEditorHoldsThePageWhileItExistsAlsoWhenItsRowGoesAway() async throws {
        let hold = ScreenHold()
        let row = ShownRow()
        let window = shown(RowWithEditor(row: row), hold: hold)
        defer { window.close() }
        try await eventually { hold.isHeld }
        row.isThere = false
        try await eventually { !hold.isHeld }
    }

    func testTheSearchAndAFileBeingChosenHoldThePage() async throws {
        let models = ScriptedScreenModelFactory()
        let model = ScriptedCollectionScreenModel(
            state: CollectionState(phase: .empty, search: "a", canUpload: true)
        )
        models.collection = { _ in model }
        let context = MacPageContext(destination: .allProjects, placement: .tab)
        let hold = ScreenHold()
        let page = MacCollectionPage(
            target: .whole(databaseKey: "files", databaseId: nil), models: models, sharing: models
        )
        let window = shown(page.environment(\.macPageContext, context), hold: hold)
        defer { window.close() }

        let search = try await editableView(in: window)
        window.makeFirstResponder(search)
        try await eventually { hold.isHeld }
        window.makeFirstResponder(nil)
        try await eventually { !hold.isHeld }

        try await eventually { context.commands.contains { $0.id == "collections.new" } }
        context.commands.first { $0.id == "collections.new" }?.action()
        try await eventually { hold.isHeld }
        try await eventually { window.attachedSheet != nil }
        window.attachedSheet.map { window.endSheet($0, returnCode: .cancel) }
        try await eventually { !hold.isHeld }
    }

    // MARK: - Showing
    private func shown(_ content: some View, hold: ScreenHold) -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 600), styleMask: .titled, backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: content.environment(\.screenHold, hold))
        window.orderFrontRegardless()
        return window
    }

    private func editableView(in window: NSWindow) async throws -> NSView {
        var found: NSView?
        for _ in 0..<300 where found == nil {
            var waiting = window.contentView.map { [$0] } ?? []
            while let next = waiting.popLast(), found == nil {
                if (next as? NSTextField)?.isEditable == true || (next as? NSTextView)?.isEditable == true {
                    found = next
                }
                waiting += next.subviews
            }
            if found == nil { try await Task.sleep(for: .milliseconds(10)) }
        }
        return try XCTUnwrap(found)
    }

    private func eventually(_ holds: () -> Bool) async throws {
        for _ in 0..<300 where !holds() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds())
    }
}

@MainActor
private final class ShownRow: ObservableObject {

    @Published var isThere = true
}

private struct RowWithEditor: View {

    @ObservedObject var row: ShownRow

    var body: some View {
        if row.isThere {
            InlineTextEditor(label: "Name", text: "a", save: { _, _ in }, end: { _ in })
        }
    }
}
